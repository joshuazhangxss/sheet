import { expect, test, type Page } from '@playwright/test';
import type { HistoricalOrder, HistoricalOrderLine } from '../src/lib/historyArchive';
import { historyEndpoint, sharedPath } from './shared-orders';

const today = '2026-11-23';
const oldDate = '2026-08-04';
const repeated = '113-1234567-1234567';
const shop = 'Test Shop';
const secondShop = 'Side Shop';

function line(id: string, required: number, values: Partial<HistoricalOrderLine> = {}): HistoricalOrderLine {
  return { id, type: '直边', color: '灰色', size: '7x7', sku: '', product: '', required, note: '', ...values };
}

function order(date: string, number: string, lines: HistoricalOrderLine[], seller = shop): HistoricalOrder {
  return { order: number, seller, date, updatedAt: `${date}T21:00:00.000Z`, lines };
}

const ringSize = { type: '直边加环', color: '米色', size: '9x9' };
const oldOrder = order(oldDate, 'EARLY-1', [line('early', 3, { color: '黑色', size: '10x10' })]);
const history = [
  oldOrder,
  order('2026-09-25', 'PRIOR-1', [line('prior-grey', 2)]),
  order('2026-10-03', 'PRIOR-2', [line('prior-ring-1', 5, ringSize)]),
  order('2026-10-20', 'PRIOR-3', [line('prior-ring-2', 4, ringSize)]),
  order('2026-10-25', repeated, [line('before-reprint', 99)], ''),
  order('2026-11-05', repeated.replaceAll('-', '–'), [line('reprint-a', 3, { color: 'Grey' }), line('reprint-b', 2, { size: "7′ × 7′" })]),
  order('2026-11-19', 'SECOND-1', [line('equivalent', 4, { size: '84″ × 84″', color: 'Gray' })], 'test shop'),
  order('2026-11-21', 'GREEN-1', [line('green', 2, { color: '绿色', size: '11x12' })], secondShop),
  order(today, 'TODAY-1', [line('today-grey', 3), line('today-white', 1, { color: 'white', size: '2′6″ × 140″', type: '隐私围栏' })]),
  order('2026-11-24', 'FUTURE-1', [line('future', 300)]),
];

async function openAnalysis(page: Page, historicalOrders: HistoricalOrder[]) {
  await page.clock.setFixedTime(new Date(`${today}T20:00:00Z`));
  await page.route(url => url.pathname === historyEndpoint, route => route.fulfill({
    json: { state: { revision: 1, jobs: [], historicalOrders } },
  }));
  await page.goto(sharedPath);
  const nav = page.getByRole('navigation', { name: '订单工作台导航' });
  await nav.getByRole('button', { name: '经营分析', exact: true }).click();
  const analysis = page.getByRole('region', { name: '经营分析', exact: true });
  await expect(analysis).toBeVisible();
  return { nav, analysis, totals: analysis.getByLabel('订单件数', { exact: true }).locator('dd') };
}

for (const width of [320, 1300]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: width === 320 ? 660 : 900 }, isMobile: width === 320, hasTouch: width === 320 });

    test('compares orders and cumulative quantities without inventory controls or writes', async ({ page, baseURL }) => {
      expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
      const errors: string[] = [];
      const writes: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes.push(request.method());
      });
      const { nav, analysis, totals } = await openAnalysis(page, history);
      await expect(nav.getByRole('button')).toHaveCount(5);
      await expect(nav.getByRole('button', { name: '库存', exact: true })).toBeVisible();
      await expect(nav.getByRole('button', { name: '上传与打印', exact: true })).toBeVisible();
      await expect(totals).toHaveText(['4 单', '15 件']);
      const comparison = analysis.getByRole('group', { name: '与上一期比较' });
      await expect(comparison).toContainText('增加 1 单');
      await expect(comparison).toContainText('增加 4 件');
      await expect(analysis).toContainText('已累计8 单');

      const trend = analysis.getByRole('region', { name: '订单趋势', exact: true });
      const dayRow = trend.getByRole('listitem').filter({ has: page.locator('[title="2026-11-21 – 2026-11-21"]') });
      await expect(dayRow).toContainText('2 件');
      await trend.getByRole('button', { name: '累计', exact: true }).click();
      await expect(dayRow).toContainText('11 件');
      await trend.getByRole('checkbox', { name: '显示无记录时段' }).check();
      await expect(trend.getByText('无记录', { exact: true }).first()).toBeVisible();
      await trend.getByRole('combobox', { name: '趋势周期' }).selectOption('month');
      await expect(trend.getByRole('listitem')).toHaveCount(2);
      await expect(trend.getByRole('listitem').first()).toContainText('15 件');

      const ranking = analysis.getByRole('region', { name: '热销排行', exact: true });
      await expect(ranking.getByRole('listitem').first()).toContainText(/直边.*灰色.*12\s*件\s*3\s*单/);
      await ranking.getByRole('combobox', { name: '排名分类' }).selectOption('seller');
      await expect(ranking.getByRole('listitem').first()).toContainText(/Test Shop\s*13\s*件\s*3\s*单/);
      const demand = analysis.getByRole('region', { name: '规格需求', exact: true });
      await expect(demand).toContainText('3 天有记录');
      await demand.getByRole('button', { name: '查看变化', exact: true }).click();
      await expect(demand.getByRole('listitem').filter({ hasText: /直边加环/ })).toContainText('减少 9 件');
      await expect(demand.getByRole('listitem').filter({ hasText: /上期 2 件/ })).toContainText('增加 10 件');

      const dates = analysis.getByRole('group', { name: '统计日期范围', exact: true });
      const week = dates.getByRole('button', { name: '近7天', exact: true });
      await week.focus();
      await page.keyboard.press('Enter');
      await expect(week).toHaveAttribute('aria-pressed', 'true');
      await expect(totals).toHaveText(['3 单', '10 件']);
      await dates.getByRole('button', { name: '今天', exact: true }).click();
      await expect(totals).toHaveText(['1 单', '4 件']);
      await dates.getByRole('button', { name: '近90天', exact: true }).click();
      await expect(totals).toHaveText(['7 单', '26 件']);
      await expect(trend.getByRole('combobox', { name: '趋势周期' })).toHaveValue('week');
      await dates.getByRole('button', { name: '全部', exact: true }).click();
      await expect(totals).toHaveText(['8 单', '29 件']);

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await nav.getByRole('button', { name: '每日订单', exact: true }).click();
      const dayOrders = page.getByRole('region', { name: '每日订单', exact: true });
      const date = dayOrders.getByRole('combobox', { name: '选择订单日期' });
      await expect(date).toHaveValue(today);
      await expect(dayOrders.getByText('1 单 · 4 件', { exact: true })).toBeVisible();
      await date.selectOption('2026-10-25');
      await expect(dayOrders.getByText('1 单 · 5 件', { exact: true })).toBeVisible();
      await date.selectOption(oldDate);
      await expect(dayOrders.getByRole('heading', { name: 'EARLY-1', exact: true })).toBeVisible();
      await expect(date.locator('option[value="2026-11-24"]')).toHaveCount(0);
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    });
  });
}

