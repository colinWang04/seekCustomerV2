const cron = require('node-cron');
const db = require('../database');
const browserService = require('./browser');
const scraper = require('./scraper');
const interactor = require('./interactor');
const commentMonitor = require('./commentMonitor');

// 存储活跃的定时任务
const activeJobs = new Map();

/**
 * 检查并恢复浏览器登录状态
 * 返回登录是否有效
 * @param {number} userId - 当前任务归属用户（按用户隔离会话）
 */
async function ensureLoggedIn(userId = 1) {
  // 先尝试用 checkLogin 检查当前页面 cookies
  try {
    const page = await browserService.getMainPage(null, userId);
    const cookies = await page.cookies();
    const hasSession = cookies.some(c =>
      c.name.includes('sessionid') || c.name.includes('sid') || c.name === 'passport_csrf_token'
    );
    if (hasSession) return true;
  } catch (e) { /* page not ready */ }

  // cookies 失效 → 尝试从数据库恢复（当前用户的账号）
  try {
    const restored = await browserService.restoreSession(userId);
    if (restored) {
      console.log('[scheduler] 已从数据库恢复登录会话');
      return true;
    }
  } catch (e) {
    console.warn('[scheduler] 会话恢复失败:', e.message);
  }

  return false;
}

/**
 * 从任务的 keyword_ids 解析实际关键词字符串（限定当前用户）
 */
function resolveTaskKeywords(task) {
  const keywordIds = JSON.parse(task.keyword_ids || '[]');
  return db.prepare('SELECT keyword FROM keywords WHERE user_id = ? AND id IN (' + keywordIds.map(() => '?').join(',') + ')')
    .all(task.user_id || 1, ...keywordIds)
    .map(r => r.keyword);
}

/**
 * 执行一次抓取任务
 */
async function executeScrapeTask(task) {
  const keywords = resolveTaskKeywords(task);
  if (keywords.length === 0) {
    throw new Error('没有有效的关键词（任务的关联关键词可能已被删除，请重新编辑任务并添加关键词）');
  }
  return await scraper.batchScrape(keywords, task.user_id || 1);
}

/**
 * 执行评论任务（comment 类型：仅评论；mixed 类型：先抓取再评论）
 */
