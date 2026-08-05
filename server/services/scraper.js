const browserService = require('./browser');           // Playwright（与评论统一框架）
const puppeteerBrowser = require('./puppeteerBrowser'); // 仅用于关闭，释放共享 userDataDir
const db = require('../database');
const config = require('../config');

/**
 * 等待页面中任意一个选择器出现
 */
async function waitForAnySelector(page, selectors, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const sel of selectors) {
      try {
        const el = await page.$(sel);
        if (el) return sel;
      } catch (e) { /* continue */ }
    }
    await browserService.sleep(500);
  }
  return null;
}

/**
 * 检测是否出现验证码（覆盖抖音滑块/手机号/极验/验证条/验证页等）
 * 注意：不要用 innerText，在复杂页面中极慢！
 */
async function checkCaptcha(page) {
  try {
    // 0) URL 层面：抖音将用户重定向到独立验证页时，整页就是验证条
    //    （如 www.douyin.com/verify/*、/safe-verify/*、包含 captcha 路径等）
    const url = page.url();
    if (/\/(verify|safe-verify|captcha|secsdk|challenge|security)[/-]/i.test(url)) {
      return true;
    }

    return await page.evaluate(() => {
      // 1) 检查特定验证码容器（覆盖抖音、极验、Tcaptcha、网易易盾、字节 secsdk 等多种）
      const selectors = [
        '.geetest', '.geetest_holder', '.geetest_panel',
        '#captcha', '.captcha', '.verify-captcha', '.verify-slider',
        '[class*="captcha-container"]', '[class*="captcha-"]',
        '[class*="verify-"]', '[class*="slider"]', '[class*="puzzle"]',
        '[class*="secsdk"]', '[class*="Captcha"]', '[class*="CaptchaSlider"]',
        // 抖音特有的
        '#verify-bar', '.verify-bar', '.verify-mask', '[class*="douyin-verify"]',
        // 验证条（横条形态）
        '[class*="verifyBar"]', '[class*="verify-bar-"]', '[class*="verify-slider"]',
        '[class*="VerifyBar"]', '[class*="VerifySlider"]', '[class*="VerifyBarWrap"]',
        // 字节/抖音的安全验证 iframe
        'iframe[id*="secsdk"]', 'iframe[src*="secsdk"]', 'iframe[src*="verify"]',
        'iframe[src*="captcha"]', 'iframe[src*="geetest"]',
        // 极验/Tcaptcha iframe
        'iframe[src*="captcha"]', 'iframe[src*="geetest"]', 'iframe[src*="verify"]',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && (el.offsetParent !== null || el.offsetWidth > 0 || el.offsetHeight > 0)) return true;
      }

      // 2) 检测大尺寸 modal/dialog 弹窗（验证码通常是大弹窗）
      const modals = document.querySelectorAll('[class*="modal"], [class*="dialog"], [class*="Dialog"], [role="dialog"], [class*="Modal"]');
      for (const m of modals) {
        if (m.offsetParent === null) continue;
        const text = (m.textContent || '').substring(0, 500);
        if (/验证|captcha|滑块|手机号|拼图|点击此处|拖动/i.test(text)) return true;
      }

      // 3) 文字特征扫描（抖音各版本常见提示文字 + 一键登录弹窗 + 验证条）
      const allText = (document.body?.textContent || '').substring(0, 8000);
      if (/请完成下列验证后继续|滑块验证|手机号验证|图形验证|点击此处进行拼图验证|拖动滑块完成验证|向右拖动滑块|拖动滑块到最右边|安全验证|人机验证|开始验证|点击开始验证|风险验证|环境异常|操作过于频繁|请稍后再试|captcha|please verify|登录后即可搜索更多精彩视频|登录后即可搜索|一键登录/i.test(allText)) {
        return true;
      }
      return false;
    });
  } catch (e) { /* ignore */ }
  return false;
}

