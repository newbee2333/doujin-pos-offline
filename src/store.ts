/** 应用状态。会话、解锁、购物车与当前订单都存在内存里，不随数据库迁移。 */

import { create } from 'zustand';
import { db, type DbStatus, type Slot } from './db/client';
import type { CapabilityReport, PersistenceReport } from './db/storage-guard';
import { bindExecutor } from './services/context';

export interface CartItem {
  variantId: string;
  productName: string;
  variantName: string;
  priceMinor: number;
  quantity: number;
  maxAvailable: number | null;
  /** 封面图。购物车里没有小图的话，顾客核对"我到底加了哪个"只能靠品名。 */
  coverAssetId: string | null;
}

export type BootStage = 'idle' | 'checking' | 'loading-files' | 'load-failed' | 'ready' | 'blocked' | 'declined-limited' | 'another-window' | 'error';

export interface BootDiagnostics {
  capabilities: CapabilityReport | null;
  persistence: PersistenceReport | null;
  ownershipReason?: string;
}

interface AppState {
  stage: BootStage;
  diagnostics: BootDiagnostics;
  error: string | null;
  dbStatus: DbStatus | null;
  currentEventId: string | null;
  staffUnlocked: boolean;
  cart: CartItem[];
  currentOrderId: string | null;
  /** 挂单后可接着配货。仅本次打开应用有效，不记入库存或账目。 */
  packed: Record<string, string[]>;
  togglePacked: (orderId: string, variantId: string) => void;
  clearPacked: (orderId: string) => void;
  /** 受限营业：持久化未获批但 OPFS 可写时由摊主显式选择。 */
  limitedMode: boolean;
  busy: number;
  toast: string | null;
  dataVersion: number;

  setDiagnostics: (d: Partial<BootDiagnostics>) => void;
  setStage: (s: BootStage, error?: string | null) => void;
  setDbStatus: (s: DbStatus | null) => void;
  setCurrentEvent: (id: string | null) => void;
  unlockStaff: () => void;
  lockStaff: () => void;
  setLimitedMode: (v: boolean) => void;
  setCart: (items: CartItem[]) => void;
  clearCart: () => void;
  setCurrentOrder: (id: string | null) => void;
  setBusy: (delta: number) => void;
  showToast: (msg: string | null) => void;
  bumpDataVersion: () => void;
}

export const useApp = create<AppState>((set) => ({
  stage: 'idle',
  diagnostics: { capabilities: null, persistence: null },
  error: null,
  dbStatus: null,
  currentEventId: null,
  staffUnlocked: false,
  cart: [],
  currentOrderId: null,
  packed: {},
  limitedMode: false,
  busy: 0,
  toast: null,
  dataVersion: 0,

  setDiagnostics: (d) => set((s) => ({ diagnostics: { ...s.diagnostics, ...d } })),
  setStage: (stage, error = null) => set({ stage, error }),
  setDbStatus: (dbStatus) => set({ dbStatus }),
  setCurrentEvent: (currentEventId) =>
    set((s) => (s.currentEventId === currentEventId ? s : { currentEventId, cart: [], currentOrderId: null, packed: {} })),
  unlockStaff: () => set({ staffUnlocked: true }),
  lockStaff: () => set({ staffUnlocked: false, currentOrderId: null }),
  setLimitedMode: (limitedMode) => set({ limitedMode }),
  setCart: (cart) => set({ cart }),
  clearCart: () => set({ cart: [] }),
  setCurrentOrder: (currentOrderId) => set({ currentOrderId }),
  togglePacked: (id, variant) => set(s => {
    const rows = s.packed[id] ?? [];
    const next = rows.includes(variant) ? rows.filter(v => v !== variant) : [...rows, variant];
    return { packed: { ...s.packed, [id]: next } };
  }),
  clearPacked: id => set(s => {
    if (!s.packed[id]) return s;
    const packed = { ...s.packed };
    delete packed[id];
    return { packed };
  }),
  setBusy: (delta) => set((s) => ({ busy: Math.max(0, s.busy + delta) })),
  showToast: (toast) => set({ toast }),
  bumpDataVersion: () => set((s) => ({ dataVersion: s.dataVersion + 1 }))
}));

const INIT_FLAG = 'doujin-pos:initialized';

export function isFirstLaunch(): boolean {
  // 浏览器可能只清掉首次使用标记，已经使用的账目仍需先解锁。
  if ((useApp.getState().dbStatus?.revision ?? 0) > 1) return false;
  try {
    return localStorage.getItem(INIT_FLAG) !== '1';
  } catch {
    return true;
  }
}

export function markInitialized() {
  try {
    localStorage.setItem(INIT_FLAG, '1');
  } catch {
    /* 忽略 */
  }
}

export { readStoredSlot } from './db/active-slot';

export function prepareDatabase() {
  return db.prepare();
}

let bound = false;

/** 绑定服务层执行器并打开数据库。 */
export async function openDatabase(slot: Slot): Promise<DbStatus> {
  if (!bound) {
    bindExecutor(db);
    bound = true;
  }
  return db.init(slot);
}

/** 整份恢复后一次性切换界面和权限，避免用旧的解锁状态查看新的数据。 */
export function applyReplacedDatabase({ status, eventId }: { status: DbStatus; eventId: string | null }) {
  useApp.setState(s => ({
    dbStatus: status, currentEventId: eventId || null, cart: [], currentOrderId: null, packed: {},
    staffUnlocked: false, dataVersion: s.dataVersion + 1
  }));
}

/** 业务校验已有具体原因。浏览器或本机存储的错误给出能操作的下一步。 */
export function errorMessage(e: unknown, fallback = '这次操作没有完成，请重新打开页面后再试。'): string {
  const message = e instanceof Error ? e.message : String(e);
  const detail = e instanceof Error ? e.name + ' ' + message : message;
  if (/QuotaExceededError|SQLITE_FULL|disk is full|not enough space/i.test(detail)) {
    return '设备空间不足，请腾出空间后重试。请保留本站数据。';
  }
  if (/NotAllowedError|SecurityError|NoModificationAllowedError|SQLITE_READONLY/i.test(detail)) {
    return '浏览器无法读写文件。请检查文件权限和网站数据设置。';
  }
  if (/AbortError/.test(detail)) return '操作已取消。';
  if (/导入文件缺少应用必需的表|业务数据校验未通过/.test(message)) {
    return '这份备份的记录不完整，请换一份备份。';
  }
  if (/没有待确认的导入/.test(message)) return '请重新选择备份文件。';
  if (/新建的空库/.test(message)) return '无法重新开始，请检查设备的可用空间后重试。';
  if (/已恢复到原数据库/.test(message)) return '恢复失败，仍在使用原来的数据。';
  if (/写入未生效|写入影响行数异常/.test(message)) return '数据已变化，修改没有保存。请刷新后重新核对。';
  if (/数据库 Worker|数据库操作失败|数据库连接已重置|数据库尚未初始化|OPFS|SQLITE_(?:BUSY|LOCKED)/.test(message)) {
    return '暂时无法读写本机数据。请关闭本站的其他窗口后重试。';
  }
  if (/SQLITE_|Sqlite3Error|Failed to (?:fetch|execute)|WebAssembly|InternalError|TypeError/i.test(message)) return fallback;
  return /[\u3400-\u9fff]/.test(message) ? message : fallback;
}
