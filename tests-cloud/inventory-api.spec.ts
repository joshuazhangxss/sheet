import { randomUUID, randomInt } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import type { HistoricalOrder } from '../src/lib/historyArchive';
import { inventoryItemId, type InventoryOperation, type InventorySnapshot, type InventorySpec } from '../src/lib/inventory';
import { historyEndpoint, readHistory, sharedHeaders } from './shared-orders';

const endpoint = '/api/inventory';

function example(order: string, size: string, required: number): HistoricalOrder {
  return {
    order, seller: 'Test Shop', date: '2026-11-26', updatedAt: '2026-11-26T16:00:00.000Z', source: 'worksheet',
    lines: [{ id: 'test-line', type: '直边', color: 'Grey', size, sku: '', product: '', note: '', required }],
  };
}

function finished(size = `${randomInt(1000, 10000)} x 9`): InventorySpec {
  return { kind: 'finished', type: '直边', warehouse: 'A', location: `2-${randomUUID().slice(0, 8)}`, color: '灰色', size };
}

async function readInventory(request: APIRequestContext): Promise<InventorySnapshot> {
  const response = await request.get(endpoint, { headers: sharedHeaders });
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json();
}

function change(request: APIRequestContext, data: Omit<InventoryOperation, 'id'> & { id?: string }) {
  return request.post(endpoint, { headers: sharedHeaders, data: { ...data, id: data.id ?? randomUUID() } });
}

async function commit(request: APIRequestContext, orders: HistoricalOrder[], id = randomUUID(), type = 'commitWorksheet') {
  const response = await request.post(historyEndpoint, { headers: sharedHeaders, data: { id, action: { orders, type } } });
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json();
}

test('manual inventory validates balances and protects concurrent counts and retries', async ({ request, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
  expect((await request.get(endpoint)).status()).toBe(401);
  const spec = finished();
  const id = inventoryItemId(spec);
  const row = async () => (await readInventory(request)).items.find(item => item.id === id)!;
  const action = { item: spec, quantity: 3, action: 'add' as const, id: randomUUID() };
  const duplicate = await Promise.all([change(request, action), change(request, action)]);
  expect(duplicate.map(response => response.status())).toEqual([200, 200]);
  expect((await row()).quantity).toBe(3);
  expect((await change(request, { ...action, quantity: 2 })).status()).toBe(409);
  expect((await change(request, { item: spec, action: 'subtract', quantity: 4 })).status()).toBe(409);
  expect((await change(request, { item: spec, action: 'add', quantity: 0 })).status()).toBe(400);
  expect((await change(request, { item: spec, action: 'count', quantity: 1 })).status()).toBe(400);

  const revision = (await row()).revision;
  const counts = await Promise.all([1, 2].map(quantity => change(request, { item: spec, action: 'count', quantity, expectedRevision: revision })));
  expect(counts.map(response => response.status()).sort()).toEqual([200, 409]);
  expect([1, 2]).toContain((await row()).quantity);
  const additions = await Promise.all([3, 4].map(quantity => change(request, { item: spec, action: 'add', quantity })));
  expect(additions.map(response => response.status())).toEqual([200, 200]);
  expect([8, 9]).toContain((await row()).quantity);

  const current = await row();
  const zero = await change(request, { item: spec, action: 'count', quantity: 0, expectedRevision: current.revision });
  expect(zero.ok()).toBe(true);
  expect((await row()).quantity).toBe(0);
});

test('first worksheet uses A then C finished stock exactly once and records shortages', async ({ request }) => {
  const a2 = finished() as Extract<InventorySpec, { kind: 'finished' }>;
  const a10 = { ...a2, location: a2.location.replace(/^2-/, '10-') };
  const c1 = { ...a2, warehouse: 'C' as const, location: a2.location.replace(/^2-/, '1-') };
  const roll: InventorySpec = { kind: 'roll', warehouse: 'A', location: a2.location, material: '测试卷', color: a2.color, size: a2.size };
  for (const [item, quantity] of [[a2, 1], [a10, 3], [c1, 2], [roll, 8]] as const) {
    const response = await change(request, { item, action: 'add', quantity });
    expect(response.ok(), await response.text()).toBe(true);
  }
  const get = async () => {
    const { items } = await readInventory(request);
    return [a2, a10, c1, roll].map(item => items.find(row => row.id === inventoryItemId(item))!.quantity);
  };
  const equivalentSize = `${Number(a2.size.split(' ')[0]) * 12}" × 108"`;
  const batch = example(`order-${randomUUID()}`, equivalentSize, 2);
  const requestId = randomUUID();
  const first = await commit(request, [batch], requestId);
  expect(first).toEqual({ archiveApplied: true, inventory: { deducted: 2, shortages: [] } });
  expect(await get()).toEqual([0, 2, 2, 8]);
  expect(await commit(request, [batch], requestId)).toEqual(first);
  expect((await commit(request, [batch])).inventory.deducted).toBe(0);
  const corrected = { ...batch, updatedAt: '2026-11-26T16:01:00.000Z',
    lines: batch.lines.map(line => ({ ...line, required: 4 })) };
  expect((await commit(request, [corrected])).inventory.deducted).toBe(0);
  expect(await get()).toEqual([0, 2, 2, 8]);
  expect((await readHistory(request)).historicalOrders.find(order => order.order === batch.order)?.lines[0].required).toBe(4);

  const archived = example(`archive-${randomUUID()}`, a2.size, 2);
  await commit(request, [archived], randomUUID(), 'archiveHistory');
  expect((await commit(request, [archived])).inventory.deducted).toBe(0);
  expect(await get()).toEqual([0, 2, 2, 8]);

  const short = example(`shortage-${randomUUID()}`, a2.size, 9);
  const shortCommit = await commit(request, [short]);
  expect(shortCommit.inventory).toEqual({ deducted: 4, shortages: [expect.objectContaining({ order: short.order, requested: 9, available: 4, deducted: 4, shortage: 5 })] });
  expect(await get()).toEqual([0, 0, 0, 8]);

  const emptyOrder = example(`empty-${randomUUID()}`, a2.size, 1);
  expect((await commit(request, [emptyOrder])).inventory).toEqual({ deducted: 0, shortages: [expect.objectContaining({ order: emptyOrder.order, shortage: 1 })] });
  const restock = await change(request, { item: a2, action: 'add', quantity: 5 });
  expect(restock.ok()).toBe(true);
  expect((await commit(request, [short, emptyOrder])).inventory).toEqual({ deducted: 0, shortages: [] });
  expect(await get()).toEqual([5, 0, 0, 8]);

  const concurrent = example(`parallel-${randomUUID()}`, a2.size, 1);
  const results = await Promise.all([commit(request, [concurrent]), commit(request, [concurrent])]);
  expect(results.map(result => result.inventory.deducted).sort()).toEqual([0, 1]);
  expect(await get()).toEqual([4, 0, 0, 8]);
  const history = await readHistory(request);
  expect(history.historicalOrders.filter(order => order.order === concurrent.order)).toHaveLength(1);
  expect(history.historicalOrders.some(order => order.order === emptyOrder.order)).toBe(true);
});
