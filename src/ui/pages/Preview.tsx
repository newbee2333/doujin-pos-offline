import { useLayoutEffect, useRef, useState } from 'react';
import { NoEvent } from '../Workspace';
import { Icon } from '../Icon';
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
  if (!eventId) return <NoEvent />;
  return <MenuPreview key={eventId} eventId={eventId} />;
}

function MenuPreview({ eventId }: { eventId: string }) {
  const [frameIdx, setFrameIdx] = useState(() => window.innerWidth <= 600 ? 2 : window.innerWidth <= 900 ? 1 : 0);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [sorting, setSorting] = useState(false);
  const [actualSize, setActualSize] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const layout = useAsync(getLandscapeCartEnabled, []);
  const shop = useKioskCart(eventId, cart, setCart);
  const { menu } = shop;
  const frame = FRAMES[frameIdx];
  const fit = !viewport.width ? 1 : Math.min(1, viewport.width / frame.width, viewport.height / frame.height);
  const scale = actualSize ? 1 : fit;

  // 按所选设备的实际像素宽度排版，再等比缩放，避免把横屏菜单挤进手机的宽度。
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="page preview-page">
      <div className="page-head">
        <div>
          <h1>菜单预览</h1>
          <p className="small muted">试选不会生成订单，也不占库存。</p>
        </div>
        <span className="spacer" />
        <div className="preview-controls">
          <select aria-label="预览设备" value={frameIdx} onChange={e => {
            setFrameIdx(Number(e.target.value));
            setActualSize(false);
          }}>
            {FRAMES.map((f, i) => <option key={f.label} value={i}>{f.label}</option>)}
          </select>
          {fit < 1 && <button onClick={() => setActualSize(!actualSize)}>
            {actualSize ? '查看整页' : '原始大小'}
          </button>}
        </div>
        <button className="preview-sort" disabled={!menu.data?.length} onClick={() => setSorting(true)}>
          <Icon name="grid" size={18} />调整顺序
        </button>
      </div>
      {sorting && menu.data && (
        <MenuOrder
          eventId={eventId}
          items={menu.data}
          onClose={() => setSorting(false)}
          onSaved={() => { setSorting(false); menu.reload(); useApp.getState().showToast('已保存本场菜单顺序'); }}
        />
      )}
      <div className="preview-stage" ref={stage}>
        {menu.error || layout.error ? <ErrorBox message={menu.error ?? layout.error} /> :
          !menu.data || layout.loading ? <Spinner label="正在打开预览…" /> : (
            <div className="preview-canvas" style={{ width: Math.floor(frame.width * scale), height: Math.floor(frame.height * scale) }}>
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
