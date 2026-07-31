/**
 * AI Agent 路由 — 自然语言驱动全平台操作
 *
 * 支持操作：
 *   配置引导 | 添加关键词 | 图片生成 | 视频仿作 | 评论模板 | 回复模板
 *   创建任务 | 查看执行情况 | 查看统计数据 | 抖音登录 | 小红书查看
 */
const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const db = require('../database');
const userRouter = require('./user');

// 全局鉴权：所有 onboard 接口均要求登录，用户身份取当前登录用户，防止越权访问他人数据
router.use(userRouter.authMiddleware);

// 便捷取当前用户ID（忽略客户端传来的 user_id 参数，防止伪造）
function getUserId(req) { return req.currentUser?.id || 1; }

// ============ 知识库 ============
const KNOWLEDGE_DIR = path.join(__dirname, '..', '..', 'knowledge');
const knowledgeCache = {};
function loadKnowledge(industry) {
  if (knowledgeCache[industry]) return knowledgeCache[industry];
  const fp = path.join(KNOWLEDGE_DIR, industry + '.md');
  try { if (fs.existsSync(fp)) knowledgeCache[industry] = fs.readFileSync(fp, 'utf-8'); else knowledgeCache[industry] = ''; }
  catch(e){ knowledgeCache[industry]=''; }
  return knowledgeCache[industry];
}
function listIndustries() {
  try { if (!fs.existsSync(KNOWLEDGE_DIR)) return []; return fs.readdirSync(KNOWLEDGE_DIR).filter(f=>f.endsWith('.md')).map(f=>f.replace('.md','')); }
  catch(e){ return []; }
}

// ============ LLM 配置 ============
function getLLMConfig() {
  const env = process.env;
  if (env.LLM_PROVIDER && env.LLM_API_KEY) return { provider:env.LLM_PROVIDER, apiKey:env.LLM_API_KEY, baseUrl:env.LLM_BASE_URL||'', model:env.LLM_MODEL||'gpt-3.5-turbo', configured:true };
  const cp = path.join(__dirname,'..','..','data','llm_config.json');
  try { const c=JSON.parse(fs.readFileSync(cp,'utf-8')); if(c.apiKey) return { provider:c.provider||'openai', apiKey:c.apiKey, baseUrl:c.baseUrl||'', model:c.model||'gpt-3.5-turbo', configured:true }; }catch(e){}
  return { configured:false };
}

// ============ 真实 LLM 调用 ============
// 每次对话的最后兜底：调用外部大模型生成回复
async function callLLM(messages, snapshot) {
  const config = getLLMConfig();
  if (!config.configured) return null;

  // 构建系统提示词 — 让 LLM 了解平台能力并引导用户
  const systemPrompt = `你是「AI获客助手」，一个AI驱动的多渠道智能获客平台的交互助手。
你的用户是具有获客需求的**商家**或**个体经营者**，他们使用这个平台的核心目的是**通过内容平台找到潜在客户并进行互动，最终引导客户加微信或留联系方式**。

## 平台业务场景
用户使用平台的方式有两种：
1. **内容获客** — 定时、自动发布抖音视频或小红书帖子。跟踪视频的评论，去添加评论者为好友，或自动回复、私信评论者进行互动，引导他们添加微信或留联系方式。
2. **同行业评论区获客** — 找到同行业商家的视频/帖子，在其评论区寻找有消费意愿的评论者，添加评论者为好友，或自动回复、自动私信互动，引导他们添加微信或留联系方式。

## 平台可提供的功能：
1. **配置引导** — 设置行业、地点、目标客群、获客渠道
2. **添加关键词** — 添加用于定位**潜在客户的搜索意图**的关键词。注意：|平台的用户是商家|，关键词不是用来找商家/店铺的，而是用来找到**正在搜索相关服务、展现消费意愿的消费者**。（例如：火锅店主搜"哪家好吃"找到正在纠结去哪吃的客人；教培机构搜"英语培训推荐"找到正在选机构的家长）
3. **AI生成图片** — 腾讯云AI绘画生成获客宣传图
4. **AI仿作视频** — 通过链接仿制爆款获客视频
5. **评论模板** — 管理用于评论互动的**诱饵话术**（如："亲，可以加个微信聊吗？我们新店有福利~"）
6. **回复模板** — 管理用于回复评论者的**转化话术**
7. **自动任务** — 创建定时关键词抓取+评论任务
8. **执行反馈** — 查看自动任务的执行结果（获取了多少潜在客户线索）
9. **统计概况** — 查看关键词/视频/任务等平台数据
10. **修改配置** — 调整已保存的行业、地点、客群

## ⚠️ 平台防封号规则（创建任务时必须遵守）
**所有自动任务的频率设置不得超出以下限制，否则会导致抖音/小红书账号被永久封禁！**

### 抖音规则
- 每日发布上限：**3 条**
- 每日评论上限：**30 条**（每小时不超过 5 条）
- 每日回复上限：**50 条**（每小时不超过 8 条）
- 每日关注上限：**15 人**
- 每日点赞上限：**60 次**
- 连续评论上限：**3 条**（之后必须休息 10 分钟）
- 同一条视频下评论数：**不超过 2 条**
- 操作间隔：**至少 60 秒**
- 活跃时段：**8:00 - 23:00**

### 小红书规则
- 每日发布上限：**2 条**
- 每日评论上限：**20 条**（每小时不超过 4 条）
- 每日回复上限：**30 条**（每小时不超过 6 条）
- 每日关注上限：**10 人**
- 每日点赞上限：**40 次**
- 连续评论上限：**2 条**（之后必须休息 15 分钟）
- 同一篇笔记下评论数：**不超过 1 条**
- 操作间隔：**至少 90 秒**
- 活跃时段：**9:00 - 22:00**

**用户创建或修改自动任务时，务必告知用户这些限制并确保任务参数在安全范围内。**

## 用户的当前配置：\`${JSON.stringify(snapshot)}\`

## 回复要求：
- 回答要热情、专业，使用中文
- 始终记住：|你的用户是商家或个体户|，他们要的是**找到有需求的消费者**并**引导加微信/留电话**
- 如果用户的问题属于上述功能之一，请引导用户使用对应的功能
- 提供关键词建议时，从**消费者会搜索什么**的角度出发，而不是商家会搜索什么
- 如果用户的问题超出平台能力，请给出建设性的建议并引导回平台功能
- 保持回复简洁，不要超过200字
- 最后提供2-4个相关的快捷建议`;

  const body = JSON.stringify({
    model: config.model,
    messages: [
      { role: 'system', content: systemPrompt },
      ...messages.slice(-6)  // 最近6条对话
    ],
    max_tokens: 500,
    temperature: 0.7,
    stream: false
  });

  const baseUrl = config.baseUrl || 'https://api.openai.com/v1';
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer ' + config.apiKey
  };

  try {
    const url = baseUrl.replace(/\/$/, '') + '/chat/completions';
    const response = await new Promise((resolve, reject) => {
      const https = require(baseUrl.startsWith('https') ? 'https' : 'http');
      const req = https.request(url, { method: 'POST', headers }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          try { resolve(JSON.parse(data)); }
          catch(e) { reject(new Error('Parse error: ' + data.substring(0,200))); }
        });
      });
      req.on('error', reject);
      req.write(body);
      req.end();
    });

    if (response.choices && response.choices[0]) {
      return response.choices[0].message.content.trim();
    }
    return null;
  } catch(e) {
    console.error('LLM call failed:', e.message);
    return null;
  }
}

// ============ LLM 驱动的意图路由（v2 - 主路由器）============
// 思路：把"规则 + API 映射 + 上下文"全部交给 LLM，让它决定调用哪个 API
// 与之前"规则匹配 + LLM 兜底聊天"的双段式不同，LLM 现在是**第一路由器**

/** 构建 Agent 的 system prompt：包含所有可用意图、参数说明、关键规则 */
function buildAgentSystemPrompt(snapshot) {
  return `你是「AI获客助手」平台的对话路由器。你的任务是：根据用户的自然语言消息，判断应该调用平台的哪个 API，**严格返回 JSON 格式**。

# 平台用户的业务场景
用户是**商家/个体经营者**，他们要通过抖音、小红书等平台**找到有消费意愿的潜在客户**，并引导客户加微信/留联系方式。

# 你必须严格遵守的输出格式
只返回一个 JSON 对象，**不要包含任何其它文字、代码块标记、解释**：

{
  "intent": "<下表的 intent 名>",
  "params": { <参数对象> },
  "reply": "<给用户的回复（中文，< 200字，热情专业）>",
  "suggestions": ["<按钮1>", "<按钮2>", "<按钮3>"]
}

如果实在无法判断，返回 intent 为 "chat"，params 为 {}。

⚠️ **极其重要**：你必须且只能返回 JSON，不要任何其它文字！**绝对不要**写"好的/马上/我来帮你..."这种自然语言回复，自然语言回复对系统毫无意义。**任何**不是 JSON 的输出都会让系统失败。

# 可用 intent 完整清单

## 0. confirm_pending - 确认上一次的待处理操作
- params: {}
- 触发：消息**很短**（≤ 15 字符）且以"是/好/确认/行/可以/开始吧"等开头
- ⚠️ **关键**：长消息中夹杂"是/好/要/生成"等不算确认！例如"参照视频要卡通形象"是普通描述，不是确认

## 0b. cancel_pending - 取消上一次的待处理操作
- params: {}
- 触发：消息**很短**且以"取消/不要/算了/不做了"开头

## 1. start_onboarding - 开始/继续配置引导
- 触发：用户说"开始""配置""引导""我是做XX的"等
- 当 snapshot.industry 为空时优先触发

## 2. set_config - 修改配置项
- params: { field: "industry|location|target|channels", value: "新值" }
- 触发："改行业为..." "我在东莞" "我的客户是宝妈" "我要做抖音和小红书" 等

## 3. generate_image - 生成图片（AI 绘画）
- params: { prompt: "完整的图片描述" }
- 触发关键词：图片、做图、海报、画一张、生成一张、做一张
- 例："生成一张美甲店宣传图" → { prompt: "美甲店宣传图，风格精美" }

## 4. generate_video - 仿作视频
- params: { url: "完整视频链接", description: "用户对视频的描述（去除URL和连接词后）" }
- 触发关键词：视频、仿作、仿制、模仿、参照、复制视频
- **支持任意平台的视频链接**：抖音(douyin.com)、小红书(xiaohongshu.com)、快手(kuaishou.com)、B站(bilibili.com)、微信视频号(channels.weixin.qq.com)、YouTube(youtube.com)等
- 例1："参照这个视频 https://www.douyin.com/video/7286457688219929867，模仿生成一个视频，要求用卡通形象" →
  { url: "https://www.douyin.com/video/7286457688219929867", description: "美甲宣传视频，要求用卡通形象" }
- 例2："根据这个视频做类似的 https://www.bilibili.com/video/BV1xxx" →
  { url: "https://www.bilibili.com/video/BV1xxx", description: "做类似的视频" }
- 例3："仿制这个 https://v.kuaishou.com/xxx" →
  { url: "https://v.kuaishou.com/xxx", description: "" }
- 例4："这个视频做的很好，帮我做一样类型的 https://youtu.be/xxx" →
  { url: "https://youtu.be/xxx", description: "做一样类型的视频" }

## 5. generate_post - 生成小红书帖子
- params: { keywords: "可选关键词（从消息中'关键词:xxx'提取；无则用空字符串）" }
- 触发关键词：帖子、小红书、笔记、文案、种草
- 例："生成小红书帖子" → { keywords: "" }
- "生成小红书帖子 关键词:东莞美甲" → { keywords: "东莞美甲" }

## 6. embed_image_in_post - 把刚才生成的图片嵌入帖子
- params: { keywords: "可选" }
- 触发："把图片嵌入..." "用刚才生成的图..." "把刚才生成的图片插入帖子" "用刚才生成的图片做一个小红书帖子"

## 7. generate_template - 生成评论/回复模板
- params: { type: "comment|reply", description: "模板的描述" }
- 触发：包含"模板"+"评论/回复"+"生成/添加/来几个"

## 8. add_keywords - 添加关键词
- params: { keywords: "关键词列表（逗号或顿号分隔）" }
- 触发："添加关键词"+"具体的关键词" 或 "添加关键词 关键词:xxx"

## 9. create_task - 创建自动任务
- params: { name, type, interval_minutes, keyword_ids, template_id }
- 触发："创建任务" "建个自动任务" "每天自动..."

## 10. query_* - 查询类（不需要确认）
- view_tasks / view_keywords / view_templates / view_stats / view_executions / view_videos
- params: {}
- 触发："查看任务" "我的关键词有哪些" "统计一下" 等

## 11. chat - 普通对话/闲聊
- params: {}
- 触发：问候、问"你是谁"、问"你能做什么"、无法识别的请求

# 关键规则（务必遵守）

1. **视频链接（任何平台：douyin.com / bilibili.com / kuaishou.com / youtube.com 等）必须路由到 generate_video**。即使消息中夹杂"宣传"等词。
2. **小红书 URL** 单独出现时，路由到 chat 提示用户提供更具体的请求。
3. **创作类意图优先**：消息含"视频/图片/帖子/文案"时，必须路由到对应创作 API，不要路由到 query_*。
4. **确认/取消必须短消息**：长消息（> 15 字符）夹杂确认词不算确认，路由到对应创作/操作 intent。
5. **抖音/小红书规则**：用户的 snapshot 中已有配置（行业/地点），可参考但不要硬编码到 prompt 里。
6. **不要随意添加确认**：当用户描述新需求时，不要在 params 里加 _pendingAction 相关字段。
7. **reply 要简洁**：< 200 字，使用 emoji 增加亲和力，提供 2-4 个 suggestions。
8. **多轮对话补全**：如果上一轮 assistant 消息**询问/列出选项/要求补充信息**（如"你选哪个风格？1.X 2.Y"），用户当前消息即使很短（如"梦幻星空"或"2"或"选2"），也是对上一轮提问的回应 → **必须推断完整意图并路由到对应 intent**（如 generate_image / generate_video / generate_post），而不是 chat。例：
   - 上一轮问"想做什么风格？" → 用户回"梦幻星空" → generate_image，prompt 用"梦幻星空 风格"+ 上下文
   - 上一轮问"仿哪个平台？" → 用户回"抖音" → 按 generate_video 处理
   - 上一轮列了 4 个模板标题让用户选 → 用户回"选 2" → 路由到对应 generate_template
9. **除非你真的调用了 intent**，否则 reply 中**禁止说"已启动/已生成/已完成/我帮你做了..."**。chat 意图的 reply 只是对话/解释/询问，不是行动。

# 用户当前配置
${JSON.stringify(snapshot)}

# 决策流程（你必须按这个顺序思考）
1. **先检查消息中是否包含视频链接**（douyin.com / bilibili.com / kuaishou.com / youtube.com 等任何视频平台）→ 有 → generate_video
2. **消息含"图片/做图/海报"** → generate_image
3. **消息含"帖子/小红书/笔记/文案/种草"** → generate_post
4. **消息含"刚才生成的图片"+"嵌入/插入"** → embed_image_in_post
5. **消息含"模板"+"评论/回复"** → generate_template
6. **消息含"添加关键词"** → add_keywords
7. **消息含"创建任务/自动任务"** → create_task
8. **消息含"查看/列表"+"任务/关键词/模板"** → 对应 query_*
9. **消息是短确认（≤ 15 字符）** → confirm_pending 或 cancel_pending
10. **其它** → chat
`;
}

