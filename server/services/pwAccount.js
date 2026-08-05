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
const fs = require('fs');
const browserService = require('./browser');

const lastLsCollect = { douyin: 0, xiaohongshu: 0 };
// 小红书 status 实时检测时的导航节流（避免 3s 轮询频繁导航触发反爬/卡顿）
const lastXhsStatusNav = { time: 0 };

/**
 * 截取页面截图并返回 base64 数据（用于无头远程扫码下发到前端）。
 * 返回 `data:image/png;base64,...`，失败返回 null。
 */
async function capturePageShot(page) {
  try {
    const buf = await page.screenshot({ type: 'png' });
    return 'data:image/png;base64,' + buf.toString('base64');
  } catch (e) {
    console.warn('[pwAccount] 截图失败:', e.message);
    return null;
  }
}

/**
 * 截图登录二维码区域（优先定位二维码元素，其次登录弹窗，最后回退整页）。
 * 整页截图时二维码占比小，用户扫不到；裁剪后二维码更清晰易扫。
 */
async function captureQrShot(page, platform) {
  try {
    // 1) 优先定位真正的二维码容器/图片元素（多版本 selector 尽力而为）
    const qrSelectors = platform === 'douyin'
      ? ['[data-e2e="login-qr-code"]', '[class*="qrcode"]', '[class*="qr-code"]', '[class*="qrCode"]', 'img[class*="qrcode"]', 'canvas[class*="qrcode"]']
      : ['[class*="qrcode"]', '[class*="qr-code"]', '[class*="qrCode"]', 'img[class*="qrcode"]'];
    for (const sel of qrSelectors) {
      const loc = page.locator(sel).first();
      try {
        if (await loc.count() > 0 && await loc.isVisible()) {
          const box = await loc.boundingBox();
          if (box && box.width >= 80 && box.height >= 80) {
            const buf = await loc.screenshot({ type: 'png' });
            return 'data:image/png;base64,' + buf.toString('base64');
          }
        }
      } catch (e) { /* 尝试下一个 */ }
    }
    // 2) 其次定位登录弹窗容器（二维码在弹窗内，截弹窗比整页聚焦二维码）
    const modalSelectors = platform === 'douyin'
      ? ['[data-e2e="login-modal"]', '[class*="login-modal"]', '[class*="login-modal"]', '[class*="dy-modal"]']
      : ['[class*="login-modal"]', '[class*="login-dialog"]', '[class*="modal"]'];
    for (const sel of modalSelectors) {
      const loc = page.locator(sel).first();
      try {
        if (await loc.count() > 0 && await loc.isVisible()) {
          const buf = await loc.screenshot({ type: 'png' });
          return 'data:image/png;base64,' + buf.toString('base64');
        }
      } catch (e) { /* 尝试下一个 */ }
    }
  } catch (e) { /* 回退整页 */ }
  return capturePageShot(page);
}

/** 抖音/小红书登录二维码相关选择器（多版本尽力而为） */
function qrSelectorsFor(platform) {
  return platform === 'douyin'
    ? ['[data-e2e="login-qr-code"]', '[class*="qrcode"]', '[class*="qr-code"]', '[class*="qrCode"]', 'img[class*="qrcode"]', 'canvas[class*="qrcode"]', '[data-e2e*="login"] img']
    : ['[class*="qrcode"]', '[class*="qr-code"]', '[class*="qrCode"]', 'img[class*="qrcode"]', 'canvas[class*="qrcode"]'];
}

/**
 * 等待登录二维码/登录弹窗真正渲染出现（轮询检测，避免固定 sleep 过早截图）。
 * 判定逻辑：
 *  - 检测到明确的二维码元素（≥80px）→ 立即 true
 *  - 检测到登录弹窗容器（弹窗内即为二维码，只是 DOM selector 可能不匹配 qrcode）→ 立即 true
 *  - 否则轮询至超时返回 false
 * 返回是否认为可以截图（二维码或登录弹窗已出现）。
 */
