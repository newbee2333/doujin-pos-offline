/** 全程在隔离浏览器验证“重新开始”、本机保存失败和从备份恢复。 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openTestKiosk } from './stall-helpers.mjs';

const { base, browser, page, button, dialog, errors, nav, pin, prepare } = await openTestKiosk();
const restart = button('确认重新开始', dialog);
const checks = dialog.getByRole('checkbox');
const fresh = page.getByRole('heading', { name: '从一场展会开始' });
const confirm = button('我确认已保存');
const picker = page.locator('input[type="file"]');
const current = name => page.getByRole('heading', { name, exact: true });
async function restore(file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('选择备份文件').click()]);
  await chooser.setFiles(file);
  await button('确认替换').waitFor();
}
try {
  await page.goto(base);
  await button('从空白开始').click();
  await prepare('春季同人展', '春日刊');
  await nav('/staff/backup');
  await button('使用空白数据').click();
  assert.equal(await checks.count(), 2);
  await checks.first().check();
  assert.ok(await restart.isDisabled(), '未确认过保存时要明确知晓未备份数据会丢失');
  await button('取消', dialog).click();
  await page.getByText(/1 场展会.*1 款商品/).waitFor();

  const [download] = await Promise.all([page.waitForEvent('download'), button('导出备份').click()]);
  const file = {
    name: download.suggestedFilename(), mimeType: 'application/octet-stream',
    buffer: await readFile(await download.path())
  };
  await confirm.waitFor();
  await page.reload();
  await pin();
  await confirm.click();
  await confirm.waitFor({ state: 'hidden' });
  await button('使用空白数据').click();
  assert.equal(await checks.count(), 1);
  assert.ok(await restart.isDisabled());
  await checks.check();
  await restart.click();
  await fresh.waitFor();
  await page.reload();
  await fresh.waitFor();
  assert.equal(await page.getByText('春季同人展', { exact: true }).count(), 0);
  console.log('PASS 取消重置不改数据，导出和保存分开确认，清空后重开仍是新账本');

  await prepare('秋季同人展', '秋日刊', '4321');
  await page.getByRole('checkbox', { name: '现金', exact: true }).waitFor();
  await page.getByLabel('按分类筛选').getByRole('option', { name: '新刊' }).waitFor({ state: 'attached' });
  await nav('/staff/backup');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('选择备份文件').click()]);
  await chooser.setFiles({ ...file, buffer: Buffer.from('wrong') });
  await page.getByRole('alert').waitFor();
  assert.equal(await button('确认替换').count(), 0);
  await picker.setInputFiles(file);
  await button('确认替换').waitFor();
  await page.getByText(/「春季同人展」/).waitFor();
  await button('备份本机数据').waitFor();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'doujin-pos:active-slot') throw new DOMException('quota', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await button('确认替换').click();
  await page.getByRole('alert').waitFor();
  await nav('/');
  await current('秋季同人展').waitFor();
  await page.reload();
  await pin('4321');
  await current('秋季同人展').waitFor();
  console.log('PASS 无效备份和存储失败均保留原展会和原密码，重开后仍能使用');

  await nav('/staff/backup');
  // 模拟读取一份很慢的备份时先离开，返回后核对另一份备份。
  const [otherBackup] = await Promise.all([page.waitForEvent('download'), button('导出备份').click()]);
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name !== 'slow.sqlite3') return original.call(this);
      File.prototype.arrayBuffer = original;
      return new Promise(resolve => {
        window.finishSlowRead = async () => resolve(await original.call(this));
      });
    };
  });
  const [slow] = await Promise.all([page.waitForEvent('filechooser'), button('选择备份文件').click()]);
  await slow.setFiles({ ...file, name: 'slow.sqlite3', buffer: await readFile(await otherBackup.path()) });
  await page.waitForFunction(() => !!window.finishSlowRead);
  await nav('/');
  await nav('/staff/backup');
  await restore(file);
  await page.getByText(/「春季同人展」/).waitFor();
  await page.evaluate(() => window.finishSlowRead());
  await button('确认替换').click();
  await pin('4321');
  await page.getByText('后台密码不正确').waitFor();
  await pin();
  await current('春季同人展').waitFor();
  await page.reload();
  await pin();
  await current('春季同人展').waitFor();
  await nav('/staff/products');
  await page.getByText('春日刊', { exact: true }).waitFor();
  assert.equal(await page.getByText('秋日刊', { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS 忽略之前选的慢文件，恢复核对过的展会，重开后只接受该备份的密码并保留商品');
} catch (error) {
  console.error((await page.locator('body').innerText()).slice(0, 520));
  throw error;
} finally {
  await browser.close();
}
