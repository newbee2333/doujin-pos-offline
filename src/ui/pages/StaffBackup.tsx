import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../../db/client';
import { createEmptyDatabase, previewNewDatabase } from '../../services/system';
import { getActiveEvent, getEvent } from '../../services/events';
import { applyReplacedDatabase, errorMessage, useApp } from '../../store';
import { Icon } from '../Icon';
import SaveDatabase from '../SaveDatabase';
import BackupNudge from '../BackupNudge';
import SetupPage, { BackupPicker } from './Setup';
import { ErrorBox, Modal, Spinner, useAsync } from '../components';

export default function StaffBackupPage() {
  const navigate = useNavigate();
  const eventId = useApp(s => s.currentEventId);
  const showToast = useApp(s => s.showToast);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [ackSaved, setAckSaved] = useState(false);
  const [ackLost, setAckLost] = useState(false);
  const event = useAsync(() => eventId ? getEvent(eventId) : Promise.resolve(null), [eventId]);
  const active = useAsync(() => getActiveEvent(), [showNew]);
  const snapshot = useAsync(() => previewNewDatabase(), [restoreFile]);
  const status = useAsync(() => db.status(), [snapshot.data]);
  const backup = snapshot.data?.backup ?? null;
  const counts = snapshot.data?.current;
  const savedAt = backup?.lastConfirmedSavedAt;
  const saveProps = { state: backup, eventName: event.data?.name, reload: snapshot.reload, busy, onBusy: setBusy };

  if (restoreFile) return <SetupPage initialFile={restoreFile} onCancel={() => setRestoreFile(null)} />;

  async function doNewDatabase() {
    if (busy || !ackSaved || (!savedAt && !ackLost)) return;
    setBusy(true);
    setError(null);
    try {
      applyReplacedDatabase(await createEmptyDatabase());
      showToast('已清空本机数据');
      navigate('/', { replace: true });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page narrow backup-page">
      <div className="page-head"><h1>备份与恢复</h1></div>
      <div className="backup-layout">
      <div className="card" id="backup-save">
        <h2><Icon name="backup" />备份全部展会</h2>
        <p className="small muted">备份包含商品、图片、库存、订单、收支记录和收款码。</p>
        <BackupNudge state={backup} />
        <ErrorBox message={snapshot.error} />
        {snapshot.loading && !counts ? <Spinner label="正在查看备份记录…" /> : null}
        {counts && <div className="backup-counts">
          <span><strong>{counts.eventCount}</strong> 场展会</span>
          <span><strong>{counts.productCount}</strong> 款商品</span>
          <span><strong>{counts.orderCount}</strong> 笔订单</span>
        </div>}
        {!showNew && <SaveDatabase {...saveProps} label="导出备份" />}
        <dl className="kv backup-clock">
          <dt>上次导出</dt>
          <dd>{backup?.lastExportAt ? new Date(backup.lastExportAt).toLocaleString('zh-CN') : '未导出'}</dd>
          <dt>上次确认保存</dt>
          <dd>{savedAt ? new Date(savedAt).toLocaleString('zh-CN') : '未确认'}</dd>
        </dl>
        <details className="small muted">
          <summary>查看本机文件详情</summary>
          <ErrorBox message={status.error} />
          <dl className="kv">
            <dt>数据库编号</dt><dd>{status.data?.datasetId ?? '—'}</dd>
            <dt>文件格式版本</dt><dd>{status.data?.schemaVersion ?? '—'}</dd>
            <dt>数据版本</dt><dd>{status.data?.revision ?? '—'}</dd>
            <dt>存储位置</dt><dd>{status.data?.slot ?? '—'}</dd>
          </dl>
        </details>
      </div>

      <div className="card backup-load">
        <h2><Icon name="refresh" />从备份恢复</h2>
        <p className="small muted">选好文件后，可先核对展会和订单。恢复时会替换本机数据，两份记录无法合并。</p>
        <BackupPicker disabled={busy} onFile={setRestoreFile} />
      </div>

      <div className="card backup-reset">
        <h2>重新开始</h2>
        <p className="small muted">重新开始会清空本机所有展会、商品、订单和后台密码。换场摆摊请到「展会配置」新建或复制展会。</p>
        <div className="row">
          <button disabled={busy} onClick={() => navigate('/staff/events')}>前往展会配置</button>
          <button className="ghost cancel-order" disabled={busy || !counts || snapshot.loading || !!snapshot.error} onClick={() => {
            setShowNew(true);
            setAckSaved(false);
            setAckLost(false);
            setError(null);
          }}>使用空白数据</button>
        </div>
      </div>

      </div>
      {showNew && counts && (
        <Modal
          title="确认重新开始？"
          onClose={busy ? undefined : () => setShowNew(false)}
          actions={<>
            <button onClick={() => setShowNew(false)} disabled={busy}>取消</button>
            <button className="danger" onClick={doNewDatabase}
              disabled={busy || snapshot.loading || !!snapshot.error || !ackSaved || (!savedAt && !ackLost)}>确认重新开始</button>
          </>}
        >
          <p>清空后，以下数据只能从备份恢复。</p>
          <dl className="kv">
            <dt>展会</dt><dd>{counts.eventCount} 场</dd>
            <dt>商品</dt><dd>{counts.productCount} 款</dd>
            <dt>订单</dt><dd>{counts.orderCount} 笔（已完成 {counts.completedOrderCount} 笔）</dd>
          </dl>
          {active.data && <p className="notice danger">「{active.data.name}」还在营业。{counts.pendingCount > 0 && `还有 ${counts.pendingCount} 笔待付款，请先核对。`}</p>}
          <p className="notice">{savedAt
            ? `上次确认保存于 ${new Date(savedAt).toLocaleString('zh-CN')}。之后的修改需要重新备份。`
            : '还没有确认保存过备份。请先备份要保留的数据。'}</p>
          <SaveDatabase {...saveProps} />
          <label className="check">
            <input type="checkbox" checked={ackSaved} onChange={e => setAckSaved(e.target.checked)} />
            <span>我已在其他设备上保存备份，并确认能打开</span>
          </label>
          {!savedAt && <label className="check">
            <input type="checkbox" checked={ackLost} onChange={e => setAckLost(e.target.checked)} />
            <span>我知道未备份的数据将无法找回</span>
          </label>}
          <ErrorBox message={error ?? snapshot.error} />
        </Modal>
      )}
    </div>
  );
}
