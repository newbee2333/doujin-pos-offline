import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Category, Currency } from '../domain/types';
import { BookMark, Icon } from './Icon';

export function StallIdentity({ name, booth, preview = false }: {
  name: string; booth?: string | null; preview?: boolean;
}) {
  const Title = preview ? 'span' : 'h1';
  return (
    <div className="stall-identity">
      <BookMark />
      <Title className="kiosk-hero-title" title={name}>{name}</Title>
      {booth && <span className="booth-stamp" title={`摊位号 ${booth}`}>{booth}</span>}
    </div>
  );
}

export default function KioskCatalogHeader({ boothName, eventName, boothNumber, preview, currency,
  onStaffClick, inStockOnly, onToggleInStockOnly, busy, children
}: {
  boothName?: string | null; eventName?: string; boothNumber?: string | null; preview?: boolean;
  children?: ReactNode; currency: Currency; onStaffClick: () => void; busy: boolean;
  inStockOnly: boolean; onToggleInStockOnly: () => void;
}) {
  return (
    <header className="kiosk-hero">
      <StallIdentity name={boothName?.trim() || eventName?.trim() || '商品目录'} booth={boothNumber?.trim()} preview={preview} />
      {children}
      <span className="sale-currency" data-currency={currency}>{currency === 'CNY' ? '人民币' : '日元'} · {currency}</span>
      <button type="button" className={`in-stock-toggle ghost${inStockOnly ? ' active' : ''}`}
        aria-pressed={inStockOnly} onClick={onToggleInStockOnly}>
        <Icon name={inStockOnly ? 'checked' : 'filter'} size={17} />仅看有货
      </button>
      <button type="button" className="kiosk-entry" disabled={preview || busy} onClick={onStaffClick}>
        <Icon name="lock" size={17} />摊主入口
      </button>
    </header>
  );
}

export function CatalogFilters({ categories, activeCategory, onSelectCategory, keyword, onKeywordChange }: {
  categories: Category[]; activeCategory: string; onSelectCategory: (id: string) => void;
  keyword: string; onKeywordChange: (kw: string) => void;
}) {
  const row = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState(false);
  const expanded = search || !!keyword;
  useEffect(() => {
    const selected = row.current?.querySelector('button.active');
    if (!row.current || !selected) return;
    const bounds = row.current.getBoundingClientRect();
    const chip = selected.getBoundingClientRect();
    if (chip.left < bounds.left || chip.right > bounds.right) {
      row.current.scrollLeft += chip.left - bounds.left - 8;
    }
  }, [activeCategory, expanded]);
  function close() {
    onKeywordChange('');
    setSearch(false);
  }
  return (
    <div className={`catalog-filters${expanded ? ' searching' : ''}`}>
      <nav className="chip-row kiosk-chips" ref={row} aria-label="商品分类">
        {[{ id: '', name: '全部' }, ...categories].map(c => (
          <button type="button" key={c.id} className={`chip${activeCategory === c.id ? ' active' : ''}`}
            aria-pressed={activeCategory === c.id} onClick={() => onSelectCategory(c.id)}>
            {c.name}
          </button>
        ))}
      </nav>
      <button type="button" className="catalog-find ghost" aria-label="搜索商品"
        onClick={() => { setSearch(true); requestAnimationFrame(() => field.current?.focus()); }}>
        <Icon name="search" />
      </button>
      <div className="kiosk-search">
        <Icon name="search" size={18} />
        <input type="search" ref={field} aria-label="搜索商品名或分类" placeholder="搜索商品"
          value={keyword} onKeyDown={e => { if (e.key === 'Escape') close(); }}
          onChange={e => onKeywordChange(e.target.value)} />
        {expanded && <button type="button" className="kiosk-search-clear ghost" aria-label={keyword ? "清空搜索" : "收起搜索"} onClick={close}>
          <Icon name="close" size={18} />
        </button>}
      </div>
    </div>
  );
}
