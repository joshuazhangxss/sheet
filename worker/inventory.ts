import {
  compareInventorySources, finishedSpecKey, inventoryItemId, normalizeInventorySpec,
  type InventoryItem, type InventorySnapshot, type WorksheetStockResult,
} from '../src/lib/inventory';
import { historyOrderKey, mergeHistoricalOrder, type HistoricalOrder } from '../src/lib/historyArchive';
import { maxSharedOrderBytes } from '../src/lib/sharedOrderLimits';
import { fail } from './httpError';
import { historyWriteGuard, writeHistoryRows } from './historyRows';

type InventoryRow = {
  id: string;
  spec: string;
  finished_key: string | null;
  quantity: number;
  revision: number;
  updated_at: string;
};
type OperationScope = 'manual' | 'worksheet';
type Operation = { scope: OperationScope; id: string; username: string; hash: string };
type WorksheetResult = { archiveApplied: true; inventory: WorksheetStockResult };
type SqlRow = InventoryRow & { data: string };

const inventoryWriteGuard = 'EXISTS(SELECT 1 FROM inventory_meta WHERE id=1 AND revision=? AND mutation=?)';
const inventoryColumns = 'id, spec, finished_key, quantity, revision, updated_at';
const operationMissing = 'NOT EXISTS(SELECT 1 FROM inventory_operations WHERE scope=? AND id=?)';
const encoder = new TextEncoder();
const attempts = 4;

function asItem(row: InventoryRow): InventoryItem {
  return { ...JSON.parse(row.spec), id: row.id, quantity: row.quantity, revision: row.revision, updatedAt: row.updated_at };
}

export async function readInventory(db: D1Database): Promise<InventorySnapshot> {
  const [meta, rows] = await db.batch<InventoryRow>([
    db.prepare('SELECT revision FROM inventory_meta WHERE id=1'),
    db.prepare(`SELECT ${inventoryColumns} FROM inventory_items`),
  ]);
  const items = rows.results.map(asItem).sort((a, b) => compareInventorySources(a, b) || a.id.localeCompare(b.id));
  return { revision: meta.results[0].revision, items };
}

async function makeOperation(scope: OperationScope, id: string, username: string, data: unknown): Promise<Operation> {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(data)));
  const hash = Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
  return { scope, id, username, hash };
}

async function replayOperation<T>(db: D1Database, operation: Operation): Promise<T | undefined> {
  const prior = await db.prepare('SELECT username, request_hash, result FROM inventory_operations WHERE scope=? AND id=?')
    .bind(operation.scope, operation.id).first<{ username: string; request_hash: string; result: string }>();
  if (!prior) return undefined;
  if (prior.username !== operation.username || prior.request_hash !== operation.hash) fail(409, '请求内容已改变，请重新提交。');
  return JSON.parse(prior.result) as T;
}

function recordOperation(db: D1Database, operation: Operation, result: unknown, guard: string, revision: number, nonce: string) {
  const payload = JSON.stringify(result);
  if (encoder.encode(payload).length > maxSharedOrderBytes) fail(413, '订单库存结果过大，请拆分工作单。');
  return db.prepare(`INSERT INTO inventory_operations (scope,id,username,request_hash,result)
    SELECT ?,?,?,?,? WHERE ${guard}`)
    .bind(operation.scope, operation.id, operation.username, operation.hash, payload, revision, nonce);
}

function writeInventoryRows(db: D1Database, rows: InventoryRow[], guard: string, revision: number, nonce: string) {
  const statements: D1PreparedStatement[] = [];
  for (let start = 0; start < rows.length; start += 15) {
    const chunk = rows.slice(start, start + 15);
    const values = chunk.map(() => '(?,?,?,?,?,?)').join(',');
    statements.push(db.prepare(`INSERT INTO inventory_items (${inventoryColumns})
      SELECT column1,column2,column3,column4,column5,column6 FROM (VALUES ${values})
      WHERE ${guard}
      ON CONFLICT(id) DO UPDATE SET spec=excluded.spec, finished_key=excluded.finished_key,
        quantity=excluded.quantity, revision=excluded.revision, updated_at=excluded.updated_at`)
      .bind(...chunk.flatMap(row => [row.id, row.spec, row.finished_key, row.quantity, row.revision, row.updated_at]), revision, nonce));
  }
  return statements;
}

function quantity(value: unknown, allowZero: boolean): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) {
    fail(400, allowZero ? '数量必须为非负整数。' : '数量必须为正整数。');
  }
  return value;
}

