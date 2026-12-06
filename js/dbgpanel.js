/* 调试面板增强：可拖动 + 指令输入口（v111）
   - 面板本体由 js/app.js 渲染（#dbgPanel / .dbg-hd / #dbgBody），这里只做增量增强，不改它的渲染逻辑
   - 位置存 localStorage['guhai.dbgPos']；命令直接转给 js/devconsole.js 的 window.dev.exec
*/
(function () {
  'use strict';

  function injectStyle() {
    if (document.getElementById('dbgStyle')) return;
    var st = document.createElement('style');
    st.id = 'dbgStyle';
    st.textContent = [
      '#dbgPanel{position:fixed;left:10px;bottom:10px;min-width:280px;}',
      '#dbgPanel .dbg-hd{cursor:move;user-select:none;touch-action:none;}',
      '#dbgPanel .dbg-cmd{display:flex;gap:6px;padding:6px 8px;border-top:1px solid #1d2733;}',
      '#dbgPanel .dbg-cmd input{flex:1;min-width:0;background:#0b1016;border:1px solid #263241;color:#cfe3ff;font:12px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;padding:4px 6px;border-radius:4px;outline:none;}',
      '#dbgPanel .dbg-cmd input:focus{border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,.15);}',
      '#dbgPanel .dbg-cmd button{background:#1b2530;border:1px solid #2f3d4c;color:#9fc0e6;font:12px/1.4 ui-monospace,monospace;padding:4px 9px;border-radius:4px;cursor:pointer;}',
      '#dbgPanel .dbg-cmd button:hover{background:#243140;color:#cfe3ff;}',
      '#dbgPanel .dbg-calc{padding:6px 8px;border-top:1px solid #1d2733;font:11px/1.5 ui-monospace,monospace;color:#7f9dbb;}',
      '#dbgPanel .dbg-calc b{color:#cfe3ff;font-weight:600;}',
      '#dbgPanel .dbg-warn{color:#5f7488;}',
      '#dbgPanel .dbg-out{margin:0;padding:0 8px 8px;max-height:130px;overflow:auto;white-space:pre-wrap;word-break:break-all;font:11px/1.45 ui-monospace,monospace;color:#8fb4d8;}'
    ].join('\n');
    document.head.appendChild(st);
  }

  function buildCmdBox(p) {
    if (p.querySelector('.dbg-cmd')) return;
    var box = document.createElement('div');
    box.className = 'dbg-cmd';
    var inp = document.createElement('input');
    inp.id = 'dbgCmd';
    inp.autocomplete = 'off';
    inp.spellcheck = false;
    inp.placeholder = '指令：perf / co 600101 / why 12 / freeze etf';
    var btn = document.createElement('button');
    btn.id = 'dbgGo';
    btn.textContent = '执行';
    box.appendChild(inp); box.appendChild(btn);
    var outEl = document.createElement('pre');
    outEl.id = 'dbgOut';
    outEl.className = 'dbg-out';
    p.appendChild(box);
    p.appendChild(outEl);

    function run() {
      var cmd = (inp.value || '').trim();
      if (!cmd) return;
      var res;
      try {
        if (window.dev && typeof window.dev.exec === 'function') res = window.dev.exec(cmd);
        else res = '调试控制台未加载：请确认 js/devconsole.js 已引入；或按 Ctrl+Shift+D 打开控制台';
      } catch (e) { res = 'ERR ' + ((e && e.message) || e); }
      if (res === undefined || res === null || res === '') res = '（无输出）';
      outEl.textContent = '> ' + cmd + '\n' + res;
      outEl.scrollTop = 0;
    }
    btn.addEventListener('click', run);
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); run(); }
      if (e.key === 'Escape') { inp.blur(); }
    });
    // 上次用过的命令，↑ 直接取回
    var last = '';
    try { last = localStorage.getItem('guhai.dbgLastCmd') || ''; } catch (e2) {}
    if (last) inp.value = last;
    inp.addEventListener('keydown', function () {
      try { localStorage.setItem('guhai.dbgLastCmd', inp.value); } catch (e3) {}
    });
    window.dbgOut = function (t) { outEl.textContent = t; };
  }

  function makeDraggable(p, hd) {
    var POS = 'guhai.dbgPos';
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(POS) || 'null'); } catch (e) {}
    if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
      p.style.left = Math.max(0, Math.min(window.innerWidth - 120, saved.x)) + 'px';
      p.style.top = Math.max(0, Math.min(window.innerHeight - 60, saved.y)) + 'px';
      p.style.bottom = 'auto';
    }
    var drag = null;
    hd.addEventListener('pointerdown', function (e) {
      if (e.target && e.target.tagName === 'BUTTON') return;
      var r = p.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      p.style.left = r.left + 'px';
      p.style.top = r.top + 'px';
      p.style.bottom = 'auto';
      try { hd.setPointerCapture(e.pointerId); } catch (e2) {}
      e.preventDefault();
    });
    hd.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var x = Math.max(0, Math.min(window.innerWidth - 120, e.clientX - drag.dx));
      var y = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - drag.dy));
      p.style.left = x + 'px';
      p.style.top = y + 'px';
    });
    function end() {
      if (!drag) return;
      drag = null;
      var r = p.getBoundingClientRect();
      try { localStorage.setItem(POS, JSON.stringify({ x: r.left, y: r.top })); } catch (e) {}
    }
    hd.addEventListener('pointerup', end);
    hd.addEventListener('pointercancel', end);
    // 窗口变小后把面板拉回可见区
    window.addEventListener('resize', function () {
      var r = p.getBoundingClientRect();
      if (r.left > window.innerWidth - 80 || r.top > window.innerHeight - 40) {
        p.style.left = Math.max(8, window.innerWidth - 420) + 'px';
        p.style.top = Math.max(8, window.innerHeight - 320) + 'px';
        p.style.bottom = 'auto';
      }
    });
  }

  function waitWorld(cb) {
    var t0 = Date.now();
    (function poll() {
      if (window.dev && typeof window.dev.world === 'function' && window.dev.world()) { cb(); return; }
      if (Date.now() - t0 > 25000) return;
      setTimeout(poll, 300);
    })();
  }

  function init() {
    var p = document.getElementById('dbgPanel');
    if (!p) return;
    var hd = p.querySelector('.dbg-hd');
    if (!hd) return;
    injectStyle();
    buildCmdBox(p);
    makeDraggable(p, hd);

    // Ctrl+Shift+D 打开控制台时，也把「调试模式」写进偏好，让名词手册同步出现调试段
    window.addEventListener('keydown', function (e) {
      if (e.ctrlKey && e.shiftKey && (e.key === 'D' || e.key === 'd')) {
        try { localStorage.setItem('guhai.debug', '1'); } catch (e2) {}
      }
    }, true);

    // ---- 只读「计算」块：计算单元 / 帧率对账 / 吞吐（不读设备标识，不写系统）----
    if (!p.querySelector('#dbgCalc')) {
      var calc = document.createElement('div');
      calc.id = 'dbgCalc';
      calc.className = 'dbg-calc';
      p.appendChild(calc);

      var RAFN = { n: 0, t: 0, v: 0 };
      (function raf() { RAFN.n++; requestAnimationFrame(raf); })();

      function findPrefs() {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          try {
            var o = JSON.parse(localStorage.getItem(k) || 'null');
            if (o && typeof o === 'object' && typeof o.fps === 'number') return o;
          } catch (e) {}
        }
        return null;
      }
      var UNIT_NAME = { cpu: 'CPU（单线程）', igpu: '集显', dgpu: '独显' };
      var lastTick = -1, lastTickAt = 0, tickRate = 0;

      function renderCalc() {
        var now = performance.now();
        if (!RAFN.t) RAFN.t = now;
        if (now - RAFN.t >= 1000) { RAFN.v = Math.round(RAFN.n * 1000 / (now - RAFN.t)); RAFN.n = 0; RAFN.t = now; }

        var pf = findPrefs() || {};
        var setFps = pf.fps || 60;
        var unit = pf.compute || 'dgpu';
        var cap = unit === 'cpu' ? 1 : (unit === 'igpu' ? 1.5 : 2);

        var w = (window.dev && window.dev.world) ? window.dev.world() : null;
        var st = (w && w.stats) || {};
        var tk = st.tick || 0;
        if (lastTick >= 0 && now - lastTickAt > 250) { tickRate = (tk - lastTick) * 1000 / (now - lastTickAt); }
        if (tk !== lastTick && now - lastTickAt > 250) { lastTick = tk; lastTickAt = now; }

        var tms = st.tickMsLast != null ? st.tickMsLast : (st.tickMs && st.tickMs.length ? st.tickMs[st.tickMs.length - 1] : 0);
        var npc = w && w.npcs ? w.npcs.length : 0;

        // 渲染帧率的eff上限 = min(设定, RAF 回调频率, 1/tickMs)
        var byTick = tms > 0 ? 1000 / tms : 9999;
        var eff = Math.min(setFps, RAFN.v || setFps, byTick);

        var gl2 = '—';
        try {
          var cv = document.createElement('canvas');
          gl2 = cv.getContext('webgl2') ? '可用（本构建未启用）' : '不可用';
        } catch (e2) { gl2 = '探测失败'; }

        var lines = [];
        lines.push('<b>计算（只读）</b>');
        lines.push('算力分配  系统自动（本构建只有 CPU 单线程后端）');
        lines.push('  实际执行  主线程 CPU 单线程（本构建没有 GPU / 多线程后端）');
        lines.push('  核心数    ' + (navigator.hardwareConcurrency || '?') + ' 线程（只取数量，不读型号）');
        lines.push('  WebGL2    ' + gl2);
        lines.push('帧率      设定 ' + setFps + ' · RAF 回调 ' + (RAFN.v || '—') + ' · 受 tick 限 ' + (byTick > 999 ? '—' : byTick.toFixed(0)) + ' → 实际 ≤ ' + (eff > 999 ? '—' : eff.toFixed(0)));
        if (RAFN.v >= 20 && setFps > RAFN.v) lines.push('  ⚠ 设定高于浏览器 RAF 上限，多余档位不会生效');
        else if (RAFN.v > 0 && RAFN.v < 20) lines.push('  （RAF 采样不足，切换页面或后台时会失真）');
        lines.push('吞吐      tick ' + (tickRate ? tickRate.toFixed(1) : '0.0') + '/s · tick ' + (tms || 0).toFixed(2) + 'ms · CPU 占用 ' + (Math.min(100, tms * Math.max(0, tickRate) / 10).toFixed(1)) + '%');
        lines.push('  NPC ' + npc + ' · 估算决策 ' + Math.round(npc * Math.max(0, tickRate)) + '/s');
        // GPU：只取 renderer 串，默认脱敏成品牌；不读 vendor/device id，不做指纹拼装
        var gpu = '—';
        try {
          var gcv = document.createElement('canvas');
          var gl = gcv.getContext('webgl2') || gcv.getContext('webgl');
          if (gl) {
            var ext = gl.getExtension('WEBGL_debug_renderer_info');
            var raw = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
            var full = /[?&]gpu=full/.test(location.search) || localStorage.getItem('guhai.gpuFull') === '1';
            if (raw) {
              if (full) gpu = raw;
              else {
                var brand = /(nvidia|geforce|rtx|gtx|quadro)/i.test(raw) ? 'NVIDIA'
                  : /(amd|radeon)/i.test(raw) ? 'AMD/Radeon'
                  : /(intel|arc|iris|uhd)/i.test(raw) ? 'Intel'
                  : /(apple|m1|m2|m3|m4)/i.test(raw) ? 'Apple'
                  : /(adreno)/i.test(raw) ? 'Qualcomm Adreno'
                  : /(mali)/i.test(raw) ? 'ARM Mali'
                  : /(swiftshader|software|llvmpipe|basic render)/i.test(raw) ? '软件渲染（无 GPU 加速）' : '其他';
                gpu = brand + '（型号已折叠，?gpu=full 看原文）';
              }
            }
            var lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
          }
        } catch (eG) { gpu = '读取失败'; }
        lines.push('GPU 型号  ' + gpu);
        lines.push('CPU 型号  浏览器不提供（主频 / L3 缓存 / 命中率同样不提供）');
        var pf2 = window.__perf;
        if (pf2) lines.push('帧预算    预算 ' + pf2.budget.toFixed(1) + 'ms/帧 · 本轮 ' + pf2.used.toFixed(2) + 'ms · 步进 ' + pf2.ticks + ' 格 · 落后 ' + (pf2.backlog || 0).toFixed(1) + ' 格');
      try {
        var w0 = window.__app && window.__app.world ? window.__app.world() : null;
        if (w0 && w0.stats) {
          var dr = (w0.stats.moneyDriftRate || 0) * 100;
          lines.push('货币漂移  ' + (w0.stats.moneyDrift ? (w0.stats.moneyDrift / 100 / 1e6).toFixed(2) + 'M' : '0.00M') + ' · 占比 ' + dr.toFixed(3) + '% · 历史最大 ' + ((w0.stats.moneyDriftMax || 0) / 100 / 1e6).toFixed(2) + 'M');
        }
        if (w0 && w0.cum) {
          var f2 = function (v) { return v ? (v / 100 / 1e6).toFixed(2) + 'M' : '0'; };
          lines.push('累计：企业税 ' + f2(w0.cum.corptax || w0.cum.tax) + ' · 规费 ' + f2(w0.cum.fee) + ' · 链内成交 ' + f2(w0.cum.trade) + ' · 采购 ' + f2(w0.cum.procure));
        }
      } catch (e) {}
        lines.push('<span class="dbg-warn">只读：不读设备标识 / 不改系统 / 不上传</span>');
        calc.innerHTML = lines.join('<br>');
      }
      try { renderCalc(); } catch (eC) { calc.innerHTML = '<b>计算（只读）</b><br>读数失败：' + ((eC && eC.message) || eC); }
      setInterval(function () { try { renderCalc(); } catch (eD) { /* 只读块报错不影响主流程 */ } }, 500);
    }

    // ?dbg=1 —— 直接开调试模式（写偏好）并自动点「新游戏」，不打开 devconsole
    if (/[?&]dbg=1/.test(location.search)) {
      try { localStorage.setItem('guhai.debug', '1'); } catch (e4) {}
      try { p.classList.remove('hidden'); } catch (e5) {}
      var t0 = Date.now();
      (function poll() {
        if (window.dev && typeof window.dev.world === 'function' && window.dev.world()) return;
        if (Date.now() - t0 > 25000) return;
        var btns = document.querySelectorAll('button, .btn, .menu-btn');
        for (var i = 0; i < btns.length; i++) {
          if ((btns[i].textContent || '').trim() === '新游戏' && btns[i].offsetParent !== null) { btns[i].click(); break; }
        }
        setTimeout(poll, 400);
      })();
    }

    // ?dbgcmd=xxx —— 世界就绪后自动执行一条命令（自动化截图 / 排障用）
    var m = /[?&]dbgcmd=([^&]+)/.exec(location.search);
    if (m) {
      var cmd = decodeURIComponent(m[1].replace(/\+/g, ' '));
      var inp = document.getElementById('dbgCmd');
      if (inp) inp.value = cmd;
      waitWorld(function () {
        var btn = document.getElementById('dbgGo');
        if (btn) btn.click();
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
