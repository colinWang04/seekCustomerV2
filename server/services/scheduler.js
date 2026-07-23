const cron = require('node-cron');
const db = require('../database');
const scraper = require('./scraper');
const interactor = require('./interactor');

// 存储活跃的定时任务
const activeJobs = new Map();

/**
 * 执行一次抓取任务
 */
async function executeScrapeTask(task) {
  const keywordIds = JSON.parse(task.keyword_ids || '[]');
  const keywords = db.prepare('SELECT keyword FROM keywords WHERE id IN (' + keywordIds.map(() => '?').join(',') + ')')
    .all(...keywordIds)
    .map(r => r.keyword);

  if (keywords.length === 0) {
    throw new Error('没有有效的关键词');
  }

  return await scraper.batchScrape(keywords);
}

/**
 * 执行评论任务
 */
async function executeCommentTask(task) {
  // 先抓取视频
  const keywordIds = JSON.parse(task.keyword_ids || '[]');
  const keywords = keywords = db.prepare('SELECT keyword FROM keywords WHERE id IN (' + keywordIds.map(() => '?').join(',') + ')')
    .all(...keywordIds)
    .map(r => r.keyword);

  if (keywords.length === 0) {
    throw new Error('没有有效的关键词');
  }

  // 获取最新视频
  const videos = db.prepare('SELECT * FROM videos WHERE keyword_id IN (' + keywordIds.map(() => '?').join(',') + ') ORDER BY scraped_at DESC LIMIT 10')
    .all(...keywordIds);

  // 获取模板内容
  const template = task.template_id
    ? db.prepare('SELECT * FROM templates WHERE id = ?').get(task.template_id)
    : null;

  const content = template ? template.content : '视频内容很精彩！';

  if (videos.length === 0) {
    // 没有视频则先抓取
    await scraper.batchScrape(keywords);
    const newVideos = db.prepare('SELECT * FROM videos WHERE keyword_id IN (' + keywordIds.map(() => '?').join(',') + ') ORDER BY scraped_at DESC LIMIT 10')
      .all(...keywordIds);
    return await interactor.batchComment(newVideos, content);
  }

  return await interactor.batchComment(videos, content);
}

/**
 * 执行任务（根据任务类型）
 */
async function executeTask(task) {
  const executionId = db.prepare('INSERT INTO task_executions (task_id, status) VALUES (?, ?)').run(task.id, 'running').lastInsertRowid;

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
      default:
        throw new Error(`未知任务类型: ${task.type}`);
    }

    db.prepare('UPDATE task_executions SET status = ?, completed_at = CURRENT_TIMESTAMP, result_message = ? WHERE id = ?')
      .run('completed', JSON.stringify(result), executionId);

    // 记录操作日志
    db.prepare('INSERT INTO operation_logs (type, target, content, status, task_execution_id) VALUES (?, ?, ?, ?, ?)')
      .run('task_run', `任务: ${task.name}`, `任务执行完成`, 'success', executionId);

    return { executionId, result };
  } catch (error) {
    db.prepare('UPDATE task_executions SET status = ?, completed_at = CURRENT_TIMESTAMP, result_message = ? WHERE id = ?')
      .run('failed', error.message, executionId);

    db.prepare('INSERT INTO operation_logs (type, target, content, status, message, task_execution_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run('task_run', `任务: ${task.name}`, '任务执行失败', 'failed', error.message, executionId);

    throw error;
  }
}

/**
 * 启动所有活跃的定时任务
 */
function startAllScheduledTasks() {
  const tasks = db.prepare("SELECT * FROM tasks WHERE status = 'active' AND schedule IS NOT NULL AND schedule != ''").all();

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

  if (!task.schedule) return;

  // 使用 cron 表达式 或 间隔分钟
  let cronExpression = task.schedule;

  if (task.interval_minutes > 0) {
    // 转换为 cron 表达式
    cronExpression = `*/${task.interval_minutes} * * * *`;
  }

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
