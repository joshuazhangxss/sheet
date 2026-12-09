import { useId, useMemo, useState } from 'react';
import {
  buildOrderAnalytics,
  type OrderAnalytics as OrderReport,
  type OrderDimension,
  type OrderMover,
  type OrderRange,
  type RankedOrderItem,
  type TrendPoint,
  type TrendUnit,
} from '../lib/orderAnalytics';
import type { PrintedOrder } from '../lib/printedOrders';
import './OrderAnalytics.css';

const ranges = {
  today: '今天',
  '7': '近7天',
  '30': '近30天',
  '90': '近90天',
  all: '全部',
} satisfies Record<OrderRange, string>;
const rangeOptions: OrderRange[] = ['today', '7', '30', '90', 'all'];
const dimensions = {
  variant: '规格组合',
  type: '类型',
  color: '颜色',
  size: '尺寸',
  seller: '商家',
} satisfies Record<OrderDimension, string>;
const trendLabels = { day: '按日', week: '按周', month: '按月' } satisfies Record<TrendUnit, string>;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', timeZone: 'UTC' });
const count = new Intl.NumberFormat('zh-CN').format;

function DateBand({ start, end }: { start: string; end: string }) {
  return start === end
    ? <time dateTime={start}>{start}</time>
    : <><time dateTime={start}>{start}</time> 至 <time dateTime={end}>{end}</time></>;
}

function dateLabel(point: TrendPoint, unit: TrendUnit, fullYear: boolean) {
  if (unit === 'month') return monthFormat.format(new Date(point.start));
  if (unit === 'day') return fullYear ? point.start : dateFormat.format(new Date(point.start));
  if (point.start === point.end) return fullYear ? point.start : dateFormat.format(new Date(point.start));
  if (point.start.slice(0, 4) !== point.end.slice(0, 4)) return `${point.start} – ${point.end}`;
  return `${point.start.slice(5)} – ${point.end.slice(5)}`;
}

function changeLabel(current: number, previous: number, unit: string) {
  const change = current - previous;
  if (!change) return `${unit === '单' ? '订单数' : '商品件数'}持平`;
  return `${change > 0 ? '增加' : '减少'} ${count(Math.abs(change))} ${unit}`;
}

function Metric({ label, value, unit }: { label: string; value: number; unit: string }) {
  return <div>
    <dt>{label}</dt>
    <dd>{count(value)} <small>{unit}</small></dd>
  </div>;
}

function Bar({ quantity, max }: { quantity: number; max: number }) {
  return <div aria-hidden="true" className="oa-bar"><span style={{ width: `${max > 0 ? 100 * quantity / max : 0}%` }} /></div>;
}

function OrderComparison({ report }: { report: OrderReport }) {
  const previous = report.previous;
  if (!previous) return null;
  return <div className="oa-compare" aria-label="与上一期比较" role="group">
    <div>
      <strong>与上一期比较</strong>
      <small><DateBand start={previous.start} end={previous.end} /> · {count(previous.orders)} 单 · {count(previous.pieces)} 件 · {count(previous.recordedDays)} 天有记录</small>
    </div>
    <div className="oa-compare-changes">
      <span>{changeLabel(report.current.orders, previous.orders, '单')}</span>
      <span>{changeLabel(report.current.pieces, previous.pieces, '件')}</span>
    </div>
  </div>;
}

