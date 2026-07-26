const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const config = require('./config');

// 确保 data 目录存在
const dataDir = path.dirname(config.dbPath);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(config.dbPath);

// 启用 WAL 模式提升并发性能
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// 建表
db.exec(`
  -- 抖音账号
  CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nickname TEXT,
    avatar TEXT,
    cookies TEXT,
    status TEXT DEFAULT 'offline',  -- offline, online, expired
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 搜索关键词
  CREATE TABLE IF NOT EXISTS keywords (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    keyword TEXT NOT NULL,
    sort_type TEXT DEFAULT 'general',  -- general, video, hot, user
    status TEXT DEFAULT 'active',      -- active, paused
    created_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 抓取的视频
  CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    keyword_id INTEGER,
    video_id TEXT UNIQUE,
    title TEXT,
    author TEXT,
    author_id TEXT,
    avatar TEXT,
    like_count INTEGER DEFAULT 0,
    comment_count INTEGER DEFAULT 0,
    share_count INTEGER DEFAULT 0,
    collect_count INTEGER DEFAULT 0,
    duration TEXT,
    cover_url TEXT,
    video_url TEXT,
    description TEXT,
    scraped_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (keyword_id) REFERENCES keywords(id) ON DELETE SET NULL
  );

  -- 评论/回复模板
  CREATE TABLE IF NOT EXISTS templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,           -- comment, reply
    name TEXT DEFAULT '',
    description TEXT DEFAULT '',
    content TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    created_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 自动任务定义
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    type TEXT NOT NULL,           -- scrape, comment, reply, mixed
    keyword_ids TEXT,             -- JSON array
    template_id INTEGER,
    schedule TEXT,                -- cron 表达式
    max_executions INTEGER DEFAULT 0,  -- 0 表示不限次数
    interval_minutes INTEGER DEFAULT 0, -- 执行间隔（分钟）
    status TEXT DEFAULT 'active', -- active, paused, completed
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE SET NULL
  );

  -- 任务执行记录
  CREATE TABLE IF NOT EXISTS task_executions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER,
    status TEXT DEFAULT 'running',  -- running, completed, failed
    started_at DATETIME DEFAULT (datetime('now','localtime')),
    completed_at DATETIME,
    result_message TEXT,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
  );

  -- 操作日志
  CREATE TABLE IF NOT EXISTS operation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,           -- login, scrape, comment, reply, task_run, fetch_comments
    target TEXT,                  -- 操作对象描述
    content TEXT,                 -- 操作详情
    status TEXT DEFAULT 'success', -- success, failed
    message TEXT,
    task_execution_id INTEGER,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (task_execution_id) REFERENCES task_executions(id) ON DELETE SET NULL
  );

  -- 视频评论
  CREATE TABLE IF NOT EXISTS video_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id TEXT NOT NULL,
    comment_id TEXT UNIQUE,
    author TEXT,
    author_id TEXT,
    avatar TEXT,
    content TEXT,
    like_count INTEGER DEFAULT 0,
    reply_count INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (video_id) REFERENCES videos(video_id) ON DELETE CASCADE
  );
`);

// 兼容性迁移
try { db.exec('ALTER TABLE videos ADD COLUMN collect_count INTEGER DEFAULT 0'); } catch(e) {}
try { db.exec('ALTER TABLE xhs_posts ADD COLUMN xsec_token TEXT DEFAULT ""'); } catch(e) {}
try { db.exec('ALTER TABLE generated_posts ADD COLUMN image_url TEXT'); } catch(e) {}
try { db.exec('ALTER TABLE xhs_accounts ADD COLUMN local_storage TEXT DEFAULT "{}"'); } catch(e) {}
try { db.exec('ALTER TABLE xhs_accounts ADD COLUMN last_url TEXT DEFAULT ""'); } catch(e) {}
try { db.exec('ALTER TABLE xhs_accounts ADD COLUMN fingerprint TEXT DEFAULT NULL'); } catch(e) {}

