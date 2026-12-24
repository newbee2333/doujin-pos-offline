const paths = {
  bag: 'M5 7h14l1.4 13a1 1 0 0 1-1 1H4.6a1 1 0 0 1-1-1zM8.5 9V6a3.5 3.5 0 1 1 7 0v3',
  search: 'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5L21 21',
  refresh: 'M3.5 4.5V10H9M4 9a8.5 8.5 0 1 1 .4 7',
  lock: 'M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm2 0V7a4 4 0 0 1 8 0v3M12 14.5v2',
  cash: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0M6 12h.1M18 12h.1',
  qr_payment: 'M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3M3 12h18M8 8h8M8 16h8',
  other: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 10h18M7 15h3',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
  close: 'M6 6l12 12M18 6 6 18',
  trash: 'M3 6h18M6 6l1 14h10l1-14M9 6V3h6v3M10 10v6m4-6v6',
  plus: 'M5 12h14M12 5v14', minus: 'M5 12h14',
  arrow: 'M4 12h16m-7-7 7 7-7 7', next: 'M9 5l7 7-7 7', back: 'M15 5l-7 7 7 7',
  coupon: 'M3 5h18v5a2 2 0 1 0 0 4v5H3v-5a2 2 0 0 0 0-4V5ZM9 8v1m0 3v.5m0 3v.5',
  checked: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM7.5 12l3 3 6-6',
  tick: 'M4.5 12.3l5.2 5.2 10-11',
  more: 'M5 12h.5m6 0h.5m6 0h.5',
  pause: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM10 9v6m4-6v6',
  tag: 'M3 3h9l9 9-9 9-9-9zM9 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
  box: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  list: 'M9 5h12M9 12h12M9 19h12M3 5h.5M3 12h.5M3 19h.5',
  bars: 'M4 6h16M4 12h16M4 18h16',
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  stall: 'M4 4h16l2 6a3.35 3.35 0 0 1-6.67 0 3.34 3.34 0 0 1-6.66 0A3.35 3.35 0 0 1 2 10ZM4 13v7h16v-7m-11 7v-5h6v5',
  book: 'M3 4q5-1 9 2 4-3 9-2v15q-5-1-9 2-4-3-9-2ZM12 6v15',
  calendar: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18M8 15h3',
  receipt: 'M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2ZM9 10h6M9 14h4',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l4 2',
  report: 'M4 3v17h17M9 15V9m5 6V4m5 11v-4',
  settings: 'M3 7h4m6 0h8M3 17h8m6 0h4M13 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM17 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  backup: 'M5 4h11l4 4v12H4V4ZM9 4v5h6V4M8 20v-7h8v7',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9.5 9a2.5 2.5 0 1 1 4 2c-1.5 1-1.5 1.5-1.5 2.5m0 3h.1',
  filter: 'M3 5h18l-7 8v5l-4 2v-7z',
  preview: 'M2 12q10-16 20 0-10 16-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  edit: 'm15 5 4 4M4 20l5-1L21 7l-4-4L5 15Z',
};
export type IconName = keyof typeof paths;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="ui-icon" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

export function BookMark() {
  return (
    <svg className="book-mark" aria-hidden="true" viewBox="0 0 44 44" width="42" height="42">
      <path fill="currentColor" d="M3 9c7-1 14 2 18 6v24c-5-4-11-6-18-5zM41 9c-7-1-13 2-17 6v24c5-4 11-6 17-5z" />
      <path fill="var(--surface)" d="m6 15 5 2 3-3 2 6c3 5-5 9-10 4z" />
      <path fill="currentColor" d="m20 2 2 4 4 1-4 2-2 4-1-4-4-2 4-1z" />
      <path stroke="var(--surface)" strokeWidth="2" strokeLinecap="round" d="m29 21 7-3m-7 9 7-3" />
    </svg>
  );
}
