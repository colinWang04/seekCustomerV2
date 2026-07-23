/**
 * 用户管理路由
 * 提供注册、登录、信息管理、权限控制
 */
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../database');

// ============ 辅助函数 ============

// 生成简易 token（实际部署建议用 JWT）
function generateToken(userId, role) {
  const raw = `${userId}:${role}:${Date.now()}:${crypto.randomBytes(8).toString('hex')}`;
  return Buffer.from(raw).toString('base64');
}

// 解析 token
function parseToken(token) {
  try {
    const raw = Buffer.from(token, 'base64').toString();
    const parts = raw.split(':');
    return { userId: parseInt(parts[0]), role: parts[1], ts: parseInt(parts[2]) };
  } catch (e) {
    return null;
  }
}

// 鉴权中间件
function authMiddleware(req, res, next) {
  const token = req.headers.authorization || req.query.token || req.body?.token;
  if (!token) {
    return res.status(401).json({ success: false, message: '未登录' });
  }
  const info = parseToken(token);
  if (!info || !info.userId) {
    return res.status(401).json({ success: false, message: '登录已过期' });
  }
  // 检查用户是否存在
  const user = db.prepare('SELECT id, username, nickname, role, status FROM users WHERE id = ?').get(info.userId);
  if (!user || user.status !== 'active') {
    return res.status(403).json({ success: false, message: '账户已被禁用' });
  }
  req.currentUser = user;
  next();
}

// 管理员鉴权中间件
function adminMiddleware(req, res, next) {
  if (req.currentUser?.role !== 'admin') {
    return res.status(403).json({ success: false, message: '需要管理员权限' });
  }
  next();
}

// 记录用户操作日志
function logAction(userId, action, detail = '', ip = '') {
  try {
    db.prepare('INSERT INTO user_logs (user_id, action, detail, ip) VALUES (?, ?, ?, ?)').run(userId, action, detail, ip);
  } catch (e) { /* ignore */ }
}

// ============ 公开接口 ============

// POST /api/user/register - 注册
router.post('/register', (req, res) => {
  try {
    const { username, password, nickname, email } = req.body;
    if (!username || !password) {
      return res.status(400).json({ success: false, message: '用户名和密码不能为空' });
    }
    if (username.length < 3 || username.length > 20) {
      return res.status(400).json({ success: false, message: '用户名长度3-20个字符' });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: '密码长度不少于6位' });
    }

    // 检查重名
    const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (exists) {
      return res.status(400).json({ success: false, message: '用户名已存在' });
    }

    const hash = bcrypt.hashSync(password, 10);
    const result = db.prepare('INSERT INTO users (username, password, nickname, email) VALUES (?, ?, ?, ?)').run(
      username, hash, nickname || username, email || ''
    );

    const token = generateToken(result.lastInsertRowid, 'user');
    logAction(result.lastInsertRowid, 'register', '注册账户', req.ip);

    res.json({
      success: true,
      message: '注册成功',
      token,
      user: { id: result.lastInsertRowid, username, nickname: nickname || username, role: 'user' }
    });
  } catch (e) {
    res.status(500).json({ success: false, message: '注册失败: ' + e.message });
  }
});

// POST /api/user/login - 登录
router.post('/login', (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ success: false, message: '用户名和密码不能为空' });
    }

    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user) {
      return res.status(400).json({ success: false, message: '用户名或密码错误' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ success: false, message: '账户已被禁用' });
    }

    if (!bcrypt.compareSync(password, user.password)) {
      return res.status(400).json({ success: false, message: '用户名或密码错误' });
    }

    // 更新登录信息
    db.prepare('UPDATE users SET last_login = datetime("now","localtime"), login_count = login_count + 1 WHERE id = ?').run(user.id);

    const token = generateToken(user.id, user.role);
    logAction(user.id, 'login', '登录系统', req.ip);

    res.json({
      success: true,
      message: '登录成功',
      token,
      user: {
        id: user.id,
        username: user.username,
        nickname: user.nickname || user.username,
        email: user.email || '',
        avatar: user.avatar || '',
        role: user.role,
        last_login: user.last_login,
        login_count: user.login_count + 1,
        created_at: user.created_at
      }
    });
  } catch (e) {
    res.status(500).json({ success: false, message: '登录失败: ' + e.message });
  }
});

// POST /api/user/logout - 退出登录
router.post('/logout', authMiddleware, (req, res) => {
  logAction(req.currentUser.id, 'logout', '退出系统', req.ip);
  res.json({ success: true, message: '已退出' });
});

// GET /api/user/info - 获取当前用户信息
router.get('/info', authMiddleware, (req, res) => {
  const user = db.prepare('SELECT id, username, nickname, email, avatar, role, status, last_login, login_count, created_at FROM users WHERE id = ?').get(req.currentUser.id);
  if (!user) return res.status(404).json({ success: false, message: '用户不存在' });

  // 附带配置
  const profile = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(user.id) || {};

  res.json({ success: true, user, profile });
});

// PUT /api/user/info - 更新用户信息
router.put('/info', authMiddleware, (req, res) => {
  try {
    const { nickname, email, avatar } = req.body;
    const updates = [];
    const params = [];

    if (nickname !== undefined) { updates.push('nickname = ?'); params.push(nickname); }
    if (email !== undefined) { updates.push('email = ?'); params.push(email); }
    if (avatar !== undefined) { updates.push('avatar = ?'); params.push(avatar); }

    if (updates.length > 0) {
      updates.push('updated_at = datetime("now","localtime")');
      params.push(req.currentUser.id);
      db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);
      logAction(req.currentUser.id, 'update_profile', '更新个人资料', req.ip);
    }

    const user = db.prepare('SELECT id, username, nickname, email, avatar, role, status FROM users WHERE id = ?').get(req.currentUser.id);
    res.json({ success: true, message: '已更新', user });
  } catch (e) {
    res.status(500).json({ success: false, message: '更新失败: ' + e.message });
  }
});