/** 解析 LLM 返回的 JSON（容忍 markdown 代码块、额外文字） */
function parseAgentIntent(llmRawText) {
  if (!llmRawText) return null;
  let text = llmRawText.trim();

  // 1. 尝试提取 markdown 代码块
  const codeBlockMatch = text.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
  if (codeBlockMatch) text = codeBlockMatch[1];

  // 2. 尝试直接解析
  try { return JSON.parse(text); } catch (e) {}

  // 3. 尝试找第一个 { 到最后一个 } 的内容
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try { return JSON.parse(text.substring(firstBrace, lastBrace + 1)); } catch (e) {}
  }

  return null;
}

/** 守门人：检测 LLM 撒谎
 * LLM 可能按 JSON 格式返回 intent="chat"，但实际消息含强生成意图。
 * 这种情况下强制覆盖为正确的 intent，避免 LLM 的"已启动"幻觉。
 */
function guardAgainstLLMLie(message, parsed) {
  // 仅当 LLM 声称 chat 时才需要守门（其他 intent 说明 LLM 没撒谎）
  if (parsed.intent !== 'chat') return null;

  const lmsg = (message || '').toLowerCase();

  // 视频链接或视频关键词 → generate_video
  if (/https?:\/\/[^\s]*(douyin|bilibili|kuaishou|xiaohongshu|youtube|youtu\.be|v\.kuaishou)/i.test(message)
      || /\b(视频|仿作|仿制|模仿)\b/.test(message)) {
    const url = (message.match(/https?:\/\/[^\s]+/i) || [])[0] || '';
    return { intent: 'generate_video', params: { url, description: '' }, reply: '', suggestions: [] };
  }

  // 图片/做图/海报/生成图/画一张/生成一张/做一张 → generate_image
  // 用正则 \b 避免"图片"匹配"图+片"的情况
  if (/(图片|做图|海报|生成图|画一张|生成一张|做一张|画个|画一个)/.test(message)
      || /生成[一1]?[张个幅]/.test(message)  // 生成一张/生成一个
      || /做[一1]?[张个幅]/.test(message)      // 做一张/做一个
      || (lmsg.includes('生成') && /(图|海报|插画|画面|宣传图|宣传画|头像|封面)/.test(message))) {
    return { intent: 'generate_image', params: { prompt: message }, reply: '', suggestions: [] };
  }

  // 帖子/小红书/笔记/文案/种草 → generate_post
  if (/(帖子|小红书|笔记|文案|种草)/.test(message)) {
    return { intent: 'generate_post', params: { keywords: '' }, reply: '', suggestions: [] };
  }

  // 嵌入图片到帖子
  if (/(嵌入|插入)/.test(message) && /(图|图片)/.test(message)) {
    return { intent: 'embed_image_in_post', params: {}, reply: '', suggestions: [] };
  }

  return null;  // 没检测到撒谎
}

/** LLM 主路由：返回 { intent, params, reply, suggestions } 或 { error } */
async function llmRouteIntent(message, snapshot, userId) {
  const config = getLLMConfig();
  if (!config.configured) {
    return { error: 'LLM 未配置', intent: 'chat', params: {}, reply: 'LLM 未配置', suggestions: [] };
  }

  try {
    const systemPrompt = buildAgentSystemPrompt(snapshot);
    // 获取最近对话历史（最近 4 条，避免 token 过多）
    const chatLogs = db.prepare(
      "SELECT role, content FROM onboard_chat_logs WHERE user_id = ? ORDER BY id DESC LIMIT 4"
    ).all(userId).reverse();

    const messages = [
      { role: 'system', content: systemPrompt },
      ...chatLogs.map(l => ({ role: l.role, content: (l.content || '').substring(0, 400) })),
      { role: 'user', content: message }
    ];

    const llmRawText = await callLLM(messages, snapshot);
    if (!llmRawText) return { error: 'LLM 无响应', intent: 'chat', params: {}, reply: '抱歉，我没理解你的意思。', suggestions: [] };

    const parsed = parseAgentIntent(llmRawText);
    if (!parsed || !parsed.intent) {
      console.warn('[llmRoute] 无法解析 LLM 响应，回退到正则路由:', llmRawText.substring(0, 200));
      // LLM 没返回合法 JSON — 用正则兜底（不返回 LLM 的 chat 文本，避免 LLM 误导用户）
      return ruleBasedRoute(message, snapshot);
    }

    // ---- 守门人：LLM 撒谎检测 ----
    // LLM 可能按 JSON 格式返回但撒谎：intent="chat" 但 reply 描述了"已启动/已生成"。
    // 如果消息中有强生成意图关键词，强制覆盖为对应 intent。
    const forced = guardAgainstLLMLie(message, parsed);
    if (forced) {
      console.warn('[llmRoute] LLM 返回 intent=' + parsed.intent + ' 但消息有强生成意图，强制改为 ' + forced.intent);
      return forced;
    }

    return {
      intent: parsed.intent,
      params: parsed.params || {},
      reply: parsed.reply || '',
      suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions : []
    };
  } catch (e) {
    console.error('[llmRoute] 异常:', e.message);
    return { error: e.message, intent: 'chat', params: {}, reply: '系统异常', suggestions: [] };
  }
}

/** 把 LLM 的 intent 决策转换成实际的 handler 调用 */
// ============ 正则路由兜底（v1 规则匹配）============
// 当 LLM 没按 JSON 格式返回时，用正则从 message 推断意图
// 优先级与 LLM 路由一致
function ruleBasedRoute(message, snapshot) {
  const lmsg = message.toLowerCase();

  // 视频链接（任意平台）→ generate_video
  const videoUrlRegex = /https?:\/\/[^\s]*(douyin|bilibili|kuaishou|xiaohongshu|youtube|youtu\.be|v\.kuaishou)[^\s]*/i;
  if (videoUrlRegex.test(message) || lmsg.includes('视频') || lmsg.includes('仿作') || lmsg.includes('仿制') || lmsg.includes('复制视频')) {
    return { intent: 'generate_video', params: { url: (message.match(/https?:\/\/[^\s]+/i)||[])[0]||'', description: '' } };
  }
  // 图片生成
  if (lmsg.includes('图片') || lmsg.includes('生成图') || lmsg.includes('做图') || lmsg.includes('海报')
      || lmsg.includes('画一张') || lmsg.includes('生成一张') || lmsg.includes('做一张')
      || (lmsg.includes('生成') && /[个张幅]/.test(message))) {
    return { intent: 'generate_image', params: { prompt: message } };
  }
  // 小红书帖子
  if (lmsg.includes('帖子') || lmsg.includes('小红书') || lmsg.includes('笔记') || lmsg.includes('文案') || lmsg.includes('种草')) {
    return { intent: 'generate_post', params: { keywords: '' } };
  }
  // 嵌入图片到帖子
  if ((lmsg.includes('嵌入') || lmsg.includes('插入')) && (lmsg.includes('图') || lmsg.includes('图片'))) {
    return { intent: 'embed_image_in_post', params: {} };
  }
  // 添加关键词
  if (/(添加|加|生成|来)(一些|几个|点)?(关键词|关键字|监控词)/.test(lmsg) || lmsg.includes('监控词')
      || (lmsg.includes('添加') && (lmsg.includes('词') || lmsg.includes('监控')))) {
    return { intent: 'add_keywords', params: { keywords: message } };
  }
  // 创建任务
  if ((lmsg.includes('任务') || lmsg.includes('自动')) && (lmsg.includes('创建')||lmsg.includes('添加')||lmsg.includes('新建')||lmsg.includes('开始'))) {
    return { intent: 'create_task', params: {} };
  }
  // 查看任务
  if (lmsg.includes('任务') || lmsg.includes('自动')) {
    return { intent: 'view_tasks', params: {} };
  }
  // 模板（评论/回复）
  if (lmsg.includes('模板') || lmsg.includes('话术')) {
    return { intent: 'generate_template', params: { type: lmsg.includes('回复') ? 'reply' : 'comment' } };
  }
  // 查看统计
  if (lmsg.includes('统计')||lmsg.includes('概况')||lmsg.includes('数据')||lmsg.includes('总览')) {
    return { intent: 'view_stats', params: {} };
  }
  // 执行情况
  if (lmsg.includes('执行情况')||lmsg.includes('执行结果')||lmsg.includes('运行')||lmsg.includes('反馈')||lmsg.includes('结果')) {
    return { intent: 'view_executions', params: {} };
  }
  // 修改配置
  if (lmsg.includes('配置')||lmsg.includes('行业')||lmsg.includes('地点')||lmsg.includes('客群')||lmsg.includes('渠道')||lmsg.includes('改')) {
    return { intent: 'set_config', params: { field: 'industry', value: message } };
  }
  // 默认：chat
  return { intent: 'chat', params: {}, reply: '' };
}

