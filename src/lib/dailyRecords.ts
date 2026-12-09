import type { ReleasedBatch } from './batchWorkflow';
import { displayMerchant, orderKey } from './batchWorkflow';
import { batchOrderNote } from './batchRush';
import { batchProductType } from './batchProductType';
import { archiveWorksheetForSync, historyOrderKey } from './historyArchive';
import type { HistoricalOrder } from './historyArchive';
import type { WorksheetStockResult } from './inventory';

type WorksheetSync =
  | { state: 'pending'; orders: HistoricalOrder[]; historyOnly: HistoricalOrder[] }
  | { state: 'complete'; result: WorksheetStockResult };

export interface DailyRecord {
  id: string;
  date: string;
  version: number;
  savedAt: string;
  batch: ReleasedBatch;
  source?: 'worksheet';
  printedBy?: string;
  pendingSync?: boolean;
  worksheetSync?: WorksheetSync;
}
export const dailyRecordsUpdated = 'daily-records-updated';
const recordDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function localDate(now = new Date()) {
  return recordDate.format(now);
}
export function recordOrders(batch: ReleasedBatch) {
  const orders = new Map<string, { orderId: string; merchant: string; items: Map<string, number> }>();
  const lines = new Map(batch.lines.map(line => [line.id, line]));
  for (const shipment of batch.shipments) for (const allocation of shipment.allocations) {
    const line = lines.get(allocation.lineId);
    if (!line) throw new Error('订单记录缺少商品信息');
    const key = orderKey(line);
    const order = orders.get(key) ?? { orderId: line.orderId, merchant: displayMerchant(line), items: new Map<string, number>() };
    const item = [line.product, line.sku, batchProductType(line), line.color, line.size, batchOrderNote(line)].filter(Boolean).join(' · ');
    order.items.set(item, (order.items.get(item) ?? 0) + allocation.qty);
    orders.set(key, order);
  }
  return [...orders].map(([key, order]) => ({ key, orderId: order.orderId, merchant: order.merchant,
    text: [...order.items].sort(([a], [b]) => a.localeCompare(b)).map(([item, qty]) => `${item} ×${qty}`).join('；') }));
}
export function recordChanges(before: ReleasedBatch, after: ReleasedBatch) {
  const old = new Map(recordOrders(before).map(o => [o.key, o]));
  const next = new Map(recordOrders(after).map(o => [o.key, o]));
  return [...new Set([...old.keys(), ...next.keys()])].flatMap(key => {
    const a = old.get(key), b = next.get(key);
    return a?.text === b?.text && a?.merchant === b?.merchant ? [] : [{ key, orderId: (b ?? a)!.orderId,
      kind: !a ? '新增' : !b ? '删除' : '修改', before: a ? `${a.merchant} · ${a.text}` : '—', after: b ? `${b.merchant} · ${b.text}` : '—' }];
  });
}
async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('warehouse-daily-records', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('records', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function dailyRecords(): Promise<DailyRecord[]> {
  const db = await database();
  try { return await new Promise((resolve, reject) => {
    const request = db.transaction('records').objectStore('records').getAll();
    request.onsuccess = () => resolve((request.result as DailyRecord[]).sort((a, b) => b.date.localeCompare(a.date) || b.version - a.version));
    request.onerror = () => reject(request.error);
  }); } finally { db.close(); }
}
// Compare and append atomically, including when two tabs print concurrently.
export async function saveDailyRecord(batch: ReleasedBatch, date: string, expectedId: string | null, {
  syncWorksheet, ...options
}: { printedBy?: string; pendingSync?: boolean; syncWorksheet?: boolean } = {}) {
  const db = await database();
  try {
    const saved = await new Promise<DailyRecord>((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      const request = store.getAll();
      let record: DailyRecord;
      let conflict = false;
      let prepareError: unknown;
      request.onsuccess = () => {
        const earlier = request.result as DailyRecord[];
        const latest = earlier.filter(r => r.date === date).sort((a, b) => b.version - a.version)[0];
        if ((latest?.id ?? null) !== expectedId) { conflict = true; tx.abort(); return; }
        record = {
          id: crypto.randomUUID(), date, version: (latest?.version ?? 0) + 1,
          savedAt: new Date().toISOString(), batch: structuredClone(batch), source: 'worksheet', ...options,
        };
        if (syncWorksheet) {
          try {
            record.worksheetSync = { state: 'pending', ...archiveWorksheetForSync(record, earlier) };
          } catch (error) {
            prepareError = error;
            tx.abort();
            return;
          }
        }
        store.add(record);
      };
      tx.oncomplete = () => resolve(record);
      tx.onabort = tx.onerror = () => reject(prepareError ?? new Error(conflict ? '当天记录已在其他页面更新，请重新点击打印查看最新变化。' : '每日记录保存失败，请检查浏览器空间后重试。'));
    });
    window.dispatchEvent(new Event(dailyRecordsUpdated));
    return saved;
  } finally { db.close(); }
}

export async function markWorksheetSynced(id: string, result: WorksheetStockResult) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      const request = store.get(id);
      request.onsuccess = () => {
        const record = request.result as DailyRecord | undefined;
        if (record?.worksheetSync?.state === 'pending') {
          store.put({ ...record, worksheetSync: { state: 'complete', result } });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(new Error('库存同步状态未能保存'));
    });
    window.dispatchEvent(new Event(dailyRecordsUpdated));
  } finally { db.close(); }
}

export async function markDailyRecordsSynced(ids: string[]) {
  if (!ids.length) return;
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      for (const id of ids) {
        const request = store.get(id);
        request.onsuccess = () => {
          const record = request.result as DailyRecord | undefined;
          if (record?.pendingSync) store.put({ ...record, pendingSync: false });
        };
      }
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(new Error('同步状态未能保存'));
    });
  } finally { db.close(); }
}

export function yesterdayDuplicates(
  batch: ReleasedBatch,
  records: DailyRecord[],
  now = new Date(),
  printHistory: ReleasedBatch[] = [],
) {
  const yesterday = new Date(`${localDate(now)}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const date = yesterday.toISOString().slice(0, 10);
  // Warn even if the same order number is uploaded with a different merchant.
  const key = (id: string) => historyOrderKey('', id);
  // Include every saved version: an order removed later may already have been printed.
  const previous = new Set(records.filter(record => record.date === date)
    .flatMap(record => recordOrders(record.batch).map(order => key(order.orderId))));
  for (const released of printHistory) for (const download of released.downloads) {
    const at = Date.parse(download.at);
    if (!Number.isFinite(at) || localDate(new Date(at)) !== date) continue;
    const selected = download.kind.match(/^补打 ([\d,\s]+)$/);
    const pages = selected ? new Set(selected[1].split(',').map(page => Number(page.trim()) - 1)) : undefined;
    const printed = pages ? { ...released, shipments: released.shipments.filter((_, index) => pages.has(index)) } : released;
    for (const order of recordOrders(printed)) previous.add(key(order.orderId));
  }
  return matchedOrderNumbers(batch, previous);
}

export function duplicatePrintOrders(batch: ReleasedBatch, orderIds: string[]) {
  return matchedOrderNumbers(batch, new Set(orderIds.map(id => historyOrderKey('', id))));
}

function matchedOrderNumbers(batch: ReleasedBatch, previous: ReadonlySet<string>) {
  const duplicates = new Map<string, string>();
  for (const order of recordOrders(batch)) {
    const id = order.orderId.trim();
    const key = historyOrderKey('', id);
    if (id && previous.has(key)) duplicates.set(key, id);
  }
  return [...duplicates.values()];
}
