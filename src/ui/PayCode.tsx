import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal, useAssetUrl } from './components';
import { Icon } from './Icon';
import { paymentCodeFrame, type CodeFrame } from './paymentCodeFrame';

type View = 'code' | 'original';

export function PayCode({ assetId, title }: { assetId: string; title: string }) {
  const url = useAssetUrl(assetId);
  const [delayed, setDelayed] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string>();
  const [focus, setFocus] = useState<{ frame: CodeFrame; ratio: number }>();
  const [view, setView] = useState<View | null>(null);
  const [double, setDouble] = useState(false);
  const pan = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (url) return;
    const timer = setTimeout(() => setDelayed(true), 2400);
    return () => clearTimeout(timer);
  }, [url]);
  useLayoutEffect(() => {
    const el = pan.current;
    if (!el || !double) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [double]);

  if (!url || url === failedUrl) return <div className="qr-box">
    <span role="status">{failedUrl || delayed ? '收款码暂时无法显示，请联系摊主。' : '正在打开收款码…'}</span>
  </div>;

  function locate(img: HTMLImageElement) {
    const frame = paymentCodeFrame(img);
    if (frame) setFocus({ frame, ratio: img.naturalWidth * frame.width / (img.naturalHeight * frame.height) });
  }

  const picture = (mode: View, enlarged = false) => {
    const crop = mode === 'code' && focus ? focus.frame : null;
    const ratio = focus?.ratio ?? 1;
    return <div className="qr-stage">
      <div className={crop ? 'qr-frame focused' : 'qr-frame'} style={crop ? { aspectRatio: ratio, width: `min(100cqw, ${ratio * 100}cqh)` } : undefined}>
        <img src={url} alt="收款二维码" draggable={false}
          onLoad={enlarged ? undefined : e => locate(e.currentTarget)}
          onError={() => setFailedUrl(url)}
          style={crop ? {
            width: `${100 / crop.width}%`, height: `${100 / crop.height}%`,
            left: `${-100 * crop.x / crop.width}%`, top: `${-100 * crop.y / crop.height}%`
          } : undefined} />
      </div>
    </div>;
  };

  function open(mode: View | null) {
    setDouble(false);
    setView(mode);
  }

  return <div className="qr-box">
    {picture('code')}
    <div className="qr-tools">
      <button className="qr-expand" onClick={() => open('code')} aria-haspopup="dialog">
        <Icon name="expand" size={17} />放大收款码
      </button>
      {focus && <button onClick={() => open('original')} aria-haspopup="dialog">
        <Icon name="preview" size={18} />查看原图
      </button>}
    </div>
    {view && createPortal(
      <Modal title={title} className="qr-viewer" onClose={() => open(null)}
        subheader={<div className="qr-controls">
          {focus && <button onClick={() => open(view === 'code' ? 'original' : 'code')}>
            {view === 'code' ? '查看原图' : '只看收款码'}
          </button>}
          {(!focus || view === 'original') && <button onClick={() => setDouble(!double)}>
            {double ? '还原大小' : '放大一倍'}
          </button>}
          <button onClick={() => open(null)}><Icon name="close" size={18} />关闭</button>
        </div>}>
        <div ref={pan} className={'qr-pan' + (double ? ' doubled' : '')}>{picture(view, true)}</div>
      </Modal>, document.body)}
  </div>;
}
