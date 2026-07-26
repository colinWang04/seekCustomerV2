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
  puppeteer: {
    headless: false, // 设为 false 以便看到浏览器操作
    args: [
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--window-size=2200,1300',
      '--disable-blink-features=AutomationControlled',
    ],
    // 使用本地 Chrome 150（你自己的浏览器，指纹完全一致）
    executablePath: process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  },

  // 随机 User-Agent 池（模拟真实 Win/Mac Chrome 用户）
  userAgent: null,  // 默认不固定 UA，改为用 getRandomUA 随机
  userAgents: [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0',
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