function OrderTrend({ report, changeUnit }: { report: OrderReport; changeUnit: (unit: TrendUnit) => void }) {
  const title = useId();
  const [cumulative, setCumulative] = useState(false);
  const [showGaps, setShowGaps] = useState(false);
  const [limit, setLimit] = useState(7);
  const { trendUnit, trend, days, current, start, end } = report;
  const units: TrendUnit[] = days <= 90 ? ['day', 'week', 'month'] : days <= 366 ? ['week', 'month'] : ['month'];
  const gapExists = trend.some(point => !point.recordedDays);
  const rows = [...trend].reverse().filter(point => showGaps || point.recordedDays > 0);
  const max = trend.reduce((peak, point) => Math.max(peak, cumulative ? point.cumulativePieces : point.pieces), 0);
  const fullYear = start.slice(0, 4) !== end.slice(0, 4);

  return <section className="oa-card oa-trend" aria-labelledby={title}>
    <div className="oa-card-head">
      <div><h3 id={title}>订单趋势</h3><p>{count(current.recordedDays)} 天有订单记录</p></div>
      {units.length > 1 && days > 1 && <select aria-label="趋势周期" value={trendUnit} onChange={event => {
        setLimit(7);
        changeUnit(event.target.value as TrendUnit);
      }}>
        {units.map(unit => <option key={unit} value={unit}>{trendLabels[unit]}</option>)}
      </select>}
    </div>
    {trend.length > 1 && <div className="oa-trend-options">
      <div className="oa-period-switch" role="group" aria-label="趋势显示方式">
        <button type="button" aria-pressed={!cumulative} onClick={() => setCumulative(false)}>各期</button>
        <button type="button" aria-pressed={cumulative} onClick={() => setCumulative(true)}>累计</button>
      </div>
      {gapExists && <label className="oa-gaps"><input type="checkbox" checked={showGaps} onChange={event => {
        setLimit(7);
        setShowGaps(event.target.checked);
      }} />显示无记录时段</label>}
    </div>}
    {cumulative && trend.length > 1 && <p className="oa-caption">从所选统计区间的起始日累计。</p>}
    <ol className="oa-periods" aria-label={cumulative ? '累计订单记录' : '分期订单记录'}>
      {rows.slice(0, limit).map(point => {
        const pieces = cumulative ? point.cumulativePieces : point.pieces;
        const orders = cumulative ? point.cumulativeOrders : point.orders;
        return <li key={point.start} className="oa-period">
          <div>
            <span title={`${point.start} – ${point.end}`}>{dateLabel(point, trendUnit, fullYear)}</span>
            {point.recordedDays === 0 && <small>无记录</small>}
          </div>
          <div className="oa-period-quantity">
            <span>{count(orders)} 单</span>
            <strong>{count(pieces)} 件</strong>
          </div>
          <Bar quantity={pieces} max={max} />
        </li>;
      })}
    </ol>
    {rows.length > limit && <button className="oa-more" type="button" onClick={() => setLimit(value => value + 14)}>更多日期</button>}
    {rows.length > 7 && limit > 7 && <button className="oa-more" type="button" onClick={() => setLimit(7)}>收起日期</button>}
  </section>;
}

function OrderRankings({ report }: { report: OrderReport }) {
  const title = useId();
  const [dimension, setDimension] = useState<OrderDimension>('variant');
  const [limit, setLimit] = useState(6);
  const ranking = report.rankings[dimension];
  return <section className="oa-card oa-rank" aria-labelledby={title}>
    <div className="oa-card-head">
      <div><h3 id={title}>热销排行</h3><p>按商品件数排序</p></div>
      <select aria-label="排名分类" value={dimension} onChange={event => {
        setDimension(event.target.value as OrderDimension);
        setLimit(6);
      }}>
        {(Object.keys(dimensions) as OrderDimension[]).map(item => <option key={item} value={item}>{dimensions[item]}</option>)}
      </select>
    </div>
    <ol className="oa-ranks">
      {ranking.slice(0, limit).map((item, index) => <li key={item.key}>
        <div className="oa-rank-line">
          <span className="oa-position" aria-hidden="true">{count(index + 1)}</span>
          <span className="oa-rank-title">{item.title}</span>
          <span className="oa-rank-quantity"><strong>{count(item.pieces)} 件</strong><small>{count(item.orders)} 单</small></span>
        </div>
        <Bar quantity={item.pieces} max={ranking[0].pieces} />
      </li>)}
    </ol>
    {ranking.length > limit && <button className="oa-more" type="button" onClick={() => setLimit(value => value + 10)}>更多排行</button>}
    {ranking.length > 6 && limit > 6 && <button className="oa-more" type="button" onClick={() => setLimit(6)}>收起排行</button>}
  </section>;
}

function RepeatList({ items }: { items: RankedOrderItem[] }) {
  return <ul className="oa-signals-list">
    {items.slice(0, 4).map(item => <li key={item.key}>
      <div><strong>{item.title}</strong><small>{count(item.recordedDays)} 天有记录 · {count(item.orders)} 单</small></div>
      <b>{count(item.pieces)} 件</b>
    </li>)}
  </ul>;
}