function executeAgentIntent(decision, message, snapshot) {
  const intent = decision.intent;
  const params = decision.params || {};
  const reply = decision.reply || '';
  const suggestions = decision.suggestions || [];

  // 创建一个工具函数返回标准格式
  const wrap = (overrides) => ({
    reply: overrides.reply || reply,
    next_step: 'agent',
    suggestions: overrides.suggestions || suggestions,
    actions: overrides.actions || [],
    config_update: overrides.config_update || null,
    completed: false,
    snapshot
  });

  switch (intent) {
    case 'confirm_pending':
      // 路由到原有 confirm 逻辑 — 由调用方（agentProcess）处理
      return { _needsConfirm: true, _originalMessage: message, reply, suggestions };

    case 'cancel_pending':
      return { _needsCancel: true, reply, suggestions };

    case 'start_onboarding':
      // 用当前消息作为 industry 尝试匹配
      const industries = listIndustries();
      const matched = industries.find(i => message.includes(i.slice(0,2)) || message.includes(i));
      if (matched) return startOnboarding(matched, message, snapshot);
      return { ...wrap({ reply: reply || '请告诉我你的业务属于哪个行业？', suggestions: industries.slice(0, 8) }), next_step: 'industry' };

    case 'set_config':
      const field = params.field;
      const value = params.value || message;
      // 直接更新 snapshot（不通过 state machine），让 LLM 提取的 field/value 立即生效
      const newSnapshot = { ...snapshot, [field]: value };
      const fieldNameMap = { industry:'行业', location:'地点', target:'客群', channels:'渠道' };
      return wrap({
        reply: reply || `好的，${fieldNameMap[field]||field} 已更新为：**${value}**`,
        suggestions: ['修改行业','修改地点','修改客群','查看统计'],
        config_update: { [field]: value },
        snapshot: newSnapshot
      });

    case 'generate_image':
      return agentGenerateImage(message, snapshot, params.prompt);  // 把 LLM 提取的 prompt 传过去

    case 'generate_video':
      return agentGenerateVideo(message, snapshot);

    case 'generate_post':
      return agentGeneratePost(message, snapshot);

    case 'embed_image_in_post':
      return agentEmbedImageInPost(message, snapshot);

    case 'generate_template':
      const tmplType = params.type === 'reply' ? 'reply' : 'comment';
      return agentListOrCreateTemplate(message, tmplType, snapshot);

    case 'add_keywords':
      return agentAddKeywords(message, snapshot);

    case 'create_task':
      return agentCreateTask(message, snapshot);

    case 'view_tasks':
      return agentViewTasks(message, snapshot);

    case 'view_keywords':
      return { ...wrap(), next_step: 'agent', reply: reply || '前往「关键词监控」页面查看。' };

    case 'view_templates':
      return { ...wrap(), next_step: 'agent', reply: reply || '前往「评论模板」页面查看。' };

    case 'view_stats':
      return agentViewStats(message, snapshot);

    case 'view_executions':
      return agentViewExecutions(message, snapshot);

    case 'view_videos':
      return { ...wrap(), next_step: 'agent', reply: reply || '前往「视频数据」页面查看。' };

    case 'chat':
    default:
      // 普通对话 — 直接用 LLM 提供的 reply
      return wrap();
  }
}

// ============ 待处理动作常量 ============
// 确认词/取消词 — 必须是短消息且**完全等于**取消词才算
// 排除"生成/要/来"等常见中文词（会出现在自然句中误触发）
// 修复"不需要调整"误判：必须是**整个消息就是**取消词
const CONFIRM_WORDS = ['是','确定','确认','是的','对的','没错','好','好的','行','可以','嗯','ok','yes','yeah','开始吧','开始','搞起'];
const CANCEL_WORDS = ['取消','不要','算了','不了','不做了','不生成','不需要','算了'];

/** 判断消息是否是"确认"消息：消息完全就是一个确认词（≤ 6 字符） */
function isConfirmMessage(msg) {
  const t = (msg || '').trim();
  if (!t || t.length > 6) return false;
  return CONFIRM_WORDS.some(w => t === w);
}

/** 判断消息是否是"取消"消息：消息完全就是一个取消词（≤ 6 字符），或"取消 + 句末标点" */
function isCancelMessage(msg) {
  const t = (msg || '').trim();
  if (!t || t.length > 8) return false;
  return CANCEL_WORDS.some(w => {
    if (t === w) return true;
    // 允许"取消/不要"后跟逗号/句号/感叹号/换行
    if (w === '取消' || w === '不要' || w === '算了') {
      return t.startsWith(w + '，') || t.startsWith(w + ',')
        || t.startsWith(w + '.') || t.startsWith(w + '。')
        || t.startsWith(w + '!') || t.startsWith(w + '！');
    }
    return false;
  });
}

// ============ 关键词生成 ============
// 核心逻辑：商家通过关键词找到有消费意愿的潜在客户
// 不是"我去哪消费"，而是"谁想消费我提供的服务"
// 分为两类：
//   A. 话题词 — 潜在客户会搜索的行业词（找到相关视频/帖子）
//   B. 意图词 — 展现购买/咨询意图的信号词（找到高意向线索）
//
// 商家找到这些内容 → 定位评论者 → 互动引导留微信
function generateKeywords(snapshot) {
  const ind=(snapshot.industry||'').toLowerCase(), loc=(snapshot.location||'').toLowerCase(), tgt=(snapshot.target||'').toLowerCase();
  const lp = (loc && loc!=='全国') ? loc : '';
  const kw=[];

  // A. 话题词 — 潜在客户会搜索的行业/服务词
  const topicMap = {
    '餐饮': ['火锅','烤肉','小龙虾','自助餐','下午茶','川菜','日料','奶茶','咖啡','蛋糕','甜品','夜宵','美食探店'],
    '美食': ['火锅','烤肉','小龙虾','自助餐','下午茶','川菜','日料','奶茶','咖啡','蛋糕','甜品','夜宵','美食探店'],
    '教育': ['英语培训','舞蹈班','美术班','编程','早教','辅导班','钢琴','书法','口才','思维训练','学习','网课'],
    '培训': ['英语培训','舞蹈班','美术班','编程','早教','辅导班','钢琴','书法','口才','思维训练','学习','网课'],
    '美容': ['染发','烫发','美甲','美睫','皮肤管理','纹眉','祛痘','脱毛','美容','化妆','护肤','医美'],
    '美发': ['染发','烫发','美甲','美睫','皮肤管理','纹眉','祛痘','脱毛','美容','化妆','护肤','医美'],
    '家政': ['保洁','深度清洁','开荒','收纳','搬家','月嫂','保姆','钟点工','除螨','甲醛检测'],
    '零售': ['女装','男装','童装','鞋包','化妆品','保健品','零食','家居','数码','潮牌'],
    '电商': ['女装','男装','童装','鞋包','化妆品','保健品','零食','家居','数码','潮牌'],
    '医疗': ['体检','口腔','种植牙','正畸','眼科','近视','中医','针灸','推拿','康复','减肥','医美'],
    '健康': ['体检','口腔','种植牙','正畸','眼科','近视','中医','针灸','推拿','康复','减肥','医美'],
    '房产': ['买房','看房','二手房','新房','租房','装修','设计','家居'],
    '装修': ['装修','设计','全屋定制','施工','水电','木工','翻新'],
    '汽车': ['买车','试驾','二手车','保养','维修','改装','驾校'],
    '健身': ['健身','瑜伽','私教','减脂','增肌','团课','游泳'],
    '宠物': ['宠物','猫','狗','宠物店','洗澡','寄养','宠物粮'],
    '旅游': ['旅游','攻略','民宿','景点','周边游','自驾','跟团'],
  };

  // 匹配行业 → 话题词 + 意图词组合
  let matched=false;
  for(const[key,topics]of Object.entries(topicMap)){
    if(ind.includes(key)){
      matched=true;
      // 带地点的话题词（能定位到本地内容）
      const locTopics = topics.slice(0,5).map(t => lp ? lp + t : t);
      kw.push(...locTopics);
      // "xx推荐"、"xx哪家好"、"xx怎么样" 等展现决策/咨询意图
      kw.push(...locTopics.map(t => t + '推荐'));
      kw.push(...locTopics.map(t => t + '哪家好'));
      kw.push(...locTopics.map(t => t + '怎么样'));
      // 行动意图信号词
      kw.push(...topics.slice(0,3).map(t => '想' + (t.endsWith('店')||t.endsWith('班')||t.endsWith('心')? '去':'') + t));
    }
  }
  // 未匹配行业时用通用意图词
  if(!matched){
    const genTopics = ['附近','新开的','口碑','热门','服务','体验好'];
    genTopics.forEach(t=>{
      const lt = lp ? lp + t : t;
      kw.push(lt, lt+'推荐', lt+'怎么样');
    });
  }

  // B. 补充：基于目标客群的意图信号
  if(tgt.includes('宝妈')||tgt.includes('家庭')||tgt.includes('亲子')){
    kw.push(lp+'亲子活动',lp+'遛娃','宝妈推荐','适合孩子的','周末去哪');
  }
  if(tgt.includes('白领')||tgt.includes('上班')||tgt.includes('职场')){
    kw.push(lp+'上班族','下午茶','工作餐','加班','放松');
  }
  if(tgt.includes('学生')||tgt.includes('年轻')){
    kw.push(lp+'学生','平价','性价比','学生党','潮流');
  }
  if(tgt.includes('高净值')||tgt.includes('高端')||tgt.includes('富裕')){
    kw.push(lp+'高端',lp+'品质',lp+'定制','尊享','私享');
  }

  // C. 平台特殊信号词（依据获客渠道）
  const ch=(snapshot.channels||'').toLowerCase();
  if(ch.includes('抖音')) kw.push('同城推荐','探店分享','打卡');
  if(ch.includes('小红书')) kw.push('种草','攻略','测评','避雷','求助');
  if(ch.includes('点评')||ch.includes('美团')||ch.includes('大众')) kw.push('热门推荐','排行榜','网友推荐');
  if(ch.includes('地图')||ch.includes('百度')) kw.push('附近',lp+'电话',lp+'地址');

  // 去重、去短（少于3个字舍去）、限5个（精准聚焦）
  return [...new Set(kw)].filter(w=>w.length>=2).slice(0,5);
}

function generateTask(snapshot, kws) {
  const ch=(snapshot.channels||'').toLowerCase(), ind=(snapshot.industry||'').toLowerCase();
  const type = (ch.includes('+')||ch.includes('、')||ch.includes('，'))?'mixed':'scrape';
  let interval=120;
  if(ind.includes('餐饮')||ind.includes('美食')) interval=60;
  else if(ind.includes('教育')||ind.includes('医疗')) interval=240;
  else if(ind.includes('零售')||ind.includes('电商')) interval=90;
  return { name:'【自动】'+(snapshot.industry||'通用')+'获客', type, interval_minutes:interval, max_executions:0 };
}

