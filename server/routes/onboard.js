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

// ============ 待处理动作常量 ============
const CONFIRM_WORDS = ['是','确定','确认','是的','对的','没错','好','好的','行','可以','生成','要','嗯','ok','yes','yeah','开始吧','开始','搞起','来'];
const CANCEL_WORDS = ['取消','不要','算了','不了','不做了','不生成','不需要','不'];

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

  // 去重、去短（少于3个字舍去）、限15个
  return [...new Set(kw)].filter(w=>w.length>=2).slice(0,15);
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
function agentProcess(message, snapshot) {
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

  // ========== 待处理动作处理（图片/视频生成等待确认） ==========
  if (snapshot._pendingAction) {
    const pa = snapshot._pendingAction;
    const typeName = pa.type === 'generate_image' ? '图片' : '视频';

    // 确认 → 执行 API
    if (CONFIRM_WORDS.some(w => lmsg.includes(w))) {
      // 清除 pending 标记
      const result = executePendingAction(snapshot);
      delete snapshot._pendingAction;
      const configUpdate = { _pendingAction: undefined };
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

    // 取消 → 清除标记
    if (CANCEL_WORDS.some(w => lmsg.includes(w))) {
      return {
        reply: '好的，已取消' + typeName + '生成。你可以随时告诉我新的需求。',
        next_step: 'agent',
        suggestions: ['添加关键词','评论模板','创建任务','统计概况'],
        actions: [],
        config_update: { _pendingAction: null },
        completed: false,
        snapshot: { ...snapshot }
      };
    }

    // 细化描述 → 累积到 prompt 中，走 LLM 继续对话
    const accumulatedPrompt = pa.prompt + '，' + message.replace(/确认|生成|图片|视频|仿作/g,'').trim();
    return {
      reply: '',
      next_step: 'agent_fallback',
      suggestions: [],
      actions: [],
      config_update: { _pendingAction: { ...pa, prompt: accumulatedPrompt } },
      completed: false,
      snapshot: { ...snapshot },
      _isFallback: true,
      _pendingContext: 'user_is_refining_' + pa.type
    };
  }

  // 元问题：直接交给 LLM 回答（你叫什么/你是谁/哪个大模型/什么公司等）
  const metaQuestions = ['你是谁','你叫什么','哪个大模型','哪个模型','你是什么','是哪个','chatgpt','gpt','deepseek','claude','通义','文心','混元','你能做什么','你有什么功能','介绍自己','自我介绍'];
  if (metaQuestions.some(q => lmsg.includes(q))) {
    return { reply:'', next_step:'agent_fallback', suggestions:[], actions:[], config_update:null, completed:false, snapshot, _isFallback:true, _forceLLM:true };
  }

  // 关键词
  if (lmsg.includes('关键词') || lmsg.includes('关键字') || lmsg.includes('监控词') || (lmsg.includes('添加') && (lmsg.includes('词')||lmsg.includes('监控')))) {
    return agentAddKeywords(msg, snapshot);
  }

  // 图片生成（仅首次明确意图时触发 API）
  if (lmsg.includes('图片') || lmsg.includes('生成图') || lmsg.includes('做图') || lmsg.includes('海报')
      || lmsg.includes('画一张') || lmsg.includes('生成一张') || lmsg.includes('做一张')) {
    return agentGenerateImage(msg, snapshot);
  }

  // 视频仿作
  if (lmsg.includes('视频') || lmsg.includes('仿作') || lmsg.includes('仿制') || lmsg.includes('复制视频')
      || lmsg.includes('视频链接') || lmsg.includes('抖音链接')) {
    return agentGenerateVideo(msg, snapshot);
  }

  // 评论模板
  if ((lmsg.includes('评论')||lmsg.includes('话术')) && (lmsg.includes('模板')||lmsg.includes('添加')||lmsg.includes('查看')||lmsg.includes('有哪些'))) {
    return agentListOrCreateTemplate(msg, 'comment', snapshot);
  }

  // 回复模板
  if ((lmsg.includes('回复')||lmsg.includes('回复话术')) && (lmsg.includes('模板')||lmsg.includes('添加')||lmsg.includes('查看')||lmsg.includes('有哪些'))) {
    return agentListOrCreateTemplate(msg, 'reply', snapshot);
  }

  // 创建/查看任务
  if (lmsg.includes('任务') || lmsg.includes('自动') || lmsg.includes('定时') || lmsg.includes('执行')) {
    if (lmsg.includes('创建')||lmsg.includes('添加')||lmsg.includes('新建')||lmsg.includes('开始')) {
      return agentCreateTask(msg, snapshot);
    }
    return agentViewTasks(msg, snapshot);
  }

  // 执行情况
  if (lmsg.includes('执行情况')||lmsg.includes('执行结果')||lmsg.includes('运行')||lmsg.includes('反馈')||lmsg.includes('结果')) {
    return agentViewExecutions(msg, snapshot);
  }

  // 查看统计
  if (lmsg.includes('统计')||lmsg.includes('概况')||lmsg.includes('数据')||lmsg.includes('总览')||lmsg.includes('多少')) {
    return agentViewStats(msg, snapshot);
  }

  // 修改配置
  if (lmsg.includes('配置')||lmsg.includes('行业')||lmsg.includes('地点')||lmsg.includes('客群')||lmsg.includes('渠道')||lmsg.includes('改')) {
    return agentModifyConfig(msg, snapshot);
  }

  // 默认：标记为 fallback，路由层会尝试调用真实 LLM
  return { reply:'', next_step:'agent_fallback', suggestions, actions, config_update:configUpdate, completed:false, snapshot, _isFallback:true };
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
  const cities = ['北京','上海','广州','深圳','杭州','成都','武汉','南京','重庆','西安','长沙','天津'];
  const matched = cities.find(c=>lmsg.includes(c));
  if (matched || lmsg.includes('全国') || lmsg.includes('不限')) {
    const loc = matched || (lmsg.includes('全国')?'全国':lmsg);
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
  return { reply:'请告诉我你希望在哪座城市开展业务？输入城市名或"全国范围"。', next_step:'agent_location', suggestions:cities.slice(0,8), actions:[], config_update:null, completed:false, snapshot };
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
    const insertKw = db.prepare('INSERT INTO keywords (keyword, sort_type) VALUES (?, ?)');
    const kwIds = [];
    const insertMany = db.transaction((kws)=>{for(const k of kws){const info=insertKw.run(k,'general');kwIds.push(info.lastInsertRowid);}});
    insertMany(genKw);
    db.prepare(`INSERT INTO tasks (name, type, keyword_ids, interval_minutes, status) VALUES (?,?,?,?,'active')`).run(genTask.name, genTask.type, JSON.stringify(kwIds), genTask.interval_minutes);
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
    const insertKw = db.prepare('INSERT INTO keywords (keyword, sort_type) VALUES (?, ?)');
    let count = 0;
    const insertMany = db.transaction((keywords)=>{
      for(const k of keywords){
        try{insertKw.run(k,'general');count++;}catch(e){}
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
function startPendingAction(type, initialPrompt, snapshot) {
  const action = { type, prompt: initialPrompt };
  return { reply:'', next_step:'agent_fallback', suggestions:[], actions:[],
    config_update:{ _pendingAction: action }, completed:false, snapshot, _isFallback:true };
}

function agentGenerateImage(message, snapshot) {
  const desc = message.replace(/生成|图片|做图|海报|画一张|帮我|请/g,'').trim() || (snapshot.industry||'获客宣传') + '宣传图';
  const prompt = desc + (snapshot.location ? '，' + snapshot.location : '') + (snapshot.target ? '，' + snapshot.target : '') + '风格精美';
  return startPendingAction('generate_image', prompt, snapshot);
}

function agentGenerateVideo(message, snapshot) {
  const urlMatch = message.match(/(https?:\/\/[^\s]+)/);
  const url = urlMatch ? urlMatch[1] : '';
  if (url) {
    const prompt = '仿作视频：' + url;
    return startPendingAction('generate_video', prompt, snapshot);
  }
  return { reply:'请提供需要仿作的视频链接，例如：\n"仿作这个视频 https://www.douyin.com/video/xxxxx"', next_step:'agent', suggestions:['生成图片','添加关键词','评论模板'], actions:[], config_update:null, completed:false, snapshot };
}



/**
 * 执行待处理动作 — 真正调用创作 API
 * 注意：图片/视频创作使用的是专用的生成大模型（腾讯云 AI 绘画/视频），
 * 不同于 AI 获客对话使用的 LLM（OpenAI/DeepSeek）。
 */
function executePendingAction(snapshot) {
  const action = snapshot._pendingAction;
  if (!action) return { success: false, message: '没有待处理的动作' };

  const typeName = action.type === 'generate_image' ? '图片' : '视频';
  let taskId = null;
  let apiError = null;

  try {
    const cloudGen = require('../services/cloudGen');
    const result = action.type === 'generate_image'
      ? cloudGen.submitImageTask({ prompt: action.prompt })
      : cloudGen.submitVideoTask({ prompt: action.prompt });
    if (result && result.success !== false) {
      taskId = result.taskId || result.task_id || null;
    } else {
      apiError = result?.message || '生成失败';
    }
  } catch(e) {
    apiError = e.message;
  }

  let reply;
  if (taskId) {
    reply = '✅ **确认！正在提交**' + typeName + '生成任务...\n\n' +
      '**任务 ID**：`' + taskId + '`\n' +
      '**描述**：' + action.prompt + '\n\n' +
      '请前往「AI 创作」页面查看生成进度。' +
      (action.type === 'generate_image' ? '图片生成通常需要 10-30 秒。' : '视频生成通常需要 1-5 分钟。');
  } else {
    reply = '⚠️ 提交失败：' + (apiError || '未知错误') +
      (apiError && apiError.includes('凭证') ? '\n\n请先在「AI 创作」页面配置腾讯云凭证。' : '') +
      '\n\n你可以稍后再试，或让我做其他事情。';
  }

  return { success: true, reply, taskId };
}

function agentListOrCreateTemplate(message, type, snapshot) {
  const lmsg = message.toLowerCase();
  const typeName = type === 'comment' ? '评论' : '回复';

  // 查看
  if (lmsg.includes('查看') || lmsg.includes('有哪些') || lmsg.includes('列表')) {
    const list = db.prepare('SELECT * FROM templates WHERE type = ? AND status IS NULL').all(type);
    if (list.length === 0) {
      const reply = '当前还没有' + typeName + '模板，我可以帮你添加一个。请告诉我模板的内容。';
      return { reply, next_step:'agent', suggestions:['添加评论模板','添加回复模板','创建任务'], actions:[], config_update:null, completed:false, snapshot };
    }
    let reply = '当前 **' + typeName + '模板**（' + list.length + '个）：\n\n';
    list.forEach((t,i)=>{reply+=(i+1)+'. '+(t.name||'无名称')+'\n   `'+t.content.substring(0,50)+'...`\n';});
    reply += '\n你可以让我添加新的，或前往「评论模板」页面管理。';
    return { reply, next_step:'agent', suggestions:['添加评论模板','添加回复模板','创建任务'], actions:[], config_update:null, completed:false, snapshot };
  }

  // 添加 — 从消息中提取内容
  const contentMatch = message.match(/(?:内容|话术)[：:]\s*(.+)/);
  const content = contentMatch ? contentMatch[1].trim() : message.replace(/添加|创建|新建|评论|回复|模板/g,'').trim();
  if (content && content.length > 5) {
    const name = (type==='comment'?'评论':'回复') + '模板 - ' + content.substring(0,20);
    const r = db.prepare('INSERT INTO templates (type, name, content) VALUES (?, ?, ?)').run(type, name, content);
    const reply = '✅ 已添加' + typeName + '模板：\n> ' + content + '\n\n你可以继续让我做其他事情。';
    return { reply, next_step:'agent', suggestions:['查看评论模板','创建任务','生成图片','添加关键词'], actions:[{type:'add_template', template_id:r.lastInsertRowid}], config_update:null, completed:false, snapshot };
  }
  const reply = '请告诉我' + typeName + '模板的内容，例如：\n"添加评论模板：请问您这边有新房源吗？方便加个微信详细沟通吗？"';
  return { reply, next_step:'agent', suggestions:['查看评论模板','添加回复模板','创建任务'], actions:[], config_update:null, completed:false, snapshot };
}

function agentCreateTask(message, snapshot) {
  // 基于当前配置自动创建
  const kws = db.prepare('SELECT id, keyword FROM keywords ORDER BY id DESC LIMIT 10').all();
  if (kws.length === 0) {
    const reply = '目前还没有关键词，请先添加关键词才能创建任务。\n\n例如：\n"添加关键词 深圳美食推荐"\n"自动生成关键词"';
    return { reply, next_step:'agent', suggestions:['添加关键词','生成关键词','配置引导'], actions:[], config_update:null, completed:false, snapshot };
  }
  const kwIds = kws.map(k=>k.id);
  const name = '【自动】' + (snapshot.industry||'通用') + '获客';
  const type = 'mixed';
  const interval = 120;
  db.prepare(`INSERT INTO tasks (name, type, keyword_ids, interval_minutes, status) VALUES (?,?,?,?,'active')`).run(name, type, JSON.stringify(kwIds), interval);
  const reply = '✅ 已创建自动任务：\n' +
    '- **名称**：' + name + '\n' +
    '- **类型**：抓取 + 评论\n' +
    '- **关键词**：' + kws.length + ' 个\n' +
    '- **间隔**：每 ' + interval + ' 分钟\n\n' +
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

  const userId = req.body.user_id || 1;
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
      result = agentProcess(message, snapshot);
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
          result.reply = llmReply;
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
    const userId = req.query.user_id || 1;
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
    const userId = req.query.user_id || 1;
    const session = db.prepare('SELECT * FROM onboard_sessions WHERE user_id = ?').get(userId);
    res.json({ success:true, snapshot:session?JSON.parse(session.snapshot_json||'{}'):{} });
  } catch(e) { res.json({ success:true, snapshot:{} }); }
});

router.get('/profile', (req, res) => {
  try {
    const userId = req.query.user_id || 1;
    const profile = db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get(userId);
    res.json({ success:true, profile:profile||null });
  } catch(e) { res.json({ success:true, profile:null }); }
});

router.post('/reset', (req, res) => {
  try {
    const userId = req.body.user_id || 1;
    db.prepare('DELETE FROM onboard_sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM onboard_chat_logs WHERE user_id = ?').run(userId);
    res.json({ success:true, message:'已重置' });
  } catch(e) { res.json({ success:true, message:'已重置' }); }
});

router.post('/skip', (req, res) => {
  try {
    const userId = req.body.user_id || 1;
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
