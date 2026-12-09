import type { HistoricalOrder } from '../src/lib/historyArchive';
import { maxSharedOrderBytes } from '../src/lib/sharedOrderLimits';
import { fail } from './httpError';

export const historyWriteGuard = 'EXISTS(SELECT 1 FROM warehouse_meta WHERE id=1 AND revision=? AND mutation=?)';

export function writeHistoryRows(db: D1Database, updates: ReadonlyMap<string, HistoricalOrder>, revision: number, nonce: string) {
  const encoder = new TextEncoder();
  const entries = [...updates].map(([key, order]) => [key, JSON.stringify(order)]);
  for (const [, data] of entries) {
    if (encoder.encode(data).length > maxSharedOrderBytes) fail(413, '订单记录过大，请检查商品资料');
  }
  const statements: D1PreparedStatement[] = [];
  for (let start = 0; start < entries.length; start += 40) {
    const chunk = entries.slice(start, start + 40);
    const values = chunk.map(() => '(?,?)').join(',');
    statements.push(db.prepare(`INSERT INTO warehouse_entities(kind,id,data)
      SELECT 'history',column1,column2 FROM (VALUES ${values})
      WHERE ${historyWriteGuard}
      ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data`).bind(...chunk.flat(), revision, nonce));
  }
  return statements;
}