// ========== 小红书相关表 ==========
db.exec(`
  -- 小红书账号
  CREATE TABLE IF NOT EXISTS xhs_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nickname TEXT,
    user_id TEXT,
    avatar TEXT,
    cookies TEXT,
    status TEXT DEFAULT 'offline',
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 小红书帖子
  CREATE TABLE IF NOT EXISTS xhs_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id TEXT UNIQUE,
    keyword TEXT,
    title TEXT,
    desc TEXT,
    author TEXT,
    author_id TEXT,
    avatar TEXT,
    like_count INTEGER DEFAULT 0,
    collect_count INTEGER DEFAULT 0,
    comment_count INTEGER DEFAULT 0,
    share_count INTEGER DEFAULT 0,
    follower_count INTEGER DEFAULT 0,
    xsec_token TEXT DEFAULT '',
    images TEXT,            -- JSON 数组
    video_url TEXT,
    post_url TEXT,
    tags TEXT,              -- JSON 数组
    scraped_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 生成的小红书帖子（AI创作）
  CREATE TABLE IF NOT EXISTS generated_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    keywords TEXT,
    prompt TEXT,
    title TEXT,
    content TEXT,
    hashtags TEXT,           -- JSON 数组
    cover_desc TEXT,
    image_url TEXT,          -- 嵌入的封面/配图 URL（本地路径或远程 URL）
    platform TEXT DEFAULT 'xiaohongshu',  -- xiaohongshu / douyin
    status TEXT DEFAULT 'draft',          -- draft / published
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 小红书评论
  CREATE TABLE IF NOT EXISTS xhs_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id TEXT NOT NULL,
    comment_id TEXT UNIQUE,
    author TEXT,
    author_id TEXT,
    avatar TEXT,
    content TEXT,
    like_count INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (post_id) REFERENCES xhs_posts(post_id) ON DELETE CASCADE
  );
`);

// ========== 地图商户相关表 ==========
db.exec(`
  CREATE TABLE IF NOT EXISTS merchants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,           -- baidu, amap
    keyword TEXT,
    city TEXT,
    name TEXT,
    address TEXT,
    phone TEXT,
    phone_extra TEXT,               -- 多个电话用逗号分隔
    category TEXT,                  -- 分类
    rating REAL DEFAULT 0,          -- 评分
    review_count INTEGER DEFAULT 0, -- 评价数
    price TEXT,                     -- 人均价格
    opening_hours TEXT,             -- 营业时间
    lng TEXT,                       -- 经度
    lat TEXT,                       -- 纬度
    district TEXT,                  -- 区域/商圈
    tags TEXT,                      -- 标签（JSON）
    source_url TEXT,
    scraped_at DATETIME DEFAULT (datetime('now','localtime'))
  );
`);

// 兼容迁移
try { db.exec('ALTER TABLE merchants ADD COLUMN phone_extra TEXT DEFAULT ""'); } catch(e) {}
try { db.exec('ALTER TABLE merchants ADD COLUMN wechat_status TEXT DEFAULT "unchecked"'); } catch(e) {}
try { db.exec('ALTER TABLE merchants ADD COLUMN wechat_checked_at DATETIME'); } catch(e) {}

// 微信账号表
db.exec(`
  CREATE TABLE IF NOT EXISTS wechat_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nickname TEXT,
    avatar TEXT,
    status TEXT DEFAULT 'offline',
    qr_code TEXT,
    cookies TEXT,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime'))
  );
`);

// 好友请求记录表
db.exec(`
  CREATE TABLE IF NOT EXISTS wechat_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    merchant_id INTEGER NOT NULL,
    account_id INTEGER,
    phone TEXT,
    status TEXT DEFAULT 'pending',
    message TEXT,
    sent_at DATETIME,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (merchant_id) REFERENCES merchants(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES wechat_accounts(id) ON DELETE SET NULL
  );
`);

