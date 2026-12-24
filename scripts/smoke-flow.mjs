/**
 * 端到端冒烟：建库 → 建展会 → 建商品 → 配价格库存 → 开场 → 顾客下单 → 摊主确认收款 → 核对库存。
 * 用 playwright 驱动系统 Edge，验证浏览器内 SQLite WASM / OPFS 路径与业务链路。
 */
import { chromium } from 'playwright';

const BASE = process.env.SMOKE_BASE ?? 'http://127.0.0.1:5178/';
const errors = [];
const steps = [];
function ok(name, detail = '') {
  steps.push(`OK   ${name}${detail ? ' — ' + detail : ''}`);
}
function fail(name, detail) {
  steps.push(`FAIL ${name} — ${detail}`);
}

// 本地默认用系统 Edge（本项目的 Playwright 跳过了浏览器下载）；
// CI 上传 SMOKE_CHANNEL=chromium 走 Playwright 自带浏览器。
const CHANNEL = process.env.SMOKE_CHANNEL ?? 'msedge';
const browser = await chromium.launch({
  ...(CHANNEL ? { channel: CHANNEL } : {}),
  args: ['--no-sandbox']
});
const ctx = await browser.newContext({ colorScheme: process.env.SMOKE_COLOR_SCHEME === 'dark' ? 'dark' : 'light' });
ctx.on('dialog', (d) => d.accept());
// Opt-in layout simulation; this does not emulate iPadOS compositing.
if (process.env.SMOKE_STANDALONE === '1') {
  await ctx.addInitScript(() => {
    const supports = CSS.supports.bind(CSS);
    CSS.supports = (...args) => args[0] === '-webkit-touch-callout' ? true : supports(...args);
    Object.defineProperty(navigator, 'standalone', { value: true });
  });
}
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text()}`);
});

/**
 * 输 PIN 进后台。
 *
 * 2026-09-16 起首次是「设 PIN → 再确认一遍」，键盘也换成了
 * `.pin-keys .pin-digit` / `.pin-actions button.primary`。
 * 旧写法（button 文本 / getByRole 确认）一个键都点不到，于是永远停在 PIN 页 ——
 * 后面就报「找不到『新建展会』」，看着像 CI 坏了。
 * 这里循环到键盘消失为止，两种情形（首次设置 / 之后解锁）都覆盖。
 */
async function enterPin(page) {
  for (let i = 0; i < 3; i++) {
    if (!(await page.locator('.pin-keys .pin-digit').count())) break;
    for (const d of ['1', '2', '3', '4']) {
      await page.click(`.pin-keys .pin-digit:text-is("${d}")`);
    }
    await page.click('.pin-actions button.primary');
    await page.waitForTimeout(800);
  }
}

async function boot() {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '从空白开始', exact: true }).click({ timeout: 45000 });
  await page.getByRole('heading', { name: '从一场展会开始' }).waitFor();
  // 首次进后台需要设置 PIN
  await page.goto(`${BASE}staff/events`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  await enterPin(page);
}

/** 整页跳转会重置内存会话，需要重新解锁后台。 */
async function gotoStaff(path) {
  await page.goto(BASE + path, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  await enterPin(page);
}

try {
  await boot();
  ok('建库并进入后台');

  // 新建展会
  await page.getByRole('button', { name: '新建展会' }).click();
  await page.locator('.modal input').first().fill('冒烟测试展');
  await page.locator('.modal').getByRole('button', { name: '创建' }).click();
  await page.waitForTimeout(800);
  if (await page.getByText('冒烟测试展').count()) ok('创建展会');
  else fail('创建展会', await page.evaluate(() => document.body.innerText.slice(0, 200)));

  // 新建商品
  await gotoStaff('staff/products');
  await page.getByRole('button', { name: '新增商品' }).click();
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('冒烟本');
  await page.getByRole('dialog').getByLabel('默认价格', { exact: true }).fill('25.00');
  await page.locator('.modal').getByRole('button', { name: '创建' }).click();
  await page.waitForTimeout(800);
  if (await page.getByText('冒烟本').count()) ok('创建商品');
  else fail('创建商品', await page.evaluate(() => document.body.innerText.slice(0, 200)));

  // 展会配置：加入本场、设价格、设初始库存
  await gotoStaff('staff/events');
  await page.getByRole('button', { name: '全部加入本场', exact: true }).click();
  await page.waitForTimeout(900);

  const priceInput = page.locator('table input[type="text"]').first();
  await priceInput.fill('25.00');
  await priceInput.blur();
  await page.waitForTimeout(400);

  const stockInput = page.locator('table input[type="number"]').first();
  await stockInput.fill('10');
  await stockInput.blur();
  await page.waitForTimeout(700);

  // 启用本场现金收款和密码确认
  await page.getByRole('checkbox', { name: '现金', exact: true }).check();
  await page.getByRole('checkbox', { name: '现金收款时验证密码' }).check();

  await page.getByRole('button', { name: '检查开场条件' }).click();
  await page.waitForTimeout(700);
  const readyText = await page.evaluate(() => document.body.innerText);
  if (readyText.includes('满足开场条件')) ok('开场条件满足');
  else fail('开场条件', readyText.match(/.{0,80}不满足|未设置|没有.{0,20}/)?.[0] ?? '未知');

  const openBtn = page.getByRole('button', { name: '开场', exact: true });
  if (await openBtn.count()) {
    await openBtn.click();
    await page.waitForTimeout(900);
  }
  if ((await page.evaluate(() => document.body.innerText)).includes('营业中')) ok('展会开场');
  else fail('展会开场', '状态未变为营业中');

  // ── 顾客路径：游客菜单 → 购物车 → 结算 → 提交订单 → 订单页正常渲染 → 待付款收款 → 核对库存
  await page.goto(BASE + 'kiosk', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  const addBtn = page.locator('.add-btn').first();
  if (await addBtn.count()) {
    await addBtn.click();
    await page.waitForTimeout(400);
    const cart = page.getByRole('button', { name: '查看购物车' });
    if (await cart.isVisible()) await cart.click();
    await page.getByRole('button', { name: '现金', exact: true }).click();
    await page.getByRole('button', { name: /提交订单/ }).click();
    await page.waitForTimeout(1800);
    const orderText = await page.evaluate(() => (document.body.innerText || '').trim());
    if (page.url().includes('/kiosk/order/') && orderText.length > 0) {
      ok('游客提交订单 → 订单页正常渲染', '订单 ' + page.url().split('/').pop());
    } else {
      fail('游客提交订单', 'URL=' + page.url() + ' 文本=' + orderText.slice(0, 120));
    }
  } else {
    fail('游客下单', '菜单上没有可用的加入按钮');
  }

  // 测试商品售价 25 元，顾客递来 30 元。
  await gotoStaff('staff/pending');
  const cashInput = page.getByLabel('实收金额', { exact: true });
  const confirm = page.getByRole('button', { name: '确认已收款', exact: true });
  await cashInput.waitFor();
  if ((await cashInput.inputValue()) !== '' || !(await confirm.isDisabled())) throw new Error('未填实收时不应允许收款');
  await cashInput.fill('20.00');
  await page.getByRole('status').filter({ hasText: /还差.*¥5(?:\.00)?(?![\d.])/ }).waitFor();
  if (!await confirm.isDisabled()) throw new Error('收款不足时仍可确认');
  await page.getByRole('button', { name: '¥30', exact: true }).click();
  await page.getByRole('status').filter({ hasText: /应找零.*¥5(?:\.00)?(?![\d.])/ }).waitFor();
  await confirm.click();
  await confirm.waitFor({ state: 'hidden' });
  await page.getByText('应找零', { exact: true }).waitFor();
  await page.getByRole('button', { name: '已交货，完成' }).click();
  await page.getByRole('heading', { name: '没有待付款的订单' }).waitFor();
  ok('收款不足时禁止确认，实收 30 元找零 5 元，确认后移出待付款');

  // 核对库存（10 - 1 = 9）
  await gotoStaff('staff/inventory');
  const invText = await page.evaluate(() => document.body.innerText);
  const m = invText.match(/冒烟本[\s\S]{0,120}?(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
  if (m) {
    const [, initial, physical, reserved, available] = m;
    if (physical === '9' && reserved === '0' && available === '9') ok('库存扣减正确', `初始 ${initial} 实际 ${physical} 预留 ${reserved} 可用 ${available}`);
    else fail('库存扣减', `初始 ${initial} 实际 ${physical} 预留 ${reserved} 可用 ${available}`);
  } else {
    fail('库存扣减', invText.slice(0, 300));
  }

  await gotoStaff('staff/events');
  const closeBtn = page.getByRole('button', { name: '收摊', exact: true });
  if (await closeBtn.count()) {
    await closeBtn.click();
    await page.getByRole('button', { name: '确认收摊', exact: true }).click();
    await page.waitForTimeout(1000);
  }
  if ((await page.evaluate(() => document.body.innerText)).includes('已收摊')) ok('收摊成功');
  else fail('收摊', '状态未变为已收摊');

  await gotoStaff('');
  const homeText = await page.evaluate(() => document.body.innerText);
  if (!homeText.includes('立即导出') && await page.locator('.backup-reminder').count() === 0) ok('首页不显示备份提醒');
  else fail('首页备份提醒', homeText.slice(0, 200));
  await gotoStaff('staff/backup');
  if (await page.locator('.backup-reminder').count() === 1 && await page.getByRole('button', { name: '导出备份', exact: true }).count()) ok('备份页集中提醒保存数据库');
  else fail('备份页保存提醒', (await page.locator('body').innerText()).slice(0, 300));

  // 回到库存页再验证刷新（首页不列商品名）
  await gotoStaff('staff/inventory');

  // 刷新后数据仍在（持久化）
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  if (await page.getByText('请输入后台密码').count()) {
    for (const d of ['1', '2', '3', '4']) {
      await page.locator('button', { hasText: new RegExp(`^${d}$`) }).first().click();
    }
    await page.getByRole('button', { name: '确认' }).first().click();
    await page.waitForTimeout(900);
  }
  const reloaded = await page.evaluate(() => document.body.innerText);
  if (reloaded.includes('冒烟本')) ok('刷新后数据保留');
  else fail('刷新后数据保留', reloaded.slice(0, 200));

  if (process.env.SMOKE_REPORT_EXPORT === '1') {
    await gotoStaff('staff/reports');
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await ctx.setOffline(true);
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出 Excel 营业报表', exact: true }).click();
    const download = await downloadPromise;
    const { default: ExcelJS } = await import('exceljs');
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(await download.path());
    if (book.worksheets.length !== 8 || book.worksheets[0].name !== '营业总览') throw new Error('Excel 工作表不完整');
    if (book.worksheets[0].getCell('A6').value !== 25) throw new Error('找零后的销售额应为 25 元');
    if (book.worksheets.some(sheet => sheet.views.some(view => view.state !== 'normal' || view.xSplit || view.ySplit))) {
      throw new Error('Excel 仍存在冻结窗格分隔线');
    }
    // 库存表第 4 列是「在场状态」—— 这一列靠 SQL 的 EXISTS 算出来，
    // 单元测试走的是内存库，这里再确认一次真实下载的文件里也有。
    if (String(book.getWorksheet('库存')?.getCell('D5').value) !== '在场状态') {
      throw new Error('库存表缺少「在场状态」列');
    }
    ok('断网后首次导出 Excel，8 张工作表可读取', download.suggestedFilename());
    await page.getByText('按表导出 CSV', { exact: true }).click();
    const csvPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出所选 CSV' }).click();
    const csv = await csvPromise;
    if (!csv.suggestedFilename().endsWith('.csv')) throw new Error('CSV 下载失败');
    ok('原始 CSV 离线导出保留');
    await ctx.setOffline(false);
  }
} catch (e) {
  fail('执行异常', e.message);
}

console.log(steps.join('\n'));
console.log('\n=== 控制台错误 ===');
console.log(errors.length ? errors.join('\n') : '（无）');

await browser.close();
process.exit(steps.some((s) => s.startsWith('FAIL')) || errors.length ? 1 : 0);
