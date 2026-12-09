import { dailyRecords, markDailyRecordsSynced, markWorksheetSynced, recordOrders } from './dailyRecords';
import { archiveDailyRecords } from './historyArchive';
import { commitWorksheet } from './inventoryClient';
import { saveLastWorksheet, saveSharedHistory } from './warehouseCloud';

let syncQueue = Promise.resolve();

export function syncPendingWorksheets() {
  const sync = syncQueue.then(async () => {
    const records = await dailyRecords();
    let updatedRecords = false;
    for (const record of [...records].reverse()) {
      const pending = record.worksheetSync;
      if (pending?.state !== 'pending') continue;
      if (pending.historyOnly.length) await saveSharedHistory(pending.historyOnly);
      const result = pending.orders.length
        ? await commitWorksheet(record.id, pending.orders)
        : { deducted: 0, shortages: [] };
      const { id, date, savedAt } = record;
      const orderIds = [...new Set(recordOrders(record.batch).map(order => order.orderId.trim()))];
      await saveLastWorksheet({ id, date, savedAt, orderIds });
      await markWorksheetSynced(record.id, result);
      updatedRecords = true;
    }
    const unsyncedHistory = records.filter(record => record.pendingSync);
    if (unsyncedHistory.length) {
      await saveSharedHistory(archiveDailyRecords(records, { pendingOnly: true }));
      await markDailyRecordsSynced(unsyncedHistory.map(record => record.id));
      updatedRecords = true;
    }
    return updatedRecords ? dailyRecords() : records;
  });
  syncQueue = sync.then(() => {}, () => {});
  return sync;
}
