const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const config = require('../config');
const db = require('../database');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec } = require('child_process');
const fingerprint = require('./fingerprint');

// 使用 stealth 插件（反反爬）
puppeteer.use(StealthPlugin());

let browser = null;
let currentPage = null;
let activeFingerprint = null;
// localStorage 收集节流（避免每次状态轮询都导航收集，60 秒内每平台只收集一次）
const lastLsCollect = { douyin: 0, xiaohongshu: 0 };

/**
 * 杀掉占用指定 user-data-dir 的残留 Chrome 进程
 * 场景：服务器异常退出时 Puppeteer Chrome 未关闭，残留进程持有 lockfile，
 * 导致下次 puppeteer.launch() 启动失败（一个 user-data-dir 只能被一个 Chrome 实例占用）
 * 注：通过临时 .ps1 文件执行，避免 PowerShell 引号嵌套转义问题
 */
function killStaleChrome() {
  return new Promise(resolve => {
    const dirName = 'chrome-user-data-puppeteer';
    // Windows：通过临时 .ps1 文件执行，避免 PowerShell 引号嵌套转义问题
    if (config.isWindows) {
      const psScript = `
Get-CimInstance Win32_Process |
  Where-Object { $_.Name -eq 'chrome.exe' -and $_.CommandLine -like '*${dirName}*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
`;
      const psFile = path.join(os.tmpdir(), '_kill_stale_chrome.ps1');
      try {
        fs.writeFileSync(psFile, psScript, 'utf8');
        exec(`powershell -NoProfile -ExecutionPolicy Bypass -File "${psFile}"`, { timeout: 8000 }, (err) => {
          try { fs.unlinkSync(psFile); } catch (e) {}
          if (!err) console.log('[puppeteerBrowser] 已清理占用 user-data-dir 的残留 Chrome 进程');
          resolve();
        });
      } catch (e) {
        resolve();
      }
      return;
    }
    // Linux/macOS：用 pkill 匹配 user-data-dir 关键字，杀掉残留 Chromium/Chrome 进程
    try {
      exec(`pkill -f ${dirName}`, { timeout: 8000 }, (err) => {
        // pkill 返回 1 表示没有匹配进程，属正常
        if (!err || (err && err.code === 1)) {
          console.log('[puppeteerBrowser] 已清理占用 user-data-dir 的残留 Chrome 进程');
        }
        resolve();
      });
    } catch (e) {
      resolve();
    }
  });
}

/**
 * 启动浏览器（使用 userDataDir 持久化会话）
 */
async function launchBrowser() {
  if (browser) {
    // 验证浏览器连接是否存活
    try {
      const pages = await browser.pages();
      if (pages && pages.length >= 0) return;
    } catch (e) {
      console.log('[puppeteerBrowser] 检测到浏览器连接已断开，重新启动...');
      browser = null;
      currentPage = null;
    }
  }

  const userDataDir = path.join(__dirname, '..', '..', 'data', 'chrome-user-data-puppeteer');
  fs.mkdirSync(userDataDir, { recursive: true });

  // 启动函数（供首次 + 失败重试复用）
  // 使用历史版本验证过的"简单配置"（puppeteer 自带 Chromium + stealth 插件）。
  // 之前添加的大量反检测 flags/UA 伪造会产生指纹不一致，反而更容易触发抖音验证码。
  const doLaunch = () => puppeteer.launch({
    ...config.puppeteer,
    // 必须使用顶层 userDataDir 选项（Puppeteer 官方推荐方式），保证登录态持久化
    userDataDir,
  });

  // 首次尝试启动
  try {
    browser = await doLaunch();
  } catch (err) {
    console.warn('[puppeteerBrowser] Chrome 启动失败，尝试清理残留进程后重试...', err.message);
    await killStaleChrome();
    await sleep(1500);
    browser = await doLaunch().catch(err2 => {
      console.error('[puppeteerBrowser] 清理后重试仍失败:', err2.message, err2.stack);
      throw err2;
    });
  }

  // 监听浏览器断开事件（用户手动关闭 Chrome 窗口时自动清理）
  browser.on('disconnected', () => {
    console.log('[puppeteerBrowser] 浏览器连接已断开（可能是用户关闭了 Chrome 窗口）');
    browser = null;
    currentPage = null;
  });

  console.log('[puppeteerBrowser] Chrome 已启动');
}

