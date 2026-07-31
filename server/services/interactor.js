const browserService = require('./browser');
const puppeteerBrowser = require('./puppeteerBrowser');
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
 * 重要：note（图文笔记）页面的"评论"占位在中部，"弹幕"输入在底部，
 *       这里**必须**优先找评论占位，避免误触底部"发弹幕"输入框。
 */
async function activateCommentInput(page) {
  // 1) 优先把评论占位滚到视野中心（避免滚到底导致评论占位被滑出）
  try {
    await page.evaluate(() => {
      const container = document.querySelector('.comment-input-inner-container');
      if (container) container.scrollIntoView({ behavior: 'instant', block: 'center' });
    });
  } catch (e) { /* ignore */ }
  await browserService.sleep(800);

  // 2) 优先找**评论**占位（.comment-input-inner-container）或排除弹幕的 contenteditable
  const inputCheck = await page.evaluate(() => {
    // 弹幕输入特征：placeholder/class 含"弹幕"/"barrage"/"danmu"
    const isBarrage = (el) => {
      if (!el) return false;
      const ph = (el.getAttribute && el.getAttribute('placeholder')) || '';
      const cls = (el.className || '') + ' ' + (el.closest('[class]')?.className || '');
      return /弹幕|barrage|danmu/i.test(ph) || /弹幕|barrage|danmu/i.test(cls);
    };
    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 20 && r.height > 10;
    };

    // 优先级 1：评论占位 .comment-input-inner-container（video/note 通用）
    const placeholder = document.querySelector('.comment-input-inner-container');
    if (placeholder && isVisible(placeholder)) {
      const r = placeholder.getBoundingClientRect();
      return { x: r.left + 20, y: r.top + 10, isComment: true };
    }

    // 优先级 2：评论组件内的 contenteditable（且不是弹幕）
    const commentSelectors = [
      '.comment-input-inner-container [contenteditable="true"]',
      '.commentInput-right-ct [contenteditable="true"]',
      '[class*="commentInput"] [contenteditable="true"]',
      '[class*="CommentInput"] [contenteditable]',
      '[class*="comment-input"] [contenteditable]',
    ];
    for (const sel of commentSelectors) {
      const el = document.querySelector(sel);
      if (el && !isBarrage(el) && isVisible(el)) {
        const r = el.getBoundingClientRect();
        return { x: r.left + 20, y: r.top + 10, isComment: true };
      }
    }

    // 优先级 3：textarea 但排除弹幕
    const textareas = document.querySelectorAll('textarea');
    for (const el of textareas) {
      if (isBarrage(el)) continue;
      if (isVisible(el)) {
        const r = el.getBoundingClientRect();
        return { x: r.left + 20, y: r.top + 10, isComment: true };
      }
    }

    // 优先级 4：其他 contenteditable 但排除弹幕
    const editables = document.querySelectorAll('[contenteditable="true"]');
    for (const el of editables) {
      if (isBarrage(el)) continue;
      if (isVisible(el)) {
        const r = el.getBoundingClientRect();
        return { x: r.left + 20, y: r.top + 10, isComment: true };
      }
    }

    return null;
  });

  if (inputCheck) {
    await page.mouse.click(inputCheck.x, inputCheck.y, { delay: 200 });
    await browserService.sleep(1000);
    return inputCheck.isComment;
  }

  // 兜底：滚到页面底部找
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await browserService.sleep(1500);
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
    return false;
  }
  return false;
}

/**
 * 切换到"评论"标签页（视频/图文详情页常见"相关推荐"+"评论"两个 tab）
 * 当 video 链接被抖音跳转到 /note/ 时，评论区可能默认折叠/显示其他 tab，
 * 需要先点击"评论"标签进入评论区，评论输入框才会出现。
 * @returns {boolean} 是否成功点击了"评论"标签
 */
