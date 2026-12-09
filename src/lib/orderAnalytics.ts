import type { HistoricalOrderLine } from './historyArchive';
import { orderColorKey, sizeKey } from './orderSpec';
import type { PrintedOrder } from './printedOrders';

export type OrderRange = 'today' | '7' | '30' | '90' | 'all';
export type OrderDimension = 'variant' | 'type' | 'color' | 'size' | 'seller';
export type TrendUnit = 'day' | 'week' | 'month';
export type OrderTotals = { orders: number; pieces: number; recordedDays: number };
export type RankedOrderItem = OrderTotals & { key: string; title: string };
export type OrderMover = RankedOrderItem & {
  previousOrders: number;
  previousPieces: number;
  previousRecordedDays: number;
  change: number;
};
export type TrendPoint = OrderTotals & { start: string; end: string; cumulativeOrders: number; cumulativePieces: number };
export type OrderAnalytics = {
  start: string;
  end: string;
  days: number;
  today: OrderTotals;
  allTime: OrderTotals;
  current: OrderTotals;
  previous: (OrderTotals & { start: string; end: string }) | null;
  trendUnit: TrendUnit;
  trend: TrendPoint[];
  rankings: Record<OrderDimension, RankedOrderItem[]>;
  repeat: RankedOrderItem[];
  rising: OrderMover[];
  falling: OrderMover[];
};

type DailyCount = Pick<OrderTotals, 'orders' | 'pieces'>;
type RankBucket = DailyCount & { key: string; title: string; dates: Set<string>; lastDate: string };
type OrderRankings = Record<OrderDimension, Map<string, RankBucket>>;
type Group = { key: string; title: string; pieces: number };

const dayMillis = 86_400_000;
const clean = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ');
const textKey = (value: string) => clean(value).toLowerCase();
const isoDay = (millis: number) => new Date(millis).toISOString().slice(0, 10);
const daysBetween = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / dayMillis + 1;
const empty = (): OrderTotals => ({ orders: 0, pieces: 0, recordedDays: 0 });
const dimensions = ['variant', 'type', 'color', 'size', 'seller'] as const;