/**
 * 获取或创建主页面
 */
async function getMainPage(platformFilter = null) {
  await launchBrowser();
  if (currentPage && !currentPage.isClosed()) {
    return currentPage;
  }
  const pages = await browser.pages();
  // 使用第一个页面
  currentPage = pages[0] || await browser.newPage();
  // 关闭多余还原标签页
  if (pages.length > 1) {
    for (let i = 1; i < pages.length; i++) {
      try { await pages[i].close(); } catch (e) {}
    }
    console.log(`[puppeteerBrowser] 关闭了 ${pages.length - 1} 个多余标签页`);
  }
  try {
    // 设置 viewport / UA（历史版本验证过的参数：1440x900 + Chrome/126 系 UA）
    await currentPage.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    const ua = config.getRandomUA();
    await currentPage.setUserAgent(ua);

    // 从数据库恢复已保存的完整登录态（cookies + localStorage），
    // 浏览器为全局共享实例，磁盘持久化可能被残留进程清理破坏，数据库是最可靠的来源
    // platformFilter：指定时只恢复该平台会话（避免小红书登录/退出先跳抖音）
    await restoreSession(currentPage, platformFilter);

    // 注入指纹脚本（如果有）
    if (activeFingerprint) {
      await fingerprint.injectFingerprint(currentPage, activeFingerprint);
    }
  } catch (e) { /* ignore */ }
  return currentPage;
}

/**
 * 从数据库恢复 puppeteer_accounts 表中已保存的**完整会话**（cookies + localStorage）并注入浏览器。
 * 抖音/小红书的登录态部分存储在 localStorage 中，只恢复 cookies 会导致会话不完整，
 * 触发"一键登录/手机验证"。与历史版本"保存会话到本地，打开窗口时作为参数传入"一致。
 */
async function restoreSession(page, platformFilter = null) {
  try {
    // platformFilter 存在时只恢复指定平台的会话（如小红书登录/退出时，
    // 避免先导航到抖音 origin 注入 localStorage，导致"先跳抖音再跳小红书"）
    const sql = "SELECT * FROM puppeteer_accounts WHERE status='online' " +
      (platformFilter ? "AND platform=? " : "") +
      "ORDER BY updated_at DESC";
    const accounts = platformFilter
      ? db.prepare(sql).all(platformFilter)
      : db.prepare(sql).all();
    let injected = 0;
    for (const acc of accounts) {
      // ===== 1. 注入 cookies =====
      let cookies = [];
      try { cookies = JSON.parse(acc.cookies || '[]'); } catch (e) {}
      if (Array.isArray(cookies) && cookies.length > 0) {
        // 转换 puppeteer cookie 对象为 page.setCookie 需要的格式
        const formatted = cookies
          .filter(c => c && c.name && c.domain)
          .map(c => ({
            name: c.name,
            value: c.value || '',
            domain: c.domain,
            path: c.path || '/',
            expires: typeof c.expires === 'number' ? c.expires : -1,
            httpOnly: !!c.httpOnly,
            secure: !!c.secure,
            sameSite: ['Strict', 'Lax', 'None'].includes(c.sameSite) ? c.sameSite : 'Lax',
          }));
        try {
          await page.setCookie(...formatted);
          injected += formatted.length;
        } catch (e) {
          console.warn(`[puppeteerBrowser] 注入 cookies 失败 (${acc.platform}):`, e.message);
        }
      }

      // ===== 2. 注入 localStorage（按 origin）=====
      let lsMap = {};
      try { lsMap = JSON.parse(acc.local_storage || '{}'); } catch (e) {}
      for (const [origin, kv] of Object.entries(lsMap || {})) {
        if (!kv || typeof kv !== 'object' || Object.keys(kv).length === 0) continue;
        try {
          // localStorage 是 origin 隔离的，需先导航到对应域名才能写入
          await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await sleep(400);
          await page.evaluate((data) => {
            for (const [k, v] of Object.entries(data)) {
              try { localStorage.setItem(k, v); } catch (e) {}
            }
          }, kv).catch(() => {});
          injected += Object.keys(kv).length;
        } catch (e) {
          console.warn(`[puppeteerBrowser] 注入 localStorage 失败 (${origin}):`, e.message);
        }
      }
    }
    if (injected > 0) console.log(`[puppeteerBrowser] 已从数据库恢复 ${injected} 项会话数据 (cookies + localStorage)`);
    // 注入完毕，回到 about:blank，避免浏览器停留在最后一个 origin（防止被重定向到创作者中心等）
    await page.goto('about:blank').catch(() => {});
    return injected;
  } catch (e) {
    try { await page.goto('about:blank').catch(() => {}); } catch (e2) {}
    return 0;
  }
}