/**
 * 检测并自动点击抖音"一键登录"弹窗（搜索 API 触发的会话验证弹窗）
 * 用户已登录（cookies 有效）但抖音要求快速验证会话，点击弹窗里的"一键登录"按钮
 * @returns {boolean} 是否成功点击
 */
async function autoClickOneKeyLogin(page) {
  try {
    return await page.evaluate(() => {
      // 优先找文案为"一键登录"的按钮
      const btns = [...document.querySelectorAll('button, a, [role="button"], div[onclick]')];
      for (const b of btns) {
        const text = (b.textContent || '').trim();
        if (text === '一键登录' || text.includes('一键登录')) {
          b.click();
          return true;
        }
      }
      return false;
    });
  } catch (e) { return false; }
}

/**
 * 等待用户手动完成验证码（滑块/手机号/拼图/一键登录弹窗/验证条），最长等待 120 秒。
 * 检测到"一键登录"弹窗时先尝试自动点击；点击失败再等用户手动操作。
 * 验证条/验证页被识别时记录详细日志（用户可看到是哪种验证）。
 * 无验证码时立即返回 true；验证码通过返回 true；超时返回 false。
 */
async function waitCaptchaPass(page, keyword) {
  if (!(await checkCaptcha(page))) return true; // 无验证码，直接通过

  const verifyUrl = page.url();
  const isVerifyPage = /\/(verify|safe-verify|captcha|secsdk|challenge|security)[/-]/i.test(verifyUrl);
  console.log(`[scraper] ⚠️ 检测到${isVerifyPage ? '验证条页面（' + verifyUrl.substring(0, 80) + '）' : '验证弹窗（滑块/手机号/一键登录）'}，请在浏览器窗口中手动完成验证...`);
  try { await browserService.takeScreenshot(`verify_${keyword}`); } catch(e) {}

  const start = Date.now();
  let autoClicked = false;
  while (Date.now() - start < 120000) {
    await browserService.sleep(3000);

    // 第一次循环先尝试自动点击"一键登录"按钮
    if (!autoClicked) {
      const clicked = await autoClickOneKeyLogin(page);
      if (clicked) {
        console.log(`[scraper] 🔑 已自动点击"一键登录"按钮，等待抖音验证...`);
        autoClicked = true;
        await browserService.sleep(3000); // 给抖音一些时间处理验证请求
        continue;
      }
      autoClicked = true; // 即使失败也置位，避免重复尝试
    }

    if (!(await checkCaptcha(page))) {
      console.log(`[scraper] ✅ 验证已通过，继续抓取`);
      return true;
    }
  }
  console.log(`[scraper] ❌ 等待验证超时（120秒），本次跳过`);
  return false;
}

/**
 * 从卡片 DOM 提取展示信息（标题、作者、封面等）
 * 注：视频 ID 通过 API 请求获取，不在此处
 */
async function extractCardDisplayInfo(page) {
  try {
    return await page.evaluate(() => {
      const items = [];
      const cards = document.querySelectorAll('.search-result-card');
      cards.forEach((card, index) => {
        const text = card.textContent?.trim() || '';
        const lines = text.split('\n').map(s => s.trim()).filter(s => s.length > 5);
        const title = lines.sort((a, b) => b.length - a.length)[0] || text.substring(0, 100);
        const authorMatch = text.match(/@[\w\u4e00-\u9fa5]+/);
        const author = authorMatch ? authorMatch[0].replace('@', '') : '';

        // 提取封面（background-image 或 img）
        let coverUrl = '';
        const bgDiv = card.querySelector('[style*="background-image"]');
        if (bgDiv) {
          const match = bgDiv.getAttribute('style')?.match(/url\(["']?([^"')]+)["']?\)/);
          if (match) coverUrl = match[1];
        }
        if (!coverUrl) {
          const img = card.querySelector('img');
          if (img) coverUrl = img.src;
        }

        // 提取点赞数
        let likeCount = 0;
        const likeMatch = text.match(/([\d.]+)\s*(万|w)?/);
        if (likeMatch) {
          likeCount = parseFloat(likeMatch[1]);
          if (likeMatch[2]) likeCount *= 10000;
        }

        // 提取评论数
        let commentCount = 0;

        items.push({
          index,
          title: title.substring(0, 200),
          author,
          cover_url: coverUrl,
          like_count: Math.floor(likeCount),
          comment_count: commentCount,
          rawText: text.substring(0, 100),
        });
      });
      return items;
    });
  } catch (e) {
    console.log(`[scraper] 卡片信息提取失败: ${e.message}`);
    return [];
  }
}

