/** 设置、PIN、备份与恢复编排（第 21、22、24 节）。 */

import { db } from '../db/client';
import { readStoredSlot, storeSlot } from '../db/active-slot';
import type { ImportSummary } from '../db/worker';
import { ex, getMeta, getSetting, setSetting } from './context';
import { DomainError } from './catalog';

export interface BackupState {
  lastExportAt: string | null;
  lastExportName: string | null;
  lastConfirmedSavedAt: string | null;
}

export async function getBackupState(): Promise<BackupState> {
  const [lastExportAt, lastExportName, lastConfirmedSavedAt] = await Promise.all([
    getSetting('backup.last_export_at'),
    getSetting('backup.last_export_name'),
    getSetting('backup.last_confirmed_saved_at')
  ]);
  return { lastExportAt, lastExportName, lastConfirmedSavedAt };
}

/** 导出生成成功 ≠ 用户已保存。两者分别记录。 */
export async function markExported(filename = ''): Promise<void> {
  await ex().tx(['backup.last_export_at', 'backup.last_export_name'].map((key, i) => ({
    t: 'run', sql: 'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    params: [key, i ? filename : new Date().toISOString()]
  })));
}

export async function markConfirmedSaved(expectedExport?: string): Promise<void> {
  const exported = expectedExport ?? (await getSetting('backup.last_export_at'));
  if (!exported) throw new Error('请先导出一份备份');
  await ex().tx([
    { t: 'assert', sql: "SELECT value FROM settings WHERE key='backup.last_export_at'", equals: exported, message: '已经导出了更新的备份，请核对最新的文件。' },
    { t: 'run', sql: "INSERT INTO settings (key,value) VALUES ('backup.last_confirmed_saved_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      params: [new Date().toISOString()] }
  ]);
}

export async function getLandscapeCartEnabled(): Promise<boolean> {
  return (await getSetting('ui.landscape_side_cart')) !== '0';
}

export async function setLandscapeCartEnabled(enabled: boolean): Promise<void> {
  await setSetting('ui.landscape_side_cart', enabled ? '1' : '0');
}

/** 可选全局摊位/社团招牌名；留空时游客菜单回退展示当前展会名。 */
export async function getBoothName(): Promise<string> {
  return (await getSetting('ui.booth_name')) ?? '';
}

export async function setBoothName(name: string): Promise<void> {
  await setSetting('ui.booth_name', name.trim());
}

const BACKUP_REMIND_HOURS = 24;

export async function shouldRemindBackup(): Promise<boolean> {
  const state = await getBackupState();
  if (state.lastExportAt && state.lastExportAt > (state.lastConfirmedSavedAt ?? '')) return true;
  const ref = state.lastConfirmedSavedAt;
  if (!ref) return true;
  const elapsed = Date.now() - new Date(ref).getTime();
  return elapsed > BACKUP_REMIND_HOURS * 3600 * 1000;
}

/* ------------------------------------------------------------------ PIN */

const PIN_KEY = 'security.pin_hash';
const PIN_SALT_KEY = 'security.pin_salt';

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPin(pin: string, salt: string): Promise<string> {
  const enc = new TextEncoder().encode(`${salt}:${pin}`);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    // 无 WebCrypto 环境下退化为简单混淆，仅防误触
    let h = 0;
    for (let i = 0; i < enc.length; i++) h = (Math.imul(h, 31) + enc[i]) >>> 0;
    return `weak-${h.toString(16)}`;
  }
  return toHex(await subtle.digest('SHA-256', enc));
}

export async function isPinSet(): Promise<boolean> {
  return (await getSetting(PIN_KEY)) !== null;
}

export async function setPin(pin: string): Promise<void> {
  if (!/^\d{4,8}$/.test(pin)) throw new DomainError('后台密码请设置为 4 到 8 位数字');
  const salt =
    (await getSetting(PIN_SALT_KEY)) ??
    Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  await setSetting(PIN_SALT_KEY, salt);
  await setSetting(PIN_KEY, await hashPin(pin, salt));
}

