import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { commitImport, getBackupState, stageImport, type ReplacePreview } from '../../services/system';
import { applyReplacedDatabase, errorMessage, useApp } from '../../store';
import { BookMark, Icon } from '../Icon';
import SaveDatabase from '../SaveDatabase';
import { ErrorBox, Spinner, useAsync } from '../components';
import { formatBytes } from '../../domain/image';
import { importFileAccept, importFileHint } from '../file-accept';

export function BackupPicker({ onFile, disabled, replace }: {
  onFile: (file: File) => void;
  disabled: boolean;
  replace?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" disabled={disabled} onClick={() => input.current?.click()}>
        <Icon name="backup" size={19} />{replace ? '换一份备份' : '选择备份文件'}
      </button>
      <input ref={input} type="file" hidden accept={importFileAccept(navigator.userAgent)} disabled={disabled}
        onChange={e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file) onFile(file);
        }} />
    </>
  );
}

export default function SetupPage({ firstLaunch, onDone, onCancel, initialFile }: {
  initialFile?: File;
  firstLaunch?: boolean;
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const navigate = useNavigate();
  const showToast = useApp(s => s.showToast);
  const [step, setStep] = useState<'check' | 'restore' | null>(initialFile ? 'check' : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ReplacePreview | null>(null);
  const [fileName, setFileName] = useState('');
  const read = useRef<AbortController | null>(null);
  const backup = useAsync(() => (firstLaunch ? Promise.resolve(null) : getBackupState()), [firstLaunch]);
  const busy = !!step || saving;

  useEffect(() => {
    if (initialFile) void onFile(initialFile);
    return () => read.current?.abort();
  }, [initialFile]);

  async function onFile(file: File) {
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    const { signal } = controller;
    setStep('check');
    setError(null);
    setPreview(null);
    setFileName(file.name);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (signal.aborted) return;
      const result = await stageImport(bytes, signal);
      if (!signal.aborted) setPreview(result);
    } catch (e) {
      if (!signal.aborted) setError(errorMessage(e, '无法读取这份备份，请选择 Doujin POS 导出的备份文件。'));
    } finally {
      if (!signal.aborted) setStep(null);
    }
  }

  async function doCommit() {
    if (!preview || busy) return;
    setStep('restore');
    setError(null);
    try {
      applyReplacedDatabase(await commitImport(preview.candidate.stageId));
      showToast('已从备份恢复数据');
      onDone?.();
      navigate('/', { replace: true });
    } catch (e) {
      setPreview(null);
      setError(errorMessage(e, '恢复失败，请重新选择备份文件。'));
    } finally {
      setStep(null);
    }
  }

  const { candidate, current } = preview ?? {};
  return (
    <div className={firstLaunch ? 'setup-page first-visit' : 'page narrow setup-page'}>
      <div className={'setup-surface' + (preview ? ' reviewing' : '')}>
        {firstLaunch && <div className="setup-brand"><BookMark />Doujin POS</div>}
        {location.hostname.endsWith('.doujin-pos-offline.pages.dev') && (
          <p className="preview-advice"><span className="badge">预览页</span>这里的数据和正式页分开保存。</p>
        )}
        {firstLaunch && !preview && (
          <section className="setup-start">
            <h1>首次使用</h1>
            <p>商品和订单保存在这个浏览器里。换设备或浏览器前，请先导出备份。</p>
            <button className="primary block" disabled={busy} onClick={() => onDone?.()}>
              从空白开始<Icon name="arrow" size={19} />
            </button>
          </section>
        )}
        <section className="setup-restore">
          {firstLaunch && !preview ? <h2>从备份恢复</h2> : <h1>从备份恢复</h1>}
          {!preview && firstLaunch && <p>换了设备？选一份以前导出的备份，接着用。</p>}
          {!firstLaunch && <p>确认替换后，备份会覆盖本机的所有展会。</p>}
        <div className="col">
          <BackupPicker onFile={onFile} disabled={busy} replace={!!preview} />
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
                  {!firstLaunch && <><dt>本机编号</dt><dd>{current.datasetId}</dd><dt>本机数据版本</dt><dd>{current.revision}</dd></>}
                  <dt>备份编号</dt><dd>{candidate.datasetId}</dd><dt>备份数据版本</dt><dd>{candidate.revision}</dd>
                </dl>
              </details>
              {!firstLaunch && <SaveDatabase state={backup.data} reload={backup.reload} busy={busy} onBusy={setSaving} />}
              <p className="small">{candidate.hasPin ? '恢复后，请用备份时的后台密码解锁。' : '这份备份没有后台密码。恢复后，进入后台时请设置新密码。'}</p>
              <div className="row">
                <button onClick={() => onCancel ? onCancel() : setPreview(null)} disabled={busy}>取消</button>
                <button className={firstLaunch ? 'primary' : 'danger'} onClick={doCommit} disabled={busy}>
                  {firstLaunch ? '确认恢复' : '确认替换'}
                </button>
              </div>
            </div>
          )}
          {!preview && onCancel && <button disabled={busy} onClick={onCancel}>返回备份与恢复</button>}
        </div>
        </section>
      </div>
    </div>
  );
}