test('offers older history without fabricating current demand or comparisons', async ({ page }) => {
  const { analysis, totals } = await openAnalysis(page, [oldOrder]);
  await expect(totals).toHaveText(['1 单', '3 件']);
  await expect(analysis.getByRole('group', { name: '与上一期比较' })).toHaveCount(0);
  await expect(analysis.getByRole('region', { name: '规格需求' })).toHaveCount(0);
  const dates = analysis.getByRole('group', { name: '统计日期范围', exact: true });
  await dates.getByRole('button', { name: '近30天', exact: true }).click();
  await expect(totals).toHaveText(['0 单', '0 件']);
  await expect(analysis.getByRole('heading', { name: '这段时间没有打印记录', exact: true })).toBeVisible();
  await analysis.getByRole('button', { name: '查看全部记录', exact: true }).click();
  await expect(totals).toHaveText(['1 单', '3 件']);
});

test('daily search matches equivalent dimensions and archive order punctuation', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 660 });
  const archivedNumber = repeated.replaceAll('-', '–');
  const { nav } = await openAnalysis(page, [
    order(today, archivedNumber, [line('imperial', 4, { size: '84″ × 84″' })]),
    order(today, '123X456', [line('long', 1, { size: '17 x 7', note: 'a'.repeat(180) })]),
  ]);
  await nav.getByRole('button', { name: '每日订单', exact: true }).click();
  const daily = page.getByRole('region', { name: '每日订单', exact: true });
  const search = daily.getByRole('searchbox', { name: '搜索每日订单' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  for (const query of ['7x7 test shop', "7′ × 7′", repeated, repeated.replaceAll('-', '')]) {
    await search.fill(query);
    await expect(daily.getByRole('article')).toHaveCount(1);
    await expect(daily.getByRole('heading', { name: archivedNumber, exact: true })).toBeVisible();
    await expect(daily.getByText('1 单 · 4 件', { exact: true })).toBeVisible();
  }
  await search.fill('123X456');
  await expect(daily.getByRole('heading', { name: '123X456', exact: true })).toBeVisible();
  await search.fill('7 x 8');
  await expect(daily.getByText('没有匹配的订单', { exact: true })).toBeVisible();
});

test('today rolls over even when the shared history revision stays unchanged', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-24T07:58:00Z') });
  await page.clock.pauseAt(new Date('2026-11-24T07:59:30Z'));
  await page.route(url => url.pathname === historyEndpoint, route => {
    if (new URL(route.request().url()).searchParams.has('revision')) {
      return route.fulfill({ json: { unchanged: true } });
    }
    return route.fulfill({ json: { state: { revision: 1, jobs: [], historicalOrders: [
      order(today, 'MIDNIGHT-OLD', [line('old', 2)]),
      order('2026-11-24', 'MIDNIGHT-NEW', [line('new', 4)]),
    ] } } });
  });
  await page.goto(sharedPath);
  const nav = page.getByRole('navigation', { name: '订单工作台导航' });
  await nav.getByRole('button', { name: '每日订单', exact: true }).click();
  const daily = page.getByRole('region', { name: '每日订单', exact: true });
  const date = daily.getByRole('combobox', { name: '选择订单日期' });
  await expect(date).toHaveValue(today);
  await expect(daily.getByRole('heading', { name: 'MIDNIGHT-OLD', exact: true })).toBeVisible();

  await page.clock.fastForward(45_000);
  await expect(date).toHaveValue('2026-11-24');
  await expect(daily.getByRole('heading', { name: 'MIDNIGHT-NEW', exact: true })).toBeVisible();
});
