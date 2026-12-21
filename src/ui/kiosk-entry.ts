/** 同一台设备交给顾客时，退出后台。 */
const CONFIRM_TEXT =
  '进入游客菜单并锁定后台？返回时需要重新输入后台密码。\n\n只想看菜单效果，可以打开「菜单预览」。';

export function confirmEnterKiosk(navigate: (path: string) => void): void {
  if (askBeforeKiosk()) navigate('/kiosk');
}

/** 供 NavLink 的 onClick 使用：返回 false 时调用方需 preventDefault。 */
export function askBeforeKiosk(): boolean {
  return window.confirm(CONFIRM_TEXT);
}
