import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { BatchWorkspace } from './components/BatchWorkspace';
import { CloudAccess } from './components/CloudAccess';
import { InventoryWorkspace } from './components/InventoryWorkspace';
import { OperatorBadge, OperatorIdentity } from './components/OperatorIdentity';
import { OrderAnalytics } from './components/OrderAnalytics';
import { PhoneDayOrders } from './components/PhoneDayOrders';
import { dailyRecords, dailyRecordsUpdated, localDate } from './lib/dailyRecords';
import { archiveDailyRecords, type HistoricalOrder } from './lib/historyArchive';
import { projectPrintedOrders } from './lib/printedOrders';
import { cloudConnected, cloudState, linkAccess, sharedWarehouse, subscribeSharedHistory, syncCloud } from './lib/warehouseCloud';
import './OrderWorkspace.css';

const AdvancedWorkspace = lazy(() => import('./App'));
const phoneQuery = '(max-width: 700px), (pointer: coarse) and (max-height: 520px) and (max-width: 1000px)';
const views = [
  { id: 'upload', desktop: '上传与打印', mobile: '上传打印', icon: '＋' },
  { id: 'orders', desktop: '每日订单', mobile: '每日订单', icon: '☷' },
  { id: 'register', desktop: '登记库存', mobile: '登记库存', icon: '↥' },
  { id: 'inventory', desktop: '库存', mobile: '库存', icon: '▦' },
  { id: 'analysis', desktop: '经营分析', mobile: '分析', icon: '▥' },
] as const;
type Destination = typeof views[number]['id'];
type View = Exclude<Destination, 'register'>;

function isPhone() { return window.matchMedia(phoneQuery).matches; }

function readSharedHistory() { return cloudState; }
function sharedConnected() { return cloudConnected; }

function WorkspaceContent() {
  const [view, setView] = useState<View>(() => isPhone() ? 'orders' : 'upload');
  const [registering, setRegistering] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [hasOpenedAdvanced, setHasOpenedAdvanced] = useState(false);
  const [localHistory, setLocalHistory] = useState<HistoricalOrder[]>();
  const [today, setToday] = useState(localDate);
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const shared = useSyncExternalStore(subscribeSharedHistory, readSharedHistory);
  const connected = useSyncExternalStore(subscribeSharedHistory, sharedConnected);
  const orders = useMemo(() => projectPrintedOrders(shared?.jobs ?? [], sharedWarehouse ? shared?.historicalOrders : localHistory), [shared, localHistory]);

  useEffect(() => {
    let disposed = false;
    async function refresh() {
      if (document.visibilityState !== 'visible') return;
      setToday(localDate());
      try {
        if (sharedWarehouse) await syncCloud();
        else {
          const local = archiveDailyRecords(await dailyRecords());
          if (!disposed) setLocalHistory(local);
        }
        if (!disposed) setLoadError('');
      } catch (error) {
        if (!disposed) setLoadError(error instanceof Error ? error.message : '每日订单读取失败。');
      }
    }
    void refresh();
    const timer = window.setInterval(() => {
      if (sharedWarehouse) void refresh();
      else if (document.visibilityState === 'visible') setToday(localDate());
    }, 15000);
    window.addEventListener('online', refresh);
    window.addEventListener(dailyRecordsUpdated, refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('online', refresh);
      window.removeEventListener(dailyRecordsUpdated, refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  async function refreshShared() {
    setToday(localDate());
    setRefreshing(true);
    try {
      await syncCloud(true);
      setLoadError('');
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '每日订单读取失败。');
    } finally {
      setRefreshing(false);
    }
  }

  function select(next: Destination) {
    setToday(localDate());
    setRegistering(next === 'register');
    setView(next === 'register' ? 'inventory' : next);
    window.scrollTo(0, 0);
  }

  return <div className="order-workspace wp">
    <header className="order-workspace-header">
      <strong className="order-workspace-name">订单工作台</strong>
      {linkAccess && view === 'upload' && <OperatorBadge />}
      {sharedWarehouse && (view === 'orders' || view === 'analysis') && <button type="button" className="order-refresh" disabled={refreshing}
        onClick={() => void refreshShared()}>{refreshing ? '刷新中…' : '刷新'}</button>}
    </header>
    <nav className={sharedWarehouse ? 'order-workspace-nav is-shared' : 'order-workspace-nav'} aria-label="订单工作台导航">
      {views.filter(item => sharedWarehouse || (item.id !== 'register' && item.id !== 'inventory')).map(item => <button key={item.id} type="button" aria-label={item.desktop}
        aria-haspopup={item.id === 'register' ? 'dialog' : undefined}
        aria-current={view === item.id ? 'page' : undefined} onClick={() => select(item.id)}>
        <span className="order-nav-icon" aria-hidden="true">{item.icon}</span>
        <span className="order-nav-desktop">{item.desktop}</span><span className="order-nav-mobile">{item.mobile}</span>
      </button>)}
    </nav>
    <div hidden={view !== 'upload'} className="order-upload">
      <div hidden={advanced}>
        <BatchWorkspace onAdvanced={() => { setHasOpenedAdvanced(true); setAdvanced(true); }} />
      </div>
      {hasOpenedAdvanced && <div hidden={!advanced}>
        <div className="bw-legacy-nav"><button type="button" onClick={() => setAdvanced(false)}>返回上传与打印</button></div>
        <Suspense fallback={<p>正在打开高级工作台…</p>}><AdvancedWorkspace /></Suspense>
      </div>}
    </div>
    {sharedWarehouse && view === 'inventory' && <main className="order-report order-inventory-page">
      <InventoryWorkspace registering={registering} setRegistering={setRegistering} />
    </main>}
    {(view === 'orders' || view === 'analysis') && <main className="order-report">
      {loadError && <p className="order-status" role="status">{loadError}{shared ? ' 当前显示上次同步的数据。' : ''}</p>}
      {(sharedWarehouse ? !shared : !localHistory)
        ? !loadError && <p className="order-status" role="status">正在读取每日订单…</p>
        : view === 'orders'
          ? <PhoneDayOrders orders={orders} today={today} />
          : <OrderAnalytics orders={orders} today={today} />}
      {shared && !connected && !loadError && <p className="order-status" role="status">当前显示上次同步的数据。</p>}
    </main>}
  </div>;
}

export default function Workspace() {
  return sharedWarehouse
    ? <CloudAccess><WorkspaceContent />{linkAccess && <OperatorIdentity />}</CloudAccess>
    : <WorkspaceContent />;
}
