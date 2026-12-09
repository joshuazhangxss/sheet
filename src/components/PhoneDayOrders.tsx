import { useState } from 'react';
import { isBatchRush } from '../lib/batchRush';
import { normalize } from '../lib/batchWorkflow';
import { stripRushNote } from '../lib/orderProcessing';
import { sizeKey } from '../lib/orderSpec';
import type { PrintedOrder } from '../lib/printedOrders';
import './PhoneDayOrders.css';

const dimension = String.raw`\d+(?:\.\d+)?\s*(?:(?:'|FT|FEET|FOOT|英尺)(?:\s*\d+(?:\.\d+)?\s*(?:"|INCHES|INCH|IN|英寸))?|(?:"|INCHES|INCH|IN|英寸))?`;
const sizeQuery = new RegExp(String.raw`(?<![A-Z\d.-])${dimension}(?:\s*[X×]\s*${dimension}){1,2}(?![A-Z\d.'"X×-])`, 'gu');

function canonical(value: string) {
  return value.replace(/[‘’′]/g, "'").replace(/[“”″]/g, '"')
    .normalize('NFKC').toUpperCase().replace(/[‐‑‒–—−]/g, '-').trim();
}

function matchingSize(value: string) {
  try { return sizeKey(value); }
  catch { return null; }
}

export function PhoneDayOrders({ orders: printedOrders, today }: { orders: PrintedOrder[]; today: string }) {
  const [chosenDate, setChosenDate] = useState('');
  const [query, setQuery] = useState('');
  const dates = new Set([today, ...printedOrders.map(order => order.date).filter(date => date <= today)]);
  const orderedDates = [...dates].sort((a, b) => b.localeCompare(a));
  const date = dates.has(chosenDate) ? chosenDate : today;
  const dayOrders = printedOrders.filter(order => order.date === date);

  const searchQuery = canonical(query);
  const sizes: string[] = [];
  const terms = searchQuery.replace(sizeQuery, value => {
    const size = matchingSize(value);
    if (!size) return value;
    sizes.push(size);
    return ' ';
  }).split(/\s+/).filter(Boolean);
  const orders = dayOrders.filter(order => {
    const number = canonical(order.number);
    if (searchQuery && (searchQuery === number || searchQuery === normalize(order.number))) return true;
    if (sizes.length) {
      const orderSizes = new Set(order.lines.map(line => matchingSize(line.size)));
      if (!sizes.every(size => orderSizes.has(size))) return false;
    }
    if (!terms.length) return true;
    const items = order.lines.map(line => `${line.size} ${line.color} ${line.type} ${line.sku} ${line.product} ${line.note}`);
    const searchText = canonical([order.number, normalize(order.number), order.seller, ...items].join(' '));
    return terms.every(term => searchText.includes(term));
  });
  const total = orders.reduce((sum, order) => sum + order.lines.reduce((count, line) => count + line.required, 0), 0);

  return <section className="wp-day-orders" aria-label="每日订单">
    <h2 className="wp-page-title">每日订单</h2>
    <label className="wp-day-date">
      打印日期
      <select aria-label="选择订单日期" value={date} onChange={event => {
        setChosenDate(event.target.value);
        setQuery('');
      }}>
        {orderedDates.map(day =>
          <option key={day} value={day}>{day === today ? `今天 · ${day}` : day}</option>,
        )}
      </select>
    </label>
    {dayOrders.length > 0 && <input className="wp-search" type="search" aria-label="搜索每日订单"
      placeholder="搜订单号、商家或尺寸" value={query} onChange={event => setQuery(event.target.value)} />}
    {!orders.length && <div className="wp-empty">
      <h3>{dayOrders.length ? '没有匹配的订单' : date === today ? '今天还没有打印的订单' : '这一天没有打印的订单'}</h3>
      {!dayOrders.length && orderedDates[1] && <button type="button" onClick={() => {
        setChosenDate(orderedDates[1]);
        setQuery('');
      }}>查看最近有订单的一天</button>}
    </div>}
    {orders.length > 0 && <p className="wp-day-total">{orders.length} 单 · {total} 件</p>}
    {orders.map(order => <article key={order.key} className="wp-card wp-day-order">
      <h3>{order.number || '未填写订单号'}</h3>
      {order.seller && <p>{order.seller}</p>}
      {order.printedBy && <p>操作人：{order.printedBy}</p>}
      <ul>
        {order.lines.map(line => {
          const rush = isBatchRush({ ...line, seller: order.seller, shippingService: '' });
          const note = stripRushNote(line.note).replace(/^加急(?=\s|[：:]|$)[：:]?\s*/, '');
          return <li key={line.id}>
            <span className="wp-day-product"><strong>{line.size}</strong> {line.color} · {line.type}</span>
            <strong className="wp-day-quantity">{line.required} 件</strong>
            {rush && <span className="wp-day-rush">加急</span>}
            {note && <p className="wp-day-note">{note}</p>}
          </li>;
        })}
      </ul>
    </article>)}
  </section>;
}
