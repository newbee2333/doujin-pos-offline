import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Link,
  NavLink,
  Route,
  Routes,
  useLocation
} from 'react-router-dom';
import './styles.css';
import { BookMark, Icon, type IconName } from './ui/Icon';
import { OfflineBadge } from './ui/OfflineStatus';
import { setupPwa } from './pwa';
import { checkCapabilities, requestPersistence, acquireOwnership } from './db/storage-guard';
import {
  errorMessage,
  isFirstLaunch,
  markInitialized,
  openDatabase,
  prepareDatabase,
  readStoredSlot,
  useApp
} from './store';
import { getEvent } from './services/events';
import { countPendingOrders } from './services/orders';
import { resolveCurrentEventId, isPinSet, setPin, verifyPin } from './services/system';
import type { Event as BoothEvent } from './domain/types';
import { ErrorBox, Modal, PinPad, SetPinFlow, Spinner } from './ui/components';
import SetupPage from './ui/pages/Setup';
import HomePage from './ui/pages/Home';
import HelpPage from './ui/pages/Help';
import KioskMenuPage from './ui/pages/KioskMenu';
import KioskOrderPage from './ui/pages/KioskOrder';
import StaffPendingPage from './ui/pages/StaffPending';
import StaffProductsPage from './ui/pages/StaffProducts';
import StaffEventsPage from './ui/pages/StaffEvents';
import StaffPromotionsPage from './ui/pages/StaffPromotions';
import StaffInventoryPage from './ui/pages/StaffInventory';
import StaffOrdersPage from './ui/pages/StaffOrders';
import StaffReportsPage from './ui/pages/StaffReports';
import StaffBackupPage from './ui/pages/StaffBackup';
import SettingsPage from './ui/pages/Settings';
import PreviewPage from './ui/pages/Preview';
import { askBeforeKiosk } from './ui/kiosk-entry';

let activeOwnership: { release: () => void; reason?: string } | null = null;

function releaseActiveOwnership() {
  if (!activeOwnership) return;
  try {
    activeOwnership.release();
  } catch {
    /* 忽略 */
  }
  activeOwnership = null;
}

