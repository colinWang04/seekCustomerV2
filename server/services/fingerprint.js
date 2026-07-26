/**
 * 浏览器指纹持久化模块
 *
 * 核心思路：小红书 a1 cookie 编码了浏览器指纹（WebGL/Canvas/Audio）。
 * 浏览器重启后这些值可能变化 → a1 失效 → 发布页 401。
 * 本模块在首次登录时采集指纹参数并入库，之后每次建页面时注入固定值。
 */

/**
 * 从当前页面采集指纹参数（WebGL / Canvas 种子 / Audio 种子 / navigator / screen）
 * @param {import('puppeteer').Page} page
 * @returns {Promise<Object>} 指纹对象
 */
async function collectFingerprint(page) {
  const fp = await page.evaluate(() => {
    // ---- WebGL renderer & vendor ----
    let webglVendor = '';
    let webglRenderer = '';
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (gl) {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          webglVendor = gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || '';
          webglRenderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '';
        }
      }
    } catch (e) { /* ignore */ }

    // ---- navigator 属性 ----
    const nav = {
      platform: navigator.platform || '',
      hardwareConcurrency: navigator.hardwareConcurrency || 0,
      deviceMemory: navigator.deviceMemory || 0,
      maxTouchPoints: navigator.maxTouchPoints || 0,
      vendor: navigator.vendor || '',
    };

    // ---- screen ----
    const scr = {
      width: screen.width,
      height: screen.height,
      colorDepth: screen.colorDepth,
      pixelDepth: screen.pixelDepth,
    };

    return { webglVendor, webglRenderer, nav, scr };
  });

  // 生成固定的噪声种子（首次生成后永久不变）
  const canvasSeed = Math.floor(Math.random() * 1e9);
  const audioSeed = Math.floor(Math.random() * 1e9);

  return {
    webgl: { vendor: fp.webglVendor, renderer: fp.webglRenderer },
    canvas: { seed: canvasSeed },
    audio: { seed: audioSeed },
    navigator: fp.nav,
    screen: fp.scr,
    collectedAt: new Date().toISOString(),
  };
}

/**
 * 解析指纹 JSON 字符串（兼容旧字段命名）
 * @param {string|null} jsonStr
 * @returns {Object|null}
 */
function parseFingerprint(jsonStr) {
  if (!jsonStr) return null;
  try {
    return JSON.parse(jsonStr);
  } catch (e) {
    return null;
  }
}

/**
 * 生成写入当前指纹噪声种子的 canvas 修补脚本（IIFE 字符串，可直接注入）
 * @param {number} seed
 * @returns {string}
 */
function buildCanvasPatch(seed) {
  // 固定噪声生成函数：基于 (x, y, seed) 产生稳定的偏差
  return `
(function () {
  var _seed = ${seed};
  function _fpNoise(x, y, s) {
    var h = (s * 374761393 + x * 668265263 + y * 144611297) >>> 0;
    h = ((h ^ (h >> 13)) * 1274126177) >>> 0;
    return (h ^ (h >> 16)) % 3;
  }
  var _origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  var _origToBlob = HTMLCanvasElement.prototype.toBlob;
  var _origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
  HTMLCanvasElement.prototype.toDataURL = function () {
    var ctx = this.getContext('2d');
    if (ctx) {
      var d = ctx.getImageData(0, 0, Math.min(10, this.width), Math.min(10, this.height));
      for (var i = 0; i < d.data.length; i += 4) {
        var x = Math.floor((i / 4) % d.width);
        var y = Math.floor((i / 4) / d.width);
        d.data[i] = Math.min(255, Math.max(0, d.data[i] + _fpNoise(x, y, _seed)));
      }
      ctx.putImageData(d, 0, 0);
    }
    return _origToDataURL.apply(this, arguments);
  };
  HTMLCanvasElement.prototype.toBlob = function () {
    var ctx = this.getContext('2d');
    if (ctx) {
      var d = ctx.getImageData(0, 0, Math.min(10, this.width), Math.min(10, this.height));
      for (var i = 0; i < d.data.length; i += 4) {
        var x = Math.floor((i / 4) % d.width);
        var y = Math.floor((i / 4) / d.width);
        d.data[i] = Math.min(255, Math.max(0, d.data[i] + _fpNoise(x, y, _seed)));
      }
      ctx.putImageData(d, 0, 0);
    }
    return _origToBlob.apply(this, arguments);
  };
  CanvasRenderingContext2D.prototype.getImageData = function () {
    var d = _origGetImageData.apply(this, arguments);
    for (var i = 0; i < d.data.length; i += 4) {
      var x = Math.floor((i / 4) % d.width);
      var y = Math.floor((i / 4) / d.width);
      d.data[i] = Math.min(255, Math.max(0, d.data[i] + _fpNoise(x, y, _seed)));
    }
    return d;
  };
})();
`.trim();
}

