const path = require('path');
const fs = require('fs');
const db = require('../database');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'data', 'cloud_token.json');

// ==================== 任务队列管理 ====================
const tasks = new Map();
const taskQueue = [];
let isProcessing = false;

// ==================== 数据库持久化（刷新/重启后任务仍在） ====================
function upsertTask(task) {
  try {
    db.prepare(`INSERT INTO gen_tasks (id, user_id, type, prompt, status, result_url, error, published_url, created_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status=excluded.status,
        result_url=excluded.result_url,
        error=excluded.error,
        published_url=excluded.published_url,
        completed_at=excluded.completed_at`)
      .run(task.id, task.userId || 1, task.type, task.prompt || '',
        task.status, task.resultUrl || '', task.error || null, task.publishedUrl || null,
        task.createdAt || Date.now(), task.completedAt || null);
  } catch (e) {
    console.error('[cloudGen] 持久化任务失败:', e.message);
  }
}

// 启动时从数据库加载历史任务到内存 Map（供 getQueueStatus / getTask 查询）
function loadTasksFromDb() {
  try {
    const rows = db.prepare('SELECT * FROM gen_tasks ORDER BY created_at DESC LIMIT 200').all();
    for (const r of rows) {
      tasks.set(r.id, {
        id: r.id, type: r.type, prompt: r.prompt || '',
        userId: r.user_id || 1, status: r.status,
        createdAt: r.created_at || Date.now(), completedAt: r.completed_at || null,
        resultUrl: r.result_url || null, error: r.error || null,
        publishedUrl: r.published_url || null,
      });
    }
    if (rows.length > 0) console.log(`[cloudGen] 已从数据库加载 ${rows.length} 个历史任务`);
  } catch (e) {
    console.error('[cloudGen] 加载历史任务失败:', e.message);
  }
}

function genTaskId(type) {
  const prefix = type === 'image' ? 'img' : 'vid';
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
}

function getQueueStatus(userId) {
  const list = [];
  for (const [id, task] of tasks) {
    if (['pending', 'running', 'done', 'failed'].includes(task.status)) {
      // 用户隔离：只能查看自己的任务
      if (userId && task.userId !== userId) continue;
      list.push({
        id, type: task.type, prompt: task.prompt.substring(0, 60),
        status: task.status, createdAt: task.createdAt,
        completedAt: task.completedAt, resultUrl: task.resultUrl || null,
        error: task.error || null, publishedUrl: task.publishedUrl || null,
      });
    }
  }
  list.sort((a, b) => b.createdAt - a.createdAt);
  return list;
}

/**
 * 保存腾讯云凭证
 * { secretId, secretKey }
 */
function saveCredentials(secretId, secretKey) {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({ secretId, secretKey, updated_at: Date.now() }));
    console.log('[cloudGen] 凭证已保存');
  } catch (e) { console.error('[cloudGen] 保存凭证失败:', e.message); }
}

function loadCredentials() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (data.secretId && data.secretKey) return data;
      // 兼容旧格式（单 token）
      if (data.token) {
        return {
          secretId: `AKID${data.token.substring(3, 30)}`,
          secretKey: data.token,
        };
      }
    }
  } catch (e) {}
  return null;
}

/**
 * 获取腾讯云凭据
 */
function getCreds() {
  const creds = loadCredentials();
  if (!creds) throw new Error('未配置腾讯云凭证');
  return creds;
}

/**
 * 使用腾讯云 SDK 生成图片
 */
async function generateImageViaSDK(prompt) {
  const { aiart } = require('tencentcloud-sdk-nodejs-aiart');
  const AiartClient = aiart.v20221229.Client;
  const creds = getCreds();

  const client = new AiartClient({
    credential: { secretId: creds.secretId, secretKey: creds.secretKey },
    region: 'ap-guangzhou',
    profile: { httpProfile: { endpoint: 'aiart.tencentcloudapi.com' } },
  });

  const submitResp = await client.SubmitTextToImageJob({ Prompt: prompt });
  const jobId = submitResp.JobId;
  console.log(`[cloudGen] 图片任务已提交: ${jobId}`);

  let retries = 60;
  while (retries > 0) {
    await new Promise(r => setTimeout(r, 5000));
    const queryResp = await client.QueryTextToImageJob({ JobId: jobId });
    const statusCode = String(queryResp.JobStatusCode || '');
    if (statusCode === '5' || statusCode === '3') {
      const url = Array.isArray(queryResp.ResultImage) ? queryResp.ResultImage[0] : queryResp.ResultImage;
      if (url) return { result_url: url };
    } else if (statusCode === '4') {
      throw new Error(`生成失败: ${queryResp.JobStatusMsg || '未知错误'}`);
    }
    retries--;
  }
  throw new Error('生成超时');
}

/**
 * 使用腾讯云 SDK 生成视频
 */
