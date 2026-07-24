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
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      // 窗口尺寸必须 > viewport，Windows 窗口装饰会吃掉边距
      '--window-size=2200,1300',
    ],
    // 可设置 Chrome 路径，默认自动查找
    executablePath: undefined,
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
