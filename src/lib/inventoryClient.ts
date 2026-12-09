import type { HistoricalOrder } from './historyArchive';
import type { InventoryOperation, InventorySnapshot, WorksheetStockResult } from './inventory';
import { sharedHistoryRequests } from './sharedOrderLimits';
import { cloudRequest, syncCloud } from './warehouseCloud';

const inventoryEndpoint = '/api/inventory';

export function readInventory(): Promise<InventorySnapshot> {
  return cloudRequest<InventorySnapshot>(inventoryEndpoint);
}

export function changeInventory(operation: InventoryOperation): Promise<InventorySnapshot> {
  return cloudRequest<InventorySnapshot>(inventoryEndpoint, operation);
}

export async function commitWorksheet(recordId: string, orders: HistoricalOrder[]): Promise<WorksheetStockResult> {
  const total: WorksheetStockResult = { deducted: 0, shortages: [] };
  const requests = sharedHistoryRequests(orders, 'commitWorksheet', index => `${recordId}-${index}`);
  for (const request of requests) {
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await cloudRequest<{ archiveApplied: boolean; inventory: WorksheetStockResult }>('/api/order-history', request);
        if (!result.archiveApplied || !result.inventory || !Number.isSafeInteger(result.inventory.deducted)
          || !Array.isArray(result.inventory.shortages)) throw new Error('共享服务尚未确认工作单的库存扣减，请重试同步。');
        total.deducted += result.inventory.deducted;
        total.shortages.push(...result.inventory.shortages);
        break;
      } catch (error) {
        if (attempt >= 2 || !(error instanceof Error) || !('status' in error) || error.status !== 409) throw error;
      }
    }
  }
  void syncCloud().catch(() => {});
  return total;
}