/**
 * 按关键词在抖音搜索并抓取视频结果
 * 使用两种方式获取数据：
 * 1. 拦截网络 API 响应获取准确数据（主）
 * 2. 从 DOM 卡片提取展示信息（辅）
 */
async function searchAndScrape(keyword, options = {}) {
  const { sortType = 'general', maxResults = 20, userId = 1 } = options;

  // 阶段二：浏览器实例按用户隔离。先关闭 Puppeteer（兼容旧调用，释放旧目录锁），
  // 再用 Playwright 启动"当前用户"的实例（userId=1 沿用旧目录，登录态可复用）
  try { await puppeteerBrowser.closeBrowser(); } catch (e) { /* ignore */ }
  await browserService.resetBrowser(userId);
  await browserService.sleep(500);
  const page = await browserService.getMainPage(null, userId);
  const results = [];
  let keywordRecord = null;

  try {
    // ===== 前置检查：必须已登录抖音（否则搜索页会触发滑块/手机号验证码，抓不到数据）=====
    let loggedIn = false;
    try {
      // Playwright 用 context.cookies(urls) 显式传抖音域名取登录态（cookies 是 origin 隔离的）
      const cookies = await page.context().cookies([
        'https://www.douyin.com',
        'https://creator.douyin.com',
        'https://www.snssdk.com',
        'https://www.bytedance.com',
        'https://www.ixigua.com'
      ]);
      loggedIn = cookies.some(c =>
        c.name === 'sessionid' || c.name === 'passport_csrf_token' || c.name === 'uid_tt' ||
        c.name.startsWith('sessionid') || c.name === 'sid' || c.name === 'ttwid' ||
        (c.value && /(douyin|creator\.douyin|snssdk|bytedance|byteic|ixigua|amemv)/i.test(c.domain))
      );
    } catch(e) { /* ignore */ }
    if (!loggedIn) {
      console.warn(`[scraper] ⚠️ 未检测到抖音登录 cookies（需要 sessionid / passport_csrf_token / uid_tt）`);
      console.warn(`[scraper]    请在账号页点击「Puppeteer 浏览器登录 → 登录抖音」完成扫码后重试`);
      // 通过操作日志给前端留痕
      try {
        db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
          .run(userId, 'scrape', `关键词: ${keyword}`, '跳过抓取：未登录抖音', 'warning',
            '请在「多媒体账号管理」页面使用 Puppeteer 登录抖音后再抓取');
      } catch(e) {}
      return results;
    }
    // 获取或创建关键词记录（限定当前用户，实现关键词按用户隔离）
    keywordRecord = db.prepare('SELECT id FROM keywords WHERE user_id = ? AND keyword = ? ORDER BY id DESC').get(userId, keyword);
    if (!keywordRecord) {
      const info = db.prepare('INSERT INTO keywords (user_id, keyword, sort_type) VALUES (?, ?, ?)').run(userId, keyword, sortType);
      keywordRecord = { id: info.lastInsertRowid };
    }

    // 搜索 URL
    const searchUrl = `${config.douyin.searchUrl}${encodeURIComponent(keyword)}?type=${sortType}`;
    console.log(`[scraper] 正在搜索: ${keyword}`);

    // ========== 方式1：拦截搜索 API 响应获取视频数据 ==========
    const apiResults = [];
    let apiBatchCount = 0;
    const maxBatches = 3; // 最多捕获3批API响应

    // 监听搜索流 API（不限制次数，允许滚动后继续捕获）
    const responseHandler = async (response) => {
      const url = response.url();
      if (!url.includes('/general/search/stream')) return;

      apiBatchCount++;
      console.log(`[scraper] 捕获搜索 API #${apiBatchCount}: ${url.substring(0, 120)}`);
      try {
        const rawText = await response.text();

        // NDJSON: 可能包含多个 JSON 对象，全部解析
        let pos = 0;
        let totalParsed = 0;
        while (pos < rawText.length) {
          // 跳过空白和长度前缀
          const jsonStart = rawText.indexOf('{', pos);
          if (jsonStart === -1) break;

          // 找匹配的闭合 }
          let depth = 0, endIdx = -1;
          for (let i = jsonStart; i < rawText.length; i++) {
            if (rawText[i] === '{') depth++;
            else if (rawText[i] === '}') { depth--; if (depth === 0) { endIdx = i + 1; break; } }
          }
          if (endIdx === -1) break;

          const jsonStr = rawText.substring(jsonStart, endIdx);
          pos = endIdx;

          try {
            const json = JSON.parse(jsonStr);
            const items = json.data || [];
            const list = Array.isArray(items) ? items : [];
            totalParsed += list.length;

            list.forEach(item => {
              const aweme = item.aweme_info || item;
              const id = aweme.aweme_id || aweme.video_id || aweme.aid || aweme.item_id || '';
              if (!id || apiResults.find(r => r.id === id)) return;
              const authorInfo = aweme.author || aweme.user || {};
              const videoInfo = aweme.video || {};
              const stats = aweme.statistics || aweme.stats || {};
              const cover = videoInfo?.cover?.url_list?.[0] || videoInfo?.origin_cover?.url_list?.[0] || '';
              apiResults.push({
                id, title: aweme.desc || aweme.title || '',
                author: authorInfo.nickname || authorInfo.name || '',
                author_id: authorInfo.unique_id || authorInfo.uid || authorInfo.id || '',
                avatar: authorInfo.avatar_thumb?.url_list?.[0] || authorInfo.avatar?.url_list?.[0] || '',
                cover_url: cover,
                like_count: parseInt(stats.digg_count || stats.like_count || 0),
                comment_count: parseInt(stats.comment_count || 0),
                share_count: parseInt(stats.share_count || 0),
                collect_count: parseInt(stats.collect_count || 0),
                create_time: aweme.create_time || '',
              });
            });
          } catch (e) { /* 单个 JSON 解析跳过 */ }
        }
        console.log(`  -> 解析 ${totalParsed} 条`);
      } catch (e) {
        console.log(`  -> 顶层解析失败: ${e.message}`);
      }
    };

    page.on('response', responseHandler);

    // 导航前随机等待（模拟人类操作）
    await browserService.sleep(browserService.randomDelay(2000, 5000));

    // 导航到搜索页
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});

    // 等第一次 API 响应 + 渲染
    await browserService.sleep(3000);

    // === 关键：导航后立即检查验证码 ===
    // 验证码拦截时搜索 API 不会返回真实数据，必须先处理验证码再抓取。
    // 用户需在 Puppeteer 浏览器窗口中手动完成滑块/手机号验证。
    if (!(await waitCaptchaPass(page, keyword))) {
      page.off('response', responseHandler);
      return results;
    }

    // 若之前被验证码拦截，此时已通过 → 重新加载搜索页让真实数据返回
    if (apiResults.length === 0) {
      console.log(`[scraper] 验证码已通过，重新加载搜索页...`);
      await browserService.sleep(1000);
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await browserService.sleep(3000);
    }

    // 如果结果不足，滚动加载更多（模拟人类逐次滚动）
    if (apiResults.length < 5) {
      console.log(`[scraper] 首屏 ${apiResults.length} 条，滚动加载更多...`);
      for (let i = 0; i < 3; i++) {
        // 分 3-5 次小步滚动模拟人类操作，避免触发反爬验证
        const steps = 3 + Math.floor(Math.random() * 3);
        for (let s = 0; s < steps; s++) {
          await page.mouse.wheel(0, 200 + Math.floor(Math.random() * 400));
          await browserService.sleep(400 + Math.floor(Math.random() * 600));
        }
        await browserService.sleep(2000 + Math.floor(Math.random() * 2000));
        if (apiResults.length >= 10) break;
      }
      console.log(`[scraper] 滚动后共 ${apiResults.length} 条`);
    }

    // 保存 API 捕获的数据（多等一阵确保异步 handler 完成）
    await browserService.sleep(2000);
    console.log(`[scraper] 保存 ${apiResults.length} 条...`);
    if (apiResults.length > 0) {
      // 必须带 user_id（归属当前发起抓取的用户），否则 videos 落到默认 user_id=1，
      // 导致多用户下前端按当前用户查询不到（数据隔离 bug）
      const insertVideo = db.prepare(`
        INSERT OR IGNORE INTO videos (user_id, keyword_id, video_id, title, author, author_id, avatar, cover_url, like_count, comment_count, share_count, collect_count, video_url)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      let saved = 0;
      for (const apiItem of apiResults) {
        try {
          insertVideo.run(
            userId, keywordRecord.id, apiItem.id, apiItem.title, apiItem.author, apiItem.author_id, apiItem.avatar,
            apiItem.cover_url, apiItem.like_count, apiItem.comment_count, apiItem.share_count, apiItem.collect_count,
            `https://www.douyin.com/video/${apiItem.id}`
          );
          saved++;
        } catch(e) { /* dup or other */ }
      }
      console.log(`[scraper] 保存完成: ${saved} 条`);
    } else {
      console.log(`[scraper] 无 API 数据可保存`);
    }

    const found = await waitForAnySelector(page, ['.search-result-card', '#search-body-container'], 5000).catch(() => null);
    console.log(`[scraper] 搜索容器: ${found || 'none'}, API数据: ${apiResults.length} 条`);

    // 阶段1：滚动后若再次出现验证码，等待用户手动通过并重新加载
    console.log(`[scraper] 阶段1: 验证码检测...`);
    const captchaWasShown = await checkCaptcha(page);
    if (captchaWasShown) {
      if (await waitCaptchaPass(page, keyword)) {
        console.log(`[scraper] 验证码已通过，重新加载搜索页获取数据...`);
        await browserService.sleep(1000);
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await browserService.sleep(3000);
      }
    }

    // ========== 方式2：从 DOM 获取卡片展示信息 ==========
    console.log(`[scraper] 阶段2: 提取卡片信息...`);
    const cardDisplayInfo = await extractCardDisplayInfo(page);
    console.log(`[scraper] 卡片信息: ${cardDisplayInfo.length} 条`);

    // 如果还需要更多数据，尝试鼠标滚轮（逐次缓慢滚动模拟人类）
    if (apiResults.length < 5 || cardDisplayInfo.length < 5) {
      console.log(`[scraper] 阶段3: 滚动加载...`);
      for (let s = 0; s < 6; s++) {
        await page.mouse.wheel(0, 200 + Math.floor(Math.random() * 300));
        await browserService.sleep(500 + Math.floor(Math.random() * 800));
      }
      await browserService.sleep(2000);
    }

    // 合并两种来源的数据
    console.log(`[scraper] 阶段4: 合并数据...`);
    const mergedResults = [];

    if (apiResults.length > 0) {
      // 使用 API 数据 + 封面从卡片补充（API 封面可能过期）
      apiResults.slice(0, maxResults).forEach(apiItem => {
        const cardMatch = cardDisplayInfo.find(c =>
          c.author === apiItem.author || c.title.includes(apiItem.title.substring(0, 20))
        );
        mergedResults.push({
          video_id: apiItem.id,
          title: apiItem.title || cardMatch?.title || '',
          author: apiItem.author || cardMatch?.author || '',
          author_id: apiItem.author_id || '',
          avatar: apiItem.avatar || '',
          cover_url: cardMatch?.cover_url || apiItem.cover_url || '',
          like_count: apiItem.like_count || cardMatch?.like_count || 0,
          comment_count: apiItem.comment_count || 0,
          share_count: apiItem.share_count || 0,
          collect_count: apiItem.collect_count || 0,
          video_url: `https://www.douyin.com/video/${apiItem.id}`,
        });
      });
    }

    // 如果 API 数据不足且页面上有卡片，尝试点击补充
    if (mergedResults.length < 5 && cardDisplayInfo.length > 1) {
      // 只有卡片信息时（应急方案），从其他来源提取 ID
      console.log(`[scraper] 未获取到 API 数据，尝试从 script 标签和数据属性提取`);

      // 方式A：尝试从 script 标签中提取 JSON 数据
      try {
        const scriptData = await page.evaluate(() => {
          const allScripts = document.querySelectorAll('script:not([src])');
          const results = [];
          allScripts.forEach(s => {
            const text = s.textContent || '';
            // 查找包含 aweme_id 或视频 ID 的 JSON
            if ((text.includes('aweme_id') || text.includes('video_id') || text.includes('"id"')) && text.length > 200) {
              try {
                const obj = JSON.parse(text);
                results.push({ id: s.id, data: JSON.stringify(obj).substring(0, 300) });
              } catch (e) {
                // 可能是 JSON-LD 或部分 JSON
                if (text.includes('aweme_list') || text.includes('item_list')) {
                  results.push({ id: s.id, data: text.substring(0, 500) });
                }
              }
            }
          });
          return results;
        });
        console.log(`[scraper] 含 JSON 数据的 script 标签: ${scriptData.length}`);
        scriptData.forEach(s => console.log(`  id="${s.id}": ${s.data}`));
      } catch (e) { /* ignore */ }

      // 方式B：点击卡片抓取 URL（兜底方案）
      console.log(`[scraper] 尝试点击卡片获取视频链接...`);
      try {
        for (let i = 0; i < Math.min(cardDisplayInfo.length, 10); i++) {
          const cards = await page.$$('.search-result-card');
          if (!cards[i]) continue;

          const beforeUrl = page.url();
          const box = await cards[i].boundingBox();
          if (!box) continue;

          // 模拟点击卡片
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: 300 });
          await browserService.sleep(1500);

          // 检查 URL 是否变化
          const currentUrl = page.url();
          let m = currentUrl.match(/\/(video|note)\/(\d+)/);
          if (!m) { const mm = currentUrl.match(/modal_id=(\d+)/); if (mm) m = [null, null, mm[1]]; }

          if (m) {
            const videoId = m[2];
            mergedResults.push({
              video_id: videoId,
              title: cardDisplayInfo[i]?.title || '',
              author: cardDisplayInfo[i]?.author || '',
              author_id: '', avatar: '',
              cover_url: cardDisplayInfo[i]?.cover_url || '',
              like_count: cardDisplayInfo[i]?.like_count || 0,
              comment_count: 0, share_count: 0,
              video_url: currentUrl,
            });
            console.log(`[scraper] 卡片${i} -> 视频: ${videoId}`);

            // 按 Escape 关闭弹窗
            await browserService.sleep(browserService.randomDelay(500, 1200));
            await page.keyboard.press('Escape');
            await browserService.sleep(browserService.randomDelay(800, 1500));

            // 如果 URL 没恢复，使用 goBack
            if (page.url() === currentUrl) {
              await browserService.sleep(browserService.randomDelay(1500, 3000));
              await page.goBack().catch(() => page.goto(searchUrl)).catch(() => {});
              await browserService.sleep(browserService.randomDelay(1500, 3000));
            }
          } else {
            // 尝试点击卡片内的图片区域
            const imgArea = await cards[i].$('[class*="videoImage"], img, [style*="background"]');
            if (imgArea) {
              const ib = await imgArea.boundingBox();
              if (ib) {
                await page.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2, { delay: 300 });
                await browserService.sleep(1500);
                const url2 = page.url();
                const m2 = url2.match(/\/(video|note)\/(\d+)/);
                if (m2) {
                  mergedResults.push({
                    video_id: m2[2], title: cardDisplayInfo[i]?.title || '',
                    author: cardDisplayInfo[i]?.author || '', author_id: '', avatar: '',
                    cover_url: cardDisplayInfo[i]?.cover_url || '',
                    like_count: cardDisplayInfo[i]?.like_count || 0, comment_count: 0, share_count: 0, collect_count: 0,
                    video_url: url2,
                  });
                  console.log(`[scraper] 图片点击 -> 视频: ${m2[2]}`);
                  await page.goBack().catch(() => page.goto(searchUrl)).catch(() => {});
                  await browserService.sleep(2000);
                  continue;
                }
              }
            }
            console.log(`[scraper] 卡片${i}点击后无导航 (URL: ${currentUrl.substring(0, 80)})`);

            if (currentUrl !== beforeUrl) {
              await browserService.sleep(browserService.randomDelay(1000, 2000));
              await page.goBack().catch(() => page.goto(searchUrl)).catch(() => {});
              await browserService.sleep(browserService.randomDelay(1500, 3000));
            }
          }
        }
      } catch (e) {
        console.log(`[scraper] 卡片点击提取失败: ${e.message}`);
      }
    }

    console.log(`[scraper] 关键词 "${keyword}" 提取到 ${mergedResults.length} 个视频`);

    // 清理事件监听
    // 清理事件监听（忽略错误）
    try { page.off('response', responseHandler); } catch(e) {}

    // 保存到数据库（归属当前用户）
    const insertVideo = db.prepare(`
      INSERT OR IGNORE INTO videos (user_id, keyword_id, video_id, title, author, author_id, avatar, cover_url, like_count, comment_count, share_count, collect_count, video_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const v of mergedResults) {
      insertVideo.run(
        userId, keywordRecord.id, v.video_id, v.title, v.author, v.author_id, v.avatar,
        v.cover_url, v.like_count, v.comment_count, v.share_count, v.collect_count, v.video_url
      );
      results.push(v);
    }

    // 记录日志（归属当前用户）
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, 'scrape', `关键词: ${keyword}`, `抓取到 ${results.length} 个视频`, results.length > 0 ? 'success' : 'success',
        JSON.stringify({ keyword, count: results.length }));

  } catch (error) {
    try { await browserService.takeScreenshot(`scrape_error_${keyword}`); } catch (e) { /* ignore */ }
    db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run(userId, 'scrape', `关键词: ${keyword}`, '抓取失败', 'failed', error.message);
    throw error;
  }

  return results;
}

/**
 * 批量抓取多个关键词
 * @param {string[]} keywords - 关键词列表
 * @param {number} userId - 系统用户ID（数据隔离）
 */
async function batchScrape(keywords, userId = 1) {
  const allResults = [];
  for (const kw of keywords) {
    try {
      const results = await searchAndScrape(kw, { userId });
      allResults.push({ keyword: kw, results, status: 'success' });
    } catch (error) {
      allResults.push({ keyword: kw, results: [], status: 'failed', error: error.message });
    }
    await new Promise(r => setTimeout(r, browserService.randomDelay(5000, 12000)));
  }
  return allResults;
}

module.exports = {
  searchAndScrape,
  batchScrape,
};
