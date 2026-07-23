/**
 * AI 新手引导路由
 * 提供对话式配置引导，LLM 模拟 + Function Calling 自动配置写入
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const db = require('../database');

// ============ 知识库加载 ============
const KNOWLEDGE_DIR = path.join(__dirname, '..', '..', 'knowledge');
const knowledgeCache = {};

function loadKnowledge(industry) {
  if (knowledgeCache[industry]) return knowledgeCache[industry];
  const filePath = path.join(KNOWLEDGE_DIR, industry + '.md');
  try {
    if (fs.existsSync(filePath)) {
      knowledgeCache[industry] = fs.readFileSync(filePath, 'utf-8');
    } else {
      knowledgeCache[industry] = '';
    }
  } catch (e) {
    knowledgeCache[industry] = '';
  }
  return knowledgeCache[industry];
}

function listIndustries() {
  try {
    if (!fs.existsSync(KNOWLEDGE_DIR)) return [];
    return fs.readdirSync(KNOWLEDGE_DIR)
      .filter(f => f.endsWith('.md'))
      .map(f => f.replace('.md', ''));
  } catch (e) {
    return [];
  }
}

// ============ LLM 配置 ============
// 优先读取环境变量，其次读取配置文件
function getLLMConfig() {
  const envProvider = process.env.LLM_PROVIDER;
  const envApiKey = process.env.LLM_API_KEY;
  const envBaseUrl = process.env.LLM_BASE_URL;
  const envModel = process.env.LLM_MODEL;

  if (envProvider && envApiKey) {
    return {
      provider: envProvider,
      apiKey: envApiKey,
      baseUrl: envBaseUrl || '',
      model: envModel || 'gpt-3.5-turbo',
      configured: true
    };
  }

  // 尝试从配置文件读取
  const configPath = path.join(__dirname, '..', '..', 'data', 'llm_config.json');
  try {
    if (fs.existsSync(configPath)) {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (config.apiKey) {
        return {
          provider: config.provider || 'openai',
          apiKey: config.apiKey,
          baseUrl: config.baseUrl || '',
          model: config.model || 'gpt-3.5-turbo',
          configured: true
        };
      }
    }
  } catch (e) { /* ignore */ }

  return { configured: false };
}