export async function verifyPin(pin: string): Promise<boolean> {
  const stored = await getSetting(PIN_KEY);
  const salt = await getSetting(PIN_SALT_KEY);
  if (stored === null || salt === null) return false;
  return (await hashPin(pin, salt)) === stored;
}

/* -------------------------------------------------------------- 当前展会 */

export async function getCurrentEventId(): Promise<string | null> {
  return (await getSetting('app.current_event_id')) || null;
}

/** 旧备份可能没记录上次查看的展会，或保留了已删除的草稿。 */
export async function resolveCurrentEventId(): Promise<string | null> {
  const selected = await getCurrentEventId();
  const row = await ex().readOne<{ id: string }>(
    "SELECT id FROM events ORDER BY (id = ?) DESC, (status = 'active') DESC, created_at DESC, id LIMIT 1",
    [selected ?? '']
  );
  return row?.id ?? null;
}

export async function setCurrentEventId(id: string | null): Promise<void> {
  await setSetting('app.current_event_id', id ?? '');
}

/* ---------------------------------------------------------------- 导出 */

export function suggestFileName(eventName?: string): string {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  const base = (eventName ?? 'circle').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'circle';
  return `${base}-${stamp}.sqlite3`;
}

/** 保存字节到本地。优先使用文件保存对话框，其次浏览器下载。 */
export async function saveBytes(bytes: Uint8Array, filename: string): Promise<'picker' | 'download'> {
  const w = window as unknown as {
    showSaveFilePicker?: (opts: unknown) => Promise<{
      createWritable: () => Promise<{ write: (data: Uint8Array) => Promise<void>; close: () => Promise<void> }>;
    }>;
  };
  if (typeof w.showSaveFilePicker === 'function') {
    try {
      const handle = await w.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'Doujin POS 备份', accept: { 'application/x-sqlite3': ['.sqlite3', '.db'] } }]
      });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return 'picker';
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw new DomainError('已取消保存');
      // 其他错误退回下载
    }
  }
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/x-sqlite3' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return 'download';
}

export function canShareFiles(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' &&
    typeof navigator.share === 'function'
  );
}

export async function shareBytes(bytes: Uint8Array, filename: string): Promise<boolean> {
  if (!canShareFiles()) return false;
  const file = new File([bytes as unknown as BlobPart], filename, { type: 'application/x-sqlite3' });
  if (!navigator.canShare!({ files: [file] })) return false;
  try {
    await navigator.share!({ files: [file], title: 'Doujin POS 备份' });
    return true;
  } catch {
    return false;
  }
}

export async function exportDatabase(filename: string): Promise<{ bytes: Uint8Array; mode: 'picker' | 'download' }> {
  const { bytes } = await db.exportDb();
  const mode = await saveBytes(bytes, filename);
  await markExported(filename);
  return { bytes, mode };
}

/* ---------------------------------------------------------------- 导入 */

export interface ReplacePreview {
  current: {
    datasetId: string | null;
    revision: number;
    orderCount: number;
    completedOrderCount: number;
    eventCount: number;
    productCount: number;
    pendingCount: number;
  };
  candidate: ImportSummary;
  warnings: string[];
}

