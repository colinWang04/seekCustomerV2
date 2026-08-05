const { chromium } = require('playwright');
const config = require('../config');
const db = require('../database');
const path = require('path');
const fs = require('fs');
const fingerprint = require('./fingerprint');

/**
 * ================================================================
 * 浏览器实例池（按用户隔离）
 * ----------------------------------------------------------------
 * 阶段二改造：由"全局单例 browserContext"升级为"按 userId 的实例池"。
 * - 每个用户一个独立的 browserContext + 独立的 userDataDir，
 *   不同用户的登录态、cookie、localStorage 互不串扰，可真正并发。
 * - userDataDir 按用户隔离：userId=1（默认）沿用旧目录
 *   `data/chrome-user-data-puppeteer`（迁移兼容，老登录态不丢）；
 *   其他用户用 `data/user-profiles/user_{userId}`。
 * - restoreSession 改为只恢复当前用户自己的 puppeteer_accounts，
 *   杜绝跨用户注入登录态。
 * ================================================================
 */

// 实例池：key = `user_${userId}` → { context, page, fingerprint }
const instances = new Map();

/**
 * 实例 key。
 * 兼容策略：userId===1 统一为 `user_1`（忽略 platform）——因为 userId=1 全部复用
 * 旧目录 chrome-user-data-puppeteer，只有一个 context，避免同一目录被多实例争用 lockfile，
 * 与旧版"全局单例"行为完全一致。
 * 其他用户按 `user_{userId}_{platform}` 隔离（多用户并发时各用各的 context + userDataDir）。
 */
function instanceKey(userId, platformFilter) {
  if (userId === 1) return 'user_1';
  return `user_${userId}${platformFilter ? `_${platformFilter}` : ''}`;
}

/** 解析实例（无则返回 null） */
function getInstance(userId, platformFilter) {
  return instances.get(instanceKey(userId, platformFilter)) || null;
}

/**
 * 每个用户/平台独立的 userDataDir。
 * 兼容策略：userId===1（默认用户）一律沿用旧目录 `data/chrome-user-data-puppeteer`，
 * 保证历史登录态（cookies/localStorage/指纹）不丢失；
 * 其他用户（>1）使用 `data/user-profiles/user_{userId}[/platform]` 实现隔离。
 */
function userDataDirFor(userId, platformFilter) {
  const root = path.join(__dirname, '..', '..', 'data');
  if (userId === 1) {
    return path.join(root, 'chrome-user-data-puppeteer');
  }
  const base = path.join(root, 'user-profiles', `user_${userId}`);
  if (!platformFilter) return base;
  return path.join(base, platformFilter);
}

/**
 * 启动指定用户的浏览器上下文
 * @param {number} userId
 * @param {string|null} platformFilter - douyin / xiaohongshu
 */
async function launchBrowser(userId = 1, platformFilter = null) {
  const key = instanceKey(userId, platformFilter);
  const inst = instances.get(key);
  if (inst && inst.context) {
    try {
      const pages = inst.context.pages();
      if (pages && pages.length >= 0) return inst.context;
    } catch (e) {
      instances.delete(key);
    }
  }

  const userDataDir = userDataDirFor(userId, platformFilter);
  fs.mkdirSync(userDataDir, { recursive: true });

  const browserCfg = config.browser || {};
  const headless = browserCfg.headless !== undefined ? browserCfg.headless : !config.isWindows;
  const executablePath = browserCfg.executablePath || undefined;
  const args = [...(browserCfg.args || []), `--window-size=${browserCfg.windowSize || '2200,1300'}`];

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless,
    executablePath,
    chromiumSandbox: !headless,
    args,
    viewport: null,
  });
  instances.set(key, { context, page: null, fingerprint: null });
  console.log(`[browser] Chromium 已启动 user=${userId} platform=${platformFilter || '-'} (headless=${headless}, profile=${userDataDir})`);
  return context;
}

/**
 * 从数据库恢复当前用户的 puppeteer_accounts 会话（cookies + localStorage）并注入页面。
 * 只恢复 userId 自己的账号，避免跨用户注入登录态。
 * @param {import('playwright').Page} page
 * @param {string|null} platformFilter
 * @param {number} userId
 */
async function restoreSession(page, platformFilter = null, userId = 1) {
  try {
    const sql = "SELECT * FROM puppeteer_accounts WHERE status='online' AND user_id=? " +
      (platformFilter ? "AND platform=? " : "") +
      "ORDER BY updated_at DESC";
    const accounts = platformFilter
      ? db.prepare(sql).all(userId, platformFilter)
      : db.prepare(sql).all(userId);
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
          console.warn(`[browser] 注入 cookies 失败 (${acc.platform}, user=${userId}):`, e.message);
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
    if (injected > 0) console.log(`[browser] user=${userId} 已从数据库恢复 ${injected} 项会话数据`);
    await page.goto('about:blank').catch(() => {});
    return injected;
  } catch (e) {
    try { await page.goto('about:blank').catch(() => {}); } catch (e2) {}
    return 0;
  }
}

/**
 * 获取或创建指定用户的主页面
 * @param {string|null} platformFilter - douyin / xiaohongshu
 * @param {number} userId - 所属用户
 */
