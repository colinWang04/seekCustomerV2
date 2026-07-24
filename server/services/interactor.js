const browserService = require('./browser');
const db = require('../database');
const config = require('../config');

/**
 * 在页面中查找可见且可交互的输入元素
 * 返回前确认元素是可见的（有尺寸、可点击）
 */
async function findInputElement(page, selectors) {
  for (const sel of selectors) {
    try {
      const el = await page.waitForSelector(sel, { timeout: 2000 });
      if (!el) continue;
      // 确认元素可见（有 bounding box）
      const box = await el.boundingBox();
      if (box && box.width > 5 && box.height > 5) return el;
    } catch (e) { /* 超时或不可见，跳过 */ }
  }
  return null;
}

/**
 * 原始评论区激活方式：滚动到页面底部，找到并点击输入框
 */
async function activateCommentInput(page) {
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await browserService.sleep(2000);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await browserService.sleep(1000);

  const inputCheck = await page.evaluate(() => {
    const selectors = [
      '[contenteditable="true"]', 'textarea',
      '[class*="comment-input"]', '[class*="input-area"]',
      '[class*="comment-editor"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 20 && rect.height > 10) {
          return { x: rect.left + 20, y: rect.top + 10 };
        }
      }
    }
    return null;
  });

  if (inputCheck) {
    await page.mouse.click(inputCheck.x, inputCheck.y, { delay: 200 });
    await browserService.sleep(1000);
    return true;
  }

  const bottomClick = await page.evaluate(() => {
    const h = document.documentElement.scrollHeight;
    const vh = window.innerHeight;
    const scrollBottom = window.scrollY + vh;
    if (scrollBottom >= h - 50) {
      return { x: window.innerWidth / 2, y: vh - 60 };
    }
    return null;
  });
  if (bottomClick) {
    await page.mouse.click(bottomClick.x, bottomClick.y, { delay: 300 });
    await browserService.sleep(1500);
    return true;
  }
  return false;
}

/**
 * 等待页面稳定（URL 不再变化），防止导航中途操作导致 context destroyed
 */
async function waitForStablePage(page, timeout = 15000) {
  const start = Date.now();
  let lastUrl = page.url();
  while (Date.now() - start < timeout) {
    await browserService.sleep(800);
    try {
      const currentUrl = page.url();
      if (currentUrl === lastUrl) {
        await browserService.sleep(500);
        if (page.url() === currentUrl) return currentUrl;
      }
      lastUrl = currentUrl;
    } catch (e) { /* page might be navigating */ }
  }
  try { return page.url(); } catch(e) { return ''; }
}

/**
 * 安全导航到视频页面
 *
 * 核心难点：抖音将 /video/xxx 全量 302 → /note/xxx，
 * 且客户端 React Router 也会自动跳转到 /note/。
 *
 * 策略：因为无法阻止跳转，直接接受 /note/ 页面，
 * 然后用手机版 UA 重新加载（手机端评论区布局不同，有输入框）。
 */
async function safeNavigate(page, targetUrl, maxRetries = 2) {
  const isContentUrl = (url) => url.includes('/video/') || url.includes('/note/');
  const videoId = targetUrl.match(/\/(video|note)\/(\d+)/)?.[2];
  const fullVideoUrl = `https://www.douyin.com/video/${videoId}`;

  if (!videoId) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        return await waitForStablePage(page);
      } catch(e) { /* ignore */ }
      await browserService.sleep(2000);
    }
    throw new Error(`无法导航到页面: ${targetUrl}`);
  }

  // 先到 douyin.com 首页（为了在相同域下清除重定向标记）
  try {
    await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await browserService.sleep(2000);
    // 抖音将跳转标记存储在 cookie / localStorage / sessionStorage 中。
    // 新开的浏览器窗口没这些标记 → 不跳转；同一个窗口二次访问 → 有标记 → 跳转。
    // 需要清除这些标记（保留登录态 sessionid / passport_csrf_token）
    await page.evaluate(() => {
      // 保留的登录 cookie 名称
      const keepCookies = ['sessionid', 'passport_csrf_token', 'sid', 'uid_tt', 'uid_tt_ss', 'login_flag'];
      // 清除所有 localStorage
      localStorage.clear();
      // 清除所有 sessionStorage
      sessionStorage.clear();
      // 清除非登录 cookies
      document.cookie.split(';').forEach(c => {
        const name = c.split('=')[0].trim();
        if (name && !keepCookies.includes(name)) {
          // 把 cookie 过期时间设为过去
          document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/;domain=.douyin.com`;
          document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/;domain=www.douyin.com`;
        }
      });
    });
    console.log(`[interactor] 已清除抖音站点重定向标记（保留登录态）`);
  } catch(e) { /* ignore */ }

  // 直接导航到视频页（站点标记已清，应不会跳转到 /note/）
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      await page.goto(fullVideoUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const url = await waitForStablePage(page);
      const isOk = isContentUrl(url);
      console.log(`[interactor] 导航 ${isOk ? '✅' : '❌'}: ${(url || '').substring(0, 80)}`);
      if (isOk) return url;
    } catch(e) { /* ignore */ }
    await browserService.sleep(2000);
  }

  // 兜底：返回最终 URL
  const finalUrl = page.url();
  console.log(`[interactor] 最终 URL: ${finalUrl.substring(0, 80)}`);
  return finalUrl;
}

