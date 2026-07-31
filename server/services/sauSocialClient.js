/**
 * social-auto-upload 社交功能 API 客户端
 * 对接 SAU /social/* 路由，替代本地的 Playwright 搜索/互动功能
 */
const BASE = 'http://127.0.0.1:5409';

async function socialPost(endpoint, body) {
  const resp = await fetch(`${BASE}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return resp.json();
}

// ==================== 小红书 (type=1) ====================

/** 搜索笔记 */
async function xhsSearch(keyword, page = 1, sort = 'general', noteType = 0) {
  return socialPost('/social/search', { type: 1, keyword, page, sort, note_type: noteType });
}

/** 获取笔记详情 */
async function xhsDetail(noteId) {
  return socialPost('/social/detail', { type: 1, noteId });
}

/** 获取评论列表 */
async function xhsComments(noteId, cursor = '', maxComments = 30) {
  return socialPost('/social/comments', { type: 1, noteId, cursor, maxComments });
}

/** 提交评论 */
async function xhsComment(noteId, content) {
  return socialPost('/social/comment', { type: 1, noteId, content });
}

/** 回复评论 */
async function xhsReply(noteId, commentId, content) {
  return socialPost('/social/reply', { type: 1, noteId, commentId, content });
}

/** 关注用户 */
async function xhsFollow(userId) {
  return socialPost('/social/follow', { type: 1, userId });
}

/** 搜索用户 */
async function xhsSearchUsers(keyword, page = 1) {
  return socialPost('/social/searchUsers', { type: 1, keyword, page });
}

// ==================== 抖音 (type=3) ====================

/** 搜索视频 */
async function dySearch(keyword, page = 1, sort = 'general', publishTime = 0) {
  return socialPost('/social/search', { type: 3, keyword, page, sort, publishTime });
}

/** 获取视频详情 */
async function dyDetail(videoUrl) {
  return socialPost('/social/detail', { type: 3, videoUrl });
}

/** 获取视频评论 */
async function dyComments(videoUrl, cursor = '', maxComments = 30) {
  return socialPost('/social/comments', { type: 3, videoUrl, cursor, maxComments });
}

/** 提交评论 */
async function dyComment(videoUrl, content) {
  return socialPost('/social/comment', { type: 3, videoUrl, content });
}

/** 关注用户 */
async function dyFollow(userUrl) {
  return socialPost('/social/follow', { type: 3, userUrl });
}

/** 发送私信 */
async function dyMessage(userUrl, content) {
  return socialPost('/social/message', { type: 3, userUrl, content });
}

module.exports = {
  xhsSearch, xhsDetail, xhsComments, xhsComment, xhsReply, xhsFollow, xhsSearchUsers,
  dySearch, dyDetail, dyComments, dyComment, dyFollow, dyMessage,
};
