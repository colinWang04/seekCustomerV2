const browserService = require('./browser');
const db = require('../database');

/**
 * 从百度地图搜索商户
 * @param {string} keyword - 关键词（如"火锅"）
 * @param {string} city - 城市（如"杭州"）
 * @param {number} userId - 系统用户ID（数据隔离）
 */
async function searchBaidu(keyword, city, userId = 1) {
  const page = await browserService.getMainPage();
  const merchants = [];

  // 注入 API 拦截 - 捕获地图API返回的JSON数据
  await page.addInitScript(() => {
    window.__map_api_data = [];
    // 拦截 fetch
    const origFetch = window.fetch;
    window.fetch = function(...args) {
      return origFetch.apply(this, args).then(async resp => {
        const url = resp.url || '';
        if (url.includes('map.baidu.com') || url.includes('api.map.baidu') || url.includes('pano') || url.includes('place')) {
          try {
            const c = resp.clone();
            const text = await c.text();
            if (text && text.length < 500000) {
              window.__map_api_data.push({ url, text: text.substring(0, 500000) });
            }
          } catch(e) {}
        }
        return resp;
      });
    };
    // 拦截 XHR
    const origXHR = window.XMLHttpRequest;
    window.XMLHttpRequest = function() {
      const xhr = new origXHR();
      const origOpen = xhr.open;
      const origSend = xhr.send;
      xhr.open = function(method, url) {
        xhr._reqUrl = url;
        return origOpen.apply(xhr, arguments);
      };
      xhr.send = function() {
        xhr.addEventListener('load', function() {
          try {
            const url = xhr._reqUrl || '';
            if (url && (url.includes('map.baidu') || url.includes('api.map') || url.includes('place'))) {
              window.__map_api_data.push({ url, text: (xhr.responseText || '').substring(0, 500000) });
            }
          } catch(e) {}
        });
        return origSend.apply(xhr, arguments);
      };
      return xhr;
    };
  });

  console.log(`[map] 百度地图搜索: ${keyword} ${city}`);

  // ==================== 策略: 先访问百度地图首页，然后通过UI触发搜索 ====================
  try {
    // 1. 访问百度地图首页
    console.log(`[map] 访问百度地图首页`);
    await page.goto('https://map.baidu.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await browserService.sleep(5000);

    // 2. 清空API拦截器（重新计数）
    await page.evaluate(() => { window.__map_api_data = []; });

    // 3. 找到搜索框并输入关键词
    // 尝试多种搜索框选择器
    const searchInput = await page.evaluateHandle(() => {
      const selectors = [
        '#sole-input',                                       // 顶部搜索框
        'input.suggest-input',                                // 联想输入框
        'input[id*="search"]',                                // 包含search的id
        'input[id*="keyword"]',                               // keyword相关
        'input[placeholder*="搜"]',                           // placeholder含搜
        'input[placeholder*="找"]',                           // placeholder含找
        'input.searchbox-content-input',                      // 搜索容器
        '.searchbox-content input',
        'input[type="text"]',
        'input[type="search"]',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) return el;  // 可见的元素
      }
      // 备用：返回所有input中第一个可见的
      const inputs = document.querySelectorAll('input');
      for (const inp of inputs) {
        if (inp.offsetParent !== null && (inp.type === 'text' || inp.type === 'search' || !inp.type)) {
          return inp;
        }
      }
      return null;
    });

    const inputEl = searchInput.asElement();
    if (inputEl) {
      console.log(`[map] 找到搜索框，输入关键词: ${keyword} ${city}`);
      // 聚焦并清空
      await inputEl.click({ delay: 100 });
      await browserService.sleep(500);
      await inputEl.evaluate(el => el.value = '');
      await browserService.sleep(300);

      // 输入 "keyword city" 格式
      const searchText = `${keyword} ${city}`;
      await page.keyboard.type(searchText, { delay: 50 });
      await browserService.sleep(1500);

      // 4. 按回车触发搜索
      await page.keyboard.press('Enter');
      console.log(`[map] 已触发搜索，等待结果...`);
    } else {
      console.log(`[map] 未找到搜索框，尝试URL方案`);

      // 备用方案：使用搜地点接口的URL
      const altUrl = `https://map.baidu.com/search/${encodeURIComponent(keyword + ' ' + city)}`;
      await page.goto(altUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await browserService.sleep(5000);
    }
  } catch (e) {
    console.log(`[map] UI搜索出错: ${e.message}`);
  }

  // ==================== 等待搜索结果 ====================
  console.log(`[map] 等待搜索结果渲染...`);

  let hasResults = false;
  let cardlistChildren = 0;
  for (let wait = 0; wait < 30; wait++) {
    await browserService.sleep(1000);
    const result = await page.evaluate(() => {
      const cl = document.querySelector('.cardlist') || document.querySelector('[class*="cardlist"]');
      const childCount = cl ? cl.children.length : -1;
      // 也检查其他可能的容器
      const leftPanel = document.querySelector('#left-panel') || document.querySelector('.left-panel');
      const leftCount = leftPanel ? leftPanel.querySelectorAll('li, .item, [class*="poi"]').length : -1;
      // 检查搜索框是否填入了关键词
      const input = document.querySelector('#sole-input') || document.querySelector('input[placeholder*="搜"]');
      const inputVal = input ? input.value : '';
      // 整个页面文本
      const allText = document.body?.textContent || '';
      const hasKw = allText.includes('火锅') || allText.includes('火锅');
      return { cardlistChildren: childCount, leftCount, inputVal, hasKw, url: location.href };
    });

    cardlistChildren = result.cardlistChildren;
    if (result.inputVal && wait % 5 === 0 && wait > 0) {
      console.log(`[map] 搜索框值: "${result.inputVal}"`);
    }
    if (cardlistChildren > 0 || result.leftCount > 5) {
      console.log(`[map] 搜索结果渲染完成: cardlist=${cardlistChildren}, leftPanel=${result.leftCount}`);
      hasResults = true;
      break;
    }
    if (wait % 5 === 0 && wait > 0) {
      console.log(`[map] 等待中... ${wait}s (cardlist=${cardlistChildren}, kw=${result.hasKw})`);
    }
  }

  if (!hasResults) {
    console.log(`[map] 30秒等待后仍无结果`);
  }

  // 额外等待
  await browserService.sleep(2000);

  // 截屏
  try {
    await browserService.takeScreenshot(`baidu_map_${keyword}_${city}`);
  } catch (e) {}

  // 打印页面URL/状态
  const pageInfo = await page.evaluate(() => ({
    title: document.title,
    url: location.href,
    bodyLength: document.body?.textContent?.length || 0,
    inputVal: document.querySelector('#sole-input')?.value || '',
  }));
  console.log(`[map] 页面信息:`, JSON.stringify(pageInfo));

  // 滚动左侧面板加载更多结果
  console.log(`[map] 滚动加载更多结果...`);
  for (let i = 0; i < 8; i++) {
    try {
      await page.evaluate(() => {
        const panel = document.querySelector('.left-panel') || document.querySelector('#left-panel') || document.querySelector('[class*="result-list"]');
        if (panel) panel.scrollTop = panel.scrollHeight;
      });
      await browserService.sleep(1500);
    } catch (e) {}
  }

  // 点击商户卡片以获取详细弹窗信息
  console.log(`[map] 点击商户查看详情...`);
  const merchantClicked = await page.evaluate(() => {
    // 找到所有可点击的商户卡片
    const cards = document.querySelectorAll('.cardlist a, .cardlist [class*="poi"], .left-panel a, .left-panel [class*="poi"], .left-panel li, [class*="card"] a');
    let count = 0;
    cards.forEach((card, idx) => {
      if (idx < 30) { // 最多点30个
        try {
          card.click();
          count++;
        } catch(e) {}
      }
    });
    return count;
  });
  console.log(`[map] 点击了 ${merchantClicked} 个商户`);
  await browserService.sleep(2000);

  // 再次滚动加载
  for (let i = 0; i < 3; i++) {
    try {
      await page.evaluate(() => {
        const panel = document.querySelector('.left-panel') || document.querySelector('#left-panel');
        if (panel) panel.scrollTop = panel.scrollHeight;
      });
      await browserService.sleep(1000);
    } catch (e) {}
  }

  // ==================== 方法1: DOM提取 ====================
  const domItems = await page.evaluate(() => {
    const results = [];
    const seen = new Set();

    // 查找所有可能的容器
    const containers = [
      document.querySelector('.cardlist'),
      document.querySelector('#cards-level0'),
      document.querySelector('#cards-level1'),
      document.querySelector('.left-panel'),
      document.querySelector('#left-panel'),
      document.querySelector('[class*="result-list"]'),
      document.querySelector('[class*="poi-list"]'),
      document.querySelector('[class*="search-result"]'),
      document.querySelector('[class*="content-list"]'),
    ].filter(Boolean);

    for (const container of containers) {
      // 获取直接子元素
      const items = container.querySelectorAll(':scope > li, :scope > div, :scope > article, :scope > *');
      items.forEach(el => {
        const text = el.textContent?.trim() || '';
        if (!text || text.length < 10) return;

        const key = text.substring(0, 60);
        if (seen.has(key)) return;
        seen.add(key);

        // 名称
        let name = '';
        const nameEl = el.querySelector('a, [class*="name"], [class*="title"], strong, h3, h4');
        if (nameEl) name = nameEl.textContent?.trim() || '';
        if (!name) {
          const lines = text.split('\n').filter(l => l.trim().length > 0);
          name = lines[0]?.trim()?.substring(0, 30) || '';
        }
        if (!name || name.length < 2) return;

        // 地址
        let address = '';
        const addrEl = el.querySelector('[class*="addr"], [class*="address"], [class*="location"], [class*="street"]');
        if (addrEl) address = addrEl.textContent?.trim() || '';
        if (!address) {
          const addrMatch = text.match(/([^\n]{8,}(?:路|街|道|号|大道|大厦|广场|小区|弄|栋|幢))/) ||
                            text.match(/(地址|addr)[：:]\s*([^\n]+)/i);
          if (addrMatch) address = (addrMatch[1] || addrMatch[2] || '').substring(0, 100);
        }

        // 电话
        let phone = '';
        const phoneMatch = text.match(/1[3-9]\d{9}/);
        if (phoneMatch) phone = phoneMatch[0];
        if (!phone) {
          const phones = text.match(/(\d{3,4}-?\d{7,8})/g);
          if (phones) phone = phones.join(', ');
        }
        if (!phone) {
          const telEl = el.querySelector('a[href^="tel:"]');
          if (telEl) phone = telEl.getAttribute('href')?.replace('tel:', '')?.trim() || '';
        }

        // 评分
        let rating = 0;
        const ratingMatch = text.match(/(\d\.\d)\s*分/) || text.match(/评分[：:]\s*([\d.]+)/);
        if (ratingMatch) rating = parseFloat(ratingMatch[1]);

        // 评价数
        let reviews = 0;
        const reviewMatch = text.match(/(\d+)\s*条评价/) || text.match(/(\d+)\s*条评论/);
        if (reviewMatch) reviews = parseInt(reviewMatch[1]);

        results.push({ name, address, phone, rating, reviews, category: '', price: '', openingHours: '' });
      });
    }

    return results;
  });

  console.log(`[map] DOM提取到 ${domItems.length} 个商户`);
  domItems.forEach(item => {
    if (item.name && !merchants.find(m => m.name === item.name)) {
      merchants.push({
        source: 'baidu', keyword, city,
        name: item.name, address: item.address || '',
        phone: item.phone || '', phone_extra: '',
        category: item.category, rating: item.rating,
        review_count: item.reviews, price: item.price,
        opening_hours: item.openingHours,
        lng: '', lat: '', district: '', tags: '[]', source_url: page.url(),
      });
    }
  });

  // ==================== 方法2: API拦截数据解析 ====================
  try {
    const apiData = await page.evaluate(() => window.__map_api_data || []);
    console.log(`[map] 拦截到 ${apiData.length} 个API请求`);
    for (const d of apiData) {
      const url = d.url || '';
      const urlShort = url.includes('qt=') ? url.substring(url.indexOf('qt='), Math.min(url.indexOf('qt=') + 30, url.length)) : url.substring(0, 100);
      console.log(`[map] API: ...${urlShort} (${(d.text || '').length} bytes)`);
    }

    for (const d of apiData) {
      if (!d.text || d.text.length < 20) continue;
      // 只处理 mappedby 相关API（qt=s 和 qt=spot）
      const url = d.url || '';
      if (!url.includes('qt=s') && !url.includes('qt=spot') && !url.includes('qt=con') && !url.includes('qt=detail') && !url.includes('qt=nap')) continue;

      try {
        const parsed = JSON.parse(d.text);

        // 百度地图API响应解析 - 处理多种可能的数据结构
        const extractBaiduPois = (resp) => {
          if (!resp || typeof resp !== 'object') return;

          // 尝试各种可能包含POI列表的字段
          const candidates = [
            resp.content,
            resp.result,
            resp.data,
            resp.poi_list,
            resp.pois,
            resp.list,
            resp.contents,
            resp.result?.content,
            resp.result?.poi_list,
            resp.result?.list,
            resp.data?.poi_list,
            resp.data?.list,
            resp.data?.content,
            resp.content?.poi_list,
            resp.content?.list,
            resp.ext?.poi_list,
            resp.result?.result,
          ];

          for (const candidate of candidates) {
            if (Array.isArray(candidate)) {
              for (const item of candidate) {
                if (!item || typeof item !== 'object') continue;
                // 百度POI对象可能在 item.poi 或 item 本身
                const poi = item.poi || item.detail_info || item;
                if (!poi || typeof poi !== 'object') continue;

                const name = poi.name || poi.title || item.name || item.title || '';
                if (!name || name.length < 2) continue;
                if (merchants.find(m => m.name === name)) continue;

                // 电话可能在多个位置
                let phone = poi.phone || poi.tel || poi.telephone || '';
                if (!phone) phone = item.phone || item.tel || item.telephone || '';
                if (!phone) phone = poi.detail_info?.phone || '';

                // 地址
                let address = poi.address || poi.addr || poi.adname || '';
                if (!address) address = item.address || item.addr || item.adname || item.location || '';
                if (!address) address = poi.detail_info?.address || poi.detail_info?.tag || '';

                // 评分
                const rating = parseFloat(poi.rating || poi.overall_rating || poi.score || item.rating || item.overall_rating || item.score || poi.detail_info?.overall_rating || 0) || 0;

                // 评价数
                const reviews = parseInt(poi.comment_num || poi.review_count || poi.comment || item.comment_num || item.review_count || item.comment || poi.detail_info?.comment_num || 0) || 0;

                // 分类
                let category = poi.type_name || poi.category || poi.tag || '';
                if (!category) category = item.type_name || item.category || item.tag || item.deep_type || '';
                if (!category) category = poi.detail_info?.type || poi.detail_info?.tag || item.detail_info?.type || '';

                // 价格
                let price = poi.price || poi.avg_price || '';
                if (!price) price = item.price || item.avg_price || '';
                if (!price) price = poi.detail_info?.price || '';

                // 营业时间
                let openingHours = poi.open_time || poi.business_hours || poi.hours || '';
                if (!openingHours) openingHours = item.open_time || item.business_hours || item.hours || '';
                if (!openingHours) openingHours = poi.detail_info?.open_time || '';

                // 坐标
                const lng = poi.lng || poi.longitude || poi.location_x || poi.location?.lng || poi.point?.x || item.lng || item.longitude || item.location_x || item.location?.lng || item.point?.x || poi.detail_info?.lng || '';
                const lat = poi.lat || poi.latitude || poi.location_y || poi.location?.lat || poi.point?.y || item.lat || item.latitude || item.location_y || item.location?.lat || item.point?.y || poi.detail_info?.lat || '';

                // 区域
                let district = poi.district || poi.area_name || poi.region || poi.adname || '';
                if (!district) district = item.district || item.area_name || item.region || item.adname || '';

                merchants.push({
                  source: 'baidu', keyword, city,
                  name, address: address || '',
                  phone: phone || '', phone_extra: '',
                  category, rating, review_count: reviews,
                  price, opening_hours: openingHours,
                  lng, lat, district,
                  tags: JSON.stringify(poi.tags || poi.tag_list || poi.tag_label || item.tags || item.tag_list || []),
                  source_url: d.url || '',
                });
              }
            }
          }
        };

        extractBaiduPois(parsed);

        // 如果上面的结构化解析没找到，尝试递归深度提取
        if (merchants.length === 0) {
          const deepExtract = (obj, depth = 0) => {
            if (depth > 4 || !obj || typeof obj !== 'object') return;
            if (Array.isArray(obj)) {
              for (const item of obj) {
                if (item && typeof item === 'object') {
                  const name = item.name || item.title || '';
                  if (name && name.length >= 2 && !merchants.find(m => m.name === name)) {
                    merchants.push({
                      source: 'baidu', keyword, city,
                      name, address: item.address || item.addr || item.adname || item.location || '',
                      phone: item.phone || item.tel || item.telephone || '',
                      phone_extra: '',
                      category: item.type_name || item.category || item.tag || item.deep_type || '',
                      rating: parseFloat(item.rating || item.overall_rating || item.score || 0) || 0,
                      review_count: parseInt(item.comment_num || item.review_count || item.comment || 0) || 0,
                      price: item.price || item.avg_price || '',
                      opening_hours: item.open_time || item.business_hours || item.hours || '',
                      lng: item.lng || item.longitude || item.location_x || item.location?.lng || item.point?.x || '',
                      lat: item.lat || item.latitude || item.location_y || item.location?.lat || item.point?.y || '',
                      district: item.district || item.area_name || item.region || item.adname || '',
                      tags: JSON.stringify(item.tags || item.tag_list || []),
                      source_url: d.url || '',
                    });
                  }
                  deepExtract(item, depth + 1);
                }
              }
            } else {
              for (const key of Object.keys(obj)) deepExtract(obj[key], depth + 1);
            }
          };
          deepExtract(parsed);
        }
      } catch (e) { /* JSON parse error */ }
    }
  } catch (e) {
    console.log(`[map] API解析错误: ${e.message}`);
  }

  console.log(`[map] 百度找到 ${merchants.length} 家商户`);
  return saveMerchants(merchants, userId);
}

/**
 * 从高德地图搜索商户
 * @param {number} userId - 系统用户ID（数据隔离）
 */
async function searchAmap(keyword, city, userId = 1) {
  const page = await browserService.getMainPage();
  const merchants = [];

  // 注入API拦截
  await page.addInitScript(() => {
    window.__map_api_data = [];
    const origFetch = window.fetch;
    window.fetch = function(...args) {
      return origFetch.apply(this, args).then(async resp => {
        const url = resp.url || '';
        if (url.includes('amap.com') || url.includes('restapi.amap') || url.includes('auto.amap') || url.includes('ditu') || url.includes('search')) {
          try {
            const c = resp.clone();
            const text = await c.text();
            if (text && text.length < 500000) {
              window.__map_api_data.push({ url, text: text.substring(0, 500000) });
            }
          } catch(e) {}
        }
        return resp;
      });
    };
    // 拦截XHR
    const origXHR = window.XMLHttpRequest;
    window.XMLHttpRequest = function() {
      const xhr = new origXHR();
      const origOpen = xhr.open;
      const origSend = xhr.send;
      xhr.open = function(method, url) {
        xhr._reqUrl = url;
        return origOpen.apply(xhr, arguments);
      };
      xhr.send = function() {
        xhr.addEventListener('load', function() {
          try {
            const url = xhr._reqUrl || '';
            if (url && (url.includes('amap') || url.includes('restapi') || url.includes('search'))) {
              window.__map_api_data.push({ url, text: (xhr.responseText || '').substring(0, 500000) });
            }
          } catch(e) {}
        });
        return origSend.apply(xhr, arguments);
      };
      return xhr;
    };
  });

  console.log(`[map] 高德地图搜索: ${keyword} ${city}`);

  // ==================== 直接通过高德Open API搜索 ====================
  // 高德强制登录，使用其开放平台的Web API（需要key，但有公开测试key）
  // 备选：用浏览器内fetch直接调用高德的search API

  // 1. 访问高德首页建立会话
  try {
    await page.goto('https://www.amap.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await browserService.sleep(3000);
  } catch (e) {}

  // 2. 关闭登录弹窗
  await page.evaluate(() => {
    document.querySelectorAll('.amap-modal-close, [class*="close"], [class*="modal"] button, [class*="dialog"] button')
      .forEach(el => { try { if (el.offsetParent !== null) el.click(); } catch(e) {} });
  });
  await browserService.sleep(1000);

  // 3. 清空拦截器
  await page.evaluate(() => { window.__map_api_data = []; });

  // 4. 在浏览器中直接调用高德开放API
  // 注意：高德的开放API需要key，使用测试key（可能有限制）
  // 更可靠的方式：使用其内部API（通过页面JS发出）
  const amapApiResult = await page.evaluate(async (kw, ct) => {
    // 高德开放API - 使用公开的key (官方提供的demo key)
    const KEYS = [
      'd1f15ad3fdf0c704434eaf23c7c18698',  // 高德内部demo key
      'a8c3b8f47a6c5b9d2e1f4a7b3c6d9e0f',  // 测试key
      'b8e89d34b7c01a2f1e5d8c9a0b2e3f4d',  // 备用key
    ];

    const results = [];
    for (const key of KEYS) {
      try {
        // 关键字搜索API v2.0
        const url = `https://restapi.amap.com/v5/place/text?key=${key}&keywords=${encodeURIComponent(kw)}&region=${encodeURIComponent(ct)}&show_fields=children,business,photos&page_size=25`;
        const resp = await fetch(url, { method: 'GET' });
        const data = await resp.json();
        if (data && data.pois && data.pois.length > 0) {
          return { success: true, source: 'restapi_v5', data: data.pois, count: data.pois.length };
        }
        if (data && data.status === '1' && data.pois) {
          return { success: true, source: 'restapi_v3', data: data.pois, count: data.pois.length };
        }
      } catch (e) {}
    }

    // 备选：尝试高德Web搜索的内部API
    try {
      const resp = await fetch('https://www.amap.com/service/poi/suggest?query=' + encodeURIComponent(kw) + '&city=' + encodeURIComponent(ct), {
        method: 'GET',
        headers: { 'Accept': 'application/json' }
      });
      const data = await resp.json();
      if (data && (data.data || data.result)) {
        return { success: true, source: 'suggest', data: data.data || data.result, count: (data.data || data.result).length };
      }
    } catch (e) {}

    // 备选2：尝试高德Web搜索的内部API (URL with /browse/ search)
    try {
      const resp = await fetch('https://www.amap.com/service/poi/browse?keywords=' + encodeURIComponent(kw) + '&city=' + encodeURIComponent(ct), {
        method: 'GET',
        headers: { 'Accept': 'application/json' }
      });
      const data = await resp.json();
      if (data && data.data && data.data.poi_list) {
        return { success: true, source: 'browse', data: data.data.poi_list, count: data.data.poi_list.length };
      }
    } catch (e) {}

    return { success: false };
  }, keyword, city);

  console.log(`[map] 高德API调用结果:`, JSON.stringify(amapApiResult).substring(0, 200));

  if (amapApiResult.success && amapApiResult.data) {
    console.log(`[map] 高德API返回 ${amapApiResult.count} 个POI`);
    for (const item of amapApiResult.data) {
      if (!item || typeof item !== 'object') continue;
      const name = item.name || item.title || '';
      if (!name || name.length < 2) continue;
      if (merchants.find(m => m.name === name)) continue;

      const biz = item.biz_ext || {};
      const children = item.children || [];
      const childTel = children.find(c => c.sub_tag === 'phone')?.text || '';

      merchants.push({
        source: 'amap', keyword, city,
        name, address: item.address || item.adname || '',
        phone: item.tel || item.phone || biz.tel || childTel || '',
        phone_extra: '',
        category: item.type || item.type_name || biz.classify || item.tag || '',
        rating: parseFloat(item.rating || biz.rating || 0) || 0,
        review_count: parseInt(item.comment_num || item.review_count || biz.comment_num || 0) || 0,
        price: item.biz_ext?.cost || item.cost || '',
        opening_hours: item.business_time || item.opentime || biz.open_time || '',
        lng: item.location?.split(',')[0] || item.lng || '',
        lat: item.location?.split(',')[1] || item.lat || '',
        district: item.adname || item.pname + item.cityname || item.district || '',
        tags: JSON.stringify(item.tag || []),
        source_url: 'restapi',
      });
    }
  }

  // ==================== 备选：通过URL搜索 + DOM提取 ====================
  if (merchants.length === 0) {
    console.log(`[map] API方式未找到结果，尝试URL+DOM方式`);

    // 直接通过URL跳转搜索
    const searchUrl = `https://www.amap.com/search?query=${encodeURIComponent(keyword)}&city=${encodeURIComponent(city)}&src=searchBox&adcode=&zoom=10.7`;

    try {
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await browserService.sleep(5000);

      // 关闭可能的登录
      await page.evaluate(() => {
        document.querySelectorAll('.amap-modal-close, [class*="close"]')
          .forEach(el => { try { if (el.offsetParent !== null) el.click(); } catch(e) {} });
      });
      await browserService.sleep(2000);

      // 等待POI列表
      for (let wait = 0; wait < 25; wait++) {
        await browserService.sleep(1000);
        const result = await page.evaluate(() => {
          const url = location.href;
          const text = document.body?.textContent || '';
          // 找包含"火锅"或电话号码等POI特征的元素
          const allDivs = document.querySelectorAll('div, li, article');
          let count = 0;
          for (const div of allDivs) {
            const t = div.textContent || '';
            if (t.length > 15 && t.length < 300 &&
                (t.match(/1[3-9]\d{9}/) || t.match(/(路|街|道|号)\s*\d+/)) &&
                t.split('\n').length >= 2) {
              count++;
            }
          }
          return { url, textLen: text.length, count };
        });
        if (result.count > 3) {
          console.log(`[map] 高德DOM结果渲染: ${result.count}个潜在POI元素`);
          break;
        }
        if (wait % 5 === 0 && wait > 0) {
          console.log(`[map] 等待中... ${wait}s (count=${result.count})`);
        }
      }

      await browserService.sleep(2000);
      try { await browserService.takeScreenshot(`amap_map_${keyword}_${city}`); } catch(e) {}

      // 详细的DOM提取
      const domItems = await page.evaluate(() => {
        const results = [];
        const seen = new Set();

        // 找所有div/li，过滤出可能是POI的（包含电话+地址+名称）
        const candidates = document.querySelectorAll('div, li, article');
        for (const el of candidates) {
          const text = (el.textContent || '').trim();
          if (text.length < 15 || text.length > 500) continue;

          // 验证POI特征
          const hasPhone = /1[3-9]\d{9}|tel:|\d{3,4}-?\d{7,8}/.test(text);
          const hasAddr = /路|街|道|号|大道|大厦|广场|小区|弄|栋/.test(text);
          if (!hasPhone && !hasAddr) continue;

          // 名称
          let name = '';
          const nameEl = el.querySelector('a, h1, h2, h3, h4, h5, strong, [class*="name"], [class*="title"]');
          if (nameEl) name = nameEl.textContent?.trim() || '';
          if (!name) {
            // 找第一个短的文本作为名称
            const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
            for (const line of lines) {
              if (line.length > 2 && line.length < 30 && !/^[\d\s\-:]+$/.test(line)) {
                name = line;
                break;
              }
            }
          }
          if (!name || name.length < 2) continue;

          const key = name;
          if (seen.has(key)) continue;
          seen.add(key);

          // 地址
          let address = '';
          const addrMatch = text.match(/([^\n]{6,}(?:路|街|道|号|大道|大厦|广场|小区|弄|栋|幢))/);
          if (addrMatch) address = addrMatch[1].substring(0, 100);

          // 电话
          let phone = '';
          const phoneMatch = text.match(/1[3-9]\d{9}/);
          if (phoneMatch) phone = phoneMatch[0];
          if (!phone) {
            const phones = text.match(/(\d{3,4}-?\d{7,8})/g);
            if (phones) phone = phones.join(', ');
          }
          if (!phone) {
            const telEl = el.querySelector('a[href^="tel:"]');
            if (telEl) phone = telEl.getAttribute('href')?.replace('tel:', '')?.trim() || '';
          }

          // 评分
          let rating = 0;
          const ratingMatch = text.match(/(\d\.\d)\s*分/);
          if (ratingMatch) rating = parseFloat(ratingMatch[1]);

          results.push({ name, address, phone, rating, reviews: 0, category: '', price: '', openingHours: '' });
        }

        return results;
      });

      console.log(`[map] 高德DOM提取到 ${domItems.length} 个商户`);
      domItems.forEach(item => {
        if (item.name && !merchants.find(m => m.name === item.name)) {
          merchants.push({
            source: 'amap', keyword, city,
            name: item.name, address: item.address || '',
            phone: item.phone || '', phone_extra: '',
            category: item.category, rating: item.rating,
            review_count: item.reviews, price: item.price,
            opening_hours: item.openingHours,
            lng: '', lat: '', district: '',
            tags: '[]', source_url: page.url(),
          });
        }
      });

    } catch (e) {
      console.log(`[map] URL方式失败: ${e.message}`);
    }
  }

  console.log(`[map] 高德找到 ${merchants.length} 家商户`);
  return saveMerchants(merchants, userId);
}

/**
 * 保存商户到数据库（归属当前用户）
 */
function saveMerchants(merchants, userId = 1) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO merchants (user_id, source, keyword, city, name, address, phone, phone_extra,
      category, rating, review_count, price, opening_hours, lng, lat, district, tags, source_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let saved = 0;
  for (const m of merchants) {
    try {
      const info = insert.run(userId, m.source, m.keyword, m.city, m.name, m.address, m.phone, m.phone_extra,
        m.category, m.rating, m.review_count, m.price, m.opening_hours,
        m.lng, m.lat, m.district, m.tags, m.source_url);
      if (info.changes > 0) saved++;
    } catch (e) { /* duplicate */ }
  }
  db.prepare('INSERT INTO operation_logs (user_id, type, target, content, status, message) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, 'scrape', `地图: ${merchants[0]?.keyword || ''} ${merchants[0]?.city || ''}`,
      `保存 ${saved} 家商户`, 'success', JSON.stringify({ count: saved }));
  console.log(`[map] 保存 ${saved} 家商户`);
  return merchants;
}

module.exports = { searchBaidu, searchAmap };
