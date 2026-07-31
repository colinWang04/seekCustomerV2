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

const { spawn } = require('child_process');

const app = express();

// 中间件
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 静态文件（前端页面）
app.use(express.static(path.join(__dirname, '..', 'public')));

// social-auto-upload Flask 子进程
let sauProcess = null;
function startSauServer() {
  const sauDir = 'D:\\project_workBuddy\\social-auto-upload';
  sauProcess = spawn('python', ['sau_backend.py'], { cwd: sauDir, stdio: 'pipe' });
  sauProcess.stdout.on('data', d => process.stdout.write('[SAU] ' + d));
  sauProcess.stderr.on('data', d => process.stderr.write('[SAU] ' + d));
  sauProcess.on('close', code => console.log('[SAU] 进程退出, code:', code));
  console.log('[SAU] social-auto-upload Flask 已启动 (:5409)');
}
function stopSauServer() {
  if (sauProcess) { sauProcess.kill(); sauProcess = null; }
}

// API 路由
// 注意顺序：/api/user 和 /api/onboard 必须放在 /api 之前！
// 因为 api.js 挂了全局 authMiddleware，若 /api 先匹配，
// 会拦截 /api/user/login（无 token）导致 401
app.use('/api/user', userRoutes);
app.use('/api/onboard', onboardRoutes);
app.use('/api', apiRoutes);

// 404 处理：返回前端页面（SPA 支持）
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// 启动服务
async function start() {
  startSauServer();
  await new Promise(r => setTimeout(r, 2000)); // 等 SAU 就绪
  app.listen(config.port, () => {
    console.log(`========================================`);
    console.log(`  SeekCustomer V2 服务已启动`);
    console.log(`  http://localhost:${config.port}`);
    console.log(`========================================`);
    console.log(`  数据库: ${config.dbPath}`);
    console.log(`========================================`);
    console.log(`  自动任务需要手动点击「立即执行」才会运行`);
    console.log(`========================================`);
  });
}

start().catch(console.error);

// 优雅退出（同时关闭 Playwright 和 Puppeteer 浏览器，防止 Chrome 进程残留
// 占用 user-data-dir，导致下次启动失败/登录态丢失）
process.on('SIGINT', async () => {
  console.log('\n正在关闭服务...');
  stopSauServer();
  scheduler.stopAllTasks();
  const browserService = require('./services/browser');
  await browserService.closeBrowser();
  try { const pp = require('./services/puppeteerBrowser'); await pp.closeBrowser(); } catch (e) {}
  process.exit(0);
});

process.on('SIGTERM', async () => {
  stopSauServer();
  scheduler.stopAllTasks();
  const browserService = require('./services/browser');
  await browserService.closeBrowser();
  try { const pp = require('./services/puppeteerBrowser'); await pp.closeBrowser(); } catch (e) {}
  process.exit(0);
});
