import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import * as XLSX from 'xlsx';
import { inventoryItemId, type InventorySnapshot, type InventorySpec } from '../src/lib/inventory';
import { readHistory, sharedHeaders, sharedPath } from './shared-orders';

const stockEndpoint = '/api/inventory';
test.use({ viewport: { width: 1280, height: 880 }, timezoneId: 'America/Los_Angeles' });

function finished(warehouse: 'A' | 'C', location: string, size: string, color: string): InventorySpec {
  return { kind: 'finished', warehouse, location, type: '直边', color, size };
}

async function stock(request: APIRequestContext): Promise<InventorySnapshot> {
  const response = await request.get(stockEndpoint, { headers: sharedHeaders });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function add(request: APIRequestContext, item: InventorySpec, quantity: number) {
  const response = await request.post(stockEndpoint, {
    headers: sharedHeaders, data: { id: randomUUID(), action: 'add', item, quantity },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test('shared stock records reconcile on phones and export both units to Excel', async ({ page, browser, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
  const location = `Test ${randomUUID().slice(0, 8)}`;
  const rollLocation = `Roll ${randomUUID().slice(0, 8)}`;
  const roll: InventorySpec = { kind: 'roll', warehouse: 'C', location: rollLocation, color: '灰色', size: '', material: '' };
  const item = finished('A', location, '2′5″ × 2′10″ × 4', '灰色');
  for (const method of ['GET', 'POST'] as const) {
    const retired = await page.request.fetch('/api/order-inbox', {
      headers: sharedHeaders, method, ...(method === 'POST' ? { data: { id: randomUUID(), type: 'text', text: 'Test' } } : {}),
    });
    expect(retired.status()).toBe(404);
  }
  const initialHistory = await readHistory(page.request);
  await page.goto(sharedPath);
  await expect(page.getByRole('region', { name: '手机补单收件箱', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '库存', exact: true }).click();
  const area = page.getByRole('region', { name: '库存', exact: true });
  await area.getByRole('button', { name: '登记库存', exact: true }).click();
  const form = page.getByRole('dialog', { name: '登记库存', exact: true });
  await form.getByRole('combobox', { name: '仓库', exact: true }).selectOption('A');
  await form.getByRole('combobox', { name: '产品类型', exact: true }).selectOption('直边');
  const finishedColor = form.getByRole('combobox', { name: '颜色', exact: true });
  await expect(finishedColor.locator('option').filter({ hasText: /^(红色|橙色|紫色)$/ })).toHaveCount(0);
  await expect(finishedColor.locator('option[value="白色"]')).toHaveCount(1);
  await finishedColor.selectOption('灰色');
  await form.getByLabel('库位', { exact: true }).fill(location);
  const firstSide = form.getByLabel('第一边', { exact: true });
  await firstSide.fill('2.12 × 2.10 × 4');
  await expect(form.getByLabel('第二边', { exact: true })).toHaveValue('2.10');
  await expect(form.getByLabel('第三边', { exact: true })).toHaveValue('4');
  await form.getByLabel('数量', { exact: true }).fill('2');
  await form.getByRole('button', { name: '确认入库', exact: true }).click();
  await expect(form.getByRole('alert')).toContainText('0 到 11 英寸');
  await firstSide.fill('2.5');
  await form.getByRole('button', { name: '确认入库', exact: true }).click();
  await expect(form).toHaveCount(0);

  await add(page.request, finished('A', location.toLowerCase(), '29″ × 34″ × 48″', 'Grey'), 3);
  const found = (await stock(page.request)).items.filter(row => row.id === inventoryItemId(item));
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ size: item.size, quantity: 5 });

  const phone = await browser.newPage({ baseURL, viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  try {
    await phone.goto(sharedPath);
    const nav = phone.getByRole('navigation', { name: '订单工作台导航' });
    await expect(nav.getByRole('button', { name: '手机补单', exact: true })).toHaveCount(0);
    const shortcut = nav.getByRole('button', { name: '登记库存', exact: true });
    const phoneForm = phone.getByRole('dialog', { name: '登记库存', exact: true });
    await shortcut.tap();
    await expect(phoneForm).toBeVisible();
    await phoneForm.getByRole('button', { name: '取消', exact: true }).tap();
    await expect(phoneForm).toHaveCount(0);
    await shortcut.tap();
    await phoneForm.getByRole('combobox', { name: '库存类型', exact: true }).selectOption('roll');
    await phoneForm.getByRole('combobox', { name: '仓库', exact: true }).selectOption('C');
    const rollColor = phoneForm.getByRole('combobox', { name: '颜色', exact: true });
    await expect(rollColor.locator('option').filter({ hasText: /^(白色|红色|橙色|紫色)$/ })).toHaveCount(0);
    await rollColor.selectOption(roll.color);
    await expect(phoneForm.getByLabel('材质', { exact: true })).toHaveCount(0);
    await expect(phoneForm.getByLabel('卷材规格', { exact: true })).toHaveValue('');
    await phoneForm.getByLabel('库位', { exact: true }).fill(rollLocation);
    await phoneForm.getByLabel('数量', { exact: true }).fill('4');
    await phoneForm.getByRole('button', { name: '确认入库', exact: true }).tap();
    await expect(phoneForm).toHaveCount(0);
    expect((await stock(phone.request)).items.find(row => row.id === inventoryItemId(roll))).toMatchObject({ ...roll, quantity: 4 });
    await expect(nav.getByRole('button', { name: '库存', exact: true })).toHaveAttribute('aria-current', 'page');
    const phoneStock = phone.getByRole('region', { name: '库存', exact: true });
    await phoneStock.getByLabel('搜索库存', { exact: true }).fill(location);
    await phoneStock.getByRole('button', { name: /调整库存/ }).tap();
    const adjust = phone.getByRole('dialog', { name: '调整库存', exact: true });
    await adjust.getByRole('button', { name: '盘点', exact: true }).tap();
    await adjust.getByLabel('数量', { exact: true }).fill('0');
    await adjust.getByRole('button', { name: '保存调整', exact: true }).tap();
    await expect(adjust).toHaveCount(0);
    expect((await stock(phone.request)).items.find(row => row.id === inventoryItemId(item))?.quantity).toBe(0);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  } finally { await phone.close(); }

  // The workbook covers both warehouses even when one warehouse is selected on-screen.
  await area.getByRole('button', { name: 'C 仓', exact: true }).click();
  const file = page.waitForEvent('download');
  await area.getByRole('button', { name: '导出 Excel', exact: true }).click();
  const exportFile = await file;
  expect(exportFile.suggestedFilename()).toMatch(/^库存_\d{4}-\d{2}-\d{2}\.xlsx$/);
  const book = XLSX.read(await readFile((await exportFile.path())!), { type: 'buffer' });
  expect(book.SheetNames).toEqual(['成品', '原料卷']);
  const findExport = (sheet: string, field: string) =>
    XLSX.utils.sheet_to_json<(string | number)[]>(book.Sheets[sheet], { header: 1 }).find(row => row.includes(field));
  const shelfRow = findExport('成品', location);
  const rollRow = findExport('原料卷', rollLocation);
  expect(shelfRow).toEqual(['A', '直边', '灰色', item.size, location, 0]);
  expect(rollRow).toEqual(['C', '', '灰色', '', rollLocation, 4]);
  expect(await readHistory(page.request)).toEqual(initialHistory);
});

test('printing a saved worksheet consumes A before C once and leaves roll counts stable', async ({ page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
  const size = `7x${15 + randomInt(1, 800000) / 1000000}`;
  const orderA = `STOCK-${randomUUID().slice(0, 8)}`;
  const orderB = `STOCK-${randomUUID().slice(0, 8)}`;
  const pieces: [InventorySpec, number, number][] = [
    [finished('A', 'A-10', size, '灰色'), 2, 2],
    [finished('A', 'A-2', size, '灰色'), 1, 0],
    [finished('C', '', size, '灰色'), 5, 5],
    [finished('A', '', size, '黑色'), 2, 0],
    [finished('C', '', size, '黑色'), 1, 0],
    [{ kind: 'roll', warehouse: 'A', location: '', material: '布料', color: '黑色', size }, 8, 8],
  ];
  for (const [spec, qty] of pieces) await add(page.request, spec, qty);
  const balances = (state: InventorySnapshot) => pieces.map(([spec]) => state.items.find(item => item.id === inventoryItemId(spec))?.quantity);
  await page.goto(sharedPath);
  const pdf = await PDFDocument.create();
  for (const order of [orderA, orderB]) {
    pdf.addPage([288, 432]).drawText(`SHIPPING LABEL\nOrder ${order}`, { x: 20, y: 380, size: 12, lineHeight: 18 });
  }
  await page.locator('.bw input[type=file]').first().setInputFiles([
    { name: 'labels.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) },
    { name: 'orders.csv', mimeType: 'text/csv', buffer: Buffer.from([
      'order-id,product-name,quantity,size,color,seller',
      `${orderA},Straight Edge Shade Sail,1,${size},Grey,Shop`,
      `${orderB},Straight Edge Shade Sail,5,${size},Black,Shop`,
    ].join('\n')) },
  ]);
  await expect(page.locator('.bw-message')).toContainText('本批已匹配 2 张');
  await page.getByRole('button', { name: '2 打印', exact: true }).click();
  await page.getByRole('button', { name: '预览生产工作单', exact: true }).click();
  await expect(page.getByRole('heading', { name: '生产工作单预览', exact: true })).toBeVisible();
  expect(balances(await stock(page.request))).toEqual(pieces.map(([, qty]) => qty));
  await page.getByRole('button', { name: '关闭预览', exact: true }).click();

  const print = page.getByRole('button', { name: '3. 打印生产工作单', exact: true });
  const file = page.waitForEvent('download');
  await print.click();
  await file;
  const result = page.getByRole('region', { name: '库存处理结果', exact: true });
  await expect(result).toContainText('已扣减 4 件');
  await expect(result).toContainText(/缺货.*2\s*件|缺\s*2\s*件/);
  const after = await stock(page.request);
  expect(balances(after)).toEqual(pieces.map(([, , remaining]) => remaining));
  expect((await readHistory(page.request)).historicalOrders.filter(order => [orderA, orderB].includes(order.order))).toHaveLength(2);
  const reprint = page.waitForEvent('download');
  await print.click();
  const warning = page.waitForEvent('dialog');
  const reprintClick = page.getByRole('button', { name: '只补打，不保存', exact: true }).click();
  const duplicate = await warning;
  expect(duplicate.message()).toContain(orderA);
  await duplicate.accept();
  await reprintClick;
  await reprint;
  expect(await stock(page.request)).toEqual(after);
});
