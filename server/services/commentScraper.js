const browserService = require('./browser');
const db = require('../database');

/**
 * 解析 NDJSON 响应并提取评论数据
 */
function parseCommentsFromJson(rawText) {
  const comments = [];
  const jsonStart = rawText.indexOf('{');
  if (jsonStart === -1) return comments;

  // 解析每个完整的 JSON 对象
  let pos = jsonStart;
  while (pos < rawText.length) {
    const start = rawText.indexOf('{', pos);
    if (start === -1) break;
    let depth = 0, end = -1;
    for (let i = start; i < rawText.length; i++) {
      if (rawText[i] === '{') depth++;
      else if (rawText[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end === -1) break;
    try {
      const json = JSON.parse(rawText.substring(start, end));
      pos = end;

      // 评论列表可能在 comments 或 data.comments 中
      const list = json.comments || json.data?.comments || json.data || [];
      if (Array.isArray(list)) {
        list.forEach(item => {
          const c = item.comment || item;
          const cid = c.cid || c.comment_id || c.id || '';
          if (!cid || comments.find(r => r.comment_id === cid)) return;
          const user = c.user || c.author || {};
          comments.push({
            comment_id: cid,
            author: user.nickname || user.name || user.nick_name || '',
            author_id: user.unique_id || user.uid || user.id || '',
            avatar: user.avatar_thumb?.url_list?.[0] || user.avatar?.url_list?.[0] || '',
            content: c.text || c.content || c.desc || '',
            like_count: parseInt(c.digg_count || c.like_count || 0),
            reply_count: parseInt(c.reply_count || c.child_comment_count || 0),
            create_time: c.create_time || '',
          });
        });
      }
    } catch (e) { /* 单个 JSON 解析跳过 */ }
  }
  return comments;
}

/**
 * 提取视频下的所有评论
 * @param {string} videoUrl - 视频链接
 * @param {string} videoId - 视频 ID
 * @param {number} userId - 系统用户ID（数据隔离）
 * @returns {Array} 评论列表
 */
async function fetchComments(videoUrl, videoId, userId = 1) {
  const page = await browserService.getMainPage(null, userId);
  let allComments = [];

  try {
    // 拦截评论 API
    const handler = async (response) => {
      const url = response.url();
      if (!url.includes('/aweme/v1/web/comment/') && !url.includes('/comment/list/')) return;
      try {
        const rawText = await response.text();
        const parsed = parseCommentsFromJson(rawText);
        if (parsed.length > 0) {
          console.log(`[commentScraper] 捕获评论API: ${parsed.length} 条`);
          parsed.forEach(c => {
            if (!allComments.find(x => x.comment_id === c.comment_id)) {
              allComments.push(c);
            }
          });
        }
      } catch (e) { /* ignore */ }
    };

    page.on('response', handler);

    // 导航到视频页面
    await page.goto(videoUrl, { waitUntil: 'networkidle', timeout: 60000 });
    await browserService.sleep(2000);

    // 滚动底部加载评论
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight * 0.6));
    await browserService.sleep(1500);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await browserService.sleep(2000);

    // 如果还没有评论，尝试滚动加载更多
    if (allComments.length < 5) {
      for (let i = 0; i < 3; i++) {
        await page.evaluate(() => window.scrollBy(0, 600));
        await browserService.sleep(1500);
        if (allComments.length >= 20) break;
      }
    }

    // 清理监听
    try { page.off('response', handler); } catch(e) {}

    console.log(`[commentScraper] 共提取 ${allComments.length} 条评论`);

    // 如果 API 没捕获到，尝试 DOM 提取
    if (allComments.length === 0) {
      console.log(`[commentScraper] API 未捕获，尝试 DOM 提取`);
      const domComments = await page.evaluate(() => {
        const items = [];
        // 查找评论卡片容器
        const containers = document.querySelectorAll('[class*="comment"]');
        containers.forEach(el => {
          const text = el.textContent?.trim() || '';
          if (text.length > 5 && text.length < 500) {
            const author = text.match(/@[\w\u4e00-\u9fa5]+/)?.[0]?.replace('@', '') || '';
            items.push({
              comment_id: '',
              author,
              content: text.substring(0, 300),
              like_count: 0,
              reply_count: 0,
            });
          }
        });
        return items;
      });
      allComments = domComments;
    }

    // 保存到数据库（归属当前用户）
    if (allComments.length > 0) {
      const insertComment = db.prepare(`
        INSERT OR IGNORE INTO video_comments (user_id, video_id, comment_id, author, author_id, avatar, content, like_count, reply_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      let savedCount = 0;
      allComments.forEach(c => {
        try {
          const info = insertComment.run(
            userId, videoId, c.comment_id, c.author, c.author_id, c.avatar,
            c.content, c.like_count, c.reply_count
          );
          if (info.changes > 0) savedCount++;
        } catch (e) { /* ignore duplicate */ }
      });

      db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, 'fetch_comments', `视频: ${videoId}`, `提取到 ${savedCount} 条评论`, 'success',
          JSON.stringify({ videoId, count: savedCount }));
    }

  } catch (error) {
    console.log(`[commentScraper] 失败: ${error.message}`);
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, 'fetch_comments', `视频: ${videoId}`, '提取评论失败', 'failed', error.message);
  }

  return allComments;
}

module.exports = { fetchComments };
