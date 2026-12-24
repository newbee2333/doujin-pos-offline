/**
 * 验证整库「导出 → 全新环境导入」在浏览器里的真实路径。
 *
 * 背景：iOS Safari 按系统 UTI 过滤 file input 的 accept，
 * .sqlite3 / .db / application/x-sqlite3 都没有对应 UTI，文件会被置灰选不中。
 * 所以这里做两件事：
 *   1. 断言导入用的文件输入上没有 accept 属性（回归防线，防止有人再加回去）
 *   2. 走通「导出 → 全新环境导入 → 数据核对」
 *
 * 注意：Playwright 的 setInputFiles 不校验 accept，所以第 1 条是必需的。
 */
import { chromium } from 'playwright';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://127.0.0.1:5178/';
const steps = [];
const ok = (n, d = '') => steps.push(`OK   ${n}${d ? ' — ' + d : ''}`);
const fail = (n, d) => steps.push(`FAIL ${n} — ${d}`);

// 本地默认用系统 Edge（本项目的 Playwright 跳过了浏览器下载）；
// CI 上传 SMOKE_CHANNEL=chromium 走 Playwright 自带浏览器。
const CHANNEL = process.env.SMOKE_CHANNEL ?? 'msedge';
const browser = await chromium.launch({
  ...(CHANNEL ? { channel: CHANNEL } : {}),
  args: ['--no-sandbox']
});

function newCtx() {
  const ctx = browser.newContext();
  return ctx.then(async (c) => {
    c.on('dialog', (d) => d.accept());
    // 强制导出走 blob 下载回退，便于在无头环境捕获文件
    await c.addInitScript(() => {
      delete window.showSaveFilePicker;
      try {
        Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      } catch {}
    });
    return c;
  });
}

async function boot(page) {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '从空白开始', exact: true }).click({ timeout: 45000 });
  await page.getByRole('heading', { name: '从一场展会开始' }).waitFor();
}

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

/** 整页跳转会重置内存会话，每次进后台都要处理 PIN（首次是「设置」、之后是「请输入」）。 */
async function gotoStaff(page, path) {
  await page.goto(BASE + path, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);
  await enterPin(page);
}

try {
  const tmp = await mkdtemp(join(tmpdir(), 'doujin-export-'));
  let exportedPath = null;

  // ── 源环境：建库 → 建展会 → 导出
  const ctxA = await newCtx();
  const pageA = await ctxA.newPage();
  await boot(pageA);
  await gotoStaff(pageA, 'staff/events');
  await pageA.getByRole('button', { name: '新建展会' }).click();
  await pageA.locator('.modal input').first().fill('导入验证展');
  await pageA.locator('.modal').getByRole('button', { name: '创建' }).click();
  await pageA.waitForTimeout(900);
  ok('源环境建库并创建展会');

  await gotoStaff(pageA, 'staff/backup');

  // 一次点击直接选文件。取消后保留导出入口。
  const [chooser] = await Promise.all([
    pageA.waitForEvent('filechooser'),
    pageA.getByRole('button', { name: '选择备份文件', exact: true }).click()
  ]);
  await chooser.setFiles([]);
  const inputs = await pageA.evaluate(() =>
    Array.from(document.querySelectorAll('input[type="file"]')).map((i) => ({
      accept: i.getAttribute('accept'),
      hasAccept: i.hasAttribute('accept')
    }))
  );
  const withAccept = inputs.filter((i) => i.hasAccept);
  if (!inputs.length) fail('accept 检查', '恢复面板里没有找到 file input');
  else if (withAccept.length) fail('accept 属性仍存在', JSON.stringify(withAccept));
  else ok('导入用的 file input 没有 accept 属性', `共 ${inputs.length} 个`);

  const [download] = await Promise.all([
    pageA.waitForEvent('download', { timeout: 25000 }).catch(() => null),
    pageA.getByRole('button', { name: /导出备份/ }).first().click()
  ]);
  if (download) {
    exportedPath = join(tmp, download.suggestedFilename() || 'export.sqlite3');
    await download.saveAs(exportedPath);
    const st = await stat(exportedPath);
    ok('导出文件', `${exportedPath.split(/[/\\]/).pop()} · ${(st.size / 1024).toFixed(0)} KB`);
  } else {
    fail('导出', '未捕获到下载事件');
  }

  // ── 目标环境：全新 context 导入
  if (exportedPath) {
    const ctxB = await newCtx();
    const pageB = await ctxB.newPage();
    await pageB.goto(BASE, { waitUntil: 'networkidle' });
    // 首次启动页上就是导入入口
    await pageB.locator('input[type="file"]').first().setInputFiles(exportedPath);
    await pageB.getByRole('button', { name: '确认恢复', exact: true }).click();
    await pageB.locator('.pin-keys').waitFor();
    await enterPin(pageB);
    await pageB.getByText('导入验证展', { exact: true }).first().waitFor();
    const textB = await pageB.evaluate(() => document.body.innerText);
    if (textB.includes('导入验证展')) ok('全新环境导入成功，展会数据已恢复');
    else if (/这不是 Doujin POS|校验未通过|更高版本/.test(textB)) fail('导入被拒绝', textB.slice(0, 200));
    else fail('导入结果不明确', textB.replace(/\n+/g, ' | ').slice(0, 260));
    // 模拟发布期间数据库组件被缓存成了首页。补齐后必须能断网重开原账本。
    if (await pageB.locator('meta[name="offline-assets"]').count()) {
      await pageB.getByText('离线可用', { exact: true }).first().waitFor();
      await pageB.getByRole('link', { name: '查看离线状态和更新' }).click();
      await pageB.evaluate(async () => {
        const wasm = document.querySelector('meta[name="offline-assets"]').content.split(' ').find(f => f.endsWith('.wasm'));
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          if (!await cache.match(wasm)) continue;
          await cache.put(wasm, new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }));
          window.dispatchEvent(new Event('focus'));
          return;
        }
        throw new Error('找不到离线数据库组件');
      });
      await pageB.getByRole('button', { name: '重新下载离线文件' }).click();
      await pageB.getByRole('button', { name: '检查更新' }).waitFor();
      await ctxB.setOffline(true);
      await pageB.goto(BASE, { waitUntil: 'domcontentloaded' });
      await pageB.locator('.pin-keys').waitFor();
      await enterPin(pageB);
      await pageB.getByText('导入验证展', { exact: true }).first().waitFor();
      ok('识别并补齐下载错误的文件，断网重开仍能看到恢复的展会');
    }
    await ctxB.close();
  }

  await ctxA.close();
} catch (e) {
  fail('执行异常', e.message);
}

console.log(steps.join('\n'));
await browser.close();
process.exit(steps.some((s) => s.startsWith('FAIL')) ? 1 : 0);