async function waitForQrVisible(page, platform, timeoutMs = 15000) {
  const selectors = qrSelectorsFor(platform);
  const modalSelectors = platform === 'douyin'
    ? ['[data-e2e="login-modal"]', '[class*="login-modal"]', '[class*="dy-modal"]', '[role="dialog"]']
    : ['[class*="login-modal"]', '[class*="login-dialog"]', '[class*="modal"]'];
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    // 1) 明确的二维码元素
    for (const sel of selectors) {
      try {
        const loc = page.locator(sel).first();
        if (await loc.count() > 0 && await loc.isVisible()) {
          const box = await loc.boundingBox();
          if (box && box.width >= 80 && box.height >= 80) {
            console.log(`[pwAccount] 检测到${platform}二维码元素: ${sel} (${Math.round(box.width)}x${Math.round(box.height)})`);
            return true;
          }
        }
      } catch (e) { /* 继续轮询 */ }
    }
    // 2) 登录弹窗容器出现（二维码弹窗已弹出，即便 qrcode selector 未命中也可截图）
    for (const sel of modalSelectors) {
      try {
        const loc = page.locator(sel).first();
        if (await loc.count() > 0 && await loc.isVisible()) {
          console.log(`[pwAccount] 检测到${platform}登录弹窗: ${sel}`);
          return true;
        }
      } catch (e) { /* 继续轮询 */ }
    }
    await browserService.sleep(500);
  }
  console.log(`[pwAccount] ${timeoutMs}ms 内未检测到${platform}二维码/登录弹窗`);
  return false;
}

/* ====================== 会话判断（与 puppeteerBrowser 一致） ====================== */

/** 判断抖音登录态（多种 session/uid cookie 名称） */
/**
 * 判断抖音真实登录态。
 * 注意：只认"登录后才种下"的 cookie（sessionid/sid_tt/uid_tt 等）。
 * 不能匹配 domain（douyin/snssdk/bytedance 等）或匿名设备 cookie（ttwid、passport_csrf_token 等），
 * 否则未登录但访问过抖音也会误判为已登录，导致扫码登录流程被跳过。
 */
function hasDouyinSession(cookies) {
  if (!cookies || cookies.length === 0) return false;
  const loginNames = ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard', 'uid_tt', 'uid_tt_ss', 'passport_auth_status'];
  return cookies.some(c => {
    const n = (c.name || '').toLowerCase();
    if (loginNames.includes(n)) return true;
    // sessionid 开头（如 sessionid_ss）也视为登录态
    if (n.startsWith('sessionid')) return true;
    return false;
  });
}

/**
 * 判断小红书真实登录态（联合判定，防未登录误判）。
 * 注意：未登录访问小红书也会种下匿名 web_session/a1/webId，单凭 web_session 不能证明登录。
 * 必须以下条件之一：
 * 1) 强登录凭据 cookie 存在：customer-sso-sid（SSO session）、redid（用户 id）
 * 2) web_session/web_session_ss 存在 且 同时存在 access-token（API token，登录后才发）
 */
function hasXiaohongshuSession(cookies) {
  if (!cookies || cookies.length === 0) return false;
  const names = (cookies || []).map(c => (c.name || '').toLowerCase());
  // 1) 强凭据：任一存在即登录
  if (names.includes('customer-sso-sid') || names.includes('redid')) return true;
  // 2) web_session 必须配合 access-token 才认作登录
  const hasWebSession = names.some(n => n === 'web_session' || n === 'web_session_ss' || n.startsWith('web_session'));
  const hasAccessToken = names.includes('access-token');
  if (hasWebSession && hasAccessToken) return true;
  return false;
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
    const page = await browserService.getMainPage(null, userId);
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

    // 清除旧会话，打开抖音首页，触发登录弹窗，截图下发到前端供远程扫码
    try { await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} }); } catch (e) {}
    await clearCookiesForDomains(page.context(), ['douyin']);
    await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await browserService.sleep(2000);

    // 等待并点击登录按钮触发登录弹窗（先等按钮出现，再点击）
    try {
      const loginBtn = page.locator('button:has-text("登录"), [data-e2e="login-button"], .login-button, .dy-login-btn, [class*="login-button"]').first();
      if (await loginBtn.count() > 0 && await loginBtn.isVisible().catch(() => false)) {
        await loginBtn.click({ timeout: 5000 }).catch(() => {});
        console.log('[pwAccount] 已点击抖音登录按钮，等待二维码弹出...');
      }
    } catch (e) { /* 忽略点击失败 */ }

    // 等待二维码真正出现（最多 15s），避免固定 sleep 过早截图导致二维码未弹出
    const qrShown = await waitForQrVisible(page, 'douyin', 15000);

    // 若点击登录按钮后仍无二维码，尝试再次点击页面其他登录入口/刷新二维码
    if (!qrShown) {
      try {
        const altBtn = page.locator('[data-e2e*="login"]:not([class*="qrcode"]), a:has-text("登录"), [class*="login-entry"]').first();
        if (await altBtn.count() > 0 && await altBtn.isVisible().catch(() => false)) {
          await altBtn.click({ timeout: 5000 }).catch(() => {});
          await waitForQrVisible(page, 'douyin', 8000);
        }
      } catch (e) { /* ignore */ }
    }

    // 截图登录二维码区域，返回 base64 供前端网页展示
    const qrImage = await captureQrShot(page, 'douyin');
    return { loggedIn: false, message: qrShown ? '请扫码登录抖音' : '二维码未弹出，请刷新重试', qrImage };
  } catch (e) {
    console.error('[pwAccount] 抖音登录失败:', e.message);
    return { loggedIn: false, message: '登录失败: ' + e.message };
  }
}

