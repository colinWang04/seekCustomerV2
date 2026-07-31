/**
 * pwAccount.js —— 抖音/小红书「登录 / 退出 / 状态」Playwright 实现
 *
 * 说明：
 * - 底层浏览器使用 browser.js（Playwright + 系统 Chrome 150），与抓取/评论同框架
 * - 登录态仍持久化到 puppeteer_accounts 表（cookies + localStorage），
 *   以便 Puppeteer 抓取流程通过 restoreSession 从数据库复用登录态
 * - 登录/退出操作结束后会 closeBrowser 释放共享 userDataDir，避免占用 lockfile
 *   阻塞 Puppeteer 抓取（同一 userDataDir 不能被两个 Chrome 实例同时占用）
 */
const db = require('../database');
const browserService = require('./browser');

const lastLsCollect = { douyin: 0, xiaohongshu: 0 };

/* ====================== 会话判断（与 puppeteerBrowser 一致） ====================== */

/** 判断抖音登录态（多种 session/uid cookie 名称） */
function hasDouyinSession(cookies) {
  if (!cookies || cookies.length === 0) return false;
  return cookies.some(c =>
    c.name === 'sessionid' || c.name === 'passport_csrf_token' || c.name === 'uid_tt' ||
    c.name.startsWith('sessionid') ||
    c.name === 'sid' || c.name === 'ttwid' ||
    (c.value && c.domain && /(douyin|creator\.douyin|snssdk|bytedance|byteic|ixigua|amemv)/i.test(c.domain))
  );
}

/** 判断小红书登录态 */
function hasXiaohongshuSession(cookies) {
  if (!cookies || cookies.length === 0) return false;
  return cookies.some(c =>
    c.name === 'a1' || c.name === 'web_session' || c.name === 'webId' ||
    c.name === 'customer-sso-sid' || c.name === 'access-token' ||
    (c.value && c.domain && /(xiaohongshu|xhscdn|xhs-cdn|xhslink)/i.test(c.domain))
  );
}

/* ====================== 浏览器辅助 ====================== */

/** Playwright 显式取指定域名 cookies（context.cookies 收数组） */
async function getCookies(page, urls) {
  try {
    return await page.context().cookies(urls);
  } catch (e) {
    try { return await page.context().cookies(); } catch (e2) { return []; }
  }
}

/** 清除指定域名（子串匹配）的 cookies */
async function clearCookiesForDomains(context, domains) {
  try {
    const all = await context.cookies();
    const targets = all.filter(c => domains.some(d => c.domain && c.domain.includes(d)));
    if (targets.length > 0) {
      await context.clearCookies({ name: targets.map(c => c.name) });
    }
  } catch (e) { /* ignore */ }
}

/** 收集指定 origin 的 localStorage（登录态部分存于 localStorage） */
async function collectLocalStorage(page, urls) {
  const result = {};
  for (const url of urls) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await browserService.sleep(800);
      const data = await page.evaluate(() => {
        const d = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k) d[k] = localStorage.getItem(k);
        }
        return d;
      }).catch(() => ({}));
      if (Object.keys(data).length > 0) result[url] = data;
    } catch (e) { /* 忽略单个 origin 收集失败 */ }
  }
  return result;
}

/** 节流版 localStorage 收集：60 秒内每平台只收集一次 */
async function maybeCollectLocalStorage(page, platform, urls) {
  const now = Date.now();
  if (now - (lastLsCollect[platform] || 0) < 60000) return null;
  lastLsCollect[platform] = now;
  try {
    return await collectLocalStorage(page, urls);
  } catch (e) {
    return null;
  }
}

/* ====================== 数据库（复用 puppeteer_accounts 表） ====================== */

function savePuppeteerAccount(platform, nickname, cookies, userId = 1, localStorageMap = {}) {
  try {
    const lsJson = typeof localStorageMap === 'string' ? localStorageMap : JSON.stringify(localStorageMap || {});
    const existing = db.prepare('SELECT id FROM puppeteer_accounts WHERE user_id = ? AND platform = ? AND status = ?').get(userId, platform, 'online');
    if (existing) {
      db.prepare("UPDATE puppeteer_accounts SET nickname=?, cookies=?, local_storage=?, status='online', updated_at=datetime('now','localtime') WHERE id=?")
        .run(nickname, JSON.stringify(cookies), lsJson, existing.id);
    } else {
      db.prepare("INSERT INTO puppeteer_accounts (user_id, platform, nickname, cookies, local_storage, status) VALUES (?, ?, ?, ?, ?, 'online')")
        .run(userId, platform, nickname, JSON.stringify(cookies), lsJson);
    }
  } catch (e) {
    console.error('[pwAccount] 保存账号失败:', e.message);
  }
}

