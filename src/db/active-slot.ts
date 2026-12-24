import type { Slot } from './client';

const SLOT_KEY = 'doujin-pos:active-slot';

/** 重启与恢复必须使用同一个标记。读不到时不能直接打开另一个文件。 */
export function readStoredSlot(): Slot {
  try {
    const value = localStorage.getItem(SLOT_KEY);
    if (value === null || value === 'a') return 'a';
    if (value === 'b') return 'b';
  } catch {
    throw new Error('无法读取这台设备的营业数据。请允许浏览器保存网站数据，再试一次。');
  }
  throw new Error('暂时无法确定上次使用的是哪份数据。请保留现有网站数据，联系维护者。');
}

export function storeSlot(slot: Slot) {
  try {
    localStorage.setItem(SLOT_KEY, slot);
    if (localStorage.getItem(SLOT_KEY) === slot) return;
  } catch {
    // 部分浏览器会直接报错，另一些会忽略写入。两种情况都不能显示恢复成功。
  }
  throw new Error('浏览器无法保存这次切换。请检查可用空间和网站存储权限后重试。');
}