/**
 * 生成写入固定 WebGL 参数的修补脚本
 * @param {string} vendor
 * @param {string} renderer
 * @returns {string}
 */
function buildWebGLPatch(vendor, renderer) {
  return `
(function () {
  var _vw = '${vendor.replace(/'/g, "\\'")}';
  var _vr = '${renderer.replace(/'/g, "\\'")}';
  var _getParam = WebGLRenderingContext.prototype.getParameter;
  WebGLRenderingContext.prototype.getParameter = function (p) {
    var d = null;
    try {
      var dbg = this.getExtension('WEBGL_debug_renderer_info');
      if (dbg && p === dbg.UNMASKED_VENDOR_WEBGL) return _vw;
      if (dbg && p === dbg.UNMASKED_RENDERER_WEBGL) return _vr;
    } catch (e) {}
    return _getParam.call(this, p);
  };
  if (typeof WebGL2RenderingContext !== 'undefined') {
    var _getParam2 = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (p) {
      try {
        var dbg = this.getExtension('WEBGL_debug_renderer_info');
        if (dbg && p === dbg.UNMASKED_VENDOR_WEBGL) return _vw;
        if (dbg && p === dbg.UNMASKED_RENDERER_WEBGL) return _vr;
      } catch (e) {}
      return _getParam2.call(this, p);
    };
  }
})();
`.trim();
}

/**
 * 生成 AudioContext 噪声修补脚本（固定 seed）
 * @param {number} seed
 * @returns {string}
 */
function buildAudioPatch(seed) {
  return `
(function () {
  var _seed = ${seed};
  var _origCc = AudioContext || webkitAudioContext;
  if (!_origCc) return;
  var _origCreateOsc = _origCc.prototype.createOscillator;
  var _origCreateDyn = _origCc.prototype.createDynamicsCompressor;
  if (_origCreateOsc) {
    _origCc.prototype.createOscillator = function () {
      var osc = _origCreateOsc.call(this);
      var _origChannelData = AudioBuffer.prototype.getChannelData;
      if (_origChannelData) {
        AudioBuffer.prototype.getChannelData = function (ch) {
          var d = _origChannelData.call(this, ch);
          for (var i = 0; i < Math.min(10, d.length); i++) {
            d[i] += (Math.sin(_seed * (i + 1) * 0.001) * 1e-8);
          }
          return d;
        };
      }
      return osc;
    };
  }
})();
`.trim();
}

/**
 * 生成 navigator / screen 属性锁定脚本
 * @param {Object} nav  - { platform, hardwareConcurrency, deviceMemory, maxTouchPoints, vendor }
 * @param {Object} scr  - { width, height, colorDepth, pixelDepth }
 * @returns {string}
 */
