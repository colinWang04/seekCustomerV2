const browserService = require('./browser');
const db = require('../database');
const config = require('../config');

/**
 * 小红书通用爬取工具
 */

// 提取用户昵称的通用函数（兼容多种字段名）
const getNickname = (user) => {
  if (!user) return '';
  return user.nickname || user.nick_name || user.name || user.user_name || user.nickName || '';
};

// 提取用户ID
const getUserId = (user) => {
  if (!user) return '';
  return user.user_id || user.id || user.uid || '';
};

// 过滤占位图/默认图/表情包
const PLACEHOLDER_PATTERNS = [
  /image.a307e9c88a/i, /image\.a[0-9a-f]{8,}\./i,    // 默认占位图
  /\/emoji\//i, /\bemoticon/i, /\bsticker/i,        // 表情
  /default[-_]?(image|img|pic|cover)/i,                // 默认封面
  /placeholder/i, /loading\.(gif|png|webp)/i,            // 加载占位
  /\/icon[s]?\//i, /favicon/i,                        // 图标
  /1x1\.|pixel\.gif/i,                                  // 追踪像素
  /wechat[-_]?pay/i, /qr[-_]?code/i,                    // 二维码
];

const isPlaceholderImage = (url) => {
  if (!url || typeof url !== 'string') return true;
  for (const p of PLACEHOLDER_PATTERNS) if (p.test(url)) return true;
  return false;
};

/**
 * 解析 NDJSON 响应
 */
function parseNDJson(text) {
  const results = [];
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf('{', pos);
    if (start === -1) break;
    let depth = 0, end = -1;
    for (let i = start; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end === -1) break;
    try {
      results.push(JSON.parse(text.substring(start, end)));
      pos = end;
    } catch (e) { pos = end; }
  }
  return results;
}

/**
 * 提取帖子列表数据
 */
function extractPostsFromSearch(json) {
  const posts = [];
  // 调试：打印实际 JSON 结构
  console.log(`[xhs] JSON keys: ${Object.keys(json).join(', ')}`);
  console.log(`[xhs] code=${json.code}, success=${json.success}`);
  if (json.data) console.log(`[xhs] data keys: ${Object.keys(json.data).join(', ')}`);
    if (json.data?.items) {
      console.log(`[xhs] items 数量: ${json.data.items.length}, 第一个 keys: ${Object.keys(json.data.items[0] || {}).join(', ')}`);
      const firstCard = json.data.items[0]?.note_card || {};
      console.log(`[xhs] note_card keys: ${Object.keys(firstCard).join(', ')}`);
      if (firstCard.interact_info) console.log(`[xhs] interact_info: ${JSON.stringify(firstCard.interact_info).substring(0, 200)}`);
      if (firstCard.image_list) {
        console.log(`[xhs] image_list 数量: ${firstCard.image_list.length}`);
        console.log(`[xhs] 第一个图片对象keys: ${Object.keys(firstCard.image_list[0] || {}).join(', ')}`);
        console.log(`[xhs] 第一个图片: ${JSON.stringify(firstCard.image_list[0]).substring(0, 200)}`);
      }
      if (firstCard.user) console.log(`[xhs] user: ${JSON.stringify(firstCard.user).substring(0, 200)}`);
    }

  const items = json.data?.items || json.data?.notes || json.items || json.notes || [];
  items.forEach(item => {
    const note = item.note_card || item;
    const id = note.note_id || item.id || '';
    if (!id || posts.find(p => p.post_id === id)) return;
    const user = note.user || note.author || {};
    const interact = note.interact_info || note.statistics || {};
    const imageList = (note.image_list || note.images || []).slice(0, 20);

    // 提取图片URL（兼容多种格式，过滤占位图，取最大尺寸原图）
    const extractImageUrl = (img) => {
      let url = '';
      if (typeof img === 'string') {
        url = img;
      } else if (img.url) {
        url = img.url;
      } else if (img.info_list && img.info_list.length > 0) {
        // info_list 是从小到大排序，最后一个是原图（最大尺寸）
        // 优先取最大尺寸的；如果含 image_scene="WB_PRV" 是预览图，跳过
        const candidates = img.info_list
          .filter(s => s.url && s.image_scene !== 'WB_PRV')  // 跳过预览图
          .sort((a, b) => (b.width || 0) - (a.width || 0));
        url = candidates[0]?.url || img.info_list[img.info_list.length - 1].url;
      } else {
        url = img.original || img.large || img.thumb || img.src || '';
      }
      return isPlaceholderImage(url) ? '' : url;
    };

    posts.push({
      post_id: id,
      title: note.display_title || note.title || '',
      desc: note.desc || note.description || note.text || '',
      author: user.nickname || user.name || user.nick_name || '',
      author_id: user.user_id || user.id || '',
      avatar: user.avatar || user.avatar_url || '',
      like_count: parseInt(interact.liked_count || interact.like_count || 0),
      collect_count: parseInt(interact.collected_count || interact.collect_count || 0),
      comment_count: parseInt(interact.comment_count || 0),
      share_count: parseInt(interact.share_count || 0),
      follower_count: parseInt(user.followers || user.follower_count || 0),
      images: JSON.stringify(imageList.map(extractImageUrl).filter(Boolean)),
      video_url: note.video?.url || note.video_url || '',
      post_url: `https://www.xiaohongshu.com/explore/${id}`,
      xsec_token: item.xsec_token || '',
      tags: '[]',
    });
  });
  return posts;
}

/**
 * 提取帖子详情（包括作者信息）
 */
