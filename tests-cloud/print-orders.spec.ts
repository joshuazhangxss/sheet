import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { historyEndpoint, readHistory, sharedHeaders, sharedPath } from './shared-orders';

test.use({ viewport: { width: 1300, height: 900 }, timezoneId: 'America/Los_Angeles' });

const lastWorksheetEndpoint = '/api/last-worksheet';
const worksheetDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', dateStyle: 'short' });

async function readLastWorksheet(api: APIRequestContext) {
  const response = await api.get(lastWorksheetEndpoint, { headers: sharedHeaders });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).worksheet as { date: string; orderIds: string[] } | null;
}

async function saveLastWorksheet(api: APIRequestContext, savedAt: Date, orderIds: string[], id = randomUUID()) {
  const date = worksheetDate.format(savedAt);
  const response = await api.post(lastWorksheetEndpoint, {
    headers: sharedHeaders,
    data: { id, date, savedAt: savedAt.toISOString(), orderIds },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return { date, orderIds };
}

test('a downloaded worksheet syncs once and survives an interrupted sync', async ({ browser, page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
  const orderId = 'PRINT-' + randomUUID().slice(0, 10).toUpperCase();
  const orderAt = async () => (await readHistory(page.request)).historicalOrders.find(order => order.order === orderId);
  const lastBeforePrint = await readLastWorksheet(page.request);
  await page.goto(sharedPath);
  const nav = page.getByRole('navigation', { name: '订单工作台导航' });
  await expect(nav.getByRole('button')).toHaveCount(5);
  await expect(nav.getByRole('button', { name: '库存', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /入库|找货/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '登录', exact: true })).toHaveCount(0);
  expect((await page.request.post('/api/warehouse/action', {
    headers: sharedHeaders, data: { id: randomUUID(), revision: 0, action: { type: 'addLot', lot: {} } },
  })).status()).toBe(404);

  const label = await PDFDocument.create();
  const font = await label.embedFont(StandardFonts.Helvetica);
  label.addPage([288, 432]).drawText('SHIPPING LABEL\nOrder ' + orderId, { x: 20, y: 380, font, size: 12, lineHeight: 18 });
  await page.locator('.bw input[type=file]').first().setInputFiles([
    { name: 'label.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await label.save()) },
    { name: 'orders.csv', mimeType: 'text/csv', buffer: Buffer.from('order-id,product-name,quantity,size,color,seller\n' + orderId + ',Straight Edge Sail,3,7 x 10,Green,Store A') },
  ]);
  await expect(page.locator('.bw-message')).toContainText('已处理 2 个文件');
  await page.getByRole('button', { name: '2 打印', exact: true }).click();
  await page.getByRole('button', { name: '预览生产工作单', exact: true }).click();
  await expect(page.getByRole('heading', { name: '生产工作单预览', exact: true })).toBeVisible();
  expect(await orderAt()).toBeUndefined();
  await page.getByRole('button', { name: '关闭预览', exact: true }).click();

  const stockRequests: string[] = [];
  let worksheetSaves = 0;
  page.on('request', request => {
    if (request.url().endsWith(lastWorksheetEndpoint) && request.method() === 'POST') worksheetSaves++;
    if (request.url().endsWith(historyEndpoint) && request.method() === 'POST') {
      const { action, id } = request.postDataJSON();
      if (action.type === 'commitWorksheet') stockRequests.push(id);
    }
  });
  await page.route('**' + historyEndpoint, route => route.request().method() === 'POST' ? route.abort() : route.continue());
  const document = page.waitForEvent('download');
  const print = page.getByRole('button', { name: '3. 打印生产工作单', exact: true });
  await print.click();
  const file = await document;
  expect(file.suggestedFilename()).toMatch(/-worksheet\.pdf$/);
  expect((await PDFDocument.load(await readFile((await file.path())!))).getPageCount()).toBe(1);
  await expect(page.locator('.bw-message')).toContainText('已保存在此浏览器');
  await expect(page.locator('.bw-message')).toContainText('共享订单连接中断');
  const stockResult = page.getByRole('region', { name: '库存处理结果' });
  await expect(stockResult).toContainText('库存待同步');
  expect(stockRequests).toHaveLength(1);
  expect(await orderAt()).toBeUndefined();
  expect(await readLastWorksheet(page.request)).toEqual(lastBeforePrint);
  expect(worksheetSaves).toBe(0);
  await page.unroute('**' + historyEndpoint);

  // Restore the connection after the failed write, without another print or a manual retry.
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(stockResult).toContainText('成品库存已扣减');
  expect(stockRequests).toEqual([stockRequests[0], stockRequests[0]]);
  await expect.poll(orderAt).toMatchObject({ order: orderId, source: 'worksheet', lines: [expect.objectContaining({ required: 3 })] });
  expect((await readLastWorksheet(page.request))?.orderIds).toEqual([orderId]);
  expect(worksheetSaves).toBe(1);
  await page.getByRole('button', { name: '每日记录', exact: true }).click();
  const sync = page.getByRole('button', { name: '同步本机记录', exact: true });
  const synced = await readHistory(page.request);
  await sync.click();
  await expect(sync).toBeEnabled();
  expect(await readHistory(page.request)).toEqual(synced);

  const phone = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await phone.goto(sharedPath);
    const daily = phone.getByRole('region', { name: '每日订单', exact: true });
    await expect(daily.getByRole('heading', { name: orderId, exact: true })).toBeVisible();
    await phone.getByRole('button', { name: '经营分析', exact: true }).tap();
    const report = phone.getByRole('region', { name: '经营分析', exact: true });
    await report.getByRole('button', { name: '今天', exact: true }).tap();
    await expect(report.getByLabel('订单件数').locator('dd').first()).not.toHaveText('0 单');
  } finally {
    await phone.close();
  }

  const reprint = page.waitForEvent('download');
  await print.click();
  const duplicate = page.waitForEvent('dialog');
  const reprintClick = page.getByRole('button', { name: '只补打，不保存', exact: true }).click();
  const duplicateDialog = await duplicate;
  expect(duplicateDialog.message()).toContain(orderId);
  await duplicateDialog.accept();
  await reprintClick;
  await reprint;
  expect(stockRequests).toHaveLength(2);
  expect(worksheetSaves).toBe(1);
  expect(await readHistory(page.request)).toEqual(synced);
});

test('all print options check the latest cloud worksheet from another workstation', async ({ page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
  const orders = Array.from({ length: 2 }, () => 'PRINT-' + randomUUID().slice(0, 10).toUpperCase());
  const [orderId, earlierOrderId] = orders;
  await page.clock.setFixedTime(new Date(Date.now() + 4 * 24 * 60 * 60 * 1000));
  const synced = page.waitForResponse(response => response.url().endsWith(historyEndpoint) && response.request().method() === 'GET' && response.ok());
  await page.goto(sharedPath);
  await synced;

  const label = await PDFDocument.create();
  for (const order of orders) {
    label.addPage([288, 432]).drawText('SHIPPING LABEL\nOrder ' + order, { x: 20, y: 380, size: 12, lineHeight: 18 });
  }
  await page.locator('.bw input[type=file]').first().setInputFiles([
    { name: 'label.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await label.save()) },
    { name: 'orders.csv', mimeType: 'text/csv', buffer: Buffer.from([
      'order-id,product-name,quantity,size,color,seller',
      ...orders.map(order => `${order},Straight Edge Sail,3,7 x 10,Green,Store A`),
    ].join('\n')) },
  ]);
  await expect(page.locator('.bw-message')).toContainText('已处理 2 个文件');
  await page.getByRole('button', { name: '2 打印', exact: true }).click();
  await expect(page.getByRole('heading', { name: '打印中心', exact: true })).toBeVisible();

  // The shared save happens while this browser is already open. A delayed older save must not replace it.
  const oldSave = new Date();
  const oldId = randomUUID();
  const earlier = await saveLastWorksheet(page.request, oldSave, [earlierOrderId], oldId);
  expect(await readLastWorksheet(page.request)).toEqual(earlier);
  const savedAt = new Date(Math.max(Date.now(), oldSave.getTime() + 1));
  const latest = await saveLastWorksheet(page.request, savedAt, [orderId]);
  await saveLastWorksheet(page.request, oldSave, [earlierOrderId], oldId);
  expect(await readLastWorksheet(page.request)).toEqual(latest);
  const afterSeed = await readHistory(page.request);
  let downloads = 0;
  let writes = 0;
  page.on('download', () => downloads++);
  page.on('request', request => {
    if (request.method() === 'POST' && [historyEndpoint, lastWorksheetEndpoint].includes(new URL(request.url()).pathname)) writes++;
  });
  await page.getByLabel('选择补打 1', { exact: true }).check();
  for (const name of ['打印全部标签 PDF', '打印标签＋裁剪信息条', '2. 打印顺序对照单', '只补打选中的标签（1）', '3. 打印生产工作单']) {
    const warning = page.waitForEvent('dialog');
    const click = page.getByRole('button', { name, exact: true }).click();
    const dialog = await warning;
    expect(dialog.message()).toContain(orderId);
    expect(dialog.message()).toContain(`与上次云端工作单（${latest.date}）重复`);
    expect(dialog.message()).not.toContain(earlierOrderId);
    await dialog.dismiss();
    await click;
    await expect(page.locator('.bw-message')).toContainText('已取消打印');
  }
  await page.getByRole('button', { name: '每日记录', exact: true }).click();
  await expect(page.getByRole('region', { name: '每日订单记录' }).locator('details')).toHaveCount(0);
  expect(downloads).toBe(0);
  expect(writes).toBe(0);
  expect(await readHistory(page.request)).toEqual(afterSeed);
  expect(await readLastWorksheet(page.request)).toEqual(latest);

  await page.route('**' + lastWorksheetEndpoint, route => route.abort());
  const labels = page.getByRole('button', { name: '打印全部标签 PDF', exact: true });
  const warning = page.waitForEvent('dialog');
  const click = labels.click();
  const dialog = await warning;
  expect(dialog.message()).toContain('暂时无法核对上次云端工作单');
  await dialog.dismiss();
  await click;
  expect(downloads).toBe(0);

  const offlineWarning = page.waitForEvent('dialog');
  const offlineDownload = page.waitForEvent('download');
  const continueClick = labels.click();
  await (await offlineWarning).accept();
  await continueClick;
  expect((await offlineDownload).suggestedFilename()).toMatch(/-labels\.pdf$/);
  expect(writes).toBe(0);
});