function validDate(value: string) {
  const millis = Date.parse(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(millis) && isoDay(millis) === value;
}

function nextBucket(start: number, unit: TrendUnit) {
  if (unit === 'day') return start + dayMillis;
  const date = new Date(start);
  if (unit === 'week') return start + (7 - (date.getUTCDay() + 6) % 7) * dayMillis;
  date.setUTCMonth(date.getUTCMonth() + 1, 1);
  return date.getTime();
}

function chooseTrendUnit(days: number, requested?: TrendUnit): TrendUnit {
  if (requested === 'day' && days <= 90) return requested;
  if (requested === 'week' && days <= 366) return requested;
  if (requested === 'month') return requested;
  return days <= 30 ? 'day' : days <= 90 ? 'week' : 'month';
}

function buildTrend(daily: Map<string, DailyCount>, start: string, end: string, unit: TrendUnit) {
  const finish = Date.parse(end) + dayMillis;
  const trend: TrendPoint[] = [];
  const dates = [...daily.keys()].filter(date => date >= start && date <= end).sort();
  let index = 0;
  let cumulativeOrders = 0;
  let cumulativePieces = 0;
  for (let cursor = Date.parse(start); cursor < finish;) {
    const next = Math.min(finish, nextBucket(cursor, unit));
    const bucketEnd = isoDay(next - dayMillis);
    const totals = empty();
    for (; index < dates.length && dates[index] <= bucketEnd; index++) {
      const count = daily.get(dates[index])!;
      totals.orders += count.orders;
      totals.pieces += count.pieces;
      totals.recordedDays++;
    }
    cumulativeOrders += totals.orders;
    cumulativePieces += totals.pieces;
    trend.push({ ...totals, start: isoDay(cursor), end: bucketEnd, cumulativeOrders, cumulativePieces });
    cursor = next;
  }
  return trend;
}

function sizeIdentity(value: string) {
  try {
    return `inches:${sizeKey(value)}`;
  } catch {
    // Imported history can have free-form dimensions. Keep those rows separately.
    return `text:${textKey(value).replace(/\s*([x×])\s*/g, 'x')}`;
  }
}

function addGroup(groups: Map<string, Group>, key: string, title: string, pieces: number) {
  const group = groups.get(key) ?? { key, title, pieces: 0 };
  group.pieces += pieces;
  groups.set(key, group);
}

function lineDimensions(line: HistoricalOrderLine) {
  const type = clean(line.type);
  const color = orderColorKey(line.color);
  const size = sizeIdentity(line.size);
  return {
    type: { key: textKey(type), title: type || '未填写类型' },
    color: { key: color, title: color || '未填写颜色' },
    size: { key: size, title: line.size.trim() || '未填写尺寸' },
    variant: {
      key: JSON.stringify([textKey(type), color, size]),
      title: [type || '未填写类型', color || '未填写颜色', line.size.trim() || '未填写尺寸'].join(' · '),
    },
  };
}

function emptyRankings(): OrderRankings {
  return { variant: new Map(), type: new Map(), color: new Map(), size: new Map(), seller: new Map() };
}

function addRanking(rankings: OrderRankings, order: PrintedOrder, pieces: number) {
  const groups = emptyGroups();
  for (const line of order.lines) {
    const keys = lineDimensions(line);
    for (const dimension of ['variant', 'type', 'color', 'size'] as const) {
      const { key, title } = keys[dimension];
      addGroup(groups[dimension], key, title, line.required);
    }
  }
  addGroup(groups.seller, textKey(order.seller), clean(order.seller) || '未填写商家', pieces);
  for (const dimension of dimensions) {
    const bucket = rankings[dimension];
    for (const group of groups[dimension].values()) {
      const item = bucket.get(group.key) ?? { ...group, pieces: 0, orders: 0, dates: new Set<string>(), lastDate: '' };
      item.pieces += group.pieces;
      item.orders++;
      item.dates.add(order.date);
      if (order.date > item.lastDate) {
        item.title = group.title;
        item.lastDate = order.date;
      }
      bucket.set(group.key, item);
    }
  }
}

function emptyGroups(): Record<OrderDimension, Map<string, Group>> {
  return { variant: new Map(), type: new Map(), color: new Map(), size: new Map(), seller: new Map() };
}

function displayRanking({ key, title, orders, pieces, dates }: RankBucket): RankedOrderItem {
  return { key, title, orders, pieces, recordedDays: dates.size };
}

function rank(bucket: Map<string, RankBucket>) {
  return [...bucket.values()].map(displayRanking).sort((a, b) => b.pieces - a.pieces || b.orders - a.orders || a.title.localeCompare(b.title, 'zh-CN'));
}

function movers(current: Map<string, RankBucket>, previous: Map<string, RankBucket>) {
  const rising: OrderMover[] = [];
  const falling: OrderMover[] = [];
  for (const key of new Set([...current.keys(), ...previous.keys()])) {
    const now = current.get(key);
    const before = previous.get(key);
    const items = now ?? before!;
    const recordedDays = now?.dates.size ?? 0;
    const previousRecordedDays = before?.dates.size ?? 0;
    const pieces = now?.pieces ?? 0;
    const previousPieces = before?.pieces ?? 0;
    const change = pieces - previousPieces;
    if (Math.abs(change) < 2 || (change > 0 ? recordedDays : previousRecordedDays) < 2) continue;
    const result = {
      key, title: items.title, orders: now?.orders ?? 0, pieces, recordedDays,
      previousOrders: before?.orders ?? 0, previousPieces, previousRecordedDays, change,
    };
    (change > 0 ? rising : falling).push(result);
  }
  const biggestChange = (a: OrderMover, b: OrderMover) => Math.abs(b.change) - Math.abs(a.change) || a.title.localeCompare(b.title, 'zh-CN');
  return { rising: rising.sort(biggestChange), falling: falling.sort(biggestChange) };
}

function sumDays(counts: Map<string, DailyCount>, start: string, end: string): OrderTotals {
  const totals = empty();
  for (const [date, count] of counts) {
    if (date < start || date > end) continue;
    totals.orders += count.orders;
    totals.pieces += count.pieces;
    totals.recordedDays++;
  }
  return totals;
}

export function buildOrderAnalytics(
  orders: readonly PrintedOrder[],
  today: string,
  range: OrderRange,
  trendUnitOverride?: TrendUnit,
): OrderAnalytics {
  if (!validDate(today)) throw new Error('统计日期格式不正确');
  const datedOrders: { order: PrintedOrder; pieces: number }[] = [];
  const daily = new Map<string, DailyCount>();
  let first = today;
  let last = '';
  for (const order of orders) {
    if (order.date > today || !validDate(order.date)) continue;
    first = order.date < first ? order.date : first;
    last = order.date > last ? order.date : last;
    const pieces = order.lines.reduce((total, line) => total + line.required, 0);
    datedOrders.push({ order, pieces });
    const count = daily.get(order.date) ?? { orders: 0, pieces: 0 };
    count.orders++;
    count.pieces += pieces;
    daily.set(order.date, count);
  }

  const end = range === 'all' ? last || today : today;
  const length = range === 'today' || range === 'all' ? 1 : Number(range);
  const start = range === 'all' ? first : isoDay(Date.parse(today) - (length - 1) * dayMillis);
  const days = daysBetween(start, end);
  const previousStart = isoDay(Date.parse(start) - days * dayMillis);
  const previousEnd = isoDay(Date.parse(start) - dayMillis);
  const current = sumDays(daily, start, end);
  const previousPeriod = range !== 'all' && first <= previousStart && current.recordedDays > 0
    ? sumDays(daily, previousStart, previousEnd) : null;
  const previous = previousPeriod?.recordedDays ? { ...previousPeriod, start: previousStart, end: previousEnd } : null;
  const canCompareVariants = previous !== null && current.recordedDays >= 2 && previous.recordedDays >= 2;
  const currentRanks = emptyRankings();
  const previousRanks = emptyRankings();
  for (const { order, pieces } of datedOrders) {
    const ranked = order.date >= start && order.date <= end ? currentRanks
      : canCompareVariants && order.date >= previousStart && order.date <= previousEnd ? previousRanks
      : null;
    if (ranked) addRanking(ranked, order, pieces);
  }

  const rankings = {
    variant: rank(currentRanks.variant),
    type: rank(currentRanks.type),
    color: rank(currentRanks.color),
    size: rank(currentRanks.size),
    seller: rank(currentRanks.seller),
  };
  const repeat = rankings.variant.filter(item => item.recordedDays >= 2)
    .sort((a, b) => b.recordedDays - a.recordedDays || b.orders - a.orders || b.pieces - a.pieces);
  const trendUnit = chooseTrendUnit(days, trendUnitOverride);
  return {
    start, end, days,
    today: sumDays(daily, today, today),
    allTime: sumDays(daily, first, today),
    current, previous, trendUnit, trend: buildTrend(daily, start, end, trendUnit), rankings, repeat,
    ...(canCompareVariants ? movers(currentRanks.variant, previousRanks.variant) : { rising: [], falling: [] }),
  };
}