function buildNavigatorPatch(nav, scr) {
  const patches = [];
  const navPair = {
    platform: nav.platform,
    hardwareConcurrency: nav.hardwareConcurrency,
    deviceMemory: nav.deviceMemory,
    maxTouchPoints: nav.maxTouchPoints,
    vendor: nav.vendor,
  };
  for (const [k, v] of Object.entries(navPair)) {
    if (v !== undefined && v !== null && v !== '' && v !== 0) {
      patches.push(
        `Object.defineProperty(navigator, '${k}', { get: function() { return ${JSON.stringify(v)}; } });`
      );
    }
  }
  // screen
  if (scr && scr.width) {
    patches.push(`Object.defineProperty(screen, 'width', { get: function() { return ${scr.width}; } });`);
    patches.push(`Object.defineProperty(screen, 'height', { get: function() { return ${scr.height}; } });`);
    patches.push(`Object.defineProperty(screen, 'availWidth', { get: function() { return ${scr.width}; } });`);
    patches.push(`Object.defineProperty(screen, 'availHeight', { get: function() { return ${scr.height - 40}; } });`);
    patches.push(`Object.defineProperty(screen, 'colorDepth', { get: function() { return ${scr.colorDepth || 24}; } });`);
    patches.push(`Object.defineProperty(screen, 'pixelDepth', { get: function() { return ${scr.pixelDepth || 24}; } });`);
  }
  // navigator.languages
  patches.push(`Object.defineProperty(navigator, 'languages', { get: function() { return ['zh-CN', 'zh', 'en']; } });`);
  // navigator.plugins — 注入标准 PluginArray
  patches.push(`
  (function() {
    if (navigator.plugins && navigator.plugins.length > 0) return;
    var _plugins = [
      { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format', length: 1 },
      { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '', length: 1 },
      { name: 'Native Client', filename: 'internal-nacl-plugin', description: '', length: 2 }
    ];
    Object.defineProperty(navigator, 'plugins', {
      get: function() {
        var arr = Object.create(PluginArray.prototype);
        _plugins.forEach(function(p, i) { arr[i] = p; });
        Object.defineProperty(arr, 'length', { value: _plugins.length });
        arr.item = function(i) { return _plugins[i] || null; };
        arr.namedItem = function(name) { return _plugins.find(function(p) { return p.name === name; }) || null; };
        return arr;
      }
    });
  })();
  `.trim());
  // window.chrome
  patches.push(`
  (function() {
    if (typeof chrome === 'undefined') {
      window.chrome = {
        runtime: { connect: function() {}, sendMessage: function() {}, onConnect: { addListener: function() {} } },
        loadTimes: function() { return {}; },
        csi: function() { return {}; },
        app: {}
      };
    }
  })();
  `.trim());
  return patches.join('\n');
}

/**
 * 根据指纹对象构建完整的注入脚本（IIFE 字符串，一行或多行）
 * @param {Object} fingerprint — collectFingerprint 返回的对象
 * @returns {string}
 */
function buildFingerprintScript(fingerprint) {
  if (!fingerprint) return '';
  const parts = [];

  // WebGL 固定 vendor/renderer
  if (fingerprint.webgl && fingerprint.webgl.renderer) {
    parts.push(buildWebGLPatch(fingerprint.webgl.vendor, fingerprint.webgl.renderer));
  }

  // Canvas 噪声种子
  if (fingerprint.canvas && fingerprint.canvas.seed != null) {
    parts.push(buildCanvasPatch(fingerprint.canvas.seed));
  }

  // Audio 噪声种子
  if (fingerprint.audio && fingerprint.audio.seed != null) {
    parts.push(buildAudioPatch(fingerprint.audio.seed));
  }

  // navigator + screen + chrome + plugins
  if (fingerprint.navigator || fingerprint.screen) {
    parts.push(buildNavigatorPatch(fingerprint.navigator || {}, fingerprint.screen || {}));
  }

  return parts.join('\n');
}

/**
 * 向 Page 注入指纹脚本（在页面任何 JS 执行前生效，Playwright 用 addInitScript）
 * @param {import('playwright').Page} page
 * @param {Object|null} fingerprint — 指纹对象，null 则跳过
 */
async function injectFingerprint(page, fingerprint) {
  if (!fingerprint) {
    console.log('[fingerprint] 无指纹数据，跳过注入');
    return;
  }
  const script = buildFingerprintScript(fingerprint);
  if (!script) {
    console.log('[fingerprint] 指纹脚本为空，跳过注入');
    return;
  }
  try {
    await page.addInitScript(script);
    const dims = [
      fingerprint.webgl?.renderer ? 1 : 0,
      fingerprint.canvas?.seed != null ? 1 : 0,
      fingerprint.audio?.seed != null ? 1 : 0,
      fingerprint.navigator ? 1 : 0,
    ].reduce((a, b) => a + b, 0);
    console.log(`[fingerprint] 指纹已注入, ${dims} 个维度覆盖`);
  } catch (e) {
    console.warn('[fingerprint] 指纹注入失败（不影响业务）:', e.message);
  }
}

module.exports = {
  collectFingerprint,
  parseFingerprint,
  buildFingerprintScript,
  injectFingerprint,
};