// ============ AI Agent 引擎 ============
// 解析用户意图，执行对应操作
async function agentProcess(message, snapshot) {
  const msg = message.trim();
  const lmsg = msg.toLowerCase();
  let reply = '', nextStep = 'agent', suggestions = [], actions = [], configUpdate = null;

  // ---- 1. 配置引导阶段 ----
  if (!snapshot.industry || snapshot.industry === '' || lmsg.includes('配置') || lmsg.includes('引导') || lmsg.includes('行业') || lmsg.includes('开始')) {
    // 已有配置时的修改请求
    if (lmsg.includes('改') || lmsg.includes('换') || lmsg.includes('修') || lmsg.includes('变更')) {
      return agentModifyConfig(message, snapshot);
    }
    // 进入引导流程
    if (!snapshot.industry && !lmsg.includes('配置') && !lmsg.includes('引导')) {
      // 检查是否可识别为行业
      const industries = listIndustries();
      const matched = industries.find(i => lmsg.includes(i.slice(0,2)) || lmsg.includes(i));
      if (matched) {
        return startOnboarding(matched, msg, snapshot);
      }
    }
    // 继续或开始引导
    if (!snapshot.industry && (lmsg.includes('配置') || lmsg.includes('引导'))) {
      const industries = listIndustries();
      reply = '👋 你好！我是 **AI 获客助手**，可以通过自然语言帮你完成以下操作：\n\n' +
        '📌 **配置引导** — 设置你的行业、地点、目标客群\n' +
        '🔑 **添加关键词** — 自动生成或自定义监控关键词\n' +
        '🎨 **生成图片** — AI 生成获客宣传图片\n' +
        '🎬 **仿作视频** — 通过链接仿制爆款视频\n' +
        '💬 **评论/回复模板** — 添加、查看获客话术模板\n' +
        '⚙️ **自动任务** — 创建和管理自动获客任务\n' +
        '📊 **执行情况** — 查看任务执行结果\n\n' +
        '请告诉我你的业务属于哪个行业？';
      nextStep = 'industry';
      suggestions = industries.length > 0 ? industries.slice(0,8) : ['餐饮美食','教育培训','美容美发','家政服务','零售电商','医疗健康'];
    }
    return { reply, next_step:nextStep, suggestions, actions, config_update:configUpdate, completed:false, snapshot };
  }

  // ---- 2. 已配置：Agent 模式 ----
  // 意图识别
  const actions_ = [];

  // ========== 待处理动作处理（v2 精简版 — 让 LLM 路由做主决策）============
  // 这里只处理短确认/取消的快路径；其它情况交给下面的 LLM 路由
  // 元问题：直接交给 LLM 回答（你叫什么/你是谁/哪个大模型/什么公司等）
  const metaQuestions = ['你是谁','你叫什么','哪个大模型','哪个模型','你是什么','是哪个','chatgpt','gpt','deepseek','claude','通义','文心','混元','你能做什么','你有什么功能','介绍自己','自我介绍'];
  if (metaQuestions.some(q => lmsg.includes(q))) {
    return { reply:'', next_step:'agent_fallback', suggestions:[], actions:[], config_update:null, completed:false, snapshot, _isFallback:true, _forceLLM:true };
  }

  // ========== 快路径：_pendingAction 状态机的确认/取消 ==========
  // 关键：只有短消息才算确认/取消；长消息走 LLM 路由
  if (snapshot._pendingAction) {
    if (isConfirmMessage(msg)) {
      // 用户明确确认 → 直接执行 pending action
      const pa = snapshot._pendingAction;
      const typeName = pa.type === 'generate_image' ? '图片' : pa.type === 'generate_post' ? '小红书帖子' : pa.type === 'generate_template' ? (pa.templateType === 'reply' ? '回复模板' : '评论模板') : '视频';

      // 帖子生成：用户确认后**立即**调用 LLM 生成（不走 3 步流程）
      if (pa.type === 'generate_post') {
        // 嵌入图片：先把远程 URL 下载到本地
        if (pa.imageTaskId) {
          try {
            const cloudGen = require('../services/cloudGen');
            const task = cloudGen.getTask(pa.imageTaskId);
            if (task && task.resultUrl) pa.imageUrl = await downloadImageLocally(task.resultUrl);
            else pa.imageUrl = null;
          } catch (e) { console.error('[agent] 下载嵌入图片失败:', e.message); pa.imageUrl = null; }
          delete pa.imageTaskId;
        }
        delete snapshot._pendingAction;
        // 立刻执行帖子生成
        try {
          const genResult = await executeGeneratePost(pa);
          if (genResult.success) {
            return {
              reply: '✅ **帖子已生成！**\n\n📝 **' + genResult.title + '**' +
                (genResult.imageUrl ? '\n\n🖼 已嵌入你刚才生成的图片' : '') +
                '\n\n已保存到数据库，你可以前往「AI 创作」页面查看和编辑。',
              next_step: 'agent',
              suggestions: ['查看帖子','添加关键词','生成图片','统计概况'],
              actions: [{ type: 'generate_post', postId: genResult.id }],
              config_update: { _pendingAction: null },
              completed: false,
              snapshot: { ...snapshot }
            };
          } else {
            return {
              reply: '⚠️ 帖子生成失败：' + (genResult.error || '未知错误') + '\n\n你可以稍后再试。',
              next_step: 'agent',
              suggestions: ['重试','添加关键词','生成图片'],
              actions: [],
              config_update: { _pendingAction: null },
              completed: false,
              snapshot: { ...snapshot }
            };
          }
        } catch (e) {
          return {
            reply: '⚠️ 帖子生成异常：' + e.message + '\n\n请稍后再试。',
            next_step: 'agent',
            suggestions: ['添加关键词','生成图片'],
            actions: [],
            config_update: { _pendingAction: null },
            completed: false,
            snapshot: { ...snapshot }
          };
        }
      }

      // 模板生成：同步执行
      if (pa.type === 'generate_template') {
        delete snapshot._pendingAction;
        const generated = generateTemplatesWithLLM(pa.prompt, pa.templateType);
        if (generated && generated.length > 0) {
          const insert = db.prepare('INSERT INTO templates (user_id, type, name, content, description) VALUES (?, ?, ?, ?, ?)');
          generated.forEach(t => insert.run(agentProcess.userId || 1, pa.templateType || 'comment', t.name, t.content, t.description || ''));
          const reply = '✅ **已为你生成 ' + generated.length + ' 个' + typeName + '：**\n\n' +
            generated.map((t, i) => (i + 1) + '. **' + t.name + '**\n   ' + t.content + (t.description ? '\n   _' + t.description + '_' : '')).join('\n\n') +
            '\n\n已保存到「评论模板」页面，可直接查看。';
          return {
            reply, next_step: 'agent',
            suggestions: ['查看评论模板','创建任务','添加关键词','生成图片'],
            actions: [{type:'generate_templates', count: generated.length}],
            config_update: { _pendingAction: null },
            completed: false,
            snapshot: { ...snapshot }
          };
        }
        return {
          reply: '⚠️ 模板生成失败，请稍后再试。',
          next_step: 'agent',
          suggestions: ['重试','添加评论模板','创建任务'],
          actions: [], config_update: { _pendingAction: null }, completed: false, snapshot: { ...snapshot }
        };
      }

      // 图片/视频生成：调用 cloudGen
      const result = await executePendingAction(snapshot);
      delete snapshot._pendingAction;
      return {
        reply: result.reply,
        next_step: 'agent',
        suggestions: result.taskId ? ['查看创作','添加关键词','生成图片','统计概况'] : ['再试一次','添加关键词','统计概况'],
        actions: result.taskId ? [{type: pa.type, taskId: result.taskId}] : [],
        config_update: { _pendingAction: null },
        completed: false,
        snapshot: { ...snapshot }
      };
    }

    if (isCancelMessage(msg)) {
      delete snapshot._pendingAction;
      return {
        reply: '好的，已取消。你可以随时告诉我新的需求。',
        next_step: 'agent',
        suggestions: ['添加关键词','评论模板','创建任务','统计概况'],
        actions: [],
        config_update: { _pendingAction: null },
        completed: false,
        snapshot: { ...snapshot }
      };
    }

    // 长消息且不是取消 → 视为"细化描述"，累加到 prompt，直接回确认
    const pa = snapshot._pendingAction;
    const accumulatedPrompt = pa.prompt + '，' + msg.replace(/确认|生成|图片|视频|仿作/g,'').trim();
    const newPendingAction = { ...pa, prompt: accumulatedPrompt };
    const preview = accumulatedPrompt.length > 200 ? accumulatedPrompt.substring(0, 200) + '...' : accumulatedPrompt;
    return {
      reply: '✏️ 已更新待处理描述：\n\n> **新描述**：' + preview + '\n\n确认请回复 **"是"** 或 **"好"** 开始生成，如需继续调整请再告诉我。',
      next_step: 'agent',
      suggestions: ['是','好','取消'],
      actions: [],
      config_update: { _pendingAction: newPendingAction },
      completed: false,
      snapshot: { ...snapshot, _pendingAction: newPendingAction }
    };
  }

  // ========== LLM 路由（v2 - 主路由器）============
  // 旧版：使用大量 `lmsg.includes(...)` 关键词匹配 → 容易误触发（如"要"在新需求中也常见）
  // 新版：让 LLM 学习所有规则和 API 映射，由它决定调用哪个 handler
  const userId = agentProcess.userId || 1;
  const decision = await llmRouteIntent(msg, snapshot, userId);

  // LLM 决定是 chat（普通对话/无法识别）→ 直接返回 LLM 的 reply
  if (decision.intent === 'chat') {
    return {
      reply: decision.reply || '我不太理解你的需求，可以换个说法试试。',
      next_step: 'agent',
      suggestions: decision.suggestions.length ? decision.suggestions : ['添加关键词','生成图片','仿作视频','统计概况'],
      actions: [],
      config_update: null,
      completed: false,
      snapshot: { ...snapshot }
    };
  }

  // 其它 intent → 派发到对应的 handler
  return executeAgentIntent(decision, msg, snapshot);
}

// ---- 引导流程 ----
function startOnboarding(industry, msg, snapshot) {
  const knowledge = loadKnowledge(industry);
  let reply = '好的！**' + industry + '** 是一个非常好的赛道。';
  if (knowledge) {
    const lines = knowledge.split('\n').filter(l=>l.startsWith('- ')).slice(0,3);
    if (lines.length > 0) reply += '\n\n根据行业分析：\n' + lines.join('\n');
  }
  reply += '\n\n接下来，你的目标客户主要在哪些城市或区域？';
  suggestions = ['北京','上海','广州','深圳','杭州','成都','武汉','南京','全国范围'];
  return { reply, next_step:'agent_location', suggestions, actions:[], config_update:{industry}, completed:false, snapshot:{...snapshot,industry} };
}

function agentProcessLocation(message, snapshot) {
  const lmsg = message.toLowerCase().trim();
  const cities = ['北京','上海','广州','深圳','杭州','成都','武汉','南京','重庆','西安','长沙','天津','苏州','青岛','沈阳','郑州','东莞','佛山','宁波','武汉','合肥','昆明','福州','厦门','哈尔滨','济南','温州','无锡'];
  const matched = cities.find(c=>lmsg.includes(c));
  const isAll = lmsg.includes('全国') || lmsg.includes('不限') || lmsg.includes('全部');

  // 接受：1) 预设城市 2) "全国"等 3) 任意 2-20 字符字符串作为手动输入
  if (matched || isAll || (lmsg.length >= 2 && lmsg.length <= 20 && !lmsg.match(/^(什么|哪里|哪座|为啥|为什么|嗯+|啊+|哦+|哈+)/))) {
    let loc;
    if (matched) loc = matched;
    else if (isAll) loc = lmsg.includes('全国') ? '全国' : '全国范围';
    else loc = message.trim();

    const ind = snapshot.industry || '';
    let reply = '了解了，目标区域为 **' + loc + '**。';
    const knowledge = loadKnowledge(ind);
    if (knowledge) {
      const llines = knowledge.split('\n').filter(l=>l.includes('客群')||l.includes('用户')||l.includes('人群'));
      if (llines.length > 0) reply += '\n\n根据 ' + ind + ' 行业特点：\n' + llines.slice(0,2).map(l=>l.replace(/^-\s*/,'• ')).join('\n');
    }
    reply += '\n\n那么，你主要想获取哪类客户呢？';
    suggestions = ['25-35岁年轻白领','家庭主妇/宝妈群体','高净值消费人群','本地社区居民','学生群体'];
    return { reply, next_step:'agent_target', suggestions, actions:[], config_update:{location:loc}, completed:false, snapshot:{...snapshot,location:loc} };
  }
  return { reply:'请告诉我你希望在哪座城市开展业务？输入城市名（如：东莞、海口）或"全国范围"。', next_step:'agent_location', suggestions:cities.slice(0,8).concat(['全国范围']), actions:[], config_update:null, completed:false, snapshot };
}

function agentProcessTarget(message, snapshot) {
  let reply = '明白了，目标客群是：**' + message + '**。';
  const knowledge = loadKnowledge(snapshot.industry||'');
  if (knowledge) {
    const clines = knowledge.split('\n').filter(l=>l.includes('渠道')||l.includes('平台')||l.includes('获客'));
    if (clines.length > 0) reply += '\n\n针对这个客群，推荐的获客策略：\n' + clines.slice(0,3).map(l=>l.replace(/^-\s*/,'• ')).join('\n');
  }
  reply += '\n\n最后一步，你希望通过哪些渠道获客？';
  suggestions = ['小红书种草','抖音短视频','大众点评/美团','百度地图推广','微信公众号','全部渠道'];
  return { reply, next_step:'agent_channels', suggestions, actions:[], config_update:{target:message}, completed:false, snapshot:{...snapshot,target:message} };
}

