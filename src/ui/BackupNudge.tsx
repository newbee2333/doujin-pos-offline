import { useEffect, useState } from 'react';
import type { BackupState } from '../services/system';
import { useApp } from '../store';

/** 只在备份与恢复页展示，区分生成导出与用户确认保存。 */
export default function BackupNudge({ state }: { state: BackupState | null }) {
  const limited = useApp((s) => s.limitedMode);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(timer);
  }, []);

  if (!state) return null;
  const confirmed = state.lastConfirmedSavedAt ? Date.parse(state.lastConfirmedSavedAt) : 0;
  const exported = state.lastExportAt ? Date.parse(state.lastExportAt) : 0;
  // 下载后由文件名下方的「我确认已保存」引导，避免同一件事提示两次。
  if (exported > confirmed) return null;
  let text = '';
  if (!confirmed) text = '还没有备份，建议开场前先导出一份。';
  else if (now - confirmed >= 24 * 60 * 60 * 1000) text = '上次确认保存已超过一天，建议重新备份。';
  else if (now - confirmed >= 2 * 60 * 60 * 1000) text = '上次确认保存已超过两小时，可以再备份一次。';
  if (!text) return null;
  return <div className="backup-reminder" role="status"><span>{text}{limited ? ' 浏览器可能在空间不足时清理数据。' : ''}</span></div>;
}