/**
 * 在指定视频下发表评论
 * 每次操作都重置浏览器会话（关闭旧浏览器 → 新建 → 操作），避免被抖音反爬标记
 */
async function commentOnVideo(videoUrl, content) {
  // 关闭旧会话，下次 getMainPage 会新建
  await browserService.resetBrowser();
  await browserService.sleep(500);
  const page = await browserService.getMainPage();
  let result = { success: false, message: '' };

  try {
    // 安全导航到视频页面
    const finalUrl = await safeNavigate(page, videoUrl);
    console.log(`[interactor] 已到达视频页: ${finalUrl.substring(0, 80)}`);

    try { await page.waitForNetworkIdle({ idleTime: 800, timeout: 15000 }); } catch(e) {}
    await browserService.sleep(1500);

    // 激活评论区（滚动到底 + 找到输入框）
    await activateCommentInput(page);
    await browserService.sleep(1000);

    // 查找评论区输入框（原始 CSS 选择器方式）
    const inputSelectors = [
      'div[contenteditable="true"]', '[contenteditable="true"]',
      'textarea[placeholder*="留下你的精彩"]',
      'textarea[placeholder*="评论"]', 'textarea[placeholder*="说"]',
      'textarea[placeholder*="回复"]', 'textarea',
      'div[class*="input"] textarea', 'div[class*="input"] [contenteditable]',
      '[class*="CommentInput"] textarea', '[class*="CommentInput"] [contenteditable]',
      '[class*="comment-input"] textarea', '[class*="comment"] textarea',
      '[class*="comment"] [contenteditable]',
    ];

    let inputEl = null;
    for (let i = 0; i < 3; i++) {
      inputEl = await findInputElement(page, inputSelectors);
      if (inputEl) break;
      console.log(`[interactor] 输入框未就绪，等待重试 #${i + 1}`);
      await browserService.sleep(1500);
    }

    if (!inputEl) {
      let loginHint = '';
      try {
        const cookies = await page.cookies();
        const hasSession = cookies.some(c =>
          c.name.includes('sessionid') || c.name.includes('sid') || c.name === 'passport_csrf_token'
        );
        if (!hasSession) loginHint = '（未检测到登录态，请先在「账号管理」页面完成登录）';
      } catch(e) { /* ignore */ }
      result.message = '未找到评论输入框' + loginHint;
      await browserService.takeScreenshot('comment_no_input');
      db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
        .run('comment', videoUrl, '评论失败', 'failed', result.message);
      return result;
    }

    // 清空 + 输入
    await inputEl.click({ delay: 200 });
    await browserService.sleep(300);
    await inputEl.evaluate(el => {
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') el.value = '';
      else el.textContent = '';
    });
    await browserService.sleep(200);

    // 逐字输入
    await browserService.humanType(page, inputEl, content);
    await browserService.sleep(800);

    // 提交
    const submitSelectors = [
      'button[class*="submit"]', 'button[class*="send"]',
      'button[class*="publish"]', 'button:has-text("发布")',
      'button:has-text("发送")', '[class*="send-btn"]',
    ];
    let submitted = false;
    for (const sel of submitSelectors) {
      try {
        const btn = await page.$(sel);
        if (btn) { await btn.click({ delay: 200 }); submitted = true; break; }
      } catch (e) { /* ignore */ }
    }
    if (!submitted) {
      await page.keyboard.press('Enter', { delay: 200 });
      submitted = true;
    }
    await browserService.sleep(1500);

    // 验证评论是否发布
    let verified = false;
    try {
      verified = await page.evaluate((expectedText) => {
        const snippet = expectedText.substring(0, 15).trim();
        if (!snippet) return true;
        const elements = document.querySelectorAll('[class*="comment"] [class*="text"], [class*="comment-text"], [class*="content"]');
        for (const el of elements) {
          if (el.textContent && el.textContent.includes(snippet)) return true;
        }
        return false;
      }, content);
    } catch(e) { /* ignore */ }

    result.success = true;
    result.message = verified ? '评论成功（已验证）' : '评论已提交';
    db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run('comment', videoUrl, `评论: ${content.substring(0, 50)}...`, 'success',
        JSON.stringify({ videoUrl, content: content.substring(0, 50), verified }));

  } catch (error) {
    result.message = `评论异常: ${error.message}`;
    try { await browserService.takeScreenshot('comment_error_' + Date.now()); } catch(e) {}
    console.error(`[interactor] ❌ 评论异常: ${error.message}`);
    db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run('comment', videoUrl, '评论异常', 'failed', error.message);
  }
  return result;
}