function getPuppeteerAccount(platform, userId) {
  try {
    if (userId) {
      return db.prepare("SELECT * FROM puppeteer_accounts WHERE user_id = ? AND platform = ? AND status = 'online' ORDER BY updated_at DESC LIMIT 1").get(userId, platform) || null;
    }
    return db.prepare("SELECT * FROM puppeteer_accounts WHERE platform = ? AND status = 'online' ORDER BY updated_at DESC LIMIT 1").get(platform) || null;
  } catch (e) {
    return null;
  }
}

/* ====================== 抖音 ====================== */

const DOUYIN_DOMAINS = [
  'https://www.douyin.com',
  'https://creator.douyin.com',
  'https://www.snssdk.com',
  'https://www.bytedance.com',
  'https://www.ixigua.com',
];

/** 抖音登录（Playwright）：已登录则保存会话，未登录则打开登录页等待扫码 */
async function pwDouyinLogin(userId = 1) {
  try {
    const page = await browserService.getMainPage();
    const cookies = await getCookies(page, DOUYIN_DOMAINS);
    if (hasDouyinSession(cookies)) {
      await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await browserService.sleep(2000);
      let nickname = '抖音用户';
      try {
        nickname = await page.evaluate(() => document.querySelector('.user-info .nickname, .user-name')?.textContent?.trim() || '抖音用户');
      } catch (e) {}
      const ls = await maybeCollectLocalStorage(page, 'douyin', ['https://www.douyin.com', 'https://creator.douyin.com']).catch(() => null);
      if (ls) savePuppeteerAccount('douyin', nickname, cookies, userId, ls);
      else savePuppeteerAccount('douyin', nickname, cookies, userId);
      await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      return { loggedIn: true, message: '抖音已在登录状态', nickname };
    }

    // 清除旧会话，打开抖音首页让用户扫码
    try { await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} }); } catch (e) {}
    await clearCookiesForDomains(page.context(), ['douyin']);
    await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await browserService.sleep(2000);
    // 注意：登录是"打开浏览器→用户手动扫码"，必须保持窗口打开等待扫码，绝不能 closeBrowser！
    return { loggedIn: false, message: '请在浏览器窗口中完成抖音登录（扫码或账号密码）' };
  } catch (e) {
    console.error('[pwAccount] 抖音登录失败:', e.message);
    return { loggedIn: false, message: '登录失败: ' + e.message };
  }
}

/** 抖音登录状态（浏览器运行则实时查 cookies，否则查数据库缓存） */
async function pwDouyinStatus(userId = 1) {
  try {
    const context = browserService.getContext();
    if (context) {
      try {
        const pages = context.pages();
        if (pages && pages.length > 0) {
          const page = pages[0];
          const cookies = await getCookies(page, DOUYIN_DOMAINS);
          if (hasDouyinSession(cookies)) {
            let nickname = '抖音用户';
            try {
              nickname = await page.evaluate(() => document.querySelector('.user-info .nickname, .user-name')?.textContent?.trim() || '抖音用户');
            } catch (e) {}
            const ls = await maybeCollectLocalStorage(page, 'douyin', ['https://www.douyin.com', 'https://creator.douyin.com']).catch(() => null);
            if (ls) savePuppeteerAccount('douyin', nickname, cookies, userId, ls);
            else savePuppeteerAccount('douyin', nickname, cookies, userId);
            return { loggedIn: true, nickname };
          }
        }
      } catch (e) { /* ignore */ }
    }
    let saved = getPuppeteerAccount('douyin', userId);
    if (!saved) saved = getPuppeteerAccount('douyin');
    if (saved) return { loggedIn: true, nickname: saved.nickname, fromCache: true };
    return { loggedIn: false };
  } catch (e) {
    return { loggedIn: false };
  }
}

/** 抖音退出登录 */
async function pwDouyinLogout(userId = 1) {
  try {
    db.prepare("UPDATE puppeteer_accounts SET status='offline', cookies='', updated_at=datetime('now','localtime') WHERE user_id=? AND platform='douyin' AND status='online'").run(userId);
    db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?,?,?,?,?)").run(userId, 'logout', '抖音(Playwright)', '已退出登录', 'success');
    await browserService.resetBrowser();
    const page = await browserService.getMainPage();
    await clearCookiesForDomains(page.context(), ['douyin', 'snssdk', 'bytedance', 'ixigua']);
    await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    return { success: true, message: '抖音(Playwright)已退出登录' };
  } catch (e) {
    return { success: false, message: e.message };
  } finally {
    await browserService.closeBrowser().catch(() => {});
  }
}

