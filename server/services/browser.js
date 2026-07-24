const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
puppeteer.use(StealthPlugin());

const config = require('../config');
const db = require('../database');
const path = require('path');
const fs = require('fs');

let browser = null;
let currentPage = null;

/**
 * 确保截图目录存在
 */
function ensureScreenshotDir() {
  if (!fs.existsSync(config.screenshotDir)) {
    fs.mkdirSync(config.screenshotDir, { recursive: true });
  }
}

/**
 * 启动浏览器实例
 * 使用 userDataDir 保持会话，设置更像真人的参数
 */
async function launchBrowser() {
  if (browser && browser.isConnected()) {
    return browser;
  }
  const opts = {
    ...config.puppeteer,
    userDataDir: path.join(__dirname, '..', '..', 'data', 'chrome-user-data'),
  };
  browser = await puppeteer.launch(opts);
  return browser;
}

/**
 * 强制重置浏览器会话（关闭旧浏览器，下次 getMainPage 时会新建）
 * 每次新操作前调用，避免被抖音反爬标记同一会话
 */
async function resetBrowser() {
  try {
    if (currentPage && !currentPage.isClosed()) {
      await currentPage.close();
    }
  } catch(e) { /* ignore */ }
  try {
    if (browser && browser.isConnected()) {
      await browser.close();
    }
  } catch(e) { /* ignore */ }
  browser = null;
  currentPage = null;
  console.log('[browser] 浏览器已关闭，下次操作将新建会话');
}

/**
 * 获取或创建主页面
 */
async function getMainPage() {
  const b = await launchBrowser();
  if (currentPage && !currentPage.isClosed()) {
    return currentPage;
  }
  const pages = await b.pages();
  currentPage = pages[0] || await b.newPage();
  // 设置更像真实用户的 viewport / UA
  try {
    // 视口要大：抖音新版左侧菜单 + 右侧评论侧边栏 + 底部评论区，需要宽高都够
    await currentPage.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
    // 确保页面内容溢出时显示滚动条（抖音部分容器 overflow:hidden 会切掉内容）
    await currentPage.evaluateOnNewDocument(() => {
      const style = document.createElement('style');
      style.textContent = 'html, body { overflow: auto !important; } [class*="fixed"] { max-height: 100vh; overflow-y: auto !important; }';
      document.head.appendChild(style);
    });
    await currentPage.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36');
  } catch (e) { /* ignore */ }
  return currentPage;
}

/**
 * 打开抖音并执行登录
 */
async function startLogin() {
  const page = await getMainPage();
  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(2000);

  // 返回页面 URL 给前端进行手动登录
  return { url: page.url(), message: '请在浏览器中完成抖音扫码/账号登录' };
}

/**
 * 检查登录状态 - 通过 Cookies 判断
 */
async function checkLogin() {
  const page = await getMainPage();
  const cookies = await page.cookies();

  const sessionCookie = cookies.find(c =>
    c.name.includes('sessionid') || c.name.includes('sid') || c.name === 'passport_csrf_token'
  );

  if (sessionCookie) {
    // 保存 cookies 到数据库
    const existing = db.prepare('SELECT id FROM accounts LIMIT 1').get();
    const cookieStr = JSON.stringify(cookies);

    // 获取用户昵称
    let nickname = '抖音用户';
    try {
      nickname = await page.evaluate(() => {
        const el = document.querySelector('.user-info .nickname, .user-name, .user-info span');
        return el ? el.textContent.trim() : '抖音用户';
      });
    } catch (e) {
      // 忽略
    }

    if (existing) {
      db.prepare('UPDATE accounts SET nickname = ?, cookies = ?, status = ?, updated_at = datetime(\'now\',\'localtime\') WHERE id = ?')
        .run(nickname, cookieStr, 'online', existing.id);
    } else {
      db.prepare('INSERT INTO accounts (nickname, cookies, status) VALUES (?, ?, ?)')
        .run(nickname, cookieStr, 'online');
    }

    // 记录日志
    db.prepare('INSERT INTO operation_logs (type, target, content, status) VALUES (?, ?, ?, ?)')
      .run('login', '抖音账号', `登录成功: ${nickname}`, 'success');

    return { loggedIn: true, nickname };
  }

  return { loggedIn: false };
}

/**
 * 恢复登录状态 - 从数据库加载 cookies
 */
async function restoreSession() {
  const account = db.prepare('SELECT * FROM accounts WHERE status = ? LIMIT 1').get('online');
  if (!account) return false;

  const page = await getMainPage();
  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle2', timeout: 30000 });

  const cookies = JSON.parse(account.cookies);
  await page.setCookie(...cookies);

  await page.goto(config.douyin.baseUrl, { waitUntil: 'networkidle2', timeout: 30000 });
  await sleep(2000);

  // 验证登录
  const check = await checkLogin();
  return check.loggedIn;
}

/**
 * 关闭浏览器
 */
async function closeBrowser() {
  if (browser) {
    try { await browser.close(); } catch (e) { /* ignore */ }
    browser = null;
    currentPage = null;
  }
}

/**
 * 获取当前页面 URL
 */
async function getCurrentUrl() {
  const page = await getMainPage();
  return page.url();
}

/**
 * 截屏
 */
async function takeScreenshot(name) {
  ensureScreenshotDir();
  const page = await getMainPage();
  const filePath = path.join(config.screenshotDir, `${name}_${Date.now()}.png`);
  await page.screenshot({ path: filePath, fullPage: false });
  return filePath;
}

/**
 * 随机延迟（模拟人类操作）
 */
function randomDelay(min = config.delays.min, max = config.delays.max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * 通用等待函数（替代已废弃的 page.waitForTimeout）
 * Puppeteer v22+ 移除了 waitForTimeout
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 在页面中模拟人类输入文字
 * @param {Page} page - Puppeteer page
 * @param {string|ElementHandle|null} target - CSS选择器 / ElementHandle / null（使用键盘事件）
 * @param {string} text - 要输入的文字
 */
async function humanType(page, target, text) {
  if (target) {
    // 用 ElementHandle.type（自动聚焦 + 逐字输入，对 contenteditable 和 textarea 都有效）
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
    // target 为 null → 纯键盘输入（适用于已经通过坐标点击聚焦的输入框）
    for (const char of text) {
      await page.keyboard.type(char, { delay: randomDelay(60, 160) });
    }
  }
}

module.exports = {
  launchBrowser,
  getMainPage,
  resetBrowser,
  startLogin,
  checkLogin,
  restoreSession,
  closeBrowser,
  getCurrentUrl,
  takeScreenshot,
  randomDelay,
  sleep,
  humanType,
  getCurrentPage: () => currentPage,
};