async function switchToCommentTab(page) {
  try {
    const clicked = await page.evaluate(() => {
      // 候选 tab 选择器（优先文字精确匹配"评论"，排除输入占位和弹幕）
      const candidates = [
        'span', 'div', 'button', '[role="tab"]', '[role="button"]',
        '[class*="tab"]', '[class*="Tab"]', '[class*="tab-item"]', '[class*="comment-tab"]',
      ];
      const isInputLike = (el) => {
        const ph = (el.getAttribute && el.getAttribute('placeholder')) || '';
        const editable = el.hasAttribute && (el.hasAttribute('contenteditable') || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT');
        return editable || /弹幕|barrage|danmu/i.test(ph);
      };
      const isVisible = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 5 && r.height > 5 && el.offsetParent !== null;
      };

      // 精确匹配文字 === "评论"（避免"写下你的精彩评论吧"这类占位）
      for (const tag of candidates) {
        const els = document.querySelectorAll(tag);
        for (const el of els) {
          if (!isVisible(el) || isInputLike(el)) continue;
          const text = (el.textContent || '').trim();
          // 排除点击后文本会变化太大的容器（如"全部评论(123)"，取精确"评论"）
          if (text === '评论') {
            el.scrollIntoView({ behavior: 'instant', block: 'center' });
            el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            return true;
          }
        }
      }

      // 兜底：以"评论"开头的 tab（如"评论""评论(123)"），仍排除输入类
      for (const tag of candidates) {
        const els = document.querySelectorAll(tag);
        for (const el of els) {
          if (!isVisible(el) || isInputLike(el)) continue;
          const text = (el.textContent || '').trim();
          if (/^评论/.test(text) && text.length < 12) {
            el.scrollIntoView({ behavior: 'instant', block: 'center' });
            el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            return true;
          }
        }
      }
      return false;
    });

    if (clicked) {
      console.log(`[interactor] 已点击"评论"标签，等待评论区展开...`);
      await browserService.sleep(2000);
      return true;
    }
    return false;
  } catch (e) {
    console.log(`[interactor] 切换评论标签异常: ${e.message}`);
    return false;
  }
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
async function commentOnVideo(videoUrl, content, userId = 1) {
  let result = { success: false, message: '' };
  let page = null;

  try {
    // 先关闭 Puppeteer 浏览器（与 Playwright 共享 userDataDir chrome-user-data-puppeteer，
    // 避免 lockfile 冲突；Puppeteer 持久化的登录态可被 Playwright 复用）
    try { await puppeteerBrowser.closeBrowser(); } catch (e) { /* ignore */ }
    // 关闭旧 Playwright 会话，下次 getMainPage 会用同一 userDataDir 重新创建
    await browserService.resetBrowser();
    await browserService.sleep(500);
    page = await browserService.getMainPage();

    // 安全导航到视频页面
    const finalUrl = await safeNavigate(page, videoUrl);
    console.log(`[interactor] 已到达视频页: ${finalUrl.substring(0, 80)}`);

    try { await page.waitForNetworkIdle({ idleTime: 800, timeout: 15000 }); } catch(e) {}
    await browserService.sleep(1500);

    // 若 video 被跳转到 /note/ 或详情页存在"相关推荐/评论"双 tab：
    // 先点击"评论"标签展开评论区，评论输入框才会出现
    await switchToCommentTab(page);

    // 激活评论区（滚动到底 + 找到输入框）
    await activateCommentInput(page);
    await browserService.sleep(1000);

    // 查找评论区输入框（根据抖音当前 DOM 结构增加选择器）
    // 抖音新版评论组件是"可点击的占位 div"（.comment-input-inner-container），
    // 无 contenteditable/textarea/input；点击占位 div 后才可能弹出真实输入层
    // 重要：note（图笔记）页面的"评论"占位在中部，"弹幕"输入在底部；
    //       selector 必须排除弹幕（placeholder/class 含"弹幕"/"barrage"/"danmu"）。
    const inputSelectors = [
      // 评论组件（video/note 通用，最优先）
      '.comment-input-inner-container [contenteditable="true"]',
      '.comment-input-inner-container [contenteditable]',
      '.commentInput-right-ct [contenteditable="true"]',
      '[class*="commentInput"] [contenteditable="true"]',
      '[class*="CommentInput"] [contenteditable]', '[class*="comment-input"] [contenteditable]',
      // 排除弹幕的 contenteditable / textarea
      'div[contenteditable="true"]:not([class*="barrage"]):not([class*="danmu"])',
      '[contenteditable="true"]:not([class*="barrage"]):not([class*="danmu"])',
      'textarea[placeholder*="留下你的精彩"]', 'textarea[placeholder*="评论"]',
      'textarea[placeholder*="说"]', 'textarea[placeholder*="回复"]',
      // 通用：排除弹幕的 textarea
      'textarea:not([class*="barrage"]):not([class*="danmu"]):not([placeholder*="弹幕"])',
      'div[class*="input"] textarea', 'div[class*="input"] [contenteditable]',
      '[class*="CommentInput"] textarea', '[class*="comment-input"] textarea',
      '[class*="comment"] textarea', '[class*="comment"] [contenteditable]',
      'textarea', // 最后兜底（弹幕场景下基本不会到这一条）
    ];

    let inputEl = null;
    let clickedPlaceholder = false;
    for (let i = 0; i < 4; i++) {
      inputEl = await findInputElement(page, inputSelectors);
      if (inputEl) break;

      // 找不到输入元素 → 主动点击评论占位 div，触发抖音渲染真实输入层
      // 注意：必须先 scrollIntoView 把它滚入视野，再点击（note 页面占位在中部）
      if (!clickedPlaceholder) {
        const clicked = await page.evaluate(() => {
          const container = document.querySelector('.comment-input-inner-container');
          if (!container) return false;
          // 1) 先把它滚到视野中心（避免 note 页面被滑出视野）
          container.scrollIntoView({ behavior: 'instant', block: 'center' });
          const r = container.getBoundingClientRect();
          if (r.width <= 20 || r.height <= 10) return false;
          // 2) JS 触发 click 事件（模拟用户点击占位区域）
          container.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          container.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
          container.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          return true;
        });
        if (clicked) {
          console.log(`[interactor] 已点击评论占位 div，等待输入层渲染...`);
          clickedPlaceholder = true;
          await browserService.sleep(2000);
        } else {
          // 评论占位本身就不存在 → 退出循环，避免死循环
          console.log(`[interactor] 未找到 .comment-input-inner-container，停止重试`);
          break;
        }
      }
      console.log(`[interactor] 输入框未就绪，等待重试 #${i + 1}`);
      await browserService.sleep(1500);
    }

    // 仍未找到标准输入元素 → 用占位 div + 键盘输入兜底
    if (!inputEl) {
      // 点击占位 div 并聚焦，然后直接用键盘输入（抖音输入框是可控的 div）
      const placeholderClicked = await page.evaluate(() => {
        const container = document.querySelector('.comment-input-inner-container');
        if (container) {
          container.scrollIntoView({ behavior: 'smooth', block: 'center' });
          container.click();
          // 尝试聚焦内部可聚焦元素
          const editable = container.querySelector('[contenteditable]') || container.querySelector('input, textarea');
          if (editable) { try { editable.focus(); } catch(e) {} }
          return true;
        }
        return false;
      });
      if (!placeholderClicked) {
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
        db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
          .run(userId, 'comment', videoUrl, '评论失败', 'failed', result.message);
        return result;
      }
      console.log(`[interactor] 使用占位 div 兜底输入（无标准输入元素）`);
      await browserService.sleep(800);
      // 聚焦后直接键盘输入（contenteditable div 聚焦后接收键盘事件）
      await page.keyboard.type(content, { delay: 60 });
      await browserService.sleep(800);
      // 提交（Enter 或发布按钮）
      const subBtn = await page.$('button[class*="submit"], button[class*="send"], button[class*="publish"], button:has-text("发布"), button:has-text("发送"), [class*="send-btn"]');
      if (subBtn) await subBtn.click({ delay: 200 });
      else await page.keyboard.press('Enter', { delay: 200 });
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
      db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, 'comment', videoUrl, `评论: ${content.substring(0, 50)}...`, 'success',
          JSON.stringify({ videoUrl, content: content.substring(0, 50), verified }));
      return result;
    }

    // 清空 + 输入（标准输入元素路径）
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
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, 'comment', videoUrl, `评论: ${content.substring(0, 50)}...`, 'success',
        JSON.stringify({ videoUrl, content: content.substring(0, 50), verified }));

  } catch (error) {
    result.message = `评论异常: ${error.message}`;
    try { await browserService.takeScreenshot('comment_error_' + Date.now()); } catch(e) {}
    console.error(`[interactor] ❌ 评论异常: ${error.message}`);
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, 'comment', videoUrl, '评论异常', 'failed', error.message);
  } finally {
    // 评论完成，关闭 Playwright 释放 userDataDir 给 Puppeteer 复用
    try { await browserService.closeBrowser(); } catch (e) { /* ignore */ }
  }
  return result;
}