// ========== AI 新手引导相关表 ==========
db.exec(`
  -- 系统用户
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    nickname TEXT DEFAULT '',
    email TEXT DEFAULT '',
    avatar TEXT DEFAULT '',
    role TEXT DEFAULT 'user',        -- user, admin
    status TEXT DEFAULT 'active',   -- active, disabled
    last_login DATETIME,
    login_count INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 用户配置（与 onboard 共用）
  CREATE TABLE IF NOT EXISTS user_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER UNIQUE DEFAULT 1,
    industry TEXT DEFAULT '',
    location TEXT DEFAULT '',
    target_audience TEXT DEFAULT '',
    channels TEXT DEFAULT '',
    budget TEXT DEFAULT '',
    scale TEXT DEFAULT '',
    keywords TEXT DEFAULT '',
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- 引导会话
  CREATE TABLE IF NOT EXISTS onboard_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER UNIQUE DEFAULT 1,
    current_step TEXT DEFAULT 'industry',
    snapshot_json TEXT DEFAULT '{}',
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- 对话日志
  CREATE TABLE IF NOT EXISTS onboard_chat_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- 用户操作日志
  CREATE TABLE IF NOT EXISTS user_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,
    action TEXT NOT NULL,          -- login, logout, update_profile, change_pwd, create, delete, config
    detail TEXT DEFAULT '',
    ip TEXT DEFAULT '',
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

// 插入默认管理员（密码: admin123）
const defaultUser = db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
if (!defaultUser) {
  const bcrypt = require('bcryptjs');
  const hash = bcrypt.hashSync('admin123', 10);
  db.prepare('INSERT INTO users (username, password, nickname, role) VALUES (?, ?, ?, ?)').run('admin', hash, '管理员', 'admin');
}

// ========== 自动迁移：确保新字段已添加到已存在的表 ==========
try {
  const tmplCols = db.prepare("PRAGMA table_info(templates)").all().map(c => c.name);
  if (!tmplCols.includes('name')) db.exec("ALTER TABLE templates ADD COLUMN name TEXT DEFAULT ''");
  if (!tmplCols.includes('description')) db.exec("ALTER TABLE templates ADD COLUMN description TEXT DEFAULT ''");
} catch(e) { console.error('Migration error:', e.message); }

// ========== 迁移：去重 keywords 表中的重复关键词 ==========
try {
  // 找出所有有重复名称的关键词
  const dupGroups = db.prepare('SELECT keyword, COUNT(*) as cnt FROM keywords GROUP BY keyword HAVING cnt > 1').all();
  if (dupGroups.length > 0) {
    console.log(`[migration] 发现 ${dupGroups.length} 组重复关键词，正在合并...`);
    const tx = db.transaction(() => {
      for (const group of dupGroups) {
        // 取最新的 ID（ORDER BY id DESC 第一条）
        const latest = db.prepare('SELECT id, keyword FROM keywords WHERE keyword = ? ORDER BY id DESC LIMIT 1').get(group.keyword);
        // 找出所有旧 ID（排除最新）
        const oldIds = db.prepare('SELECT id FROM keywords WHERE keyword = ? AND id != ? ORDER BY id').all(group.keyword, latest.id).map(r => r.id);
        if (oldIds.length === 0) continue;

        // 将 videos.keyword_id 从旧 ID 更新到最新 ID
        for (const oldId of oldIds) {
          const affected = db.prepare('UPDATE videos SET keyword_id = ? WHERE keyword_id = ?').run(latest.id, oldId).changes;
          if (affected > 0) console.log(`[migration]   视频 ${affected} 条: keyword_id ${oldId} → ${latest.id} (${group.keyword})`);
        }

        // 删除旧 ID 的关键词记录
        for (const oldId of oldIds) {
          db.prepare('DELETE FROM keywords WHERE id = ?').run(oldId);
        }
        console.log(`[migration]   ✅ 合并完成: 旧ID [${oldIds.join(',')}] → ${latest.id}, 已删除`);
      }
    });
    tx();
  }
} catch(e) { console.error('[migration] 关键词去重失败:', e.message); }

// ========== 迁移：给 keywords.keyword 加 UNIQUE 约束 ==========
try {
  // SQLite 不支持直接 ALTER TABLE ADD CONSTRAINT，需要重建表
  // 先在现有表上建立 UNIQUE 索引（推荐做法，比重建表更安全）
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_keywords_unique ON keywords(keyword)');
  console.log('[migration] ✅ keywords 唯一索引已建立');
} catch(e) { console.error('[migration] 建立唯一索引失败:', e.message); }

module.exports = db;
