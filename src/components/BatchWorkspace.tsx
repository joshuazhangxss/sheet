import { readLastWorksheet, saveSharedHistory, sharedWarehouse } from '../lib/warehouseCloud';
import { getOperator } from '../lib/operator';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { batchProblems, displayMerchant, labelOrderLines, emptyBatch, emptyLine, fingerprint, lineProblems, loadDraft, orderKey, releaseBatch, saveDraft, suggestShipments } from '../lib/batchWorkflow';
import type { Asset, BatchDraft, OrderLine, Shipment, ReleasedBatch } from '../lib/batchWorkflow';
import { detectMapping, mergeImportedLines, importFields, readTables, screenshotPrefill, tableCanImport, tableToLines } from '../lib/batchImport';
import type { ImportField } from '../lib/batchImport';
import './BatchWorkspace.css';
import { batchOrderNote, isBatchRush } from '../lib/batchRush';
import { batchProductType } from '../lib/batchProductType';
import { dailyRecords, duplicatePrintOrders, yesterdayDuplicates, localDate, recordChanges, recordOrders, saveDailyRecord } from '../lib/dailyRecords';
import type { DailyRecord } from '../lib/dailyRecords';
import { archiveDailyRecords, readHistoryArchive } from '../lib/historyArchive';
import { syncPendingWorksheets } from '../lib/worksheetSync';
import { QuickOrderInput } from './QuickOrderInput';

function DailyRecordTable({ batch }: { batch: ReleasedBatch }) {
  const rows = batch.shipments.flatMap((shipment, index) => shipment.allocations.map(allocation => ({
    number: index + 1,
    line: batch.lines.find(line => line.id === allocation.lineId)!,
    qty: allocation.qty,
  })));
  const hasNotes = rows.some(row => batchOrderNote(row.line));
  return <div className="bw-table-wrap bw-record-grid"><table aria-label="已保存订单明细">
    <thead><tr><th>序号</th><th>订单号</th><th>商家 / 品牌</th><th>类型</th><th>颜色</th><th>尺寸</th><th>数量</th>{hasNotes && <th>备注</th>}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index}>
      <td>{String(row.number).padStart(3, '0')}</td><td>{row.line.orderId}</td><td>{displayMerchant(row.line)}</td>
      <td>{batchProductType(row.line)}</td><td>{row.line.color}</td><td>{row.line.size}</td><td className="bw-record-qty">{row.qty}</td>
      {hasNotes && <td className="bw-record-note">{batchOrderNote(row.line) || '—'}</td>}
    </tr>)}</tbody>
  </table></div>;
}

function AssetPreview({ asset, page = 1 }: { asset?: Asset; page?: number }) {
  const imageRef = useRef<HTMLImageElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!asset) return;
    const next = URL.createObjectURL(asset.file);
    if (imageRef.current) imageRef.current.src = next;
    if (frameRef.current) frameRef.current.src = `${next}#page=${page}&toolbar=1`;
    return () => URL.revokeObjectURL(next);
  }, [asset, page]);
  if (!asset) return <p>原文件不可用</p>;
  return asset.file.type.startsWith('image/') ? <img className="bw-image" ref={imageRef} alt={asset.name} />
    : <iframe className="bw-pdf" title={`标签预览 ${asset.name}`} ref={frameRef} />;
}

function OrderEditor({ initial, onSave, onAddMany, onCancel }: { initial: OrderLine; onSave: (line: OrderLine) => void; onAddMany: (lines: OrderLine[]) => void; onCancel: () => void }) {
  const [line, setLine] = useState(initial);
  function submit(event: FormEvent) {
    event.preventDefault();
    const next = { ...line, reviewed: true };
    const issues = lineProblems(next);
    if (issues.length) { setError(issues.join('；')); return; }
    onSave(next);
  }
  const [error, setError] = useState('');
  return <form className="bw-editor" onSubmit={submit}>
    <QuickOrderInput onAddMany={onAddMany} onExtract={values => setLine(current => ({ ...current, ...values, id: current.id }))} />
    <h3>{initial.source === '手动录入' ? '添加 / 修改订单商品' : '核对订单商品'}</h3>
    <p>每次添加一个商品；同一订单的其他商品使用相同订单号。</p>
    <div className="bw-form-grid">{(['orderId', 'product', 'size', 'color', 'qty'] as const).map(key => <label key={key}>
      {importFields[key]} *
      <input name={key} value={line[key]} type={key === 'qty' ? 'number' : 'text'} min={key === 'qty' ? 1 : undefined} step={key === 'qty' ? 1 : undefined}
        required
        onChange={e => setLine({ ...line, [key]: key === 'qty' ? Number(e.target.value) : e.target.value })} />
    </label>)}</div>
    {error && <p role="alert" className="bw-error">{error}</p>}
    <div className="bw-actions"><button className="bw-primary" type="submit">确认并保存商品</button><button type="button" onClick={onCancel}>取消</button></div>
  </form>;
}

function ShipmentEditor({ shipment, lines, onSave }: { shipment: Shipment; lines: OrderLine[]; onSave: (allocations: Shipment['allocations']) => void }) {
  const groups = new Map<string, OrderLine[]>();
  lines.filter(l => !l.excluded).forEach(l => groups.set(orderKey(l), [...(groups.get(orderKey(l)) ?? []), l]));
  const initialLine = lines.find(l => l.id === shipment.allocations[0]?.lineId);
  const [selected, setSelected] = useState(initialLine ? orderKey(initialLine) : '');
  const [amounts, setAmounts] = useState<Record<string, number>>(Object.fromEntries(shipment.allocations.map(a => [a.lineId, a.qty])));
  const selectedLines = groups.get(selected) ?? [];
  const allocations = selectedLines.map(l => ({ lineId: l.id, qty: amounts[l.id] ?? l.qty })).filter(a => a.qty > 0);
  return <div className="bw-editor">
    <label>选择这个包裹对应的订单<select aria-label="选择包裹订单" value={selected} onChange={e => { setSelected(e.target.value); setAmounts({}); }}>
      <option value="">请选择订单</option>{[...groups].map(([key, group]) => <option key={key} value={key}>{group[0].seller} · {group[0].orderId} · {group[0].recipient}</option>)}
    </select></label>
    <p>多包裹订单：填写本标签包裹内的商品数量。不在此包裹的商品填 0。</p>
    {selectedLines.map(line => <label key={line.id}>{line.product} · {line.color} · {line.size}（订单共 {line.qty}）
      <input aria-label={`包裹数量 ${line.id}`} type="number" min="0" max={line.qty} step="1" value={amounts[line.id] ?? line.qty} onChange={e => setAmounts({ ...amounts, [line.id]: Number(e.target.value) })} />
    </label>)}
    <button className="bw-primary" disabled={!allocations.length || allocations.some(a => !Number.isSafeInteger(a.qty) || a.qty > (lines.find(l => l.id === a.lineId)?.qty ?? 0))}
      onClick={() => onSave(allocations)}>确认这个标签和包裹内容</button>
  </div>;
}

