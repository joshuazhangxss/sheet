import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { HistoricalOrder } from '../src/lib/historyArchive';
import { maxSharedHistoryRequestBytes, maxSharedOrdersPerRequest } from '../src/lib/sharedOrderLimits';
import { historyEndpoint, readHistory, sharedHeaders, sharedPath } from './shared-orders';

const firstDay = '2022-01-02';
const nextDay = '2022-01-03';

function order(number: string, date: string, pieces: number, values: Partial<HistoricalOrder> = {}): HistoricalOrder {
  return {
    order: number, seller: 'Test Shop', date, updatedAt: date + 'T16:00:00.000Z',
    lines: [{ id: 'test-line', type: '直边', color: '绿色', size: '7 x 13', product: 'Straight Edge Sail', sku: '', note: '', required: pieces }],
    ...values,
  };
}

test('importing old history keeps the earliest date, prefers saved print corrections, and can be repeated', async ({ page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
  expect((await page.request.get(historyEndpoint)).status()).toBe(401);

  const number = '112-' + randomInt(1_000_000, 10_000_000) + '-' + randomInt(1_000_000, 10_000_000);
  const imported = order(number.replaceAll('-', '–'), firstDay, 10, { seller: '' });
  const newer = order(number, nextDay, 4, { source: 'worksheet', printedBy: 'Test operator' });
  const latestOldCopy = order(number, nextDay, 60, { updatedAt: '2023-01-01T12:00:00.000Z' });
  const submit = async (orders: HistoricalOrder[]) => {
    const response = await page.request.post(historyEndpoint, { headers: sharedHeaders, data: { id: randomUUID(), action: { type: 'archiveHistory', orders } } });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const start = await readHistory(page.request);
  await submit([newer]);

  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(sharedPath);
  await page.getByRole('button', { name: '每日记录', exact: true }).click();
  await page.locator('.bw input[accept*="json"]').setInputFiles({
    name: 'history.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'warehouse-daily-history-v1', orders: [imported, latestOldCopy] })),
  });
  const read = () => readHistory(page.request);
  await expect.poll(async () => (await read()).revision).toBe(start.revision + 2);
  const after = await read();
  const copies = after.historicalOrders.filter(saved => saved.order === number);
  expect(copies).toEqual([{ ...newer, date: firstDay }]);
  expect(after.jobs).toEqual(start.jobs);
  expect(after).not.toHaveProperty('lots');

  await submit([imported, latestOldCopy, newer]);
  expect(await read()).toEqual(after);

  await page.getByRole('button', { name: '每日订单', exact: true }).click();
  await page.getByLabel('选择订单日期').selectOption(firstDay);
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: number, exact: true }) });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('4 件');
  await expect(card).toContainText('Test operator');
});

test('backs up long Unicode product titles across size-limited sync requests', async ({ page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
  const product = '庭院户外防晒网'.repeat(360);
  const orders = Array.from({ length: maxSharedOrdersPerRequest }, (_, index) => {
    const record = order(`LARGE-BACKUP-${index}`, firstDay, 1);
    return { ...record, lines: Array.from({ length: 4 }, (_, line) => ({ ...record.lines[0], id: String(line), product })) };
  });
  const file = Buffer.from(JSON.stringify({ format: 'warehouse-daily-history-v1', orders }));
  expect(file.length).toBeGreaterThan(maxSharedHistoryRequestBytes);
  const sent: { size: number; ids: string[] }[] = [];
  await page.route(`**${historyEndpoint}`, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataBuffer()!;
    const request = JSON.parse(body.toString('utf8')) as { action: { orders: HistoricalOrder[] } };
    sent.push({ size: body.length, ids: request.action.orders.map(record => record.order) });
    return body.length > maxSharedHistoryRequestBytes
      ? route.fulfill({ status: 413, json: { error: '内容过大，请拆分批次' } })
      : route.fulfill({ json: { archiveApplied: true } });
  });
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(sharedPath);
  await page.getByRole('button', { name: '每日记录', exact: true }).click();
  await page.locator('.bw input[accept*="json"]').setInputFiles({
    name: 'long-product-history.json', mimeType: 'application/json', buffer: file,
  });
  await expect(page.locator('.bw-message')).toContainText(`已提交 ${orders.length} 条历史订单`);
  expect(sent.length).toBeGreaterThan(1);
  expect(sent.every(batch => batch.size <= maxSharedHistoryRequestBytes)).toBe(true);
  expect(sent.flatMap(batch => batch.ids)).toEqual(orders.map(record => record.order));
});
