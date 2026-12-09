import assert from 'node:assert/strict';
import type { HistoricalOrder, HistoricalOrderLine } from '../src/lib/historyArchive';
import { buildOrderAnalytics } from '../src/lib/orderAnalytics';
import { projectPrintedOrders } from '../src/lib/printedOrders';

const today = '2026-11-07';
let nextId = 0;
const line = (required: number, values: Partial<HistoricalOrderLine> = {}): HistoricalOrderLine => ({
  id: String(++nextId), type: '直边', color: '灰色', size: "7' × 7'", sku: '', product: '', note: '', required,
  ...values,
});
const order = (date: string, lines: HistoricalOrderLine[], values: Partial<HistoricalOrder> = {}): HistoricalOrder => ({
  order: String(++nextId), seller: 'Store A', date, updatedAt: `${date}T22:00:00Z`, lines, ...values,
});
const rings = { type: '直边加环', color: '黑色', size: '9x9' };
const repeated = '123-1234567-1234567';
const history = [
  order('2026-10-01', [line(2, { color: '白色', size: '专订尺寸' })]),
  order('2026-10-25', [line(2)]),
  order('2026-10-26', [line(8, rings)]),
  order('2026-10-31', [line(7, rings)]),
  order('2026-11-01', [line(99)], { order: repeated, seller: '旧店名' }),
  order('2026-11-02', [line(3, { size: '7ft X 7ft', color: 'Grey' }), line(2), line(1, { size: '9 x 14', color: 'white' })], { order: repeated.replaceAll('-', '–') }),
  order('2026-11-03', [line(4, { size: '84″ × 84″', color: 'Gray' })], { seller: 'store a' }),
  order('2026-11-04', [line(30, { color: 'Dark-Green' })]),
  order(today, [line(1, { color: '绿色' }), line(1, { type: '隐私围栏', color: '棕色', size: '2’6“ x 140”' }), line(1, { type: '隐私围栏', color: '棕色', size: '30" × 140"' })], { seller: 'Store B' }),
  order('2026-11-08', [line(900)]),
  order('2026-11-31', [line(900)]),
];
const printed = projectPrintedOrders([], history);

const week = buildOrderAnalytics(printed, today, '7');
assert.equal(week.start, '2026-11-01');
assert.equal(week.end, today);
assert.deepEqual(week.today, { orders: 1, pieces: 3, recordedDays: 1 });
assert.deepEqual(week.current, { orders: 4, pieces: 43, recordedDays: 4 });
assert.deepEqual(week.allTime, { orders: 8, pieces: 62, recordedDays: 8 });
assert.deepEqual(week.previous, { start: '2026-10-25', end: '2026-10-31', orders: 3, pieces: 17, recordedDays: 3 });
assert.deepEqual(week.trend.map(day => day.pieces), [6, 0, 4, 30, 0, 0, 3]);
assert.deepEqual(week.trend.map(day => day.cumulativeOrders), [1, 1, 2, 3, 3, 3, 4]);
assert.deepEqual(week.trend.map(day => day.cumulativePieces), [6, 6, 10, 40, 40, 40, 43]);
const grey = week.rankings.variant.find(item => item.title === '直边 · 灰色 · 84″ × 84″');
assert(grey, 'Equivalent imperial displays and English color aliases have one variant row');
assert.deepEqual([grey.orders, grey.pieces, grey.recordedDays], [2, 9, 2]);
const balcony = week.rankings.variant.find(item => item.title.startsWith('隐私围栏'));
assert.deepEqual([balcony?.orders, balcony?.pieces], [1, 2]);
assert.equal(week.rankings.color.find(item => item.title === '深绿色')?.pieces, 30);
assert.equal(week.rankings.color.find(item => item.title === '绿色')?.pieces, 1);
assert.deepEqual(week.rankings.seller.map(item => [item.orders, item.pieces]), [[3, 40], [1, 3]]);
assert.equal(week.repeat.length, 1, 'A bulk order from one day alone does not create repeat demand');
assert.equal(week.repeat[0].key, grey.key);
assert.deepEqual(week.rising.map(item => [item.key, item.change, item.previousPieces]), [[grey.key, 7, 2]]);
assert.deepEqual(week.falling.map(item => [item.pieces, item.change, item.previousPieces]), [[0, -15, 15]]);

const weekly = buildOrderAnalytics(printed, today, '7', 'week');
assert.deepEqual(weekly.trend.map(item => [item.start, item.end, item.orders]), [
  ['2026-11-01', '2026-11-01', 1],
  ['2026-11-02', '2026-11-07', 3],
]);
const monthly = buildOrderAnalytics(printed, today, 'all', 'month');
assert.equal(monthly.previous, null);
assert.deepEqual(monthly.trend.map(item => [item.start, item.end, item.pieces]), [
  ['2026-10-01', '2026-10-31', 19],
  ['2026-11-01', today, 43],
]);
assert(monthly.rankings.size.some(item => item.title === '专订尺寸'), 'Keep legacy free-form dimensions visible');

const sparse = buildOrderAnalytics(printed.filter(entry => entry.date >= '2026-10-26'), today, '7');
assert.equal(sparse.previous, null, 'Do not show a comparison when earliest available data does not reach the prior range');
assert.equal(sparse.rising.length + sparse.falling.length, 0);
const empty = buildOrderAnalytics([], today, '90');
assert.equal(empty.current.orders, 0);
assert.equal(empty.allTime.pieces, 0);
assert.equal(empty.previous, null);
assert.equal(empty.trendUnit, 'week');
assert.equal(empty.trend.at(-1)?.end, today);
assert.equal(empty.trend.at(-1)?.cumulativeOrders, 0);

console.log('Order analytics checks passed for daily totals, deduplication, exact variants, comparable trends and sparse history');
