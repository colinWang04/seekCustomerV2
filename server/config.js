const path = require('path');
const os = require('os');

// 项目根目录（server/config.js 的上一级）
const ROOT = path.join(__dirname, '..');

// 是否 Windows 平台（部分浏览器自动化逻辑有平台差异，如残留进程清理方式）
const IS_WIN = process.platform === 'win32';

// 默认 Chromium/Chrome 可执行路径（可按平台 + 环境变量覆盖）
function defaultChromePath() {
  // 1) 优先环境变量（可显式指定系统 Chrome/Chromium）
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  // 2) Windows 默认：常见系统 Chrome 路径
  if (IS_WIN) return 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  // 3) Linux/macOS 常用路径（找不到时 Playwright/Puppeteer 会回退到自带 Chromium）
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ];
  // 简单探测第一个存在的路径（同步，只跑一次）
  const fs = require('fs');
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  // 找不到系统浏览器 → 返回空串，交给 Playwright/Puppeteer 用自带 Chromium
  return '';
}

// 是否默认无头模式：HEADLESS 显式设置时以它为准；否则 Linux 默认无头，Windows 默认有头
// 有头模式用于本机调试/扫码；无头模式用于云服务器远程部署
function defaultHeadless() {
  if (process.env.HEADLESS !== undefined && process.env.HEADLESS !== '') {
    const v = String(process.env.HEADLESS).toLowerCase();
    return !(v === '0' || v === 'false' || v === 'no');
  }
  return !IS_WIN; // 非 Windows（如 Linux 云服务器）默认无头
}

module.exports = {
  // 服务端口
  port: process.env.PORT || 3000,

  // 数据库路径
  dbPath: process.env.DB_PATH || path.join(ROOT, 'data', 'seek.db'),

  // 截图存储目录
  screenshotDir: process.env.SCREENSHOT_DIR || path.join(ROOT, 'screenshots'),

  // 项目根目录
  rootDir: ROOT,

  // 平台
  isWindows: IS_WIN,

  // social-auto-upload（SAU）Flask 子进程目录
  // 默认 Windows 用 D:\project_workBuddy\social-auto-upload，可被 SAU_DIR 覆盖
  sauDir: process.env.SAU_DIR || (IS_WIN ? 'D:\\project_workBuddy\\social-auto-upload' : path.join(ROOT, 'social-auto-upload')),

  // 浏览器配置（供 Playwright browser.js 使用）
  browser: {
    // 无头模式（云服务器部署需 true）
    headless: defaultHeadless(),
    // Chrome/Chromium 可执行路径（空串 = 使用 Playwright/Puppeteer 自带 Chromium）
    executablePath: defaultChromePath(),
    // 附加启动参数
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
    ],
    // 窗口大小（仅有头模式生效）
    windowSize: '2200,1300',
  },

  // Puppeteer 配置（供 puppeteerBrowser.js 使用）
  // 注意：headless 会跟随全局 HEADLESS 环境变量 / 平台默认
  puppeteer: {
    headless: defaultHeadless(),
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
    ],
    // executablePath 留空 = 使用 puppeteer 自带的 Chromium（与 stealth 插件兼容性最好）
    executablePath: undefined,
  },

  // User-Agent 池（与 puppeteer 自带 Chromium 127 版本匹配）
  userAgent: null,
  userAgents: [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  ],

  // 随机获取 User-Agent
  getRandomUA() {
    return this.userAgents[Math.floor(Math.random() * this.userAgents.length)];
  },

  // 抖音网页版 URL
  douyin: {
    baseUrl: 'https://www.douyin.com',
    searchUrl: 'https://www.douyin.com/search/',
  },

  // 小红书网页版 URL
  xiaohongshu: {
    baseUrl: 'https://www.xiaohongshu.com',
    searchUrl: 'https://www.xiaohongshu.com/search_result?keyword=',
    exploreUrl: 'https://www.xiaohongshu.com/explore/',
    loginUrl: 'https://www.xiaohongshu.com/login',
  },

  // 操作延迟范围（毫秒）- 模拟人类操作
  delays: {
    min: 500,
    max: 2000,
    pageLoad: 3000,
    typing: 100,
    commentAfter: 2000,
  },
};