// ============ 模拟 LLM 对话引擎 ============
// 实际部署时替换为真实 LLM API 调用即可
function simulateLLMReply(message, currentStep, snapshot) {
  const msg = message.toLowerCase().trim();
  let reply = '', nextStep = '', suggestions = [], configUpdate = null;

  switch (currentStep) {
    case 'industry':
      // Step 1: 选择行业
      const knownIndustries = listIndustries();
      const matchedIndustry = knownIndustries.find(ind => msg.includes(ind.slice(0, 2)) || msg.includes(ind));

      if (matchedIndustry || knownIndustries.length > 0) {
        const industry = matchedIndustry || (knownIndustries.includes(msg) ? msg : knownIndustries[0]);
        const knowledge = loadKnowledge(industry);

        reply = '好的！**' + industry + '** 是一个非常好的赛道。';

        if (knowledge) {
          // 从知识库提取关键信息
          const lines = knowledge.split('\n').filter(l => l.startsWith('- ')).slice(0, 3);
          if (lines.length > 0) {
            reply += '\n\n根据行业分析：\n' + lines.join('\n');
          }
        }

        reply += '\n\n接下来，你的目标客户主要在哪些城市或区域？';
        nextStep = 'location';
        configUpdate = { industry };
        suggestions = ['北京', '上海', '广州', '深圳', '杭州', '成都', '武汉', '南京', '全国范围'];
      } else {
        const allIndustries = listIndustries();
        reply = '请选择一个你的业务所属行业，比如：' + (allIndustries.length > 0 ? allIndustries.slice(0, 4).join('、') : '餐饮美食、教育培训、美容美发');
        suggestions = allIndustries.length > 0 ? allIndustries.slice(0, 8) : ['餐饮美食', '教育培训', '美容美发', '家政服务', '零售电商', '医疗健康'];
      }
      break;

    case 'location':
      // Step 2: 选择地点
      const cities = ['北京', '上海', '广州', '深圳', '杭州', '成都', '武汉', '南京', '重庆', '西安', '长沙', '天津'];
      const matchedCity = cities.find(c => msg.includes(c));

      if (matchedCity || msg.includes('全国') || msg.includes('不限')) {
        const location = matchedCity || (msg.includes('全国') ? '全国' : msg);
        const industry = snapshot.industry || '';

        reply = '了解了，目标区域为 **' + location + '**。';

        // 结合行业知识库给出建议
        const knowledge = loadKnowledge(industry);
        if (knowledge) {
          const locLines = knowledge.split('\n').filter(l => l.includes('客群') || l.includes('用户') || l.includes('人群'));
          if (locLines.length > 0) {
            reply += '\n\n根据 ' + industry + ' 行业特点：\n' + locLines.slice(0, 2).map(l => l.replace(/^-\s*/, '• ')).join('\n');
          }
        }

        reply += '\n\n那么，你主要想获取哪类客户呢？描述一下你的目标客群特征。';
        nextStep = 'target';
        configUpdate = { location };
        suggestions = [
          '25-35岁年轻白领',
          '家庭主妇/宝妈群体',
          '高净值消费人群',
          '本地社区居民',
          '学生群体',
          snapshot.industry === '餐饮美食' ? '美食爱好者/吃货' : '有消费能力的成年人'
        ];
      } else {
        reply = '请告诉我你希望在哪座城市开展业务？输入城市名或"全国范围"。';
        suggestions = cities.slice(0, 8);
      }
      break;

    case 'target':
      // Step 3: 目标客群
      configUpdate = { target };
      const industry = snapshot.industry || '';

      reply = '明白了，目标客群是：**' + msg + '**。';

      // 知识库增强回复
      const knowledge = loadKnowledge(industry);
      if (knowledge) {
        const chLines = knowledge.split('\n').filter(l => l.includes('渠道') || l.includes('平台') || l.includes('获客'));
        if (chLines.length > 0) {
          reply += '\n\n针对这个客群，推荐的获客策略：\n' + chLines.slice(0, 3).map(l => l.replace(/^-\s*/, '• ')).join('\n');
        }
      }

      reply += '\n\n最后一步，你希望通过哪些渠道获客？';
      nextStep = 'channels';
      suggestions = ['小红书种草', '抖音短视频', '大众点评/美团', '百度地图推广', '微信公众号', '微信朋友圈广告', '全部渠道'];
      break;

    case 'channels':
      // Step 4: 获客渠道
      configUpdate = { channels: msg };
      const allSnapshot = { ...snapshot, channels: msg };
      const ind = allSnapshot.industry || '';

      reply = '完美！你的配置如下：\n\n';
      reply += '- **行业**：' + (allSnapshot.industry || '未设置') + '\n';
      reply += '- **地点**：' + (allSnapshot.location || '未设置') + '\n';
      reply += '- **目标客群**：' + (allSnapshot.target || '未设置') + '\n';
      reply += '- **获客渠道**：' + (allSnapshot.channels || msg) + '\n';

      const kn = loadKnowledge(ind);
      if (kn) {
        const tips = kn.split('\n').filter(l => l.includes('建议') || l.includes('提示') || l.includes('注意'));
        if (tips.length > 0) {
          reply += '\n💡 **行业提示**：\n' + tips.slice(0, 2).map(l => l.replace(/^-\s*/, '• ')).join('\n');
        }
      }

      reply += '\n\n🎉 配置已完成！系统已自动保存你的偏好。你可以通过左侧菜单开始使用获客功能。';
      nextStep = 'completed';
      configUpdate = { ...configUpdate, completed: true };
      suggestions = [];
      break;

    default:
      reply = '你可以随时修改配置。请从行业选择开始：你的业务属于哪个行业？';
      nextStep = 'industry';
      suggestions = listIndustries().slice(0, 8);
      break;
  }

  // 如果有 LLM 配置，可以尝试调用真实 LLM 增强回复
  const llmConfig = getLLMConfig();
  if (llmConfig.configured && process.env.LLM_ENHANCE === 'true') {
    // 真实 LLM 增强（异步非阻塞）
    enhanceWithLLM(llmConfig, reply, message, currentStep, snapshot).catch(() => {});
  }

  return {
    reply,
    next_step: nextStep,
    suggestions,
    config_update: configUpdate,
    completed: nextStep === 'completed',
    snapshot: { ...snapshot, ...(configUpdate || {}) }
  };
}

async function enhanceWithLLM(llmConfig, baseReply, userMessage, step, snapshot) {
  // 此处可接入真实 LLM API（OpenAI / 通义千问 / DeepSeek 等）
  // 实现留给部署时配置
}

// ============ 数据持久化辅助函数 ============
function saveProfile(userId, snapshot) {
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO user_profiles (user_id, industry, location, target_audience, channels, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now', 'localtime'))
  `);
  stmt.run(userId || 1,
    snapshot.industry || '',
    snapshot.location || '',
    snapshot.target || '',
    snapshot.channels || ''
  );
}

function saveOnboardSession(userId, step, snapshot) {
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO onboard_sessions (user_id, current_step, snapshot_json, updated_at)
    VALUES (?, ?, ?, datetime('now', 'localtime'))
  `);
  stmt.run(userId || 1, step, JSON.stringify(snapshot));
}