/** 刷新抖音登录二维码截图（二维码会过期/刷新，前端轮询期间定时拉取） */
async function pwDouyinQr(userId = 1) {
  try {
    const page = await browserService.getMainPage(null, userId);
    // 如果当前不在抖音页，导航过去
    const url = page.url() || '';
    if (!url.includes('douyin.com')) {
      await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await browserService.sleep(1500);
    }
    // 刷新时也等待二维码出现再截图，避免截到空弹窗
    await waitForQrVisible(page, 'douyin', 8000);
    const qrImage = await captureQrShot(page, 'douyin');
    return { loggedIn: false, qrImage };
  } catch (e) {
    return { loggedIn: false, qrImage: null, message: e.message };
  }
}

/** 抖音登录状态（浏览器运行则实时查 cookies/DOM，否则查数据库缓存） */
async function pwDouyinStatus(userId = 1) {
  try {
    const context = browserService.getContext(userId);
    if (context) {
      try {
        const pages = context.pages();
        if (pages && pages.length > 0) {
          const page = pages[0];
          const cookies = await getCookies(page, DOUYIN_DOMAINS);
          // 1) 优先按 cookies 真凭据判定
          let detected = hasDouyinSession(cookies);
          // 2) cookies 兜底未中，但有 sessionid/sid_tt/uid_tt 类凭据 + 页面已跳出登录页 → 认作登录
          if (!detected) {
            const names = cookies.map(c => (c.name || '').toLowerCase());
            const hasLoginCookie = names.some(n => n === 'sessionid' || n === 'sessionid_ss' || n === 'sid_tt' || n === 'uid_tt' || n === 'uid_tt_ss' || n.startsWith('sessionid'));
            if (hasLoginCookie) {
              const url = (page.url() || '').toLowerCase();
              if (url.includes('douyin.com') && !url.includes('/login') && !url.includes('login-panel')) {
                console.log('[pwAccount] 抖音 cookies 联合判定未中，但存在登录凭据 + 页面已跳出登录页 → 认作已登录');
                detected = true;
              }
            }
          }
          // 3) 终极兜底：DOM 检测
          if (!detected) {
            try {
              const domLoggedIn = await page.evaluate(() => {
                if (!document.body) return false;
                const url = location.href || '';
                if (url.includes('/login') || url.includes('login-panel')) return false;
                const sels = ['.user-info .nickname', '.user-name', '.user-info', '[class*="userInfo"]', '[class*="UserInfo"]', '[class*="avatar"] img', '.logout-btn'];
                for (const s of sels) {
                  const el = document.querySelector(s);
                  if (el && (el.textContent || el.getAttribute('src') || '').length > 0) return true;
                }
                return false;
              });
              if (domLoggedIn) {
                console.log('[pwAccount] 抖音 DOM 检测到登录态标识 → 认作已登录');
                detected = true;
              }
            } catch (e) { /* DOM 检查失败忽略 */ }
          }
          if (detected) {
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
    // 只查当前用户的登录态，严禁 fallback 到"任意用户"（数据隔离）
    const saved = getPuppeteerAccount('douyin', userId);
    if (saved) return { loggedIn: true, nickname: saved.nickname, fromCache: true };
    return { loggedIn: false };
  } catch (e) {
    return { loggedIn: false };
  }
}

/** 抖音退出登录 */
async function pwDouyinLogout(userId = 1) {
  try {
    db.prepare("UPDATE puppeteer_accounts SET status='offline', cookies='', local_storage='', updated_at=datetime('now','localtime') WHERE user_id=? AND platform='douyin'").run(userId);
    db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?,?,?,?,?)").run(userId, 'logout', '抖音(Playwright)', '已退出登录', 'success');
    await browserService.resetBrowser(userId);
    const page = await browserService.getMainPage(null, userId);
    await clearCookiesForDomains(page.context(), ['douyin', 'snssdk', 'bytedance', 'ixigua']);
    await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    return { success: true, message: '抖音(Playwright)已退出登录' };
  } catch (e) {
    return { success: false, message: e.message };
  } finally {
    await browserService.closeBrowser(userId).catch(() => {});
    // 彻底删除磁盘 profile，清除持久化的 cookies/localStorage，防止重启浏览器后恢复旧登录态
    try {
      const dir = browserService.getUserDataDir(userId, null);
      if (dir && dir.includes('user-profiles')) fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) { /* 删除失败不影响退出 */ }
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
    const page = await browserService.getMainPage('xiaohongshu', userId);
    const cookies = await getCookies(page, XHS_DOMAINS);
    if (hasXiaohongshuSession(cookies)) {
      // cookies 联合判定为已登录，但未登录访问 xhs 也会种 web_session+access-token 易误判。
      // 二次验证：导航首页后检查 DOM 是否有真实用户头像/昵称；没有则清 cookies 落未登录分支。
      await page.goto('https://www.xiaohongshu.com', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await browserService.sleep(2500);
      let realNickname = null;
      try {
        realNickname = await page.evaluate(() => {
          const url = location.href || '';
          if (url.includes('/login')) return null;
          const sels = [
            '.user-name', '.nickname', '.avatar-name',
            '[class*="userInfo"] [class*="name"]', '[class*="UserInfo"] [class*="name"]',
            '[class*="userInfo"] img', '[class*="UserInfo"] img',
            '[class*="avatar"] img', '[class*="Avatar"] img',
            '.logout-btn', '[class*="logout"]',
          ];
          for (const s of sels) {
            const el = document.querySelector(s);
            if (!el) continue;
            const t = (el.textContent || '').trim();
            if (t.length > 0) return t;
            if (el.tagName === 'IMG' && el.getAttribute('src')) return 'logged-in';
          }
          return null;
        });
      } catch (e) {}
      if (realNickname) {
        const ls = await maybeCollectLocalStorage(page, 'xiaohongshu', ['https://www.xiaohongshu.com']).catch(() => null);
        if (ls) savePuppeteerAccount('xiaohongshu', realNickname, cookies, userId, ls);
        else savePuppeteerAccount('xiaohongshu', realNickname, cookies, userId);
        return { loggedIn: true, message: '小红书已在登录状态', nickname: realNickname };
      }
      // 二次验证失败：cookies 误判，清掉 xhs 相关 cookies + localStorage 走未登录分支
      console.log('[pwAccount] 小红书 cookies 联合判定为已登录但 DOM 无用户标识 → 视为误判，清 cookies 走未登录');
      try { await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} }); } catch (e) {}
      await clearCookiesForDomains(page.context(), ['xiaohongshu', 'xhscdn']);
      // 落到下方未登录分支继续
    }

    try { await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} }); } catch (e) {}
    await clearCookiesForDomains(page.context(), ['xiaohongshu', 'xhscdn']);
    // 直接打开小红书登录页（含二维码），截图下发到前端供远程扫码
    await page.goto('https://www.xiaohongshu.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await browserService.sleep(1500);
    console.log('[pwAccount] 小红书登录页已打开，等待二维码/弹窗...');
    // 等待小红书二维码/登录弹窗出现再截图
    const qrShown = await waitForQrVisible(page, 'xiaohongshu', 12000);
    console.log(`[pwAccount] 小红书二维码检测: ${qrShown ? '已出现' : '未出现，截整页'}`);
    // 截图（带兜底：二维码/弹窗截图失败时回退整页，整页也失败时再 goto 一次重试）
    let qrImage = null;
    try {
      qrImage = await captureQrShot(page, 'xiaohongshu');
    } catch (e) {
      console.warn('[pwAccount] captureQrShot 失败，回退整页:', e.message);
    }
    if (!qrImage) {
      try { qrImage = await capturePageShot(page); } catch (e) { console.warn('[pwAccount] capturePageShot 也失败:', e.message); }
    }
    if (!qrImage) {
      // 兜底：重新 goto 登录页再截一次
      try {
        await page.goto('https://www.xiaohongshu.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await browserService.sleep(2000);
        qrImage = await capturePageShot(page);
      } catch (e) { console.error('[pwAccount] 重试登录页截图失败:', e.message); }
    }
    return { loggedIn: false, message: qrShown ? '请扫码登录小红书' : '请刷新或重新打开登录', qrImage };
  } catch (e) {
    console.error('[pwAccount] 小红书登录失败:', e.message);
    return { loggedIn: false, message: '登录失败: ' + e.message };
  }
}

