export const MAX_OPERATOR_LENGTH = 40;
const operatorKey = 'warehouse-operator-v1';

type OperatorRequest = {
  promise: Promise<string | null>;
  resolve: (name: string | null) => void;
};

let pendingRequest: OperatorRequest | undefined;
let tabName = '';
let useTabName = false;
const listeners = new Set<() => void>();

export function normalizeOperator(name: string): string {
  return name.trim().replace(/\s+/gu, ' ');
}

export function isValidOperator(name: string): boolean {
  return name.length > 0 && name.length <= MAX_OPERATOR_LENGTH && !/\p{Cc}/u.test(name);
}

export function getOperator(): string {
  if (typeof window === 'undefined') return '';
  try {
    const name = normalizeOperator(useTabName ? tabName : window.localStorage.getItem(operatorKey) ?? '');
    return isValidOperator(name) ? name : '';
  } catch { return tabName; }
}

function notify() {
  for (const listener of listeners) listener();
}

export function subscribeOperator(listener: () => void): () => void {
  listeners.add(listener);
  function changed(event: StorageEvent) {
    if (event.key === operatorKey || event.key === null) listener();
  }
  window.addEventListener('storage', changed);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', changed);
  };
}

export function operatorPromptOpen(): boolean {
  return Boolean(pendingRequest);
}

export function editOperator(): Promise<string | null> {
  if (pendingRequest) return pendingRequest.promise;
  let finish!: OperatorRequest['resolve'];
  const promise = new Promise<string | null>(resolve => { finish = resolve; });
  pendingRequest = { promise, resolve: finish };
  notify();
  return promise;
}

export function ensureOperator(): Promise<string | null> {
  if (pendingRequest) return pendingRequest.promise;
  const name = getOperator();
  return name ? Promise.resolve(name) : editOperator();
}

export function finishOperator(name: string | null): void {
  const request = pendingRequest;
  if (!request) return;
  if (name !== null) {
    name = normalizeOperator(name);
    if (!isValidOperator(name)) return;
    tabName = name;
    try {
      window.localStorage.setItem(operatorKey, name);
      useTabName = false;
    } catch { useTabName = true; }
  }
  pendingRequest = undefined;
  request.resolve(name);
  notify();
}