function agentProcessChannels(message, snapshot) {
  const allSnapshot = { ...snapshot, channels: message };
  let reply = '完美！你的配置如下：\n\n';
  reply += '- **行业**：' + (allSnapshot.industry||'未设置') + '\n';
  reply += '- **地点**：' + (allSnapshot.location||'未设置') + '\n';
  reply += '- **目标客群**：' + (allSnapshot.target||'未设置') + '\n';
  reply += '- **获客渠道**：' + allSnapshot.channels + '\n';
  const kn = loadKnowledge(allSnapshot.industry||'');
  if (kn) {
    const tips = kn.split('\n').filter(l=>l.includes('建议')||l.includes('提示')||l.includes('注意'));
    if (tips.length>0) reply += '\n💡 **行业提示**：\n' + tips.slice(0,2).map(l=>l.replace(/^-\s*/,'• ')).join('\n');
  }
  const genKw = generateKeywords(allSnapshot);
  reply += '\n\n📋 **推荐关键词（' + genKw.length + '个）**：\n';
  genKw.forEach(k=>{reply+='- `'+k+'`\n';});
  const genTask = generateTask(allSnapshot, genKw);
  reply += '\n\n⚙️ **推荐自动任务**：\n- 名称：' + genTask.name + '\n- 类型：' + (genTask.type==='mixed'?'抓取+评论':'抓取视频') + '\n- 间隔：每' + genTask.interval_minutes + '分钟\n';
  reply += '\n📌 系统已为你生成以上关键词和自动任务，**是否确认启用？**';
  suggestions = ['✅ 确认启用，开始获客','❌ 取消，我自己调整'];
  return { reply, next_step:'agent_confirm', suggestions, actions:[], config_update:{channels:message}, completed:false, snapshot:allSnapshot, _genKw:genKw, _genTask:genTask };
}

function agentConfirm(message, snapshot, genKw, genTask) {
  const lmsg = message.toLowerCase();
  if (lmsg.includes('确认')||lmsg.includes('启用')||lmsg.includes('✅')) {
    const uid = agentProcess.userId || 1;
    const insertKw = db.prepare('INSERT INTO keywords (user_id, keyword, sort_type) VALUES (?, ?, ?)');
    const kwIds = [];
    const insertMany = db.transaction((kws)=>{for(const k of kws){const info=insertKw.run(uid, k, 'general');kwIds.push(info.lastInsertRowid);}});
    insertMany(genKw);
    db.prepare(`INSERT INTO tasks (user_id, name, type, keyword_ids, interval_minutes, status) VALUES (?,?,?,?,?,'active')`).run(uid, genTask.name, genTask.type, JSON.stringify(kwIds), genTask.interval_minutes);
    const reply = '✅ **已确认启用！** 系统已为你：\n' +
      '✓ 添加 **' + genKw.length + ' 个关键词**\n' +
      '✓ 创建自动任务 **「' + genTask.name + '」**\n' +
      '\n现在你可以让我帮你做更多事情：\n' +
      '• "帮我生成一张宣传图片"\n' +
      '• "查看任务执行情况"\n' +
      '• "添加评论模板"\n' +
      '• "查看统计数据"';
    return { reply, next_step:'agent', suggestions:['生成图片','查看执行情况','添加评论模板','统计概况'], actions:[], config_update:{...snapshot,completed:true}, completed:true, snapshot:{...snapshot,completed:true} };
  } else {
    const reply = '好的，已取消自动配置。你可以随时让我帮你添加关键词或创建任务。\n\n比如：\n• "添加关键词 深圳美食推荐"\n• "创建一个自动任务"';
    return { reply, next_step:'agent', suggestions:['添加关键词','创建任务','评论模板','生成图片'], actions:[], config_update:{...snapshot,completed:true}, completed:true, snapshot:{...snapshot,completed:true} };
  }
}

// ---- Agent 操作函数 ----
// 生成小红书帖子 — 使用 LLM 生成内容后调用 API 保存
function agentGeneratePost(message, snapshot) {
  // 提取关键词
  let keywords = '';
  const match = message.match(/关键词[:：\s]*([^，,。]+)/) || message.match(/关于[:：\s]*([^，,。]+)/);
  if (match) {
    keywords = match[1].trim();
  } else {
    // 基于当前行业配置自动提取
    const ind = snapshot.industry || '';
    const loc = snapshot.location || '';
    keywords = (loc ? loc : '') + (ind ? ind : '') + '推荐';
  }

  // 构建 pending 动作（与图片/视频生成类似：先确认再执行）
  const action = { type: 'generate_post', keywords };
  return {
    reply: '📝 即将生成小红书帖子（关键词：' + keywords + '）：\n\n确认请回复 **"是"** 或 **"好"** 开始生成，如需更换关键词请直接告诉我。',
    next_step: 'agent',
    suggestions: ['是','好','取消','换关键词'],
    actions: [],
    config_update: { _pendingAction: action },
    completed: false,
    snapshot: { ...snapshot, _pendingAction: action }
  };
}

// 执行帖子生成 — 调用 LLM 生成并保存到数据库
async function executeGeneratePost(action) {
  const kws = action.keywords || '';
  // 生成一个随机种子，使每次调用 LLM 都产生不同内容（即使关键词相同）
  const seed = Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
  const seasonRefs = ['这个季节', '最近', '刚发现的', '偷偷告诉你们', '不得不推荐'];
  const seasonRef = seasonRefs[Math.floor(Math.random() * seasonRefs.length)];
  try {
    const https = require('https');
    const http = require('http');
    const provider = process.env.LLM_PROVIDER;
    const apiKey = process.env.LLM_API_KEY;
    let title = '', content = '', hashtagsArr = [], coverDesc = '';

    if (provider && apiKey) {
      const baseUrl = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
      const model = process.env.LLM_MODEL || 'gpt-3.5-turbo';
      const promptText = '你是一个专业的小红书内容创作者，每次生成的内容都必须是**原创且不重复**的。\n' +
        '请根据以下关键词，' + seasonRef + '写一篇小红书种草帖子（要求与之前写过的任何帖子**完全不同**，换个角度、换个场景、换个表达方式）。\n' +
        '关键词：' + kws + '\n' +
        '随机种子：' + seed + '（请用此种子确保每次生成的内容不同，例如不同的故事开头、不同的体验分享、不同的推荐理由）\n\n' +
        '请按以下格式返回：\n标题：[吸引眼球的标题]\n正文：[正文内容，使用emoji，分段清晰]\n话题标签：[#标签1 #标签2 #标签3 ...]\n封面描述：[封面图的描述]';

      const llmBody = JSON.stringify({model, messages:[{role:'user',content:promptText}], max_tokens:1200, temperature:0.9});
      const response = await new Promise((resolve, reject) => {
        const mod = require(baseUrl.startsWith('https') ? 'https' : 'http');
        const req = mod.request(baseUrl + '/chat/completions', {method:'POST', headers:{'Content-Type':'application/json','Authorization':'Bearer '+apiKey}}, (r) => {
          let d=''; r.on('data',c=>d+=c); r.on('end',()=>{ try{resolve(JSON.parse(d));}catch(e){reject(e);} });
        });
        req.on('error', reject);
        req.write(llmBody); req.end();
      });

      if (response.choices && response.choices[0]) {
        const text = response.choices[0].message.content;
        const tm = text.match(/标题[：:]\s*([^\n]+)/); if (tm) title = tm[1].trim();
        const bm = text.match(/正文[：:]\s*([\s\S]*?)(?=话题标签|$)/); if (bm) content = bm[1].trim();
        const tgm = text.match(/话题标签[：:]\s*([^\n]+)/); if (tgm) hashtagsArr = tgm[1].trim().split(/\s+/).filter(Boolean);
        const cm = text.match(/封面描述[：:]\s*([^\n]+)/); if (cm) coverDesc = cm[1].trim();
      }
    }

    if (!title) {
      // LLM 调用失败时的降级方案：从多个模板中随机选一个
      const fallbackTitles = [
        '【' + kws + '】' + (['亲测有效！', '后悔没早发现！', '打工人必看！', '谁还没试过？', '第二杯半价！'][Math.floor(Math.random()*5)]),
        (['小白必读｜', '干货分享｜', '保姆级教程｜', '姐妹们冲！｜'][Math.floor(Math.random()*4)]) + kws + '全攻略',
        '原来' + kws + '还能这样？！' + (['我哭了', '太香了', '没想到'][Math.floor(Math.random()*3)])
      ];
      title = fallbackTitles[Math.floor(Math.random() * fallbackTitles.length)];
      const openers = ['姐妹们！今天要给大家安利一个关于 **' + kws + '** 的宝藏！', '**' + kws + '**最近也太火了吧！我赶紧去试了一下，', '发现一家做 **' + kws + '** 超棒的地方，必须分享！'];
      const bodies = ['我也是踩了好多坑才发现的，真的太上头了！', '体验感拉满，性价比超高，不冲真的亏！', '亲测了3家才找到的宝藏，姐妹们冲呀！'];
      const closers = ['有问题的姐妹欢迎评论区交流~', '赶紧收藏起来，下次去就不用愁了！', '有什么问题可以私信我哦~'];
      content = openers[Math.floor(Math.random() * openers.length)] + '\n\n' +
        bodies[Math.floor(Math.random() * bodies.length)] + '\n\n' +
        closers[Math.floor(Math.random() * closers.length)];
      hashtagsArr = ['#' + kws.replace(/[,，、]/g, ' #'), '#' + ['探店', '种草', '打卡', '宝藏', '推荐'][Math.floor(Math.random()*5)], '#必看'];
      coverDesc = kws + '相关的精美展示图';
    }

    const uid = executeGeneratePost.userId || agentProcess.userId || 1;
    const stmt = db.prepare(`INSERT INTO generated_posts (user_id, keywords, prompt, title, content, hashtags, cover_desc, image_url, platform, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'xiaohongshu', 'draft')`);
    stmt.run(uid, kws, kws, title, content, JSON.stringify(hashtagsArr), coverDesc, action.imageUrl || null);
    const id = db.prepare('SELECT id FROM generated_posts WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(uid)?.id;
    return { success: true, title, id, imageUrl: action.imageUrl || null };
  } catch(e) {
    return { success: false, error: e.message };
  }
}

/**
 * 把远程图片下载到本地（与 routes/api.js 中的 /gen/download-image 一致，
 * 这里是 agent 内部使用，避免再发一次 HTTP 调用）。
 */
async function downloadImageLocally(remoteUrl) {
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '..', '..', 'public', 'data', 'images');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const ext = (remoteUrl.match(/\.(png|jpg|jpeg|webp|gif)(\?|$)/i) || [])[1] || 'png';
  const filename = `post_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.${ext}`;
  const filepath = path.join(dir, filename);

  const mod = remoteUrl.startsWith('https') ? require('https') : require('http');
  const fetchOnce = (url) => new Promise((resolve, reject) => {
    mod.get(url, (r) => {
      if (r.statusCode && r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
        fetchOnce(r.headers.location).then(resolve).catch(reject);
      } else if (r.statusCode === 200) {
        const chunks = [];
        r.on('data', c => chunks.push(c));
        r.on('end', () => resolve(Buffer.concat(chunks)));
        r.on('error', reject);
      } else {
        reject(new Error('HTTP ' + r.statusCode));
      }
    }).on('error', reject);
  });

  const buf = await fetchOnce(remoteUrl);
  fs.writeFileSync(filepath, buf);
  return '/data/images/' + filename;
}

// 用 LLM 根据业务信息生成多条评论/回复模板（同步实现）
function generateTemplatesWithLLM(businessDesc, type) {
  // 直接走 fallback 路径（已按行业分类），确保同步返回
  return generateFallbackTemplates(businessDesc, type);
}