export async function mutateInventory(db: D1Database, username: string, input: unknown): Promise<InventorySnapshot> {
  if (!input || typeof input !== 'object') fail(400, '无效的库存操作。');
  const { id, action, item, expectedRevision } = input as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(id)) fail(400, '库存请求编号无效。');
  if (action !== 'add' && action !== 'subtract' && action !== 'count') fail(400, '无效的库存操作。');
  const amount = quantity((input as Record<string, unknown>).quantity, action === 'count');
  const expected = expectedRevision === undefined && action !== 'count' ? undefined : quantity(expectedRevision, true);
  let spec;
  try { spec = normalizeInventorySpec(item); }
  catch (error) { return fail(400, error instanceof Error ? error.message : '无效的库存规格。'); }
  const key = inventoryItemId(spec);
  const operation = await makeOperation('manual', id, username, [action, key, amount, expected]);

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await replayOperation(db, operation)) return readInventory(db);
    const [meta, entries] = await db.batch<InventoryRow>([
      db.prepare('SELECT revision FROM inventory_meta WHERE id=1'),
      db.prepare(`SELECT ${inventoryColumns} FROM inventory_items WHERE id=?`).bind(key),
    ]);
    const current = entries.results[0];
    const itemRevision = current?.revision ?? 0;
    if (expected !== undefined && itemRevision !== expected) {
      if (await replayOperation(db, operation)) return readInventory(db);
      fail(409, '库存已被其他设备更新，请刷新后重试。');
    }
    const previous = current?.quantity ?? 0;
    const next = action === 'add' ? previous + amount : action === 'subtract' ? previous - amount : amount;
    if (next < 0) {
      if (await replayOperation(db, operation)) return readInventory(db);
      fail(409, `库存不足，当前数量为 ${previous}。`);
    }
    const revision = meta.results[0].revision;
    const nonce = crypto.randomUUID();
    const row: InventoryRow = {
      id: key,
      spec: current?.spec ?? JSON.stringify(spec),
      finished_key: spec.kind === 'finished' ? finishedSpecKey(spec.type, spec.color, spec.size) : null,
      quantity: quantity(next, true),
      revision: itemRevision + 1,
      updated_at: new Date().toISOString(),
    };
    const [commit] = await db.batch([
      db.prepare(`UPDATE inventory_meta SET revision=?,mutation=? WHERE id=1 AND revision=? AND ${operationMissing}`)
        .bind(revision + 1, nonce, revision, operation.scope, operation.id),
      ...writeInventoryRows(db, [row], inventoryWriteGuard, revision + 1, nonce),
      recordOperation(db, operation, { applied: true }, inventoryWriteGuard, revision + 1, nonce),
    ]);
    if (commit.meta.changes) return readInventory(db);
  }
  if (await replayOperation(db, operation)) return readInventory(db);
  return fail(409, '库存正在更新，请重试。');
}

function previousPrintedKeys(rawJobs: { data: string }[]) {
  const keys = new Set<string>();
  for (const raw of rawJobs) {
    const job = JSON.parse(raw.data) as { lines?: { order?: unknown; seller?: unknown }[] };
    for (const line of job.lines ?? []) {
      if (typeof line.order === 'string') keys.add(historyOrderKey(typeof line.seller === 'string' ? line.seller : '', line.order));
    }
  }
  return keys;
}

function allocateWorksheet(orders: HistoricalOrder[], inventory: InventoryRow[]) {
  const changed = new Map<string, InventoryRow>();
  const result: WorksheetStockResult = { deducted: 0, shortages: [] };
  const availableBySpec = new Map<string, InventoryRow[]>();
  const now = new Date().toISOString();
  for (const row of inventory) {
    if (!row.finished_key) continue;
    const candidates = availableBySpec.get(row.finished_key) ?? [];
    candidates.push(row);
    availableBySpec.set(row.finished_key, candidates);
  }
  for (const rows of availableBySpec.values()) {
    const sources = new Map(rows.map(row => [row.id, asItem(row)]));
    rows.sort((a, b) => compareInventorySources(sources.get(a.id)!, sources.get(b.id)!) || a.id.localeCompare(b.id));
  }
  for (const order of orders) {
    const requested = new Map<string, { key: string | null; type: string; color: string; size: string; quantity: number }>();
    for (const { type, color, size, required } of order.lines) {
      const key = finishedSpecKey(type, color, size);
      const variant = key ?? JSON.stringify(['unmatched', type, color, size]);
      const previous = requested.get(variant);
      requested.set(variant, { key, type, color, size, quantity: quantity((previous?.quantity ?? 0) + required, true) });
    }
    for (const { key, type, color, size, quantity: needed } of requested.values()) {
      const candidates = key ? availableBySpec.get(key) ?? [] : [];
      let remaining = needed;
      for (const original of candidates) {
        const row = changed.get(original.id) ?? original;
        const taken = Math.min(row.quantity, remaining);
        if (taken > 0) {
          changed.set(row.id, { ...row, quantity: row.quantity - taken, revision: original.revision + 1, updated_at: now });
          remaining -= taken;
        }
        if (!remaining) break;
      }
      const deducted = needed - remaining;
      result.deducted = quantity(result.deducted + deducted, true);
      if (remaining) result.shortages.push({ order: order.order, type, color, size, requested: needed, available: deducted, deducted, shortage: remaining });
    }
  }
  return { changed: [...changed.values()], result };
}