function extractPostDetail(json) {
  const posts = [];
  const extractImgUrl = (img) => {
    let url = '';
    if (typeof img === 'string') {
      url = img;
    } else if (img.url) {
      url = img.url;
    } else if (img.info_list && img.info_list.length > 0) {
      // 优先取最大尺寸原图，跳过预览图
      const candidates = img.info_list
        .filter(s => s.url && s.image_scene !== 'WB_PRV')
        .sort((a, b) => (b.width || 0) - (a.width || 0));
      url = candidates[0]?.url || img.info_list[img.info_list.length - 1].url;
    } else {
      url = img.original || img.large || img.thumb || img.src || '';
    }
    return isPlaceholderImage(url) ? '' : url;
  };
  const items = json.data?.items || json.items || [];
  items.forEach(item => {
    const note = item.note_card || item;
    const id = note.note_id || item.id || '';
    if (!id) return;
    const user = note.user || note.author || {};
    const interact = note.interact_info || note.statistics || {};
    const imageList = (note.image_list || note.images || []).slice(0, 20);
    posts.push({
      post_id: id,
      title: note.display_title || note.title || '',
      desc: note.desc || note.description || note.text || '',
      author: user.nickname || user.nick_name || '',
      author_id: user.user_id || '',
      avatar: user.avatar || '',
      like_count: parseInt(interact.liked_count || 0),
      collect_count: parseInt(interact.collected_count || 0),
      comment_count: parseInt(interact.comment_count || 0),
      share_count: parseInt(interact.share_count || 0),
      follower_count: parseInt(user.followers || 0),
      images: JSON.stringify(imageList.map(extractImgUrl).filter(Boolean)),
      video_url: note.video?.url || '',
      post_url: `https://www.xiaohongshu.com/explore/${id}`,
      tags: '[]',
    });
  });
  return posts;
}

/**
 * 提取评论数据
 */
function extractComments(json) {
  const comments = [];
  const list = json.data?.comments || json.comments || json.data?.items || [];
  list.forEach(item => {
    const c = item.comment || item;
    const id = c.id || c.comment_id || c.cid || '';
    if (!id || comments.find(x => x.comment_id === id)) return;
    const user = c.user_info || c.user || c.author || {};
    comments.push({
      comment_id: id,
      author: user.nickname || user.name || '',
      author_id: user.user_id || user.id || '',
      avatar: user.avatar || '',
      content: c.content || c.text || c.desc || '',
      like_count: parseInt(c.like_count || c.digg_count || 0),
    });
  });
  return comments;
}

/**
 * 小红书登录
 */
