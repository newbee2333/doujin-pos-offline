import { createRoot } from 'react-dom/client';
import App from './App';
import { Toast } from './ui/components';
import './styles.css';
import { initializeTheme } from './theme';
import { setupPwa } from './pwa';

initializeTheme();

// Installed Apple web apps use an opaque, stationary header and inner scrolling.
const appleStandalone = CSS.supports('-webkit-touch-callout', 'none') && (
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true
);
document.documentElement.classList.toggle('standalone-safe-frame', appleStandalone);


void setupPwa();

// 不使用 StrictMode：启动阶段会重复执行 Effect，导致 Web Locks 所有权被自己占用
createRoot(document.getElementById('root')!).render(
  <>
    <App />
    <Toast />
  </>
);