export function BatchWorkspace({ onAdvanced }: { onAdvanced: () => void }) {
  const [stripPaper, setStripPaper] = useState<'4x6' | '100x150'>('4x6');
  const [records, setRecords] = useState<DailyRecord[]>([]);
  const [showRecords, setShowRecords] = useState(false);
  const [repeatPrint, setRepeatPrint] = useState<DailyRecord | null>(null);
  const printLock = useRef(false);
  const repeatDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (repeatPrint) repeatDialog.current?.showModal();
  }, [repeatPrint]);
  const [draft, setDraft] = useState<BatchDraft>(emptyBatch);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [saveStatus, setSaveStatus] = useState('正在恢复草稿…');
  const [savedDraft, setSavedDraft] = useState<BatchDraft>(() => draft);
  const [failedDraft, setFailedDraft] = useState<BatchDraft | null>(null);
  const [step, setStep] = useState(0);
  const [editor, setEditor] = useState<OrderLine | null>(null);
  const [selectedScreenshot, setSelectedScreenshot] = useState<string | null>(null);
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [worksheetPreview, setWorksheetPreview] = useState<{ batchId: string; asset: Asset } | null>(null);
  const [selectedPrint, setSelectedPrint] = useState<number[]>([]);
  const [errorSearch, setErrorSearch] = useState('');
  const errorEditorRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (editor && step === 2) errorEditorRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [editor, step]);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [showAllOrders, setShowAllOrders] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const historyBackupInput = useRef<HTMLInputElement>(null);
  const historyArchiveLock = useRef(false);
  const importing = useRef(false);
  const displayedSaveStatus = ready && savedDraft !== draft && failedDraft !== draft ? '保存中…' : saveStatus;
  useEffect(() => {
    if (!sharedWarehouse || !ready) return;
    let disposed = false;
    let syncing = false;
    async function resumeWorksheets() {
      if (syncing || !navigator.onLine || document.visibilityState !== 'visible') return;
      syncing = true;
      try {
        const saved = await syncPendingWorksheets();
        if (!disposed) setRecords(saved);
      } catch {
        // The next online event or the manual sync button can retry the outbox.
      } finally { syncing = false; }
    }
    void resumeWorksheets();
    window.addEventListener('online', resumeWorksheets);
    document.addEventListener('visibilitychange', resumeWorksheets);
    return () => {
      disposed = true;
      window.removeEventListener('online', resumeWorksheets);
      document.removeEventListener('visibilitychange', resumeWorksheets);
    };
  }, [ready]);
  useEffect(() => {
    let active = true;
    loadDraft().then(value => {
      if (!active) return;
      if (value?.version === 1) { setDraft(value); setSavedDraft(value); }
      setSaveStatus('已保存到此浏览器');
      setReady(true);
    })
      .catch(() => { if (active) { setSaveStatus('草稿读取失败，请刷新重试，以免覆盖已有批次。'); setLoadError(true); } });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!ready || savedDraft === draft) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setSaveStatus('保存中…');
      saveDraft(draft).then(() => { if (active) { setSavedDraft(draft); setSaveStatus('已保存到此浏览器'); } })
        .catch(error => {
          if (!active) return;
          setFailedDraft(draft);
          setSaveStatus(error instanceof Error ? `保存失败：${error.message}` : '保存失败，请检查浏览器空间后重试。');
        });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [draft, ready, savedDraft]);
  useEffect(() => {
    const preventLoss = (event: BeforeUnloadEvent) => {
      if (busy || displayedSaveStatus !== '已保存到此浏览器') event.preventDefault();
    };
    window.addEventListener('beforeunload', preventLoss);
    return () => window.removeEventListener('beforeunload', preventLoss);
  }, [busy, displayedSaveStatus]);
  const shipments = suggestShipments(draft.lines, draft.labels, draft.assignments);
  const issues = batchProblems(draft, shipments);
  const activeLines = labelOrderLines(draft.lines, shipments);
  const released = draft.history.find(b => b.id === (historyId ?? draft.releasedId));
  const worksheetStock = released && records.find(record => record.batch.id === released.id && record.worksheetSync)?.worksheetSync;
  const frozen = Boolean(busy);
  const activeIds = new Set(activeLines.map(l => l.id));
  const outsideCount = draft.lines.filter(l => !l.excluded && !activeIds.has(l.id)).length;
  const allocationRef = useRef<HTMLElement>(null);
  useEffect(() => { if (selectedLabel && step === 2) allocationRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [selectedLabel, step]);
  const chosenShipment = shipments.find(s => s.label.id === selectedLabel);
  const screenshot = draft.screenshots.find(s => s.id === selectedScreenshot);
  function change(next: BatchDraft) {
    setDraft(draft.releasedId ? { ...next, id: emptyBatch().id, revises: draft.releasedId, releasedId: null } : next);
    setHistoryId(null); setSelectedPrint([]); setWorksheetPreview(null);
  }
  function clearBatch() {
    setDraft(emptyBatch()); setEditor(null); setSelectedScreenshot(null); setSelectedLabel(null);
    setHistoryId(null); setSelectedPrint([]); setWorksheetPreview(null); setShowAllOrders(false); setOnlyIssues(false);
    setErrorSearch(''); setStep(0); setMessage('已清空，可以重新上传。');
  }
  function saveMany(lines: OrderLine[]) {
    const ids = lines.map(line => line.orderId.trim().toUpperCase());
    if (new Set(ids).size !== ids.length || draft.lines.some(line => !line.excluded && ids.includes(line.orderId.trim().toUpperCase()))) throw new Error('包含已经添加的订单号，请先删除重复订单再添加。');
    change({ ...draft, lines: [...draft.lines, ...lines] });
    setEditor(null); setMessage(`已添加 ${lines.length} 个订单，上传标签后会自动匹配。`);
  }
  function saveLine(line: OrderLine) {
    const exists = draft.lines.some(l => l.id === line.id);
    change({ ...draft, assignments: {}, lines: exists ? draft.lines.map(l => l.id === line.id ? line : l) : [...draft.lines, line],
      screenshots: draft.screenshots.map(s => s.id === selectedScreenshot ? { ...s, lineIds: [...new Set([...(s.lineIds ?? []), line.id])] } : s),
    });
    setEditor(null); setMessage('订单已保存，标签已重新匹配。');
  }
  function removeFile(assetId: string) {
    const screenshotLines = new Set(draft.screenshots.filter(s => s.assetId === assetId).flatMap(s => s.lineIds ?? []));
    change({ ...draft, lines: draft.lines.filter(l => !l.id.startsWith(assetId) && !screenshotLines.has(l.id)),
      labels: draft.labels.filter(l => l.assetId !== assetId), pending: draft.pending.filter(t => !t.id.startsWith(assetId)),
      screenshots: draft.screenshots.filter(s => s.assetId !== assetId), assignments: {},
    });
    setSelectedLabel(null); setSelectedScreenshot(null); setEditor(null);
  }
  async function intake(files: File[]) {
    if (!files.length || importing.current || frozen) return;
    importing.current = true;
    setBusy('正在识别文件…');
    const next = structuredClone(draft);
    const errors: string[] = [];
    let imported = 0;
    let readLabelCount = 0;
    try {
      for (const file of files) {
        setBusy(`正在处理 ${file.name}…`);
        try {
          const id = await fingerprint(file);
          // Same bytes are duplicates even when renamed. Historical assets may be reused in a new draft.
          if (next.labels.some(l => l.assetId === id) || next.lines.some(l => l.id.startsWith(id)) || next.pending.some(t => t.id.startsWith(id)) || next.screenshots.some(s => s.assetId === id)) {
            errors.push(`${file.name}: 相同内容已导入，已跳过`); continue;
          }
          if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
            const { parseLabelPdf } = await import('../lib/labelPdf');
            const { getLabelImportSequence } = await import('../lib/labelMatching');
            const parsed = await parseLabelPdf(file);
            const summary = getLabelImportSequence(parsed);
            let recognizedPages = summary.orderedLabelPages;
            if (!summary.complete && summary.orderedLabelPages.some(page => page.text.trim().length < 30)) {
              try {
                const { recognizeLabelPages } = await import('../lib/batchOcr');
                recognizedPages = await recognizeLabelPages(file, summary.orderedLabelPages, setBusy);
              } catch { errors.push(`${file.name}: 扫描标签识别未完成，请在匹配页核对原件并手动分配。`); }
            }
            const pages = recognizedPages.map(p => ({ ...p, id: `${id}:${p.pageNumber}`, sourceName: `${file.name} [${id.slice(0, 6)}]` }));
            if (!pages.length) throw new Error('没有可用运输标签页');
            const sequenceIds = summary.fallbackOrderIds;
            if (!summary.complete && sequenceIds.length) errors.push(`${file.name}: 已保留 ${pages.length} 张标签。汇总页的 ${sequenceIds.length} 个订单号无法核对页序，系统将按标签文字匹配，请检查待确认标签。`);
            const originalText = new Map(summary.orderedLabelPages.map(page => [page.pageNumber, page.text]));
            next.labels.push(...pages.map((p, index) => ({ ...p, assetId: id, excluded: false, ocr: originalText.get(p.pageNumber) !== p.text, sequenceOrderId: summary.complete ? sequenceIds[index] : undefined })));
            readLabelCount += pages.length;
            next.warnings.push(...parsed.warnings);
            if (!next.assets.some(a => a.id === id)) next.assets.push({ id, name: file.name, file });
          } else if (/\.(png|jpe?g|webp|bmp)$/i.test(file.name) || file.type.startsWith('image/')) {
            if (!next.assets.some(a => a.id === id)) next.assets.push({ id, name: file.name, file });
            let text = '';
            try {
              setBusy(`截图文字识别 ${file.name}（首次需下载识别模型）…`);
              const { createWorker } = await import('tesseract.js');
              const worker = await createWorker('eng');
              try { text = (await worker.recognize(file)).data.text; } finally { await worker.terminate(); }
            } catch { errors.push(`${file.name}: OCR 未完成。截图已保留，可对照图片手动录入。`); }
            next.screenshots.push({ id, assetId: id, text, reviewed: false });
          } else if (/\.(csv|txt|tsv|xlsx|xls)$/i.test(file.name)) {
            const tables = await readTables(file, id);
            if (!tables.length) throw new Error('没有找到数据行');
            for (const table of tables) {
              if (tableCanImport(table)) {
                const merged = mergeImportedLines(next.lines, tableToLines(table));
                next.lines = merged.lines;
                if (merged.skipped) errors.push(`${table.name}: 已忽略 ${merged.skipped} 行跨文件重复商品，数量未重复计算。`);
              }
              else next.pending.push(table);
            }
            if (!next.assets.some(a => a.id === id)) next.assets.push({ id, name: file.name, file });
          } else throw new Error('暂不支持此格式，请使用 CSV / TXT / Excel / PDF / 图片');
          imported++;
        } catch (error) { errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
      }
      next.warnings.push(...errors);
      change(next);
      const matches = suggestShipments(next.lines, next.labels, next.assignments);
      const matchedCount = matches.filter(match => match.confirmed).length;
      const readStatus = readLabelCount ? `本次读取 ${readLabelCount} 张标签。` : '';
      const matchStatus = matches.length ? `本批已匹配 ${matchedCount} 张，待匹配 ${matches.length - matchedCount} 张。` : '';
      const importStatus = errors.length ? `${errors.length} 条提示，请查看导入记录。` : '';
      setMessage(`已处理 ${imported} 个文件。${readStatus}${matchStatus}${importStatus}`);
    } finally { importing.current = false; setBusy(''); }
  }
  async function release() {
    if (draft.releasedId) { setHistoryId(null); setStep(3); return; }
    setBusy('正在保存发布批次…');
    try {
      const batch = releaseBatch(draft);
      const next = { ...draft, releasedId: batch.id, history: [...draft.history, batch] };
      await saveDraft(next);
      setSavedDraft(next);
      setSaveStatus('已保存到此浏览器');
      setDraft(next); setHistoryId(null); setSelectedPrint([]); setStep(3);
      setMessage('已生成打印结果，可返回继续上传。');
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(''); }
  }
  async function exportPdf(kind: 'labels' | 'labels-strip' | 'list' | 'worksheet' | 'selected', preview = false, decision?: 'save' | 'skip') {
    if (!released || printLock.current) return;
    printLock.current = true;
    setBusy('正在生成打印 PDF…');
    try {
      const now = new Date();
      const date = localDate(now);
      let latest: DailyRecord | undefined;
      const existing = !preview && (kind === 'worksheet' || !sharedWarehouse) ? await dailyRecords() : [];
      if (kind === 'worksheet' && !preview) {
        setRecords(existing);
        latest = existing.find(r => r.date === date);
        if (decision && repeatPrint?.date !== date) {
          setRepeatPrint(null);
          setMessage('工作单日期已变更，请重新点击打印。');
          return;
        }
        if (latest && (!decision || latest.id !== repeatPrint?.id)) { setRepeatPrint(latest); return; }
      }
      if (!preview) {
        const printing = kind === 'selected' ? { ...released, shipments: released.shipments.filter((_, index) => selectedPrint.includes(index)) } : released;
        let warning = '';
        if (sharedWarehouse) {
          try {
            const worksheet = await readLastWorksheet();
            if (worksheet) {
              const duplicates = duplicatePrintOrders(printing, worksheet.orderIds);
              if (duplicates.length) warning = `发现 ${duplicates.length} 个订单与上次云端工作单（${worksheet.date}）重复：\n\n${duplicates.join('\n')}\n\n点“取消”返回检查，确认要补打时点“确定”。`;
            }
          } catch {
            warning = '暂时无法核对上次云端工作单。请检查本批文件，确认后点“确定”继续打印。';
          }
        } else {
          const duplicates = yesterdayDuplicates(printing, existing, now, draft.history);
          if (duplicates.length) warning = `发现 ${duplicates.length} 个订单昨天已打印或保存：\n\n${duplicates.join('\n')}\n\n请检查是否误上传了昨天的文件。\n点“取消”返回检查，确认要补打时点“确定”。`;
        }
        if (warning && !window.confirm(warning)) {
          setMessage('已取消打印，请检查本批上传文件。');
          setRepeatPrint(null);
          return;
        }
      }
      if (kind === 'worksheet' && draft.history.some(version => version.revises === released.id)) {
        throw new Error('工作单已有更新版本，请选择最新批次打印。');
      }
      const { batchDocumentPdf, orderedLabelsPdf } = await import('../lib/batchPdf');
      const bytes = kind === 'labels' || kind === 'labels-strip' || kind === 'selected'
        ? await orderedLabelsPdf(released, draft.assets, kind === 'selected' ? selectedPrint : undefined, kind === 'labels-strip', stripPaper)
        : await batchDocumentPdf(released, kind, date);
      if (preview) {
        setWorksheetPreview({ batchId: released.id, asset: { id: released.id, name: '生产工作单', file: new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }) } });
        setMessage('预览已生成。下载工作单时会保存每日订单记录。');
        return;
      }
      let saved: DailyRecord | undefined;
      if (kind === 'worksheet' && decision !== 'skip') {
        saved = await saveDailyRecord(released, date, latest?.id ?? null, {
          printedBy: getOperator(),
          syncWorksheet: sharedWarehouse,
        });
        setRecords([saved, ...existing]);
      }
      setRepeatPrint(null);
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }));
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = `${released.id.slice(0, 8)}-${kind}${kind === 'selected' ? `-${selectedPrint.map(i => i + 1).join('_')}` : ''}.pdf`; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setDraft(current => ({ ...current, history: current.history.map(b => b.id === released.id ? { ...b, downloads: [...b.downloads, { at: new Date().toISOString(), kind: kind === 'selected' ? `补打 ${selectedPrint.map(i => i + 1).join(', ')}` : kind }] } : b) }));
      let syncMessage = '';
      if (saved?.worksheetSync) {
        setBusy('PDF 已生成，正在同步订单与库存…');
        try {
          if (!navigator.onLine) throw new Error('当前网络已断开');
          setRecords(await syncPendingWorksheets());
          syncMessage = '已同步到每日订单和经营分析。';
        } catch (error) {
          const reason = error instanceof Error ? error.message.replace(/。$/, '') : '同步未完成';
          const latestRecords = await dailyRecords().catch(() => undefined);
          if (latestRecords) setRecords(latestRecords);
          const completed = latestRecords?.some(record => record.id === saved.id && record.worksheetSync?.state === 'complete');
          syncMessage = completed ? '已同步到每日订单和经营分析。'
            : `已保存在此浏览器。订单和库存待同步确认。${reason}。可在「每日记录」中重新同步。`;
        }
      }
      const details = kind === 'worksheet'
        ? `${saved ? `已保存每日订单记录。${syncMessage}` : '本次未新增每日记录。'}打开文件打印。`
        : '打开文件后打印，运输标签请选择实际尺寸 100%。';
      setMessage(`PDF 已生成。${details}`);
    } catch (error) { setMessage(`生成失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { printLock.current = false; setBusy(''); }
  }
  async function openRecords() {
    try { setRecords(await dailyRecords()); setShowRecords(true); }
    catch { setMessage('每日记录读取失败，请重试。'); }
  }
  async function readLocalHistory() {
    const saved = await dailyRecords();
    setRecords(saved);
    return archiveDailyRecords(saved);
  }

  async function exportHistoryBackup() {
    if (busy || historyArchiveLock.current) return;
    historyArchiveLock.current = true;
    setBusy('正在准备历史备份…');
    try {
      const orders = await readLocalHistory();
      if (!orders.length) { setMessage('当前浏览器没有可导出的历史订单。'); return; }
      const backup = { format: 'warehouse-daily-history-v1', orders };
      const file = new Blob([JSON.stringify(backup)], { type: 'application/json' });
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = `order-history-${localDate()}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setMessage(`已导出 ${orders.length} 条历史订单。`);
    } catch (error) {
      setMessage(`导出失败：${error instanceof Error ? error.message : String(error)}`);
    } finally { historyArchiveLock.current = false; setBusy(''); }
  }

  async function syncHistoryBackup(file?: File) {
    if (!sharedWarehouse || busy || historyArchiveLock.current) return;
    historyArchiveLock.current = true;
    setBusy(file ? '正在核对历史备份…' : '正在读取本机历史记录…');
    try {
      const saved = file ? [] : await syncPendingWorksheets();
      if (!file) setRecords(saved);
      const orders = file ? readHistoryArchive(JSON.parse(await file.text()) as unknown) : archiveDailyRecords(saved);
      if (!orders.length) {
        setMessage(file ? '备份里没有历史订单。' : '当前浏览器和网址没有旧记录。可以从原来的网址导出备份，再导入共享订单。');
        return;
      }
      setBusy(`正在同步 ${orders.length} 条订单…`);
      await saveSharedHistory(orders);
      setMessage(`已提交 ${orders.length} 条历史订单。可以在手机的每日订单和经营分析中查看。`);
    } catch (error) {
      const reason = error instanceof SyntaxError ? '请选择导出的历史备份 JSON 文件。' : error instanceof Error ? error.message : String(error);
      setMessage(`历史订单同步失败：${reason}`);
    } finally { historyArchiveLock.current = false; setBusy(''); }
  }
  if (!ready) return <main className="bw"><h1>订单批次工作台</h1><p role="status">{displayedSaveStatus}</p>{loadError && <button onClick={() => window.location.reload()}>重新读取草稿</button>}</main>;
  return <main className="bw">
    <div className="bw-save"><span>{displayedSaveStatus}</span><div className="bw-actions">
      <button disabled={Boolean(busy)} onClick={clearBatch} title="清空当前批次；保留每日订单记录和已下载的 PDF">清空并重新上传</button>
      <button disabled={Boolean(busy)} onClick={() => void openRecords()}>每日记录</button><details className="bw-more"><summary>更多</summary><button onClick={onAdvanced} disabled={Boolean(busy)}>高级工作台</button></details>
    </div></div>
    <nav className="bw-steps" aria-label="批次步骤">{[{ label: '上传文件', value: 0 }, { label: '打印', value: 3 }].map(({ label, value }, index) => <button disabled={Boolean(busy)} aria-current={(step === 1 ? 2 : step) === value ? 'step' : undefined} className={(step === 1 ? 2 : step) === value ? 'active' : ''} key={label} onClick={() => { if (value === 3 && !draft.releasedId) { if (!draft.releasedId && issues.length) setStep(2); else void release(); } else setStep(value); }}><span>{index + 1}</span>{label}</button>)}</nav>
    <div className="bw-shortcuts"><button onClick={() => setStep(1)}>查看 / 修改订单</button></div>
    <div className="bw-metrics"><div><strong>{new Set(activeLines.map(orderKey)).size}</strong><span>订单</span></div><div><strong>{activeLines.reduce((n, l) => n + l.qty, 0)}</strong><span>商品数量</span></div><div><strong>{shipments.length}</strong><span>运输标签</span></div><div><strong>{new Set(draft.lines.filter(line => !line.excluded && isBatchRush(line)).map(orderKey)).size}</strong><span>导入加急订单</span></div></div>
    {(busy || message) && <p className="bw-message" role="status">{busy || message}</p>}
    {repeatPrint && released && <dialog ref={repeatDialog} className="bw-daily-overlay" aria-label="当天工作单已保存" onCancel={event => { event.preventDefault(); if (!busy) setRepeatPrint(null); }}><section className="bw-card">
      <h2>当天工作单已保存</h2><p>与 {repeatPrint.date} 第 {repeatPrint.version} 版比较，是否保存为新版本？旧版本会保留。</p>
      {recordChanges(repeatPrint.batch, released).length ? <div className="bw-table-wrap"><table><thead><tr><th>变化</th><th>订单号</th><th>原记录</th><th>当前</th></tr></thead><tbody>{recordChanges(repeatPrint.batch, released).map(c => <tr key={c.key}><td>{c.kind}</td><td>{c.orderId}</td><td>{c.before}</td><td>{c.after}</td></tr>)}</tbody></table></div> : <p>订单内容没有变化。</p>}
      <p>标签数量：{repeatPrint.batch.shipments.length} → {released.shipments.length}</p>
      {message.startsWith('生成失败') && <p role="alert">{message}</p>}
      <div className="bw-actions"><button disabled={Boolean(busy)} onClick={() => void exportPdf('worksheet', false, 'save')}>保存新版本并打印</button><button disabled={Boolean(busy)} onClick={() => void exportPdf('worksheet', false, 'skip')}>只补打，不保存</button><button disabled={Boolean(busy)} onClick={() => setRepeatPrint(null)}>取消</button></div>
    </section></dialog>}
    {showRecords && <section className="bw-card" aria-label="每日订单记录">
      <div className="bw-actions">
        <h2>每日订单记录</h2>
        <button disabled={Boolean(busy)} onClick={() => setShowRecords(false)}>关闭记录</button>
      </div>
      <p className="bw-muted">{sharedWarehouse ? '下载工作单后，订单会同步到每日订单和经营分析。工作单原文件保存在下载设备。' : '工作单记录保存在当前浏览器和网址。'}</p>
      <div className="bw-actions">
        {sharedWarehouse && <button className="bw-primary" disabled={Boolean(busy) || !records.length} onClick={() => void syncHistoryBackup()}>同步本机记录</button>}
        <button disabled={Boolean(busy) || !records.length} onClick={() => void exportHistoryBackup()}>导出历史备份</button>
        {sharedWarehouse && <>
          <button disabled={Boolean(busy)} onClick={() => historyBackupInput.current?.click()}>导入历史备份</button>
          <input ref={historyBackupInput} type="file" accept=".json,application/json" hidden aria-label="选择历史备份" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void syncHistoryBackup(file);
          }} />
        </>}
      </div>
      {sharedWarehouse && <p className="bw-muted">旧记录若保存在其他网址，请在原浏览器打开旧网址导出，再回这里导入。</p>}
      {!records.length && <p>当前浏览器和网址没有每日记录。生成生产工作单后会自动保存。</p>}
      {records.map(r => <details key={r.id}><summary>{r.date} · 第 {r.version} 版 · {recordOrders(r.batch).length} 单 · {new Date(r.savedAt).toLocaleTimeString()}{r.printedBy && ` · ${r.printedBy}`}{r.pendingSync && ' · 待同步'}{r.worksheetSync?.state === 'pending' && ' · 库存待同步'}</summary><DailyRecordTable batch={r.batch} /></details>)}
    </section>}
    <fieldset className="bw-content" disabled={Boolean(busy)}>
    {step === 0 && <>
      <section className="bw-card"><h2>上传文件</h2>
        <div className="bw-drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!busy) void intake(Array.from(e.dataTransfer.files)); }}>
          <strong>拖入订单、标签或截图</strong><p>支持表格、PDF 和图片，无需改名或排序</p>
          <button className="bw-primary" disabled={frozen} onClick={() => fileInput.current?.click()}>选择文件，可多选</button>
          <input ref={fileInput} type="file" multiple accept=".csv,.txt,.tsv,.xlsx,.xls,.pdf,.png,.jpg,.jpeg,.webp,.bmp" hidden onChange={e => { void intake(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
        </div>
        <div className="bw-actions"><button disabled={frozen} onClick={() => { setEditor(emptyLine()); setStep(1); }}>＋ 手动添加订单</button><button className="bw-primary" disabled={!shipments.length} onClick={() => { if (!draft.releasedId && issues.length) setStep(2); else void release(); }}>查看结果并打印 →</button></div>
      </section>
      {draft.assets.some(asset => draft.lines.some(l => l.id.startsWith(asset.id)) || draft.labels.some(l => l.assetId === asset.id) || draft.pending.some(t => t.id.startsWith(asset.id)) || draft.screenshots.some(s => s.assetId === asset.id)) && <section className="bw-card"><h3>本批文件</h3>{draft.assets.filter(asset => draft.lines.some(l => l.id.startsWith(asset.id)) || draft.labels.some(l => l.assetId === asset.id) || draft.pending.some(t => t.id.startsWith(asset.id)) || draft.screenshots.some(s => s.assetId === asset.id)).map(asset => <div className="bw-file" key={asset.id}><div><strong>{asset.name}</strong><small>{draft.lines.filter(l => l.id.startsWith(asset.id)).length} 个商品行 · {draft.labels.filter(l => l.assetId === asset.id).length} 个标签页 · {(asset.file.size / 1024).toFixed(0)} KB</small></div><button disabled={frozen} onClick={() => removeFile(asset.id)}>移除此文件</button></div>)}</section>}
      {draft.pending.map(table => <section className="bw-card" key={table.id}><h3>识别表格字段：{table.name}</h3><p>{table.records.length} 行。选择每个字段对应的列；不会猜测未知格式。</p>
        <div className="bw-form-grid">{(Object.keys(importFields) as ImportField[]).map(key => <label key={key}>{importFields[key]}<select aria-label={`映射 ${importFields[key]}`} disabled={frozen} value={table.mapping[key] ?? ''} onChange={e => change({ ...draft, pending: draft.pending.map(t => t.id === table.id ? { ...t, mapping: { ...t.mapping, [key]: e.target.value } } : t) })}><option value="">不使用</option>{Object.keys(table.records[0] ?? {}).map(h => <option key={h}>{h}</option>)}</select></label>)}</div>
        <details><summary>预览前 3 行</summary><pre>{JSON.stringify(table.records.slice(0, 3), null, 2)}</pre></details>
        <div className="bw-actions"><button disabled={frozen || !table.mapping.product || !table.mapping.qty || !table.mapping.orderId} onClick={() => { const merged = mergeImportedLines(draft.lines, tableToLines(table)); change({ ...draft, lines: merged.lines, pending: draft.pending.filter(t => t.id !== table.id), warnings: merged.skipped ? [...draft.warnings, `${table.name}: 已忽略 ${merged.skipped} 行跨文件重复商品，数量未重复计算。`] : draft.warnings }); }}>应用映射并导入</button><button disabled={frozen} onClick={() => change({ ...draft, pending: draft.pending.filter(t => t.id !== table.id) })}>排除此表格</button><button disabled={frozen} onClick={() => change({ ...draft, pending: draft.pending.map(t => t.id === table.id ? { ...t, mapping: detectMapping(Object.keys(t.records[0])) } : t) })}>重置映射</button></div>
      </section>)}
      {draft.screenshots.length > 0 && <section className="bw-card"><h3>截图录入</h3>{draft.screenshots.map(s => <div className="bw-file" key={s.id}><span>{draft.assets.find(a => a.id === s.assetId)?.name} · {s.reviewed ? '已处理' : '需核对录入'}</span><button disabled={frozen} onClick={() => { setSelectedScreenshot(s.id); setEditor({ ...emptyLine(), ...screenshotPrefill(s.text) }); setStep(1); }}>查看并录入</button></div>)}</section>}
      {draft.warnings.length > 0 && <section className="bw-card"><details open><summary>导入记录与提示（{draft.warnings.length}）</summary><ul>{draft.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details></section>}
    </>}
    {step === 1 && <>
      {screenshot && <section className="bw-card bw-preview-grid"><AssetPreview asset={draft.assets.find(a => a.id === screenshot.assetId)} /><div><h3>对照截图，确认每件商品</h3><pre>{screenshot.text || '未识别到文字，可对照图片录入。'}</pre><p>多件商品需分别添加。全部录入后再标记截图完成。</p><div className="bw-actions"><button disabled={frozen} onClick={() => setEditor({ ...emptyLine(), ...screenshotPrefill(screenshot.text) })}>继续添加截图商品</button><button disabled={frozen || !screenshot.lineIds?.length} onClick={() => { change({ ...draft, screenshots: draft.screenshots.map(s => s.id === screenshot.id ? { ...s, reviewed: true } : s) }); setSelectedScreenshot(null); setEditor(null); }}>完成截图录入</button><button disabled={frozen} onClick={() => { change({ ...draft, screenshots: draft.screenshots.map(s => s.id === screenshot.id ? { ...s, reviewed: true } : s) }); setSelectedScreenshot(null); setEditor(null); }}>排除此截图</button></div></div></section>}
      {editor && !frozen && <OrderEditor key={editor.id} initial={editor} onSave={saveLine} onAddMany={saveMany} onCancel={() => setEditor(null)} />}
      <section className="bw-card bw-order-details"><div className="bw-section-head"><div><h2>订单商品</h2><p>缺少信息或重复的行需要修正。排除的订单不会进入本批生产单。</p></div><button disabled={frozen} onClick={() => setEditor(emptyLine())}>＋ 添加商品</button></div>
        <label className="bw-checkbox"><input type="checkbox" checked={onlyIssues} onChange={e => setOnlyIssues(e.target.checked)} />仅显示待核对商品</label><label className="bw-checkbox"><input type="checkbox" checked={showAllOrders} onChange={e => setShowAllOrders(e.target.checked)} />查看全部导入数据（含无标签订单）</label>
        <div className="bw-table-wrap"><table><thead><tr><th>账号 / 订单</th><th>产品 / 颜色 / 尺寸</th><th>数量</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {draft.lines.filter(l => (showAllOrders || activeIds.has(l.id)) && (!onlyIssues || (activeIds.has(l.id) && lineProblems(l).length))).map(line => <tr className={line.excluded ? 'excluded' : ''} key={line.id}><td>{line.seller || '未指定账号'}<br /><strong>{line.orderId || '缺少订单号'}</strong><small>{line.recipient}<br />{line.source}</small></td><td>{line.product}<br />{line.color || '缺少颜色'} · {line.size || '缺少尺寸'}<small>{batchOrderNote(line)}</small></td><td>{line.qty}</td><td>{line.excluded ? '已排除' : !activeIds.has(line.id) ? '无对应标签 · 已忽略' : lineProblems(line).join('；') || (shipments.some(s => !s.confirmed && s.allocations.some(a => a.lineId === line.id)) ? '有匹配建议 · 标签待确认' : '已匹配')}</td><td><div className="bw-actions"><button disabled={frozen} onClick={() => setEditor(line)}>编辑</button><button disabled={frozen} onClick={() => change({ ...draft, assignments: {}, lines: draft.lines.map(l => l.id === line.id ? { ...l, excluded: !l.excluded } : l) })}>{line.excluded ? '恢复' : '排除'}</button></div></td></tr>)}
          {!activeLines.length && !showAllOrders && <tr><td colSpan={5}>暂无标签对应订单。上传标签或补充订单数据后自动匹配；可勾选查看全部导入数据。</td></tr>}
        </tbody></table></div><div className="bw-actions"><button onClick={() => setStep(0)}>← 继续导入</button><button className="bw-primary" onClick={() => setStep(2)}>核对标签匹配 →</button></div>
      </section>
    </>}
    {step === 2 && <>
      <section className="bw-card bw-order-details" aria-label="查找并修改订单"><h2>查找并修改订单</h2>
        <label>订单号 / 收件人 / SKU<input aria-label="搜索待处理订单" value={errorSearch} onChange={e => setErrorSearch(e.target.value)} placeholder="粘贴报错中的订单号，也可输入姓名或 SKU" /></label>
        {errorSearch.trim() && <><button onClick={() => setErrorSearch('')}>清除搜索</button><div className="bw-table-wrap"><table><thead><tr><th>订单 / 收件人</th><th>商品</th><th>数量 / 状态</th><th>操作</th></tr></thead><tbody>{draft.lines.filter(l => `${l.orderId} ${l.recipient} ${l.sku}`.toLowerCase().includes(errorSearch.trim().toLowerCase())).map(line => <tr key={line.id}><td>{line.orderId}<br />{line.recipient}<small>{line.source}</small></td><td>{line.product}<br />{line.color} · {line.size}<small>{batchOrderNote(line)}</small></td><td>{line.qty}<br />{line.excluded ? '已排除' : lineProblems(line).join('；')}</td><td><button onClick={() => setEditor(line)}>修改商品</button>{shipments.filter(s => s.allocations.some(a => a.lineId === line.id) || s.label.sequenceOrderId === line.orderId).map(s => <button key={s.label.id} onClick={() => setSelectedLabel(s.label.id)}>{s.label.sourceName} · 第 {s.label.pageNumber} 页：分配数量</button>)}</td></tr>)}</tbody></table></div>
        {!draft.lines.some(l => `${l.orderId} ${l.recipient} ${l.sku}`.toLowerCase().includes(errorSearch.trim().toLowerCase())) && <p>没有找到订单，请缩短搜索内容或检查订单号。</p>}</>}
        {editor && !frozen && <div ref={errorEditorRef}><OrderEditor key={editor.id} initial={editor} onSave={saveLine} onAddMany={saveMany} onCancel={() => setEditor(null)} /></div>}
      </section>
      <section className="bw-card"><div className="bw-section-head"><div><h2>需要补充的信息</h2><p>正常匹配的订单无需核对，只处理以下异常。</p></div><button disabled={frozen || issues.length > 0} className="bw-primary" onClick={() => void release()}>继续打印</button></div>
        {!frozen && outsideCount > 0 && <p className="bw-muted">已自动忽略 {outsideCount} 个无对应标签的商品行，不计入本批数量、问题或工作单。</p>}
        {!frozen && issues.length > 0 && <details open className="bw-issues"><summary>查看待处理详情（{issues.length}）</summary><ul>{issues.map(issue => <li key={issue}>{issue}{draft.lines.find(l => l.orderId && issue.includes(l.orderId)) && <button onClick={() => setErrorSearch(draft.lines.find(l => l.orderId && issue.includes(l.orderId))!.orderId)}>查找此订单</button>}</li>)}</ul><div className="bw-actions"><button onClick={() => setStep(1)}>核对订单</button><button onClick={() => setStep(0)}>导入缺少的文件</button></div></details>}
        {shipments.some(s => !s.confirmed) && <div className="bw-table-wrap"><table aria-label="待确认标签"><thead><tr><th>标签文件 / 页码</th><th>建议订单 / 收件人</th><th>商品</th><th>原因</th><th>操作</th></tr></thead><tbody>{shipments.filter(s => !s.confirmed).map(s => <tr key={s.label.id}><td>{s.label.sourceName}<br /><strong>第 {s.label.pageNumber} 页</strong></td><td>{s.allocations.map(a => { const line = draft.lines.find(l => l.id === a.lineId)!; return <div key={a.lineId}>{line.orderId}<br />{line.recipient}</div>; })}{!s.allocations.length && '没有唯一匹配的订单'}</td><td>{s.allocations.map(a => { const line = draft.lines.find(l => l.id === a.lineId)!; return <div key={a.lineId}>{batchProductType(line)} · {line.color} · {line.size} · ×{a.qty}{isBatchRush(line) && <strong className="bw-rush"> · 加急</strong>}</div>; })}</td><td>{s.reason}</td><td><button onClick={() => setSelectedLabel(s.label.id)}>查看标签并确认</button></td></tr>)}</tbody></table></div>}
        <details className="bw-label-details"><summary>逐个查看标签（{draft.labels.length}）</summary>{draft.labels.map(label => { const match = shipments.find(s => s.label.id === label.id); return <div className="bw-file" key={label.id}><div><strong>{label.sourceName} · 第 {label.pageNumber} 页</strong><small>{label.excluded ? '已排除' : match?.reason} {match?.allocations.map(a => draft.lines.find(l => l.id === a.lineId)?.orderId).filter((v, i, arr) => arr.indexOf(v) === i).join(', ')}</small></div><div className="bw-actions"><button disabled={label.excluded || frozen} onClick={() => setSelectedLabel(label.id)}>查看 / 分配</button><button disabled={frozen} onClick={() => { change({ ...draft, labels: draft.labels.map(l => l.id === label.id ? { ...l, excluded: !l.excluded } : l) }); setSelectedLabel(null); }}>{label.excluded ? '恢复' : '排除标签'}</button></div></div>; })}</details>
      </section>
      {chosenShipment && !frozen && <section ref={allocationRef} className="bw-card bw-preview-grid"><AssetPreview asset={draft.assets.find(a => a.id === chosenShipment.label.assetId)} page={chosenShipment.label.pageNumber} /><div><h3>核对标签原件</h3><p>{chosenShipment.reason}</p><ShipmentEditor key={`${chosenShipment.label.id}:${JSON.stringify(chosenShipment.allocations)}`} shipment={chosenShipment} lines={draft.lines} onSave={allocations => { change({ ...draft, assignments: { ...draft.assignments, [chosenShipment.label.id]: { allocations, confirmed: true } } }); setSelectedLabel(null); }} /></div></section>}
    </>}
    {step === 3 && <section className="bw-card bw-print-center"><div className="bw-section-head"><div><h2>打印中心</h2><p className="bw-muted">{released?.labelOrder === 'upload' ? '按标签上传顺序排列，同一文件按原页码；序号对应打印页码。' : '历史批次保留原顺序；新增文件后会重新生成打印结果。'}</p></div><select aria-label="选择历史批次" value={historyId ?? draft.releasedId ?? ''} onChange={e => { setHistoryId(e.target.value); setSelectedPrint([]); }}><option value="">选择已发布批次</option>{draft.history.map(b => <option key={b.id} value={b.id}>{b.id.slice(0, 8)} · {new Date(b.createdAt).toLocaleString()}</option>)}</select></div>
      {released ? <><p>批次 {released.id.slice(0, 8)} · {released.shipments.length} 个包裹</p>{draft.history.some(b => b.revises === released.id) && <p className="bw-error">此批次已有更新版本，请选择最新批次打印。</p>}<div className="bw-actions"><button className="bw-primary" onClick={() => void exportPdf('labels')}>打印全部标签 PDF</button><button className="bw-primary" onClick={() => void exportPdf('labels-strip')}>打印标签＋裁剪信息条</button><button onClick={() => void exportPdf('list')}>2. 打印顺序对照单</button><button onClick={() => void exportPdf('worksheet')}>3. 打印生产工作单</button><button disabled={Boolean(busy)} onClick={() => void exportPdf('worksheet', true)}>预览生产工作单</button></div>
        {worksheetStock && <section className="bw-card" aria-label="库存处理结果">
          {worksheetStock.state === 'pending'
            ? <p>订单和库存待同步确认。联网后会重试，也可打开「每日记录 → 同步本机记录」。</p>
            : <>
              <p>成品库存已扣减 {worksheetStock.result.deducted} 件。</p>
              {worksheetStock.result.shortages.length > 0 && <details open>
                <summary>缺货 {worksheetStock.result.shortages.reduce((total, shortage) => total + shortage.shortage, 0)} 件</summary>
                <ul>{worksheetStock.result.shortages.map((item, index) => <li key={index}>
                  {item.order} · {item.type} · {item.color} · {item.size} · 需要 {item.requested} 件，缺 {item.shortage} 件
                </li>)}</ul>
              </details>}
            </>}
        </section>}
        <label>信息条标签纸尺寸<select aria-label="信息条标签纸尺寸" value={stripPaper} onChange={e => setStripPaper(e.target.value as '4x6' | '100x150')}><option value="4x6">4×6 英寸（101.6×152.4 mm）</option><option value="100x150">100×150 mm</option></select></label><p className="bw-muted">信息条格式：Yellow 7x7 z+k ★；z=直边，k=加环，bal=阳台，★=加急。运输标签在页内等比例缩小，保留完整内容。打印时选择相同纸张、100% 实际尺寸，关闭自动裁切；首次请试打检查条码。</p>
        {worksheetPreview?.batchId === released.id && <section className="bw-card" aria-label="生产工作单预览"><div className="bw-actions"><h3>生产工作单预览</h3><button onClick={() => setWorksheetPreview(null)}>关闭预览</button><button onClick={() => void exportPdf('worksheet')}>下载打印 PDF</button></div><AssetPreview asset={worksheetPreview.asset} /></section>}
        <div className="bw-table-wrap"><table><thead><tr><th>补打</th><th>序号</th><th>商家 / 品牌</th><th>标签背面：类型 · 颜色 · 尺寸 · 数量</th><th>订单号</th></tr></thead><tbody>{released.shipments.map((s, index) => <tr key={s.label.id}><td><input aria-label={`选择补打 ${index + 1}`} type="checkbox" checked={selectedPrint.includes(index)} onChange={e => setSelectedPrint(e.target.checked ? [...selectedPrint, index].sort((a, b) => a - b) : selectedPrint.filter(i => i !== index))} /></td><td>{String(index + 1).padStart(3, '0')}</td><td>{displayMerchant(released.lines.find(l => l.id === s.allocations[0].lineId)!)}</td><td>{s.allocations.map(a => { const l = released.lines.find(line => line.id === a.lineId)!; return <div key={a.lineId}>{batchProductType(l)} · {l.color} · {l.size} · ×{a.qty}{isBatchRush(l) && <strong className="bw-rush"> · 加急</strong>}</div>; })}</td><td>{released.lines.find(l => l.id === s.allocations[0].lineId)?.orderId}</td></tr>)}</tbody></table></div>
        <button disabled={!selectedPrint.length} onClick={() => void exportPdf('selected')}>只补打选中的标签（{selectedPrint.length}）</button><details><summary>文件生成记录（不代表实体打印完成）</summary><ul>{released.downloads.map((d, i) => <li key={i}>{new Date(d.at).toLocaleString()} · {d.kind}</li>)}</ul></details>
      </> : <p>上传订单和标签后，点击“打印”即可。</p>}
    </section>}
    </fieldset>
  </main>;
}