export async function commitWorksheet(db: D1Database, username: string, id: string, rawOrders: HistoricalOrder[]): Promise<WorksheetResult> {
  const orders = rawOrders.map(order => ({ ...order, source: 'worksheet' as const }));
  const operation = await makeOperation('worksheet', id, username, orders);
  const keys = [...new Set(orders.map(order => historyOrderKey(order.seller, order.order)))];
  if (!keys.length) return fail(400, '工作单中没有订单。');

  for (let attempt = 0; attempt < attempts; attempt++) {
    const replay = await replayOperation<WorksheetResult>(db, operation);
    if (replay) return replay;
    const [historyMeta, archive, jobs, inventoryMeta, inventory] = await db.batch<SqlRow>([
      db.prepare('SELECT revision FROM warehouse_meta WHERE id=1'),
      db.prepare(`SELECT id,data FROM warehouse_entities WHERE kind='history' AND id IN (${keys.map(() => '?').join(',')})`).bind(...keys),
      db.prepare(`SELECT data FROM warehouse_entities WHERE kind='job'
        AND (COALESCE(json_extract(data, '$.printedDate'), '') <> '' OR json_extract(data, '$.matchedOnPrint') = 1)`),
      db.prepare('SELECT revision FROM inventory_meta WHERE id=1'),
      db.prepare(`SELECT ${inventoryColumns} FROM inventory_items WHERE finished_key IS NOT NULL AND quantity > 0`),
    ]);
    const historyRevision = historyMeta.results[0].revision;
    const stockRevision = inventoryMeta.results[0].revision;
    const previouslyPrinted = previousPrintedKeys(jobs.results);
    const prior = new Map<string, HistoricalOrder>(archive.results.map(row => [row.id, JSON.parse(row.data)]));
    const updates = new Map<string, HistoricalOrder>();
    for (const order of orders) {
      const key = historyOrderKey(order.seller, order.order);
      const previous = updates.get(key) ?? prior.get(key);
      const next = mergeHistoricalOrder(previous, order);
      if (next !== previous) updates.set(key, next);
    }

    // An order claim is its first history row, even when its stock balance is zero.
    const firstPrints = [...updates].filter(([key]) => !prior.has(key) && !previouslyPrinted.has(key)).map(([, order]) => order);
    const { changed, result } = allocateWorksheet(firstPrints, inventory.results);
    const receipt: WorksheetResult = { archiveApplied: true, inventory: result };
    const nonce = crypto.randomUUID();
    const nextHistoryRevision = historyRevision + (updates.size ? 1 : 0);
    const statements = [
      db.prepare(`UPDATE warehouse_meta SET revision=?,mutation=? WHERE id=1 AND revision=?
        AND EXISTS(SELECT 1 FROM inventory_meta WHERE id=1 AND revision=?) AND ${operationMissing}`)
        .bind(nextHistoryRevision, nonce, historyRevision, stockRevision, operation.scope, operation.id),
      ...writeHistoryRows(db, updates, nextHistoryRevision, nonce),
    ];
    if (changed.length) {
      statements.push(db.prepare(`UPDATE inventory_meta SET revision=revision+1,mutation=? WHERE id=1 AND ${historyWriteGuard}`)
        .bind(nonce, nextHistoryRevision, nonce));
      statements.push(...writeInventoryRows(db, changed, historyWriteGuard, nextHistoryRevision, nonce));
    }
    statements.push(recordOperation(db, operation, receipt, historyWriteGuard, nextHistoryRevision, nonce));
    const [commit] = await db.batch(statements);
    if (commit.meta.changes) return receipt;
  }
  return (await replayOperation<WorksheetResult>(db, operation)) ?? fail(409, '订单或库存正在更新，请重试。');
}
