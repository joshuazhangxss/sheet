import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  inventoryColors, inventoryProductTypes, inventoryRollColors, inventoryWarehouses, normalizeInventorySpec,
  type InventoryItem, type InventorySnapshot,
} from '../lib/inventory';
import { changeInventory, readInventory } from '../lib/inventoryClient';
import { orderColorKey, sizeKey } from '../lib/orderSpec';
import './InventoryWorkspace.css';

type Operation = Parameters<typeof changeInventory>[0];
type Warehouse = InventoryItem['warehouse'];
type Kind = InventoryItem['kind'];

const quantities = new Intl.NumberFormat('zh-CN');
const actions = [
  { id: 'add', label: '入库' },
  { id: 'subtract', label: '出库' },
  { id: 'count', label: '盘点' },
] as const;

function failureMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function failureStatus(error: unknown) {
  return error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
}

function unit(kind: Kind) {
  return kind === 'finished' ? '件' : '卷';
}

function description(item: InventoryItem) {
  return [item.kind === 'finished' ? item.type : item.material, item.color, item.size].filter(Boolean).join(' · ') || '原料卷';
}

function location(item: InventoryItem) {
  return [`${item.warehouse} 仓`, item.location].filter(Boolean).join(' · ');
}

function searchable(value: string) {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s*([x×])\s*/g, 'x');
}

function searchDimension(value: string) {
  try { return sizeKey(value); }
  catch { return undefined; }
}

function matchesSearch(item: InventoryItem, search: string) {
  const needle = searchable(search);
  if (!needle) return true;
  const dimension = searchDimension(search.trim());
  if (dimension && item.kind === 'finished' && searchDimension(item.size) === dimension) return true;
  const haystack = searchable(`${description(item)} ${location(item)}`);
  return needle.split(/\s+/).every(token => haystack.includes(token) || haystack.includes(orderColorKey(token)));
}

function listOrder(left: InventoryItem, right: InventoryItem) {
  return left.warehouse.localeCompare(right.warehouse)
    || left.location.localeCompare(right.location, 'zh-CN', { numeric: true })
    || description(left).localeCompare(description(right), 'zh-CN', { numeric: true });
}

function InventoryList({ title, items, onAdjust }: {
  title: string;
  items: InventoryItem[];
  onAdjust: (item: InventoryItem) => void;
}) {
  if (!items.length) return null;
  return <section className="stock-group" aria-label={title}>
    <h3>{title}</h3>
    <ul className="stock-items">
      {items.map(item => <li className="stock-item" key={item.id}>
        <div className="stock-item-description">
          <strong>{description(item)}</strong>
          <span>{location(item)}</span>
        </div>
        <span className="stock-item-quantity"><strong>{quantities.format(item.quantity)}</strong> {unit(item.kind)}</span>
        <button type="button" onClick={() => onAdjust(item)}>调整库存</button>
      </li>)}
    </ul>
  </section>;
}

function Dimensions({ values, onChange }: { values: string[]; onChange: (values: string[]) => void }) {
  const labels = ['第一边', '第二边', '第三边'];
  return <fieldset className="stock-dimensions">
    <legend>尺寸</legend>
    <div className="stock-dimension-fields">
      {values.map((value, index) => <label key={labels[index]}>
        <span>{labels[index]}</span>
        <input value={value} inputMode="decimal" maxLength={32} placeholder={['2.5', '9', '10'][index]} onChange={event => {
          const input = event.target.value;
          const sides = input.replace(/″/g, '"').replace(/′/g, "'").normalize('NFKC').trim().split(/\s*[x×]\s*/i);
          if (index === 0 && sides.length >= 2 && sides.length <= 3 && sides.every(Boolean)) {
            onChange(sides);
          } else {
            onChange(values.map((side, other) => other === index ? input : side));
          }
        }} />
      </label>)}
    </div>
    <small>7 = 7 英尺，2.5 = 2 英尺 5 英寸。</small>
    {values.length < 3
      ? <button type="button" className="stock-dimension-toggle" onClick={() => onChange([...values, ''])}>添加第三边</button>
      : <button type="button" className="stock-dimension-toggle" onClick={() => onChange(values.slice(0, 2))}>移除第三边</button>}
  </fieldset>;
}

