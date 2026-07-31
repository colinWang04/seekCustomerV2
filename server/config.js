const path = require('path');
const os = require('os');

module.exports = {
  // 服务端口
  port: process.env.PORT || 3000,

  // 数据库路径
  dbPath: path.join(__dirname, '..', 'data', 'seek.db'),

  // 截图存储目录
  screenshotDir: path.join(__dirname, '..', 'screenshots'),

  // Puppeteer 配置
  // 注意：历史版本验证过，此"简单配置"可以正常抓取抖音且不触发滑块/手机号验证。
  // 之前增加的大量反检测 flags 和 UA 伪造反而产生"指纹不一致"，更容易被抖音识别。
  puppeteer: {
    headless: false,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
    ],
    // executablePath 留空 = 使用 puppeteer 自带的 Chromium 127（与 stealth 插件兼容性最好）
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
