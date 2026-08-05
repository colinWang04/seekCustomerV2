const db = require('../database');
const interactor = require('./interactor');
const xhsScraper = require('./xhsScraper');
const commentScraper = require('./commentScraper');

/**
 * 评论监控自动回复任务
 * 监控一组抖音视频或小红书笔记，当出现新的评论时，按设定的回复模板自动回复，并记录操作日志。
 *
 * @param {object} task 任务记录（需含 monitor_platform / monitor_ids / template_id / user_id / name）
 * @returns {object} 执行结果
 */
async function executeMonitorReply(task) {
  const userId = task.user_id || 1;
  const platform = task.monitor_platform || 'douyin';
  const ids = safeJsonParse(task.monitor_ids, []);
  const taskName = task.name || '评论监控';

  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error('监控任务没有配置目标内容（视频/笔记）。请编辑任务添加监控对象。');
  }

  // 回复模板
  const template = task.template_id
    ? db.prepare('SELECT * FROM templates WHERE id = ? AND user_id = ?').get(task.template_id, userId)
    : null;
  const content = template ? template.content : '谢谢你的评论，欢迎关注获取更多内容~';
  const templateName = template ? template.name : '默认模板';

  console.log(`[commentMonitor] 任务「${taskName}」开始，平台=${platform}，目标数=${ids.length}，模板「${templateName}」`);

  let repliedTotal = 0;
  const details = [];

  for (const sourceId of ids) {
    if (!sourceId) continue;
    let comments = [];
    try {
      if (platform === 'xiaohongshu') {
        comments = await xhsScraper.fetchComments(String(sourceId), userId);
      } else {
        const videoUrl = `https://www.douyin.com/video/${sourceId}`;
        comments = await commentScraper.fetchComments(videoUrl, String(sourceId), userId);
      }
    } catch (e) {
      console.warn(`[commentMonitor] 抓取 ${sourceId} 评论失败: ${e.message}`);
      details.push({ id: sourceId, error: e.message });
      continue;
    }

    if (!Array.isArray(comments) || comments.length === 0) {
      console.log(`[commentMonitor]   ${sourceId} 暂无评论`);
      continue;
    }

    // 已回复的评论 ID 集合（该用户 + 该平台 + 该目标）
    const repliedSet = new Set(
      db.prepare('SELECT comment_id FROM monitor_replies WHERE user_id = ? AND platform = ? AND source_id = ?')
        .all(userId, platform, String(sourceId))
        .map(r => r.comment_id)
    );

    let sourceReplied = 0;
    for (const c of comments) {
      const commentId = String(c.comment_id || c.id || c.cid || '');
      if (!commentId) continue;
      if (repliedSet.has(commentId)) continue; // 已回复过，跳过
      try {
        let result;
        if (platform === 'xiaohongshu') {
          result = await xhsScraper.replyToComment(String(sourceId), content, commentId, userId);
        } else {
          const videoUrl = `https://www.douyin.com/video/${sourceId}`;
          result = await interactor.replyToComment(videoUrl, content, commentId, userId);
        }
        if (result && result.success) {
          // 记录已回复，防止下次重复
          db.prepare('INSERT OR IGNORE INTO monitor_replies (user_id, platform, source_id, comment_id, reply_text, task_id) VALUES (?, ?, ?, ?, ?, ?)')
            .run(userId, platform, String(sourceId), commentId, content, task.id);
          repliedTotal++;
          sourceReplied++;
          // 每个评论回复间隔，防封
          await new Promise(r => setTimeout(r, 3000));
        } else {
          console.warn(`[commentMonitor]   回复 ${commentId} 失败: ${result?.message || '未知错误'}`);
          // 回复失败的评论也记录，避免反复重试同一评论（防止刷屏/封号）
          db.prepare('INSERT OR IGNORE INTO monitor_replies (user_id, platform, source_id, comment_id, reply_text, task_id) VALUES (?, ?, ?, ?, ?, ?)')
            .run(userId, platform, String(sourceId), commentId, content, task.id);
        }
      } catch (e) {
        console.warn(`[commentMonitor]   回复 ${commentId} 异常: ${e.message}`);
        db.prepare('INSERT OR IGNORE INTO monitor_replies (user_id, platform, source_id, comment_id, reply_text, task_id) VALUES (?, ?, ?, ?, ?, ?)')
          .run(userId, platform, String(sourceId), commentId, content, task.id);
      }
    }
    console.log(`[commentMonitor]   ${sourceId}: 新评论 ${sourceReplied} 条已回复`);
  }

  // 记录操作日志
  const status = repliedTotal > 0 ? 'success' : 'info';
  const logMsg = repliedTotal > 0
    ? `监控自动回复完成：共回复 ${repliedTotal} 条新评论`
    : '监控完成：暂无新的评论需要回复';
  db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, 'monitor_reply', `任务: ${taskName}`, logMsg, status, `平台=${platform}, 目标数=${ids.length}, 模板=「${templateName}」`);

  return {
    replied: repliedTotal,
    platform,
    targets: ids.length,
    template: templateName,
    message: logMsg
  };
}

/** 安全解析 JSON 数组 */
function safeJsonParse(str, fallback) {
  try {
    const v = JSON.parse(str || '[]');
    return Array.isArray(v) ? v : fallback;
  } catch (e) {
    return fallback;
  }
}

module.exports = { executeMonitorReply };