function registrationSide(value: string) {
  const shorthand = /^(\d+)\.(\d+)$/.exec(value.normalize('NFKC').trim());
  if (!shorthand) return value;
  const [, feet, remainder] = shorthand;
  const inches = Number(remainder);
  if (inches > 11) throw new Error('小数点后请填 0 到 11 英寸。');
  return inches ? `${feet}′${inches}″` : feet;
}

function InventoryEditor({ item, defaultWarehouse, onSave, onRefresh, onClose }: {
  item?: InventoryItem;
  defaultWarehouse: Warehouse;
  onSave: (operation: Operation) => Promise<void>;
  onRefresh: () => Promise<InventorySnapshot>;
  onClose: (unconfirmed?: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = item ? '调整库存' : '登记库存';
  const writing = useRef(false);
  const [selected, setSelected] = useState(item);
  const [action, setAction] = useState<Operation['action']>(item ? 'count' : 'add');
  const [kind, setKind] = useState<Kind>('finished');
  const [warehouse, setWarehouse] = useState<Warehouse>(defaultWarehouse);
  const [stockLocation, setStockLocation] = useState('');
  const [productType, setProductType] = useState('');
  const [color, setColor] = useState('');
  const [rollSize, setRollSize] = useState('');
  const [dimensions, setDimensions] = useState(['', '']);
  const [amount, setAmount] = useState(item ? String(item.quantity) : '');
  const [pending, setPending] = useState<Operation>();
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [problem, setProblem] = useState('');
  const locked = saving || Boolean(pending);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function reloadAfterConflict(message: string) {
    setConflict(true);
    setProblem(message);
    try {
      const latest = await onRefresh();
      if (selected) {
        setSelected(latest.items.find(row => row.id === selected.id) ?? { ...selected, quantity: 0, revision: 0 });
      }
      setConflict(false);
      setProblem(`${message} 已刷新库存，请核对后保存。`);
    } catch {
      setProblem(`${message} 请先刷新库存。`);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (writing.current || conflict) return;
    setProblem('');
    let operation = pending;
    if (!operation) {
      try {
        const value = amount.normalize('NFKC').trim();
        const quantity = Number(value);
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(quantity) || (action !== 'count' && quantity === 0)) {
          throw new Error(action === 'count' ? '数量请输入 0 或正整数。' : '数量请输入正整数。');
        }
        if (!selected && kind === 'finished' && dimensions.some(side => !side.trim())) throw new Error('请填写每一边的尺寸。');
        const spec = normalizeInventorySpec(selected ?? (kind === 'finished'
          ? { kind, warehouse, location: stockLocation, color, type: productType, size: dimensions.map(registrationSide).join(' × ') }
          : { kind, warehouse, location: stockLocation, color, size: rollSize }));
        operation = {
          id: crypto.randomUUID(), item: spec, quantity, action,
          ...(action === 'count' ? { expectedRevision: selected?.revision ?? 0 } : {}),
        };
      } catch (error) {
        setProblem(failureMessage(error, '请检查库存资料。'));
        return;
      }
    }

    writing.current = true;
    setSaving(true);
    try {
      await onSave(operation);
      onClose();
    } catch (error) {
      const status = failureStatus(error);
      if (status === 409) {
        setPending(undefined);
        await reloadAfterConflict(failureMessage(error, '库存数量已变化。'));
      } else if (status && status < 500) {
        setPending(undefined);
        setProblem(failureMessage(error, '保存失败，请检查库存资料。'));
      } else {
        setPending(operation);
        setProblem('保存结果未确认。请重试这笔操作。');
      }
    } finally {
      setSaving(false);
      writing.current = false;
    }
  }

  return <dialog className="stock-dialog" aria-label={title} ref={dialog}
    onCancel={event => { event.preventDefault(); if (!saving) onClose(Boolean(pending)); }}>
    <form onSubmit={event => void save(event)}>
      <header className="stock-dialog-heading">
        <h3>{title}</h3>
        <button type="button" disabled={saving} onClick={() => onClose(Boolean(pending))}>{pending ? '返回库存' : '取消'}</button>
      </header>
      {selected && <div className="stock-selected">
        <strong>{description(selected)}</strong><span>{location(selected)}</span>
        <p>现存 {quantities.format(selected.quantity)} {unit(selected.kind)}</p>
      </div>}
      <fieldset className="stock-editor-fields" disabled={locked}>
        {selected ? <div className="stock-controls" role="group" aria-label="调整方式">
          {actions.map(mode => <button type="button" key={mode.id} aria-pressed={action === mode.id} onClick={() => {
            setAction(mode.id);
            setAmount(mode.id === 'count' ? String(selected.quantity) : '');
            setProblem('');
          }}>{mode.label}</button>)}
        </div> : <>
          <div className="stock-form-grid">
            <label>库存类型<select value={kind} onChange={event => {
              setKind(event.target.value as Kind);
              setColor('');
            }}>
              <option value="finished">成品</option><option value="roll">原料卷</option>
            </select></label>
            <label>仓库<select value={warehouse} onChange={event => setWarehouse(event.target.value as Warehouse)}>
              {inventoryWarehouses.map(value => <option key={value} value={value}>{value} 仓</option>)}
            </select></label>
            {kind === 'finished' && <label>产品类型<select value={productType} onChange={event => setProductType(event.target.value)}>
              <option value="">请选择</option>
              {inventoryProductTypes.map(value => <option key={value} value={value}>{value}</option>)}
            </select></label>}
            <label>颜色<select value={color} onChange={event => setColor(event.target.value)}>
              <option value="">{kind === 'roll' ? '选填' : '请选择'}</option>
              {(kind === 'roll' ? inventoryRollColors : inventoryColors).map(value => <option key={value} value={value}>{value}</option>)}
            </select></label>
          </div>
          {kind === 'finished' ? <Dimensions values={dimensions} onChange={setDimensions} /> : <label>
            <span>卷材规格 <small>选填</small></span><input aria-label="卷材规格" value={rollSize}
              placeholder="例如 1.8m × 50m" maxLength={80} onChange={event => setRollSize(event.target.value)} />
          </label>}
          <label><span>库位 <small>选填</small></span><input aria-label="库位" value={stockLocation} maxLength={60}
            onChange={event => setStockLocation(event.target.value)} /></label>
        </>}
        <label><span>数量 <small>（{unit(selected?.kind ?? kind)}）</small></span>
          <input aria-label="数量" inputMode="numeric" value={amount} maxLength={16} onChange={event => setAmount(event.target.value)} />
        </label>
        {selected && <small>{action === 'count' ? '填盘点后的实际数量，可填 0。' : action === 'add' ? '填本次新增数量。' : '填本次减去数量。'}</small>}
      </fieldset>
      {problem && <p className="stock-error" role="alert">{problem}</p>}
      <div className="stock-form-actions">
        {conflict ? <button type="button" disabled={saving} onClick={() => void reloadAfterConflict('库存数量已变化。')}>刷新库存</button>
          : <button type="submit" className="stock-primary" disabled={saving}>
            {saving ? '正在保存…' : pending ? '重试保存' : item ? '保存调整' : '确认入库'}
          </button>}
      </div>
    </form>
  </dialog>;
}

export function InventoryWorkspace({ registering, setRegistering }: {
  registering: boolean;
  setRegistering: (value: boolean) => void;
}) {
  const heading = useId();
  const snapshotRef = useRef<InventorySnapshot | undefined>(undefined);
  const latestRead = useRef<symbol | undefined>(undefined);
  const exportLock = useRef(false);
  const [snapshot, setSnapshot] = useState<InventorySnapshot>();
  const [warehouse, setWarehouse] = useState<Warehouse | 'all'>('all');
  const [search, setSearch] = useState('');
  const [problem, setProblem] = useState('');
  const [feedback, setFeedback] = useState('');
  const [exporting, setExporting] = useState(false);
  const [adjustingItem, setAdjustingItem] = useState<InventoryItem>();

  const apply = useCallback((next: InventorySnapshot) => {
    const previous = snapshotRef.current;
    if (previous && next.revision < previous.revision) return previous;
    snapshotRef.current = next;
    if (previous?.revision !== next.revision) setSnapshot(next);
    return next;
  }, []);

  const refresh = useCallback(async () => {
    const request = Symbol();
    latestRead.current = request;
    try {
      const state = await readInventory();
      if (request === latestRead.current) {
        setProblem('');
        return apply(state);
      }
      return snapshotRef.current && snapshotRef.current.revision > state.revision ? snapshotRef.current : state;
    } catch (error) {
      if (request === latestRead.current) setProblem(failureMessage(error, '库存加载失败，请重试。'));
      throw error;
    }
  }, [apply]);

  useEffect(() => {
    function refreshVisible() {
      if (document.visibilityState === 'visible') void refresh().catch(() => {});
    }
    refreshVisible();
    const timer = window.setInterval(refreshVisible, 15_000);
    window.addEventListener('online', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      latestRead.current = undefined;
      window.clearInterval(timer);
      window.removeEventListener('online', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [refresh]);

  async function save(operation: Operation) {
    const state = await changeInventory(operation);
    apply(state);
    setProblem('');
    setFeedback('库存已更新。');
  }

  async function exportAll() {
    if (exportLock.current) return;
    exportLock.current = true;
    setExporting(true);
    setFeedback('');
    try {
      const { items } = await refresh();
      const { downloadInventory } = await import('../lib/inventoryExport');
      downloadInventory(items);
      setFeedback('已导出 A 仓和 C 仓库存。');
    } catch (error) {
      setFeedback(failureMessage(error, '库存导出失败，请重试。'));
    } finally {
      setExporting(false);
      exportLock.current = false;
    }
  }

  const filtered = snapshot?.items.filter(item => (warehouse === 'all' || item.warehouse === warehouse) && matchesSearch(item, search)).sort(listOrder) ?? [];
  const finished = filtered.filter(item => item.kind === 'finished');
  const rolls = filtered.filter(item => item.kind === 'roll');
  const views = [{ key: 'all' as const, label: '全部' }, ...inventoryWarehouses.map(key => ({ key, label: `${key} 仓` }))];
  const sum = (items: InventoryItem[]) => quantities.format(items.reduce((total, item) => total + item.quantity, 0));

  return <section className="stock-workspace" aria-labelledby={heading}>
    <header className="stock-heading">
      <h2 id={heading}>库存</h2>
      <button type="button" onClick={() => void exportAll()} disabled={exporting || !snapshot}>
        {exporting ? '导出中…' : '导出 Excel'}
      </button>
      <button type="button" className="stock-primary" disabled={!snapshot} onClick={() => { setFeedback(''); setRegistering(true); }}>登记库存</button>
    </header>
    <div className="stock-list-tools">
      <div className="stock-controls" role="group" aria-label="筛选仓库">
        {views.map(view => <button type="button" key={view.key} aria-pressed={warehouse === view.key}
          onClick={() => setWarehouse(view.key)}>{view.label}</button>)}
      </div>
      <input aria-label="搜索库存" type="search" placeholder="搜颜色、尺寸或库位" value={search} onChange={event => setSearch(event.target.value)} />
      <button type="button" aria-label="刷新库存" onClick={() => void refresh().catch(() => {})}>刷新</button>
    </div>
    {problem && <p className="stock-error" role="alert">{problem}{snapshot ? ' 当前显示上次同步的数据。' : ''}</p>}
    {feedback && <p className="stock-feedback" role="status">{feedback}</p>}
    {snapshot ? <>
      <dl className="stock-totals">
        <div><dt>成品</dt><dd><strong>{sum(finished)}</strong> 件</dd></div>
        <div><dt>原料卷</dt><dd><strong>{sum(rolls)}</strong> 卷</dd></div>
      </dl>
      {filtered.length ? <>
        <InventoryList title="成品库存" items={finished} onAdjust={item => { setFeedback(''); setAdjustingItem(item); }} />
        <InventoryList title="原料卷库存" items={rolls} onAdjust={item => { setFeedback(''); setAdjustingItem(item); }} />
      </> : <p className="stock-empty">{search.trim() || warehouse !== 'all' ? '没有符合条件的库存。' : '这里会显示登记的库存。'}</p>}
    </> : !problem && <p role="status">正在读取库存…</p>}
    {(registering || adjustingItem) && <InventoryEditor item={adjustingItem} defaultWarehouse={warehouse === 'all' ? 'A' : warehouse} onSave={save} onRefresh={refresh}
      onClose={unconfirmed => {
        setRegistering(false);
        setAdjustingItem(undefined);
        if (unconfirmed) setFeedback('这笔库存保存结果未确认。请刷新库存并核对数量。');
      }} />}
  </section>;
}
