const { chromium } = require('playwright');
const config = require('../config');
const db = require('../database');
const path = require('path');
const fs = require('fs');
const fingerprint = require('./fingerprint');

let browserContext = null;
let currentPage = null;
let activeFingerprint = null;

/**
 * 启动浏览器上下文（使用 executablePath 直连 Chrome 150）
 */
async function launchBrowser() {
  if (browserContext) {
    try {
      const pages = browserContext.pages();
      if (pages && pages.length >= 0) return;
    } catch (e) {
      browserContext = null;
    }
  }
  // 与 puppeteerBrowser 共享 userDataDir，确保抓取用的登录态 cookies + localStorage
  // 在评论等场景能复用。注意：同一 userDataDir 不能同时被两个 Chrome 实例占用，
  // 所以 interactor.js 评论前后会主动关闭/释放 Puppeteer 进程。
  const userDataDir = path.join(__dirname, '..', '..', 'data', 'chrome-user-data-puppeteer');
  // 确保 userDataDir 存在
  fs.mkdirSync(userDataDir, { recursive: true });
  browserContext = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    chromiumSandbox: true,
    args: [
      '--window-size=2200,1300',
      '--no-first-run',
      '--no-default-browser-check',
    ],
    viewport: null,
  });
  console.log('[browser] Chrome 150 已启动');
}

/**
 * 从数据库恢复 puppeteer_accounts 表中已保存的完整会话（cookies + localStorage）并注入 Playwright 页面。
 * 抖音/小红书登录态部分存于 localStorage（origin 隔离），需先导航到对应 origin 才能写入。
 * platformFilter 存在时只恢复该平台，避免先跳到其他平台（如小红书流程避免跳抖音）。
 */
async function restoreSession(page, platformFilter = null) {
  try {
    const sql = "SELECT * FROM puppeteer_accounts WHERE status='online' " +
      (platformFilter ? "AND platform=? " : "") +
      "ORDER BY updated_at DESC";
    const accounts = platformFilter
      ? db.prepare(sql).all(platformFilter)
      : db.prepare(sql).all();
    let injected = 0;
    for (const acc of accounts) {
      // 1) 注入 cookies
      let cookies = [];
      try { cookies = JSON.parse(acc.cookies || '[]'); } catch (e) {}
      if (Array.isArray(cookies) && cookies.length > 0) {
        try {
          await page.context().addCookies(cookies.map(c => ({
            name: c.name,
            value: c.value || '',
            domain: c.domain,
            path: c.path || '/',
            expires: typeof c.expires === 'number' ? c.expires : -1,
            httpOnly: !!c.httpOnly,
            secure: !!c.secure,
            sameSite: ['Strict', 'Lax', 'None'].includes(c.sameSite) ? c.sameSite : 'Lax',
          })));
          injected += cookies.length;
        } catch (e) {
          console.warn(`[browser] 注入 cookies 失败 (${acc.platform}):`, e.message);
        }
      }
      // 2) 注入 localStorage（按 origin）
      let lsMap = {};
      try { lsMap = JSON.parse(acc.local_storage || '{}'); } catch (e) {}
      for (const [origin, kv] of Object.entries(lsMap || {})) {
        if (!kv || typeof kv !== 'object' || Object.keys(kv).length === 0) continue;
        try {
          await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await sleep(400);
          await page.evaluate((data) => {
            for (const [k, v] of Object.entries(data)) {
              try { localStorage.setItem(k, v); } catch (e) {}
            }
          }, kv).catch(() => {});
          injected += Object.keys(kv).length;
        } catch (e) { /* 忽略单个 origin 失败 */ }
      }
    }
    if (injected > 0) console.log(`[browser] 已从数据库恢复 ${injected} 项会话数据 (cookies + localStorage)`);
    await page.goto('about:blank').catch(() => {});
    return injected;
  } catch (e) {
    try { await page.goto('about:blank').catch(() => {}); } catch (e2) {}
    return 0;
  }
}

/**
 * 获取或创建主页面
 * @param {string|null} platformFilter - 可选，只恢复指定平台会话（douyin / xiaohongshu）
 */
async function getMainPage(platformFilter = null) {
  await launchBrowser();
  if (currentPage && !currentPage.isClosed()) {
    return currentPage;
  }
  const pages = browserContext.pages();
  // 使用第一个页面（测试确认 about:blank 也能正常 goto）
  currentPage = pages[0] || await browserContext.newPage();
  // 关闭多余还原标签页
  if (pages.length > 1) {
    for (let i = 1; i < pages.length; i++) {
      try { await pages[i].close(); } catch(e) {}
    }
    console.log(`[browser] 关闭了 ${pages.length - 1} 个多余标签页`);
  }
  try {
    await currentPage.setViewportSize({ width: 1920, height: 1080 });
    // 从数据库恢复已保存登录态（cookies + localStorage），使 Playwright 复用 Puppeteer/Playwright 存的会话
    await restoreSession(currentPage, platformFilter);
    if (activeFingerprint) {
      await fingerprint.injectFingerprint(currentPage, activeFingerprint);
    }
  } catch (e) { /* ignore */ }
  return currentPage;
}

/**
 * 关闭浏览器上下文
 */
async function closeBrowser() {
  if (browserContext) {
    try { await browserContext.close(); } catch (e) {}
    browserContext = null;
    currentPage = null;
    console.log('[browser] 浏览器已关闭');
  }
}

/**
 * 重置浏览器会话（关闭旧上下文，下次 getMainPage 会新建）
 * interactor.js 在每次评论/回复前调用，避免抖音反爬标记
 */
async function resetBrowser() {
  await closeBrowser();
  await sleep(300);
}

