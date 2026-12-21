import { create } from 'zustand';

type OfflineState = {
  status: 'preparing' | 'ready' | 'unavailable';
  online: boolean;
  updateAvailable: boolean;
  checking: boolean;
  notice: string;
};

export const useOffline = create<OfflineState>(() => ({
  status: 'preparing', online: navigator.onLine, updateAvailable: false, checking: false, notice: ''
}));

let registration: ServiceWorkerRegistration | undefined;
const change = useOffline.setState;

// 同一份缓存必须包含当前页的脚本、样式、数据库线程和 SQLite。旧版本的入口不能替代当前版本。
async function checkFiles() {
  if (registration?.active?.state !== 'activated') return;
  try {
    const assets = [
      ...Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'), el => el.src),
      ...Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'), el => el.href)
    ].filter(url => new URL(url).origin === location.origin).map(url => new URL(url).pathname);
    for (const key of await caches.keys()) {
      if (!key.startsWith('workbox-precache')) continue;
      const paths = (await (await caches.open(key)).keys()).map(req => new URL(req.url).pathname);
      if (paths.includes('/index.html') && assets.length > 0 && assets.every(asset => paths.includes(asset))
        && paths.some(path => path.endsWith('.wasm'))
        && paths.some(path => path.startsWith('/assets/worker-') && path.endsWith('.js'))
        && paths.some(path => path.startsWith('/assets/sqlite3-opfs-async-proxy-'))) {
        change({ status: 'ready' });
        return;
      }
    }
  } catch { /* 不允许读取缓存时，不承诺能够离线打开。 */ }
  change({ status: 'unavailable' });
}

function watch(worker: ServiceWorker) {
  function updateState() {
    if (worker.state === 'installed' && registration?.active && registration.active !== worker) {
      change({ updateAvailable: true, notice: '' });
    } else if (worker.state === 'activated') {
      void checkFiles();
    } else if (worker.state === 'redundant') {
      if (!registration?.active) change({ status: 'unavailable' });
      else if (!registration.waiting && !registration.installing) {
        change({ updateAvailable: false, notice: '新版本下载失败，请联网重试。' });
      }
    }
    if (worker.state === 'activated' || worker.state === 'redundant') {
      worker.removeEventListener('statechange', updateState);
    }
  }
  worker.addEventListener('statechange', updateState);
  updateState();
}

export async function setupPwa() {
  if (import.meta.env.DEV) return;
  if (!('serviceWorker' in navigator)) {
    change({ status: 'unavailable' });
    return;
  }
  window.addEventListener('online', () => change({ online: true, notice: '' }));
  window.addEventListener('offline', () => change({ online: false, notice: '' }));
  window.addEventListener('focus', checkFiles);
  try {
    // 不在领货、收款期间自动刷新。只允许设置页确认后接管并重新打开一次。
    const sw = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    registration = sw;
    if (sw.waiting) change({ updateAvailable: true });
    if (sw.active) watch(sw.active);
    if (sw.installing) watch(sw.installing);
    sw.addEventListener('updatefound', () => { if (sw.installing) watch(sw.installing); });
  } catch {
    change({ status: 'unavailable' });
  }
}

export async function checkUpdate() {
  if (useOffline.getState().checking) return;
  if (!registration) {
    change({ notice: '请联网重新打开页面，再检查更新。' });
    return;
  }
  change({ checking: true, notice: '' });
  try {
    await registration.update();
    await checkFiles();
    if (registration.waiting) change({ updateAvailable: true });
    else change({ notice: registration.installing ? '正在下载新版本…' : '已是最新版本。' });
  } catch {
    change({ notice: '无法检查更新，请检查网络后重试。' });
  } finally {
    change({ checking: false });
  }
}

export function updateAndReload() {
  if (useOffline.getState().checking) return;
  const worker = registration?.waiting;
  if (!worker) {
    // 首次联网打开时，旧页面可能还没有被接管，新版本会直接激活。
    if (registration?.active?.state === 'activated' && useOffline.getState().updateAvailable) {
      window.location.reload();
      return;
    }
    change({ updateAvailable: false, notice: '请重新检查更新。' });
    return;
  }
  change({ checking: true, notice: '正在更新…' });
  const finish = () => {
    if (worker.state !== 'activated' && worker.state !== 'redundant') return;
    worker.removeEventListener('statechange', finish);
    window.clearTimeout(timeout);
    if (worker.state === 'activated') window.location.reload();
    else change({ checking: false, updateAvailable: false, notice: '更新未完成，请重新检查。' });
  };
  const failed = () => {
    worker.removeEventListener('statechange', finish);
    window.clearTimeout(timeout);
    change({ checking: false, notice: '更新未完成，请稍后重试。' });
  };
  const timeout = window.setTimeout(failed, 30000);
  worker.addEventListener('statechange', finish);
  try {
    worker.postMessage({ type: 'SKIP_WAITING' });
  } catch {
    failed();
  }
}