async function getMainPage(platformFilter = null, userId = 1) {
  const context = await launchBrowser(userId, platformFilter);
  const key = instanceKey(userId, platformFilter);
  const inst = instances.get(key);

  if (inst.page && !inst.page.isClosed()) {
    return inst.page;
  }
  const pages = context.pages();
  let page = pages[0] || await context.newPage();
  // 关闭多余还原标签页
  if (pages.length > 1) {
    for (let i = 1; i < pages.length; i++) {
      try { await pages[i].close(); } catch (e) {}
    }
    console.log(`[browser] user=${userId} 关闭了 ${pages.length - 1} 个多余标签页`);
  }
  inst.page = page;
  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    // 只恢复当前用户自己的登录态
    await restoreSession(page, platformFilter, userId);
    if (inst.fingerprint) {
      await fingerprint.injectFingerprint(page, inst.fingerprint);
    }
  } catch (e) { /* ignore */ }
  return page;
}

/**
 * 关闭指定用户的浏览器上下文（不带 userId 时关闭 userId=1 的，兼容旧调用）
 * @param {number} userId
 */
async function closeBrowser(userId = 1) {
  // 关闭该用户所有平台实例（douyin/xiaohongshu/默认）
  const prefix = `user_${userId}`;
  for (const [key, inst] of [...instances.entries()]) {
    if (key === prefix || key.startsWith(prefix + '_')) {
      if (inst.context) {
        try { await inst.context.close(); } catch (e) {}
        console.log(`[browser] 已关闭 ${key}`);
      }
      instances.delete(key);
    }
  }
}

/**
 * 重置指定用户会话（关闭旧上下文，下次 getMainPage 新建）
 */
async function resetBrowser(userId = 1) {
  await closeBrowser(userId);
  await sleep(300);
}

/**
 * 关闭所有用户的浏览器（优雅退出 / SIGINT 时调用）
 */
async function closeAllBrowsers() {
  const keys = [...instances.keys()];
  for (const key of keys) {
    const inst = instances.get(key);
    if (inst && inst.context) {
      try { await inst.context.close(); } catch (e) {}
    }
    instances.delete(key);
  }
  console.log('[browser] 所有浏览器实例已关闭');
}

async function getCurrentUrl(userId = 1) {
  const page = await getMainPage(null, userId);
  return page.url();
}

function ensureScreenshotDir() {
  if (!fs.existsSync(config.screenshotDir)) {
    fs.mkdirSync(config.screenshotDir, { recursive: true });
  }
}

async function takeScreenshot(name, userId = 1) {
  ensureScreenshotDir();
  const page = await getMainPage(null, userId);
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
    try { await el.focus({ timeout: 3000 }); } catch (e) { try { await el.evaluate(e => e.focus()); } catch (e2) { /* ignore */ } }
    await sleep(randomDelay(300, 600));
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

// ==================== 旧抖音账号体系（accounts 表）兼容 ====================

/** 打开抖音首页（旧登录流程，作用于 userId=1 默认实例） */
async function startLogin(userId = 1) {
  const page = await getMainPage(null, userId);
  try {
    await page.goto(config.douyin.baseUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await sleep(1000);
    await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} });
    await page.context().clearCookies({ domain: 'douyin.com' });
  } catch (e) {}
  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle', timeout: 60000 });
  await sleep(2000);
  return { url: page.url(), message: '请在浏览器中完成抖音扫码/账号登录' };
}

async function checkLogin(userId = 1) {
  const page = await getMainPage(null, userId);
  const cookies = await page.context().cookies();
  const sessionCookie = cookies.find(c => c.name.includes('sessionid') || c.name === 'passport_csrf_token');
  if (sessionCookie) {
    let nickname = '抖音用户';
    try { nickname = await page.evaluate(() => document.querySelector('.user-info .nickname, .user-name')?.textContent?.trim() || '抖音用户'); } catch (e) {}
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

async function restoreSessionLegacy(userId = 1) {
  const account = db.prepare('SELECT * FROM accounts WHERE user_id=? AND status=? LIMIT 1').get(userId, 'online');
  if (!account) return false;
  const page = await getMainPage(null, userId);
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
  closeAllBrowsers,
  getCurrentUrl,
  takeScreenshot,
  randomDelay,
  sleep,
  humanType,
  humanMouseMove,
  humanClick,
  startLogin,
  checkLogin,
  restoreSession: restoreSessionLegacy,
  // 兼容：返回某用户的 context（不带参默认 userId=1 的默认实例）
  getContext: (userId = 1) => {
    const inst = getInstance(userId, null);
    return inst ? inst.context : null;
  },
  getCurrentPage: (userId = 1) => {
    const inst = getInstance(userId, null);
    return inst ? inst.page : null;
  },
  setActiveFingerprint: (fp, userId = 1) => {
    const key = instanceKey(userId, null);
    let inst = instances.get(key);
    if (!inst) { inst = { context: null, page: null, fingerprint: null }; instances.set(key, inst); }
    inst.fingerprint = fp;
  },
  getActiveFingerprint: (userId = 1) => {
    const inst = getInstance(userId, null);
    return inst ? inst.fingerprint : null;
  },
  getInstances: () => instances,
  instanceKey,
  // 暴露用户/平台的 userDataDir 路径，供退出登录时彻底清除磁盘 profile
  getUserDataDir: userDataDirFor,
};
