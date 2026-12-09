import { batchProductType } from './batchProductType';
import { batchOrderNote } from './batchRush';
import type { DailyRecord } from './dailyRecords';

export type HistoricalOrderLine = {
  id: string;
  type: string;
  color: string;
  size: string;
  sku: string;
  product: string;
  required: number;
  note: string;
};
export type HistoricalOrder = {
  order: string;
  seller: string;
  date: string;
  updatedAt: string;
  lines: HistoricalOrderLine[];
  source?: 'worksheet';
  printedBy?: string;
};

const canonical = (value: string) => value.normalize('NFKC').trim().toUpperCase();
export function historyOrderKey(seller: string, order: string) {
  const number = canonical(order).replace(/[‐‑‒–—−]/g, '-');
  // Amazon order numbers identify the order even if the seller column was added or renamed later.
  const digits = number.replace(/[\s-]/g, '');
  if (/^\d{17}$/.test(digits) && /^[\d\s-]+$/.test(number)) return `amazon:${digits}`;
  return JSON.stringify([canonical(seller), number]);
}

function invalid(): never { throw new Error('历史备份格式不正确，请重新从每日记录导出'); }
function dict(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function stringField(value: unknown, max: number, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) invalid();
  return value.trim();
}
function historyDate(value: unknown) {
  const date = stringField(value, 10, true);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) invalid();
  return date;
}

export function validateHistoricalOrders(value: unknown, maxOrders = 100_000): HistoricalOrder[] {
  if (!Array.isArray(value) || value.length > maxOrders) invalid();
  return value.map(entry => {
    const order = dict(entry);
    const updatedAt = stringField(order.updatedAt, 32, true);
    if (!Number.isFinite(Date.parse(updatedAt))) invalid();
    if (!Array.isArray(order.lines) || !order.lines.length || order.lines.length > 500) invalid();
    if (order.source !== undefined && order.source !== 'worksheet') invalid();
    const printedBy = order.printedBy === undefined ? '' : stringField(order.printedBy, 40);
    return {
      order: stringField(order.order, 160, true),
      seller: stringField(order.seller, 250),
      date: historyDate(order.date),
      updatedAt: new Date(updatedAt).toISOString(),
      ...(order.source === 'worksheet' ? { source: order.source } : {}),
      ...(printedBy ? { printedBy } : {}),
      lines: order.lines.map(entryLine => {
        const line = dict(entryLine);
        const required = line.required;
        if (typeof required !== 'number' || !Number.isSafeInteger(required) || required < 1) invalid();
        return {
          id: stringField(line.id, 250, true), type: stringField(line.type, 100), color: stringField(line.color, 100), size: stringField(line.size, 150),
          sku: stringField(line.sku, 300), product: stringField(line.product, 5000), required, note: stringField(line.note, 4000),
        };
      }),
    };
  });
}

export function readHistoryArchive(value: unknown): HistoricalOrder[] {
  const file = dict(value);
  if (file.format !== 'warehouse-daily-history-v1') invalid();
  return validateHistoricalOrders(file.orders);
}

export function mergeHistoricalOrder(previous: HistoricalOrder | undefined, incoming: HistoricalOrder): HistoricalOrder {
  if (!previous) return incoming;
  const date = previous.date < incoming.date ? previous.date : incoming.date;
  const latest = previous.source !== incoming.source
    ? (incoming.source === 'worksheet' ? incoming : previous)
    : (incoming.updatedAt > previous.updatedAt ? incoming : previous);
  return latest.date === date ? latest : { ...latest, date };
}

function itemQuantities(lines: HistoricalOrderLine[]) {
  const items = new Map<string, number>();
  for (const { type, color, size, sku, product, note, required } of lines) {
    const key = JSON.stringify([type, color, size, sku, product, note].map(value => value.trim()));
    items.set(key, (items.get(key) ?? 0) + required);
  }
  return items;
}

function hasSameItems(previous: HistoricalOrder, next: HistoricalOrder) {
  if (previous.seller.trim() !== next.seller.trim()) return false;
  const before = itemQuantities(previous.lines);
  const after = itemQuantities(next.lines);
  return before.size === after.size && [...after].every(([key, qty]) => before.get(key) === qty);
}

function ordersForRecord(record: DailyRecord, onlyKeys?: ReadonlyMap<string, HistoricalOrder>) {
  const lines = new Map(record.batch.lines.map(line => [line.id, line]));
  const quantityByLine = new Map<string, number>();
  for (const shipment of record.batch.shipments) for (const allocation of shipment.allocations) {
    if (!Number.isSafeInteger(allocation.qty) || allocation.qty < 1) invalid();
    quantityByLine.set(allocation.lineId, (quantityByLine.get(allocation.lineId) ?? 0) + allocation.qty);
  }
  const orders = new Map<string, HistoricalOrder>();
  for (const [lineId, required] of quantityByLine) {
    const line = lines.get(lineId);
    if (!line) invalid();
    if (line.excluded) continue;
    const key = historyOrderKey(line.seller, line.orderId);
    if (onlyKeys && !onlyKeys.has(key)) continue;
    const order = orders.get(key) ?? {
      order: line.orderId, seller: line.seller, date: record.date, updatedAt: record.savedAt,
      ...(record.source === 'worksheet' ? { source: record.source } : {}),
      ...(record.printedBy ? { printedBy: record.printedBy } : {}),
      lines: [],
    };
    order.lines.push({
      id: lineId, type: batchProductType(line), color: line.color, size: line.size, sku: line.sku, product: line.product,
      required, note: batchOrderNote(line),
    });
    orders.set(key, order);
  }
  return orders;
}

function preserveUnchangedVersion(previous: HistoricalOrder | undefined, next: HistoricalOrder) {
  // Replaying an unchanged print should not overwrite a newer correction from another device.
  const version = previous && hasSameItems(previous, next) ? { ...next, updatedAt: previous.updatedAt } : next;
  return mergeHistoricalOrder(previous, version);
}

export function archiveWorksheetForSync(record: DailyRecord, earlierRecords: DailyRecord[]) {
  const worksheet = ordersForRecord(record);
  const previous = new Map<string, HistoricalOrder>();
  const chronological = [...earlierRecords].sort((a, b) => a.savedAt.localeCompare(b.savedAt) || a.version - b.version);
  for (const older of chronological) for (const [key, order] of ordersForRecord(older, worksheet)) {
    previous.set(key, preserveUnchangedVersion(previous.get(key), order));
  }
  const orders: HistoricalOrder[] = [];
  const historyOnly: HistoricalOrder[] = [];
  for (const [key, order] of worksheet) {
    const original = previous.get(key);
    if (original) historyOnly.push(preserveUnchangedVersion(original, order));
    else orders.push(order);
  }
  return { orders: validateHistoricalOrders(orders), historyOnly: validateHistoricalOrders(historyOnly) };
}

export function archiveDailyRecords(records: DailyRecord[], { pendingOnly = false } = {}): HistoricalOrder[] {
  const orders = new Map<string, HistoricalOrder>();
  const pendingKeys = new Set<string>();
  const chronological = [...records].sort((a, b) => a.savedAt.localeCompare(b.savedAt) || a.version - b.version);
  for (const record of chronological) {
    for (const [key, next] of ordersForRecord(record)) {
      orders.set(key, preserveUnchangedVersion(orders.get(key), next));
      if (record.pendingSync) pendingKeys.add(key);
    }
  }
  const archived = pendingOnly ? [...pendingKeys].map(key => orders.get(key)!) : [...orders.values()];
  return validateHistoricalOrders(archived);
}
