import type { HistoricalOrder } from './historyArchive';

export const maxSharedOrdersPerRequest = 75;
export const maxSharedHistoryRequestBytes = 2_000_000;
export const maxSharedOrderBytes = 1_500_000;

type HistoryAction = 'archiveHistory' | 'commitWorksheet';

export function sharedHistoryRequests(orders: HistoricalOrder[], type: HistoryAction = 'archiveHistory', requestId: (index: number) => string = () => crypto.randomUUID()) {
  const encoder = new TextEncoder();
  const requests: { id: string; action: { type: HistoryAction; orders: HistoricalOrder[] } }[] = [];
  let request = createRequest();
  let bytes = measure(request);

  function createRequest() {
    return { id: requestId(requests.length), action: { type, orders: [] as HistoricalOrder[] } };
  }

  function measure(value: unknown) {
    return encoder.encode(JSON.stringify(value)).length;
  }

  for (const order of orders) {
    const orderBytes = measure(order);
    if (orderBytes > maxSharedOrderBytes) throw new Error(`订单 ${order.order} 的商品资料过大，请检查商品标题和备注。`);
    if (request.action.orders.length === maxSharedOrdersPerRequest || bytes + orderBytes + 1 > maxSharedHistoryRequestBytes) {
      requests.push(request);
      request = createRequest();
      bytes = measure(request);
    }
    if (request.action.orders.length) bytes++;
    request.action.orders.push(order);
    bytes += orderBytes;
  }
  if (request.action.orders.length) requests.push(request);
  return requests;
}
