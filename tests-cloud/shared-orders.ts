import { expect, type APIRequestContext } from '@playwright/test';
import type { SharedOrderHistory } from '../src/lib/warehouseCloud';

const token = 'A'.repeat(43);
export const sharedPath = '/open/' + token + '/';
export const sharedHeaders = { 'X-Warehouse-Link': token, 'X-Warehouse-Request': '1' };
export const historyEndpoint = '/api/order-history';

export async function readHistory(api: APIRequestContext): Promise<SharedOrderHistory> {
  const response = await api.get(historyEndpoint, { headers: sharedHeaders });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).state;
}
