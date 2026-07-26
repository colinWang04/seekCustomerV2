const path = require('path');
const fs = require('fs');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'data', 'cloud_token.json');

// ==================== 任务队列管理 ====================
const tasks = new Map();
const taskQueue = [];
let isProcessing = false;

function genTaskId(type) {
  const prefix = type === 'image' ? 'img' : 'vid';
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
}

function getQueueStatus() {
  const list = [];
  for (const [id, task] of tasks) {
    if (['pending', 'running', 'done', 'failed'].includes(task.status)) {
      list.push({
        id, type: task.type, prompt: task.prompt.substring(0, 60),
        status: task.status, createdAt: task.createdAt,
        completedAt: task.completedAt, resultUrl: task.resultUrl || null,
        error: task.error || null,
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
 */
async function submitTask(type, prompt, options = {}) {
  const taskId = genTaskId(type);
  const task = {
    id: taskId, type, prompt, options,
    status: 'pending', createdAt: Date.now(), completedAt: null,
    resultUrl: null, error: null,
  };
  tasks.set(taskId, task);
  taskQueue.push(taskId);
  console.log(`[cloudGen] 任务 ${taskId} 已加入队列 (排队: ${taskQueue.length})`);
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
  console.log(`[cloudGen] 开始执行: ${taskId} (剩余排队: ${taskQueue.length})`);

  try {
    const fn = task.type === 'image' ? generateImageViaSDK : generateVideoViaSDK;
    const result = await fn(task.prompt);
    task.status = 'done';
    task.completedAt = Date.now();
    task.resultUrl = result.result_url || '';
    console.log(`[cloudGen] 完成: ${taskId}`);
  } catch (e) {
    task.status = 'failed';
    task.completedAt = Date.now();
    task.error = e.message;
    console.error(`[cloudGen] 失败: ${taskId} - ${e.message}`);
  } finally {
    isProcessing = false;
    if (taskQueue.length > 0) setImmediate(() => processQueue());
  }
}

function getTask(taskId) {
  const task = tasks.get(taskId);
  if (!task) return null;
  return {
    id: task.id, type: task.type, prompt: task.prompt.substring(0, 100),
    status: task.status, createdAt: task.createdAt,
    completedAt: task.completedAt, resultUrl: task.resultUrl || null,
    error: task.error || null,
  };
}

/**
 * 获取最近一次成功生成的图片任务（type='image' && status='done'）。
 * 优先返回最新的；若没有返回 null。
 */
function getLatestImage() {
  let latest = null;
  for (const [, task] of tasks) {
    if (task.type === 'image' && task.status === 'done' && task.resultUrl) {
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

module.exports = { saveCredentials, submitTask, getTask, getQueueStatus, getLatestImage };