// PUT /api/user/password - 修改密码
router.put('/password', authMiddleware, (req, res) => {
  try {
    const { old_password, new_password } = req.body;
    if (!old_password || !new_password) {
      return res.status(400).json({ success: false, message: '旧密码和新密码不能为空' });
    }
    if (new_password.length < 6) {
      return res.status(400).json({ success: false, message: '新密码长度不少于6位' });
    }

    const user = db.prepare('SELECT password FROM users WHERE id = ?').get(req.currentUser.id);
    if (!bcrypt.compareSync(old_password, user.password)) {
      return res.status(400).json({ success: false, message: '旧密码错误' });
    }

    const hash = bcrypt.hashSync(new_password, 10);
    db.prepare('UPDATE users SET password = ?, updated_at = datetime("now","localtime") WHERE id = ?').run(hash, req.currentUser.id);
    logAction(req.currentUser.id, 'change_pwd', '修改密码', req.ip);

    res.json({ success: true, message: '密码已修改' });
  } catch (e) {
    res.status(500).json({ success: false, message: '修改失败: ' + e.message });
  }
});

// GET /api/user/profile - 获取用户配置
router.get('/profile', authMiddleware, (req, res) => {
  const profile = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(req.currentUser.id);
  res.json({ success: true, profile: profile || {} });
});

// PUT /api/user/profile - 更新用户配置
router.put('/profile', authMiddleware, (req, res) => {
  try {
    const { industry, location, target_audience, channels, budget, scale, keywords } = req.body;
    const uid = req.currentUser.id;
    const existing = db.prepare('SELECT id FROM user_profiles WHERE user_id = ?').get(uid);

    if (existing) {
      db.prepare(`
        UPDATE user_profiles SET industry=?, location=?, target_audience=?, channels=?,
          budget=?, scale=?, keywords=?, updated_at=datetime('now','localtime')
        WHERE user_id=?
      `).run(industry || '', location || '', target_audience || '', channels || '',
            budget || '', scale || '', keywords || '', uid);
    } else {
      db.prepare(`
        INSERT INTO user_profiles (user_id, industry, location, target_audience, channels, budget, scale, keywords)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(uid, industry || '', location || '', target_audience || '', channels || '',
             budget || '', scale || '', keywords || '');
    }

    logAction(uid, 'config', '更新获客配置', req.ip);
    res.json({ success: true, message: '配置已保存' });
  } catch (e) {
    res.status(500).json({ success: false, message: '保存失败: ' + e.message });
  }
});

// ============ 管理员接口 ============

// GET /api/user/list - 用户列表
router.get('/list', authMiddleware, adminMiddleware, (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 20;
  const offset = (page - 1) * limit;
  const keyword = req.query.keyword || '';

  let where = '';
  const params = [];
  if (keyword) {
    where = 'WHERE username LIKE ? OR nickname LIKE ? OR email LIKE ?';
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const total = db.prepare(`SELECT COUNT(*) as count FROM users ${where}`).get(...params).count;
  const list = db.prepare(`SELECT id, username, nickname, email, role, status, last_login, login_count, created_at FROM users ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);

  res.json({ success: true, data: list, total, page, limit });
});

// PUT /api/user/status - 修改用户状态（启用/禁用）
router.put('/status', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const { user_id, status } = req.body;
    if (!user_id || !['active', 'disabled'].includes(status)) {
      return res.status(400).json({ success: false, message: '参数错误' });
    }
    if (user_id === req.currentUser.id) {
      return res.status(400).json({ success: false, message: '不能操作自己的账户' });
    }
    db.prepare('UPDATE users SET status = ?, updated_at = datetime("now","localtime") WHERE id = ?').run(status, user_id);
    logAction(req.currentUser.id, status === 'active' ? 'enable_user' : 'disable_user', `用户ID:${user_id}`, req.ip);
    res.json({ success: true, message: '状态已更新' });
  } catch (e) {
    res.status(500).json({ success: false, message: '操作失败: ' + e.message });
  }
});

// DELETE /api/user/remove - 删除用户
router.delete('/remove', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const { user_id } = req.body;
    if (!user_id) return res.status(400).json({ success: false, message: '参数错误' });
    if (user_id === req.currentUser.id) {
      return res.status(400).json({ success: false, message: '不能删除自己的账户' });
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(user_id);
    logAction(req.currentUser.id, 'delete_user', `删除用户ID:${user_id}`, req.ip);
    res.json({ success: true, message: '已删除' });
  } catch (e) {
    res.status(500).json({ success: false, message: '删除失败: ' + e.message });
  }
});

// GET /api/user/logs - 用户操作日志
router.get('/logs', authMiddleware, adminMiddleware, (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 50;
  const offset = (page - 1) * limit;
  const userId = req.query.user_id || '';

  let where = '';
  const params = [];
  if (userId) {
    where = 'WHERE ul.user_id = ?';
    params.push(parseInt(userId));
  }

  const total = db.prepare(`SELECT COUNT(*) as count FROM user_logs ul ${where}`).get(...params).count;
  const list = db.prepare(`
    SELECT ul.*, u.username, u.nickname
    FROM user_logs ul
    LEFT JOIN users u ON u.id = ul.user_id
    ${where}
    ORDER BY ul.created_at DESC LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  res.json({ success: true, data: list, total, page, limit });
});

// 导出中间件供其他路由使用
router.authMiddleware = authMiddleware;
router.adminMiddleware = adminMiddleware;

module.exports = router;