/**
 * 回复某条评论
 */
async function replyToComment(videoUrl, content, commentId = null, userId = 1) {
  let result = { success: false, message: '' };
  let page = null;

  try {
    // 先关闭 Puppeteer 浏览器释放 userDataDir（与 Playwright 共享 chrome-user-data-puppeteer）
    try { await puppeteerBrowser.closeBrowser(); } catch (e) { /* ignore */ }
    // 关闭旧 Playwright 会话，下次 getMainPage 会用同一 userDataDir 重新创建
    await browserService.resetBrowser();
    await browserService.sleep(500);
    page = await browserService.getMainPage();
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
      db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, 'reply', videoUrl, '回复失败', 'failed', result.message);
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
      db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, 'reply', videoUrl, '回复失败', 'failed', result.message);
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
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, 'reply', videoUrl, `回复: ${content.substring(0, 50)}...`, 'success', JSON.stringify({ videoUrl, content }));

  } catch (error) {
    result.message = `回复异常: ${error.message}`;
    try { await browserService.takeScreenshot('reply_error'); } catch(e) {}
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, 'reply', videoUrl, '回复异常', 'failed', error.message);
  } finally {
    // 回复完成，关闭 Playwright 释放 userDataDir 给 Puppeteer 复用
    try { await browserService.closeBrowser(); } catch (e) { /* ignore */ }
  }
  return result;
}

/**
 * 批量对视频进行评论
 * @param {number} userId - 系统用户ID（数据隔离）
 */
async function batchComment(videos, content, userId = 1) {
  const results = [];
  for (const v of videos) {
    const videoUrl = v.video_url || `https://www.douyin.com/video/${v.video_id}`;
    const r = await commentOnVideo(videoUrl, content, userId);
    results.push({ video: v, result: r });
    await new Promise(r => setTimeout(r, browserService.randomDelay(5000, 10000)));
  }
  return results;
}

module.exports = { commentOnVideo, replyToComment, batchComment };
