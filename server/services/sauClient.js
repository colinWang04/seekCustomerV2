/**
 * social-auto-upload Flask API 客户端
 * 封装账号管理、登录、发布等所有 REST 调用
 */
const SAU_BASE = 'http://127.0.0.1:5409';
const platformMap = { 'xiaohongshu': 1, 'xhs': 1, 'tencent': 2, 'douyin': 3, 'kuaishou': 4, 'ks': 4 };

async function sauGet(path) {
  const resp = await fetch(`${SAU_BASE}${path}`);
  return resp.json();
}

async function sauPost(path, body) {
  const resp = await fetch(`${SAU_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return resp.json();
}

async function sauUpload(path, formData) {
  // Node 原生 FormData + fetch 自动带 Content-Type（含 boundary）
  const resp = await fetch(`${SAU_BASE}${path}`, { method: 'POST', body: formData });
  return resp.json();
}

/**
 * 获取所有账号（含状态）
 * @returns {Promise<{code, data: [[id, type, filePath, userName, status]]}>}
 */
async function getAccounts() { return sauGet('/getAccounts'); }

/**
 * 校验并返回有效账号
 * @returns {Promise<Array>} 有效账号列表
 */
async function getValidAccounts() {
  const r = await sauGet('/getValidAccounts');
  if (r.code === 200 && r.data) {
    // SAU 数据格式: [[id, type, filePath, userName, status], ...]
    return r.data.map(a => ({
      id: a[0], type: a[1], filePath: a[2], userName: a[3], status: a[4],
      platform: Object.keys(platformMap).find(k => platformMap[k] === a[1]) || 'unknown',
    }));
  }
  return [];
}

/**
 * 删除账号
 * @param {number} accountId
 */
async function deleteAccount(accountId) { return sauGet(`/deleteAccount?id=${accountId}`); }

/**
 * 上传视频/图片文件
 * @param {Buffer|ReadStream} fileBuffer
 * @param {string} filename
 * @returns {Promise<{filename: string}>} 返回 SAU 的文件名（UUID）
 */
async function uploadFile(fileBuffer, filename) {
  const form = new FormData();
  form.append('file', new Blob([fileBuffer]), filename);
  return sauUpload('/upload', form);
}

/**
 * 上传文件并记录到数据库
 */
async function uploadSave(fileBuffer, filename) {
  const form = new FormData();
  form.append('file', new Blob([fileBuffer]), filename);
  // 不额外传 filename 字段 — SAU 后端自动从 file 提取，避免 .png.png 双后缀
  return sauUpload('/uploadSave', form);
}

/**
 * 发布视频/图文
 * @param {Object} params
 * @param {string|string[]} params.fileList - SAU 文件UUID数组
 * @param {string|string[]} params.accountList - SAU cookie文件路径数组
 * @param {'xiaohongshu'|'douyin'|'kuaishou'|'tencent'} params.platform
 * @param {string} params.title - 标题
 * @param {string} params.desc - 描述/正文
 * @param {string[]} params.tags - 标签（不带#）
 * @param {Object} params.opts - 可选参数
 * @returns {Promise<{code, data, msg}>}
 */
async function postVideo({ fileList, accountList, platform, title, desc, tags, opts = {} }) {
  const type = platformMap[platform] || 1;
  const payload = {
    fileList: Array.isArray(fileList) ? fileList : [fileList],
    accountList: Array.isArray(accountList) ? accountList : [accountList],
    type, title, desc: desc || '',
    tags: tags || [],
    category: 0,
    enableTimer: false,
    ...opts,
  };
  return sauPost('/postVideo', payload);
}

/**
 * 发布小红书图文笔记
 * @param {Object} params - 同 postVideo，自动设置 isNote=true
 */
async function postXhsNote({ fileList, accountList, title, desc, tags, opts = {} }) {
  return postVideo({ fileList, accountList, platform: 'xiaohongshu', title, desc, tags, opts: { ...opts, isNote: true } });
}

/**
 * 发布小红书视频
 */
async function postXhsVideo({ fileList, accountList, title, desc, tags, opts = {} }) {
  return postVideo({ fileList, accountList, platform: 'xiaohongshu', title, desc, tags, opts });
}

/**
 * 发布抖音视频
 */
async function postDouyinVideo({ fileList, accountList, title, desc, tags, opts = {} }) {
  return postVideo({ fileList, accountList, platform: 'douyin', title, desc, tags, opts });
}

/**
 * 发布抖音图文
 */
async function postDouyinNote({ fileList, accountList, title, desc, tags, opts = {} }) {
  return postVideo({ fileList, accountList, platform: 'douyin', title, desc, tags, opts: { ...opts, isNote: true } });
}

/**
 * 获取发布记录
 */
async function getPublishRecords() { return sauGet('/getPublishRecords'); }

module.exports = {
  getAccounts, getValidAccounts, deleteAccount,
  uploadFile, uploadSave,
  postVideo, postXhsNote, postXhsVideo, postDouyinVideo, postDouyinNote,
  getPublishRecords,
};
