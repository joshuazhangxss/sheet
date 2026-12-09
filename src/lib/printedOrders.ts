import { historyOrderKey, mergeHistoricalOrder, type HistoricalOrder, type HistoricalOrderLine } from './historyArchive';

export type PrintedOrder = {
  key: string;
  number: string;
  seller: string;
  date: string;
  lines: HistoricalOrderLine[];
  printedBy?: string;
};

// Keep the order data needed to read work sheets printed on versions before the archive.
export type LegacyPrintJob = {
  date: string;
  created: string;
  sourceId: string;
  printedDate?: string;
  matchedOnPrint?: boolean;
  replacedBy?: string;
  lines: (HistoricalOrderLine & { order: string; seller: string })[];
};

type OrderDetails = PrintedOrder & { savedAt: string; source: 'archive' | 'live' | 'worksheet' };
type OrderHistory = { firstDate: string; details?: OrderDetails };

function remember(history: Map<string, OrderHistory>, key: string, date: string) {
  const existing = history.get(key);
  if (existing) {
    if (date < existing.firstDate) existing.firstDate = date;
    return existing;
  }
  const entry: OrderHistory = { firstDate: date };
  history.set(key, entry);
  return entry;
}

export function projectPrintedOrders(jobs: readonly LegacyPrintJob[], historicalOrders: readonly HistoricalOrder[] = []): PrintedOrder[] {
  const history = new Map<string, OrderHistory>();
  const archived = new Map<string, HistoricalOrder>();
  for (const order of historicalOrders) {
    const key = historyOrderKey(order.seller, order.order);
    archived.set(key, mergeHistoricalOrder(archived.get(key), order));
  }
  for (const [key, order] of archived) {
    const entry = remember(history, key, order.date);
    entry.details = {
      key, number: order.order, seller: order.seller, date: order.date, lines: order.lines,
      savedAt: order.updatedAt, source: order.source ?? 'archive',
      printedBy: order.printedBy,
    };
  }

  const printedJobs = jobs.filter(job => job.printedDate || job.matchedOnPrint);
  const printedSources = new Set(printedJobs.map(job => job.sourceId));
  for (const job of printedJobs) {
    const date = job.printedDate || job.date;
    const replaced = job.replacedBy && printedSources.has(job.replacedBy);
    const orders = new Map<string, OrderDetails>();
    for (const line of job.lines) {
      const key = line.order.trim() ? historyOrderKey(line.seller, line.order) : JSON.stringify(['missing order', line.id]);
      remember(history, key, date);
      if (replaced) continue;
      const order: OrderDetails = orders.get(key) ?? {
        key, number: line.order, seller: line.seller, date, lines: [], savedAt: job.created, source: 'live',
      };
      order.lines.push(line);
      orders.set(key, order);
    }
    for (const [key, order] of orders) {
      const entry = history.get(key)!;
      const previous = entry.details;
      if (!previous || previous.source === 'archive'
        || (previous.source === 'live' && (date > previous.date || (date === previous.date && job.created > previous.savedAt)))) {
        entry.details = order;
      }
    }
  }

  return Array.from(history.values()).flatMap(({ firstDate, details }) => details ? [{
    key: details.key, number: details.number, seller: details.seller, date: firstDate, lines: details.lines,
    ...(details.printedBy ? { printedBy: details.printedBy } : {}),
  }] : []).sort((a, b) => b.date.localeCompare(a.date));
}