/**
 * 回复某条评论
 */
async function replyToComment(videoUrl, content, commentId = null) {
  const page = await browserService.getMainPage();
  let result = { success: false, message: '' };

  try {
    const finalUrl = await safeNavigate(page, videoUrl);
    console.log(`[interactor] 已到达视频页回复: ${finalUrl.substring(0, 80)}`);

    try { await page.waitForNetworkIdle({ idleTime: 800, timeout: 15000 }); } catch(e) {}
    await browserService.sleep(1500);

    // 激活评论区（找到并点击输入框）
    await activateCommentInput(page);
    await browserService.sleep(1000);

    // 查找"回复"按钮并点击
    const replySelectors = [
      'span:has-text("回复")', 'div:has-text("回复")',
      '[class*="reply-btn"]', '[class*="reply-button"]',
      '[class*="comment-reply"]', '[class*="reply-action"]',
    ];

    let replyClicked = false;
    for (const sel of replySelectors) {
      try {
        const btns = await page.$$(sel);
        for (const btn of btns) {
          const visible = await btn.evaluate(el => el.offsetParent !== null);
          if (visible) {
            await btn.click({ delay: 300 });
            replyClicked = true;
            break;
          }
        }
        if (replyClicked) break;
      } catch (e) { /* ignore */ }
    }

    if (!replyClicked) {
      // 尝试点击所有评论行的最后一个操作按钮
      const actionBtns = await page.$$('[class*="action"] button, [class*="operation"] span, [class*="toolbar"] span');
      for (const btn of actionBtns) {
        try {
          const text = await btn.evaluate(el => el.textContent || '');
          if (text.includes('回复')) {
            await btn.click({ delay: 200 });
            replyClicked = true;
            break;
          }
        } catch (e) { /* ignore */ }
      }
    }

    if (!replyClicked) {
      result.message = '未找到回复按钮';
      db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
        .run('reply', videoUrl, '回复失败', 'failed', result.message);
      return result;
    }

    await browserService.sleep(1000);

    // 查找回复输入框
    const replyInputSelectors = [
      'textarea[placeholder*="回复"]', 'textarea',
      'div[contenteditable="true"]', '[contenteditable="true"]',
      '[class*="reply-input"] textarea', '[class*="reply"] [contenteditable]',
    ];

    let inputEl = await findInputElement(page, replyInputSelectors);
    if (!inputEl) {
      result.message = '未找到回复输入框';
      db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
        .run('reply', videoUrl, '回复失败', 'failed', result.message);
      return result;
    }

    // 清空 + 输入
    await inputEl.click({ delay: 200 });
    await browserService.sleep(300);
    await inputEl.evaluate(el => {
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') el.value = '';
      else el.textContent = '';
    });
    await browserService.sleep(200);

    await browserService.humanType(page, inputEl, content);
    await browserService.sleep(800);

    // 提交
    const submitSelectors = [
      'button[class*="submit"]', 'button[class*="send"]',
      'button[class*="publish"]', 'button:has-text("发布")',
      'button:has-text("发送")', '[class*="send-btn"]',
    ];
    for (const sel of submitSelectors) {
      try {
        const btn = await page.$(sel);
        if (btn) { await btn.click({ delay: 200 }); break; }
      } catch (e) { /* ignore */ }
    }

    await browserService.sleep(1500);

    result.success = true;
    result.message = '回复成功';
    db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run('reply', videoUrl, `回复: ${content.substring(0, 50)}...`, 'success', JSON.stringify({ videoUrl, content }));

  } catch (error) {
    result.message = `回复异常: ${error.message}`;
    try { await browserService.takeScreenshot('reply_error'); } catch(e) {}
    db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run('reply', videoUrl, '回复异常', 'failed', error.message);
  }
  return result;
}

/**
 * 批量对视频进行评论
 */
async function batchComment(videos, content) {
  const results = [];
  for (const v of videos) {
    const videoUrl = v.video_url || `https://www.douyin.com/video/${v.video_id}`;
    const r = await commentOnVideo(videoUrl, content);
    results.push({ video: v, result: r });
    await new Promise(r => setTimeout(r, browserService.randomDelay(5000, 10000)));
  }
  return results;
}

module.exports = { commentOnVideo, replyToComment, batchComment };
