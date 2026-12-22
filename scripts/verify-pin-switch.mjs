/** 两种实际收款方式、取消输密码、重新切回和跨顾客锁定。 */
import assert from 'node:assert/strict';
import { openTestKiosk } from './stall-helpers.mjs';

const { browser, base, page, button, errors, prepare, pin } = await openTestKiosk();
try {
  await page.goto(base);
  await button('从空白开始').click();
  await prepare('收款验证展', '立牌A');
  const cash = page.getByRole('checkbox', { name: '现金', exact: true });
  const other = page.getByRole('checkbox', { name: '其他', exact: true });
  await cash.check();
  await other.check();
  const qr = page.getByRole('checkbox', { name: '微信支付', exact: true });
  const qrRow = page.locator('.row').filter({ has: qr });
  // 用测试页的局部截图模拟收款图片，避免引用真实收款码。
  await qrRow.locator('input[type="file"]').setInputFiles({
    name: 'sample.png', mimeType: 'image/png', buffer: await qr.screenshot()
  });
  await qrRow.getByRole('img').waitFor();
  await qr.check();
  const cashPin = page.locator('.row').filter({ has: cash }).getByRole('checkbox', { name: '收款时验证密码' });
  await cashPin.uncheck();
  await button('开场').click();
  await button('收摊').waitFor();

  async function submit(payment = '现金') {
    await page.locator('.add-btn').first().click();
    await button(payment).click();
    await button(/提交订单/).click();
    await page.waitForURL('**/kiosk/order/*');
  }
  await page.getByRole('link', { name: '进入游客菜单', exact: true }).click();
  await submit();
  await button('摊主接手').click();
  const method = page.getByRole('group', { name: '实际收款方式' });
  const tender = page.getByLabel('实收金额', { exact: true });
  const image = page.getByRole('img', { name: '收款二维码' });
  await method.waitFor();
  assert.ok(await button('确认已收款').isDisabled());
  await tender.fill('25');
  assert.ok(await button('确认已收款').isEnabled());
  await button('微信支付', method).click();
  await page.locator('.pin-keys').waitFor();
  assert.equal(await button('确认已收款').count(), 0);
  assert.equal(await image.count(), 0);
  await button('返回', page.locator('.pin-actions')).click();
  assert.equal(await button('现金', method).getAttribute('aria-pressed'), 'true');
  assert.equal(await tender.inputValue(), '25');
  await button('其他', method).click();
  await pin();
  await button('其他', method).waitFor();
  assert.equal(await button('其他', method).getAttribute('aria-pressed'), 'true');
  await button('确认已收款').click();
  await page.getByRole('status').filter({ hasText: '已收款' }).waitFor();
  await button('已交货，下一位').click();

  await submit('微信支付');
  await image.waitFor();
  await button('摊主接手').click();
  await pin();
  await button('现金', method).click();
  await image.waitFor({ state: 'hidden' });
  await tender.waitFor();
  assert.equal(await tender.inputValue(), '');
  await button('微信支付', method).click();
  await image.waitFor();
  await button('挂起，接待下一位').click();

  await page.goto(base + 'staff/events');
  await pin();
  await cashPin.check();
  await page.getByRole('link', { name: '进入游客菜单', exact: true }).click();
  await submit();
  await button('摊主接手').click();
  assert.equal(await button('确认已收款').count(), 0);
  await pin();
  await button('确认已收款').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS 免密收款、切换到需密码方式、切换时收款码同步、取消回退及下一单重新验证');
} finally {
  await browser.close();
}
