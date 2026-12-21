import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { commitImport, getBackupState, stageImport, type ReplacePreview } from '../../services/system';
import { applyReplacedDatabase, errorMessage, useApp } from '../../store';
import SaveDatabase from '../SaveDatabase';
import { ErrorBox, Spinner, useAsync } from '../components';
import { formatBytes } from '../../domain/image';
import { importFileAccept, importFileHint } from '../file-accept';

export default function SetupPage({ firstLaunch, onDone, onCancel }: {
  firstLaunch?: boolean;
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const showToast = useApp(s => s.showToast);
  const [step, setStep] = useState<'check' | 'restore' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ReplacePreview | null>(null);
  const [fileName, setFileName] = useState('');
  const backup = useAsync(() => (firstLaunch ? Promise.resolve(null) : getBackupState()), [firstLaunch]);
  const busy = !!step || saving;

  async function onFile(file: File) {
    setStep('check');
    setError(null);
    setPreview(null);
    setFileName(file.name);
    try {
      setPreview(await stageImport(new Uint8Array(await file.arrayBuffer())));
    } catch (e) {
      setError(errorMessage(e, '无法读取这份备份，请选择 Doujin POS 导出的备份文件。'));
      if (input.current) input.current.value = '';
    } finally {
      setStep(null);
    }
  }

  async function doCommit() {
    if (!preview || busy) return;
    setStep('restore');
    setError(null);
    try {
      applyReplacedDatabase(await commitImport());
      showToast('已从备份恢复数据');
      onDone?.();
      navigate('/', { replace: true });
    } catch (e) {
      setPreview(null);
      if (input.current) input.current.value = '';
      setError(errorMessage(e, '恢复失败，请重新选择备份文件。'));
    } finally {
      setStep(null);
    }
  }

  const { candidate, current } = preview ?? {};
  return (
    <div className={firstLaunch ? 'center-page setup-page' : 'page narrow setup-page'}>
      <div className="card">
        {firstLaunch ? (
          <>
            <div className="setup-brand"><span className="brand-mark">D</span>Doujin POS</div>
            <h1>首次使用</h1>
            <p className="muted">商品和订单保存在这个浏览器里。换设备或浏览器前，请先导出备份。</p>
            {!preview && <button className="primary block" disabled={busy} onClick={() => onDone?.()}>从空白开始</button>}
            <h2>从备份恢复</h2>
          </>
        ) : (
          <>
            <h1>从备份恢复</h1>
            <p className="small muted">选好文件后可以先核对内容。确认替换后，本机的所有展会都会被覆盖。</p>
          </>
        )}

        {location.hostname === 'preview.doujin-pos-offline.pages.dev' && (
          <p className="notice small">预览页和正式页的数据互不相通。</p>
        )}
        <div className="col">
          <label className="field">
            <span>选择备份文件</span>
            <input ref={input} type="file" accept={importFileAccept(navigator.userAgent)} disabled={busy}
              onChange={e => {
                const file = e.target.files?.[0];
                if (file) void onFile(file);
              }} />
          </label>
          {!preview && <div className="tiny muted">{importFileHint(navigator.userAgent)}</div>}
          {step && <Spinner label={step === 'restore' ? '正在恢复数据…' : '正在检查备份文件…'} />}
          <ErrorBox message={error} />
          {candidate && current && preview && (
            <div className="restore-review">
              <h3>核对备份内容</h3>
              <div className="small muted">{fileName} · {formatBytes(candidate.byteSize)}</div>
              {candidate.eventName && <p className="strong">恢复后打开「{candidate.eventName}」</p>}
              <table className="small">
                <thead><tr><th scope="col">项目</th>{!firstLaunch && <th scope="col">本机</th>}<th scope="col">备份文件</th></tr></thead>
                <tbody>
                  {([
                    ['展会', 'eventCount'], ['商品', 'productCount'], ['全部订单', 'orderCount'],
                    ['已完成', 'completedOrderCount'], ['待处理', 'pendingCount']
                  ] as const).map(([label, key]) => (
                    <tr key={key}><th scope="row">{label}</th>{!firstLaunch && <td>{current[key]}</td>}<td>{candidate[key]}</td></tr>
                  ))}
                </tbody>
              </table>
              {candidate.latestCompletedAt && <p className="small">最近成交　{new Date(candidate.latestCompletedAt).toLocaleString('zh-CN')}</p>}
              {candidate.migratedFrom !== null && <p className="small">已转换旧版备份，原文件未改动。</p>}
              {!firstLaunch && preview.warnings.map(w => <p key={w} className="notice">{w}</p>)}
              {!firstLaunch && current.pendingCount > 0 && <p className="notice">
                本机还有 {current.pendingCount} 笔待处理订单。备份里没有的订单会丢失。
              </p>}
              <details className="small muted">
                <summary>查看文件详情</summary>
                <dl className="kv">
                  {!firstLaunch && <><dt>本机编号</dt><dd>{current.datasetId}</dd><dt>本机修订号</dt><dd>{current.revision}</dd></>}
                  <dt>备份编号</dt><dd>{candidate.datasetId}</dd><dt>备份修订号</dt><dd>{candidate.revision}</dd>
                </dl>
              </details>
              {!firstLaunch && <SaveDatabase state={backup.data} reload={backup.reload} busy={busy} onBusy={setSaving} />}
              <p className="small">{candidate.hasPin ? '恢复后，请用备份时的后台密码解锁。' : '这份备份没有后台密码。恢复后，进入后台时请设置新密码。'}</p>
              <div className="row">
                <button onClick={() => { setPreview(null); if (input.current) input.current.value = ''; }} disabled={busy}>取消</button>
                <button className={firstLaunch ? 'primary' : 'danger'} onClick={doCommit} disabled={busy}>
                  {firstLaunch ? '确认恢复' : '确认替换'}
                </button>
              </div>
            </div>
          )}
          {!firstLaunch && onCancel && <button disabled={busy} onClick={onCancel}>返回备份与恢复</button>}
        </div>
      </div>
    </div>
  );
}
