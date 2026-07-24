const browserService = require('./browser');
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
 * 检测是否出现验证码（只检测确认可见的验证码）
 * 注意：不要用 innerText，在复杂页面中极慢！
 */
async function checkCaptcha(page) {
  try {
    // 方式1：检查特定验证码容器是否存在且可见
    const hasCaptchaEl = await page.evaluate(() => {
      for (const sel of ['.geetest', '.captcha', '.verify-captcha', '#captcha', '[class*="captcha-container"]']) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) return true;
      }
      return false;
    });
    if (hasCaptchaEl) return true;

    // 方式2：用 textContent 快速扫一遍（比 innerText 快很多）
    const hasCaptchaText = await page.evaluate(() => {
      const allText = document.body?.textContent || '';
      return allText.includes('请完成下列验证后继续');
    });
    if (hasCaptchaText) return true;

  } catch (e) { /* ignore */ }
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
  const { sortType = 'general', maxResults = 20 } = options;

  const page = await browserService.getMainPage();
  const results = [];
  let keywordRecord = null;

  try {
    // 获取或创建关键词记录
    // 按 id DESC 取最新一条记录（避免重复关键词导致取到旧 ID）
    keywordRecord = db.prepare('SELECT id FROM keywords WHERE keyword = ? ORDER BY id DESC').get(keyword);
    if (!keywordRecord) {
      const info = db.prepare('INSERT INTO keywords (keyword, sort_type) VALUES (?, ?)').run(keyword, sortType);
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
              const id = aweme.aweme_id || aweme.video_id || '';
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

    // 导航到搜索页
    await page.goto(searchUrl, { waitUntil: 'networkidle2', timeout: 60000 });

    // 等第一次 API 响应 + 渲染
    await browserService.sleep(3000);

    // 如果结果不足，滚动加载更多
    if (apiResults.length < 5) {
      console.log(`[scraper] 首屏 ${apiResults.length} 条，滚动加载更多...`);
      for (let i = 0; i < 3; i++) {
        await page.mouse.wheel({ deltaY: 1200 });
        await browserService.sleep(3000);
        if (apiResults.length >= 10) break;
      }
      console.log(`[scraper] 滚动后共 ${apiResults.length} 条`);
    }

    const found = await waitForAnySelector(page, ['.search-result-card', '#search-body-container'], 5000);
    console.log(`[scraper] 搜索容器: ${found || 'none'}, API数据: ${apiResults.length} 条`);

    // 检测验证码
    console.log(`[scraper] 阶段1: 验证码检测...`);
    if (await checkCaptcha(page)) {
      console.log(`[scraper] 检测到验证码，请在浏览器窗口中手动完成`);
      await browserService.takeScreenshot(`captcha_${keyword}`);
      const captchaStart = Date.now();
      while (Date.now() - captchaStart < 120000) {
        await browserService.sleep(3000);
        if (!(await checkCaptcha(page))) { console.log(`[scraper] 验证码已通过`); break; }
      }
    }

    // ========== 方式2：从 DOM 获取卡片展示信息 ==========
    console.log(`[scraper] 阶段2: 提取卡片信息...`);
    const cardDisplayInfo = await extractCardDisplayInfo(page);
    console.log(`[scraper] 卡片信息: ${cardDisplayInfo.length} 条`);

    // 如果还需要更多数据，尝试鼠标滚轮
    if (apiResults.length < 5 || cardDisplayInfo.length < 5) {
      console.log(`[scraper] 阶段3: 滚动加载...`);
      await page.mouse.wheel({ deltaY: 800 });
      await browserService.sleep(2000);
      await page.mouse.wheel({ deltaY: 800 });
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

            // 按 Escape 关闭弹窗，比 goBack 快
            await page.keyboard.press('Escape');
            await browserService.sleep(1000);

            // 如果 URL 没恢复，使用 goBack
            if (page.url() === currentUrl) {
              await page.goBack().catch(() => page.goto(searchUrl)).catch(() => {});
              await browserService.sleep(1500);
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

            // 确保回到搜索页
            if (currentUrl !== beforeUrl) {
              await page.goBack().catch(() => page.goto(searchUrl)).catch(() => {});
              await browserService.sleep(2000);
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

    // 保存到数据库
    const insertVideo = db.prepare(`
      INSERT OR IGNORE INTO videos (keyword_id, video_id, title, author, author_id, avatar, cover_url, like_count, comment_count, share_count, collect_count, video_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const v of mergedResults) {
      insertVideo.run(
        keywordRecord.id, v.video_id, v.title, v.author, v.author_id, v.avatar,
        v.cover_url, v.like_count, v.comment_count, v.share_count, v.collect_count, v.video_url
      );
      results.push(v);
    }

    // 记录日志
    db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run('scrape', `关键词: ${keyword}`, `抓取到 ${results.length} 个视频`, results.length > 0 ? 'success' : 'success',
        JSON.stringify({ keyword, count: results.length }));

  } catch (error) {
    try { await browserService.takeScreenshot(`scrape_error_${keyword}`); } catch (e) { /* ignore */ }
    db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run('scrape', `关键词: ${keyword}`, '抓取失败', 'failed', error.message);
    throw error;
  }

  return results;
}

/**
 * 批量抓取多个关键词
 */
async function batchScrape(keywords) {
  const allResults = [];
  for (const kw of keywords) {
    try {
      const results = await searchAndScrape(kw);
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
