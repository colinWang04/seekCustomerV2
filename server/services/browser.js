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
  const userDataDir = path.join(__dirname, '..', '..', 'data', 'chrome-user-data');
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
 * 获取或创建主页面
 */
async function getMainPage() {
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
    await el.click({ delay: randomDelay(100, 300) });
    await sleep(randomDelay(300, 600));
    for (const char of text) {
      await el.type(char, { delay: randomDelay(50, 150) });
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
  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(2000);
  return { url: page.url(), message: '请在浏览器中完成抖音扫码/账号登录' };
}

async function checkLogin() {
  const page = await getMainPage();
  const cookies = await page.context().cookies();
  const sessionCookie = cookies.find(c => c.name.includes('sessionid') || c.name === 'passport_csrf_token');
  if (sessionCookie) {
    let nickname = '抖音用户';
    try { nickname = await page.evaluate(() => document.querySelector('.user-info .nickname, .user-name')?.textContent?.trim() || '抖音用户'); } catch(e) {}
    const existing = db.prepare('SELECT id FROM accounts LIMIT 1').get();
    if (existing) {
      db.prepare("UPDATE accounts SET nickname=?, cookies=?, status=?, updated_at=datetime('now','localtime') WHERE id=?").run(nickname, JSON.stringify(cookies), 'online', existing.id);
    } else {
      db.prepare('INSERT INTO accounts (nickname, cookies, status) VALUES (?, ?, ?)').run(nickname, JSON.stringify(cookies), 'online');
    }
    db.prepare('INSERT INTO operation_logs (type, target, content, status) VALUES (?, ?, ?, ?)').run('login', '抖音', `登录成功: ${nickname}`, 'success');
    return { loggedIn: true, nickname };
  }
  return { loggedIn: false };
}

async function restoreSession() {
  const account = db.prepare('SELECT * FROM accounts WHERE status=? LIMIT 1').get('online');
  if (!account) return false;
  const page = await getMainPage();
  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle2', timeout: 30000 });
  const cookies = JSON.parse(account.cookies);
  await page.context().addCookies(cookies);
  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle2', timeout: 30000 });
  await sleep(2000);
  return (await checkLogin()).loggedIn;
}

module.exports = {
  launchBrowser,
  getMainPage,
  closeBrowser,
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