async function executeCommentTask(task) {
  const userId = task.user_id || 1;
  const keywordIds = JSON.parse(task.keyword_ids || '[]');
  const keywords = resolveTaskKeywords(task);

  if (keywords.length === 0) {
    throw new Error('没有有效的关键词（任务的关联关键词可能已被删除，请重新编辑任务并添加关键词）');
  }

  // ===== 0. 用关键词名称反查最新的 keyword ID =====
  // 解决：keywords 表可能有重名记录（旧 ID 未清理），任务 keyword_ids 存了旧 ID，
  //       爬虫取到的和任务存的不一致，导致视频 query 返回 0 条。
  const freshKeywordIds = db.prepare('SELECT id FROM keywords WHERE user_id = ? AND keyword IN (' + keywords.map(() => '?').join(',') + ') ORDER BY id DESC')
    .all(userId, ...keywords)
    .map(r => r.id);
  // 去重：同一个名称可能有多条重复记录
  const useKeywordIds = [...new Set(freshKeywordIds)];
  if (useKeywordIds.length === 0) {
    throw new Error('没有有效的关键词（关键词数据异常）');
  }
  // 如果和任务存的不一致，自动修复
  const oldIds = JSON.parse(task.keyword_ids || '[]');
  if (JSON.stringify([...oldIds].sort()) !== JSON.stringify([...useKeywordIds].sort())) {
    db.prepare('UPDATE tasks SET keyword_ids = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(useKeywordIds), task.id, userId);
    console.log(`[scheduler] ✅ 修复任务「${task.name}」keyword_ids: [${oldIds}] → [${useKeywordIds}]`);
  }

  // ===== 1. 检查登录状态 =====
  console.log(`[scheduler] 任务「${task.name}」开始执行，关键字:`, keywords, `(id=${JSON.stringify(useKeywordIds)})`);
  const loggedIn = await ensureLoggedIn(userId);
  if (!loggedIn) {
    const errMsg = '未检测到平台登录态，评论功能不可用。请在「抖音管理」页面扫码或账号登录，或手动在浏览器中完成登录。';
    console.warn(`[scheduler] ${errMsg}`);
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, 'task_comment', `任务: ${task.name}`, '评论跳过：未登录', 'warning', errMsg);
    return {
      scraped: null, commented: false, total: 0, success: 0, failed: 0,
      template: null, errors: [],
      message: errMsg,
      _skipComment: true
    };
  }
  console.log(`[scheduler] 登录状态正常`);

  // ===== 2. 从数据库读取最新的 5 条关联视频（限定当前用户）=====
  const allVids = db.prepare('SELECT COUNT(*) as c FROM videos WHERE user_id = ? AND keyword_id IN (' + useKeywordIds.map(() => '?').join(',') + ')').get(userId, ...useKeywordIds).c;
  const noComment = db.prepare('SELECT COUNT(*) as c FROM videos WHERE user_id = ? AND keyword_id IN (' + useKeywordIds.map(() => '?').join(',') + ') AND (comment_count IS NULL OR comment_count = 0)').get(userId, ...useKeywordIds).c;
  const videos = db.prepare('SELECT * FROM videos WHERE user_id = ? AND keyword_id IN (' + useKeywordIds.map(() => '?').join(',') + ') AND comment_count > 0 ORDER BY scraped_at DESC LIMIT 5')
    .all(userId, ...useKeywordIds);
  console.log(`[scheduler] 数据库: ${allVids} 条关联视频，${noComment} 条评论数为0已过滤，取最新 ${videos.length} 条`);

  // ===== 3. 获取评论模板 =====
  const template = task.template_id
    ? db.prepare('SELECT * FROM templates WHERE id = ? AND user_id = ?').get(task.template_id, userId)
    : null;
  const templateName = template ? template.name : '默认';
  const content = template ? template.content : '视频内容很精彩！';
  console.log(`[scheduler] 使用模板「${templateName}」, 内容长度: ${content.length} 字符`);

  // ===== 4. 无视频时的处理策略 =====
  const isMixed = task.type === 'mixed';
  if (videos.length === 0) {
    if (isMixed) {
      console.log(`[scheduler] [mixed] 未找到历史视频，开始抓取...`);
      await scraper.batchScrape(keywords, userId);
      // 抓取后再查仍用 useKeywordIds（爬虫现在用 ORDER BY id DESC 取最新 ID）
      const newVideos = db.prepare('SELECT * FROM videos WHERE user_id = ? AND keyword_id IN (' + useKeywordIds.map(() => '?').join(',') + ') AND comment_count > 0 ORDER BY scraped_at DESC LIMIT 5')
        .all(userId, ...useKeywordIds);
      if (newVideos.length === 0) {
        return { scraped: true, commented: false, total: 0, message: '抓取完成，但没有找到可评论的视频', template: templateName };
      }
      console.log(`[scheduler] [mixed] 抓取完成，找到 ${newVideos.length} 个视频`);
      return await doComment(task, newVideos, content, templateName);
    } else {
      const totalVideos = db.prepare('SELECT COUNT(*) as c FROM videos WHERE user_id = ?').get(userId).c;
      const msg = totalVideos > 0
        ? `数据库中共有 ${totalVideos} 条视频，但没有与当前任务关键词匹配的视频。请确认任务关联的关键词已使用于抓取任务。`
        : '数据库中没有视频数据。请先通过「抓取+评论」或「抓取视频」类型的任务获取视频后再运行此任务。';
      console.log(`[scheduler] [comment] ${msg}`);
      return { scraped: false, commented: false, total: 0, message: msg, template: templateName };
    }
  }

  // ===== 5. 有视频 → 批量评论 =====
  return await doComment(task, videos, content, templateName);
}

/**
 * 对视频列表执行批量评论（公共逻辑）
 */
async function doComment(task, videos, content, templateName) {
  const userId = task.user_id || 1;
  console.log(`[scheduler] 开始对 ${videos.length} 个视频执行批量评论...`);

  // 逐个评论，每步记录日志
  const commentResults = [];
  for (let i = 0; i < videos.length; i++) {
    const v = videos[i];
    const videoUrl = v.video_url || `https://www.douyin.com/video/${v.video_id}`;
    console.log(`[scheduler]   [${i + 1}/${videos.length}] 评论: ${videoUrl.substring(0, 60)}`);
    const r = await interactor.commentOnVideo(videoUrl, content, userId);
    commentResults.push({ video: v, result: r });

    const icon = r.success ? '✅' : '❌';
    console.log(`[scheduler]   ${icon} 结果: ${r.message}`);

    // 视频间延时（防封）
    if (i < videos.length - 1) {
      const delayMs = browserService.randomDelay(5000, 10000);
      await new Promise(r => setTimeout(r, delayMs));
    }
  }

  const successCount = commentResults.filter(r => r.result && r.result.success).length;
  const failCount = commentResults.length - successCount;
  const errors = commentResults.filter(r => !r.result || !r.result.success).map(r => r.result?.message || '未知错误');

  db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, 'task_comment', `任务: ${task.name}`,
      `评论 ${successCount}/${commentResults.length} 条成功`,
      failCount > 0 ? 'warning' : 'success',
      errors.length > 0 ? errors.join('; ') : '');

  const resultMsg = failCount > 0
    ? `评论完成：${successCount}/${commentResults.length} 条成功，${failCount} 条失败\n失败原因: ${errors.join('; ')}`
    : `已成功评论 ${commentResults.length} 个视频`;

  console.log(`[scheduler] 任务「${task.name}」${resultMsg}`);

  return {
    scraped: false,
    commented: true,
    total: commentResults.length,
    success: successCount,
    failed: failCount,
    template: templateName,
    errors: errors.length > 0 ? errors.slice(0, 3) : [],
    message: resultMsg
  };
}