export async function stageImport(bytes: Uint8Array, signal?: AbortSignal): Promise<ReplacePreview> {
  const current = await db.status();
  const [currentEvents, currentOrders, currentCompleted, currentProducts, pending] = await Promise.all([
    db.read<{ c: number }>('SELECT COUNT(*) AS c FROM events'),
    db.read<{ c: number }>('SELECT COUNT(*) AS c FROM orders'),
    db.read<{ c: number }>("SELECT COUNT(*) AS c FROM orders WHERE status = 'completed'"),
    db.read<{ c: number }>('SELECT COUNT(*) AS c FROM products'),
    db.read<{ c: number }>("SELECT COUNT(*) AS c FROM orders WHERE status = 'pending_payment'")
  ]);
  signal?.throwIfAborted();
  const candidate = await db.importStage(bytes);
  const warnings: string[] = [];
  if (candidate.datasetId !== current.datasetId) {
    if (currentEvents[0]?.c || currentOrders[0]?.c || currentProducts[0]?.c) {
      warnings.push('这份备份和本机的记录来自不同的账本，请核对展会和订单。');
    }
  } else if (candidate.revision < current.revision) {
    warnings.push('导出这份备份后，本机的记录有变化。请核对有没有漏掉新订单。');
  }
  return {
    current: {
      datasetId: current.datasetId,
      revision: current.revision,
      orderCount: Number(currentOrders[0]?.c ?? 0),
      completedOrderCount: Number(currentCompleted[0]?.c ?? 0),
      eventCount: Number(currentEvents[0]?.c ?? 0),
      productCount: Number(currentProducts[0]?.c ?? 0),
      pendingCount: Number(pending[0]?.c ?? 0)
    },
    candidate,
    warnings
  };
}

export async function commitImport(stageId: number) {
  const previous = (await db.status()).slot;
  if (readStoredSlot() !== previous) throw new Error('当前打开的数据已变化，请刷新后重试。');
  const { slot } = await db.importCommit(stageId);
  try {
    await setSetting('db.active_slot', slot);
    const status = await db.status();
    const eventId = await resolveCurrentEventId();
    storeSlot(slot);
    return { status, eventId };
  } catch (e) {
    // 若浏览器无法记住新文件，本次会话也继续使用原文件，避免重开后订单消失。
    await db.init(previous);
    if (readStoredSlot() !== previous) storeSlot(previous);
    throw e;
  }
}

/* ------------------------------------------------------------ 新建空库 */

export interface NewDatabasePreview {
  /** 即将被丢下的这个库里有什么。空库上这些数字全为 0。 */
  current: {
    datasetId: string | null;
    revision: number;
    eventCount: number;
    orderCount: number;
    completedOrderCount: number;
    pendingCount: number;
    productCount: number;
  };
  backup: BackupState;
}

/**
 * 新建空库前的现状：要丢下什么、以及有没有可以回去的备份。
 *
 * 全部走 `ex()` 而不是 `db.status()`，这样它能和别的服务一样进单测。
 * dataset_id / revision 本来就在 metadata 表里，不必绕到 Worker 的 status。
 */
export async function previewNewDatabase(): Promise<NewDatabasePreview> {
  const [datasetId, revision, events, orders, completed, pending, products, backup] = await Promise.all([
    getMeta('dataset_id'),
    getMeta('revision'),
    ex().readOne<{ c: number }>('SELECT COUNT(*) AS c FROM events'),
    ex().readOne<{ c: number }>('SELECT COUNT(*) AS c FROM orders'),
    ex().readOne<{ c: number }>("SELECT COUNT(*) AS c FROM orders WHERE status = 'completed'"),
    ex().readOne<{ c: number }>("SELECT COUNT(*) AS c FROM orders WHERE status = 'pending_payment'"),
    ex().readOne<{ c: number }>('SELECT COUNT(*) AS c FROM products'),
    getBackupState()
  ]);
  return {
    current: {
      datasetId,
      revision: Number(revision ?? 0),
      eventCount: Number(events?.c ?? 0),
      orderCount: Number(orders?.c ?? 0),
      completedOrderCount: Number(completed?.c ?? 0),
      pendingCount: Number(pending?.c ?? 0),
      productCount: Number(products?.c ?? 0)
    },
    backup
  };
}

/**
 * 新建空库并切过去，返回新库所在槽位。
 *
 * 调用方必须自己做会话重置（见 Setup 的 doCommit）：整库换掉之后，
 * 购物车、当前订单、当前展会、后台解锁状态说的都是**旧库**的东西。
 */
export async function createEmptyDatabase() {
  const staged = await db.newStage();
  return commitImport(staged.stageId);
}