/* ====================== 小红书 ====================== */

const XHS_DOMAINS = [
  'https://www.xiaohongshu.com',
  'https://www.xhscdn.com',
];

/** 小红书登录（Playwright） */
async function pwXiaohongshuLogin(userId = 1) {
  try {
    const page = await browserService.getMainPage();
    const cookies = await getCookies(page, XHS_DOMAINS);
    if (hasXiaohongshuSession(cookies)) {
      await page.goto('https://www.xiaohongshu.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await browserService.sleep(2000);
      let nickname = '小红书用户';
      try {
        nickname = await page.evaluate(() => {
          const el = document.querySelector('.user-name, .nickname, .avatar-name, [class*="nickname"]');
          return el?.textContent?.trim() || '小红书用户';
        });
      } catch (e) {}
      const ls = await maybeCollectLocalStorage(page, 'xiaohongshu', ['https://www.xiaohongshu.com']).catch(() => null);
      if (ls) savePuppeteerAccount('xiaohongshu', nickname, cookies, userId, ls);
      else savePuppeteerAccount('xiaohongshu', nickname, cookies, userId);
      return { loggedIn: true, message: '小红书已在登录状态', nickname };
    }

    try { await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} }); } catch (e) {}
    await clearCookiesForDomains(page.context(), ['xiaohongshu', 'xhscdn']);
    await page.goto('https://www.xiaohongshu.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await browserService.sleep(2000);
    // 注意：登录是"打开浏览器→用户手动扫码"，必须保持窗口打开等待扫码，绝不能 closeBrowser！
    return { loggedIn: false, message: '请在浏览器窗口中完成小红书登录（扫码或账号密码）' };
  } catch (e) {
    console.error('[pwAccount] 小红书登录失败:', e.message);
    return { loggedIn: false, message: '登录失败: ' + e.message };
  }
}

/** 小红书登录状态 */
async function pwXiaohongshuStatus(userId = 1) {
  try {
    const context = browserService.getContext();
    if (context) {
      try {
        const pages = context.pages();
        if (pages && pages.length > 0) {
          const page = pages[0];
          const cookies = await getCookies(page, XHS_DOMAINS);
          if (hasXiaohongshuSession(cookies)) {
            let nickname = '小红书用户';
            try {
              nickname = await page.evaluate(() => {
                const el = document.querySelector('.user-name, .nickname, .avatar-name, [class*="nickname"]');
                return el?.textContent?.trim() || '小红书用户';
              });
            } catch (e) {}
            const ls = await maybeCollectLocalStorage(page, 'xiaohongshu', ['https://www.xiaohongshu.com']).catch(() => null);
            if (ls) savePuppeteerAccount('xiaohongshu', nickname, cookies, userId, ls);
            else savePuppeteerAccount('xiaohongshu', nickname, cookies, userId);
            return { loggedIn: true, nickname };
          }
        }
      } catch (e) { /* ignore */ }
    }
    let saved = getPuppeteerAccount('xiaohongshu', userId);
    if (!saved) saved = getPuppeteerAccount('xiaohongshu');
    if (saved) return { loggedIn: true, nickname: saved.nickname, fromCache: true };
    return { loggedIn: false };
  } catch (e) {
    return { loggedIn: false };
  }
}

/** 小红书退出登录 */
async function pwXiaohongshuLogout(userId = 1) {
  try {
    db.prepare("UPDATE puppeteer_accounts SET status='offline', cookies='', updated_at=datetime('now','localtime') WHERE user_id=? AND platform='xiaohongshu' AND status='online'").run(userId);
    db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?,?,?,?,?)").run(userId, 'logout', '小红书(Playwright)', '已退出登录', 'success');
    await browserService.resetBrowser();
    const page = await browserService.getMainPage();
    await clearCookiesForDomains(page.context(), ['xiaohongshu', 'xhscdn']);
    await page.goto('https://www.xiaohongshu.com', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    return { success: true, message: '小红书(Playwright)已退出登录' };
  } catch (e) {
    return { success: false, message: e.message };
  } finally {
    await browserService.closeBrowser().catch(() => {});
  }
}

module.exports = {
  pwDouyinLogin,
  pwDouyinStatus,
  pwDouyinLogout,
  pwXiaohongshuLogin,
  pwXiaohongshuStatus,
  pwXiaohongshuLogout,
  getPuppeteerAccount,
};
