import type { HistoricalOrder } from './historyArchive';
import type { LegacyPrintJob } from './printedOrders';
import { sharedHistoryRequests } from './sharedOrderLimits';

export const sharedWarehouse = import.meta.env?.VITE_SHARED_WAREHOUSE === '1';
export const linkAccess = typeof document !== 'undefined' && document.querySelector('meta[name=warehouse-link-access]') !== null;
const linkKey = typeof window === 'undefined' ? undefined : /^\/open\/([a-zA-Z0-9_-]{43})\/$/.exec(window.location.pathname)?.[1];

export type CloudUser = { username: string; name: string };
export type SharedOrderHistory = { revision: number; jobs: LegacyPrintJob[]; historicalOrders: HistoricalOrder[] };
type CloudWorksheet = { date: string; orderIds: string[] };
type CloudResponse = {
  user: CloudUser; state?: SharedOrderHistory; unchanged?: boolean; archiveApplied?: boolean;
};

let cloudUser: CloudUser | null = null;
export let cloudState: SharedOrderHistory | undefined;
export let cloudConnected = false;
const orderHistoryUpdated = 'shared-orders-updated';

export function subscribeSharedHistory(listener: () => void) {
  window.addEventListener(orderHistoryUpdated, listener);
  return () => window.removeEventListener(orderHistoryUpdated, listener);
}

function publish() {
  window.dispatchEvent(new Event(orderHistoryUpdated));
}

export function setCloudUser(user: CloudUser | null) {
  cloudUser = user;
  if (!user) {
    cloudState = undefined;
    cloudConnected = false;
    publish();
  }
}

export async function cloudRequest<Result extends object = CloudResponse>(path: string, body?: unknown, options?: { timeoutMs?: number; reportOffline?: boolean }): Promise<Result> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: {
        ...(linkKey ? { 'X-Warehouse-Link': linkKey } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'X-Warehouse-Request': '1' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(options?.timeoutMs ?? 15000),
    });
  } catch {
    if (options?.reportOffline !== false) {
      cloudConnected = false;
      publish();
    }
    throw new Error('共享订单连接中断，请联网后重试。');
  }
  const result = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) {
    if (response.status === 401) {
      setCloudUser(null);
      window.dispatchEvent(new Event('warehouse-signout'));
    }
    throw Object.assign(new Error(result?.error || '共享订单服务暂时不可用，请稍后重试。'), { status: response.status });
  }
  if (!result || typeof result !== 'object') throw new Error('共享订单服务返回的资料无法读取，请稍后重试。');
  return result as Result;
}

function rememberHistory(result: CloudResponse) {
  const state = result.state;
  if (state) {
    if (!Number.isSafeInteger(state.revision) || !Array.isArray(state.jobs) || !Array.isArray(state.historicalOrders)) {
      throw new Error('共享订单数据不完整，请刷新重试。');
    }
    if (!cloudState || state.revision >= cloudState.revision) cloudState = state;
  } else if (!result.unchanged || !cloudState) {
    throw new Error('共享服务未返回订单数据，请刷新重试。');
  }
  cloudConnected = true;
  publish();
}

export async function syncCloud(force = false) {
  if (!cloudUser) return;
  try {
    const query = !force && cloudState ? `?revision=${cloudState.revision}` : '';
    const result = await cloudRequest(`/api/order-history${query}`);
    rememberHistory(result);
  } catch (error) {
    cloudConnected = false;
    publish();
    throw error;
  }
}

const lastWorksheetEndpoint = '/api/last-worksheet';

export async function readLastWorksheet(): Promise<CloudWorksheet | null> {
  if (!navigator.onLine) throw new Error('当前网络已断开');
  const { worksheet } = await cloudRequest<{ worksheet: CloudWorksheet | null }>(
    lastWorksheetEndpoint, undefined, { timeoutMs: 4000, reportOffline: false },
  );
  if (worksheet !== null && (typeof worksheet?.date !== 'string' || !Array.isArray(worksheet.orderIds)
    || worksheet.orderIds.some(order => typeof order !== 'string'))) {
    throw new Error('云端工作单资料不完整');
  }
  return worksheet;
}

export async function saveLastWorksheet(worksheet: CloudWorksheet & { id: string; savedAt: string }) {
  const { saved } = await cloudRequest<{ saved: boolean }>(lastWorksheetEndpoint, worksheet);
  if (saved !== true) throw new Error('上次云端工作单未确认保存，请在每日记录中重试同步。');
}

export async function saveSharedHistory(orders: HistoricalOrder[]) {
  if (!sharedWarehouse || !orders.length) return;
  for (const request of sharedHistoryRequests(orders)) {
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await cloudRequest('/api/order-history', request);
        if (!result.archiveApplied) throw new Error('共享服务尚未确认保存，请在每日记录中重试同步。');
        break;
      } catch (error) {
        if (attempt >= 2 || !(error instanceof Error) || !('status' in error) || error.status !== 409) throw error;
      }
    }
  }
  await syncCloud().catch(() => {});
}
