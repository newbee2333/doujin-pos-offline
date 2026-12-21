import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { checkUpdate, updateAndReload, useOffline } from '../pwa';
import { useApp } from '../store';
import { ConfirmDialog } from './components';

const labels = { ready: '离线可用', preparing: '正在下载离线文件', unavailable: '离线文件不完整' };

export function OfflineBadge() {
  const { status, online, updateAvailable } = useOffline();
  if (import.meta.env.DEV) return null;
  return (
    <Link className="offline-link" to="/settings#offline" aria-label="查看离线状态和更新">
      <span className={`badge ${status === 'ready' ? 'ok' : 'warn'}`}>
        {status === 'ready' && !online ? '正在离线使用' : labels[status]}
      </span>
      {updateAvailable && <span className="small">有新版本</span>}
    </Link>
  );
}

export function OfflineSettings() {
  const { status, online, updateAvailable, checking, notice } = useOffline();
  const cart = useApp(s => s.cart);
  const [confirming, setConfirming] = useState(false);
  const { hash } = useLocation();
  const section = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (hash === '#offline') section.current?.scrollIntoView({ block: 'center' });
  }, [hash]);
  if (import.meta.env.DEV) return null;
  return (
    <div id="offline" className="card" ref={section}>
      <div className="row">
        <h2 style={{ margin: 0 }}>离线使用和更新</h2>
        <span className={`badge ${status === 'ready' ? 'ok' : 'warn'}`}>{labels[status]}</span>
      </div>
      <p className="small muted">
        {status === 'ready' ? '出摊前，请断网后用同一浏览器再打开一次，确认菜单能用。'
          : status === 'preparing' ? '首次打开请保持联网。'
          : '暂时无法确认能否离线打开。请联网重新打开，并允许浏览器保存网站数据。'}
      </p>
      {updateAvailable ? <>
        <p className="small">新版本已下载。建议在收摊后更新。</p>
        <button onClick={() => setConfirming(true)} disabled={checking}>更新并重新打开</button>
      </> : (
        <div className="row">
          <button onClick={checkUpdate} disabled={!online || checking}>{checking && <span className="spinner" />}检查更新</button>
          {!online && <span className="small muted">联网后可以检查更新</span>}
        </div>
      )}
      {notice && <p className="small" role="status">{notice}</p>}
      {confirming && <ConfirmDialog
        title="现在更新？"
        message={cart.length ? '更新会清空还没提交的购物车。已提交的订单会保留。' : '更新后需要重新输入后台密码。已提交的订单会保留。'}
        confirmText="现在更新"
        onConfirm={() => { setConfirming(false); void updateAndReload(); }}
        onCancel={() => setConfirming(false)}
      />}
    </div>
  );
}