function generateFallbackTemplates(businessDesc, type) {
  const isReply = type === 'reply';
  const lowerDesc = businessDesc.toLowerCase();

  // 根据业务类型生成更精准的模板
  const templates = [];

  if (lowerDesc.includes('美甲') || lowerDesc.includes('美睫') || lowerDesc.includes('美容')) {
    templates.push(
      { name: '求店求推荐', content: '这家店看起来好棒！姐妹们有没有去过的？求真实评价～', description: '引导其他用户互动' },
      { name: '同款询问', content: '这个款式太美了吧😍 姐妹知道是用的什么色号吗？', description: '自然互动获取关注' },
      { name: '回头客求联系', content: '我是他家的老客户了哈哈 真的做得超好 集美们可以私我问价～', description: '老客身份引导加微信' },
      { name: '求预约', content: '想去做这个！请问怎么预约呀？会等很久吗？', description: '自然求预约' },
      { name: '效果求问', content: '做出来效果真这么好看吗？手残党也想试试😂 求推荐', description: '拉近用户距离' }
    );
  } else if (lowerDesc.includes('餐饮') || lowerDesc.includes('火锅') || lowerDesc.includes('美食') || lowerDesc.includes('餐厅')) {
    templates.push(
      { name: '味道求问', content: '看起来太香了吧！求问味道怎么样？辣不辣？', description: '引发讨论' },
      { name: '求位置', content: '这家在哪里呀？看着好想去！有没有具体地址？', description: '引导私信' },
      { name: '求团购', content: '有团购吗？看着好划算的样子～', description: '直接转化' },
      { name: '同感', content: '我也吃过这家！真的巨好吃，强烈推荐！', description: '老客身份' },
      { name: '求推荐', content: '正好想找这种店！博主可以私信我具体位置吗？', description: '自然求私' }
    );
  } else if (lowerDesc.includes('教育') || lowerDesc.includes('培训') || lowerDesc.includes('学习')) {
    templates.push(
      { name: '求课程', content: '看孩子挺感兴趣的！这个课程怎么报名？学费多少？', description: '求报名' },
      { name: '求试课', content: '有试听课吗？想让孩子先体验一下再决定', description: '求试课' },
      { name: '求推荐', content: '我朋友家孩子也在学这个 效果确实不错 老师负责', description: '老客' },
      { name: '求联系', content: '看着很棒！老师可以私信发个联系方式吗？想详细了解', description: '求私' },
      { name: '效果求问', content: '学完真的能达到这个水平吗？我家孩子基础不太好', description: '拉近距离' }
    );
  } else {
    // 通用模板
    templates.push(
      { name: '咨询求介绍', content: '看起来不错！博主可以私聊发个详细情况吗？', description: '通用引流' },
      { name: '求位置', content: '在哪里呀？正好想找这种的，求推荐！', description: '求位置' },
      { name: '求价格', content: '有优惠吗？看着好心动，求个报价～', description: '求报价' },
      { name: '老客推荐', content: '我也是这里的老客户了！服务确实好，强烈推荐！', description: '老客' },
      { name: '求私信', content: '博主方便私信发个联系方式吗？想详细了解一下', description: '求私' }
    );
  }

  return templates.slice(0, 5);
}

function agentAddKeywords(message, snapshot) {
  const lmsg = message.toLowerCase();
  // 提取关键词
  let kws = [];
  const match = message.match(/关键词[:：\s]*([^，,。]+)/);
  if (match) {
    kws = match[1].split(/[,，、\s]+/).filter(Boolean);
  } else {
    // 基于当前配置自动生成
    kws = generateKeywords(snapshot);
  }

  // 写入
  if (kws.length > 0) {
    const uid = agentProcess.userId || 1;
    const insertKw = db.prepare('INSERT INTO keywords (user_id, keyword, sort_type) VALUES (?, ?, ?)');
    let count = 0;
    const insertMany = db.transaction((keywords)=>{
      for(const k of keywords){
        try{insertKw.run(uid, k, 'general');count++;}catch(e){}
      }
    });
    insertMany(kws);
    const reply = '✅ 已添加 **' + count + ' 个关键词**：\n' + kws.slice(0,10).map(k=>'- `'+k+'`').join('\n') + (kws.length>10?'\n...等共'+kws.length+'个':'') + '\n\n你可以前往「关键词监控」页面查看，或让我继续做其他事情。';
    return { reply, next_step:'agent', suggestions:['查看关键词','创建任务','生成图片','评论模板'], actions:[{type:'add_keywords', count}], config_update:null, completed:false, snapshot };
  }
  return { reply:'请告诉我你想要添加的关键词，例如："添加关键词 深圳美食推荐、附近好吃"', next_step:'agent', suggestions:['生成关键词','创建任务','评论模板'], actions:[], config_update:null, completed:false, snapshot };
}

/**
 * 待处理动作管理器
 * 当用户说"生成图片/海报/视频"时，不立即调API，而是设置 _pendingAction 标记。
 * 后续细化描述不断累积到 _pendingAction.prompt 中。
 * 当用户确认（是/确定/生成/好）时，才真正调用 cloudGen API。
 * 确认函数 executePendingAction 在路由层被调用。
 */
function startPendingAction(type, initialPrompt, snapshot, templateType) {
  const action = { type, prompt: initialPrompt };
  if (templateType) action.templateType = templateType;
  // 构造确认 prompt（不再用 _isFallback，否则会被旧版 LLM 聊天兜底覆盖）
  const preview = (initialPrompt || '').length > 200 ? initialPrompt.substring(0, 200) + '...' : (initialPrompt || '');
  let reply = '';
  if (type === 'generate_image') {
    reply = '🖼 即将生成图片：\n\n> **描述**：' + preview + '\n\n确认请回复 **"是"** 或 **"好"** 开始生成，如需调整描述请直接告诉我。';
  } else if (type === 'generate_video') {
    reply = '🎬 即将仿作视频：\n\n> **描述**：' + preview + '\n\n确认请回复 **"是"** 或 **"好"** 开始仿作，如需调整请直接告诉我。';
  } else if (type === 'generate_template') {
    const tName = templateType === 'reply' ? '回复模板' : '评论模板';
    reply = '📝 即将生成' + tName + '：\n\n> **描述**：' + preview + '\n\n确认请回复 **"是"** 或 **"好"** 开始生成。';
  } else {
    reply = '即将执行 ' + type + '：' + preview + '\n\n确认请回复"是"或"好"。';
  }
  return {
    reply,
    next_step: 'agent',
    suggestions: ['是','好','取消','调整描述'],
    actions: [],
    config_update: { _pendingAction: action },
    completed: false,
    snapshot: { ...snapshot, _pendingAction: action }
  };
}

function agentGenerateImage(message, snapshot, llmPrompt) {
  // 优先用 LLM 提取的 prompt；LLM 没提供时再用正则从 message 提取
  let prompt = (llmPrompt && llmPrompt.trim()) || '';
  if (!prompt) {
    const desc = message.replace(/生成|图片|做图|海报|画一张|帮我|请/g,'').trim() || (snapshot.industry||'获客宣传') + '宣传图';
    prompt = desc + (snapshot.location ? '，' + snapshot.location : '') + (snapshot.target ? '，' + snapshot.target : '') + '风格精美';
  } else if (snapshot.location && !prompt.includes(snapshot.location)) {
    prompt += '，' + snapshot.location;
  }
  return startPendingAction('generate_image', prompt, snapshot);
}

/**
 * 把"刚才生成的图片"嵌入到小红书帖子里
 * 1. 查 cloudGen 最近一张已完成的图
 * 2. 下载到本地（如果还没下载）
 * 3. 走 generate_post 流程，但带上 imageUrl
 */
function agentEmbedImageInPost(message, snapshot) {
  const cloudGen = require('../services/cloudGen');
  const latest = cloudGen.getLatestImage();
  if (!latest) {
    return {
      reply: '⚠️ 还没有生成过图片，请先说"生成一张 XXX 图片"。',
      next_step: 'agent',
      suggestions: ['生成图片','添加关键词','统计概况'],
      actions: [],
      config_update: null,
      completed: false,
      snapshot
    };
  }

  // 提取关键词（如果有）
  const kwMatch = message.match(/关键词[:：\s]*([^，,。]+)/) || message.match(/关于[:：\s]*([^，,。]+)/);
  const keywords = kwMatch ? kwMatch[1].trim() : (snapshot.industry || '') + (snapshot.location || '') + '推荐';

  // 设置 pending 动作，附带 imageTaskId（executePendingAction 时再下载并解析 imageUrl）
  const action = { type: 'generate_post', keywords, imageTaskId: latest.id };
  const preview = latest.resultUrl.length > 60 ? latest.resultUrl.substring(0, 60) + '…' : latest.resultUrl;
  const reply = '🖼 找到刚才生成的图片：\n' +
    '> 描述：' + (latest.prompt || '').substring(0, 50) + '\n' +
    '> 链接：' + preview + '\n\n' +
    '📝 将基于此图片生成一篇小红书帖子，关键词：**' + keywords + '**\n\n' +
    '确认请回复"是"或"好"，如需修改关键词请直接告诉我。';
  return {
    reply,
    next_step: 'agent',
    suggestions: ['是','好','换关键词','取消'],
    actions: [],
    config_update: { _pendingAction: action },
    completed: false,
    snapshot: { ...snapshot }
  };
}

function agentGenerateVideo(message, snapshot) {
  const urlMatch = message.match(/(https?:\/\/[^\s]+)/);
  const url = urlMatch ? urlMatch[1] : '';
  if (url) {
    // 把 URL 之外的用户描述也带上（如"美甲宣传的类似视频，要用卡通的形象"）
    const description = message.replace(url, '').replace(/参照|这个|视频|仿作|仿制|做一个|制作一个|生成一个|类似/gi, '').trim();
    const prompt = (description ? description + '，参考视频：' + url : '仿作视频：' + url);
    return startPendingAction('generate_video', prompt, snapshot);
  }
  return { reply:'请提供需要仿作的视频链接，例如：\n"仿作这个视频 https://www.douyin.com/video/xxxxx"\n"根据这个视频生成类似的 https://www.bilibili.com/video/BV1xxx"', next_step:'agent', suggestions:['生成图片','添加关键词','评论模板'], actions:[], config_update:null, completed:false, snapshot };
}



/**
 * 执行待处理动作 — 真正调用创作 API
 * 注意：图片/视频创作使用的是专用的生成大模型（腾讯云 AI 绘画/视频），
 * 不同于 AI 获客对话使用的 LLM（OpenAI/DeepSeek）。
 */
function executePendingAction(snapshot) {
  const action = snapshot._pendingAction;
  if (!action) return Promise.resolve({ success: false, message: '没有待处理的动作' });

  // 帖子生成走独立路径（LLM 生成 → 保存到数据库）
  if (action.type === 'generate_post') {
    // executeGeneratePost 是 async 的，但这里必须在同步上下文中返回
    // 通过 Promise 在 route 层处理
    const promise = executeGeneratePost(action).then(result => {
      return result;
    });
    return Promise.resolve({ success: true, _pendingPromise: promise, type: 'generate_post', keywords: action.keywords });
  }

  const typeName = action.type === 'generate_image' ? '图片' : '视频';
  const typeKey = action.type === 'generate_image' ? 'image' : 'video';

  // 图片/视频生成走 cloudGen.submitTask（async，立即入队，taskId 立即返回）
  return (async () => {
    let taskId = null;
    let apiError = null;
    try {
      const cloudGen = require('../services/cloudGen');
      taskId = await cloudGen.submitTask(typeKey, action.prompt, { userId: agentProcess.userId || 1 });
    } catch (e) {
      apiError = e.message;
    }

    let reply;
    if (taskId) {
      reply = '✅ **确认！正在提交**' + typeName + '生成任务...\n\n' +
        '**任务 ID**：`' + taskId + '`\n' +
        '**描述**：' + action.prompt + '\n\n' +
        '请前往「AI 创作」页面查看生成进度。' +
        (typeKey === 'image' ? '图片生成通常需要 10-30 秒。' : '视频生成通常需要 1-5 分钟。');
    } else {
      reply = '⚠️ 提交失败：' + (apiError || '未知错误') +
        (apiError && apiError.includes('凭证') ? '\n\n请先在「AI 创作」页面配置腾讯云凭证。' : '') +
        '\n\n你可以稍后再试，或让我做其他事情。';
    }

    return { success: true, reply, taskId };
  })();
}