/**
 * 执行任务（根据任务类型）
 */
async function executeTask(task) {
  const userId = task.user_id || 1;
  const executionId = db.prepare('INSERT INTO task_executions (user_id, task_id, status) VALUES (?, ?, ?)').run(userId, task.id, 'running').lastInsertRowid;

  try {
    let result;
    switch (task.type) {
      case 'scrape':
        result = await executeScrapeTask(task);
        break;
      case 'comment':
      case 'mixed':
        result = await executeCommentTask(task);
        break;
      case 'monitor_reply':
        result = await commentMonitor.executeMonitorReply(task);
        break;
      default:
        throw new Error(`未知任务类型: ${task.type}`);
    }

    // 如果因未登录跳过了评论，标记为 warning 而非 completed
    const isSkipped = result && result._skipComment;
    const execStatus = isSkipped ? 'warning' : 'completed';

    db.prepare('UPDATE task_executions SET status = ?, completed_at = datetime(\'now\',\'localtime\'), result_message = ? WHERE id = ?')
      .run(execStatus, JSON.stringify(result), executionId);

    // 记录操作日志
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, task_execution_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, 'task_run', `任务: ${task.name}`,
        isSkipped ? (result.message || '评论被跳过') : '任务执行完成',
        isSkipped ? 'warning' : 'success', executionId);

    return { executionId, result };
  } catch (error) {
    db.prepare('UPDATE task_executions SET status = ?, completed_at = datetime(\'now\',\'localtime\'), result_message = ? WHERE id = ?')
      .run('failed', error.message, executionId);

    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message, task_execution_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'task_run', `任务: ${task.name}`, '任务执行失败', 'failed', error.message, executionId);

    // 关键词丢失 → 自动暂停任务，避免反复报错
    if (error.message.includes('没有有效的关键词')) {
      db.prepare("UPDATE tasks SET status = 'paused' WHERE id = ? AND user_id = ?").run(task.id, userId);
      const helpfulMsg = '⚠️ 任务【' + task.name + '】因关联关键词已失效已自动暂停。请重新添加关键词并启动任务。';
      db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, 'task_paused', '任务: ' + task.name, '自动暂停', 'warning', helpfulMsg);
    }

    throw error;
  }
}

/**
 * 启动所有活跃的定时任务
 * 同时处理 cron 表达式和 interval_minutes（间隔分钟）
 */
function startAllScheduledTasks() {
  const tasks = db.prepare(`
    SELECT * FROM tasks
    WHERE status = 'active'
      AND ( (schedule IS NOT NULL AND schedule != '') OR interval_minutes > 0 )
  `).all();

  for (const task of tasks) {
    startScheduledTask(task);
  }
}

/**
 * 启动单个定时任务
 */
function startScheduledTask(task) {
  if (activeJobs.has(task.id)) {
    activeJobs.get(task.id).stop();
  }

  // 优先使用 cron 表达式；没有则从 interval_minutes 生成
  let cronExpression = task.schedule && task.schedule.trim()
    ? task.schedule.trim()
    : '';

  if (task.interval_minutes > 0) {
    cronExpression = `*/${task.interval_minutes} * * * *`;
  }

  // 没有有效调度 → 不启动
  if (!cronExpression) return;

  if (!cron.validate(cronExpression)) {
    console.error(`无效的 cron 表达式: ${cronExpression} (任务: ${task.name})`);
    return;
  }

  let executionCount = 0;
  const job = cron.schedule(cronExpression, async () => {
    if (task.max_executions > 0 && executionCount >= task.max_executions) {
      job.stop();
      activeJobs.delete(task.id);
      db.prepare("UPDATE tasks SET status = 'completed' WHERE id = ?").run(task.id);
      return;
    }

    try {
      executionCount++;
      await executeTask(task);
    } catch (error) {
      console.error(`任务 ${task.name} 执行失败:`, error.message);
    }
  });

  activeJobs.set(task.id, job);
}

/**
 * 停止定时任务
 */
function stopScheduledTask(taskId) {
  if (activeJobs.has(taskId)) {
    activeJobs.get(taskId).stop();
    activeJobs.delete(taskId);
  }
}

/**
 * 停止所有定时任务
 */
function stopAllTasks() {
  for (const [id, job] of activeJobs) {
    job.stop();
  }
  activeJobs.clear();
}

module.exports = {
  executeTask,
  startAllScheduledTasks,
  startScheduledTask,
  stopScheduledTask,
  stopAllTasks,
};
