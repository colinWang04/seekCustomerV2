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
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
    user_id INTEGER DEFAULT 1,      -- 所属用户
    keyword TEXT NOT NULL,
    sort_type TEXT DEFAULT 'general',  -- general, video, hot, user
    status TEXT DEFAULT 'active',      -- active, paused
    created_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 抓取的视频
  CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
    user_id INTEGER DEFAULT 1,      -- 所属用户
    name TEXT NOT NULL,
    type TEXT NOT NULL,           -- scrape, comment, reply, mixed, monitor_reply
    keyword_ids TEXT,             -- JSON array
    template_id INTEGER,
    schedule TEXT,                -- cron 表达式
    max_executions INTEGER DEFAULT 0,  -- 0 表示不限次数
    interval_minutes INTEGER DEFAULT 0, -- 执行间隔（分钟）
    status TEXT DEFAULT 'active', -- active, paused, completed
    monitor_platform TEXT,        -- 监控平台 douyin / xiaohongshu（monitor_reply 任务用）
    monitor_ids TEXT,             -- 监控目标 ID 列表（JSON array，视频或笔记 id）
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE SET NULL
  );

  -- 评论监控自动回复记录（防重复回复同一评论）
  CREATE TABLE IF NOT EXISTS monitor_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,      -- 所属用户
    platform TEXT NOT NULL,         -- douyin / xiaohongshu
    source_id TEXT NOT NULL,        -- 目标视频 id 或笔记 id
    comment_id TEXT NOT NULL,       -- 已回复的评论 id
    reply_text TEXT,                -- 回复内容
    task_id INTEGER,
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    UNIQUE (user_id, platform, source_id, comment_id)
  );

  -- 任务执行记录
  CREATE TABLE IF NOT EXISTS task_executions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
try { db.exec('ALTER TABLE generated_posts ADD COLUMN published_url TEXT DEFAULT ""'); } catch(e) {}
try { db.exec('ALTER TABLE generated_posts ADD COLUMN published_platform TEXT DEFAULT ""'); } catch(e) {}
try { db.exec('ALTER TABLE xhs_accounts ADD COLUMN local_storage TEXT DEFAULT "{}"'); } catch(e) {}
try { db.exec('ALTER TABLE xhs_accounts ADD COLUMN last_url TEXT DEFAULT ""'); } catch(e) {}
try { db.exec('ALTER TABLE xhs_accounts ADD COLUMN fingerprint TEXT DEFAULT NULL'); } catch(e) {}

// ========== 用户数据隔离迁移：为所有业务表添加 user_id 字段 ==========
// 说明：现有数据默认归属 user_id=1（管理员），之后新建的数据归属各自用户
{
  const USER_DATA_TABLES = [
    'accounts', 'keywords', 'videos', 'templates', 'tasks',
    'task_executions', 'operation_logs', 'video_comments',
    'xhs_accounts', 'xhs_posts', 'generated_posts', 'xhs_comments',
    'merchants', 'wechat_accounts', 'wechat_requests', 'puppeteer_accounts',
  ];
  for (const t of USER_DATA_TABLES) {
    try {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
      if (!cols.includes('user_id')) {
        db.exec(`ALTER TABLE ${t} ADD COLUMN user_id INTEGER DEFAULT 1`);
        console.log(`[migration] ✅ ${t}.user_id 字段已添加`);
      }
    } catch(e) {
      // 表可能不存在（新库），忽略
      if (!/no such table/i.test(e.message)) {
        console.error(`[migration] ${t} 添加 user_id 失败:`, e.message);
      }
    }
  }
}

// 特殊处理 xhs_accounts：旧版的 user_id(TEXT) 实际是小红书平台用户ID，改名为 xhs_user_id
try {
  const xhsCols = db.prepare('PRAGMA table_info(xhs_accounts)').all();
  const legacyXhsUserId = xhsCols.find(c => c.name === 'user_id' && c.type.toUpperCase() === 'TEXT');
  if (legacyXhsUserId) {
    db.exec('ALTER TABLE xhs_accounts RENAME COLUMN user_id TO xhs_user_id');
    // 重命名后补上系统 user_id 字段
    const newCols = db.prepare('PRAGMA table_info(xhs_accounts)').all().map(c => c.name);
    if (!newCols.includes('user_id')) {
      db.exec('ALTER TABLE xhs_accounts ADD COLUMN user_id INTEGER DEFAULT 1');
    }
    console.log('[migration] ✅ xhs_accounts.user_id(TEXT) 已重命名为 xhs_user_id，并添加系统 user_id');
  }
} catch(e) { console.error('[migration] xhs_accounts user_id 重命名失败:', e.message); }

// 关键词唯一索引改为按用户隔离（在文件末尾去重迁移后统一创建）

