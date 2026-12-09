import { historyOrderKey } from '../src/lib/historyArchive';
import { maxSharedOrderBytes } from '../src/lib/sharedOrderLimits';
import type { SharedOrderHistory } from '../src/lib/warehouseCloud';
import { fail } from './httpError';

type WorksheetReference = { date: string; orderIds: string[] };
type StoredReference = WorksheetReference & { id: string; savedAt: string };

function validDate(date: unknown): date is string {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

function validTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length === 24
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

async function storedReference(db: D1Database): Promise<WorksheetReference | null> {
  const row = await db.prepare("SELECT data FROM warehouse_entities WHERE kind='worksheet-reference' AND id='latest'")
    .first<{ data: string }>();
  if (!row) return null;
  const { date, orderIds } = JSON.parse(row.data) as StoredReference;
  return { date, orderIds };
}

export async function readLastWorksheet(db: D1Database, readHistory: () => Promise<SharedOrderHistory>): Promise<WorksheetReference | null> {
  const saved = await storedReference(db);
  if (saved) return saved;

  // Pre-existing cloud orders have a production date but do not include their worksheet membership.
  const { historicalOrders, jobs } = await readHistory();
  let latestDate = '';
  const orderIds = new Map<string, string>();
  function add(order: string, date: string) {
    const number = order.trim();
    if (!number || date < latestDate || !validDate(date)) return;
    if (date > latestDate) {
      latestDate = date;
      orderIds.clear();
    }
    orderIds.set(historyOrderKey('', number), number);
  }
  for (const order of historicalOrders) add(order.order, order.date);
  for (const job of jobs) {
    const date = job.printedDate || (job.matchedOnPrint ? job.date : undefined);
    if (date) for (const line of job.lines) add(line.order, date);
  }
  return (await storedReference(db)) ?? (latestDate ? { date: latestDate, orderIds: [...orderIds.values()] } : null);
}

export async function saveLastWorksheet(db: D1Database, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '工作单记录格式不正确。');
  const { id, date, savedAt, orderIds } = input as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(id) || !validDate(date) || !validTimestamp(savedAt)
    || !Array.isArray(orderIds) || !orderIds.length) fail(400, '工作单记录格式不正确。');
  const numbers = new Map<string, string>();
  for (const value of orderIds) {
    if (typeof value !== 'string' || value.length > 160 || !value.trim()) fail(400, '工作单订单号格式不正确。');
    const number = value.trim();
    numbers.set(historyOrderKey('', number), number);
  }
  const snapshot: StoredReference = { id, date, savedAt, orderIds: [...numbers.values()] };
  const data = JSON.stringify(snapshot);
  if (new TextEncoder().encode(data).length > maxSharedOrderBytes) fail(413, '工作单订单号过多。');

  await db.prepare(`INSERT INTO warehouse_entities (kind, id, data) VALUES ('worksheet-reference', 'latest', ?)
    ON CONFLICT(kind, id) DO UPDATE SET data=excluded.data
    WHERE (json_extract(excluded.data, '$.savedAt'), json_extract(excluded.data, '$.id'))
        > (json_extract(warehouse_entities.data, '$.savedAt'), json_extract(warehouse_entities.data, '$.id'))`).bind(data).run();
  return { saved: true };
}
