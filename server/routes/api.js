const express = require('express');
const router = express.Router();
const browserService = require('../services/browser');
const scraper = require('../services/scraper');
const interactor = require('../services/interactor');
const scheduler = require('../services/scheduler');
const db = require('../database');
const config = require('../config');
const userRouter = require('./user');

// ========================================
// 全局鉴权：所有业务接口都要求登录，
// 数据均与 req.currentUser.id 关联，实现用户数据隔离
// ========================================
router.use(userRouter.authMiddleware);

// 便捷取当前用户ID
function getUserId(req) { return req.currentUser?.id || 1; }

// ========================================
// 抖音账号管理
// ========================================

// 登录 - 打开抖音登录页面（按当前用户实例）
router.post('/auth/login', async (req, res) => {
  try {
    const userId = getUserId(req);
    const result = await browserService.startLogin(userId);
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 检查登录状态
router.get('/auth/status', (req, res) => {
  const userId = getUserId(req);
  // 只查数据库，不启动浏览器
  const account = db.prepare("SELECT * FROM accounts WHERE status = 'online' AND user_id = ? ORDER BY updated_at DESC LIMIT 1").get(userId);
  res.json({
    success: true,
    loggedIn: !!account,
    account: account ? { nickname: account.nickname, status: account.status, updated_at: account.updated_at } : null,
  });
});

// 抖音退出登录
router.post('/auth/logout', async (req, res) => {
  const userId = getUserId(req);
  try {
    const existing = db.prepare('SELECT id FROM accounts WHERE user_id = ? LIMIT 1').get(userId);
    if (existing) {
      db.prepare("UPDATE accounts SET cookies = '', status = 'offline', updated_at = datetime('now','localtime') WHERE id = ?").run(existing.id);
      db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?,?,?,?,?)").run(userId, 'logout', '抖音账号', '已退出登录', 'success');
    }
    // 关闭当前用户的浏览器实例
    const browserService = require('../services/browser');
    await browserService.closeBrowser(userId).catch(() => {});
    res.json({ success: true, message: '抖音已退出登录' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 获取当前浏览器 URL
router.get('/auth/url', async (req, res) => {
  try {
    const userId = getUserId(req);
    const url = await browserService.getCurrentUrl(userId);
    res.json({ success: true, url });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========================================
// 关键词管理
// ========================================

router.get('/keywords', (req, res) => {
  const userId = getUserId(req);
  const page = parseInt(req.query.page) || 1;
  // 注意：parseInt('0') || 20 === 20，因为 0 是 falsy；必须用 ?? 而不是 ||
  const limit = req.query.limit !== undefined ? parseInt(req.query.limit) : 20;

  const total = db.prepare('SELECT COUNT(*) as count FROM keywords WHERE user_id = ?').get(userId).count;

  let data;
  if (limit === 0) {
    data = db.prepare('SELECT * FROM keywords WHERE user_id = ? ORDER BY id DESC').all(userId);
  } else {
    const offset = (page - 1) * limit;
    data = db.prepare('SELECT * FROM keywords WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?').all(userId, limit, offset);
  }

  res.json({ success: true, data, total, page, limit: limit || total });
});

router.post('/keywords', (req, res) => {
  const userId = getUserId(req);
  const { keyword, sort_type = 'general' } = req.body;
  if (!keyword) return res.status(400).json({ success: false, message: '关键词不能为空' });

  const existing = db.prepare('SELECT id FROM keywords WHERE user_id = ? AND keyword = ?').get(userId, keyword);
  if (existing) {
    return res.json({ success: true, data: { id: existing.id }, message: '关键词已存在' });
  }

  const info = db.prepare('INSERT INTO keywords (user_id, keyword, sort_type) VALUES (?, ?, ?)').run(userId, keyword, sort_type);
  const record = db.prepare('SELECT * FROM keywords WHERE id = ?').get(info.lastInsertRowid);
  res.json({ success: true, data: record });
});

router.put('/keywords/:id', (req, res) => {
  const userId = getUserId(req);
  const { keyword, sort_type, status } = req.body;
  const updates = [];
  const params = [];

  if (keyword !== undefined) { updates.push('keyword = ?'); params.push(keyword); }
  if (sort_type !== undefined) { updates.push('sort_type = ?'); params.push(sort_type); }
  if (status !== undefined) { updates.push('status = ?'); params.push(status); }

  if (updates.length === 0) return res.status(400).json({ success: false, message: '没有要更新的字段' });

  params.push(userId, req.params.id);
  db.prepare(`UPDATE keywords SET ${updates.join(', ')} WHERE user_id = ? AND id = ?`).run(...params);
  const record = db.prepare('SELECT * FROM keywords WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  res.json({ success: true, data: record });
});

router.delete('/keywords/:id', (req, res) => {
  const userId = getUserId(req);
  db.prepare('DELETE FROM keywords WHERE id = ? AND user_id = ?').run(req.params.id, userId);
  res.json({ success: true, message: '已删除' });
});

// ========================================
// 视频数据
// ========================================

router.get('/videos', (req, res) => {
  const userId = getUserId(req);
  const { keyword_id, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = `SELECT v.*, (SELECT COUNT(*) FROM video_comments WHERE video_id = v.video_id) as saved_comment_count FROM videos v`;
  let countQuery = 'SELECT COUNT(*) as total FROM videos';
  const params = [];

  // 按当前用户隔离
  query += ' WHERE v.user_id = ?';
  countQuery += ' WHERE user_id = ?';
  params.push(userId);

  if (keyword_id) {
    query += ' AND v.keyword_id = ?';
    countQuery += ' AND keyword_id = ?';
    params.push(keyword_id);
  }

  query += ' ORDER BY v.id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);

  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// ========================================
// 抓取操作
// ========================================

router.post('/scrape', async (req, res) => {
  const userId = getUserId(req);
  const { keyword_id } = req.body;

  try {
    let keyword;
    if (keyword_id) {
      keyword = db.prepare('SELECT * FROM keywords WHERE id = ? AND user_id = ?').get(keyword_id, userId);
      if (!keyword) return res.status(404).json({ success: false, message: '关键词不存在' });
    }

    const keywords = keyword
      ? [keyword.keyword]
      : db.prepare("SELECT keyword FROM keywords WHERE status = 'active' AND user_id = ?").all(userId).map(r => r.keyword);

    if (keywords.length === 0) return res.status(400).json({ success: false, message: '没有可用的关键词' });

    // 异步执行，立即返回
    res.json({ success: true, message: '开始抓取', keywords });

    // 在后台执行（携带 userId 写入数据）
    setImmediate(async () => {
      try {
        await scraper.batchScrape(keywords, userId);
      } catch (e) {
        console.error('抓取失败:', e.message);
      }
    });

  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========================================
// 评论与回复操作
// ========================================

router.post('/comment', async (req, res) => {
  const userId = getUserId(req);
  const { video_id, video_url, content } = req.body;
  if (!video_url && !video_id) return res.status(400).json({ success: false, message: '需要视频ID或URL' });
  if (!content) return res.status(400).json({ success: false, message: '评论内容不能为空' });

  try {
    const url = video_url || `https://www.douyin.com/video/${video_id}`;
    const result = await interactor.commentOnVideo(url, content, userId);

    if (result.success) {
      // 更新视频评论数（模拟+1）
      if (video_id) {
        db.prepare('UPDATE videos SET comment_count = comment_count + 1 WHERE video_id = ? AND user_id = ?').run(video_id, userId);
      }
    }

    res.json({ success: result.success, message: result.message });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/reply', async (req, res) => {
  const userId = getUserId(req);
  const { video_id, video_url, content } = req.body;
  if (!video_url && !video_id) return res.status(400).json({ success: false, message: '需要视频ID或URL' });
  if (!content) return res.status(400).json({ success: false, message: '回复内容不能为空' });

  try {
    const url = video_url || `https://www.douyin.com/video/${video_id}`;
    const result = await interactor.replyToComment(url, content, userId);
    res.json({ success: result.success, message: result.message });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========================================
// 评论/回复模板管理
// ========================================

router.get('/templates', (req, res) => {
  const userId = getUserId(req);
  const page = parseInt(req.query.page) || 1;
  // 注意：parseInt('0') || 12 === 12，因为 0 是 falsy；必须用 ?? 或 !== undefined
  const limit = req.query.limit !== undefined ? parseInt(req.query.limit) : 12;
  const type = req.query.type || '';

  let where = 'WHERE user_id = ?';
  const params = [userId];
  if (type && ['comment', 'reply'].includes(type)) {
    where += ' AND type = ?';
    params.push(type);
  }

  const total = db.prepare(`SELECT COUNT(*) as count FROM templates ${where}`).get(...params).count;

  // limit=0 返回全部（用于下拉选择框等需要全量数据的场景）
  let data;
  if (limit === 0) {
    data = db.prepare(`SELECT * FROM templates ${where} ORDER BY id DESC`).all(...params);
  } else {
    const offset = (page - 1) * limit;
    data = db.prepare(`SELECT * FROM templates ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  }

  res.json({ success: true, data, total, page, limit: limit || total });
});

router.post('/templates', (req, res) => {
  const userId = getUserId(req);
  const { type, name, description, content } = req.body;
  if (!type || !content) return res.status(400).json({ success: false, message: '参数不完整' });

  const info = db.prepare('INSERT INTO templates (user_id, type, name, description, content) VALUES (?, ?, ?, ?, ?)').run(userId, type, name || '', description || '', content);
  const record = db.prepare('SELECT * FROM templates WHERE id = ?').get(info.lastInsertRowid);
  res.json({ success: true, data: record });
});

router.put('/templates/:id', (req, res) => {
  const userId = getUserId(req);
  const { type, name, description, content, status } = req.body;
  const updates = [];
  const params = [];

  if (type !== undefined) { updates.push('type = ?'); params.push(type); }
  if (name !== undefined) { updates.push('name = ?'); params.push(name); }
  if (description !== undefined) { updates.push('description = ?'); params.push(description); }
  if (content !== undefined) { updates.push('content = ?'); params.push(content); }
  if (status !== undefined) { updates.push('status = ?'); params.push(status); }

  if (updates.length === 0) return res.status(400).json({ success: false, message: '没有要更新的字段' });

  params.push(userId, req.params.id);
  db.prepare(`UPDATE templates SET ${updates.join(', ')} WHERE user_id = ? AND id = ?`).run(...params);
  const record = db.prepare('SELECT * FROM templates WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  res.json({ success: true, data: record });
});

router.delete('/templates/:id', (req, res) => {
  const userId = getUserId(req);
  db.prepare('DELETE FROM templates WHERE id = ? AND user_id = ?').run(req.params.id, userId);
  res.json({ success: true, message: '已删除' });
});

// ========================================
// 任务管理
// ========================================

router.get('/tasks', (req, res) => {
  const userId = getUserId(req);
  const tasks = db.prepare(`
    SELECT t.*, tm.content as template_content
    FROM tasks t
    LEFT JOIN templates tm ON t.template_id = tm.id
    WHERE t.user_id = ?
    ORDER BY t.id DESC
  `).all(userId);
  res.json({ success: true, data: tasks });
});

router.post('/tasks', (req, res) => {
  const userId = getUserId(req);
  const { name, type, keyword_ids, template_id, schedule, interval_minutes, max_executions, status, monitor_platform, monitor_ids } = req.body;
  if (!name || !type) return res.status(400).json({ success: false, message: '任务名称和类型不能为空' });

  // monitor_reply 类型：监控具体视频/笔记，用 monitor_ids 而非 keyword_ids
  const isMonitor = type === 'monitor_reply';
  if (!isMonitor && (!Array.isArray(keyword_ids) || keyword_ids.length === 0)) {
    return res.status(400).json({ success: false, message: '请至少关联一个关键词' });
  }
  if (isMonitor && (!Array.isArray(monitor_ids) || monitor_ids.length === 0)) {
    return res.status(400).json({ success: false, message: '请至少添加一个监控目标（视频或笔记）' });
  }

  const info = db.prepare(`
    INSERT INTO tasks (user_id, name, type, keyword_ids, template_id, schedule, interval_minutes, max_executions, status, monitor_platform, monitor_ids)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    name,
    type,
    JSON.stringify(keyword_ids || []),
    template_id || null,
    schedule || '',
    interval_minutes || 0,
    max_executions || 0,
    status || 'active',
    isMonitor ? (monitor_platform || 'douyin') : '',
    JSON.stringify(monitor_ids || [])
  );

  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(info.lastInsertRowid);

  // 如果有设置定时，启动任务
  if (task.schedule || task.interval_minutes > 0) {
    scheduler.startScheduledTask(task);
  }

  res.json({ success: true, data: task });
});

router.put('/tasks/:id', (req, res) => {
  const userId = getUserId(req);
  const { name, type, keyword_ids, template_id, schedule, interval_minutes, max_executions, status, monitor_platform, monitor_ids } = req.body;
  const updates = [];
  const params = [];

  if (name !== undefined) { updates.push('name = ?'); params.push(name); }
  if (type !== undefined) { updates.push('type = ?'); params.push(type); }
  if (keyword_ids !== undefined) { updates.push('keyword_ids = ?'); params.push(JSON.stringify(keyword_ids)); }
  if (template_id !== undefined) { updates.push('template_id = ?'); params.push(template_id); }
  if (monitor_platform !== undefined) { updates.push('monitor_platform = ?'); params.push(monitor_platform); }
  if (monitor_ids !== undefined) { updates.push('monitor_ids = ?'); params.push(JSON.stringify(monitor_ids)); }
  if (schedule !== undefined) { updates.push('schedule = ?'); params.push(schedule); }
  if (interval_minutes !== undefined) { updates.push('interval_minutes = ?'); params.push(interval_minutes); }
  if (max_executions !== undefined) { updates.push('max_executions = ?'); params.push(max_executions); }
  if (status !== undefined) { updates.push('status = ?'); params.push(status); }

  if (updates.length === 0) return res.status(400).json({ success: false, message: '没有要更新的字段' });

  updates.push("updated_at = datetime('now','localtime')");
  params.push(userId, req.params.id);

  db.prepare(`UPDATE tasks SET ${updates.join(', ')} WHERE user_id = ? AND id = ?`).run(...params);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, userId);

  // 如果状态变化或调度变化，重启调度器
  if (task && (status !== undefined || schedule !== undefined || interval_minutes !== undefined)) {
    scheduler.stopScheduledTask(task.id);
    if (task.status === 'active' && (task.schedule || task.interval_minutes > 0)) {
      scheduler.startScheduledTask(task);
    }
  }

  res.json({ success: true, data: task });
});

router.delete('/tasks/:id', (req, res) => {
  const userId = getUserId(req);
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  if (!task) return res.status(404).json({ success: false, message: '任务不存在' });
  scheduler.stopScheduledTask(req.params.id);
  db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(req.params.id, userId);
  res.json({ success: true, message: '已删除' });
});

// 立即执行任务
router.post('/tasks/:id/run', async (req, res) => {
  const userId = getUserId(req);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  if (!task) return res.status(404).json({ success: false, message: '任务不存在' });

  try {
    res.json({ success: true, message: '任务已开始执行' });
    setImmediate(async () => {
      try {
        await scheduler.executeTask(task);
      } catch (e) {
        console.error('任务执行失败:', e.message);
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 手动启动任务关键词检索（只抓取不评论）
router.post('/tasks/:id/scrape', async (req, res) => {
  const userId = getUserId(req);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  if (!task) return res.status(404).json({ success: false, message: '任务不存在' });

  try {
    const keywordIds = JSON.parse(task.keyword_ids || '[]');
    if (keywordIds.length === 0) {
      return res.status(400).json({ success: false, message: '该任务没有关联关键词' });
    }

    const keywords = db.prepare(`SELECT keyword FROM keywords WHERE user_id = ? AND id IN (${keywordIds.map(() => '?').join(',')})`)
      .all(userId, ...keywordIds)
      .map(r => r.keyword);

    if (keywords.length === 0) {
      return res.status(400).json({ success: false, message: '关联的关键词已不存在' });
    }

    res.json({ success: true, message: `开始检索: ${keywords.join(', ')}` });

    setImmediate(async () => {
      try {
        const scraper = require('../services/scraper');
        await scraper.batchScrape(keywords, userId);
      } catch (e) {
        console.error('检索失败:', e.message);
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========================================
// 任务执行记录
// ========================================

router.get('/task-executions', (req, res) => {
  const userId = getUserId(req);
  const { task_id, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM task_executions';
  let countQuery = 'SELECT COUNT(*) as total FROM task_executions';
  const params = [];

  // 按当前用户隔离
  query += ' WHERE user_id = ?';
  countQuery += ' WHERE user_id = ?';
  params.push(userId);

  if (task_id) {
    query += ' AND task_id = ?';
    countQuery += ' AND task_id = ?';
    params.push(task_id);
  }

  query += ' ORDER BY id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);

  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// ========================================
// 操作日志
// ========================================

router.get('/logs', (req, res) => {
  const userId = getUserId(req);
  const { type, page = 1, pageSize = 50 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM operation_logs';
  let countQuery = 'SELECT COUNT(*) as total FROM operation_logs';
  const params = [];

  // 按当前用户隔离
  query += ' WHERE user_id = ?';
  countQuery += ' WHERE user_id = ?';
  params.push(userId);

  if (type) {
    query += ' AND type = ?';
    countQuery += ' AND type = ?';
    params.push(type);
  }

  query += ' ORDER BY id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);

  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// 清空日志
router.delete('/logs', (req, res) => {
  const userId = getUserId(req);
  db.prepare('DELETE FROM operation_logs WHERE user_id = ?').run(userId);
  res.json({ success: true, message: '日志已清空' });
});

// ========================================
// 统计数据
// ========================================

router.get('/stats', (req, res) => {
  const userId = getUserId(req);
  const stats = {
    totalAccounts: db.prepare('SELECT COUNT(*) as c FROM accounts WHERE user_id = ?').get(userId).c,
    totalKeywords: db.prepare('SELECT COUNT(*) as c FROM keywords WHERE user_id = ?').get(userId).c,
    totalVideos: db.prepare('SELECT COUNT(*) as c FROM videos WHERE user_id = ?').get(userId).c,
    totalXhsPosts: db.prepare('SELECT COUNT(*) as c FROM xhs_posts WHERE user_id = ?').get(userId).c,
    totalTemplates: db.prepare('SELECT COUNT(*) as c FROM templates WHERE user_id = ?').get(userId).c,
    totalTasks: db.prepare('SELECT COUNT(*) as c FROM tasks WHERE user_id = ?').get(userId).c,
    activeTasks: db.prepare("SELECT COUNT(*) as c FROM tasks WHERE status = 'active' AND user_id = ?").get(userId).c,
    totalLogs: db.prepare('SELECT COUNT(*) as c FROM operation_logs WHERE user_id = ?').get(userId).c,
    totalComments: db.prepare('SELECT COUNT(*) as c FROM video_comments WHERE user_id = ?').get(userId).c,
    recentLogs: db.prepare('SELECT * FROM operation_logs WHERE user_id = ? ORDER BY id DESC LIMIT 10').all(userId),
  };
  res.json({ success: true, data: stats });
});

// ========================================
// 评论管理
// ========================================

// 提取视频评论
router.post('/comments/fetch', async (req, res) => {
  const userId = getUserId(req);
  const { video_id, video_url } = req.body;
  if (!video_id) return res.status(400).json({ success: false, message: '需要视频ID' });

  try {
    const url = video_url || `https://www.douyin.com/video/${video_id}`;
    res.json({ success: true, message: '开始提取评论' });

    setImmediate(async () => {
      try {
        const commentScraper = require('../services/commentScraper');
        await commentScraper.fetchComments(url, video_id, userId);
      } catch (e) {
        console.error('评论提取失败:', e.message);
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 获取视频评论列表
router.get('/comments', (req, res) => {
  const userId = getUserId(req);
  const { video_id, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM video_comments';
  let countQuery = 'SELECT COUNT(*) as total FROM video_comments';
  const params = [];

  // 按当前用户隔离
  query += ' WHERE user_id = ?';
  countQuery += ' WHERE user_id = ?';
  params.push(userId);

  if (video_id) {
    query += ' AND video_id = ?';
    countQuery += ' AND video_id = ?';
    params.push(video_id);
  }

  query += ' ORDER BY like_count DESC, id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);

  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// ========================================
// 抖音 & 小红书 账号管理（统一走 social-auto-upload）
// ========================================
const { spawn } = require('child_process');
const SAU_DIR = config.sauDir;

// 获取当前用户关联的 SAU 账号列表（仅返回当前用户已显式关联的账号，
// 不做"自动关联"，防止其他用户的账号被共享/泄露）
router.get('/sau/accounts', async (req, res) => {
  try {
    const userId = getUserId(req);
    const r = await fetch('http://127.0.0.1:5409/getAccounts').then(r => r.json());
    // 当前用户已关联的 sau_account_id 集合
    const linked = db.prepare('SELECT sau_account_id FROM user_sau_accounts WHERE user_id = ?').all(userId);
    const linkedIds = new Set(linked.map(l => l.sau_account_id));
    // 只返回当前用户已关联的账号
    const myAccounts = (r.data || []).filter(a => linkedIds.has(a[0]));
    res.json({ success: true, data: myAccounts });
  } catch(e) { res.json({ success: true, data: [] }); }
});

// 关联当前用户到 SAU 账号
// 支持两种调用方式：
//  1) 传 sauAccountId + platform（精确关联）
//  2) 只传 platform（自动匹配该平台最新的账号，扫码登录后使用）
router.post('/sau/accounts/link', async (req, res) => {
  try {
    const userId = getUserId(req);
    let { sauAccountId, platform } = req.body;

    // 未指定账号ID时，按平台自动匹配最新的账号
    if (!sauAccountId && platform) {
      const r = await fetch('http://127.0.0.1:5409/getAccounts').then(r => r.json());
      const ptNum = platform === 'douyin' ? 3 : 1;
      const accounts = (r.data || []).filter(a => a[1] === ptNum).sort((a,b) => b[0] - a[0]);
      const target = accounts[0];
      if (!target) return res.json({ success: false, message: '未找到该平台的账号，请先扫码登录' });
      sauAccountId = target[0];
    }

    if (!sauAccountId) return res.json({ success: false, message: '缺少账号ID' });

    const existing = db.prepare('SELECT id FROM user_sau_accounts WHERE user_id=? AND sau_account_id=?').get(userId, sauAccountId);
    if (!existing) {
      db.prepare('INSERT INTO user_sau_accounts (user_id, sau_account_id, platform) VALUES (?,?,?)').run(userId, sauAccountId, platform || '');
    }
    res.json({ success: true, sauAccountId });
  } catch(e) { res.status(500).json({ success: false, message: e.message }); }
});

// 取消关联
router.delete('/sau/accounts/unlink', (req, res) => {
  try {
    const userId = getUserId(req);
    const { sauAccountId } = req.body;
    db.prepare('DELETE FROM user_sau_accounts WHERE user_id=? AND sau_account_id=?').run(userId, sauAccountId);
    res.json({ success: true });
  } catch(e) { res.status(500).json({ success: false, message: e.message }); }
});

// 删除账号（仅当前用户关联的账号可删，同时删除关联和操作日志）
router.delete('/sau/account/:id', async (req, res) => {
  try {
    const userId = getUserId(req);
    const sauAccountId = parseInt(req.params.id, 10);
    // 校验归属：只能删除当前用户关联的账号（防越权删除他人账号）
    const link = db.prepare('SELECT id FROM user_sau_accounts WHERE user_id=? AND sau_account_id=?').get(userId, sauAccountId);
    if (!link) return res.status(404).json({ success: false, message: '该账号未关联到当前用户' });
    await fetch(`http://127.0.0.1:5409/deleteAccount?id=${sauAccountId}`);
    db.prepare('DELETE FROM user_sau_accounts WHERE user_id=? AND sau_account_id=?').run(userId, sauAccountId);
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?,?,?,?,?,?)')
      .run(userId, 'sau_delete', 'SAU账号', `删除账号: ${sauAccountId}`, 'success', '');
    res.json({ success: true });
  } catch(e) { res.status(500).json({ success: false, message: e.message }); }
});

// 小红书登录（SAU CLI 打开浏览器，出示二维码等待扫码）
router.post('/xhs/login', async (req, res) => {
  try {
    const userId = getUserId(req);
    const accountName = req.body.accountName || 'xiaohongshu_creator';
    const sau = require('../services/sauClient');
    // 先检查当前用户是否已关联小红书账号
    const accounts = await getMySauAccounts(userId);
    if (accounts.some(a => a.type === 1)) {
      return res.json({ success: true, loggedIn: true, message: '小红书已登录' });
    }
    // 启动 SAU CLI 登录（后台运行）
    const proc = spawn('python', ['-m', 'sau_cli', 'xiaohongshu', 'login', '--account', accountName], {
      cwd: SAU_DIR, detached: true, stdio: 'ignore'
    });
    proc.unref();
    res.json({ success: true, loggedIn: false, message: '已打开浏览器，请在浏览器中扫描二维码登录小红书' });
  } catch(e) {
    res.status(500).json({ success: false, message: '登录启动失败: ' + e.message });
  }
});

// 抖音登录
router.post('/douyin/login', async (req, res) => {
  try {
    const userId = getUserId(req);
    const accountName = req.body.accountName || 'douyin_creator';
    const sau = require('../services/sauClient');
    const accounts = await getMySauAccounts(userId);
    if (accounts.some(a => a.type === 3)) {
      return res.json({ success: true, loggedIn: true, message: '抖音已登录' });
    }
    const proc = spawn('python', ['-m', 'sau_cli', 'douyin', 'login', '--account', accountName], {
      cwd: SAU_DIR, detached: true, stdio: 'ignore'
    });
    proc.unref();
    res.json({ success: true, loggedIn: false, message: '已打开浏览器，请在浏览器中扫描二维码登录抖音' });
  } catch(e) {
    res.status(500).json({ success: false, message: '登录启动失败: ' + e.message });
  }
});

// 获取当前用户在 SAU 服务器上已关联的账号（按 user_sau_accounts 过滤，防止跨用户泄露）
async function getMySauAccounts(userId) {
  const sau = require('../services/sauClient');
  const linked = db.prepare('SELECT sau_account_id FROM user_sau_accounts WHERE user_id = ?').all(userId);
  if (linked.length === 0) return [];
  // 统一转成数字比较，避免 SQLite 存字符串 "4" 而 getValidAccounts 返回数字 4 导致的 Set.has 失配
  const linkedIds = new Set(linked.map(l => Number(l.sau_account_id)));
  const accounts = await sau.getValidAccounts();
  return accounts.filter(a => linkedIds.has(Number(a.id)));
}

// 抖音登录状态（仅当前用户关联的账号）
router.get('/douyin/status', async (req, res) => {
  try {
    const userId = getUserId(req);
    const accounts = await getMySauAccounts(userId);
    const dyAccount = accounts.find(a => a.type === 3); // type=3 抖音
    res.json({ success: true, loggedIn: !!dyAccount, account: dyAccount || null });
  } catch(e) { res.json({ success: true, loggedIn: false }); }
});

// 抖音退出登录
router.post('/douyin/logout', async (req, res) => {
  try {
    const sau = require('../services/sauClient');
    const accounts = await sau.getAccounts();
    if (accounts.code === 200 && accounts.data) {
      for (const a of accounts.data) {
        if (a[1] === 3) { await sau.deleteAccount(a[0]); }
      }
    }
    db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?,?,?,?,?)").run(getUserId(req), 'logout', '抖音', '已退出登录', 'success');
    res.json({ success: true, message: '抖音已退出登录' });
  } catch(e) { res.status(500).json({ success: false, message: e.message }); }
});

// ========================================
// 小红书 & 抖音 — 社交功能（走 SAU /social/*）
// ========================================

// 小红书登录（始终打开浏览器，由前端 _xhsLoginInProgress 控制防重复）
router.post('/xhs/login', async (req, res) => {
  try {
    const result = await xhs.xhsLogin();
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 检查小红书登录状态（仅当前用户关联的账号）
router.get('/xhs/status', async (req, res) => {
  try {
    const userId = getUserId(req);
    const accounts = await getMySauAccounts(userId);
    const xhsAccount = accounts.find(a => a.type === 1); // type=1 小红书
    const loggedIn = !!xhsAccount;
    res.json({
      success: true, loggedIn,
      account: loggedIn ? {
        id: xhsAccount.id,
        nickname: xhsAccount.userName,
        platform: 'xiaohongshu',
        filePath: xhsAccount.filePath,
      } : null,
    });
  } catch (e) {
    res.json({ success: true, loggedIn: false, account: null });
  }
});

// 捕获小红书浏览器登录态（social-auto-upload 管理，轮询 /getValidAccounts）
router.post('/xhs/capture-session', async (req, res) => {
  try {
    const sau = require('../services/sauClient');
    const accounts = await sau.getValidAccounts();
    const xhsAccount = accounts.find(a => a.type === 1);
    res.json({ success: true, loggedIn: !!xhsAccount, account: xhsAccount || null });
  } catch (e) {
    res.json({ success: true, loggedIn: false });
  }
});

// 小红书退出登录（通过 social-auto-upload 删除账号）
router.post('/xhs/logout', async (req, res) => {
  try {
    const sau = require('../services/sauClient');
    const accounts = await sau.getAccounts();
    if (accounts.code === 200 && accounts.data) {
      for (const a of accounts.data) {
        if (a[1] === 1) {  // type=1 小红书
          await sau.deleteAccount(a[0]);
        }
      }
    }
    db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status) VALUES (?,?,?,?,?)").run(getUserId(req), 'logout', '小红书', '已退出登录（social-auto-upload）', 'success');
    res.json({ success: true, message: '小红书已退出登录' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 搜索小红书帖子（异步：立即返回，后台执行）
// 已改为 Playwright（xhsScraper.searchPosts），与抖音抓取同框架
router.post('/xhs/search', async (req, res) => {
  const userId = getUserId(req);
  const { keyword } = req.body;
  if (!keyword) return res.status(400).json({ success: false, message: '请输入关键词' });
  res.json({ success: true, message: '开始搜索小红书: ' + keyword, code: 200, data: null });
  setImmediate(async () => {
    try {
      const xhs = require('../services/xhsScraper');
      const posts = await xhs.searchPosts(keyword, 20, userId);
      console.log(`[xhs/search] "${keyword}" 搜索完成: ${posts.length} 条`);
    } catch (e) { console.error('[xhs/search] 失败:', e.message); }
  });
});

// 获取帖子详情（已改为 Playwright xhsScraper.fetchPostDetail）
// 抓取成功后会把图片下载到本地，解决小红书签名 URL 过期导致图片无法显示的问题
router.post('/xhs/detail', async (req, res) => {
  const userId = getUserId(req);
  const { post_id } = req.body;
  if (!post_id) return res.status(400).json({ success: false, message: '需要帖子ID' });
  try {
    const xhs = require('../services/xhsScraper');
    const detail = await xhs.fetchPostDetail(post_id, userId);
    // 尝试把新抓取的图片本地化，避免签名 URL 过期
    try { await localizeXhsImages(post_id, detail); } catch (e) {
      console.error('[xhs/detail] 图片本地化失败:', e.message);
    }
    res.json({ code: 200, data: detail });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * 把小红书帖子的远程图片下载到本地服务器，并更新数据库 images 为本地 URL。
 * 小红书 CDN 的签名 URL 会过期（403），本地化后 App/网页可永久加载。
 */
async function localizeXhsImages(postId, detail) {
  const fs = require('fs');
  const path = require('path');
  const https = require('https');
  const http = require('http');

  // 提取图片 URL 列表（兼容字符串 JSON 或数组）
  let urls = [];
  const imgs = detail && detail.images;
  if (Array.isArray(imgs)) urls = imgs.filter(u => typeof u === 'string');
  else if (typeof imgs === 'string' && imgs.trim().startsWith('[')) {
    try { urls = JSON.parse(imgs).filter(u => typeof u === 'string'); } catch (e) { urls = []; }
  }
  if (urls.length === 0) return;

  const dir = path.join(__dirname, '..', '..', 'public', 'data', 'xhs_images');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  // 提取 postId 前缀做目录，避免重名覆盖
  const safeId = String(postId).replace(/[^a-zA-Z0-9]/g, '_').slice(0, 40);
  const postDir = path.join(dir, safeId);
  if (!fs.existsSync(postDir)) fs.mkdirSync(postDir, { recursive: true });

  const localUrls = [];
  for (let i = 0; i < urls.length; i++) {
    const remoteUrl = urls[i];
    const ext = (remoteUrl.match(/\.(png|jpg|jpeg|webp|gif)(\?|$)/i) || [])[1] || 'png';
    const filename = `${i}_${Date.now()}.${ext}`;
    const filepath = path.join(postDir, filename);
    try {
      await downloadRemote(remoteUrl, filepath, http, https);
      localUrls.push(`/data/xhs_images/${safeId}/${filename}`);
    } catch (e) {
      console.log(`[xhs] 图片下载失败 ${i}: ${e.message}`);
    }
  }

  if (localUrls.length > 0) {
    db.prepare('UPDATE xhs_posts SET images = ? WHERE post_id = ?')
      .run(JSON.stringify(localUrls), postId);
    console.log(`[xhs] 帖子 ${postId} 图片已本地化: ${localUrls.length} 张`);
  }
}

/** 下载远程资源到本地文件（处理重定向） */
function downloadRemote(remoteUrl, filepath, http, https) {
  const mod = remoteUrl.startsWith('https') ? https : http;
  return new Promise((resolve, reject) => {
    const fs = require('fs');
    const done = (resp) => {
      const chunks = [];
      resp.on('data', c => chunks.push(c));
      resp.on('end', () => { fs.writeFileSync(filepath, Buffer.concat(chunks)); resolve(); });
      resp.on('error', reject);
    };
    mod.get(remoteUrl, (r) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
        const redirectUrl = r.headers.location;
        const redirectMod = redirectUrl.startsWith('https') ? https : http;
        redirectMod.get(redirectUrl, done).on('error', reject);
      } else if (r.statusCode === 200) {
        done(r);
      } else {
        reject(new Error('HTTP ' + r.statusCode));
      }
    }).on('error', reject);
  });
}

// 获取帖子评论（已改为 Playwright xhsScraper.fetchComments）
router.post('/xhs/comments/fetch', async (req, res) => {
  const userId = getUserId(req);
  const { post_id } = req.body;
  if (!post_id) return res.status(400).json({ success: false, message: '需要帖子ID' });
  try {
    const xhs = require('../services/xhsScraper');
    const comments = await xhs.fetchComments(post_id, userId);
    res.json({ code: 200, success: true, data: { comments }, count: comments.length });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 提交评论（已改为 Playwright xhsScraper.commentOnPost，与抖音评论同框架）
router.post('/xhs/comment', async (req, res) => {
  const userId = getUserId(req);
  const { post_id, content } = req.body;
  if (!post_id || !content) return res.status(400).json({ success: false, message: '参数不完整' });
  try {
    const xhs = require('../services/xhsScraper');
    const result = await xhs.commentOnPost(post_id, content, userId);
    res.json({ success: result.success, message: result.message, code: result.success ? 200 : 500 });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 回复评论（已改为 Playwright xhsScraper.replyToComment，与评论同框架）
router.post('/xhs/reply', async (req, res) => {
  const userId = getUserId(req);
  const { post_id, comment_id, content } = req.body;
  if (!post_id || !content) return res.status(400).json({ success: false, message: '参数不完整' });
  try {
    const xhs = require('../services/xhsScraper');
    const result = await xhs.replyToComment(post_id, content, comment_id || null, userId);
    res.json({ success: result.success, message: result.message, code: result.success ? 200 : 500 });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 关注用户（通过 SAU /social/follow）
router.post('/xhs/follow', async (req, res) => {
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ success: false, message: '需要用户ID' });
  try {
    const sau = require('../services/sauSocialClient');
    const result = await sau.xhsFollow(user_id);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 搜索用户（通过 SAU /social/searchUsers）
router.post('/xhs/search-users', async (req, res) => {
  const { keyword, page } = req.body;
  if (!keyword) return res.status(400).json({ success: false, message: '请输入关键词' });
  try {
    const sau = require('../services/sauSocialClient');
    const result = await sau.xhsSearchUsers(keyword, page || 1);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 小红书帖子列表（从本地 DB 读取）
router.get('/xhs/posts', (req, res) => {
  const userId = getUserId(req);
  const { keyword, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = `SELECT p.*,
    (SELECT COUNT(*) FROM xhs_comments WHERE post_id = p.post_id) as saved_comment_count
    FROM xhs_posts p`;
  let countQuery = 'SELECT COUNT(*) as total FROM xhs_posts';
  const params = [];
  query += ' WHERE p.user_id = ?';
  countQuery += ' WHERE user_id = ?';
  params.push(userId);
  if (keyword) { query += ' AND p.keyword = ?'; countQuery += ' AND keyword = ?'; params.push(keyword); }
  query += ' ORDER BY p.id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);
  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// 小红书帖子详情（按ID，从本地 DB）
router.get('/xhs/post/:id', (req, res) => {
  const userId = getUserId(req);
  const post = db.prepare('SELECT * FROM xhs_posts WHERE post_id = ? AND user_id = ?').get(req.params.id, userId);
  res.json(post ? { success: true, data: post } : { success: false, message: '帖子不存在' });
});

// 在浏览器中打开帖子（点击标题调用；Playwright 打开小红书帖子页）
router.get('/xhs/open-post/:id', async (req, res) => {
  const userId = getUserId(req);
  const postId = req.params.id;
  try {
    const post = db.prepare('SELECT * FROM xhs_posts WHERE post_id = ? AND user_id = ?').get(postId, userId);
    const xsecToken = post?.xsec_token || '';
    const url = xsecToken
      ? `https://www.xiaohongshu.com/explore/${postId}?xsec_token=${xsecToken}`
      : `https://www.xiaohongshu.com/explore/${postId}`;
    const xhs = require('../services/xhsScraper');
    await xhs.openPostInBrowser(url);
    res.json({ success: true, message: '已在浏览器中打开帖子', url });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 小红书评论列表（从本地 DB）
router.get('/xhs/comments', (req, res) => {
  const userId = getUserId(req);
  const { post_id, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM xhs_comments';
  let countQuery = 'SELECT COUNT(*) as total FROM xhs_comments';
  const params = [];
  query += ' WHERE user_id = ?';
  countQuery += ' WHERE user_id = ?';
  params.push(userId);
  if (post_id) { query += ' AND post_id = ?'; countQuery += ' AND post_id = ?'; params.push(post_id); }
  query += ' ORDER BY like_count DESC, id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);
  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// ==================== 抖音社交功能（走 SAU /social/*）====================

// 搜索抖音视频（使用 Playwright scraper，原生的抖音抓取方式）
router.post('/douyin/search', async (req, res) => {
  const userId = getUserId(req);
  const { keyword } = req.body;
  if (!keyword) return res.status(400).json({ success: false, message: '请输入关键词' });
  res.json({ success: true, message: '开始搜索抖音: ' + keyword });
  setImmediate(async () => {
    try {
      const scraper = require('../services/scraper');
      await scraper.searchAndScrape(keyword, { userId });
      console.log(`[douyin/search] "${keyword}" 抓取完成`);
    } catch (e) { console.error('[douyin/search] 失败:', e.message); }
  });
});

// 获取抖音视频详情
router.post('/douyin/detail', async (req, res) => {
  const { video_url } = req.body;
  if (!video_url) return res.status(400).json({ success: false, message: '需要视频URL' });
  try {
    const sau = require('../services/sauSocialClient');
    const result = await sau.dyDetail(video_url);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 获取抖音评论
router.post('/douyin/comments/fetch', async (req, res) => {
  const { video_url, cursor, maxComments } = req.body;
  if (!video_url) return res.status(400).json({ success: false, message: '需要视频URL' });
  try {
    const sau = require('../services/sauSocialClient');
    const result = await sau.dyComments(video_url, cursor || '', maxComments || 50);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 提交抖音评论
router.post('/douyin/comment', async (req, res) => {
  const { video_url, content } = req.body;
  if (!video_url || !content) return res.status(400).json({ success: false, message: '参数不完整' });
  try {
    const sau = require('../services/sauSocialClient');
    const result = await sau.dyComment(video_url, content);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 抖音关注用户
router.post('/douyin/follow', async (req, res) => {
  const { user_url } = req.body;
  if (!user_url) return res.status(400).json({ success: false, message: '需要用户链接' });
  try {
    const sau = require('../services/sauSocialClient');
    const result = await sau.dyFollow(user_url);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 抖音发送私信
router.post('/douyin/message', async (req, res) => {
  const { user_url, content } = req.body;
  if (!user_url || !content) return res.status(400).json({ success: false, message: '参数不完整' });
  try {
    const sau = require('../services/sauSocialClient');
    const result = await sau.dyMessage(user_url, content);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========================================
// 地图商户查询
// ========================================

const mapScraper = require('../services/mapScraper');

// 百度地图搜索
router.post('/map/baidu', async (req, res) => {
  const userId = getUserId(req);
  const { keyword, city } = req.body;
  if (!keyword || !city) return res.status(400).json({ success: false, message: '需要关键词和城市' });
  try {
    res.json({ success: true, message: `开始搜索百度地图: ${keyword} ${city}` });
    setImmediate(() => { mapScraper.searchBaidu(keyword, city, userId).catch(e => console.error('百度搜索失败:', e.message)); });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 高德地图搜索
router.post('/map/amap', async (req, res) => {
  const userId = getUserId(req);
  const { keyword, city } = req.body;
  if (!keyword || !city) return res.status(400).json({ success: false, message: '需要关键词和城市' });
  try {
    res.json({ success: true, message: `开始搜索高德地图: ${keyword} ${city}` });
    setImmediate(() => { mapScraper.searchAmap(keyword, city, userId).catch(e => console.error('高德搜索失败:', e.message)); });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 商户列表
router.get('/map/merchants', (req, res) => {
  const userId = getUserId(req);
  const { keyword, city, source, wechat_status, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM merchants WHERE user_id = ?';
  let countQuery = 'SELECT COUNT(*) as total FROM merchants WHERE user_id = ?';
  const params = [userId];
  if (keyword) { query += ' AND keyword = ?'; countQuery += ' AND keyword = ?'; params.push(keyword); }
  if (city) { query += ' AND city = ?'; countQuery += ' AND city = ?'; params.push(city); }
  if (source) { query += ' AND source = ?'; countQuery += ' AND source = ?'; params.push(source); }
  if (wechat_status) { query += ' AND wechat_status = ?'; countQuery += ' AND wechat_status = ?'; params.push(wechat_status); }
  query += ' ORDER BY id DESC LIMIT ? OFFSET ?';
  params.push(parseInt(pageSize), offset);
  const total = db.prepare(countQuery).get(...params.slice(0, params.length - 2))?.total || 0;
  const data = db.prepare(query).all(...params);
  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// 删除商户（按来源）
router.delete('/map/merchants', (req, res) => {
  const userId = getUserId(req);
  const { source } = req.query;
  if (!source) return res.status(400).json({ success: false, message: '需要指定来源(source)' });
  try {
    const result = db.prepare('DELETE FROM merchants WHERE user_id = ? AND source = ?').run(userId, source);
    db.prepare('DELETE FROM operation_logs WHERE user_id = ? AND content LIKE ?').run(userId, `%${source}%`);
    res.json({ success: true, message: `已删除 ${result.changes} 条${source}商户数据` });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========================================
// AI 创作 - 文生图 & 视频仿制
// ========================================

const cloudGen = require('../services/cloudGen');

// 保存腾讯云凭证
router.post('/gen/credentials', async (req, res) => {
  const { secretId, secretKey } = req.body;
  if (!secretId || !secretKey) return res.status(400).json({ success: false, message: '需要 secretId 和 secretKey' });
  try {
    cloudGen.saveCredentials(secretId, secretKey);
    res.json({ success: true, message: '凭证已保存' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 文生图 - 提交任务
router.post('/gen/image', async (req, res) => {
  const userId = getUserId(req);
  const { prompt } = req.body;
  if (!prompt) return res.status(400).json({ success: false, message: '需要提示词' });
  try {
    const taskId = await cloudGen.submitTask('image', prompt, { userId });
    res.json({ success: true, message: '已加入生成队列', taskId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 视频生成 - 提交任务
router.post('/gen/video', async (req, res) => {
  const userId = getUserId(req);
  const { prompt, theme } = req.body;
  const cleanPrompt = (theme || prompt || '').trim();
  if (!cleanPrompt) return res.status(400).json({ success: false, message: '需要视频主题描述' });
  try {
    const taskId = await cloudGen.submitTask('video', cleanPrompt, { userId });
    res.json({ success: true, message: '已加入生成队列，视频生成较慢请耐心等待', taskId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 查询任务状态
router.get('/gen/result/:taskId', (req, res) => {
  const task = cloudGen.getTask(req.params.taskId, getUserId(req));
  if (task) {
    res.json({ success: true, ...task });
  } else {
    res.json({ success: true, status: 'not_found' });
  }
});

// 获取队列状态
router.get('/gen/queue', (req, res) => {
  const list = cloudGen.getQueueStatus(getUserId(req));
  res.json({ success: true, data: list });
});

// GET /api/gen/latest-image - 获取最近一张成功生成的图片（用于嵌入帖子）
router.get('/gen/latest-image', (req, res) => {
  const img = cloudGen.getLatestImage(getUserId(req));
  if (!img) return res.json({ success: true, data: null });
  res.json({ success: true, data: img });
});

// POST /api/gen/download-image - 把远程图片下载到本地，返回本地可访问的 URL
//   body: { url: 'https://...' } 或 { taskId: 'img_xxx' }
router.post('/gen/download-image', async (req, res) => {
  try {
    let remoteUrl = req.body.url;
    if (!remoteUrl && req.body.taskId) {
      const t = cloudGen.getTask(req.body.taskId);
      if (!t || !t.resultUrl) return res.status(400).json({ success: false, message: '找不到该任务的图片' });
      remoteUrl = t.resultUrl;
    }
    if (!remoteUrl) return res.status(400).json({ success: false, message: '需要 url 或 taskId' });

    const fs = require('fs');
    const path = require('path');
    const dir = path.join(__dirname, '..', '..', 'public', 'data', 'images');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    // 用时间戳生成唯一文件名
    const ext = (remoteUrl.match(/\.(png|jpg|jpeg|webp|gif)(\?|$)/i) || [])[1] || 'png';
    const filename = `post_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.${ext}`;
    const filepath = path.join(dir, filename);

    // 用原生 https/http 下载
    const mod = remoteUrl.startsWith('https') ? require('https') : require('http');
    await new Promise((resolve, reject) => {
      mod.get(remoteUrl, (r) => {
        if (r.statusCode && r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
          // 处理重定向
          const redirectMod = r.headers.location.startsWith('https') ? require('https') : require('http');
          redirectMod.get(r.headers.location, (r2) => {
            const chunks = [];
            r2.on('data', c => chunks.push(c));
            r2.on('end', () => { fs.writeFileSync(filepath, Buffer.concat(chunks)); resolve(); });
            r2.on('error', reject);
          }).on('error', reject);
        } else if (r.statusCode === 200) {
          const chunks = [];
          r.on('data', c => chunks.push(c));
          r.on('end', () => { fs.writeFileSync(filepath, Buffer.concat(chunks)); resolve(); });
          r.on('error', reject);
        } else {
          reject(new Error('HTTP ' + r.statusCode));
        }
      }).on('error', reject);
    });

    const localUrl = '/data/images/' + filename;
    res.json({ success: true, data: { localUrl, path: filepath, remoteUrl } });
  } catch (e) {
    console.error('[download-image] 失败:', e.message);
    res.status(500).json({ success: false, message: '下载图片失败: ' + e.message });
  }
});

// ========================================
// AI 生成帖子（小红书/抖音）
// ========================================

// POST /api/gen/post - 用 LLM 生成帖子内容，保存到数据库
router.post('/gen/post', async (req, res) => {
  const { keywords } = req.body;
  if (!keywords || !keywords.trim()) return res.status(400).json({ success: false, message: '需要关键词' });

  try {
    // 用配置的 LLM 生成帖子内容（如果未配置则用模板）
    let title = '', content = '', hashtags = [], coverDesc = '';
    const provider = process.env.LLM_PROVIDER;
    const apiKey = process.env.LLM_API_KEY;

    if (provider && apiKey) {
      // 有 LLM 配置 → 调用大模型生成
      const baseUrl = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
      const model = process.env.LLM_MODEL || 'gpt-3.5-turbo';
      const promptTemplate = `你是一个专业的小红书内容创作者。请根据以下关键词，生成一篇小红书种草帖子。
关键词：${keywords}

请按以下格式返回：
---
标题：[吸引眼球的标题]
正文：[正文内容，使用小红书风格，适当使用emoji，分段清晰]
话题标签：[#标签1 #标签2 #标签3 ...]
封面描述：[封面图的描述，用于AI绘图]
---

要求：
- 标题要吸引眼球，有数字或疑问更有吸引力
- 正文使用小红书风格，适当使用emoji，每段不要超过3行
- 至少3个相关话题标签
- 封面描述用于AI生成配图，描述要详细`;

      const response = await new Promise((resolve, reject) => {
        const https = require(baseUrl.startsWith('https') ? 'https' : 'http');
        const body = JSON.stringify({
          model, messages: [{ role: 'user', content: promptTemplate }],
          max_tokens: 1200, temperature: 0.8
        });
        const req = https.request(baseUrl + '/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey }
        }, (resp) => {
          let data = '';
          resp.on('data', c => data += c);
          resp.on('end', () => { try { resolve(JSON.parse(data)); } catch(e) { reject(e); } });
        });
        req.on('error', reject);
        req.write(body);
        req.end();
      });

      if (response.choices && response.choices[0]) {
        const text = response.choices[0].message.content;
        // 解析结构化输出
        const titleMatch = text.match(/标题[：:]\s*(.+)/);
        if (titleMatch) title = titleMatch[1].trim();
        const bodyMatch = text.match(/正文[：:]\s*([\s\S]*?)(?=话题标签|$)/);
        if (bodyMatch) content = bodyMatch[1].trim();
        const tagMatch = text.match(/话题标签[：:]\s*([^\n]+)/);
        if (tagMatch) hashtags = tagMatch[1].trim().split(/\s+/).filter(Boolean);
        const coverMatch = text.match(/封面描述[：:]\s*(.+)/);
        if (coverMatch) coverDesc = coverMatch[1].trim();
      }
    }

    // 如果 LLM 未配置或解析失败，使用模板生成
    if (!title) {
      title = '【' + keywords + '】看完这篇你就懂了！';
      content = '姐妹们！今天要给大家安利一个宝藏！\n\n' +
        '关于 **' + keywords + '**，我真的忍不住要分享出来~' +
        '\n\n我也是踩了好多坑才发现的，用了之后真的回不去了！' +
        '\n\n如果你也在找，一定要试试看！' +
        '\n\n有问题的姐妹欢迎评论区问我~关注我获取更多分享！';
      hashtags = ['#' + keywords.replace(/[,，、]/g, ' #')];
      coverDesc = keywords + '相关的精美展示图';
    }

    // 保存到数据库（归属当前用户）
    const result = db.prepare(
      `INSERT INTO generated_posts (user_id, keywords, prompt, title, content, hashtags, cover_desc, image_url, platform, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'xiaohongshu', 'draft')`
    ).run(getUserId(req), keywords, keywords, title, content, JSON.stringify(hashtags), coverDesc, req.body.imageUrl || null);

    const post = db.prepare('SELECT * FROM generated_posts WHERE id = ?').get(result.lastInsertRowid);

    res.json({ success: true, data: post });
  } catch (error) {
    console.error('生成帖子失败:', error.message);
    res.status(500).json({ success: false, message: '生成失败: ' + error.message });
  }
});

// GET /api/gen/posts - 获取已生成的帖子列表
router.get('/gen/posts', (req, res) => {
  const userId = getUserId(req);
  const page = parseInt(req.query.page) || 1;
  // 注意：parseInt('0') || 20 === 20，因为 0 是 falsy
  const limit = req.query.limit !== undefined ? parseInt(req.query.limit) : 20;
  const offset = (page - 1) * limit;
  const total = db.prepare('SELECT COUNT(*) as count FROM generated_posts WHERE user_id = ?').get(userId).count;
  const data = db.prepare('SELECT * FROM generated_posts WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?').all(userId, limit, offset);
  res.json({ success: true, data, total, page, limit });
});

// DELETE /api/gen/posts/:id - 删除帖子
router.delete('/gen/posts/:id', (req, res) => {
  const userId = getUserId(req);
  db.prepare('DELETE FROM generated_posts WHERE id = ? AND user_id = ?').run(req.params.id, userId);
  res.json({ success: true });
});

// POST /api/gen/publish/:id - 发布帖子（通过 social-auto-upload）
router.post('/gen/publish/:id', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM generated_posts WHERE id = ? AND user_id = ?').get(req.params.id, getUserId(req));
    if (!post) return res.status(404).json({ success: false, message: '帖子不存在' });

    const sau = require('../services/sauClient');
    const path = require('path'); const fs = require('fs');

    // 1. 查找可用的小红书账号（不验证，加快速度）
    const accResp = await fetch('http://127.0.0.1:5409/getAccounts').then(r => r.json());
    const xhsAccount = (accResp.data || []).find(a => a[1] === 1 && a[4] === 1);
    if (!xhsAccount) {
      return res.json({ success: false, message: '没有可用的小红书账号，请先在"多媒体账号管理"中登录。' });
    }

    // 2. 上传图片到 SAU（通过 sauClient，已修复 Content-Type boundary）
    const fileList = [];
    if (post.image_url) {
      const localPath = path.join(__dirname, '..', '..', 'public', post.image_url.replace(/^\//, ''));
      if (fs.existsSync(localPath)) {
        const fileBuffer = fs.readFileSync(localPath);
        const upResult = await sau.uploadSave(fileBuffer, path.basename(localPath));
        console.log('[publish] 上传图片:', JSON.stringify(upResult));
        // SAU 保存时加了 UUID 前缀，实际存在 filepath 字段
        const fileUuid = upResult?.data?.filepath || upResult?.data?.filename || upResult?.filepath || upResult?.filename;
        if (fileUuid) fileList.push(fileUuid);
      }
    }

    // 3. 调用 SAU 发布接口
    console.log('[publish] fileList:', fileList, 'account:', xhsAccount[2]);
    const pubResp = await fetch('http://127.0.0.1:5409/postVideo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileList,
        accountList: [xhsAccount[2]],
        type: 1, // 小红书
        title: post.title || '',
        desc: post.content || '',
        tags: [],
        isNote: fileList.length > 0,  // 有图片就是图文笔记
        category: 0,
        enableTimer: false,
      }),
    });
    const pubResult = await pubResp.json();
    console.log('[publish] SAU 返回:', pubResult);

    if (pubResult.code === 200) {
      const pubUrl = pubResult.data?.url || pubResult.data?.share_url || '';
      db.prepare("UPDATE generated_posts SET status='published', published_url=?, published_platform='xiaohongshu', updated_at=datetime('now','localtime') WHERE id=? AND user_id=?").run(pubUrl, post.id, getUserId(req));
      // 同步写入 gen_tasks，AI 创作「生成任务」中可查看小红书发布记录及链接
      try {
        const userId = getUserId(req);
        const now = Date.now();
        const genTaskId = `xhs_${post.id}`;
        db.prepare(`INSERT INTO gen_tasks (id, user_id, type, prompt, status, result_url, error, published_url, created_at, completed_at)
          VALUES (?, ?, 'xiaohongshu', ?, 'done', '', NULL, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET published_url=excluded.published_url, status='done', completed_at=excluded.completed_at`)
          .run(genTaskId, userId, post.title || post.content || '小红书笔记', pubUrl, now, now);
        console.log('[publish] 已同步小红书发布记录到生成任务:', pubUrl);
      } catch (e) { console.warn('[publish] 同步小红书发布记录失败:', e.message); }
    }
    res.json({
      success: pubResult.code === 200,
      message: pubResult.msg || (pubResult.code === 200 ? '发布成功' : '发布失败'),
      data: pubResult.data
    });
  } catch (e) {
    console.error('[publish] 异常:', e);
    res.status(500).json({ success: false, message: '发布失败: ' + e.message });
  }
});

// POST /api/gen/publish-douyin/:taskId - 把生成的视频发布到抖音（通过 SAU）
router.post('/gen/publish-douyin/:taskId', async (req, res) => {
  const userId = getUserId(req);
  const task = cloudGen.getTask(req.params.taskId, userId);
  if (!task) return res.status(404).json({ success: false, message: '任务不存在' });
  if (task.type !== 'video') return res.status(400).json({ success: false, message: '该任务不是视频任务' });
  if (task.status !== 'done' || !task.resultUrl) return res.status(400).json({ success: false, message: '视频尚未生成完成' });

  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  try {
    const sau = require('../services/sauClient');

    // 1. 找抖音账号（type=3 抖音）：
    //    优先当前用户绑定的 SAU 抖音账号；否则兜底 SAU 全局有效抖音账号
    let dyAccount = null;
    let myAccounts = [];
    try {
      myAccounts = await getMySauAccounts(userId);
      dyAccount = (myAccounts || []).find(a => a.type === 3);
    } catch (e) { console.error('[publish-douyin] getMySauAccounts 异常:', e.message); }
    console.log(`[publish-douyin] userId=${userId}, 我的SAU账号数=${(myAccounts||[]).length}, dyAccount=${dyAccount ? dyAccount.id : 'null'}`);
    if (!dyAccount) {
      try {
        const all = await sau.getValidAccounts();
        dyAccount = (all || []).find(a => a.type === 3 || a.platform === 'douyin');
        console.log(`[publish-douyin] 兜底 getValidAccounts 账号数=${(all||[]).length}, dyAccount=${dyAccount ? dyAccount.id : 'null'}`);
      } catch (e) { console.error('[publish-douyin] getValidAccounts 异常:', e.message); }
    }
    // 再兜底：从 user_sau_accounts 表找任意已绑定的抖音账号（可能是 admin 主账号绑的）
    if (!dyAccount) {
      try {
        const linkedDy = db.prepare("SELECT sau_account_id FROM user_sau_accounts WHERE platform='douyin' LIMIT 1").get();
        if (linkedDy) {
          const all = await sau.getAccounts();
          const arr = all.data || all;
          if (Array.isArray(arr)) {
            const found = arr.find(a => String(a[0]) === String(linkedDy.sau_account_id));
            if (found) dyAccount = { id: found[0], type: found[1], filePath: found[2], userName: found[3], platform: 'douyin' };
          }
        }
      } catch (e) { /* ignore */ }
    }
    if (!dyAccount) {
      // 检查是否通过 Playwright 登录了抖音（puppeteer_accounts）
      let pwLogged = false;
      try {
        const pw = db.prepare("SELECT id FROM puppeteer_accounts WHERE user_id=? AND platform='douyin' AND status='online' LIMIT 1").get(userId);
        pwLogged = !!pw;
      } catch (e) { /* ignore */ }
      const hint = pwLogged
        ? '检测到你已通过浏览器(Playwright)登录抖音，但发布到抖音需走 SAU 账号体系。请在"多媒体账号管理"中绑定一个 SAU 抖音账号后再发布。'
        : '未找到可用的抖音账号，请先在"多媒体账号管理"中登录并绑定抖音账号。';
      return res.json({ success: false, message: hint });
    }

    // 2. 下载云端视频到本地临时文件
    const tmpFile = path.join(os.tmpdir(), `dytask_${req.params.taskId.replace(/[^\w]/g, '')}_${Date.now()}.mp4`);
    const resp = await fetch(task.resultUrl);
    if (!resp.ok) throw new Error(`下载视频失败: HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.writeFileSync(tmpFile, buf);
    console.log(`[publish-douyin] 视频已下载: ${tmpFile} (${buf.length} bytes)`);

    // 3. 上传视频到 SAU
    const upResult = await sau.uploadSave(buf, path.basename(tmpFile));
    const fileUuid = upResult?.data?.filepath || upResult?.data?.filename || upResult?.filepath || upResult?.filename;
    if (!fileUuid) throw new Error('上传视频到 SAU 失败: ' + JSON.stringify(upResult).substring(0, 200));
    console.log('[publish-douyin] 上传成功 fileUuid:', fileUuid);

    // 4. 发布到抖音
    // 注意：accountList 必须是账号的 cookie 文件名（filePath，如 xxx.json），不是账号 id！
    //    传 id 会拼成 cookiesFile/<id>，导致 SAU 报 WindowsPath / int
    const title = (req.body && req.body.title) || (task.prompt ? task.prompt.substring(0, 30) : 'AI 生成视频');
    const desc = (req.body && req.body.desc) || task.prompt || '';
    const dyFile = dyAccount.filePath || dyAccount.id;
    const pubResp = await fetch('http://127.0.0.1:5409/postVideo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileList: [fileUuid],
        accountList: [dyFile],
        type: 3, // 抖音
        title: title,
        desc: desc,
        tags: [],
        isNote: false,
        category: 0,
        enableTimer: false,
      }),
    });
    const pubResult = await pubResp.json();
    console.log('[publish-douyin] SAU 返回:', pubResult);

    // 清理临时文件
    try { fs.unlinkSync(tmpFile); } catch (e) {}

    // 5. 发布成功后写入 generated_posts，发布中心可查看（含抖音链接）
    if (pubResult.code === 200) {
      const pubUrl = pubResult.data?.url || pubResult.data?.share_url || pubResult.data?.aweme_share_info?.share_url || '';
      db.prepare(`INSERT INTO generated_posts (user_id, title, content, image_url, platform, published_platform, published_url, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'douyin', 'douyin', ?, 'published', datetime('now','localtime'), datetime('now','localtime'))`)
        .run(userId, title, desc, '', pubUrl);
      console.log('[publish-douyin] 已写入发布中心:', pubUrl);
      // 回写生成任务，AI 创作「生成任务」中可查看发布链接
      try {
        cloudGen.markPublished(req.params.taskId, userId, pubUrl);
        console.log('[publish-douyin] 已回写生成任务发布链接:', pubUrl);
      } catch (e) { console.warn('[publish-douyin] 回写生成任务失败:', e.message); }
      // 保险：直接更新数据库（即使任务不在内存 Map 也能持久化发布链接）
      try {
        const db2 = require('../database');
        const upd = db2.prepare("UPDATE gen_tasks SET published_url=?, status='done', completed_at=? WHERE id=? AND user_id=?").run(pubUrl, Date.now(), String(req.params.taskId), userId);
        if (upd.changes === 0) {
          // 不存在则插入一条（兼容：视频任务可能未持久化）
          db2.prepare(`INSERT INTO gen_tasks (id, user_id, type, prompt, status, result_url, error, published_url, created_at, completed_at)
            VALUES (?, ?, 'video', '', 'done', '', NULL, ?, ?, ?)`).run(String(req.params.taskId), userId, pubUrl, Date.now(), Date.now());
        }
      } catch (e) { console.warn('[publish-douyin] 数据库回写发布链接失败:', e.message); }
    }

    db.prepare("INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?,?,?,?,?,?)")
      .run(userId, 'publish', '抖音', `发布视频任务 ${req.params.taskId}`, pubResult.code === 200 ? 'success' : 'failed', pubResult.msg || '');
    res.json({
      success: pubResult.code === 200,
      message: pubResult.msg || (pubResult.code === 200 ? '发布成功' : '发布失败'),
      data: pubResult.data
    });
  } catch (e) {
    console.error('[publish-douyin] 异常:', e);
    res.status(500).json({ success: false, message: '发布到抖音失败: ' + e.message });
  }
});

// GET /api/published — 发布中心（已发布帖子汇总）
router.get('/published', (req, res) => {
  const userId = getUserId(req);
  const page = parseInt(req.query.page) || 1;
  const limit = req.query.limit !== undefined ? parseInt(req.query.limit) : 20;
  const offset = (page - 1) * limit;
  const platform = req.query.platform || '';
  let where = "WHERE status='published' AND user_id=?";
  const params = [userId];
  if (platform) { 
    if (platform === 'xiaohongshu') {
      where += " AND (published_platform='xiaohongshu' OR published_platform='')"; 
    } else {
      where += ' AND published_platform=?';
      params.push(platform); 
    }
  }
  const total = db.prepare(`SELECT COUNT(*) as count FROM generated_posts ${where}`).get(...params).count;
  const data = db.prepare(`SELECT id, title, content, image_url, published_platform, published_url, updated_at FROM generated_posts ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ success: true, data, total, page, limit });
});

// ========================================
// 微信验证 & 好友请求
// ========================================

// 微信账号列表
router.get('/wechat/accounts', (req, res) => {
  try {
    const accounts = db.prepare('SELECT id, nickname, avatar, status, updated_at FROM wechat_accounts WHERE user_id = ? ORDER BY id DESC').all(getUserId(req));
    res.json({ success: true, data: accounts });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 绑定微信账号（存储二维码/凭证）
router.post('/wechat/accounts', (req, res) => {
  const { nickname, cookies } = req.body;
  if (!cookies) return res.status(400).json({ success: false, message: '需要登录凭证' });
  try {
    const info = db.prepare('INSERT INTO wechat_accounts (user_id, nickname, cookies, status) VALUES (?, ?, ?, ?)')
      .run(getUserId(req), nickname || '微信用户', cookies, 'online');
    const account = db.prepare('SELECT * FROM wechat_accounts WHERE id = ?').get(info.lastInsertRowid);
    res.json({ success: true, data: account });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 生成微信扫码登录二维码（模拟 - 实际需对接微信开放平台/微信机器人）
router.get('/wechat/qrcode', async (req, res) => {
  try {
    // 生成唯一的uuid作为二维码标识
    const uuid = `wx_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    // 在数据库中记录待登录的会话（归属当前用户）
    db.prepare('INSERT INTO wechat_accounts (user_id, nickname, status, qr_code) VALUES (?, ?, ?, ?)')
      .run(getUserId(req), '待登录', 'pending', uuid);

    // 返回一个二维码URL（这里用占位图，实际应调用微信协议生成真二维码）
    // 你可以接入 wxwork/Gewechat 等开源微信机器人框架
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=weixin://login/${uuid}`;

    res.json({
      success: true,
      qrUrl,
      uuid,
      message: '请用手机微信扫描二维码登录'
    });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 查询扫码登录状态
router.get('/wechat/qrcode/:uuid', (req, res) => {
  try {
    const account = db.prepare('SELECT * FROM wechat_accounts WHERE qr_code = ? AND user_id = ?').get(req.params.uuid, getUserId(req));
    if (account && account.status === 'online') {
      res.json({ success: true, status: 'online', data: account });
    } else {
      res.json({ success: true, status: 'pending' });
    }
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 模拟扫码登录成功（仅用于演示 - 实际需配合微信协议）
router.post('/wechat/qrcode/scan/:uuid', (req, res) => {
  try {
    const { nickname } = req.body;
    db.prepare('UPDATE wechat_accounts SET status = ?, nickname = ? WHERE qr_code = ? AND user_id = ?')
      .run('online', nickname || '微信用户', req.params.uuid, getUserId(req));
    res.json({ success: true, message: '模拟登录成功' });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 解绑微信账号
router.delete('/wechat/accounts/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM wechat_accounts WHERE id = ? AND user_id = ?').run(req.params.id, getUserId(req));
    res.json({ success: true, message: '已解绑' });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 验证商户手机号（是否有微信）
router.post('/wechat/verify/:merchantId', (req, res) => {
  try {
    const merchant = db.prepare('SELECT * FROM merchants WHERE id = ? AND user_id = ?').get(req.params.merchantId, getUserId(req));
    if (!merchant) return res.status(404).json({ success: false, message: '商户不存在' });
    if (!merchant.phone) return res.status(400).json({ success: false, message: '该商户没有电话号码' });

    // 标记为验证中
    db.prepare("UPDATE merchants SET wechat_status = ?, wechat_checked_at = datetime('now','localtime') WHERE id = ?")
      .run('checking', merchant.id);

    // 异步验证（实际可通过第三方API或浏览器自动化验证）
    setImmediate(async () => {
      try {
        // TODO: 接入真实的微信手机号验证API
        // 目前标记为 has_wechat（假设有微信）,后续可对接验证服务
        db.prepare('UPDATE merchants SET wechat_status = ? WHERE id = ?')
          .run('has_wechat', merchant.id);
      } catch (e) {
        db.prepare('UPDATE merchants SET wechat_status = ? WHERE id = ?')
          .run('no_wechat', merchant.id);
      }
    });

    res.json({ success: true, message: '开始验证' });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 发送好友请求
router.post('/wechat/request/:merchantId', (req, res) => {
  const userId = getUserId(req);
  try {
    const merchant = db.prepare('SELECT * FROM merchants WHERE id = ? AND user_id = ?').get(req.params.merchantId, userId);
    if (!merchant) return res.status(404).json({ success: false, message: '商户不存在' });
    if (!merchant.phone) return res.status(400).json({ success: false, message: '没有电话号码' });

    // 查找在线微信账号（当前用户的）
    const account = db.prepare("SELECT * FROM wechat_accounts WHERE status = 'online' AND user_id = ? ORDER BY updated_at DESC LIMIT 1").get(userId);
    if (!account) return res.status(400).json({ success: false, message: '没有可用的微信账号，请先绑定' });

    // 创建请求记录
    const info = db.prepare('INSERT INTO wechat_requests (user_id, merchant_id, account_id, phone, status) VALUES (?, ?, ?, ?, ?)')
      .run(userId, merchant.id, account.id, merchant.phone, 'sent');
    db.prepare('UPDATE merchants SET wechat_status = ? WHERE id = ?').run('requested', merchant.id);

    // TODO: 实际发送好友请求（需要通过微信协议实现）
    // 这里记录请求，后续由微信机器人处理

    res.json({ success: true, message: `已向 ${merchant.phone} 发送好友请求`, requestId: info.lastInsertRowid });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 好友请求记录
router.get('/wechat/requests', (req, res) => {
  const userId = getUserId(req);
  const { page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  try {
    const data = db.prepare(`
      SELECT wr.*, m.name as merchant_name, m.phone as merchant_phone
      FROM wechat_requests wr
      LEFT JOIN merchants m ON wr.merchant_id = m.id
      WHERE wr.user_id = ?
      ORDER BY wr.id DESC LIMIT ? OFFSET ?
    `).all(userId, parseInt(pageSize), offset);
    const total = db.prepare('SELECT COUNT(*) as total FROM wechat_requests WHERE user_id = ?').get(userId).total;
    res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// ========================================
// 平台防封号规则
// ========================================
router.get('/platform-rules', (req, res) => {
  const fs = require('fs');
  const path = require('path');
  const rulesPath = path.join(__dirname, '..', '..', 'data', 'platform_rules.json');
  try {
    const rules = JSON.parse(fs.readFileSync(rulesPath, 'utf-8'));
    res.json({ success: true, data: rules });
  } catch(e) {
    res.json({ success: true, data: {} });
  }
});

// ========================================
// 浏览器登录（抖音/小红书）— Playwright 实现
// ========================================

const pwAccount = require('../services/pwAccount');

// 抖音登录 - 打开浏览器
router.post('/puppeteer/douyin/login', async (req, res) => {
  try {
    const result = await pwAccount.pwDouyinLogin(getUserId(req));
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('[pwAccount] 抖音登录异常:', error);
    res.status(500).json({ success: false, message: error.stack || error.message });
  }
});

// 抖音登录状态
router.get('/puppeteer/douyin/status', async (req, res) => {
  try {
    const userId = getUserId(req);
    const result = await pwAccount.pwDouyinStatus(userId);
    const saved = pwAccount.getPuppeteerAccount('douyin', userId);
    res.json({ success: true, ...result, savedAccount: saved });
  } catch (error) {
    res.json({ success: true, loggedIn: false });
  }
});

// 抖音退出
router.post('/puppeteer/douyin/logout', async (req, res) => {
  try {
    const result = await pwAccount.pwDouyinLogout(getUserId(req));
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 抖音登录二维码刷新（无头远程扫码：二维码会过期/刷新，前端轮询期间定时拉取）
router.get('/puppeteer/douyin/qr', async (req, res) => {
  try {
    const result = await pwAccount.pwDouyinQr(getUserId(req));
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, qrImage: null, message: error.message });
  }
});

// 小红书登录 - 打开浏览器
router.post('/puppeteer/xiaohongshu/login', async (req, res) => {
  try {
    const result = await pwAccount.pwXiaohongshuLogin(getUserId(req));
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('[pwAccount] 小红书登录异常:', error);
    res.status(500).json({ success: false, message: error.stack || error.message });
  }
});

// 小红书登录二维码刷新（无头远程扫码）
router.get('/puppeteer/xiaohongshu/qr', async (req, res) => {
  try {
    const result = await pwAccount.pwXiaohongshuQr(getUserId(req));
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, qrImage: null, message: error.message });
  }
});

// 小红书登录状态
router.get('/puppeteer/xiaohongshu/status', async (req, res) => {
  try {
    const userId = getUserId(req);
    const result = await pwAccount.pwXiaohongshuStatus(userId);
    const saved = pwAccount.getPuppeteerAccount('xiaohongshu', userId);
    res.json({ success: true, ...result, savedAccount: saved });
  } catch (error) {
    res.json({ success: true, loggedIn: false });
  }
});

// 小红书退出
router.post('/puppeteer/xiaohongshu/logout', async (req, res) => {
  try {
    const result = await pwAccount.pwXiaohongshuLogout(getUserId(req));
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 浏览器状态（是否启动，Playwright）——按当前用户检查其浏览器实例
router.get('/puppeteer/status', async (req, res) => {
  try {
    const userId = getUserId(req);
    const pwBrowser = require('../services/browser');
    const ctx = pwBrowser.getContext(userId);
    let browserRunning = false;
    if (ctx) {
      try {
        browserRunning = ctx.pages().length > 0;
      } catch (e) { browserRunning = false; }
    }
    res.json({ success: true, browserRunning });
  } catch (error) {
    res.json({ success: true, browserRunning: false });
  }
});

// ========================================
// 微信 AI 自动回复
// ========================================
const wechatAuto = require('../services/wechatAuto');

// 获取自动回复配置
router.get('/wechat-auto/config', (req, res) => {
  try {
    const cfg = wechatAuto.getConfig(getUserId(req));
    res.json({ success: true, data: cfg });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// 保存自动回复配置
router.post('/wechat-auto/config', (req, res) => {
  try {
    const cfg = wechatAuto.saveConfig(getUserId(req), req.body || {});
    res.json({ success: true, data: cfg });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// 启动微信自动回复监听
router.post('/wechat-auto/start', (req, res) => {
  try {
    const result = wechatAuto.startListener(getUserId(req));
    res.json({ success: result.started, message: result.message, running: result.running });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// 停止微信自动回复监听
router.post('/wechat-auto/stop', (req, res) => {
  try {
    const result = wechatAuto.stopListener();
    res.json({ success: true, ...result });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// 微信自动回复监听状态
router.get('/wechat-auto/status', (req, res) => {
  try {
    const cfg = wechatAuto.getConfig(getUserId(req));
    res.json({ success: true, running: wechatAuto.isRunning(), enabled: cfg.enabled });
  } catch (e) {
    res.json({ success: true, running: false, enabled: false });
  }
});

// 微信自动回复消息记录
router.get('/wechat-auto/messages', (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 100;
    const msgs = wechatAuto.getMessages(getUserId(req), limit);
    res.json({ success: true, data: msgs });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

module.exports = router;