/**
 * 节流版 localStorage 收集：60 秒内每平台只收集一次
 * @returns {Promise<Object|null>} 本次收集到的 localStorage map，节流跳过时返回 null
 */
async function maybeCollectLocalStorage(page, platform, urls) {
  const now = Date.now();
  if (now - (lastLsCollect[platform] || 0) < 60000) return null; // 节流
  lastLsCollect[platform] = now;
  try {
    return await collectLocalStorage(page, urls);
  } catch (e) {
    return null;
  }
}

/**
 * 收集指定 origin 的 localStorage 会话数据（抖音登录态部分存储在 localStorage）
 * @param {Page} page - Puppeteer 页面
 * @param {string[]} urls - 需要收集的 origin 列表
 * @returns {Promise<Object>} { 'https://www.douyin.com': { k: v }, ... }
 */
async function collectLocalStorage(page, urls) {
  const result = {};
  for (const url of urls) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await sleep(800);
      const data = await page.evaluate(() => {
        const d = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k) d[k] = localStorage.getItem(k);
        }
        return d;
      }).catch(() => ({}));
      if (Object.keys(data).length > 0) result[url] = data;
    } catch (e) {
      // 忽略单个 origin 收集失败
    }
  }
  return result;
}

/**
 * 获取指定域名的所有 cookies
 * 注意：page.cookies() 不传 urls 时只返回当前 page 上下文的 cookies；
 * 当 page 是 about:blank 时可能拿不到抖音/小红书等域名的登录态。
 * 这里显式传 urls 确保拿到目标域名的全部 cookies。
 */
async function getCookiesForDomains(page, urls) {
  try {
    // Puppeteer v22 的 page.cookies 需要展开的可变参数，不能传数组
    return await page.cookies(...urls);
  } catch (e) {
    // 退化：不传 urls 再试一次
    try { return await page.cookies(); } catch (e2) { return []; }
  }
}

/**
 * 判断抖音登录态（多种 session/uid cookie 名称）
 */
function hasDouyinSession(cookies) {
  if (!cookies || cookies.length === 0) return false;
  return cookies.some(c =>
    c.name === 'sessionid' || c.name === 'passport_csrf_token' || c.name === 'uid_tt' ||
    c.name.startsWith('sessionid') ||  // 覆盖 sessionid-xxx 子 key
    c.name === 'sid' || c.name === 'ttwid' ||
    (c.value && c.domain && /(douyin|creator\.douyin|snssdk|bytedance|byteic|ixigua|amemv)/i.test(c.domain))
  );
}

/**
 * 判断小红书登录态
 */
function hasXiaohongshuSession(cookies) {
  if (!cookies || cookies.length === 0) return false;
  return cookies.some(c =>
    c.name === 'a1' || c.name === 'web_session' || c.name === 'webId' ||
    c.name === 'customer-sso-sid' || c.name === 'access-token' ||
    (c.value && c.domain && /(xiaohongshu|xhscdn|xhs-cdn|xhslink)/i.test(c.domain))
  );
}

/**
 * 关闭浏览器
 */
