/* ============================================================================
 * 股海 · 调试层（独立文件，唯一职责：观测，不参与游戏逻辑）
 *
 * 为什么单独一个文件：
 *   app.js 里有多层 IIFE，历史上多次出现"代码插进去却不在执行路径上"的事故
 *   （bindLevInline 静默不生效、idx/ind 白屏、调试面板不显示）。
 *   这里显式约定边界——只通过 window.__app 读数据、只往 #dbgPanel 写，
 *   于是"这段代码到底有没有跑"可以一眼验证。
 *
 * 入口：
 *   ?debug=1              打开右下角调试面板（也写进 localStorage）
 *   ?selftest=boot        启动后跑一遍自检，左上角出结果
 *   window.DBG            控制台接口
 * ==========================================================================*/
(function () {
  'use strict';

  var API = null;
  var ERRORS = [];
  var FPS = { n: 0, t: 0, v: 0 };
  (function rafLoop() { FPS.n++; requestAnimationFrame(rafLoop); })();
  var timer = null;

  window.addEventListener('error', function (e) {
    ERRORS.push({
      t: Date.now(),
      msg: (e.message || '') + ' @' + String(e.filename || '').split('/').pop() + ':' + e.lineno
    });
    if (ERRORS.length > 30) ERRORS.shift();
  });

  function app() { return API || (API = window.__app); }
  function world() { var a = app(); return a && a.world ? a.world() : null; }
  function sel() { var a = app(); return a && a.selected ? a.selected() : null; }
  function esc(s) { var a = app(); return a && a.esc ? a.esc(s) : String(s); }

  function debugOn() { return localStorage.getItem('guhai.debug') === '1'; }

  /* ---------------------------------------------------------------- 面板 */
  function ensurePanel() {
    var p = document.getElementById('dbgPanel');
    if (p) return p;
    p = document.createElement('div');
    p.id = 'dbgPanel';
    p.innerHTML = '<div class="dbg-hd"><b>DEBUG</b><span id="dbgTick"></span>' +
      '<button id="dbgClose" title="关闭">×</button></div>' +
      '<div class="dbg-body" id="dbgBody"></div>';
    document.body.appendChild(p);
    p.querySelector('#dbgClose').addEventListener('click', function () {
      localStorage.setItem('guhai.debug', '0');
      syncSetting();
    });
    return p;
  }

  /* ------------------------------------------------------- 不变量快照 */
  function check() {
    var w = world();
    if (!w) return [];
    var out = [];
    function add(k, v, ok) { out.push({ k: k, v: v, ok: !!ok }); }

    var diff = w._totalMoney() - w.stats.moneySupply;
    // 日终要求严格相等；日内资金正在池子之间搬运，允许 500 万元以内的瞬时差
    var tol = (w.phase >= 24 || w.phase === 0) ? 1000 : 500000000;
    var okM = Math.abs(diff) < tol;
    add('M 守恒' + (tol > 1000 ? '(日内)' : '(日终)'),
      okM ? 'OK' : (I.money(diff)), okM);

    var neg = 0, badPx = 0, cross = 0;
    for (var i = 0; i < w.npcs.length; i++) {
      var n = w.npcs[i];
      if (!n.dead && n.cash < 0 && !n.marginMax) neg++;
    }
    for (var j = 0; j < w.stocks.length; j++) {
      var s = w.stocks[j];
      if (s.removed) continue;
      if (!(s.price > 0) || s.price % 1 !== 0) badPx++;
      var b = s.book.bestBid(), a2 = s.book.bestAsk();
      if (b && a2 && b >= a2) cross++;
    }
    add('负现金 NPC', neg, neg === 0);
    add('坏价格', badPx, badPx === 0);
    add('交叉盘口', cross, cross === 0);

    var s0 = sel();
    add('年报快照', s0 && s0.halfs ? (s0.halfs.length + ' 份') : '—', true);
    add('合同无客户', (w.co ? w.co.contracts.filter(function (c) { return !('cust' in c); }).length : 0), true);
    add('基金/银行', (w.funds ? w.funds.length : 0) + ' / ' + (w.banks ? w.banks.length : 0), true);
    return out;
  }

  /* ------------------------------------------------------------ 渲染 */
  function render() {
    var p = ensurePanel();
    p.classList.toggle('hidden', !debugOn());
    if (!debugOn()) return;

    var w = world(), a = app();
    if (!w) { p.querySelector('#dbgBody').textContent = 'world 未就绪'; return; }

    var now = performance.now();
    if (!FPS.t) FPS.t = now;
    if (now - FPS.t >= 1000) { FPS.v = Math.round(FPS.n * 1000 / (now - FPS.t)); FPS.n = 0; FPS.t = now; }

    var s = sel();
    var rows = [
      ['day / phase', w.day + ' / ' + w.phase + '　' + (a.S && a.S.phaseClock ? a.S.phaseClock(w.phase) : '')],
      ['tick', w.tick],
      ['M', a.I ? a.I.money(w.stats.moneySupply) : w.stats.moneySupply],
      ['index', (w.stats.index || 0).toFixed(2)],
      ['股票 / NPC', w.stocks.length + ' / ' + w.npcs.length],
      ['选中', s ? s.code + ' ' + s.zh : '—'],
      ['FPS(RAF)', FPS.v || '—'],
      ['ms/日', w.stats.msPerDay ? w.stats.msPerDay.toFixed(2) : '—']
    ];

    var h = '<table class="dbg-tb">';
    for (var i = 0; i < rows.length; i++) {
      h += '<tr><td>' + rows[i][0] + '</td><td>' + rows[i][1] + '</td></tr>';
    }
    h += '</table><div class="dbg-sec">不变量</div><table class="dbg-tb">';
    var ck = check();
    for (var k = 0; k < ck.length; k++) {
      h += '<tr class="' + (ck[k].ok ? 'ok' : 'bad') + '"><td>' + ck[k].k + '</td><td>' + ck[k].v + '</td></tr>';
    }
    h += '</table>';
    if (ERRORS.length) {
      h += '<div class="dbg-sec">错误 ' + ERRORS.length + '</div><div class="dbg-errs">';
      var tail = ERRORS.slice(-5);
      for (var e = 0; e < tail.length; e++) h += '<div>' + esc(tail[e].msg) + '</div>';
      h += '</div>';
    }
    p.querySelector('#dbgBody').innerHTML = h;
    p.querySelector('#dbgTick').textContent = w.day + 'D ' + (a.S && a.S.phaseClock ? a.S.phaseClock(w.phase) : '');
  }

  /* -------------------------------------------------- 设置面板里的开关 */
  function syncSetting() {
    var seg = document.getElementById('setDebug');
    if (!seg) return;
    var on = debugOn();
    var btns = seg.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('on', (btns[i].getAttribute('data-v') === '1') === on);
    }
    if (!seg.__bound) {
      seg.__bound = true;
      seg.addEventListener('click', function (ev) {
        var b = ev.target.closest('button');
        if (!b) return;
        localStorage.setItem('guhai.debug', b.getAttribute('data-v') === '1' ? '1' : '0');
        syncSetting();
        render();
      });
    }
  }

  /* -------------------------------------------------------- 启动自检 */
  function forceNewSector() {
    var A = window.__app; if (!A) return;
    var w = A.world && A.world(); if (!w) return;
    try {
      var r = w._birthSector();
      window.__newSec = r ? (r.zh + '/' + r.key) : 'null';
      if (A.render) { A.render('sectors'); A.render('list'); }
    } catch (e) { window.__newSec = 'ERR ' + ((e && e.message) || e); }
  }

  function bootTest() {
    var a = app();
    var checks = [];
    function ck(name, fn) {
      try {
        var r = fn();
        checks.push([name, (r === true) ? 'OK' : ('FAIL ' + (r || ''))]);
      } catch (e) {
        checks.push([name, 'ERR ' + ((e && e.message) || e)]);
      }
    }

    var ids = ['stockList', 'chart', 'bookAsks', 'bookBids', 'bookTape', 'detailBody',
      'ticketInfo', 'btnSubmit', 'inpPrice', 'inpQty', 'myEquity', 'top1List',
      'newsList', 'railTabs', 'stStats'];
    ck('DOM 节点', function () {
      var miss = ids.filter(function (i) { return !document.getElementById(i); });
      return miss.length ? ('缺 ' + miss.join(',')) : true;
    });
    ck('__app 接口', function () {
      if (!a) return 'window.__app 不存在';
      return (a.render && a.world && a.selected) ? true : '缺少关键方法';
    });
    ['list', 'chart', 'book', 'detail', 'top1', 'events'].forEach(function (n) {
      ck('render.' + n, function () { return a && a.render(n) === false ? '返回 false' : true; });
    });
    ck('年报渲染', function () {
      var s = sel();
      if (!s) return '无选中股';
      if (!s.halfs || !s.halfs.length) return '无快照';
      return true;
    });
    ck('M 守恒', function () {
      var w = world(); if (!w) return '无 world';
      var d = w._totalMoney() - w.stats.moneySupply;
      var tol2 = (w.phase >= 24 || w.phase === 0) ? 1000 : 500000000;
      return Math.abs(d) < tol2 ? true : ('偏差 ' + I.money(d));
    });
    ck('调试面板', function () {
      localStorage.setItem('guhai.debug', '1');
      render();
      var p = document.getElementById('dbgPanel');
      if (!p) return '节点不存在';
      return p.classList.contains('hidden') ? '仍隐藏' : true;
    });

    var bad = checks.filter(function (c) { return c[1] !== 'OK'; });
    var el = document.getElementById('bootTest') || document.createElement('div');
    el.id = 'bootTest';
    el.style.cssText = 'position:fixed;left:12px;top:12px;z-index:9999;background:rgba(8,12,18,.97);' +
      'border:1px solid ' + (bad.length ? '#e5484d' : '#2f9e77') + ';border-radius:8px;padding:8px 10px;' +
      'font:11px/1.6 ui-monospace,Consolas,monospace;color:#c8d2de;max-width:520px;';
    el.innerHTML = '<b style="color:' + (bad.length ? '#e5484d' : '#2f9e77') + '">启动自检 ' +
      (bad.length ? ('× ' + bad.length) : '全部通过') + '</b>' +
      checks.map(function (c) {
        return '<div>' + (c[1] === 'OK' ? '✓' : '✗') + ' ' + c[0] +
          ' <span style="color:' + (c[1] === 'OK' ? '#7d8a99' : '#e5484d') + '">' + c[1] + '</span></div>';
      }).join('');
    if (!el.parentNode) document.body.appendChild(el);
    window.__bootTest = checks;
    return checks;
  }

  /* ------------------------------------------------------------ 入口 */
  function start() {
    var q = location.search || '';
    if (q.indexOf('debug=1') >= 0) localStorage.setItem('guhai.debug', '1');
    if (q.indexOf('debug=0') >= 0) localStorage.setItem('guhai.debug', '0');

    // 面板：只要开着就每秒刷一次（不接入主渲染循环，互不干扰）
    if (timer) clearInterval(timer);
    timer = setInterval(function () {
      try { render(); syncSetting(); } catch (e) { /* 观测层自身永不抛出 */ }
    }, 500);
    render();
    syncSetting();

    if (q.indexOf('selftest=boot') >= 0) {
      var tries = 0;
      (function waitReady() {
        if (app() && world()) { setTimeout(bootTest, 600); return; }
        if (tries++ < 40) setTimeout(waitReady, 250);
      })();
    }
  }

  window.__dbgExt = true;
  if (/[?&]newsec=1/.test(location.search)) setTimeout(forceNewSector, 1500);

  window.DBG = {
    on: function () { localStorage.setItem('guhai.debug', '1'); render(); },
    off: function () { localStorage.setItem('guhai.debug', '0'); render(); },
    check: check,
    errs: function () { return ERRORS.slice(); },
    api: function () { return app(); },
    test: bootTest
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
