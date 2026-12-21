import { useState } from 'react';
import { canShareFiles, exportDatabase, markConfirmedSaved, shareBytes, suggestFileName, type BackupState } from '../services/system';
import { formatBytes } from '../domain/image';
import { errorMessage, useApp } from '../store';
import { ErrorBox } from './components';

export default function SaveDatabase({ eventName, label = '备份本机数据', state, reload, busy, onBusy }: {
  eventName?: string;
  label?: string;
  state: BackupState | null;
  reload: () => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const showToast = useApp(s => s.showToast);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const awaiting = state?.lastExportAt && state.lastExportAt > (state.lastConfirmedSavedAt ?? '');
  const name = state?.lastExportName;
  const latest = file && file.name === name ? file : null;

  async function doExport() {
    onBusy(true);
    setError(null);
    try {
      const filename = suggestFileName(eventName);
      const { bytes, mode } = await exportDatabase(filename);
      setFile({ name: filename, bytes });
      showToast(mode === 'picker' ? '备份已保存到所选位置' : '已开始下载备份');
      reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      onBusy(false);
    }
  }

  async function doConfirm() {
    if (!state?.lastExportAt) return;
    onBusy(true);
    setError(null);
    try {
      await markConfirmedSaved(state.lastExportAt);
      setFile(null);
      showToast('已确认保存备份');
      reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      onBusy(false);
    }
  }

  return (
    <div className="save-db">
      <button type="button" className="primary" onClick={doExport} disabled={busy}>
        {label}
      </button>
      {awaiting && (
        <div className="save-confirm" role="status">
          <p className="small">
            请在「文件」或下载记录里确认能找到这份备份。
          </p>
          <p className="small strong">
            {name || new Date(state.lastExportAt!).toLocaleString('zh-CN')}
            {latest && `（${formatBytes(latest.bytes.length)}）`}
          </p>
          <div className="row">
            <button type="button" onClick={doConfirm} disabled={busy}>我确认已保存</button>
            {latest && canShareFiles() && (
              <button type="button" disabled={busy} onClick={async () => {
                const shared = await shareBytes(latest.bytes, latest.name);
                if (!shared) showToast('未分享备份。你也可以从下载记录里分享。');
              }}>分享备份</button>
            )}
          </div>
        </div>
      )}
      <ErrorBox message={error} />
    </div>
  );
}