function addChatLog(userId, role, content) {
  const stmt = db.prepare(`
    INSERT INTO onboard_chat_logs (user_id, role, content, created_at)
    VALUES (?, ?, ?, datetime('now', 'localtime'))
  `);
  stmt.run(userId || 1, role, content);
}

// ============ API 端点 ============

// GET /api/onboard/progress - 获取引导进度
router.get('/progress', (req, res) => {
  try {
    const userId = req.query.user_id || 1;
    const session = db.prepare('SELECT * FROM onboard_sessions WHERE user_id = ?').get(userId);

    if (session) {
      const snapshot = JSON.parse(session.snapshot_json || '{}');
      res.json({
        success: true,
        current_step: session.current_step || 'industry',
        completed: session.current_step === 'completed',
        snapshot,
        started_at: session.created_at
      });
    } else {
      res.json({
        success: true,
        current_step: 'industry',
        completed: false,
        snapshot: {}
      });
    }
  } catch (e) {
    res.json({ success: true, current_step: 'industry', completed: false, snapshot: {} });
  }
});

// GET /api/onboard/snapshot - 获取当前配置快照
router.get('/snapshot', (req, res) => {
  try {
    const userId = req.query.user_id || 1;
    const session = db.prepare('SELECT * FROM onboard_sessions WHERE user_id = ?').get(userId);
    if (session) {
      res.json({ success: true, snapshot: JSON.parse(session.snapshot_json || '{}') });
    } else {
      res.json({ success: true, snapshot: {} });
    }
  } catch (e) {
    res.json({ success: true, snapshot: {} });
  }
});

// GET /api/onboard/profile - 获取用户配置
router.get('/profile', (req, res) => {
  try {
    const userId = req.query.user_id || 1;
    const profile = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(userId);
    if (profile) {
      res.json({ success: true, profile });
    } else {
      res.json({ success: true, profile: null });
    }
  } catch (e) {
    res.json({ success: true, profile: null });
  }
});

// POST /api/onboard/chat - 对话接口
router.post('/chat', (req, res) => {
  const { message, current_step } = req.body;
  if (!message || !message.trim()) {
    return res.status(400).json({ success: false, message: '消息不能为空' });
  }

  const userId = req.body.user_id || 1;
  const step = current_step || 'industry';

  // 获取当前 snapshot
  let snapshot = {};
  try {
    const session = db.prepare('SELECT * FROM onboard_sessions WHERE user_id = ?').get(userId);
    if (session) {
      snapshot = JSON.parse(session.snapshot_json || '{}');
    }
  } catch (e) { /* ignore */ }

  // LLM 对话（模拟）
  const result = simulateLLMReply(message, step, snapshot);

  // 合并 snapshot
  const newSnapshot = { ...snapshot, ...(result.config_update || {}) };
  if (result.config_update?.completed) delete newSnapshot.completed;

  // 保存进度
  try {
    saveOnboardSession(userId, result.next_step, newSnapshot);
    if (result.next_step === 'completed') {
      saveProfile(userId, newSnapshot);
    }
    addChatLog(userId, 'user', message);
    addChatLog(userId, 'assistant', result.reply);
  } catch (e) {
    console.error('Onboard save error:', e.message);
  }

  res.json({
    success: true,
    reply: result.reply,
    next_step: result.next_step,
    suggestions: result.suggestions,
    config_update: result.config_update,
    completed: result.completed,
    snapshot: newSnapshot
  });
});

// POST /api/onboard/reset - 重置引导
router.post('/reset', (req, res) => {
  try {
    const userId = req.body.user_id || 1;
    db.prepare('DELETE FROM onboard_sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM onboard_chat_logs WHERE user_id = ?').run(userId);
    res.json({ success: true, message: '已重置' });
  } catch (e) {
    res.json({ success: true, message: '已重置' });
  }
});

// POST /api/onboard/skip - 跳过引导
router.post('/skip', (req, res) => {
  try {
    const userId = req.body.user_id || 1;
    const defaultSnapshot = {
      industry: '综合',
      location: '全国',
      target: '通用客群',
      channels: '全部渠道'
    };
    saveOnboardSession(userId, 'completed', defaultSnapshot);
    saveProfile(userId, defaultSnapshot);
    res.json({ success: true, message: '已跳过引导，使用默认配置' });
  } catch (e) {
    res.json({ success: true, message: '已跳过' });
  }
});

// GET /api/onboard/industries - 获取行业列表
router.get('/industries', (req, res) => {
  const industries = listIndustries();
  res.json({ success: true, data: industries });
});

// GET /api/onboard/llm-config - 获取 LLM 配置状态
router.get('/llm-config', (req, res) => {
  const config = getLLMConfig();
  res.json({
    success: true,
    configured: config.configured,
    provider: config.provider || 'simulated',
    model: config.model || 'rule-based'
  });
});

module.exports = router;
