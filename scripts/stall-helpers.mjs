import { chromium } from 'playwright';

/** 每次使用独立临时浏览器。只通过页面准备一个本场测试商品，不依赖开发服务器。 */
export async function openTestKiosk() {
  const base = (process.env.SMOKE_BASE || 'http://127.0.0.1:4173/').replace(/\/?$/, '/');
  const channel = process.env.SMOKE_CHANNEL ?? 'msedge';
  const browser = await chromium.launch(channel ? { channel } : {});
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  await context.addInitScript(() => { delete window.showSaveFilePicker; });
  context.on('dialog', dialog => dialog.accept());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const dialog = page.getByRole('dialog');
  const button = (name, area = page) => area.getByRole('button', { name, exact: typeof name === 'string' });
  const nav = path => page.locator(`.sidebar a[href="${path}"]`).click();
  const pin = async (code = '1234') => {
    for (const digit of code) await button(digit, page.locator('.pin-keys')).click();
    await page.locator('.pin-actions button.primary').click();
  };
  const prepare = async (event, name, code = '1234') => {
    await nav('/staff/events');
    await pin(code);
    await pin(code);
    await button('新建展会').click();
    await dialog.getByLabel('展会名称').fill(event);
    await button('创建', dialog).click();
    await page.getByRole('heading', { name: event, exact: true }).waitFor();
    await nav('/staff/products');
    await button('新增商品').click();
    await dialog.getByLabel('名称', { exact: true }).fill(name);
    await dialog.getByLabel('默认价格', { exact: true }).fill('20');
    await button('创建', dialog).click();
    await page.getByRole('row').filter({ hasText: name }).waitFor();
    await nav('/staff/events');
    await button('全部加入本场').click();
    const initial = page.getByLabel(name + ' 初始库存', { exact: true });
    await initial.fill('10');
    await initial.blur();
    await button('调整').first().waitFor();
  };
  return { base, browser, page, button, dialog, errors, nav, pin, prepare };
}
