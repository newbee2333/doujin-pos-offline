import { useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getLandscapeCartEnabled } from '../../services/system';
import { useApp, type CartItem } from '../../store';
import { ErrorBox, Spinner, useAsync } from '../components';
import KioskCatalog from '../KioskCatalog';
import MenuOrder from '../MenuOrder';
import { useKioskCart } from '../useKioskCart';

const FRAMES = [
  { label: '平板横屏 1180×820', width: 1180, height: 820 },
  { label: '平板竖屏 820×1180', width: 820, height: 1180 },
  { label: '手机 390×844', width: 390, height: 844 }
];

export default function PreviewPage() {
  const eventId = useApp(s => s.currentEventId);
  const navigate = useNavigate();
  if (!eventId) return (
    <div className="empty-panel">
      <h2>先选择要预览的展会</h2>
      <button onClick={() => navigate('/staff/events')}>前往展会配置</button>
    </div>
  );
  return <MenuPreview key={eventId} eventId={eventId} />;
}

function MenuPreview({ eventId }: { eventId: string }) {
  const [frameIdx, setFrameIdx] = useState(() => window.innerWidth <= 600 ? 2 : window.innerWidth <= 900 ? 1 : 0);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [sorting, setSorting] = useState(false);
  const [actualSize, setActualSize] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const layout = useAsync(getLandscapeCartEnabled, []);
  const shop = useKioskCart(eventId, cart, setCart);
  const { menu } = shop;
  const frame = FRAMES[frameIdx];
  const scale = actualSize || !width ? 1 : Math.min(1, width / frame.width);

  // 按所选设备的实际像素宽度排版，再等比缩放，避免把横屏菜单挤进手机的宽度。
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="page">
      <div className="row">
        <h1 style={{ margin: 0 }}>菜单预览</h1>
        <span className="spacer" />
        <button disabled={!menu.data?.length} onClick={() => setSorting(true)}>调整顺序</button>
        <select aria-label="预览设备" value={frameIdx} onChange={e => { setFrameIdx(Number(e.target.value)); setActualSize(false); }} style={{ maxWidth: 230 }}>
          {FRAMES.map((f, i) => <option key={f.label} value={i}>{f.label}</option>)}
        </select>
        {width < frame.width && <button className="small" onClick={() => setActualSize(!actualSize)}>
          {actualSize ? '适应宽度' : '原始大小'}
        </button>}
      </div>
      {sorting && menu.data && (
        <MenuOrder
          eventId={eventId}
          items={menu.data}
          onClose={() => setSorting(false)}
          onSaved={() => { setSorting(false); menu.reload(); }}
        />
      )}
      <p className="small muted">试选不会生成订单，也不占库存。</p>
      <div className="preview-stage" ref={stage}>
        {menu.error || layout.error ? <ErrorBox message={menu.error ?? layout.error} /> :
          !menu.data || layout.loading ? <Spinner label="正在打开预览…" /> : (
            <div style={{ width: frame.width * scale, height: frame.height * scale, overflow: 'hidden' }}>
              <div
                className={`preview-frame${frame.width > frame.height && layout.data ? ' landscape-cart-preview' : ''}`}
                style={{ width: frame.width, height: frame.height, transform: `scale(${scale})` }}
              >
                <KioskCatalog shop={shop} preview onClear={() => setCart([])} />
              </div>
            </div>
          )}
      </div>
    </div>
  );
}