async function generateVideoViaSDK(prompt) {
  const { vclm } = require('tencentcloud-sdk-nodejs-vclm');
  const VclmClient = vclm.v20240523.Client;
  const creds = getCreds();

  const client = new VclmClient({
    credential: { secretId: creds.secretId, secretKey: creds.secretKey },
    region: 'ap-guangzhou',
    profile: { httpProfile: { endpoint: 'vclm.tencentcloudapi.com' } },
  });

  const submitResp = await client.SubmitHunyuanToVideoJob({ Prompt: prompt });
  const jobId = submitResp.JobId;
  console.log(`[cloudGen] 视频任务已提交: ${jobId}`);

  let retries = 120; // 视频生成更久，最多等10分钟
  while (retries > 0) {
    await new Promise(r => setTimeout(r, 5000));
    const queryResp = await client.DescribeHunyuanToVideoJob({ JobId: jobId });
    const status = queryResp.Status || '';
    if (status === 'DONE' || status === 'SUCCESS') {
      const url = queryResp.ResultVideoUrl || '';
      if (url) return { result_url: url };
    } else if (status === 'FAILED' || status === 'FAIL') {
      throw new Error(`生成失败: ${queryResp.ErrorMessage || '未知错误'}`);
    }
    retries--;
  }
  throw new Error('生成超时');
}

/**
 * 提交生成任务
 * options: { userId } 记录任务归属用户，实现多用户隔离
 */
async function submitTask(type, prompt, options = {}) {
  const taskId = genTaskId(type);
  const task = {
    id: taskId, type, prompt, options,
    userId: options.userId || 1,   // 任务归属用户
    status: 'pending', createdAt: Date.now(), completedAt: null,
    resultUrl: null, error: null, publishedUrl: null,
  };
  tasks.set(taskId, task);
  upsertTask(task);   // 持久化到数据库
  taskQueue.push(taskId);
  console.log(`[cloudGen] 任务 ${taskId} 已加入队列 (用户${task.userId}, 排队: ${taskQueue.length})`);
  setImmediate(() => processQueue());
  return taskId;
}

async function processQueue() {
  if (isProcessing || taskQueue.length === 0) return;
  isProcessing = true;

  const taskId = taskQueue.shift();
  const task = tasks.get(taskId);
  if (!task || task.status !== 'pending') {
    isProcessing = false;
    setImmediate(() => processQueue());
    return;
  }

  task.status = 'running';
  upsertTask(task);   // 持久化 running 状态
  console.log(`[cloudGen] 开始执行: ${taskId} (剩余排队: ${taskQueue.length})`);

  try {
    const fn = task.type === 'image' ? generateImageViaSDK : generateVideoViaSDK;
    const result = await fn(task.prompt);
    task.status = 'done';
    task.completedAt = Date.now();
    task.resultUrl = result.result_url || '';
    upsertTask(task);   // 持久化 done + resultUrl
    console.log(`[cloudGen] 完成: ${taskId}`);
  } catch (e) {
    task.status = 'failed';
    task.completedAt = Date.now();
    task.error = e.message;
    upsertTask(task);   // 持久化 failed + error
    console.error(`[cloudGen] 失败: ${taskId} - ${e.message}`);
  } finally {
    isProcessing = false;
    if (taskQueue.length > 0) setImmediate(() => processQueue());
  }
}

function getTask(taskId, userId) {
  const task = tasks.get(taskId);
  if (!task) return null;
  // 用户隔离：只能查看自己的任务
  if (userId && task.userId !== userId) return null;
  return {
    id: task.id, type: task.type, prompt: task.prompt.substring(0, 100),
    status: task.status, createdAt: task.createdAt,
    completedAt: task.completedAt, resultUrl: task.resultUrl || null,
    error: task.error || null, publishedUrl: task.publishedUrl || null,
  };
}

/**
 * 标记任务已发布并保存发布链接（抖音/小红书）
 * @returns {boolean} 是否成功
 */
function markPublished(taskId, userId, url) {
  const task = tasks.get(taskId);
  if (!task) return false;
  if (userId && task.userId !== userId) return false;
  task.publishedUrl = url || '';
  upsertTask(task);   // 持久化到数据库
  console.log(`[cloudGen] 任务 ${taskId} 已标记发布: ${url}`);
  return true;
}

/**
 * 获取最近一次成功生成的图片任务（type='image' && status='done'）。
 * 优先返回最新的；若没有返回 null。
 */
function getLatestImage(userId) {
  let latest = null;
  for (const [, task] of tasks) {
    if (task.type === 'image' && task.status === 'done' && task.resultUrl) {
      if (userId && task.userId !== userId) continue;
      if (!latest || task.createdAt > latest.createdAt) latest = task;
    }
  }
  if (!latest) return null;
  return {
    id: latest.id,
    prompt: latest.prompt,
    resultUrl: latest.resultUrl,
    createdAt: latest.createdAt,
    completedAt: latest.completedAt,
  };
}

// 启动时从数据库加载历史任务，刷新/重启后任务队列不丢失
loadTasksFromDb();

module.exports = { saveCredentials, submitTask, getTask, getQueueStatus, getLatestImage, markPublished };
