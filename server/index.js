const express = require('express');
const path = require('path');
const cors = require('cors');
// 注意：不要设置 process.env.TZ，Windows 上 SQLite 依赖系统时区设置
const config = require('./config');
const db = require('./database');
const apiRoutes = require('./routes/api');
const onboardRoutes = require('./routes/onboard');
const userRoutes = require('./routes/user');
const scheduler = require('./services/scheduler');

const app = express();

// 中间件
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 静态文件（前端页面）
app.use(express.static(path.join(__dirname, '..', 'public')));

// API 路由
app.use('/api', apiRoutes);
app.use('/api/onboard', onboardRoutes);
app.use('/api/user', userRoutes);

// 404 处理：返回前端页面（SPA 支持）
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// 启动服务
async function start() {
  // 启动所有定时任务
  scheduler.startAllScheduledTasks();

  app.listen(config.port, () => {
    console.log(`========================================`);
    console.log(`  SeekCustomer V2 服务已启动`);
    console.log(`  http://localhost:${config.port}`);
    console.log(`========================================`);
    console.log(`  数据库: ${config.dbPath}`);
    console.log(`  截图目录: ${config.screenshotDir}`);
    console.log(`========================================`);
  });
}

start().catch(console.error);

// 优雅退出
process.on('SIGINT', async () => {
  console.log('\n正在关闭服务...');
  scheduler.stopAllTasks();
  const browserService = require('./services/browser');
  await browserService.closeBrowser();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  scheduler.stopAllTasks();
  const browserService = require('./services/browser');
  await browserService.closeBrowser();
  process.exit(0);
});
