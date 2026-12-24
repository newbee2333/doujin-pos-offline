import { useNavigate } from 'react-router-dom';
import { getLandscapeCartEnabled } from '../../services/system';
import { useApp } from '../../store';
import { ErrorBox, Spinner, useAsync } from '../components';
import KioskCatalog from '../KioskCatalog';
import { useKioskCart } from '../useKioskCart';

export default function KioskMenuPage() {
  const navigate = useNavigate();
  const eventId = useApp(s => s.currentEventId);
  const cart = useApp(s => s.cart);
  const setCart = useApp(s => s.setCart);
  const clearCart = useApp(s => s.clearCart);
  const shop = useKioskCart(eventId, cart, setCart);
  const { event, menu } = shop;
  const layout = useAsync(getLandscapeCartEnabled, []);

  if ((menu.loading && !event) || layout.loading) {
    return <div className="center-page"><Spinner label="正在打开菜单…" /></div>;
  }
  if ((!event && menu.error) || layout.error || !event || event.status !== 'active') {
    return (
      <div className="center-page">
        <div className="card">
          <h2>{menu.error || layout.error ? '菜单暂时无法打开' : event?.status === 'closed' ? '本场已收摊' : '暂未开始营业'}</h2>
          {menu.error || layout.error ? (
            <><ErrorBox message={menu.error ?? layout.error} /><button onClick={() => { menu.reload(); layout.reload(); }}>重新加载</button></>
          ) : <p className="muted">{event?.status === 'closed' ? '感谢光临，下次见！' : '开场后就可以选购了。'}</p>}
          <button onClick={() => navigate('/staff/events')}>摊主管理展会</button>
        </div>
      </div>
    );
  }

  return (
    <div className={`kiosk kiosk-menu${layout.data ? ' landscape-cart-enabled' : ''}`}>
      <KioskCatalog shop={shop} onClear={clearCart} />
    </div>
  );
}