// ========== 小红书相关表 ==========
db.exec(`
  -- 小红书账号
  CREATE TABLE IF NOT EXISTS xhs_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,      -- 所属用户
    nickname TEXT,
    xhs_user_id TEXT,
    avatar TEXT,
    cookies TEXT,
    status TEXT DEFAULT 'offline',
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 小红书帖子
  CREATE TABLE IF NOT EXISTS xhs_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
    user_id INTEGER DEFAULT 1,      -- 所属用户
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

  -- 创作中心任务队列（持久化，刷新/重启后任务仍在）
  CREATE TABLE IF NOT EXISTS gen_tasks (
    id TEXT PRIMARY KEY,
    user_id INTEGER DEFAULT 1,          -- 所属用户
    type TEXT NOT NULL,                 -- image / video
    prompt TEXT,
    status TEXT DEFAULT 'pending',      -- pending / running / done / failed
    result_url TEXT,
    error TEXT,
    published_url TEXT,                 -- 发布后的小红书/抖音链接
    created_at INTEGER,
    completed_at INTEGER
  );

  -- 微信 AI 自动回复配置
  CREATE TABLE IF NOT EXISTS wechat_auto_config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,
    target_friends TEXT DEFAULT '[]',   -- 指定用户名单(JSON数组)
    keywords TEXT DEFAULT '[]',         -- 触发关键词(JSON数组)
    prompt TEXT DEFAULT '',             -- AI 提示词(可留空用默认)
    duration TEXT DEFAULT '10min',      -- 监听时长
    chat_only INTEGER DEFAULT 1,        -- 是否只回私聊
    enabled INTEGER DEFAULT 0,          -- 开关
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime'))
  );

  -- 微信 AI 自动回复消息记录
  CREATE TABLE IF NOT EXISTS wechat_auto_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,
    friend TEXT,                        -- 消息发送人
    content TEXT,                       -- 收到的消息
    reply TEXT,                         -- AI 生成的回复
    triggered INTEGER DEFAULT 0,        -- 是否命中关键词触发
    ai_reply INTEGER DEFAULT 0,         -- 回复是否由 AI 生成
    created_at DATETIME DEFAULT (datetime('now','localtime'))
  );
`);

// ========== 地图商户相关表 ==========
db.exec(`
  CREATE TABLE IF NOT EXISTS merchants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
    user_id INTEGER DEFAULT 1,      -- 所属用户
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
    user_id INTEGER DEFAULT 1,      -- 所属用户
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

  -- 用户 ⇄ SAU 多媒体账号 关联表
  CREATE TABLE IF NOT EXISTS user_sau_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    sau_account_id INTEGER NOT NULL,
    platform TEXT DEFAULT '',
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    UNIQUE(user_id, sau_account_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

// ========== Puppeteer 账号（独立浏览器登录） ==========
db.exec(`
  CREATE TABLE IF NOT EXISTS puppeteer_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER DEFAULT 1,        -- 所属用户
    platform TEXT NOT NULL,           -- 'douyin', 'xiaohongshu'
    nickname TEXT,
    avatar TEXT,
    cookies TEXT,
    local_storage TEXT DEFAULT '{}',  -- 按 origin 保存的 localStorage 会话数据
    status TEXT DEFAULT 'offline',    -- offline, online, expired
    created_at DATETIME DEFAULT (datetime('now','localtime')),
    updated_at DATETIME DEFAULT (datetime('now','localtime'))
  );
`);

// 兼容迁移：已有库补 local_storage 字段
try { db.exec('ALTER TABLE puppeteer_accounts ADD COLUMN local_storage TEXT DEFAULT "{}"'); } catch(e) {}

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

// tasks 表迁移：评论监控自动回复相关字段
try {
  const taskCols = db.prepare('PRAGMA table_info(tasks)').all().map(c => c.name);
  if (!taskCols.includes('monitor_platform')) db.exec("ALTER TABLE tasks ADD COLUMN monitor_platform TEXT DEFAULT ''");
  if (!taskCols.includes('monitor_ids')) db.exec("ALTER TABLE tasks ADD COLUMN monitor_ids TEXT DEFAULT '[]'");
} catch(e) { console.error('Migration error (tasks):', e.message); }

// gen_tasks 表迁移：发布链接字段
try {
  const gtCols = db.prepare('PRAGMA table_info(gen_tasks)').all().map(c => c.name);
  if (!gtCols.includes('published_url')) db.exec('ALTER TABLE gen_tasks ADD COLUMN published_url TEXT DEFAULT NULL');
} catch(e) { console.error('Migration error (gen_tasks):', e.message); }

// generated_posts 表迁移：确保 published_url / published_platform 存在
try {
  const gpCols = db.prepare('PRAGMA table_info(generated_posts)').all().map(c => c.name);
  if (!gpCols.includes('published_url')) db.exec('ALTER TABLE generated_posts ADD COLUMN published_url TEXT DEFAULT NULL');
  if (!gpCols.includes('published_platform')) db.exec("ALTER TABLE generated_posts ADD COLUMN published_platform TEXT DEFAULT ''");
} catch(e) { console.error('Migration error (generated_posts):', e.message); }

// 兼容迁移：确保 monitor_replies 表存在（老库首次启动时补建）
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS monitor_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 1,
      platform TEXT NOT NULL,
      source_id TEXT NOT NULL,
      comment_id TEXT NOT NULL,
      reply_text TEXT,
      task_id INTEGER,
      created_at DATETIME DEFAULT (datetime('now','localtime')),
      UNIQUE (user_id, platform, source_id, comment_id)
    )
  `);
} catch(e) { console.error('Migration error (monitor_replies):', e.message); }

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

// ========== 迁移：keywords 唯一索引（按用户隔离）
// 注意：必须在去重迁移之后创建，否则旧库中的重复关键词会导致唯一索引创建失败
try {
  // 先删除可能存在的全局唯一索引，再建立按用户隔离的联合唯一索引
  db.exec('DROP INDEX IF EXISTS idx_keywords_unique');
  db.exec('DROP INDEX IF EXISTS idx_keywords_user_keyword');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_keywords_user_keyword ON keywords(user_id, keyword)');
  console.log('[migration] ✅ keywords 按用户唯一索引已建立 (user_id, keyword)');
} catch(e) { console.error('[migration] 建立 keywords 用户唯一索引失败:', e.message); }

module.exports = db;