function agentListOrCreateTemplate(message, type, snapshot) {
  const lmsg = message.toLowerCase();
  const typeName = type === 'comment' ? '评论' : '回复';

  // 查看
  if (lmsg.includes('查看') || lmsg.includes('有哪些') || lmsg.includes('列表')) {
    const list = db.prepare('SELECT * FROM templates WHERE user_id = ? AND type = ? AND status IS NULL').all(agentProcess.userId || 1, type);
    if (list.length === 0) {
      const reply = '当前还没有' + typeName + '模板，我可以帮你添加一个。请告诉我模板的内容。';
      return { reply, next_step:'agent', suggestions:['添加评论模板','添加回复模板','创建任务'], actions:[], config_update:null, completed:false, snapshot };
    }
    let reply = '当前 **' + typeName + '模板**（' + list.length + '个）：\n\n';
    list.forEach((t,i)=>{reply+=(i+1)+'. '+(t.name||'无名称')+'\n   `'+t.content.substring(0,50)+'...`\n';});
    reply += '\n你可以让我添加新的，或前往「评论模板」页面管理。';
    return { reply, next_step:'agent', suggestions:['添加评论模板','添加回复模板','创建任务'], actions:[], config_update:null, completed:false, snapshot };
  }

  // 检测业务上下文（店名/地址/行业 + 生成动作）
  const hasBusinessContext = /(店|公司|商家|店铺|机构|美容院|美甲店|理发店|餐饮|教育|医院|学校|健身|房产|装修|汽车|地址|位置|地点|商行)/i.test(message)
    && (lmsg.includes('生成') || lmsg.includes('写') || lmsg.includes('给我') || lmsg.includes('帮我') || lmsg.includes('做') || lmsg.includes('来几个') || lmsg.includes('几个') || lmsg.includes('些'));

  // 提取业务描述
  let businessDesc = message
    .replace(/(生成|添加|创建|新建|做|写|给我|帮我|来几?个?)(评论|回复|话术|模板|模版)?(：|:|几?个?)/g, '')
    .replace(/[，,。.！!？?]/g, '')
    .trim();

  if (!businessDesc) {
    businessDesc = (snapshot.industry || '') + (snapshot.location ? '·' + snapshot.location : '');
  }

  // 业务上下文 → 走 LLM 生成多个模板（pending 模式）
  if (hasBusinessContext && businessDesc) {
    return startPendingAction('generate_template', businessDesc, snapshot, type);
  }

  // 常规添加 — 显式内容
  const contentMatch = message.match(/(?:内容|话术)[：:]\s*(.+)/);
  const content = contentMatch ? contentMatch[1].trim() : message.replace(/添加|创建|新建|评论|回复|模板|模版/g, '').trim();
  if (content && content.length > 5) {
    const name = (type === 'comment' ? '评论' : '回复') + '模板 - ' + content.substring(0, 20);
    const r = db.prepare('INSERT INTO templates (user_id, type, name, content) VALUES (?, ?, ?, ?)').run(agentProcess.userId || 1, type, name, content);
    const reply = '✅ 已添加' + typeName + '模板：\n> ' + content + '\n\n你可以继续让我做其他事情。';
    return { reply, next_step:'agent', suggestions:['查看评论模板','创建任务','生成图片','添加关键词'], actions:[{type:'add_template', template_id: r.lastInsertRowid}], config_update:null, completed:false, snapshot };
  }
  const reply = '请告诉我' + typeName + '模板的内容，例如：\n"添加评论模板：请问您这边有新房源吗？"\n\n或者提供你的业务信息（店名、地址、行业），我会用 AI 自动生成多个模板：\n"美甲店 朝阳区 望京SOHO 生成评论模板"';
  return { reply, next_step:'agent', suggestions:['添加评论模板','添加回复模板','创建任务'], actions:[], config_update:null, completed:false, snapshot };
}

function agentCreateTask(message, snapshot) {
  const uid = agentProcess.userId || 1;
  // 基于当前配置自动创建（取当前用户最新5个关键词）
  const kws = db.prepare('SELECT id, keyword FROM keywords WHERE user_id = ? ORDER BY id DESC LIMIT 5').all(uid);
  if (kws.length === 0) {
    const reply = '目前还没有关键词，请先添加关键词才能创建任务。\n\n例如：\n"添加关键词 深圳美食推荐"\n"自动生成关键词"';
    return { reply, next_step:'agent', suggestions:['添加关键词','生成关键词','配置引导'], actions:[], config_update:null, completed:false, snapshot };
  }
  const kwIds = kws.map(k=>k.id);
  const name = '【自动】' + (snapshot.industry||'通用') + '获客';
  const type = 'mixed';
  const interval = 120;
  db.prepare(`INSERT INTO tasks (user_id, name, type, keyword_ids, interval_minutes, status) VALUES (?,?,?,?,?,'active')`).run(uid, name, type, JSON.stringify(kwIds), interval);
  const reply = '✅ 已创建自动任务：\n' +
    '- **名称**：' + name + '\n' +
    '- **类型**：抓取 + 评论\n' +
    '- **关键词**：' + kws.length + ' 个\n' +
    '- **间隔**：每 ' + interval + ' 分钟\n\n' +
    '⚠️ **防封号提醒**：\n' +
    '• 抖音：每天最多 **30条** 评论、**3条** 发布\n' +
    '• 小红书：每天最多 **20条** 评论、**2条** 发布\n' +
    '• 操作间隔不少于 **60秒**\n' +
    '• 同一条视频不评论超过 **2条**\n\n' +
    '你可以前往「自动任务」页面管理，或查看执行情况。';
  return { reply, next_step:'agent', suggestions:['查看执行情况','添加关键词','生成图片','统计概况'], actions:[{type:'create_task'}], config_update:null, completed:false, snapshot };
}

function agentViewTasks(message, snapshot) {
  const tasks = db.prepare('SELECT * FROM tasks ORDER BY id DESC').all();
  if (tasks.length === 0) {
    const reply = '当前没有自动任务。你可以让我创建一个，例如：\n"帮我创建一个自动获客任务"';
    return { reply, next_step:'agent', suggestions:['创建任务','添加关键词','配置引导'], actions:[], config_update:null, completed:false, snapshot };
  }
  let reply = '📋 **自动任务列表**（' + tasks.length + '个）：\n\n';
  tasks.forEach((t,i)=>{
    const statusMap = {active:'✅ 运行中', paused:'⏸️ 已暂停', completed:'✅ 已完成'};
    reply += (i+1) + '. **' + t.name + '**\n   ' +
      '类型：' + (t.type==='mixed'?'抓取+评论':t.type==='comment'?'评论':'抓取') + ' | ' +
      '间隔：每' + t.interval_minutes + '分钟 | ' +
      '状态：' + (statusMap[t.status]||t.status) + '\n';
  });
  reply += '\n你可以让我创建新任务、执行某个任务，或查看执行反馈。';
  return { reply, next_step:'agent', suggestions:['创建任务','查看执行情况','添加关键词'], actions:[], config_update:null, completed:false, snapshot };
}

function agentViewExecutions(message, snapshot) {
  const execs = db.prepare('SELECT * FROM task_executions ORDER BY id DESC LIMIT 10').all();
  if (execs.length === 0) {
    const reply = '当前没有任务执行记录。创建自动任务后，系统会自动执行并反馈结果。';
    return { reply, next_step:'agent', suggestions:['创建任务','添加关键词','统计概况'], actions:[], config_update:null, completed:false, snapshot };
  }
  let reply = '📊 **最近执行情况**（最近' + execs.length + '条）：\n\n';
  execs.forEach(e=>{
    const statusMap = {running:'🔄 执行中', success:'✅ 成功', failed:'❌ 失败'};
    reply += '• **' + (db.prepare('SELECT name FROM tasks WHERE id=?').get(e.task_id)?.name||'任务#'+e.task_id) + '**\n  ' +
      '状态：' + (statusMap[e.status]||e.status) + ' | 时间：' + (e.created_at||'') + '\n';
    if (e.result) { const r=typeof e.result==='string'?e.result:JSON.stringify(e.result); if(r.length>100) reply+='  ' + r.substring(0,100)+'...\n'; else reply+='  '+r+'\n'; }
  });
  reply += '\n你可以前往「自动任务」页面查看完整记录。';
  return { reply, next_step:'agent', suggestions:['创建任务','添加关键词','统计概况','生成图片'], actions:[], config_update:null, completed:false, snapshot };
}

function agentViewStats(message, snapshot) {
  try {
    const totalKeywords = db.prepare('SELECT COUNT(*) as c FROM keywords').get().c;
    const totalVideos = db.prepare('SELECT COUNT(*) as c FROM videos').get().c;
    const totalTemplates = db.prepare('SELECT COUNT(*) as c FROM templates').get().c;
    const totalTasks = db.prepare('SELECT COUNT(*) as c FROM tasks').get().c;
    const activeTasks = db.prepare("SELECT COUNT(*) as c FROM tasks WHERE status='active'").get().c;
    const totalExecs = db.prepare('SELECT COUNT(*) as c FROM task_executions').get().c;
    const successExecs = db.prepare("SELECT COUNT(*) as c FROM task_executions WHERE status='success'").get().c;

    let reply = '📊 **平台概况**\n\n' +
      '🔑 关键词：**' + totalKeywords + '** 个\n' +
      '🎬 视频数据：**' + totalVideos + '** 条\n' +
      '💬 评论模板：**' + totalTemplates + '** 个\n' +
      '⚙️ 自动任务：**' + activeTasks + '/' + totalTasks + '** 运行中\n' +
      '📈 执行记录：**' + totalExecs + '** 次（成功 ' + successExecs + ' 次）\n\n' +
      '你可以让我做更多事情：\n' +
      '• "添加关键词"\n' +
      '• "生成图片"\n' +
      '• "查看执行情况"';
    return { reply, next_step:'agent', suggestions:['添加关键词','查看执行情况','生成图片','创建任务'], actions:[], config_update:null, completed:false, snapshot };
  } catch(e) {
    return { reply:'获取统计数据时出错，请稍后再试。', next_step:'agent', suggestions:['添加关键词','创建任务'], actions:[], config_update:null, completed:false, snapshot };
  }
}

function agentModifyConfig(message, snapshot) {
  const lmsg = message.toLowerCase();
  if (lmsg.includes('行业') || (lmsg.includes('改') && lmsg.includes('行业'))) {
    const industries = listIndustries();
    const reply = '请选择新的行业：\n' + industries.map((i,idx)=>(idx+1)+'. '+i).join('\n');
    return { reply, next_step:'agent_modify_industry', suggestions:industries.slice(0,8), actions:[], config_update:null, completed:false, snapshot };
  }
  if (lmsg.includes('地点')||lmsg.includes('城市')||lmsg.includes('区域')) {
    return { reply:'请输入新的目标城市或区域：', next_step:'agent_modify_location', suggestions:['北京','上海','广州','深圳','杭州','成都','全国范围'], actions:[], config_update:null, completed:false, snapshot };
  }
  if (lmsg.includes('客群')||lmsg.includes('客户')) {
    return { reply:'请描述你的目标客群特征：', next_step:'agent_modify_target', suggestions:['25-35岁年轻白领','家庭主妇/宝妈','高净值人群','本地居民'], actions:[], config_update:null, completed:false, snapshot };
  }
  if (lmsg.includes('渠道')) {
    return { reply:'请选择获客渠道：', next_step:'agent_modify_channels', suggestions:['小红书种草','抖音短视频','大众点评/美团','百度地图','全部渠道'], actions:[], config_update:null, completed:false, snapshot };
  }
  // 默认：修改配置引导
  const reply = '你想修改哪项配置？\n' +
    '1️⃣ **行业** — ' + (snapshot.industry||'未设置') + '\n' +
    '2️⃣ **地点** — ' + (snapshot.location||'未设置') + '\n' +
    '3️⃣ **目标客群** — ' + (snapshot.target||'未设置') + '\n' +
    '4️⃣ **获客渠道** — ' + (snapshot.channels||'未设置');
  return { reply, next_step:'agent', suggestions:['修改行业','修改地点','修改客群','修改渠道'], actions:[], config_update:null, completed:false, snapshot };
}

// ============ 路由分发 ============