function MoverList({ items }: { items: OrderMover[] }) {
  return <ul className="oa-signals-list">
    {items.slice(0, 4).map(item => <li key={item.key}>
      <div><strong>{item.title}</strong><small>上期 {count(item.previousPieces)} 件 → 本期 {count(item.pieces)} 件</small></div>
      <b className={item.change < 0 ? 'oa-falling' : undefined}>{item.change < 0 ? '减少' : '增加'} {count(Math.abs(item.change))} 件</b>
    </li>)}
  </ul>;
}

function DemandSignals({ report }: { report: OrderReport }) {
  const title = useId();
  const { repeat, rising, falling, previous } = report;
  const [showChanges, setShowChanges] = useState(false);
  if (!repeat.length && !previous) return null;
  return <section className="oa-card oa-signals" aria-labelledby={title}>
    <div className="oa-card-head"><div><h3 id={title}>规格需求</h3><p>看看哪些规格持续有订单，哪些近期变化明显。</p></div></div>
    <div className="oa-signals-content">
      {repeat.length > 0 && <div>
        <h4>多日出单</h4>
        <RepeatList items={repeat} />
      </div>}
      {previous && <div>
        <div className="oa-changes-head">
          <h4>需求变化</h4>
          {(rising.length > 0 || falling.length > 0) && <button className="oa-more" aria-expanded={showChanges} type="button"
            onClick={() => setShowChanges(value => !value)}>{showChanges ? '收起变化' : '查看变化'}</button>}
        </div>
        {!rising.length && !falling.length && <p className="oa-caption">
          {Math.min(report.current.recordedDays, previous.recordedDays) >= 2
            ? '暂未发现有多日记录的明显变化。'
            : '两期各有至少两天记录后，可查看规格变化。'}
        </p>}
        {showChanges && <>
          {rising.length > 0 && <MoverList items={rising} />}
          {falling.length > 0 && <MoverList items={falling} />}
        </>}
      </div>}
    </div>
  </section>;
}

export function OrderAnalytics({ orders, today }: { orders: PrintedOrder[]; today: string }) {
  const heading = useId();
  const [selectedRange, setSelectedRange] = useState<OrderRange>();
  const [trendUnit, setTrendUnit] = useState<TrendUnit>();
  const { range, report } = useMemo(() => {
    const range = selectedRange ?? '30';
    const report = buildOrderAnalytics(orders, today, range, trendUnit);
    if (!selectedRange && !report.current.orders && report.allTime.orders) {
      return { range: 'all' as const, report: buildOrderAnalytics(orders, today, 'all', trendUnit) };
    }
    return { range, report };
  }, [orders, today, selectedRange, trendUnit]);
  const { start, end, current, allTime } = report;

  function chooseRange(value: OrderRange) {
    setSelectedRange(value);
    if (value !== range) setTrendUnit(undefined);
  }

  return <section className="oa" aria-labelledby={heading}>
    <header className="oa-head">
      <div>
        <h2 id={heading}>经营分析</h2>
        <p>按工作单打印日期统计，同一订单只计一次。</p>
      </div>
    </header>
    <div className="oa-range" role="group" aria-label="统计日期范围">
      {rangeOptions.map(item => <button type="button" key={item} aria-pressed={range === item}
        onClick={() => chooseRange(item)}>{ranges[item]}</button>)}
    </div>
    <div className="oa-period-meta">
      <p><DateBand start={start} end={end} /></p>
      {range !== 'all' && allTime.orders > current.orders && <p className="oa-lifetime">已累计<strong>{count(allTime.orders)} 单</strong></p>}
    </div>
    <dl className="oa-totals" aria-label="订单件数">
      <Metric label="订单数" value={current.orders} unit="单" />
      <Metric label="商品件数" value={current.pieces} unit="件" />
    </dl>
    <OrderComparison report={report} />
    {current.orders === 0 ? <div className="oa-card oa-empty">
      <h3>{allTime.orders > 0 ? '这段时间没有打印记录' : '还没有订单记录'}</h3>
      <p>{allTime.orders > 0 ? '可以查看全部日期。' : '打印工作单后，这里的每日数据会自动累积。'}</p>
      {allTime.orders > 0 && range !== 'all' && <button type="button" onClick={() => chooseRange('all')}>查看全部记录</button>}
    </div> : <>
      <div className="oa-cards">
        <OrderTrend key={`trend-${range}`} report={report} changeUnit={setTrendUnit} />
        <OrderRankings key={`rankings-${range}`} report={report} />
      </div>
      <DemandSignals key={range} report={report} />
    </>}
  </section>;
}