function BootScreen() {
  const error = useApp(s => s.error);
  const stage = useApp(s => s.stage);
  const bootstrap = useBootstrap();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (stage !== 'loading-files') return;
    const timer = window.setTimeout(() => setSlow(true), 10000);
    return () => window.clearTimeout(timer);
  }, [stage]);
  const firstUse = isFirstLaunch();
  const label = stage === 'loading-files'
    ? firstUse ? '正在加载，请保持联网…' : '正在加载离线功能…'
    : firstUse ? '正在准备首次使用…' : '正在打开本机数据…';
  return (
    <div className="center-page">
      <div className="card boot-card">
        {stage === 'load-failed' || stage === 'error' ? (
          <>
            <h2>{stage === 'load-failed' ? '无法加载 Doujin POS' : '无法打开本机数据'}</h2>
            <ErrorBox message={error} />
            <button className="primary" onClick={bootstrap}>重试</button>
          </>
        ) : (
          <>
            <h2>正在打开 Doujin POS</h2>
            <div role="status"><Spinner label={label} /></div>
            {slow && stage === 'loading-files' && (
              <>
                <p className="small muted">加载时间比平时长。可以继续等，或检查网络后重新加载。</p>
                <button onClick={() => window.location.reload()}>重新加载</button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function BlockedScreen() {
  const d = useApp((s) => s.diagnostics);
  const caps = d.capabilities;
  return (
    <div className="center-page">
      <div className="card">
        <h2>这个浏览器暂时打不开 Doujin POS</h2>
        <p className="small muted">请用系统浏览器、Chrome 或 Edge 的普通窗口打开这个网址。换浏览器时，先在原浏览器导出备份，再到新浏览器恢复。</p>
        <details>
          <summary>查看技术详情</summary>
          <p className="small muted">
            本应用需要安全上下文、WebAssembly、OPFS 与跨源隔离（SharedArrayBuffer）。
            请使用 HTTPS 或 localhost 打开，并确认服务端返回 COOP/COEP 响应头。
          </p>
          <table className="small">
            <tbody>
              <tr>
                <td>安全上下文</td>
                <td>{caps?.secureContext ? '通过' : '不满足'}</td>
              </tr>
              <tr>
                <td>跨源隔离</td>
                <td>{caps?.crossOriginIsolated ? '通过' : '不满足'}</td>
              </tr>
              <tr>
                <td>WebAssembly</td>
                <td>{caps?.webAssembly ? '通过' : '不满足'}</td>
              </tr>
              <tr>
                <td>OPFS</td>
                <td>{caps?.opfs ? '通过' : '不满足'}</td>
              </tr>
              <tr>
                <td>SharedArrayBuffer</td>
                <td>{caps?.sharedArrayBuffer ? '通过' : '不满足'}</td>
              </tr>
              <tr>
                <td>Service Worker</td>
                <td>{caps?.serviceWorker ? '可用' : '不可用'}</td>
              </tr>
            </tbody>
          </table>
        </details>
      </div>
    </div>
  );
}

function DeclinedLimitedScreen() {
  const bootstrap = useBootstrap();
  return (
    <div className="center-page">
      <div className="card">
        <h2>未打开营业数据</h2>
        <p className="small muted">设备空间不足时，浏览器可能会清理数据。继续使用时请记得导出备份。</p>
        <button className="primary" onClick={bootstrap}>
          重新选择
        </button>
      </div>
    </div>
  );
}

function AnotherWindowScreen() {
  const bootstrap = useBootstrap();
  return (
    <div className="center-page">
      <div className="card">
        <h2>Doujin POS 已在另一个窗口运行</h2>
        <p className="small muted">请回到原来的窗口继续操作，或关闭它后重试。</p>
        <button className="primary" onClick={bootstrap}>
          重试
        </button>
      </div>
    </div>
  );
}

function useBootstrap() {
  const setStage = useApp((s) => s.setStage);
  const setDiagnostics = useApp((s) => s.setDiagnostics);
  const setDbStatus = useApp((s) => s.setDbStatus);
  const setCurrentEvent = useApp((s) => s.setCurrentEvent);

  return useCallback(async () => {
    setStage('checking');
    try {
      const capabilities = await checkCapabilities();
      setDiagnostics({ capabilities });
      if (
        !capabilities.secureContext ||
        !capabilities.webAssembly ||
        !capabilities.worker ||
        !capabilities.crossOriginIsolated ||
        !capabilities.sharedArrayBuffer ||
        !capabilities.opfs
      ) {
        setStage('blocked');
        return;
      }
      if (!activeOwnership) {
        const ownership = await acquireOwnership();
        if (!ownership.ok) {
          setStage('another-window');
          return;
        }
        activeOwnership = ownership;
      }
      setDiagnostics({ ownershipReason: activeOwnership.reason });
      const persistence = await requestPersistence();
      setDiagnostics({ persistence });
      let acknowledged = false;
      try { acknowledged = sessionStorage.getItem('doujin-pos:storage-notice') === '1'; } catch { /* 询问本次 */ }
      if (!persistence.granted && !acknowledged) {
        const confirmed = window.confirm(
          '设备空间不足时，浏览器可能会清理本机数据。请在收摊后导出备份。\n\n继续使用 Doujin POS 吗？'
        );
        if (!confirmed) {
          releaseActiveOwnership();
          setStage('declined-limited');
          return;
        }
        try { sessionStorage.setItem('doujin-pos:storage-notice', '1'); } catch { /* 刷新时再次询问 */ }
      }
      useApp.getState().setLimitedMode(!persistence.granted);
      const slot = readStoredSlot();
      setStage('loading-files');
      try {
        await prepareDatabase();
      } catch {
        releaseActiveOwnership();
        setStage('load-failed', '页面文件没有下载完。请检查网络后重试。');
        return;
      }
      setStage('checking');
      const status = await openDatabase(slot);
      setDbStatus(status);
      const eventId = await resolveCurrentEventId();
      setCurrentEvent(eventId || null);
      setStage('ready');
    } catch (e) {
      releaseActiveOwnership();
      setStage('error', errorMessage(e));
    }
  }, [setCurrentEvent, setDbStatus, setDiagnostics, setStage]);
}

function StaffGuard({ children, setupHome = false }: { children: React.ReactNode; setupHome?: boolean }) {
  const unlocked = useApp((s) => s.staffUnlocked);
  const unlockStaff = useApp((s) => s.unlockStaff);
  const datasetId = useApp((s) => s.dbStatus?.datasetId ?? null);
  const slot = useApp((s) => s.dbStatus?.slot ?? null);
  const dataVersion = useApp((s) => s.dataVersion);
  const [error, setError] = useState<string | null>(null);
  const [needSetup, setNeedSetup] = useState<boolean | null>(null);

  useEffect(() => {
    if (unlocked) return;
    let cancelled = false;
    setNeedSetup(null);
    setError(null);
    isPinSet()
      .then((v) => {
        if (!cancelled) setNeedSetup(!v);
      })
      .catch((e) => {
        if (!cancelled) {
          setNeedSetup(false);
          setError(errorMessage(e));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [unlocked, datasetId, slot, dataVersion]);

  if (unlocked) return <>{children}</>;
  if (needSetup === null) {
    return (
      <div className="center-page">
        <Spinner label="正在打开后台…" />
      </div>
    );
  }

  if (needSetup && setupHome) return <>{children}</>;
  if (needSetup) {
    return (
      <div className="center-page">
        <div className="card password-gate">
          <BookMark />
          <h2>设置后台密码</h2>
          <p className="small muted">
            进入后台和确认收款时会用到。请记好密码，忘记后无法找回。
          </p>
          <ErrorBox message={error} />
          <SetPinFlow
            firstHint="输入 4 到 8 位数字"
            onSubmit={async (pin) => {
              try {
                await setPin(pin);
                setError(null);
                setNeedSetup(false);
                unlockStaff();
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="center-page">
      <div className="card password-gate">
        <BookMark />
        <h2>请输入后台密码</h2>
        <PinPad
          error={error}
          onSubmit={async (pin) => {
            const ok = await verifyPin(pin);
            if (ok) {
              setError(null);
              unlockStaff();
            } else {
              setError('后台密码不正确');
            }
          }}
        />
      </div>
    </div>
  );
}

type NavEntry = [path: string, title: string, icon: IconName];
const navSections: [string, NavEntry[]][] = [
  ['', [['/', '展会主页', 'home'], ['/kiosk', '游客菜单', 'stall']]],
  ['现场', [
    ['/staff/pending', '待付款', 'clock'], ['/staff/orders', '订单', 'receipt'],
    ['/staff/inventory', '库存', 'box']
  ]],
  ['展前准备', [
    ['/staff/products', '商品', 'book'], ['/staff/events', '展会配置', 'calendar'],
    ['/staff/promotions', '优惠活动', 'coupon'], ['/preview', '菜单预览', 'preview']
  ]],
  ['收摊', [['/staff/reports', '报表与收摊', 'report'], ['/staff/backup', '备份与恢复', 'backup']]],
  ['常用', [['/settings', '设置', 'settings'], ['/help', '说明书', 'help']]]
];

function Sidebar({ pendingCount, expanded, close }: {
  pendingCount: number; expanded: boolean; close: () => void;
}) {
  const limited = useApp(s => s.limitedMode);
  const location = useLocation();
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    nav.current?.querySelector('a.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [location.pathname]);
  const links = navSections.map(([label, entries]) => (
    <div className="nav-group" key={label}>
      {label && <div className="nav-label">{label}</div>}
      {entries.map(([path, title, icon]) => (
        <NavLink key={path} to={path} end={path === '/'} onClick={e => {
          if (path === '/kiosk' && !askBeforeKiosk()) { e.preventDefault(); return; }
          close();
        }}>
          <Icon name={icon} size={19} /><span>{title}</span>
          {path === '/staff/pending' && pendingCount > 0 &&
            <span className="nav-badge" aria-label={pendingCount + ' 笔待付款'}>{pendingCount}</span>}
        </NavLink>
      ))}
    </div>
  ));
  return <>
    <nav className="sidebar" ref={nav} aria-label="后台导航">
      <div className="brand"><BookMark /><strong>Doujin POS</strong></div>
      <div className="sidebar-scroll">{links}</div>
      {limited && <div className="side-note">收摊后记得备份</div>}
    </nav>
    {expanded && <Modal title="全部功能" onClose={close} className="mobile-nav-dialog">
      <nav aria-label="全部功能">{links}</nav>
    </Modal>}
  </>;
}

function Shell() {
  const [expanded, setExpanded] = useState(false);
  const unlocked = useApp(s => s.staffUnlocked);
  const location = useLocation();
  const isKiosk = location.pathname.startsWith('/kiosk');
  const route = useRef<HTMLDivElement>(null);
  const currentEventId = useApp((s) => s.currentEventId);
  const dataVersion = useApp((s) => s.dataVersion);
  const dbDatasetId = useApp((s) => s.dbStatus?.datasetId ?? null);
  const dbSlot = useApp((s) => s.dbStatus?.slot ?? null);

  const [currentEvent, setCurrentEventData] = useState<BoothEvent | null>(null);
  const [pendingCount, setPendingCount] = useState(0);

  useLayoutEffect(() => {
    // 普通浏览器滚动文档，主屏幕应用滚动内部容器。切页后从标题开始核对。
    setExpanded(false);
    window.scrollTo(0, 0);
    route.current?.scrollTo(0, 0);
    if (!isKiosk) return;
    const state = useApp.getState();
    if (state.toast) state.showToast(null);
    if (!state.currentOrderId || location.pathname !== `/kiosk/order/${state.currentOrderId}`) {
      state.lockStaff();
    }
  }, [isKiosk, location.pathname]);

  useEffect(() => {
    if (isKiosk) return;
    if (!currentEventId) {
      setCurrentEventData(null);
      setPendingCount(0);
      return;
    }
    let cancelled = false;
    Promise.all([
      getEvent(currentEventId),
      countPendingOrders(currentEventId)
    ])
      .then(([ev, pending]) => {
        if (cancelled) return;
        setCurrentEventData(ev);
        setPendingCount(pending);
      })
      .catch(() => {
        /* 顶栏状态刷新失败不阻塞主页面 */
      });
    return () => {
      cancelled = true;
    };
  }, [currentEventId, isKiosk, location.pathname, dataVersion, dbDatasetId, dbSlot]);

  const statusText =
    currentEvent?.status === 'active'
      ? '营业中'
      : currentEvent?.status === 'closed'
        ? '已收摊'
        : '准备中';

  return (
    <div className={isKiosk ? 'app app-kiosk' : 'app app-backend'}>
      {!isKiosk && <Sidebar pendingCount={unlocked ? pendingCount : 0} expanded={expanded}
        close={() => setExpanded(false)} />}
      <div className="main">
        {!isKiosk && (
          <header className="topbar">
            <button type="button" className="mobile-nav-open ghost" aria-label="全部功能" aria-haspopup="dialog"
              aria-expanded={expanded} onClick={() => setExpanded(true)}><Icon name="bars" size={23} /></button>
            <div className="topbar-event">
              <span className="topbar-event-name">{location.pathname === '/' ? '展会主页' : currentEvent?.name || 'Doujin POS'}</span>
              {location.pathname !== '/' && currentEvent?.booth_number &&
                <span className="topbar-booth-stamp">{currentEvent.booth_number}</span>}
              {currentEvent && location.pathname !== '/' &&
                <span className={'badge ' + (currentEvent.status === 'active' ? 'ok' : '')}>{statusText}</span>}
            </div>
            <span className="spacer" />
            {unlocked && pendingCount > 0 && location.pathname !== '/staff/pending' && (
              <Link className="btn mobile-pending" aria-label={'待付款 ' + pendingCount + ' 笔'}
                to="/staff/pending"><Icon name="clock" size={17} />{pendingCount}</Link>
            )}
            {location.pathname === '/' && <OfflineBadge />}
            {currentEvent?.status === 'active' && location.pathname !== '/' && (
              <Link to="/kiosk" className="btn quick-menu" aria-label="进入游客菜单"
                onClick={e => { if (!askBeforeKiosk()) e.preventDefault(); }}>
                <Icon name="stall" size={18} /><span>进入游客菜单</span>
              </Link>
            )}
            {unlocked && <button className="ghost lock-workspace" aria-label="锁定后台"
              onClick={() => { setExpanded(false); useApp.getState().lockStaff(); }}>
              <Icon name="lock" size={17} /><span>锁定后台</span>
            </button>}
          </header>
        )}
        <div ref={route} className={isKiosk ? 'kiosk-route' + (/^\/kiosk(?:\/(?:cart|checkout))?\/?$/.test(location.pathname) ? ' kiosk-menu-route' : '') : 'content'}>
          <Routes>
            <Route path="/" element={<StaffGuard setupHome={!currentEventId}><HomePage /></StaffGuard>} />
            <Route path="/kiosk" element={<KioskMenuPage />} />
            <Route path="/kiosk/cart" element={<KioskMenuPage />} />
            <Route path="/kiosk/checkout" element={<KioskMenuPage />} />
            <Route path="/kiosk/order/:id" element={<KioskOrderPage />} />
            <Route path="/staff/checkout" element={<Navigate to="/staff/pending" replace />} />
            <Route
              path="/staff/pending"
              element={
                <StaffGuard>
                  <StaffPendingPage key={currentEventId} />
                </StaffGuard>
              }
            />
            <Route
              path="/staff/products"
              element={
                <StaffGuard>
                  <StaffProductsPage />
                </StaffGuard>
              }
            />
            <Route
              path="/staff/events"
              element={
                <StaffGuard>
                  <StaffEventsPage />
                </StaffGuard>
              }
            />
            <Route
              path="/staff/promotions"
              element={
                <StaffGuard>
                  <StaffPromotionsPage />
                </StaffGuard>
              }
            />
            <Route
              path="/staff/inventory"
              element={
                <StaffGuard>
                  <StaffInventoryPage />
                </StaffGuard>
              }
            />
            <Route
              path="/staff/orders"
              element={
                <StaffGuard>
                  <StaffOrdersPage key={currentEventId} />
                </StaffGuard>
              }
            />
            <Route
              path="/staff/reports"
              element={
                <StaffGuard>
                  <StaffReportsPage />
                </StaffGuard>
              }
            />
            <Route
              path="/staff/backup"
              element={
                <StaffGuard>
                  <StaffBackupPage />
                </StaffGuard>
              }
            />
            <Route
              path="/settings"
              element={
                <StaffGuard>
                  <SettingsPage />
                </StaffGuard>
              }
            />
            <Route
              path="/preview"
              element={
                <StaffGuard>
                  <PreviewPage />
                </StaffGuard>
              }
            />
            <Route path="/help" element={<HelpPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const stage = useApp((s) => s.stage);
  const bootstrap = useBootstrap();
  const [setupDone, setSetupDone] = useState(false);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // 先让当前页面加载营业所需文件，避免首次打开时和整站离线下载争用带宽。
  useEffect(() => {
    if (stage === 'ready') void setupPwa();
  }, [stage]);

  if (stage === 'idle' || stage === 'checking' || stage === 'loading-files' || stage === 'load-failed') return <BootScreen />;
  if (stage === 'another-window') return <AnotherWindowScreen />;
  if (stage === 'declined-limited') return <DeclinedLimitedScreen />;
  if (stage === 'blocked') return <BlockedScreen />;
  if (stage === 'error') return <BootScreen />;

  return (
    <BrowserRouter>
      {isFirstLaunch() && !setupDone ? (
        <SetupPage
          firstLaunch
          onDone={() => {
            markInitialized();
            setSetupDone(true);
          }}
        />
      ) : (
        <Shell />
      )}
    </BrowserRouter>
  );
}