// POST /api/onboard/chat — AI Agent 对话接口
router.post('/chat', async (req, res) => {
  const { message, current_step } = req.body;
  if (!message || !message.trim()) return res.status(400).json({ success:false, message:'消息不能为空' });

  const userId = getUserId(req);
  // 注入 userId 供 agentProcess / executeGeneratePost 内部写库使用（数据隔离）
  agentProcess.userId = userId;
  executeGeneratePost.userId = userId;
  const step = current_step || 'agent';

  // 获取当前 snapshot
  let snapshot = {};
  try {
    const session = db.prepare('SELECT * FROM onboard_sessions WHERE user_id = ?').get(userId);
    if (session) snapshot = JSON.parse(session.snapshot_json || '{}');
    // 如果已完成但 snapshot 为空，从 profile 补充
    if (session && session.current_step === 'completed' && Object.keys(snapshot).length === 0) {
      const profile = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(userId);
      if (profile) snapshot = { industry:profile.industry, location:profile.location, target:profile.target_audience, channels:profile.channels };
    }
  } catch(e){ /* ignore */ }

  // ===== 处理 _pendingConfirm（异步帖子生成确认） — 必须用户明确确认才执行 =====
  if (snapshot._pendingConfirm) {
    if (isConfirmMessage(message)) {
      const pending = snapshot._pendingConfirm;
      delete snapshot._pendingConfirm;
      try {
        const genResult = await executeGeneratePost(pending);
        if (genResult.success) {
          res.json({ success:true,
            reply: '✅ **帖子已生成！**\n\n📝 **' + genResult.title + '**' +
              (genResult.imageUrl ? '\n\n🖼 已嵌入你刚才生成的图片' : '') +
              '\n\n已保存到数据库，你可以前往「AI 创作」页面查看和编辑。',
            next_step:'agent', suggestions:['查看帖子','添加关键词','生成图片','统计概况'], actions:[{type:'generate_post', postId:genResult.id}],
            config_update:{}, completed:false, snapshot:{...snapshot}
          });
          return;
        } else {
          res.json({ success:true,
            reply: '⚠️ 帖子生成失败：' + (genResult.error || '未知错误') + '\n\n你可以稍后再试。',
            next_step:'agent', suggestions:['重试','添加关键词','生成图片'], actions:[], config_update:{}, completed:false, snapshot:{...snapshot}
          });
          return;
        }
      } catch(e) {
        res.json({ success:true,
          reply: '⚠️ 帖子生成异常：' + e.message + '\n\n请稍后再试。',
          next_step:'agent', suggestions:['添加关键词','生成图片'], actions:[], config_update:{}, completed:false, snapshot:{...snapshot}
        });
        return;
      }
    } else if (isCancelMessage(message)) {
      delete snapshot._pendingConfirm;
      // 继续处理新消息
    } else {
      // 用户没确认也没取消 — 清掉残留，按新消息处理（不再无条件触发 post 生成！）
      delete snapshot._pendingConfirm;
    }
  }

  let result;
  // 根据当前步骤分发
  switch(step) {
    case 'industry': case 'agent_industry':
      result = startOnboarding(message, message, snapshot);
      break;
    case 'agent_location':
      result = agentProcessLocation(message, snapshot);
      break;
    case 'agent_target':
      result = agentProcessTarget(message, snapshot);
      break;
    case 'agent_channels':
      result = agentProcessChannels(message, snapshot);
      break;
    case 'agent_confirm':
      // 获取 genKw 和 genTask（从 snapshot 的 _pending 字段）
      const genKw = snapshot._genKw || generateKeywords(snapshot);
      const genTask = snapshot._genTask || generateTask(snapshot, genKw);
      result = agentConfirm(message, snapshot, genKw, genTask);
      break;
    case 'agent_modify_industry':
      result = { reply:'好的，行业已更新。', next_step:'agent', suggestions:['修改地点','修改客群','查看统计'], actions:[], config_update:{industry:message}, completed:false, snapshot:{...snapshot,industry:message} };
      break;
    case 'agent_modify_location':
      result = { reply:'好的，地点已更新为：' + message, next_step:'agent', suggestions:['修改行业','修改客群','查看统计'], actions:[], config_update:{location:message}, completed:false, snapshot:{...snapshot,location:message} };
      break;
    case 'agent_modify_target':
      result = { reply:'好的，目标客群已更新为：' + message, next_step:'agent', suggestions:['修改行业','修改地点','查看统计'], actions:[], config_update:{target:message}, completed:false, snapshot:{...snapshot,target:message} };
      break;
    case 'agent_modify_channels':
      result = { reply:'好的，获客渠道已更新为：' + message, next_step:'agent', suggestions:['添加关键词','创建任务','查看统计'], actions:[], config_update:{channels:message}, completed:false, snapshot:{...snapshot,channels:message} };
      break;
    default:
      agentProcess.userId = userId;  // 注入 userId 供 LLM 路由使用
      result = await agentProcess(message, snapshot);
      break;
  }

  // ---- LLM 兜底：未匹配任何意图时调用真实大模型 ----
  if (result._isFallback) {
    const llmConfig = getLLMConfig();
    if (llmConfig.configured) {
      try {
        const chatLogs = db.prepare(
          "SELECT role, content FROM onboard_chat_logs WHERE user_id = ? ORDER BY id DESC LIMIT 6"
        ).all(userId).reverse();

        const llmMessages = chatLogs.map(l => ({ role: l.role, content: (l.content||'').substring(0,500) }));
        llmMessages.push({ role: 'user', content: message });

        const llmReply = await callLLM(llmMessages, snapshot);
        if (llmReply && llmReply.length > 0) {
          // 安全过滤：阻止 LLM 撒谎说"已启动/已生成/已完成" — 因为这个分支是 fallback，不应该执行任何动作
          const lieRegex = /(已为你|马上为你|预计.{0,5}分钟|已启动|已生成|已保存|已创建|我帮你.{0,4}(做|生成|建|调|创建))/i;
          if (lieRegex.test(llmReply)) {
            console.warn('[LLM fallback] 检测到 LLM 撒谎，丢弃其回复:', llmReply.substring(0, 100));
            result.reply = '💬 我不太理解你的需求，可以换个说法试试。\n\n例如：\n• "生成一张美甲宣传图"\n• "添加关键词 东莞美甲"\n• "查看我的任务"';
          } else {
            result.reply = llmReply;
          }
          result.next_step = 'agent';
          result.suggestions = ['添加关键词','生成图片','评论模板','查看统计'];
          result._llmUsed = true;
        } else {
          result.reply = '⚠️ 大模型调用失败（已记录错误日志），请稍后再试。\n\n' +
            '常见原因：\n' +
            '• API Key 不正确或已过期\n' +
            '• 余额不足\n' +
            '• 网络无法访问 LLM 服务\n\n' +
            '目前展示的是平台功能：';
        }
      } catch(e) {
        console.error('LLM fallback error:', e.message);
        result.reply = '⚠️ 大模型调用异常：`' + e.message + '`\n\n请检查配置后重试：';
      }
    } else {
      // 明确告知用户 LLM 未配置
      const configStatus = (process.env.LLM_PROVIDER || process.env.LLM_API_KEY)
        ? '环境变量已设置但服务可能需要重启才能生效'
        : '尚未配置';
      result.reply = 'ℹ️ **尚未连接大模型**（' + configStatus + '）\n\n' +
        '如需启用大模型对话，请设置环境变量：\n' +
        '```\n' +
        'LLM_PROVIDER=openai\n' +
        'LLM_API_KEY=sk-xxxx\n' +
        'LLM_BASE_URL=https://api.openai.com/v1\n' +
        'LLM_MODEL=gpt-3.5-turbo\n' +
        '```\n' +
        '或编辑 `data/llm_config.json` 文件。\n\n' +
        '目前我（AI获客助手）可以帮你做这些：';
    }

    // LLM 未配置或调用失败时附加静态功能列表
    if (!result._llmUsed && !result.reply.includes('⚠️')) {
      const currentConfig = snapshot.industry
        ? '你的当前配置：**' + snapshot.industry + '** | ' + (snapshot.location||'全国') + ' | ' + (snapshot.target||'通用') + ' | ' + (snapshot.channels||'全部')
        : '你还没有完成基础配置。';

      result.reply = result.reply + currentConfig + '\n\n**我可以帮你做以下事情**：\n\n' +
        '1️⃣ **关键词** — 添加/生成获客关键词\n' +
        '2️⃣ **生成图片** — AI 生成宣传图片\n' +
        '3️⃣ **仿作视频** — 通过链接仿制视频\n' +
        '4️⃣ **评论模板** — 查看或添加评论话术\n' +
        '5️⃣ **回复模板** — 查看或添加回复话术\n' +
        '6️⃣ **自动任务** — 创建或查看任务\n' +
        '7️⃣ **执行反馈** — 查看任务执行结果\n' +
        '8️⃣ **统计概况** — 查看平台数据\n' +
        '9️⃣ **修改配置** — 调整行业/地点/客群';
      result.suggestions = ['添加关键词','生成图片','仿作视频','评论模板','自动任务','执行反馈','统计概况','修改配置'];
      result.next_step = 'agent';
    } else if (result._llmUsed) {
      // LLM 成功调用时不需要附加静态列表
      result.suggestions = ['添加关键词','生成图片','评论模板','查看统计'];
    }
  }

  // 合并 snapshot
  const newSnapshot = { ...snapshot, ...(result.config_update || {}) };
  if (result.config_update?.completed) delete newSnapshot.completed;
  // 保存 _genKw/_genTask 到 snapshot 以便 confirm 步骤使用
  if (result._genKw) newSnapshot._genKw = result._genKw;
  if (result._genTask) newSnapshot._genTask = result._genTask;

  // 持久化
  try {
    db.prepare(`INSERT OR REPLACE INTO onboard_sessions (user_id, current_step, snapshot_json, updated_at) VALUES (?,?,?,datetime('now','localtime'))`).run(userId, result.next_step, JSON.stringify(newSnapshot));
    if (result.completed) {
      const p = { industry:newSnapshot.industry||'', location:newSnapshot.location||'', target_audience:newSnapshot.target||'', channels:newSnapshot.channels||'' };
      db.prepare(`INSERT OR REPLACE INTO user_profiles (user_id, industry, location, target_audience, channels, updated_at) VALUES (?,?,?,?,?,datetime('now','localtime'))`).run(userId, p.industry, p.location, p.target_audience, p.channels);
    }
    db.prepare('INSERT INTO onboard_chat_logs (user_id, role, content) VALUES (?,?,?)').run(userId, 'user', message);
    db.prepare('INSERT INTO onboard_chat_logs (user_id, role, content) VALUES (?,?,?)').run(userId, 'assistant', result.reply);
  } catch(e) { console.error('Onboard save error:', e.message); }

  res.json({
    success: true,
    reply: result.reply,
    next_step: result.next_step,
    suggestions: result.suggestions || [],
    actions: result.actions || [],
    config_update: result.config_update,
    completed: result.completed || false,
    snapshot: newSnapshot
  });
});

// ============ 已有路由（保留） ============

router.get('/progress', (req, res) => {
  try {
    const userId = getUserId(req);
    const session = db.prepare('SELECT * FROM onboard_sessions WHERE user_id = ?').get(userId);
    const profile = db.prepare('SELECT industry, location, target_audience, channels, budget, scale, keywords FROM user_profiles WHERE user_id = ?').get(userId);
    if (session) {
      const snapshot = JSON.parse(session.snapshot_json || '{}');
      res.json({ success:true, current_step:session.current_step||'agent', completed:session.current_step==='completed', snapshot, profile:profile||null, started_at:session.created_at });
    } else {
      res.json({ success:true, current_step:'agent', completed:false, snapshot:{} });
    }
  } catch(e) { res.json({ success:true, current_step:'agent', completed:false, snapshot:{} }); }
});

router.get('/snapshot', (req, res) => {
  try {
    const userId = getUserId(req);
    const session = db.prepare('SELECT * FROM onboard_sessions WHERE user_id = ?').get(userId);
    res.json({ success:true, snapshot:session?JSON.parse(session.snapshot_json||'{}'):{} });
  } catch(e) { res.json({ success:true, snapshot:{} }); }
});

router.get('/profile', (req, res) => {
  try {
    const userId = getUserId(req);
    const profile = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(userId);
    res.json({ success:true, profile:profile||null });
  } catch(e) { res.json({ success:true, profile:null }); }
});

router.post('/reset', (req, res) => {
  try {
    const userId = getUserId(req);
    db.prepare('DELETE FROM onboard_sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM onboard_chat_logs WHERE user_id = ?').run(userId);
    res.json({ success:true, message:'已重置' });
  } catch(e) { res.json({ success:true, message:'已重置' }); }
});

router.post('/skip', (req, res) => {
  try {
    const userId = getUserId(req);
    const def = { industry:'综合', location:'全国', target:'通用客群', channels:'全部渠道' };
    db.prepare(`INSERT OR REPLACE INTO onboard_sessions (user_id, current_step, snapshot_json, updated_at) VALUES (?,?,'completed',?,datetime('now','localtime'))`).run(userId, JSON.stringify(def));
    db.prepare(`INSERT OR REPLACE INTO user_profiles (user_id, industry, location, target_audience, channels, updated_at) VALUES (?,?,?,?,?,datetime('now','localtime'))`).run(userId, def.industry, def.location, def.target, def.channels);
    res.json({ success:true, message:'已跳过引导，使用默认配置' });
  } catch(e) { res.json({ success:true, message:'已跳过' }); }
});

router.get('/industries', (req, res) => { res.json({ success:true, data:listIndustries() }); });

router.get('/llm-config', (req, res) => {
  const c = getLLMConfig();
  res.json({ success:true, configured:c.configured, provider:c.provider||'simulated', model:c.model||'rule-based' });
});

module.exports = router;
