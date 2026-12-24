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

// 发布切换时，缺少的资源有时会返回状态码为 200 的首页。
function validAsset(path: string, response?: Response) {
  if (response?.status !== 200) return false;
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (path.endsWith('.wasm')) return mime === 'application/wasm';
  if (path.endsWith('.css')) return mime === 'text/css';
  return mime === 'text/javascript' || mime === 'application/javascript';
}

// Workbox 用带版本号的静态资源路径作键。只补本页构建清单中的文件，不覆盖入口和其他版本。
async function restoreAsset(cache: Cache, path: string) {
  // 单用 cache: 'reload' 仍会被当前的 Service Worker 拦截，取回同一份坏文件。
  const url = new URL(path, location.origin);
  url.searchParams.set('pos-repair', String(Date.now()));
  const response = await fetch(url, { cache: 'no-store', redirect: 'error' });
  if (response.url !== url.href || !validAsset(path, response)) {
    throw new Error('离线文件下载失败');
  }
  await cache.put(path, response);
}

async function checkFiles(repair = false) {
  if (registration?.active?.state !== 'activated') return;
  const release = document.querySelector<HTMLMetaElement>('meta[name="offline-assets"]')?.content;
  const files = release?.split(' ') ?? [];
  try {
    if (release && files.every(path => /^\/assets\/[\w.-]+\.(js|css|wasm)$/.test(path))
      && files.some(path => path.endsWith('.wasm')) && files.some(path => path.startsWith('/assets/worker-'))) {
      for (const key of await caches.keys()) {
        if (!key.startsWith('workbox-precache')) continue;
        const cache = await caches.open(key);
        const keys = await cache.keys();
        // 新版等待接管时，同一个缓存中可能有两份入口。当前页也必须能离线重开。
        const entries = keys.filter(req => new URL(req.url).pathname === '/index.html');
        const pages = await Promise.all(entries.map(async req => (await cache.match(req))?.text()));
        if (!pages.some(html => html?.includes(release))) continue;
        const valid = await Promise.all(files.map(async path => validAsset(path, await cache.match(path))));
        const broken = files.filter((_, i) => !valid[i]);
        if (broken.length && !repair) continue;
        for (const path of broken) await restoreAsset(cache, path);
        change({ status: 'ready' });
        return;
      }
    }
  } catch { /* 浏览器不允许读写缓存时，保留在线使用和重试入口。 */ }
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
  change({ online: navigator.onLine });
  if (!('serviceWorker' in navigator)) {
    change({ status: 'unavailable' });
    return;
  }
  window.addEventListener('online', () => change({ online: true, notice: '' }));
  window.addEventListener('offline', () => change({ online: false, notice: '' }));
  window.addEventListener('focus', () => { void checkFiles(); });
  await registerOffline();
}

async function registerOffline() {
  try {
    // 不在领货、收款期间自动刷新。只允许设置页确认后接管并重新打开一次。
    const sw = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    if (sw !== registration) {
      registration = sw;
      sw.addEventListener('updatefound', () => { if (sw.installing) watch(sw.installing); });
    }
    if (sw.waiting) change({ updateAvailable: true });
    if (sw.active) watch(sw.active);
    if (sw.installing) watch(sw.installing);
  } catch {
    change({ status: 'unavailable' });
  }
}

export async function retryOffline() {
  if (useOffline.getState().checking) return;
  change({ checking: true, status: 'preparing', notice: '' });
  try {
    if (!registration?.active) {
      // 首次安装被中断时，旧注册可能已失效。重新注册，保留当前页面和订单。
      await registerOffline();
      if (useOffline.getState().status === 'unavailable') change({ notice: '下载失败，请检查网络和可用空间。' });
    } else {
      await checkFiles(true);
      if (useOffline.getState().status === 'unavailable') {
        await registration.update();
        if (!registration.installing && !registration.waiting) {
          change({ notice: '请检查可用空间和网络，再重新打开页面。' });
        }
      }
    }
  } catch {
    change({ status: 'unavailable', notice: '请检查网络后重试。' });
  } finally {
    change({ checking: false });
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
    else if (useOffline.getState().status === 'ready') {
      change({ notice: registration.installing ? '正在下载新版本…' : '已是最新版本。' });
    }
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
