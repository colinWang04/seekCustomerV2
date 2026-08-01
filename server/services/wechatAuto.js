/**
 * wechatAuto.js —— 微信 AI 自动回复
 *
 * 架构：
 *  - Node 端：配置管理(wechat_auto_config)、启动/停止 Python 微信监听进程、消息记录查询
 *  - Python 端：wx_auto_listener.py 用 pyweixin 遍历微信会话，读取配置(seek.db)+LLM(llm_config.json)，
 *            命中指定用户+关键词时生成 AI 回复并自动发送，写消息记录到 seek.db
 *
 * Python 独立读写同一个 seek.db 和 llm_config.json，不依赖 Node HTTP（避免认证复杂度）。
 */
const db = require('../database');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const PYTHON = 'C:\\Users\\colin\\.workbuddy\\binaries\\python\\versions\\3.11.9\\python.exe';
const LISTENER_SCRIPT = path.join(__dirname, '..', '..', 'wx_auto_listener.py');
const DB_PATH = path.join(__dirname, '..', '..', 'data', 'seek.db');
const LLM_CONFIG_PATH = path.join(__dirname, '..', '..', 'data', 'llm_config.json');

let listenerProc = null;

// ============ 配置管理 ============
function safeParse(s, def = []) {
  try { const v = JSON.parse(s); return Array.isArray(v) ? v : def; } catch (e) { return def; }
}

// 保证每个 user_id 只有一条微信配置记录
function ensureSingleConfig(userId) {
  // 若该用户存在多条配置，只保留最新一条，删除旧的（保证唯一）
  try {
    const rows = db.prepare('SELECT id FROM wechat_auto_config WHERE user_id = ? ORDER BY id DESC').all(userId);
    for (let i = 1; i < rows.length; i++) {
      db.prepare('DELETE FROM wechat_auto_config WHERE id = ?').run(rows[i].id);
    }
  } catch (e) { /* ignore */ }
}

function getConfig(userId = 1) {
  try {
    ensureSingleConfig(userId);  // 保证唯一
    let row = db.prepare('SELECT * FROM wechat_auto_config WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);
    if (!row) {
      db.prepare(`INSERT INTO wechat_auto_config (user_id, target_friends, keywords, prompt, duration, chat_only, enabled) VALUES (?, '[]', '[]', '', '10min', 1, 0)`)
        .run(userId);
      row = db.prepare('SELECT * FROM wechat_auto_config WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);
    }
    return {
      id: row.id,
      user_id: row.user_id,
      target_friends: safeParse(row.target_friends),
      keywords: safeParse(row.keywords),
      prompt: row.prompt || '',
      duration: row.duration || '10min',
      chat_only: !!row.chat_only,
      enabled: !!row.enabled,
      llmConfigured: (() => {
        try {
          const c = JSON.parse(fs.readFileSync(LLM_CONFIG_PATH, 'utf-8'));
          return !!c.apiKey;
        } catch (e) { return false; }
      })(),
    };
  } catch (e) {
    return { target_friends: [], keywords: [], prompt: '', duration: '10min', chat_only: true, enabled: false, llmConfigured: false };
  }
}

function saveConfig(userId = 1, data = {}) {
  const cfg = getConfig(userId);  // 内部已 ensureSingleConfig 保证唯一
  const target_friends = JSON.stringify(Array.isArray(data.target_friends) ? data.target_friends : (cfg.target_friends || []));
  const keywords = JSON.stringify(Array.isArray(data.keywords) ? data.keywords : (cfg.keywords || []));
  const prompt = typeof data.prompt === 'string' ? data.prompt : (cfg.prompt || '');
  const duration = data.duration || cfg.duration || '10min';
  const chat_only = data.chat_only !== undefined ? (data.chat_only ? 1 : 0) : (cfg.chat_only ? 1 : 0);
  const enabled = data.enabled !== undefined ? (data.enabled ? 1 : 0) : (cfg.enabled ? 1 : 0);
  db.prepare(`UPDATE wechat_auto_config SET target_friends=?, keywords=?, prompt=?, duration=?, chat_only=?, enabled=?, updated_at=datetime('now','localtime') WHERE id=?`)
    .run(target_friends, keywords, prompt, duration, chat_only, enabled, cfg.id);
  return getConfig(userId);
}

// ============ 消息记录 ============
function getMessages(userId, limit = 100) {
  try {
    return db.prepare('SELECT * FROM wechat_auto_messages WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit);
  } catch (e) { return []; }
}

// ============ Python 监听进程管理 ============
function startListener(userId = 1, onExit) {
  if (listenerProc) {
    return { started: false, message: '监听已在运行', running: true };
  }
  const cfg = getConfig(userId);
  if (!cfg.enabled) {
    return { started: false, message: '请先开启自动回复开关' };
  }
  if (cfg.target_friends.length === 0) {
    return { started: false, message: '请先配置要监听的指定用户' };
  }
  if (!cfg.llmConfigured) {
    return { started: false, message: '大模型未配置，请先在 AI 获客设置中配置 LLM' };
  }
  if (!fs.existsSync(LISTENER_SCRIPT)) {
    return { started: false, message: '监听脚本不存在: ' + LISTENER_SCRIPT };
  }

  const env = {
    ...process.env,
    PYTHONIOENCODING: 'utf-8',
    WECHAT_AUTO_DB: DB_PATH,
    WECHAT_AUTO_LLM: LLM_CONFIG_PATH,
    WECHAT_AUTO_USER: String(userId),
  };
  try {
    listenerProc = spawn(PYTHON, [LISTENER_SCRIPT], { env, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
    listenerProc.stdout.on('data', d => console.log('[wechat-listener]', d.toString().trim()));
    listenerProc.stderr.on('data', d => console.error('[wechat-listener-err]', d.toString().trim()));
    listenerProc.on('close', (code) => {
      console.log('[wechat-listener] 进程退出 code=', code);
      listenerProc = null;
      if (onExit) onExit(code);
    });
    return { started: true, message: '监听已启动', running: true };
  } catch (e) {
    return { started: false, message: '启动监听失败: ' + e.message };
  }
}

function stopListener() {
  if (listenerProc) {
    try { listenerProc.kill(); } catch (e) { /* ignore */ }
    listenerProc = null;
    return { stopped: true, message: '监听已停止' };
  }
  return { stopped: false, message: '监听未在运行' };
}

function isRunning() {
  return !!(listenerProc && listenerProc.exitCode === null);
}

module.exports = {
  getConfig,
  saveConfig,
  getMessages,
  startListener,
  stopListener,
  isRunning,
};
