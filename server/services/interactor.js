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
 * 滚动到页面底部评论区，激活输入框
 * 核心思路：先滚动到最底部让视频移出视口，然后直接找输入框，找不到就点底部区域
 */
async function activateCommentInput(page) {
  // 滚动到页面最底部（确保视频不在视口内）
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await browserService.sleep(2000);
  // 再滚一次（有些页面底部是动态加载的）
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await browserService.sleep(1000);

  // 直接尝试找输入框（激活前可能已有占位元素）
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
    console.log(`[interactor] 直接点击输入框`);
    await page.mouse.click(inputCheck.x, inputCheck.y, { delay: 200 });
    await browserService.sleep(1000);
    return true;
  }

  // 没找到输入框：点击底部固定评论区区域（页脚上方）
  const bottomClick = await page.evaluate(() => {
    const h = document.documentElement.scrollHeight;
    const vh = window.innerHeight;
    // 计算最底部可见区域的中间偏左位置
    const scrollBottom = window.scrollY + vh;
    // 如果到底了，点可见区域的底部中央
    if (scrollBottom >= h - 50) {
      return { x: window.innerWidth / 2, y: vh - 60 };
    }
    return null;
  });

  if (bottomClick) {
    await page.mouse.click(bottomClick.x, bottomClick.y, { delay: 300 });
    console.log(`[interactor] 点击底部评论区 (${bottomClick.x}, ${bottomClick.y})`);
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
 * 安全导航到目标页面（自动处理重定向，支持 retry）
 */
async function safeNavigate(page, targetUrl, maxRetries = 2) {
  const isVideoUrl = (url) => url.includes('/video/') || url.includes('/note/');

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) console.log(`[interactor] 导航重试 #${attempt}`);
    try {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const finalUrl = await waitForStablePage(page);
      if (isVideoUrl(finalUrl)) return finalUrl;

      // 被重定向了：如果当前在首页，用 SPA 方式跳转
      const currentUrl = finalUrl;
      if (currentUrl.includes('douyin.com') && !currentUrl.includes('/login')) {
        console.log(`[interactor] 尝试 SPA 方式跳转到视频`);
        try {
          await page.evaluate((url) => { window.location.href = url; }, targetUrl);
          await browserService.sleep(3000);
          const spaUrl = await waitForStablePage(page);
          if (isVideoUrl(spaUrl)) return spaUrl;
        } catch(e) { /* ignore */ }
      }
    } catch (e) {
      console.log(`[interactor] 导航异常: ${e.message}`);
    }
    // 等待后重试
    await browserService.sleep(2000);
  }
  throw new Error(`无法导航到视频页面: ${targetUrl}`);
}

/**
 * 在指定视频下发表评论
 */
async function commentOnVideo(videoUrl, content) {
  const page = await browserService.getMainPage();
  let result = { success: false, message: '' };

  try {
    // 安全导航到视频页面（含重定向处理）
    const finalUrl = await safeNavigate(page, videoUrl);
    console.log(`[interactor] 已到达视频页: ${finalUrl.substring(0, 80)}`);

    // 等待网络空闲
    try { await page.waitForNetworkIdle({ idleTime: 800, timeout: 15000 }); } catch(e) {}
    await browserService.sleep(1500);

    // 激活评论区（先点击占位区域让输入框出现）
    await activateCommentInput(page);
    await browserService.sleep(1000);

    // 查找评论区输入框（激活后 contenteditable 才会出现）
    const inputSelectors = [
      'div[contenteditable="true"]', '[contenteditable="true"]',
      'textarea[placeholder*="评论"]', 'textarea[placeholder*="说"]',
      'textarea[placeholder*="回复"]', 'textarea',
      'div[class*="input"] textarea', 'div[class*="input"] [contenteditable]',
      '[class*="comment"] textarea', '[class*="comment"] [contenteditable]',
    ];

    let inputEl = null;
    for (let i = 0; i < 3; i++) {
      inputEl = await findInputElement(page, inputSelectors);
      if (inputEl) break;
      console.log(`[interactor] 输入框未就绪，等待重试 #${i + 1}`);
      await browserService.sleep(1500);
    }

    if (!inputEl) {
      // 尝试点击页面上的评论按钮
      const btnSelectors = [
        'svg[class*="comment"]', '[class*="comment-btn"]',
        '[class*="icon-comment"]', 'span:has-text("评论")',
        '[data-e2e*="comment"]', '[class*="comment-action"]',
      ];
      for (const sel of btnSelectors) {
        try {
          const btn = await page.$(sel);
          if (btn) { await btn.click({ delay: 200 }); await browserService.sleep(1500); break; }
        } catch (e) { /* ignore */ }
      }
      inputEl = await findInputElement(page, inputSelectors);
    }

    if (!inputEl) {
      result.message = '未找到评论输入框';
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

    result.success = true;
    result.message = '评论成功';
    db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run('comment', videoUrl, `评论: ${content.substring(0, 50)}...`, 'success', JSON.stringify({ videoUrl, content }));

  } catch (error) {
    result.message = `评论异常: ${error.message}`;
    try { await browserService.takeScreenshot('comment_error'); } catch(e) {}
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

    // 激活评论区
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