async function getCurrentUrl() {
  const page = await getMainPage();
  return page.url();
}

function ensureScreenshotDir() {
  if (!fs.existsSync(config.screenshotDir)) {
    fs.mkdirSync(config.screenshotDir, { recursive: true });
  }
}

async function takeScreenshot(name) {
  ensureScreenshotDir();
  const page = await getMainPage();
  const filePath = path.join(config.screenshotDir, `${name}_${Date.now()}.png`);
  await page.screenshot({ path: filePath, fullPage: false });
  return filePath;
}

function randomDelay(min = config.delays?.min || 500, max = config.delays?.max || 2000) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function humanType(page, target, text) {
  if (target) {
    let el;
    if (typeof target === 'string') {
      el = await page.$(target);
      if (!el) throw new Error(`未找到元素: ${target}`);
    } else {
      el = target;
    }
    // 先用 focus 聚焦（不用 click 避免被遮挡时 30s 超时），contenteditable/input/textarea 均可
    try { await el.focus({ timeout: 3000 }); } catch (e) { try { await el.evaluate(e => e.focus()); } catch (e2) { /* ignore */ } }
    await sleep(randomDelay(300, 600));
    // 用 page.keyboard 逐字输入（Playwright 的 ElementHandle 没有 .type，Puppeteer 才有）
    for (const char of text) {
      await page.keyboard.type(char, { delay: randomDelay(50, 150) });
    }
  } else {
    for (const char of text) {
      await page.keyboard.type(char, { delay: randomDelay(60, 160) });
    }
  }
}

async function humanMouseMove(page, targetX, targetY, opts = {}) {
  const steps = opts.steps || 30;
  const duration = opts.duration || 400;
  const jitter = 3;
  let startX = 600, startY = 400;
  try {
    const vp = page.viewportSize();
    if (vp) { startX = vp.width / 2; startY = vp.height / 2; }
  } catch (e) {}
  const cpX = startX + (targetX - startX) * (0.2 + Math.random() * 0.6);
  const cpY = startY + (targetY - startY) * (0.1 + Math.random() * 0.3);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * startX + 2 * u * t * cpX + t * t * targetX + (Math.random() - 0.5) * jitter;
    const y = u * u * startY + 2 * u * t * cpY + t * t * targetY + (Math.random() - 0.5) * jitter;
    await page.mouse.move(Math.round(x), Math.round(y));
    await new Promise(r => setTimeout(r, duration / steps));
  }
}

async function humanClick(page, boundingBox) {
  if (!boundingBox) return;
  const cx = boundingBox.x + boundingBox.width / 2;
  const cy = boundingBox.y + boundingBox.height / 2;
  const nearX = cx + (Math.random() - 0.5) * 30;
  const nearY = cy + (Math.random() - 0.5) * 20;
  await page.mouse.move(nearX, nearY);
  await new Promise(r => setTimeout(r, 80 + Math.random() * 200));
  await humanMouseMove(page, cx, cy, { steps: 15, duration: 200 });
  await new Promise(r => setTimeout(r, 50 + Math.random() * 100));
  await page.mouse.click(cx, cy);
}

// 保留旧 API 兼容
async function startLogin() {
  const page = await getMainPage();
  try {
    await page.goto(config.douyin.baseUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await sleep(1000);
    await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch(e) {} });
    await page.context().clearCookies({ domain: 'douyin.com' });
  } catch(e) {}
  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle', timeout: 60000 });
  await sleep(2000);
  return { url: page.url(), message: '请在浏览器中完成抖音扫码/账号登录' };
}

async function checkLogin(userId = 1) {
  const page = await getMainPage();
  const cookies = await page.context().cookies();
  const sessionCookie = cookies.find(c => c.name.includes('sessionid') || c.name === 'passport_csrf_token');
  if (sessionCookie) {
    let nickname = '抖音用户';
    try { nickname = await page.evaluate(() => document.querySelector('.user-info .nickname, .user-name')?.textContent?.trim() || '抖音用户'); } catch(e) {}
    const existing = db.prepare('SELECT id FROM accounts WHERE user_id = ? LIMIT 1').get(userId);
    if (existing) {
      db.prepare("UPDATE accounts SET nickname=?, cookies=?, status=?, updated_at=datetime('now','localtime') WHERE id=?").run(nickname, JSON.stringify(cookies), 'online', existing.id);
    } else {
      db.prepare('INSERT INTO accounts (user_id, nickname, cookies, status) VALUES (?, ?, ?, ?)').run(userId, nickname, JSON.stringify(cookies), 'online');
    }
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?, ?, ?, ?, ?)').run(userId, 'login', '抖音', `登录成功: ${nickname}`, 'success');
    return { loggedIn: true, nickname };
  }
  return { loggedIn: false };
}

async function restoreSession(userId = 1) {
  const account = db.prepare('SELECT * FROM accounts WHERE user_id=? AND status=? LIMIT 1').get(userId, 'online');
  if (!account) return false;
  const page = await getMainPage();
  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle', timeout: 30000 });
  const cookies = JSON.parse(account.cookies);
  await page.context().addCookies(cookies);
  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle', timeout: 30000 });
  await sleep(2000);
  return (await checkLogin(userId)).loggedIn;
}

module.exports = {
  launchBrowser,
  getMainPage,
  closeBrowser,
  resetBrowser,
  getCurrentUrl,
  takeScreenshot,
  randomDelay,
  sleep,
  humanType,
  humanMouseMove,
  humanClick,
  startLogin,
  checkLogin,
  restoreSession,
  getCurrentPage: () => currentPage,
  setActiveFingerprint: (fp) => { activeFingerprint = fp; },
  getActiveFingerprint: () => activeFingerprint,
  getContext: () => browserContext,
};