async function closeBrowser() {
  if (browser) {
    try { await browser.close(); } catch (e) {}
    browser = null;
    currentPage = null;
    console.log('[puppeteerBrowser] 浏览器已关闭');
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

/**
 * 稳定导航到抖音首页（www.douyin.com）
 * 用 domcontentloaded 而非 networkidle2 —— 抖音页面有大量动态内容（图片/视频/跟踪），
 * networkidle2 经常达不到 2 个 500ms 空闲窗口，导致超时静默失败、page 停在错误 origin。
 * 失败时先回 about:blank 再重试一次。
 */
async function gotoDouyinHome(page) {
  try {
    await page.goto(config.douyin.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (e) {
    console.warn('[puppeteerBrowser] 抖音首页 goto 失败，重试:', e.message);
    try { await page.goto('about:blank').catch(() => {}); } catch(e2) {}
    await page.goto(config.douyin.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  }
}

/**
 * 导航到抖音首页，清除旧会话后等待用户扫码登录
 * @param {number} userId - 系统用户ID（数据隔离）
 */
async function puppeteerDouyinLogin(userId = 1) {
  try {
    const page = await getMainPage();
    // 先检查是否已在登录状态（显式传抖音域名，避免 about:blank 时拿不到 cookies）
    const cookies = await getCookiesForDomains(page, [
      'https://www.douyin.com',
      'https://creator.douyin.com',
      'https://www.snssdk.com',
      'https://www.bytedance.com',
      'https://www.ixigua.com',
    ]);
    const hasSession = hasDouyinSession(cookies);
    if (hasSession) {
      // 提取昵称（用 domcontentloaded 稳定导航，避免 networkidle2 超时停在创作者中心）
      await gotoDouyinHome(page);
      await sleep(2000);
      let nickname = '抖音用户';
      try {
        nickname = await page.evaluate(() => document.querySelector('.user-info .nickname, .user-name')?.textContent?.trim() || '抖音用户');
      } catch(e) {}
      // 收集 localStorage 保证会话完整（抖音登录态部分存储于 localStorage）
      const ls = await maybeCollectLocalStorage(page, 'douyin', [
        'https://www.douyin.com',
        'https://creator.douyin.com',
      ]).catch(() => null);
      if (ls) savePuppeteerAccount('douyin', nickname, cookies, userId, ls);
      else savePuppeteerAccount('douyin', nickname, cookies, userId);
      // 收集 localStorage 会导航到各 origin（最后停在 creator.douyin.com），
      // 必须导航回抖音首页，避免用户看到创作者中心
      await gotoDouyinHome(page);
      return { loggedIn: true, message: '抖音已在登录状态', nickname };
    }

    // 清除旧会话，打开抖音首页让用户扫码
    try { await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch(e) {} }); } catch(e) {}
    await gotoDouyinHome(page);
    await sleep(2000);
    return { loggedIn: false, message: '请在 Puppeteer 浏览器窗口中完成抖音登录（扫码或账号密码）' };
  } catch (e) {
    console.error('[puppeteerBrowser] 抖音登录失败:', e.message);
    return { loggedIn: false, message: '登录失败: ' + e.message };
  }
}

/**
 * 导航到小红书登录页，等待用户扫码登录
 * @param {number} userId - 系统用户ID（数据隔离）
 */
async function puppeteerXiaohongshuLogin(userId = 1) {
  try {
    // 只恢复小红书会话，避免 restoreSession 先导航到抖音 origin
    const page = await getMainPage('xiaohongshu');
    // 先检查是否已在登录状态（显式传小红书域名，避免 about:blank 时拿不到 cookies）
    const cookies = await getCookiesForDomains(page, [
      'https://www.xiaohongshu.com',
      'https://www.xhscdn.com',
    ]);
    const hasSession = hasXiaohongshuSession(cookies);
    if (hasSession) {
      await page.goto(config.xiaohongshu.baseUrl, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
      await sleep(2000);
      let nickname = '小红书用户';
      try {
        nickname = await page.evaluate(() => {
          const el = document.querySelector('.user-name, .nickname, .avatar-name, [class*="nickname"]');
          return el?.textContent?.trim() || '小红书用户';
        });
      } catch(e) {}
      // 收集 localStorage 保证会话完整
      const ls = await maybeCollectLocalStorage(page, 'xiaohongshu', [
        'https://www.xiaohongshu.com',
      ]).catch(() => null);
      if (ls) savePuppeteerAccount('xiaohongshu', nickname, cookies, userId, ls);
      else savePuppeteerAccount('xiaohongshu', nickname, cookies, userId);
      return { loggedIn: true, message: '小红书已在登录状态', nickname };
    }

    // 打开小红书登录页（用 domcontentloaded 避免 networkidle2 超时）
    try { await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch(e) {} }); } catch(e) {}
    try {
      await page.goto(config.xiaohongshu.loginUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (e) {
      console.warn('[puppeteerBrowser] 小红书页 goto 失败，重试:', e.message);
      await page.goto('about:blank').catch(() => {});
      await page.goto(config.xiaohongshu.loginUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    }
    await sleep(2000);
    return { loggedIn: false, message: '请在 Puppeteer 浏览器窗口中完成小红书登录（扫码或账号密码）' };
  } catch (e) {
    console.error('[puppeteerBrowser] 小红书登录失败:', e.message);
    return { loggedIn: false, message: '登录失败: ' + e.message };
  }
}

/**
 * 检查 Puppeteer 中抖音的登录状态
 * - 如果浏览器已运行，实时检查 browser cookies（能检测到刚完成的扫码登录）
 * - 浏览器未运行时，查数据库缓存（不启动浏览器）
 * @param {number} userId - 系统用户ID（数据隔离）
 */
async function puppeteerDouyinStatus(userId = 1) {
  try {
    // 如果浏览器已运行，实时检查 cookies（检测扫码登录结果）
    if (browser) {
      try {
        const pages = await browser.pages();
        if (pages && pages.length > 0) {
          const page = pages[0];
          if (!page) { throw new Error('page not available'); }
          // 显式传抖音相关域名（page.cookies() 不传 url 时只返回当前 page 上下文，
          // 当 page 是 about:blank 时拿不到抖音域名的登录态）
          const cookies = await getCookiesForDomains(page, [
            'https://www.douyin.com',
            'https://creator.douyin.com',
            'https://www.snssdk.com',
            'https://www.bytedance.com',
            'https://www.ixigua.com',
          ]);
          if (hasDouyinSession(cookies)) {
            let nickname = '抖音用户';
            try {
              nickname = await page.evaluate(() => document.querySelector('.user-info .nickname, .user-name')?.textContent?.trim() || '抖音用户');
            } catch(e) {}
            // 节流收集 localStorage（抖音登录态部分存于此），保证会话完整
            const ls = await maybeCollectLocalStorage(page, 'douyin', [
              'https://www.douyin.com',
              'https://creator.douyin.com',
            ]).catch(() => null);
            if (ls) savePuppeteerAccount('douyin', nickname, cookies, userId, ls);
            else savePuppeteerAccount('douyin', nickname, cookies, userId);
            return { loggedIn: true, nickname };
          }
        }
      } catch(e) {
        // 浏览器连接已断开，清理状态
        browser = null;
        currentPage = null;
      }
    }

    // 浏览器未运行时，查数据库缓存。
    // 注意：Puppeteer 浏览器是全局共享实例，cookies 存在共享的 userDataDir 中，
    // 因此登录状态对全体用户可见（而非按 user_id 隔离）。优先当前用户记录，
    // 若没有则回退到任意用户的 online 记录，避免其他用户看到"未登录"误判。
    let saved = getPuppeteerAccount('douyin', userId);
    if (!saved) saved = getPuppeteerAccount('douyin');
    if (saved) {
      return { loggedIn: true, nickname: saved.nickname, fromCache: true };
    }
    return { loggedIn: false };
  } catch (e) {
    return { loggedIn: false };
  }
}

/**
 * 检查 Puppeteer 中小红书的登录状态
 * - 如果浏览器已运行，实时检查 browser cookies（检测扫码登录结果）
 * - 浏览器未运行时，查数据库缓存（不启动浏览器）
 * @param {number} userId - 系统用户ID（数据隔离）
 */
async function puppeteerXiaohongshuStatus(userId = 1) {
  try {
    // 如果浏览器已运行，实时检查 cookies（检测扫码登录结果）
    if (browser) {
      try {
        const pages = await browser.pages();
        if (pages && pages.length > 0) {
          const page = pages[0];
          if (!page) { throw new Error('page not available'); }
          // 显式传小红书域名（page.cookies() 不传 url 时只返回当前 page 上下文）
          const cookies = await getCookiesForDomains(page, [
            'https://www.xiaohongshu.com',
            'https://www.xhscdn.com',
          ]);
          if (hasXiaohongshuSession(cookies)) {
            let nickname = '小红书用户';
            try {
              nickname = await page.evaluate(() => {
                const el = document.querySelector('.user-name, .nickname, .avatar-name, [class*="nickname"]');
                return el?.textContent?.trim() || '小红书用户';
              });
            } catch(e) {}
            const ls = await maybeCollectLocalStorage(page, 'xiaohongshu', [
              'https://www.xiaohongshu.com',
            ]).catch(() => null);
            if (ls) savePuppeteerAccount('xiaohongshu', nickname, cookies, userId, ls);
            else savePuppeteerAccount('xiaohongshu', nickname, cookies, userId);
            return { loggedIn: true, nickname };
          }
        }
      } catch(e) {
        // 浏览器连接已断开，清理状态
        browser = null;
        currentPage = null;
      }
    }

    // 浏览器未运行时，查数据库缓存（全局回退，理由同 puppeteerDouyinStatus）
    let saved = getPuppeteerAccount('xiaohongshu', userId);
    if (!saved) saved = getPuppeteerAccount('xiaohongshu');
    if (saved) {
      return { loggedIn: true, nickname: saved.nickname, fromCache: true };
    }
    return { loggedIn: false };
  } catch (e) {
    return { loggedIn: false };
  }
}

/**
 * 将 Puppeteer 账号信息持久化到数据库（按用户隔离）
 * @param {string} platform - 平台
 * @param {string} nickname - 昵称
 * @param {Array} cookies - cookies 数组
 * @param {number} userId - 用户ID
 * @param {Object} [localStorageMap] - 按 origin 保存的 localStorage 会话数据
 */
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
    console.error('[puppeteerBrowser] 保存账号失败:', e.message);
  }
}

/**
 * 获取已保存的 Puppeteer 账号信息
 * @param {string} platform - 平台
 * @param {number} [userId] - 可选；不传则查询任意用户的 online 记录（浏览器全局共享）
 */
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

/**
 * 删除 Puppeteer 账号（退出登录）
 */
async function puppeteerDouyinLogout(userId = 1) {
  try {
    db.prepare("UPDATE puppeteer_accounts SET status='offline', cookies='', updated_at=datetime('now','localtime') WHERE user_id=? AND platform='douyin' AND status='online'").run(userId);
    db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?,?,?,?,?)").run(userId, 'logout', '抖音(Puppeteer)', '已退出登录', 'success');
    const page = await getMainPage();
    try {
      const cookies = await page.cookies();
      for (const c of cookies.filter(c => c.domain.includes('douyin'))) {
        await page.deleteCookie(c);
      }
    } catch(e) {}
    await page.goto(config.douyin.baseUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    return { success: true, message: '抖音(Puppeteer)已退出登录' };
  } catch (e) {
    return { success: false, message: e.message };
  }
}

async function puppeteerXiaohongshuLogout(userId = 1) {
  try {
    db.prepare("UPDATE puppeteer_accounts SET status='offline', cookies='', updated_at=datetime('now','localtime') WHERE user_id=? AND platform='xiaohongshu' AND status='online'").run(userId);
    db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?,?,?,?,?)").run(userId, 'logout', '小红书(Puppeteer)', '已退出登录', 'success');
    // 退出时也只需处理小红书会话（且已置 offline，restoreSession 不会注入），避免先跳抖音
    const page = await getMainPage('xiaohongshu');
    try {
      const cookies = await page.cookies();
      for (const c of cookies.filter(c => c.domain.includes('xiaohongshu'))) {
        await page.deleteCookie(c);
      }
    } catch(e) {}
    await page.goto(config.xiaohongshu.baseUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    return { success: true, message: '小红书(Puppeteer)已退出登录' };
  } catch (e) {
    return { success: false, message: e.message };
  }
}

module.exports = {
  launchBrowser,
  getMainPage,
  closeBrowser,
  getCurrentUrl,
  takeScreenshot,
  randomDelay,
  sleep,
  getCurrentPage: () => currentPage,
  setActiveFingerprint: (fp) => { activeFingerprint = fp; },
  getActiveFingerprint: () => activeFingerprint,
  getContext: () => browser,
  puppeteerDouyinLogin,
  puppeteerXiaohongshuLogin,
  puppeteerDouyinStatus,
  puppeteerXiaohongshuStatus,
  puppeteerDouyinLogout,
  puppeteerXiaohongshuLogout,
  getPuppeteerAccount,
};
