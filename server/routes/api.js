const express = require('express');
const router = express.Router();
const browserService = require('../services/browser');
const scraper = require('../services/scraper');
const interactor = require('../services/interactor');
const scheduler = require('../services/scheduler');
const db = require('../database');

// ========================================
// 抖音账号管理
// ========================================

// 登录 - 打开抖音登录页面
router.post('/auth/login', async (req, res) => {
  try {
    const result = await browserService.startLogin();
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 检查登录状态
router.get('/auth/status', (req, res) => {
  // 只查数据库，不启动浏览器
  const account = db.prepare("SELECT * FROM accounts WHERE status = 'online' ORDER BY updated_at DESC LIMIT 1").get();
  res.json({
    success: true,
    loggedIn: !!account,
    account: account ? { nickname: account.nickname, status: account.status, updated_at: account.updated_at } : null,
  });
});

// 抖音退出登录
router.post('/auth/logout', async (req, res) => {
  try {
    const existing = db.prepare('SELECT id FROM accounts LIMIT 1').get();
    if (existing) {
      db.prepare("UPDATE accounts SET cookies = '', status = 'offline', updated_at = datetime('now','localtime') WHERE id = ?").run(existing.id);
      db.prepare("INSERT INTO operation_logs (type, target, content, status) VALUES (?,?,?,?)").run('logout', '抖音账号', '已退出登录', 'success');
    }
    // 关闭浏览器
    const browserService = require('../services/browser');
    await browserService.closeBrowser().catch(() => {});
    res.json({ success: true, message: '抖音已退出登录' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 获取当前浏览器 URL
router.get('/auth/url', async (req, res) => {
  try {
    const url = await browserService.getCurrentUrl();
    res.json({ success: true, url });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========================================
// 关键词管理
// ========================================

router.get('/keywords', (req, res) => {
  const page = parseInt(req.query.page) || 1;
  // 注意：parseInt('0') || 20 === 20，因为 0 是 falsy；必须用 ?? 而不是 ||
  const limit = req.query.limit !== undefined ? parseInt(req.query.limit) : 20;

  const total = db.prepare('SELECT COUNT(*) as count FROM keywords').get().count;

  let data;
  if (limit === 0) {
    data = db.prepare('SELECT * FROM keywords ORDER BY id DESC').all();
  } else {
    const offset = (page - 1) * limit;
    data = db.prepare('SELECT * FROM keywords ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset);
  }

  res.json({ success: true, data, total, page, limit: limit || total });
});

router.post('/keywords', (req, res) => {
  const { keyword, sort_type = 'general' } = req.body;
  if (!keyword) return res.status(400).json({ success: false, message: '关键词不能为空' });

  const existing = db.prepare('SELECT id FROM keywords WHERE keyword = ?').get(keyword);
  if (existing) {
    return res.json({ success: true, data: { id: existing.id }, message: '关键词已存在' });
  }

  const info = db.prepare('INSERT INTO keywords (keyword, sort_type) VALUES (?, ?)').run(keyword, sort_type);
  const record = db.prepare('SELECT * FROM keywords WHERE id = ?').get(info.lastInsertRowid);
  res.json({ success: true, data: record });
});

router.put('/keywords/:id', (req, res) => {
  const { keyword, sort_type, status } = req.body;
  const updates = [];
  const params = [];

  if (keyword !== undefined) { updates.push('keyword = ?'); params.push(keyword); }
  if (sort_type !== undefined) { updates.push('sort_type = ?'); params.push(sort_type); }
  if (status !== undefined) { updates.push('status = ?'); params.push(status); }

  if (updates.length === 0) return res.status(400).json({ success: false, message: '没有要更新的字段' });

  params.push(req.params.id);
  db.prepare(`UPDATE keywords SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  const record = db.prepare('SELECT * FROM keywords WHERE id = ?').get(req.params.id);
  res.json({ success: true, data: record });
});

router.delete('/keywords/:id', (req, res) => {
  db.prepare('DELETE FROM keywords WHERE id = ?').run(req.params.id);
  res.json({ success: true, message: '已删除' });
});

// ========================================
// 视频数据
// ========================================

router.get('/videos', (req, res) => {
  const { keyword_id, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = `SELECT v.*, (SELECT COUNT(*) FROM video_comments WHERE video_id = v.video_id) as saved_comment_count FROM videos v`;
  let countQuery = 'SELECT COUNT(*) as total FROM videos';
  const params = [];

  if (keyword_id) {
    query += ' WHERE v.keyword_id = ?';
    countQuery += ' WHERE keyword_id = ?';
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
  const { keyword_id } = req.body;

  try {
    let keyword;
    if (keyword_id) {
      keyword = db.prepare('SELECT * FROM keywords WHERE id = ?').get(keyword_id);
      if (!keyword) return res.status(404).json({ success: false, message: '关键词不存在' });
    }

    const keywords = keyword
      ? [keyword.keyword]
      : db.prepare("SELECT keyword FROM keywords WHERE status = 'active'").all().map(r => r.keyword);

    if (keywords.length === 0) return res.status(400).json({ success: false, message: '没有可用的关键词' });

    // 异步执行，立即返回
    res.json({ success: true, message: '开始抓取', keywords });

    // 在后台执行
    setImmediate(async () => {
      try {
        await scraper.batchScrape(keywords);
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
  const { video_id, video_url, content } = req.body;
  if (!video_url && !video_id) return res.status(400).json({ success: false, message: '需要视频ID或URL' });
  if (!content) return res.status(400).json({ success: false, message: '评论内容不能为空' });

  try {
    const url = video_url || `https://www.douyin.com/video/${video_id}`;
    const result = await interactor.commentOnVideo(url, content);

    if (result.success) {
      // 更新视频评论数（模拟+1）
      if (video_id) {
        db.prepare('UPDATE videos SET comment_count = comment_count + 1 WHERE video_id = ?').run(video_id);
      }
    }

    res.json({ success: result.success, message: result.message });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/reply', async (req, res) => {
  const { video_id, video_url, content } = req.body;
  if (!video_url && !video_id) return res.status(400).json({ success: false, message: '需要视频ID或URL' });
  if (!content) return res.status(400).json({ success: false, message: '回复内容不能为空' });

  try {
    const url = video_url || `https://www.douyin.com/video/${video_id}`;
    const result = await interactor.replyToComment(url, content);
    res.json({ success: result.success, message: result.message });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ========================================
// 评论/回复模板管理
// ========================================

router.get('/templates', (req, res) => {
  const page = parseInt(req.query.page) || 1;
  // 注意：parseInt('0') || 12 === 12，因为 0 是 falsy；必须用 ?? 或 !== undefined
  const limit = req.query.limit !== undefined ? parseInt(req.query.limit) : 12;
  const type = req.query.type || '';

  let where = '';
  const params = [];
  if (type && ['comment', 'reply'].includes(type)) {
    where = 'WHERE type = ?';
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
  const { type, name, description, content } = req.body;
  if (!type || !content) return res.status(400).json({ success: false, message: '参数不完整' });

  const info = db.prepare('INSERT INTO templates (type, name, description, content) VALUES (?, ?, ?, ?)').run(type, name || '', description || '', content);
  const record = db.prepare('SELECT * FROM templates WHERE id = ?').get(info.lastInsertRowid);
  res.json({ success: true, data: record });
});

router.put('/templates/:id', (req, res) => {
  const { type, name, description, content, status } = req.body;
  const updates = [];
  const params = [];

  if (type !== undefined) { updates.push('type = ?'); params.push(type); }
  if (name !== undefined) { updates.push('name = ?'); params.push(name); }
  if (description !== undefined) { updates.push('description = ?'); params.push(description); }
  if (content !== undefined) { updates.push('content = ?'); params.push(content); }
  if (status !== undefined) { updates.push('status = ?'); params.push(status); }

  if (updates.length === 0) return res.status(400).json({ success: false, message: '没有要更新的字段' });

  params.push(req.params.id);
  db.prepare(`UPDATE templates SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  const record = db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
  res.json({ success: true, data: record });
});

router.delete('/templates/:id', (req, res) => {
  db.prepare('DELETE FROM templates WHERE id = ?').run(req.params.id);
  res.json({ success: true, message: '已删除' });
});

// ========================================
// 任务管理
// ========================================

router.get('/tasks', (req, res) => {
  const tasks = db.prepare(`
    SELECT t.*, tm.content as template_content
    FROM tasks t
    LEFT JOIN templates tm ON t.template_id = tm.id
    ORDER BY t.id DESC
  `).all();
  res.json({ success: true, data: tasks });
});

router.post('/tasks', (req, res) => {
  const { name, type, keyword_ids, template_id, schedule, interval_minutes, max_executions, status } = req.body;
  if (!name || !type) return res.status(400).json({ success: false, message: '任务名称和类型不能为空' });
  if (!Array.isArray(keyword_ids) || keyword_ids.length === 0) {
    return res.status(400).json({ success: false, message: '请至少关联一个关键词' });
  }

  const info = db.prepare(`
    INSERT INTO tasks (name, type, keyword_ids, template_id, schedule, interval_minutes, max_executions, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    name,
    type,
    JSON.stringify(keyword_ids || []),
    template_id || null,
    schedule || '',
    interval_minutes || 0,
    max_executions || 0,
    status || 'active'
  );

  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(info.lastInsertRowid);

  // 如果有设置定时，启动任务
  if (task.schedule || task.interval_minutes > 0) {
    scheduler.startScheduledTask(task);
  }

  res.json({ success: true, data: task });
});

router.put('/tasks/:id', (req, res) => {
  const { name, type, keyword_ids, template_id, schedule, interval_minutes, max_executions, status } = req.body;
  const updates = [];
  const params = [];

  if (name !== undefined) { updates.push('name = ?'); params.push(name); }
  if (type !== undefined) { updates.push('type = ?'); params.push(type); }
  if (keyword_ids !== undefined) { updates.push('keyword_ids = ?'); params.push(JSON.stringify(keyword_ids)); }
  if (template_id !== undefined) { updates.push('template_id = ?'); params.push(template_id); }
  if (schedule !== undefined) { updates.push('schedule = ?'); params.push(schedule); }
  if (interval_minutes !== undefined) { updates.push('interval_minutes = ?'); params.push(interval_minutes); }
  if (max_executions !== undefined) { updates.push('max_executions = ?'); params.push(max_executions); }
  if (status !== undefined) { updates.push('status = ?'); params.push(status); }

  if (updates.length === 0) return res.status(400).json({ success: false, message: '没有要更新的字段' });

  updates.push("updated_at = datetime('now','localtime')");
  params.push(req.params.id);

  db.prepare(`UPDATE tasks SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);

  // 如果状态变化或调度变化，重启调度器
  if (status !== undefined || schedule !== undefined || interval_minutes !== undefined) {
    scheduler.stopScheduledTask(task.id);
    if (task.status === 'active' && (task.schedule || task.interval_minutes > 0)) {
      scheduler.startScheduledTask(task);
    }
  }

  res.json({ success: true, data: task });
});

router.delete('/tasks/:id', (req, res) => {
  scheduler.stopScheduledTask(req.params.id);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(req.params.id);
  res.json({ success: true, message: '已删除' });
});

// 立即执行任务
router.post('/tasks/:id/run', async (req, res) => {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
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
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id);
  if (!task) return res.status(404).json({ success: false, message: '任务不存在' });

  try {
    const keywordIds = JSON.parse(task.keyword_ids || '[]');
    if (keywordIds.length === 0) {
      return res.status(400).json({ success: false, message: '该任务没有关联关键词' });
    }

    const keywords = db.prepare(`SELECT keyword FROM keywords WHERE id IN (${keywordIds.map(() => '?').join(',')})`)
      .all(...keywordIds)
      .map(r => r.keyword);

    if (keywords.length === 0) {
      return res.status(400).json({ success: false, message: '关联的关键词已不存在' });
    }

    res.json({ success: true, message: `开始检索: ${keywords.join(', ')}` });

    setImmediate(async () => {
      try {
        const scraper = require('../services/scraper');
        await scraper.batchScrape(keywords);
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
  const { task_id, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM task_executions';
  let countQuery = 'SELECT COUNT(*) as total FROM task_executions';
  const params = [];

  if (task_id) {
    query += ' WHERE task_id = ?';
    countQuery += ' WHERE task_id = ?';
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
  const { type, page = 1, pageSize = 50 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM operation_logs';
  let countQuery = 'SELECT COUNT(*) as total FROM operation_logs';
  const params = [];

  if (type) {
    query += ' WHERE type = ?';
    countQuery += ' WHERE type = ?';
    params.push(type);
  }

  query += ' ORDER BY id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);

  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// 清空日志
router.delete('/logs', (req, res) => {
  db.prepare('DELETE FROM operation_logs').run();
  res.json({ success: true, message: '日志已清空' });
});

// ========================================
// 统计数据
// ========================================

router.get('/stats', (req, res) => {
  const stats = {
    totalAccounts: db.prepare('SELECT COUNT(*) as c FROM accounts').get().c,
    totalKeywords: db.prepare('SELECT COUNT(*) as c FROM keywords').get().c,
    totalVideos: db.prepare('SELECT COUNT(*) as c FROM videos').get().c,
    totalTemplates: db.prepare('SELECT COUNT(*) as c FROM templates').get().c,
    totalTasks: db.prepare('SELECT COUNT(*) as c FROM tasks').get().c,
    activeTasks: db.prepare("SELECT COUNT(*) as c FROM tasks WHERE status = 'active'").get().c,
    totalLogs: db.prepare('SELECT COUNT(*) as c FROM operation_logs').get().c,
    totalComments: db.prepare('SELECT COUNT(*) as c FROM video_comments').get().c,
    recentLogs: db.prepare('SELECT * FROM operation_logs ORDER BY id DESC LIMIT 10').all(),
  };
  res.json({ success: true, data: stats });
});

// ========================================
// 评论管理
// ========================================

// 提取视频评论
router.post('/comments/fetch', async (req, res) => {
  const { video_id, video_url } = req.body;
  if (!video_id) return res.status(400).json({ success: false, message: '需要视频ID' });

  try {
    const url = video_url || `https://www.douyin.com/video/${video_id}`;
    res.json({ success: true, message: '开始提取评论' });

    setImmediate(async () => {
      try {
        const commentScraper = require('../services/commentScraper');
        await commentScraper.fetchComments(url, video_id);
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
  const { video_id, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM video_comments';
  let countQuery = 'SELECT COUNT(*) as total FROM video_comments';
  const params = [];

  if (video_id) {
    query += ' WHERE video_id = ?';
    countQuery += ' WHERE video_id = ?';
    params.push(video_id);
  }

  query += ' ORDER BY like_count DESC, id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);

  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// ========================================
// 小红书
// ========================================

const xhs = require('../services/xhsScraper');

// 小红书登录（始终打开浏览器，由前端 _xhsLoginInProgress 控制防重复）
router.post('/xhs/login', async (req, res) => {
  try {
    const result = await xhs.xhsLogin();
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 检查小红书登录状态（同时检查 DB 记录和 cookie 是否真的有效）
router.get('/xhs/status', async (req, res) => {
  const account = db.prepare("SELECT * FROM xhs_accounts WHERE status='online' ORDER BY updated_at DESC LIMIT 1").get();
  let loggedIn = !!account;
  if (account && account.cookies) {
    try {
      const c = JSON.parse(account.cookies);
      // 扩展的登录 cookie 名称列表（与 xhsScraper 的 xhsCheckLogin 保持一致）
      const loginCookieNames = [
        'sid', 'sessionid', 'web_session', 'gal_session', 'galaxy_creator_session',
        'xhs_id', 'x-login-id', 'xsecappid', 'access-token', 'loginToken',
        'user_id', 'userId', 'userid', 'uid'
      ];
      loggedIn = Array.isArray(c) && c.length > 0 && c.some(k => {
        const cn = (k.name || '').toLowerCase();
        return loginCookieNames.some(name => cn === name.toLowerCase() || cn.includes(name.toLowerCase()));
      });
    } catch(e) { loggedIn = false; }
  }
  res.json({ success: true, loggedIn, account: loggedIn ? account : null });
});

// 捕获小红书浏览器登录态 — 仅在登录轮询时调用（会检查浏览器 cookies）
router.post('/xhs/capture-session', async (req, res) => {
  try {
    const result = await xhs.xhsCheckLogin().catch(() => ({ loggedIn: false }));
    if (result.loggedIn) {
      const account = db.prepare("SELECT * FROM xhs_accounts WHERE status='online' ORDER BY updated_at DESC LIMIT 1").get();
      return res.json({ success: true, loggedIn: true, account });
    }
    res.json({ success: true, loggedIn: false });
  } catch (e) {
    res.json({ success: true, loggedIn: false });
  }
});

// 小红书退出登录
router.post('/xhs/logout', async (req, res) => {
  try {
    const existing = db.prepare('SELECT id FROM xhs_accounts LIMIT 1').get();
    if (existing) {
      db.prepare("UPDATE xhs_accounts SET cookies = '', local_storage = '{}', last_url = '', fingerprint = NULL, status = 'offline', updated_at = datetime('now','localtime') WHERE id = ?").run(existing.id);
      db.prepare("INSERT INTO operation_logs (type, target, content, status) VALUES (?,?,?,?)").run('logout', '小红书', '已退出登录', 'success');
    }
    // 清除活跃指纹
    browserService.setActiveFingerprint(null);
    // 清除 userDataDir（让下次登录从零开始）
    const fs = require('fs'); const path = require('path');
    const userDataDir = path.join(__dirname, '..', '..', 'data', 'chrome-user-data');
    // 关闭浏览器
    await browserService.closeBrowser().catch(() => {});
    // 删除缓存的 profile
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch(e) {}
    res.json({ success: true, message: '小红书已退出登录' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 搜索小红书帖子
router.post('/xhs/search', async (req, res) => {
  const { keyword } = req.body;
  if (!keyword) return res.status(400).json({ success: false, message: '请输入关键词' });
  try {
    res.json({ success: true, message: '开始搜索小红书' });
    setImmediate(async () => {
      try { await xhs.searchPosts(keyword); } catch (e) { console.error('小红书搜索失败:', e.message); }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 获取帖子详情
router.post('/xhs/detail', async (req, res) => {
  const { post_id } = req.body;
  if (!post_id) return res.status(400).json({ success: false, message: '需要帖子ID' });
  try {
    res.json({ success: true, message: '开始获取详情' });
    setImmediate(async () => {
      try { await xhs.fetchPostDetail(post_id); } catch (e) { console.error('详情获取失败:', e.message); }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 获取帖子评论
router.post('/xhs/comments/fetch', async (req, res) => {
  const { post_id } = req.body;
  if (!post_id) return res.status(400).json({ success: false, message: '需要帖子ID' });
  try {
    res.json({ success: true, message: '开始提取评论' });
    setImmediate(async () => {
      try { await xhs.fetchComments(post_id); } catch (e) { console.error('评论提取失败:', e.message); }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 小红书帖子列表
router.get('/xhs/posts', (req, res) => {
  const { keyword, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = `SELECT p.*,
    (SELECT COUNT(*) FROM xhs_comments WHERE post_id = p.post_id) as saved_comment_count
    FROM xhs_posts p`;
  let countQuery = 'SELECT COUNT(*) as total FROM xhs_posts';
  const params = [];
  if (keyword) { query += ' WHERE p.keyword = ?'; countQuery += ' WHERE keyword = ?'; params.push(keyword); }
  query += ' ORDER BY p.id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);
  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// 在 puppeteer 浏览器中打开小红书帖子（已有登录态，不会 404）
router.get('/xhs/open-post/:id', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM xhs_posts WHERE post_id = ?').get(req.params.id);
    if (!post) return res.json({ success: false, message: '帖子不存在' });
    // 构造带 xsec_token 的完整 URL（小红书需要此参数才能访问）
    let url = post.post_url || `https://www.xiaohongshu.com/explore/${post.post_id}`;
    if (post.xsec_token) {
      url += (url.includes('?') ? '&' : '?') + 'xsec_token=' + encodeURIComponent(post.xsec_token) + '&xsec_source=pc_feed';
    }
    const xhs = require('../services/xhsScraper');
    res.json({ success: true, message: '正在浏览器中打开', url });
    // 等 HTTP 响应先返回，再在浏览器中导航
    setTimeout(async () => {
      try {
        await xhs.openPostInBrowser(url);
        console.log('[xhs] 帖子已在浏览器中打开');
      } catch(e) { console.error('打开帖子失败:', e.message); }
    }, 500);
  } catch(e) {
    res.json({ success: false, message: e.message });
  }
});

// 小红书帖子详情（按ID）
router.get('/xhs/post/:id', (req, res) => {
  const post = db.prepare('SELECT * FROM xhs_posts WHERE post_id = ?').get(req.params.id);
  if (post) {
    res.json({ success: true, data: post });
  } else {
    res.json({ success: false, message: '帖子不存在' });
  }
});

// 小红书评论列表
router.get('/xhs/comments', (req, res) => {
  const { post_id, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM xhs_comments';
  let countQuery = 'SELECT COUNT(*) as total FROM xhs_comments';
  const params = [];
  if (post_id) { query += ' WHERE post_id = ?'; countQuery += ' WHERE post_id = ?'; params.push(post_id); }
  query += ' ORDER BY like_count DESC, id DESC LIMIT ? OFFSET ?';
  const total = db.prepare(countQuery).get(...params)?.total || 0;
  const data = db.prepare(query).all(...params, parseInt(pageSize), offset);
  res.json({ success: true, data, total, page: parseInt(page), pageSize: parseInt(pageSize) });
});

// 模拟小红书评论
router.post('/xhs/comment', async (req, res) => {
  const { post_id, content } = req.body;
  if (!post_id || !content) return res.status(400).json({ success: false, message: '参数不完整' });
  try {
    const result = await xhs.commentOnPost(post_id, content);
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
  const { keyword, city } = req.body;
  if (!keyword || !city) return res.status(400).json({ success: false, message: '需要关键词和城市' });
  try {
    res.json({ success: true, message: `开始搜索百度地图: ${keyword} ${city}` });
    setImmediate(() => { mapScraper.searchBaidu(keyword, city).catch(e => console.error('百度搜索失败:', e.message)); });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 高德地图搜索
router.post('/map/amap', async (req, res) => {
  const { keyword, city } = req.body;
  if (!keyword || !city) return res.status(400).json({ success: false, message: '需要关键词和城市' });
  try {
    res.json({ success: true, message: `开始搜索高德地图: ${keyword} ${city}` });
    setImmediate(() => { mapScraper.searchAmap(keyword, city).catch(e => console.error('高德搜索失败:', e.message)); });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 商户列表
router.get('/map/merchants', (req, res) => {
  const { keyword, city, source, wechat_status, page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  let query = 'SELECT * FROM merchants WHERE 1=1';
  let countQuery = 'SELECT COUNT(*) as total FROM merchants WHERE 1=1';
  const params = [];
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
  const { source } = req.query;
  if (!source) return res.status(400).json({ success: false, message: '需要指定来源(source)' });
  try {
    const result = db.prepare('DELETE FROM merchants WHERE source = ?').run(source);
    db.prepare('DELETE FROM operation_logs WHERE content LIKE ?').run(`%${source}%`);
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
  const { prompt } = req.body;
  if (!prompt) return res.status(400).json({ success: false, message: '需要提示词' });
  try {
    const taskId = await cloudGen.submitTask('image', prompt);
    res.json({ success: true, message: '已加入生成队列', taskId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 视频生成 - 提交任务
router.post('/gen/video', async (req, res) => {
  const { prompt, theme } = req.body;
  const cleanPrompt = (theme || prompt || '').trim();
  if (!cleanPrompt) return res.status(400).json({ success: false, message: '需要视频主题描述' });
  try {
    const taskId = await cloudGen.submitTask('video', cleanPrompt);
    res.json({ success: true, message: '已加入生成队列，视频生成较慢请耐心等待', taskId });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 查询任务状态
router.get('/gen/result/:taskId', (req, res) => {
  const task = cloudGen.getTask(req.params.taskId);
  if (task) {
    res.json({ success: true, ...task });
  } else {
    res.json({ success: true, status: 'not_found' });
  }
});

// 获取队列状态
router.get('/gen/queue', (req, res) => {
  const list = cloudGen.getQueueStatus();
  res.json({ success: true, data: list });
});

// GET /api/gen/latest-image - 获取最近一张成功生成的图片（用于嵌入帖子）
router.get('/gen/latest-image', (req, res) => {
  const img = cloudGen.getLatestImage();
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

    // 保存到数据库
    const result = db.prepare(
      `INSERT INTO generated_posts (keywords, prompt, title, content, hashtags, cover_desc, image_url, platform, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'xiaohongshu', 'draft')`
    ).run(keywords, keywords, title, content, JSON.stringify(hashtags), coverDesc, req.body.imageUrl || null);

    const post = db.prepare('SELECT * FROM generated_posts WHERE id = ?').get(result.lastInsertRowid);

    res.json({ success: true, data: post });
  } catch (error) {
    console.error('生成帖子失败:', error.message);
    res.status(500).json({ success: false, message: '生成失败: ' + error.message });
  }
});

// GET /api/gen/posts - 获取已生成的帖子列表
router.get('/gen/posts', (req, res) => {
  const page = parseInt(req.query.page) || 1;
  // 注意：parseInt('0') || 20 === 20，因为 0 是 falsy
  const limit = req.query.limit !== undefined ? parseInt(req.query.limit) : 20;
  const offset = (page - 1) * limit;
  const total = db.prepare('SELECT COUNT(*) as count FROM generated_posts').get().count;
  const data = db.prepare('SELECT * FROM generated_posts ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset);
  res.json({ success: true, data, total, page, limit });
});

// DELETE /api/gen/posts/:id - 删除帖子
router.delete('/gen/posts/:id', (req, res) => {
  db.prepare('DELETE FROM generated_posts WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// POST /api/gen/publish/:id - 发布帖子到小红书
router.post('/gen/publish/:id', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM generated_posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ success: false, message: '帖子不存在' });

    const xhs = require('../services/xhsScraper');
    const result = await xhs.publishPost(post);
    if (result.success) {
      db.prepare("UPDATE generated_posts SET status='published', updated_at=datetime('now','localtime') WHERE id=?").run(post.id);
    }
    res.json({ success: result.success, message: result.message, url: result.url });
  } catch (e) {
    res.status(500).json({ success: false, message: '发布失败: ' + e.message });
  }
});

// ========================================
// 微信验证 & 好友请求
// ========================================

// 微信账号列表
router.get('/wechat/accounts', (req, res) => {
  try {
    const accounts = db.prepare('SELECT id, nickname, avatar, status, updated_at FROM wechat_accounts ORDER BY id DESC').all();
    res.json({ success: true, data: accounts });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 绑定微信账号（存储二维码/凭证）
router.post('/wechat/accounts', (req, res) => {
  const { nickname, cookies } = req.body;
  if (!cookies) return res.status(400).json({ success: false, message: '需要登录凭证' });
  try {
    const info = db.prepare('INSERT INTO wechat_accounts (nickname, cookies, status) VALUES (?, ?, ?)')
      .run(nickname || '微信用户', cookies, 'online');
    const account = db.prepare('SELECT * FROM wechat_accounts WHERE id = ?').get(info.lastInsertRowid);
    res.json({ success: true, data: account });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 生成微信扫码登录二维码（模拟 - 实际需对接微信开放平台/微信机器人）
router.get('/wechat/qrcode', async (req, res) => {
  try {
    // 生成唯一的uuid作为二维码标识
    const uuid = `wx_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    // 在数据库中记录待登录的会话
    db.prepare('INSERT INTO wechat_accounts (nickname, status, qr_code) VALUES (?, ?, ?)')
      .run('待登录', 'pending', uuid);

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
    const account = db.prepare('SELECT * FROM wechat_accounts WHERE qr_code = ?').get(req.params.uuid);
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
    db.prepare('UPDATE wechat_accounts SET status = ?, nickname = ? WHERE qr_code = ?')
      .run('online', nickname || '微信用户', req.params.uuid);
    res.json({ success: true, message: '模拟登录成功' });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 解绑微信账号
router.delete('/wechat/accounts/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM wechat_accounts WHERE id = ?').run(req.params.id);
    res.json({ success: true, message: '已解绑' });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 验证商户手机号（是否有微信）
router.post('/wechat/verify/:merchantId', (req, res) => {
  try {
    const merchant = db.prepare('SELECT * FROM merchants WHERE id = ?').get(req.params.merchantId);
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
  try {
    const merchant = db.prepare('SELECT * FROM merchants WHERE id = ?').get(req.params.merchantId);
    if (!merchant) return res.status(404).json({ success: false, message: '商户不存在' });
    if (!merchant.phone) return res.status(400).json({ success: false, message: '没有电话号码' });

    // 查找在线微信账号
    const account = db.prepare("SELECT * FROM wechat_accounts WHERE status = 'online' ORDER BY updated_at DESC LIMIT 1").get();
    if (!account) return res.status(400).json({ success: false, message: '没有可用的微信账号，请先绑定' });

    // 创建请求记录
    const info = db.prepare('INSERT INTO wechat_requests (merchant_id, account_id, phone, status) VALUES (?, ?, ?, ?)')
      .run(merchant.id, account.id, merchant.phone, 'sent');
    db.prepare('UPDATE merchants SET wechat_status = ? WHERE id = ?').run('requested', merchant.id);

    // TODO: 实际发送好友请求（需要通过微信协议实现）
    // 这里记录请求，后续由微信机器人处理

    res.json({ success: true, message: `已向 ${merchant.phone} 发送好友请求`, requestId: info.lastInsertRowid });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

// 好友请求记录
router.get('/wechat/requests', (req, res) => {
  const { page = 1, pageSize = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  try {
    const data = db.prepare(`
      SELECT wr.*, m.name as merchant_name, m.phone as merchant_phone
      FROM wechat_requests wr
      LEFT JOIN merchants m ON wr.merchant_id = m.id
      ORDER BY wr.id DESC LIMIT ? OFFSET ?
    `).all(parseInt(pageSize), offset);
    const total = db.prepare('SELECT COUNT(*) as total FROM wechat_requests').get().total;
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

module.exports = router;
