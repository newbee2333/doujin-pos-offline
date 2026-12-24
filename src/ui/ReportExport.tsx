import { useState } from 'react';
import { exportInventoryCsv, exportInventoryTransactionsCsv, exportOrderItemsCsv, exportOrdersCsv, exportPaymentSummaryCsv, exportProductSalesCsv } from '../services/reports';
import { reportFilename } from '../services/report-format';
import { errorMessage } from '../store';
import { ErrorBox } from './components';

const CSV_OPTIONS = [
  { name: '订单', description: '每单的状态、金额和付款方式', export: exportOrdersCsv },
  { name: '订单明细', description: '每单购买了哪些商品及数量', export: exportOrderItemsCsv },
  { name: '库存', description: '当前实物、预留和可售数量', export: exportInventoryCsv },
  { name: '库存流水', description: '每次库存变化及对应订单', export: exportInventoryTransactionsCsv },
  { name: '商品销售汇总', description: '各商品的销售数量与金额', export: exportProductSalesCsv },
  { name: '付款汇总', description: '各收款方式的收款、退款和净收款', export: exportPaymentSummaryCsv }
];

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export default function ReportExport({ eventId, eventName }: { eventId: string; eventName: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedName, setSavedName] = useState('');
  const [csvIndex, setCsvIndex] = useState(0);

  async function run(kind: 'xlsx' | 'csv') {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSavedName('');
    try {
      let filename: string;
      let blob: Blob;
      if (kind === 'xlsx') {
        const { exportEventWorkbook } = await import('../services/report-export');
        const result = await exportEventWorkbook(eventId);
        filename = result.filename;
        blob = new Blob([result.bytes.buffer as ArrayBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      } else {
        const option = CSV_OPTIONS[csvIndex];
        filename = reportFilename(eventName, option.name, 'csv');
        blob = new Blob([await option.export(eventId)], { type: 'text/csv;charset=utf-8' });
      }
      download(filename, blob);
      setSavedName(filename);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return <section className="card" aria-labelledby="report-export-title">
    <h2 id="report-export-title">导出营业报表</h2>
    <p className="small muted">包含销售、退款和现金汇总，以及订单、商品和库存明细。</p>
    <button className="primary" disabled={busy} onClick={() => void run('xlsx')}>
      {busy && <span className="spinner" />}导出 Excel 营业报表
    </button>
    <p className="tiny muted">共 8 张工作表，可离线导出。</p>
    {savedName ? <p className="small" role="status">请在下载列表或「文件」中查看 {savedName}。</p> : null}
    <ErrorBox message={error} />
    <details style={{ marginTop: 'var(--sp-3)' }}>
      <summary>按表导出 CSV</summary>
      <p className="small muted">CSV 里的人民币按分记录，日元按日元记录。想直接看元，请导出 Excel。</p>
      <label className="field">
        <span>选择 CSV 内容</span>
        <select value={csvIndex} disabled={busy} onChange={e => setCsvIndex(Number(e.target.value))}>
          {CSV_OPTIONS.map((o, i) => <option key={o.name} value={i}>{o.name} — {o.description}</option>)}
        </select>
      </label>
      <button className="small" disabled={busy} onClick={() => void run('csv')}>导出所选 CSV</button>
    </details>
    <p className="tiny muted" style={{ marginTop: 'var(--sp-3)' }}>要换设备或恢复数据，请到「备份与恢复」导出备份。</p>
  </section>;
}