async function xhsLogin() {
  console.log('[xhs] 开始登录流程...');
  const page = await browserService.getMainPage();

  // 直接打开首页 — 不清理 cookies（让 userDataDir 像真浏览器一样自然保留登录态）
  try {
    await page.goto('https://www.xiaohongshu.com', { waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
  } catch(e) {}
  await browserService.sleep(3000);

  const curUrl = page.url();
  console.log('[xhs] 首页 URL:', curUrl.substring(0, 80));

  // 检查登录态（DOM + cookies 双重验证，防止 zombie session）
  const domLoggedIn = await page.evaluate(() => {
    return !!(document.querySelector('img[class*="avatar"], [class*="UserAvatar"] img, [class*="nickname"]'));
  }).catch(() => false);
  const cookies = await page.context().cookies();
  const hasRealSession = cookies.some(c =>
    (c.name === 'web_session' || c.name.includes('galaxy.creator') || c.name === 'gal_session') && c.value
  );
  console.log('[xhs] DOM登录:', domLoggedIn, '| 有效session:', hasRealSession);

  if (domLoggedIn && hasRealSession) {
    // 真正已登录 → 采集并保存
    console.log('[xhs] 浏览器已有有效登录态，直接采集');
    await captureAndSaveSession(page);
    return { url: curUrl, loggedIn: true, message: '小红书已登录' };
  }

  if (domLoggedIn && !hasRealSession) {
    // zombie session：页面看起来已登录但 cookie 无效 → 清除残留打开登录页
    console.log('[xhs] zombie session，清除残留 cookies');
    try {
      const client = await page.context().newCDPSession();
      const all = await client.send('Network.getAllCookies');
      for (const c of all.cookies) {
        if (c.domain.includes('xiaohongshu.com')) {
          await client.send('Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path || '/' });
        }
      }
    } catch(e) {}
  }

  // 未登录（或 zombie 已清除）→ 打开登录页
  console.log('[xhs] 导航到登录页');
  try {
    await page.goto(config.xiaohongshu.loginUrl, { waitUntil: 'networkidle2', timeout: 30000 });
  } catch(e) {
    try { await page.goto(config.xiaohongshu.loginUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }); } catch(e2) {}
  }
  await browserService.sleep(2000);
  return { url: page.url(), message: '请在浏览器中完成小红书扫码/手机号登录' };
}

/** 采集当前会话 cookies + localStorage + 指纹并保存到 DB */
async function captureAndSaveSession(page) {
  const cookies = await page.context().cookies();
  const nickname = await page.evaluate(() => {
    const el = document.querySelector('[class*="nickname"], [class*="name"], [class*="user"]');
    return el ? el.textContent.trim() : '小红书用户';
  }).catch(() => '小红书用户');

  let lsData = {};
  try {
    lsData = await page.evaluate(() => {
      const d = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        try { d[k] = localStorage.getItem(k); } catch(e) {}
      }
      return d;
    });
  } catch(e) {}

  // 采集浏览器指纹（a1 cookie 绑定，重启后保持一致）
  let fpStr = null;
  try {
    const fp = require('./fingerprint');
    const fpData = await fp.collectFingerprint(page);
    fpStr = JSON.stringify(fpData);
    browserService.setActiveFingerprint(fpData);
    console.log('[xhs] 指纹已采集: canvas_seed=' + fpData.canvas.seed);
  } catch(e) { console.warn('[xhs] 指纹采集失败:', e.message); }

  const existing = db.prepare('SELECT id FROM xhs_accounts LIMIT 1').get();
  const sql = existing
    ? "UPDATE xhs_accounts SET nickname=?, cookies=?, local_storage=?, last_url=?, fingerprint=?, status=?, updated_at=datetime('now','localtime') WHERE id=?"
    : "INSERT INTO xhs_accounts (nickname, cookies, local_storage, last_url, fingerprint, status) VALUES (?,?,?,?,?,?)";
  db.prepare(sql).run(
    nickname,
    JSON.stringify(cookies),
    JSON.stringify(lsData),
    page.url(),
    fpStr,
    'online',
    ...(existing ? [existing.id] : [])
  );
  console.log(`[xhs] 会话已保存: ${nickname}, cookies=${cookies.length}个, ls=${Object.keys(lsData).length}项, fp=${fpStr?'✓':'✗'}`);
}

/**
 * 检查小红书登录状态
 */
async function xhsCheckLogin() {
  const page = await browserService.getMainPage();
  const cookies = await page.context().cookies();
  // a1 是设备指纹，不算登录凭证
  const hasSession = cookies.some(c =>
    (c.name === 'web_session' || c.name.includes('galaxy.creator') || c.name === 'gal_session') && c.value
  );
  if (hasSession) {
    await captureAndSaveSession(page);
    db.prepare('INSERT INTO operation_logs (type, target, content, status) VALUES (?, ?, ?, ?)')
      .run('login', '小红书', '登录成功', 'success');
    return { loggedIn: true, nickname: '小红书用户' };
  }
  return { loggedIn: false };
}

/**
 * 按关键词搜索小红书帖子
 */
async function searchPosts(keyword, maxResults = 20) {
  const page = await browserService.getMainPage();
  const allPosts = [];

  const searchUrl = `${config.xiaohongshu.searchUrl}${encodeURIComponent(keyword)}`;
  console.log(`[xhs] 搜索关键词: ${keyword}`);

  // 注入脚本拦截 fetch + XHR，在页面 JS 之前捕获 API 响应
  await page.evaluateOnNewDocument(() => {
    window.__xhs_api_data = [];

    // 拦截 fetch
    const origFetch = window.fetch;
    window.fetch = function(...args) {
      return origFetch.apply(this, args).then(async resp => {
        if (resp.url && resp.url.includes('xiaohongshu.com/api/')) {
          try {
            const clone = resp.clone();
            const text = await clone.text();
            window.__xhs_api_data.push({ url: resp.url, data: text });
          } catch(e) { /* ignore */ }
        }
        return resp;
      });
    };

    // 拦截 XHR
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url) {
      this._xhrUrl = url;
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function(...args) {
      this.addEventListener('load', function() {
        if (this._xhrUrl && this._xhrUrl.includes('xiaohongshu.com/api/')) {
          window.__xhs_api_data.push({ url: this._xhrUrl, data: this.responseText });
        }
      });
      return origSend.apply(this, args);
    };
  });

  await page.goto(searchUrl, { waitUntil: 'networkidle2', timeout: 60000 });
  await browserService.sleep(2000);

  // 从页面读取捕获的 API 数据
  const captured = await page.evaluate(() => window.__xhs_api_data || []);
  for (const item of captured) {
    const jsons = parseNDJson(item.data);
    for (const json of jsons) {
      const posts = extractPostsFromSearch(json);
      posts.forEach(p => { if (!allPosts.find(x => x.post_id === p.post_id)) allPosts.push(p); });
    }
  }
  if (captured.length > 0) console.log(`[xhs] API捕获 ${captured.length} 个请求, ${allPosts.length} 条帖子`);

  // 方式1: 从 script 标签中提取 JSON 数据（只提取有 note_card 的，避免提取用户头像）
  console.log(`[xhs] 尝试 Script 数据提取...`);
  try {
    const scriptPosts = await page.evaluate(() => {
      const items = [];
      const scripts = document.querySelectorAll('script[type="application/json"], script#__NEXT_DATA__');
      scripts.forEach(s => {
        try {
          const json = JSON.parse(s.textContent || '{}');
          const extract = (obj) => {
            if (!obj || typeof obj !== 'object') return;
            if (Array.isArray(obj)) { obj.forEach(extract); return; }
            // 只提取有 note_card 或 display_title 的对象（排除用户/评论等）
            if ((obj.note_id || obj.note_card) && obj.display_title) {
              const id = obj.note_id || '';
              if (!id || items.find(i => i.post_id === id)) return;
              const nc = obj.note_card || obj;
              const user = nc.user || obj.user || {};
              const interact = nc.interact_info || obj.interact_info || {};
              items.push({
                post_id: id,
                title: nc.display_title || obj.display_title || '',
                desc: nc.desc || obj.desc || '',
                author: user.nickname || user.nick_name || '',
                author_id: user.user_id || '',
                avatar: user.avatar || '',
                like_count: parseInt(interact.liked_count || 0),
                collect_count: parseInt(interact.collected_count || 0),
                comment_count: parseInt(interact.comment_count || 0),
                share_count: parseInt(interact.share_count || 0),
                follower_count: parseInt(user.followers || 0),
                images: JSON.stringify((nc.image_list || obj.image_list || []).slice(0, 20).map(i => i.url || i.info_list?.[0]?.url || i)),
                video_url: nc.video?.url || '',
                post_url: `https://www.xiaohongshu.com/explore/${id}`,
                tags: '[]',
              });
              return; // 不递归搜索 note_card 内部
            }
            // 递归搜索子对象
            for (const key of Object.keys(obj)) {
              if (typeof obj[key] === 'object') extract(obj[key]);
            }
          };
          extract(json);
        } catch(e) { /* ignore */ }
      });
      return items;
    });
    scriptPosts.forEach(p => { if (!allPosts.find(x => x.post_id === p.post_id)) allPosts.push(p); });
    if (scriptPosts.length > 0) console.log(`[xhs] Script提取到 ${scriptPosts.length} 条`);
  } catch (e) { console.log(`[xhs] Script提取失败: ${e.message}`); }

  // 方式2: DOM 提取（增强版）
  if (allPosts.length === 0) {
    console.log(`[xhs] 尝试 DOM 提取...`);
    try {
      const domPosts = await page.evaluate(() => {
        const items = [];
        const links = document.querySelectorAll('a[href*="/explore/"]');
        const seen = new Set();
        links.forEach(a => {
          const id = a.href.match(/explore\/([a-f0-9]+)/)?.[1];
          if (!id || seen.has(id)) return;
          seen.add(id);
          let card = a;
          for (let i = 0; i < 6 && card.parentElement; i++) { card = card.parentElement; if (card.textContent.trim().length > 30) break; }
          const text = card.textContent?.trim() || '';
          const imgs = card.querySelectorAll('img');
          const title = (card.querySelector('[class*="title"], [class*="note"], h3')?.textContent?.trim()
            || text.split('\n').map(s=>s.trim()).filter(s=>s.length > 8).sort((a,b)=>b.length-a.length)[0] || '').substring(0, 100);
          const authorEl = card.querySelector('[class*="user"], [class*="author"], [class*="name"]');
          const author = authorEl?.textContent?.trim() || text.match(/^@?([\u4e00-\u9fa5\w]+)/)?.[1] || '';
          let likes = 0;
          const likeMatch = text.match(/(\d+\.?\d*)\s*(万|w)?\s*赞/) || text.match(/(\d+\.?\d*)\s*(万|w)?/);
          if (likeMatch) { likes = parseFloat(likeMatch[1]); if (likeMatch[2]) likes *= 10000; }
          items.push({
            post_id: id, title, desc: text.substring(0, 200), author, author_id: '',
            avatar: Array.from(imgs).find(i => i.width > 50 && i.width < 200)?.src || imgs[0]?.src || '',
            like_count: Math.floor(likes), collect_count: 0, comment_count: 0, share_count: 0, follower_count: 0,
            images: JSON.stringify(Array.from(imgs).map(i => i.src).slice(0, 5)),
            video_url: '', post_url: `https://www.xiaohongshu.com/explore/${id}`, tags: '[]',
          });
        });
        return items;
      });
      domPosts.forEach(p => { if (!allPosts.find(x => x.post_id === p.post_id)) allPosts.push(p); });
      console.log(`[xhs] DOM提取到 ${domPosts.length} 条`);
    } catch (e) { console.log(`[xhs] DOM提取失败: ${e.message}`); }
  }

  await browserService.sleep(2000);

  console.log(`[xhs] 搜索 "${keyword}" 共 ${allPosts.length} 条`);

  // 调试：没抓到数据时截图
  if (allPosts.length === 0) {
    try {
      await browserService.takeScreenshot(`xhs_search_${keyword}`);
      const pageInfo = await page.evaluate(() => ({
        title: document.title,
        url: location.href,
        bodyLen: document.body?.innerHTML?.length || 0,
        apiCalls: Array.from(document.querySelectorAll('script')).length,
      }));
      console.log(`[xhs] 页面标题: ${pageInfo.title}`);
      console.log(`[xhs] 页面URL: ${pageInfo.url}`);
      console.log(`[xhs] 页面大小: ${pageInfo.bodyLen}`);
    } catch(e) { console.log(`[xhs] 截图失败: ${e.message}`); }
  }

  console.log(`[xhs] 开始保存到数据库...`);
  const insertPost = db.prepare(`
    INSERT INTO xhs_posts (post_id, keyword, title, desc, author, author_id, avatar,
      like_count, collect_count, comment_count, share_count, follower_count, xsec_token, images, video_url, post_url, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(post_id) DO UPDATE SET
      title=COALESCE(NULLIF(EXCLUDED.title,''), title),
      desc=COALESCE(NULLIF(EXCLUDED.desc,''), desc),
      author=COALESCE(NULLIF(EXCLUDED.author,''), author),
      author_id=COALESCE(NULLIF(EXCLUDED.author_id,''), author_id),
      avatar=COALESCE(NULLIF(EXCLUDED.avatar,''), avatar),
      like_count=MAX(EXCLUDED.like_count, like_count),
      collect_count=MAX(EXCLUDED.collect_count, collect_count),
      comment_count=MAX(EXCLUDED.comment_count, comment_count),
      xsec_token=COALESCE(NULLIF(EXCLUDED.xsec_token,''), xsec_token)
  `);
  let saved = 0;
  const toSave = allPosts.slice(0, maxResults).filter(p => p.title && p.title.trim() && p.author && p.author.trim());
  console.log(`[xhs] 准备保存 ${toSave.length} 条（过滤掉${allPosts.length - toSave.length}条空数据）`);
  for (let i = 0; i < toSave.length; i++) {
    const p = toSave[i];
    console.log(`[xhs] 保存 #${i}: post_id=${p.post_id}, author=${p.author}, like=${p.like_count}`);
    try {
      const info = insertPost.run(p.post_id, keyword, p.title, p.desc, p.author, p.author_id, p.avatar,
        p.like_count, p.collect_count, p.comment_count, p.share_count, p.follower_count,
        p.xsec_token || '', p.images, p.video_url, p.post_url, p.tags);
      if (info.changes > 0) saved++;
    } catch (e) { console.log(`[xhs] 保存 #${i} 失败: ${e.message}`); }
  }
  console.log(`[xhs] 保存完成: ${saved} 条`);

  db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
    .run('scrape', `小红书: ${keyword}`, `保存 ${saved} 条帖子`, 'success', JSON.stringify({ keyword, count: saved }));
  console.log(`[xhs] 日志写入完成`);

  return allPosts.slice(0, maxResults);
}

/**
 * 获取帖子详情（包括完整图文、描述等）
 * 在浏览器中通过 fetch 直接调用小红书 API 获取
 */
async function fetchPostDetail(postId) {
  const page = await browserService.getMainPage();
  const existing = db.prepare('SELECT xsec_token FROM xhs_posts WHERE post_id = ?').get(postId);
  const xsecToken = existing?.xsec_token || '';
  const postUrl = xsecToken
    ? `https://www.xiaohongshu.com/explore/${postId}?xsec_token=${xsecToken}`
    : `https://www.xiaohongshu.com/explore/${postId}`;

  // 注入拦截器（同时拦截 fetch 和 XHR，记录所有 API 调用）
  await page.evaluateOnNewDocument(() => {
    window.__xhs_api_log = [];

    const logApi = (url, data) => {
      window.__xhs_api_log.push({ url: url.substring(0, 120), dataLen: (data || '').length, time: Date.now() });
      if (url.includes('/api/sns/web/v1/feed') || url.includes('/api/sns/web/v2/feed')) window.__xhs_api_log.feed = data;
      if (url.includes('/api/sns/web/v1/comment/page') || url.includes('/api/sns/web/v2/comment/page')) window.__xhs_api_log.comments = data;
    };

    // 拦截 fetch
    const of = window.fetch;
    window.fetch = function(...args) {
      return of.apply(this, args).then(async resp => {
        const url = resp.url || '';
        try { const clone = resp.clone(); logApi(url, await clone.text()); } catch(e) {}
        return resp;
      });
    };

    // 拦截 XHR
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(m, url) { this._xhrUrl = url; return origOpen.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function(...args) {
      this.addEventListener('load', function() {
        if (this._xhrUrl) logApi(this._xhrUrl, this.responseText);
      });
      return origSend.apply(this, args);
    };
  });

  // 导航到详情页
  await page.goto(postUrl, { waitUntil: 'networkidle2', timeout: 60000 }).catch(() => {});
  await browserService.sleep(4000);

  // 读取捕获的数据
  const captured = await page.evaluate(() => {
    const log = window.__xhs_api_log || [];
    return {
      feed: log.feed || null,
      comments: log.comments || null,
      allCalls: log.map(l => ({ url: l.url, len: l.dataLen })),
      pageUrl: location.href,
      pageTitle: document.title,
    };
  });

  console.log(`[xhs] 详情页URL: ${captured.pageUrl}`);
  console.log(`[xhs] 详情页标题: ${captured.pageTitle}`);
  console.log(`[xhs] 页面API调用数: ${captured.allCalls.length}`);
  captured.allCalls.forEach(c => console.log(`  API: ${c.url} (${c.len}B)`));
  let detailData = null;

  if (captured.feed) {
    const jsons = parseNDJson(captured.feed);
    for (const json of jsons) {
      const posts = extractPostDetail(json);
      if (posts.length > 0) { detailData = posts[0]; break; }
    }
    console.log(`[xhs] feed 捕获到:`, detailData ? `ok, desc=${(detailData.desc||'').length}字` : '未解析出数据');
  } else {
    console.log(`[xhs] feed 未捕获，尝试DOM提取`);
  }

  // 如果没有 feed 数据，从 DOM 提取
  if (!detailData) {
    const domData = await page.evaluate((pid) => {
      // 方式A: 从 script 中找 note 数据
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const text = s.textContent || '';
        if (text.includes(pid) && text.includes('note')) {
          try {
            // 尝试提取 noteCard 对象的 JSON
            const match = text.match(/\{["'][^"']*["'][\s\S]{0,200}?note_id["']\s*:\s*["']/);
            // 直接找 HTML 中 meta 或隐藏数据
          } catch(e) {}
        }
      }

      // 方式B: 从页面文本中提取正文（详情页正文通常是最长的一段连续文本）
      const t = document.body?.textContent || '';
      const lines = t.split('\n').map(s => s.trim()).filter(s => s.length > 30 && !s.includes('©') && !s.includes('举报') && !s.includes('关于') && !s.includes('关注') && !s.includes('点赞') && !s.includes('收藏'));
      const desc = lines.sort((a, b) => b.length - a.length).slice(0, 5).join('\n\n');

      // 方式C: 提取图片
      const imgs = [...new Set(Array.from(document.querySelectorAll('img'))
        .filter(i => (i.naturalWidth || i.width) > 100 && (i.naturalHeight || i.height) > 100 && !i.src.includes('avatar') && !i.src.includes('qr'))
        .map(i => i.src))].slice(0, 20);

      return { desc, images: JSON.stringify(imgs), title: (document.title || '').replace(' - 小红书', '') };
    }, postId);
    if (domData) {
      detailData = { post_id: postId, title: domData.title, desc: domData.desc, author: '', author_id: '', avatar: '', like_count: 0, collect_count: 0, comment_count: 0, share_count: 0, follower_count: 0, images: domData.images, video_url: '', post_url: postUrl, tags: '[]' };
      console.log(`[xhs] DOM提取: 描述 ${(domData.desc||'').length}字, 图片 ${JSON.parse(domData.images||'[]').length}张`);
    }
  }

  if (detailData) {
    db.prepare(`UPDATE xhs_posts SET desc=COALESCE(NULLIF(?,''), desc), images=COALESCE(NULLIF(?,'[]'), images) WHERE post_id=?`)
      .run(detailData.desc, detailData.images, postId);
    console.log(`[xhs] 详情已保存: ${postId}, 描述 ${(detailData.desc||'').length}字, 图片 ${(JSON.parse(detailData.images||'[]')).length}张`);
  }

  // 处理评论（含分页全量抓取 + 子评论回复）
  let allComments = [];

  if (captured.comments) {
    const firstJsons = parseNDJson(captured.comments);
    for (const json of firstJsons) {
      const list = json.data?.comments || [];
      list.forEach(c => {
        const user = c.user_info || c.user || {};
        allComments.push({ id: c.id || c.cid, author: user.nickname || user.nick_name || user.name || user.user_name || '', author_id: user.user_id || user.id || '', avatar: user.avatar || user.avatar_url || '', content: c.content || c.text || c.desc || '', like_count: parseInt(c.like_count || c.digg_count || 0) });
        // 提取子评论（回复）
        if (c.sub_comments && Array.isArray(c.sub_comments)) {
          c.sub_comments.forEach(sub => {
            const subUser = sub.user_info || sub.user || {};
            if (!allComments.find(x => x.id === (sub.id || sub.cid))) {
              allComments.push({ id: sub.id || sub.cid, author: subUser.nickname || subUser.nick_name || subUser.name || subUser.user_name || '', author_id: subUser.user_id || subUser.id || '', avatar: subUser.avatar || subUser.avatar_url || '', content: sub.content || sub.text || sub.desc || '', like_count: parseInt(sub.like_count || sub.digg_count || 0) });
            }
          });
        }
        // 子评论有更多页时标记，稍后统一获取
        if (c.sub_comment_has_more) allComments._needMoreSub = (allComments._needMoreSub || []).concat(c.id || c.cid);
      });

      // 分页抓取后续页评论
      let cursor = json.data?.cursor || '';
      let totalFetched = list.length;
      while (cursor && totalFetched < 100) {
        const nextPage = await page.evaluate(async (pid, c) => {
          try {
            const r = await fetch(`https://edith.xiaohongshu.com/api/sns/web/v2/comment/page?note_id=${pid}&cursor=${c}&top_comment_id=&image_formats=jpg,webp,avif`, { credentials: 'include', headers: { 'Referer': `https://www.xiaohongshu.com/explore/${pid}` } });
            return await r.json();
          } catch(e) { return { error: e.message }; }
        }, postId, cursor);
        if (nextPage.error || !nextPage.data?.comments) break;
        const nextList = nextPage.data.comments;
        nextList.forEach(c => {
          const user = c.user_info || c.user || {};
          if (!allComments.find(x => x.id === (c.id || c.cid))) {
            allComments.push({ id: c.id || c.cid, author: user.nickname || user.nick_name || user.name || user.user_name || '', author_id: user.user_id || user.id || '', avatar: user.avatar || user.avatar_url || '', content: c.content || c.text || c.desc || '', like_count: parseInt(c.like_count || c.digg_count || 0) });
          }
          // 提取子评论
          if (c.sub_comments && Array.isArray(c.sub_comments)) {
            c.sub_comments.forEach(sub => {
              const subUser = sub.user_info || sub.user || {};
              if (!allComments.find(x => x.id === (sub.id || sub.cid))) {
                allComments.push({ id: sub.id || sub.cid, author: subUser.nickname || subUser.nick_name || subUser.name || subUser.user_name || '', author_id: subUser.user_id || subUser.id || '', avatar: subUser.avatar || subUser.avatar_url || '', content: sub.content || sub.text || sub.desc || '', like_count: parseInt(sub.like_count || sub.digg_count || 0) });
              }
            });
          }
        });
        totalFetched += nextList.length;
        cursor = nextPage.data?.cursor || '';
        await browserService.sleep(500);
      }
    }
    // 批量获取更多子评论
    const needMoreSub = allComments._needMoreSub || [];
    for (const topId of needMoreSub.slice(0, 10)) {
      const subPage = await page.evaluate(async (pid, topId) => {
        try {
          const r = await fetch(`https://edith.xiaohongshu.com/api/sns/web/v2/comment/page?note_id=${pid}&cursor=&top_comment_id=${topId}&image_formats=jpg,webp,avif`, { credentials: 'include', headers: { 'Referer': `https://www.xiaohongshu.com/explore/${pid}` } });
          return await r.json();
        } catch(e) { return { error: e.message }; }
      }, postId, topId);
      if (subPage.data?.comments) {
        subPage.data.comments.forEach(sub => {
          const subUser = sub.user_info || sub.user || {};
          if (!allComments.find(x => x.id === (sub.id || sub.cid))) {
            allComments.push({ id: sub.id || sub.cid, author: subUser.nickname || subUser.nick_name || subUser.name || subUser.user_name || '', author_id: subUser.user_id || subUser.id || '', avatar: subUser.avatar || subUser.avatar_url || '', content: sub.content || sub.text || sub.desc || '', like_count: parseInt(sub.like_count || sub.digg_count || 0) });
          }
        });
      }
      await browserService.sleep(300);
    }
    delete allComments._needMoreSub;
  }

  if (allComments.length > 0) {
    const insertCmt = db.prepare(`INSERT OR IGNORE INTO xhs_comments (post_id, comment_id, author, author_id, avatar, content, like_count) VALUES (?,?,?,?,?,?,?)`);
    let saved = 0;
    allComments.forEach(c => { try { const info = insertCmt.run(postId, c.id, c.author, c.author_id, c.avatar, c.content, c.like_count); if (info.changes > 0) saved++; } catch(e) {} });
    console.log(`[xhs] 评论全量抓取 ${allComments.length} 条, 保存 ${saved} 条`);
  } else {
    console.log(`[xhs] 评论API未捕获`);
  }

  return detailData;
}

/**
 * 提取帖子评论
 */
async function fetchComments(postId) {
  const page = await browserService.getMainPage();
  const postUrl = `https://www.xiaohongshu.com/explore/${postId}`;
  const allComments = [];

  // 注入拦截
  await page.evaluateOnNewDocument(() => {
    window.__xhs_comments = [];
    const origFetch = window.fetch;
    window.fetch = function(...args) {
      return origFetch.apply(this, args).then(async resp => {
        if (resp.url && (resp.url.includes('/comment/page') || resp.url.includes('/comment/list') || resp.url.includes('/comment'))) {
          try {
            const clone = resp.clone();
            window.__xhs_comments.push(await clone.text());
          } catch(e) { /* ignore */ }
        }
        return resp;
      });
    };
  });

  await page.goto(postUrl, { waitUntil: 'networkidle2', timeout: 60000 });
  await browserService.sleep(2000);

  // 滚动加载评论
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => window.scrollBy(0, 400));
    await browserService.sleep(1500);
  }

  // 读取捕获的评论数据
  const captured = await page.evaluate(() => window.__xhs_comments || []);
  for (const text of captured) {
    const jsons = parseNDJson(text);
    for (const json of jsons) {
      const comments = extractComments(json);
      comments.forEach(c => { if (!allComments.find(x => x.comment_id === c.comment_id)) allComments.push(c); });
    }
  }

  // 如果没捕获到，尝试 DOM 提取
  if (allComments.length === 0) {
    const domComments = await page.evaluate(() => {
      const items = [];
      document.querySelectorAll('[class*="comment"]').forEach(el => {
        const text = el.textContent?.trim() || '';
        if (text.length > 5 && text.length < 1000 && !text.includes('评论') && !text.includes('回复')) {
          const author = text.match(/^@?([\u4e00-\u9fa5\w]+)/)?.[1] || '';
          items.push({ comment_id: '', author, content: text.substring(0, 300), like_count: 0 });
        }
      });
      return items;
    });
    domComments.forEach(c => { if (!allComments.find(x => x.content === c.content)) allComments.push(c); });
  }

  // 保存
  const insertComment = db.prepare(`
    INSERT OR IGNORE INTO xhs_comments (post_id, comment_id, author, author_id, avatar, content, like_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  let saved = 0;
  for (const c of allComments) {
    try {
      const info = insertComment.run(postId, c.comment_id || postId + '_' + saved, c.author, c.author_id, c.avatar, c.content, c.like_count);
      if (info.changes > 0) saved++;
    } catch (e) { /* ignore */ }
  }

  db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
    .run('scrape', `小红书评论: ${postId}`, `保存 ${saved} 条评论`, 'success', JSON.stringify({ postId, count: saved }));

  return allComments;
}

/**
 * 模拟评论小红书帖子
 */
async function commentOnPost(postId, content) {
  const page = await browserService.getMainPage();
  const existing = db.prepare('SELECT xsec_token FROM xhs_posts WHERE post_id = ?').get(postId);
  const xsecToken = existing?.xsec_token || '';
  const postUrl = xsecToken
    ? `https://www.xiaohongshu.com/explore/${postId}?xsec_token=${xsecToken}`
    : `https://www.xiaohongshu.com/explore/${postId}`;

  try {
    await page.goto(postUrl, { waitUntil: 'networkidle2', timeout: 60000 });
    await browserService.sleep(3000);

    // 滚动到页面底部评论区
    await page.evaluate(() => { window.scrollTo(0, document.body.scrollHeight); });
    await browserService.sleep(2000);

    // 尝试点击底部评论输入区域激活输入框
    const activated = await page.evaluate(() => {
      // 找所有包含"评论"、"说点什么"等提示的可见元素
      const candidates = document.querySelectorAll('span, div, p, [class*="input"], [class*="comment"], [placeholder]');
      for (const el of candidates) {
        const text = el.textContent?.trim() || '';
        const ph = el.getAttribute('placeholder') || '';
        if ((text.includes('评论') || text.includes('说点什么') || text.includes('写评论') || ph.includes('评论')) && el.offsetParent !== null) {
          const rect = el.getBoundingClientRect();
          // 确保元素在可视区域底部
          if (rect.top > window.innerHeight * 0.3) {
            el.click();
            return { x: rect.left + 20, y: rect.top + 10 };
          }
        }
      }
      // 如果没找到，点击页面底部中央
      const vh = window.innerHeight;
      return { x: window.innerWidth / 2, y: vh - 60 };
    });

    if (activated) {
      await page.mouse.click(activated.x, activated.y, { delay: 300 });
      await browserService.sleep(1500);
    }

    // 查找输入框（激活后可能出现）
    const inputSelectors = [
      'div[contenteditable="true"]', '[contenteditable="true"]',
      'div[contenteditable="plaintext-only"]',
      'textarea[placeholder*="评论"]', 'textarea[placeholder*="说"]',
      'textarea',
    ];
    let inputEl = null;
    for (let retry = 0; retry < 3; retry++) {
      for (const sel of inputSelectors) {
        inputEl = await page.$(sel);
        if (inputEl) break;
      }
      if (inputEl) break;
      await browserService.sleep(1000);
    }

    if (!inputEl) {
      throw new Error('未找到评论输入框');
    }

    // 输入内容
    await inputEl.click({ delay: 200 });
    await browserService.sleep(300);
    await inputEl.evaluate(el => {
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') el.value = '';
      else el.textContent = '';
    });
    await browserService.sleep(200);

    // 逐字输入
    for (const char of content) {
      await inputEl.type(char, { delay: 50 + Math.floor(Math.random() * 80) });
    }
    await browserService.sleep(800);

    // 提交
    const submitSelectors = ['button[class*="submit"]', 'button[class*="send"]', 'button:has-text("发布")', 'button:has-text("发送")'];
    let submitted = false;
    for (const sel of submitSelectors) {
      try { const btn = await page.$(sel); if (btn) { await btn.click({ delay: 200 }); submitted = true; break; } }
      catch (e) { /* ignore */ }
    }
    if (!submitted) {
      await page.keyboard.press('Enter', { delay: 200 });
      await browserService.sleep(500);
      await page.keyboard.press('Enter', { delay: 200 });
    }

    await browserService.sleep(2000);

    db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run('comment', `小红书: ${postId}`, `评论: ${content.substring(0, 50)}...`, 'success', JSON.stringify({ postId, content }));
    return { success: true, message: '评论成功' };

  } catch (error) {
    try { await browserService.takeScreenshot(`xhs_comment_error_${postId}`); } catch(e) {}
    db.prepare('INSERT INTO operation_logs (type, target, content, status, message) VALUES (?, ?, ?, ?, ?)')
      .run('comment', `小红书: ${postId}`, '评论失败', 'failed', error.message);
    return { success: false, message: error.message };
  }
}

// ============================================
// 浏览器中打开帖子
// ============================================

async function openPostInBrowser(url) {
  const page = await browserService.getMainPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  console.log('[xhs] 已在浏览器中打开:', url.substring(0, 80));
}

// ============================================
// 发布帖子到小红书
// ============================================

async function publishPost(post) {
  // 验证 DB 中是否有在线账号
  const xhsAccount = db.prepare("SELECT * FROM xhs_accounts WHERE status='online' ORDER BY updated_at DESC LIMIT 1").get();
  if (!xhsAccount) {
    return { success: false, message: '未检测到小红书登录态，请先在"小红书运营"页面登录。' };
  }

  // 恢复指纹
  if (xhsAccount.fingerprint) {
    const fp = require('./fingerprint').parseFingerprint(xhsAccount.fingerprint);
    if (fp) browserService.setActiveFingerprint(fp);
  }

  let page = await browserService.getMainPage();
  await page.setViewportSize({ width: 1920, height: 1080 });

  // === 步骤1：打开 www ===
  console.log('[xhs-publish] 步骤1 — 打开 www.xiaohongshu.com');
  await page.goto('https://www.xiaohongshu.com', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
  await browserService.sleep(3000);
  console.log('[xhs-publish] 当前 URL:', page.url().substring(0, 60));
  const loggedIn = await page.evaluate(() => {
    return !!(document.querySelector('img[class*="avatar"], [class*="UserAvatar"] img, [class*="nickname"]'));
  });
  console.log('[xhs-publish] 登录状态:', loggedIn ? '✅' : '⚠️');

  if (!loggedIn) {
    // 未登录 → 打开登录页，等待用户扫码登录后再继续
    console.log('[xhs-publish] 未登录，打开登录页等待扫码...');
    await page.goto('https://www.xiaohongshu.com/login', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    // 轮询等待登录（最多 2 分钟）
    let loginDetected = false;
    for (let i = 0; i < 40; i++) {
      await browserService.sleep(3000);
      const cookies = await page.context().cookies();
      const hasSession = cookies.some(c =>
        (c.name === 'web_session' || c.name.includes('galaxy.creator')) && c.value
      );
      if (hasSession) {
        loginDetected = true;
        console.log('[xhs-publish] 检测到登录成功！保存会话');
        await captureAndSaveSession(page);
        break;
      }
      if (i % 10 === 9) console.log(`[xhs-publish] 等待登录... (${(i+1)*3}s)`);
    }
    if (!loginDetected) {
      return { success: false, message: '登录超时，请重新点击"发布到小红书"。' };
    }
  }

  // === 步骤2：点击侧边栏「发布」进入 creator ===
  console.log('[xhs-publish] 步骤2 — 回 www，点侧边栏「发布」');
  await page.goto('https://www.xiaohongshu.com', { waitUntil: 'networkidle2', timeout: 15000 }).catch(() => {});
  await browserService.sleep(3000);

  // 找侧边栏"发布"并点击
  const clicked = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('a, div, span, li, button'));
    const el = all.find(e => (e.textContent || '').trim() === '发布' && e.getBoundingClientRect().y < 600 &&
      e.getBoundingClientRect().x < 300);
    if (el && el.tagName === 'A') {
      el.removeAttribute('target'); // 去掉 target=_blank
      el.click();
      return 'link-clicked';
    }
    if (el) { el.click(); return 'element-clicked'; }
    return 'not-found';
  });
  console.log('[xhs-publish] 侧边栏点击结果:', clicked);
  await browserService.sleep(5000);

  const curUrl = page.url();
  console.log('[xhs-publish] 当前 URL:', curUrl);

  // 如果还在 www → 手动导航
  if (!curUrl.includes('creator')) {
    console.log('[xhs-publish] 未跳转，手动导航');
    await page.goto('https://creator.xiaohongshu.com/publish/publish?source=official&from=menu&target=image',
      { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
    await browserService.sleep(4000);
  }

  const finalUrl = page.url();
  console.log('[xhs-publish] 发布页 URL:', finalUrl);

  if (finalUrl.includes('login') || finalUrl.includes('passport')) {
    return {
      success: false,
      message: '创作者中心需要登录。请在浏览器中扫码登录后，重新点击"发布到小红书"。'
    };
  }

  // === 步骤3：上传图片 ===
  console.log('[xhs-publish] 步骤3 — 上传图片');
  const fs = require('fs'); const path = require('path');
  let localPath = '';
  if (post.image_url) {
    localPath = path.join(__dirname, '..', '..', 'public', post.image_url.replace(/^\//, ''));
    if (!fs.existsSync(localPath)) { console.warn('[xhs-publish] 图片不存在:', localPath); localPath = ''; }
  }

  if (localPath) {
    // 直接用 fileInput.uploadFile() 上传（通过 CDP，不弹文件对话框）
    const fileInput = await page.$('input[type="file"]');
    if (fileInput) {
      await fileInput.setInputFiles(localPath);
      console.log('[xhs-publish] 图片已通过 CDP 上传（无对话框）');
      await browserService.sleep(8000);
    }
  }

  // === 步骤4：填写表单 ===
  console.log('[xhs-publish] 步骤4 — 填写标题和正文');
  await browserService.sleep(3000);
  const titleField = await page.$('input[placeholder*="标题"], textarea[placeholder*="标题"]');
  if (titleField) {
    const tBox = await titleField.boundingBox().catch(() => null);
    if (tBox) await browserService.humanMouseMove(page, tBox.x + tBox.width / 2, tBox.y + tBox.height / 2);
    await titleField.click({ clickCount: 3 });
    await browserService.sleep(300);
    await browserService.humanType(page, null, post.title || '');
    console.log('[xhs-publish] 已填写标题');
  }
  const bodyEl = await page.$('[contenteditable="true"], textarea[placeholder*="正文"]');
  if (bodyEl) {
    const bBox = await bodyEl.boundingBox().catch(() => null);
    if (bBox) await browserService.humanClick(page, bBox);
    else await bodyEl.click();
    await browserService.sleep(300);
    await browserService.humanType(page, null, post.content || post.body || '');
    console.log('[xhs-publish] 已填写正文');
  }

  // === 步骤5：点击发布 ===
  console.log('[xhs-publish] 步骤5 — 点击发布');
  await browserService.sleep(2000);

  // 方法 A：搜索 DOM（含 shadowRoot + iframe，小红微前端常在隔离容器里）
  let published = false;
  const publishBtn = await page.evaluateHandle(() => {
    function searchAll(root, depth) {
      if (depth > 15) return null;
      const all = Array.from(root.querySelectorAll('button, [role="button"], div[class*="btn"], span[class*="btn"], a[class*="btn"]'));
      for (const el of all) {
        if (el.offsetWidth === 0 && el.offsetHeight === 0) continue;
        if (el.closest('[class*="sidebar"], [class*="menu"], [class*="nav"]')) continue;
        const t = (el.textContent || '').trim();
        if (t === '发布笔记' || t === '发布' || t === '立即发布') return el;
      }
      for (const el of Array.from(root.querySelectorAll('*'))) {
        if (el.shadowRoot) { const f = searchAll(el.shadowRoot, depth + 1); if (f) return f; }
      }
      for (const f of Array.from(root.querySelectorAll('iframe'))) {
        try { if (f.contentDocument) { const r = searchAll(f.contentDocument, depth + 1); if (r) return r; } } catch(e) {}
      }
      return null;
    }
    return searchAll(document, 0) || null;
  });

  if (publishBtn && publishBtn.asElement()) {
    await page.evaluate(btn => btn?.scrollIntoView({ behavior: 'smooth', block: 'center' }), publishBtn);
    await browserService.sleep(500);
    const pubBox = await publishBtn.asElement().boundingBox().catch(() => null);
    if (pubBox) await browserService.humanClick(page, pubBox);
    else await publishBtn.asElement().click();
    await browserService.sleep(3000);
    console.log('[xhs-publish] ✅ DOM 搜索找到发布按钮，已点击');
    published = true;
  }

  // 方法 B：键盘快捷键 Ctrl+Enter
  if (!published) {
    console.log('[xhs-publish] DOM 未找到，尝试 Ctrl+Enter 快捷键...');
    await page.keyboard.down('Control');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Control');
    await browserService.sleep(2000);
    published = true;
  }

  // 方法 C：直接调用 Vue 组件的发布方法
  if (!published) {
    console.log('[xhs-publish] 尝试触发 Vue 组件发布...');
    await page.evaluate(() => {
      // 遍历 DOM 树找 Vue 组件实例，调用其 publish 方法
      function walkVue(root) {
        if (root.__vue__) return root.__vue__;
        if (root.__vue_app__) return root.__vue_app__;
        for (const child of root.children || []) {
          const v = walkVue(child);
          if (v) return v;
        }
        if (root.shadowRoot) return walkVue(root.shadowRoot);
        return null;
      }
      const vueComp = walkVue(document.body);
      if (vueComp && typeof vueComp.publish === 'function') {
        vueComp.publish();
      }
    });
    await browserService.sleep(2000);
    published = true;
  }

  // 检查是否有二次确认弹窗
  const confirmBtn = await page.evaluateHandle(() => {
    return Array.from(document.querySelectorAll('[class*="modal"] button, .modal button'))
      .find(b => ['确定发布', '确认', '确定'].includes((b.textContent || '').trim())) || null;
  });
  if (confirmBtn && confirmBtn.asElement()) {
    const cBox = await confirmBtn.asElement().boundingBox().catch(() => null);
    if (cBox) await browserService.humanClick(page, cBox);
    else await confirmBtn.asElement().click();
    await browserService.sleep(2000);
    console.log('[xhs-publish] 已点击二次确认');
  }

  return { success: true, message: '发布成功！已提交小红书审核。' };
}

module.exports = {
  xhsLogin, xhsCheckLogin, searchPosts, fetchPostDetail, fetchComments, commentOnPost,
  openPostInBrowser, publishPost,
};