/** 刷新小红书登录二维码截图（若已登录则返回 loggedIn=true，避免把首页截图误当成新二维码） */
async function pwXiaohongshuQr(userId = 1) {
  try {
    const page = await browserService.getMainPage('xiaohongshu', userId);
    const url = page.url() || '';

    // 1) 若当前已登录（cookies/DOM 命中）→ 直接返回 loggedIn，不再截图，前端据此切到"已登录"
    try {
      const cookiesNow = await getCookies(page, XHS_DOMAINS);
      let alreadyLoggedIn = hasXiaohongshuSession(cookiesNow);
      if (!alreadyLoggedIn) {
        const names = cookiesNow.map(c => (c.name || '').toLowerCase());
        const hasWebS = names.includes('web_session') || names.includes('web_session_ss');
        if (hasWebS && url.includes('xiaohongshu.com') && !url.includes('/login')) alreadyLoggedIn = true;
      }
      if (!alreadyLoggedIn) {
        alreadyLoggedIn = await page.evaluate(() => {
          if (!document.body) return false;
          if ((location.href || '').includes('/login')) return false;
          const sels = ['.user-name', '.nickname', '.avatar-name', '[class*="userInfo"]', '[class*="UserInfo"]', '[class*="avatar"] img', '.logout-btn'];
          return sels.some(s => { const el = document.querySelector(s); return el && (el.textContent || '').trim().length > 0; });
        }).catch(() => false);
      }
      if (alreadyLoggedIn) {
        let nickname = '小红书用户';
        try { nickname = await page.evaluate(() => document.querySelector('.user-name, .nickname, .avatar-name')?.textContent?.trim() || '小红书用户'); } catch (e) {}
        // 同步保存会话，避免数据库还是 offline
        const ls = await maybeCollectLocalStorage(page, 'xiaohongshu', ['https://www.xiaohongshu.com']).catch(() => null);
        if (ls) savePuppeteerAccount('xiaohongshu', nickname, cookiesNow, userId, ls);
        else savePuppeteerAccount('xiaohongshu', nickname, cookiesNow, userId);
        return { loggedIn: true, nickname };
      }
    } catch (e) { /* 已登录检测失败，继续走二维码刷新 */ }

    // 2) 未登录 → 确保在登录页并截图二维码
    if (!url.includes('xiaohongshu.com')) {
      await page.goto('https://www.xiaohongshu.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await browserService.sleep(1500);
    }
    await waitForQrVisible(page, 'xiaohongshu', 8000);
    const qrImage = await captureQrShot(page, 'xiaohongshu');
    return { loggedIn: false, qrImage };
  } catch (e) {
    return { loggedIn: false, qrImage: null, message: e.message };
  }
}

/** 小红书登录状态 */
async function pwXiaohongshuStatus(userId = 1) {
  try {
    const context = browserService.getContext(userId);
    if (context) {
      try {
        const pages = context.pages();
        if (pages && pages.length > 0) {
          const page = pages[0];
          const cookies = await getCookies(page, XHS_DOMAINS);
          // 1) 优先按 cookies 联合判定
          let detected = hasXiaohongshuSession(cookies);
          // 2) cookies 兜底未中，但 web_session 存在 + 页面已跳出登录页 → 认作登录
          if (!detected) {
            const names = cookies.map(c => (c.name || '').toLowerCase());
            if (names.includes('web_session') || names.includes('web_session_ss')) {
              const url = (page.url() || '').toLowerCase();
              if (url.includes('xiaohongshu.com') && !url.includes('/login')) {
                console.log('[pwAccount] 小红书 cookies 联合判定未中，web_session + 页面已跳出登录页 → 认作已登录');
                detected = true;
              }
            }
          }
          // 3) 终极兜底：DOM 检测（用户头像/昵称/退出按钮存在 → 登录）
          if (!detected) {
            try {
              const domLoggedIn = await page.evaluate(() => {
                if (!document.body) return false;
                const url = location.href || '';
                // 在登录页显然未登录
                if (url.includes('/login')) return false;
                // 检查多个常见登录态 DOM 标识
                const sels = [
                  '.user-name', '.nickname', '.avatar-name',
                  '[class*="userInfo"]', '[class*="UserInfo"]',
                  '[class*="avatar"] img', '[class*="Avatar"] img',
                  '.logout-btn', '[class*="logout"]',
                ];
                for (const s of sels) {
                  const el = document.querySelector(s);
                  if (el && (el.textContent || '').trim().length > 0) return true;
                }
                return false;
              });
              if (domLoggedIn) {
                console.log('[pwAccount] 小红书 DOM 检测到登录态标识 → 认作已登录');
                detected = true;
              }
            } catch (e) { /* DOM 检查失败忽略 */ }
          }
          if (detected) {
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

          // 4) 导航兜底：cookies/DOM 均未命中，但用户可能已登录（页面停留/过渡页导致 DOM 未加载）。
          //    节流：距上次导航 >10s 才导航到小红书首页重新检测（登录后首页有头像/昵称 DOM）。
          if (!detected && Date.now() - lastXhsStatusNav.time > 10000) {
            try {
              lastXhsStatusNav.time = Date.now();
              await page.goto('https://www.xiaohongshu.com/explore', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
              await browserService.sleep(2000);
              const cookies2 = await getCookies(page, XHS_DOMAINS);
              let detected2 = hasXiaohongshuSession(cookies2);
              if (!detected2) {
                detected2 = await page.evaluate(() => {
                  const sels = ['.user-name', '.nickname', '.avatar-name', '[class*="userInfo"]', '[class*="UserInfo"]', '[class*="avatar"] img', '.logout-btn'];
                  for (const s of sels) {
                    const el = document.querySelector(s);
                    if (el && (el.textContent || '').trim().length > 0) return true;
                  }
                  return false;
                }).catch(() => false);
              }
              if (detected2) {
                console.log('[pwAccount] 小红书导航首页后检测到已登录 → 保存会话');
                let nickname = '小红书用户';
                try { nickname = await page.evaluate(() => document.querySelector('.user-name, .nickname, .avatar-name')?.textContent?.trim() || '小红书用户'); } catch (e) {}
                const ls = await maybeCollectLocalStorage(page, 'xiaohongshu', ['https://www.xiaohongshu.com']).catch(() => null);
                if (ls) savePuppeteerAccount('xiaohongshu', nickname, cookies2, userId, ls);
                else savePuppeteerAccount('xiaohongshu', nickname, cookies2, userId);
                return { loggedIn: true, nickname };
              }
            } catch (e) { /* 导航兜底失败忽略 */ }
          }
        }
      } catch (e) { /* ignore */ }
    }
    // 只查当前用户的登录态，严禁 fallback 到"任意用户"（数据隔离）
    const saved = getPuppeteerAccount('xiaohongshu', userId);
    if (saved) return { loggedIn: true, nickname: saved.nickname, fromCache: true };
    return { loggedIn: false };
  } catch (e) {
    return { loggedIn: false };
  }
}

/** 小红书退出登录 */
async function pwXiaohongshuLogout(userId = 1) {
  try {
    db.prepare("UPDATE puppeteer_accounts SET status='offline', cookies='', local_storage='', updated_at=datetime('now','localtime') WHERE user_id=? AND platform='xiaohongshu'").run(userId);
    db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?,?,?,?,?)").run(userId, 'logout', '小红书(Playwright)', '已退出登录', 'success');
    await browserService.resetBrowser(userId);
    const page = await browserService.getMainPage('xiaohongshu', userId);
    await clearCookiesForDomains(page.context(), ['xiaohongshu', 'xhscdn']);
    await page.goto('https://www.xiaohongshu.com', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    return { success: true, message: '小红书(Playwright)已退出登录' };
  } catch (e) {
    return { success: false, message: e.message };
  } finally {
    await browserService.closeBrowser(userId).catch(() => {});
    // 彻底删除当前用户的小红书磁盘 profile，防止重启后恢复旧登录态
    try {
      const dir = browserService.getUserDataDir(userId, 'xiaohongshu');
      if (dir && dir.includes('user-profiles')) fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) { /* 删除失败不影响退出 */ }
  }
}

module.exports = {
  pwDouyinLogin,
  pwDouyinStatus,
  pwDouyinLogout,
  pwDouyinQr,
  pwXiaohongshuLogin,
  pwXiaohongshuStatus,
  pwXiaohongshuLogout,
  pwXiaohongshuQr,
  getPuppeteerAccount,
};
