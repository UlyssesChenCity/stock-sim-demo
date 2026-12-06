/* 股海 · 界面层：只读 SimCore 的状态，绝不反过来改它 */
(function () {
  window.onerror = function (m, src, line, col) {
    document.title = 'ERR ' + m + ' @' + line + ':' + col;
    return false;
  };
  'use strict';

  var S = window.StockSim;
  var I = window.I18N;
  var t = I.t;

  var world = null;
  var selected = null;
  var listTab = 'all';
  var detailTab = 'financials';
  var chartMode = (function(){var m=(location.search.match(/[?&]chart=(min|day|week|month)/)||[])[1];return m||'min';})();   // min 分时 | day 日K | week 周K | month 月K
  var chartRange = 90;     // 显示最近多少个交易日，0 = 全部
  // 自选：只存 id，和是否持仓无关；刷新页面后还在
  var watch = (function () {
    try { return JSON.parse(localStorage.getItem('guhai.watch') || '{}') || {}; }
    catch (e) { return {}; }
  })();
  function saveWatch() {
    try { localStorage.setItem('guhai.watch', JSON.stringify(watch)); } catch (e) { /* ignore */ }
  }
  var viewFundId = null;   // 基金面板当前看的是哪一只
  var running = false;
  var side = 'buy';
  var filter = '';
  var sectorFilter = null;     // 选中的行业板块，null = 全部
  var viewSector = null;       // 图表正在展示的板块指数，null = 展示个股
  var boardFilter = 'all';     // all | main | chinext | star
  var top1Expanded = false;
  var rankTab = 'wealth';
  var fundSig = '';
  var lastRender = 0;
  var playerDayStart = 0;
  var lastDay = -1;
  var basket = [];
  var listSig = '';
  var listSigTs = 0;
  var rowCache = {};
  var top1Sig = '';
  var top1Cells = [];
  var posSig = '';
  var posRefs = {};
  var ordSig = '';
  var newsSig = '';
  var fundMode = false;
  var pref = {
    lang: 'zh', speed: 1, fps: 60, aggr: 1, event: 1,
    startCash: 500000000, npcCount: 10000, maxFunds: 10, ipo: 1, delist: 1,
    ipoProb: 0.30, ipoCount: 1, ipoScale: 'mid',
    mood: 'neutral', allowShort: 1, marginLevel: 1, feeLevel: 1, divBase: 0.6, moneyGrowth: 0.045,
    popup: 1, tips: 1,
    musicVol: 40, sfxVol: 60, musicOn: true,
    showChartBars: 90
  };
  var prefLoaded = false;
  var started = false;

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, html) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (html !== undefined) d.innerHTML = html;
    return d;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function dispName(a) {
    var lang = I.getLang();
    if (a.isFund) return a.name;
    if (!a.name) return lang === 'zh' ? ('投资者 #' + a.id) : ('Investor #' + a.id);
    return lang === 'zh' ? (a.nameZh || a.name) : (a.nameEn || a.name);
  }

  function cls(x) {
    if (window.Util) return window.Util.cls(x); return x > 0 ? 'up' : (x < 0 ? 'down' : 'flat'); }

  var LOT = S.LOT;

  // ---------------------------------------------------------------- world
  /* ===== 开局预热：从第 0 天快速模拟 120 个交易日（分帧，不卡死） ===== */
  var WARM_DAYS = 120;
  function warmOverlay(show, pct, text) {
    var el = document.getElementById('warmMask');
    if (!el) {
      el = document.createElement('div');
      el.id = 'warmMask';
      el.style.cssText = 'position:fixed;inset:0;z-index:9000;background:#0b1118;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;font-family:inherit;color:#c9d6e6';
      el.innerHTML = '<div style="font-size:15px;letter-spacing:.08em">' + t('warmGen') + '</div>' +
        '<div style="width:340px;height:6px;border-radius:4px;background:#1a2431;overflow:hidden"><i id="warmBar" style="display:block;height:100%;width:0;background:linear-gradient(90deg,#2f6fd0,#4aa3ff);transition:width .12s linear"></i></div>' +
        '<div id="warmTxt" style="font-size:12px;color:#7d8b9c"></div>';
      document.body.appendChild(el);
    }
    el.style.display = show ? 'flex' : 'none';
    if (pct != null) {
      var bar = document.getElementById('warmBar');
      if (bar) bar.style.width = Math.round(pct * 100) + '%';
    }
    if (text != null) {
      var tx = document.getElementById('warmTxt');
      if (tx) tx.textContent = text;
    }
  }
  function startWarmup() {
    var total = WARM_DAYS * 24, done = 0, t0 = Date.now();
    warmOverlay(true, 0, '0 / ' + total + ' 格');
    function tick() {
      var sliceStart = Date.now();
      while (done < total && Date.now() - sliceStart < 14) {
        world.step();
        done++;
      }
      var pct = done / total;
      warmOverlay(true, pct, Math.round(done / 24) + ' / ' + WARM_DAYS + ' ' + t('dayN'));
      if (done < total) {
        requestAnimationFrame(tick);
      } else {
        lastDay = world.day;
        playerDayStart = world.player.equity();
        listSig = ''; top1Sig = ''; detailSig = '';
        renderAll();
        warmOverlay(false);
        toast(t('warmDone', { n: WARM_DAYS }));
      }
    }
    requestAnimationFrame(tick);
  }
  function newWorld(seed) {
   try { return newWorldBody(seed); } catch (e) { window.__newWorldErr = (e && e.message) || String(e); throw e; }
  }

  function newWorldBody(seed) {
    if (!seed) { var _sm = (location.search || '').match(/[?&]seed=(\d+)/); if (_sm) seed = parseInt(_sm[1], 10); }
    var opts = {
      seed: seed || 20261115,
      population: pref.npcCount || 10000,
      warmup: 0,
      aggr: pref.aggr, eventMul: pref.event,
      ipo: !!pref.ipo, delist: !!pref.delist,
      maxFunds: pref.maxFunds,
      ipoProb: pref.ipoProb, ipoCount: pref.ipoCount, ipoScale: pref.ipoScale,
      mood: pref.mood, allowShort: !!pref.allowShort, marginLevel: pref.marginLevel,
      feeLevel: pref.feeLevel, divBase: pref.divBase, moneyGrowth: pref.moneyGrowth, moneyGrowth: pref.moneyGrowth,
      playerCash: (pref.startCash === undefined || pref.startCash === null) ? 500000000 : pref.startCash
    };
    world = new S.World(opts);
    window.__world = world;
    selected = world.stocks[0];
    playerDayStart = world.player.equity();
    lastDay = world.day;
    basket = [];
    listSig = '';
    top1Sig = '';
    rowCache = {};
    setOppPrice();
    renderAll();
    startWarmup();
  }

  function playerDeposits() {
    var v = 0, p = world.player;
    var banks = world.banks || (world.bank ? [world.bank] : []);
    for (var i = 0; i < banks.length; i++) {
      var ds = banks[i].deposits || [];
      for (var j = 0; j < ds.length; j++) if (ds[j].owner === p.id) v += ds[j].amount;
    }
    return v;
  }
  function playerEquity() {
    var p = world.player, v = p.cash;
    p.positions.forEach(function (pos) {
      var s = world.byId.get(pos.id);
      if (s) v += pos.qty * s.price;
    });
    v += playerDeposits();
    return v;
  }

  function playerPosValue() {
    var p = world.player, v = 0;
    p.positions.forEach(function (pos) {
      var s = world.byId.get(pos.id);
      if (s) v += pos.qty * s.price;
    });
    return v;
  }

  // ---------------------------------------------------------------- loop
  function stepOnce() {
    world.step();
    if (world.day !== lastDay) { lastDay = world.day; playerDayStart = playerEquity(); }
  }

  // 1× 速度：现实 3 秒 = 游戏里 1 小时 = 6 格（每格 10 分钟）→ 一格 500ms
  // 一个交易日 4 小时 = 24 格 = 现实 12 秒
  var PHASE_MS_1X = 500;
  var speed = 1;
  var phaseAcc = 0;
  var lastFrameTs = 0;

  function frame(ts) {
    try { frameBody(ts); } catch (e) { window.__frameErr = (e && e.message) || String(e); }
    requestAnimationFrame(frame);
  }

  function frameBody(ts) {
    if (!lastFrameTs) lastFrameTs = ts;
    var dt = Math.min(250, ts - lastFrameTs);
    lastFrameTs = ts;

    if (running && world) {
      var stepMs = PHASE_MS_1X / speed;
      phaseAcc += dt;
      // 积压上限：最多允许落后 480 格，避免高倍速下 phaseAcc 无限增长
      if (phaseAcc > stepMs * 480) phaseAcc = stepMs * 480;
      var guard = 0;
      // 模拟预算：每帧最多占用这么多毫秒，剩下的时间留给渲染和输入
      var budgetMs = (pref.simBudget || 6);
      var bt = performance.now();
      while (phaseAcc >= stepMs && guard++ < 240) {
        stepOnce();
        phaseAcc -= stepMs;
        if (performance.now() - bt >= budgetMs) break;
      }
      window.__perf = { budget: budgetMs, used: performance.now() - bt, ticks: guard, backlog: phaseAcc / stepMs };
    } else {
      phaseAcc = 0;
      window.__perf = { budget: 0, used: 0, ticks: 0, backlog: 0 };
    }

    if (ts - lastRender > Math.max(16, 1000 / (pref.fps || 60))) {
      lastRender = ts;
      renderAll();
    }
  }

  // 板块指数网格：点一下只看这个行业的公司
  function renderSectors() {
    var box = $('sectorGrid');
    if (!box || !world.sectorIdx) return;
    var lang = I.getLang();
    var keys = Object.keys(S.SECTORS).filter(function (k) { return world.sectorIdx[k]; });
    keys.sort(function (a, b) { return world.sectorIdx[b].value - world.sectorIdx[a].value; });
    var sig = keys.join(',') + '|' + lang;
    if (box.dataset.sig !== sig) {
      box.dataset.sig = sig;
      box.innerHTML = keys.map(function (k) {
        var d = S.SECTORS[k];
        var st0 = world.sectorIdx[k];
        var barW = Math.min(100, Math.abs(st0.chg || 0) * 100 * 6 + 6);
        return '<div class="sector-cell ' + cls(st0.chg) + '" data-sector="' + k + '">' +
          '<span class="nm">' + esc(lang === 'zh' ? d.zh : d.en) + '</span>' +
          '<span class="v"></span></div>';
      }).join('');
      box.querySelectorAll('.sector-cell').forEach(function (c) {
        c.title = t('sectorHint');
      });
    }
    var cells = box.children;
    for (var i = 0; i < cells.length; i++) {
      var k2 = cells[i].dataset.sector;
      var it = world.sectorIdx[k2];
      if (!it) continue;
      var v = cells[i].children[1];
      v.textContent = it.value.toFixed(1);
      v.className = 'v ' + cls(it.chg);
      cells[i].title = (I.getLang() === 'zh' ? S.SECTORS[k2].zh : S.SECTORS[k2].en) +
        ' ' + it.value.toFixed(1) + '  ' + I.pct(it.chg) + '  ·  ' + t('sectorHint');
      cells[i].classList.toggle('sel', sectorFilter === k2);
    }
    var clr = $('btnSectorClear');
    if (clr) clr.classList.toggle('hidden', !sectorFilter);
  }

  // 按住鼠标时不重建 DOM：否则 mousedown 与 mouseup 落在不同节点上，click 永远不触发
  var uiHold = false, uiHoldTimer = 0;
  document.addEventListener('mousedown', function () {
    uiHold = true;
    clearTimeout(uiHoldTimer);
    uiHoldTimer = setTimeout(function () { uiHold = false; }, 1600);
  }, true);
  document.addEventListener('mouseup', function () { uiHold = false; }, true);
  window.addEventListener('blur', function () { uiHold = false; });

  function syncIdxMode() {
    var mid = document.querySelector('.col-mid');
    if (mid) mid.classList.toggle('idx-mode', !!viewSector);
    var lg = $('chartLegend');
    if (viewSector && lg) lg.textContent = viewSector === '__index' ? t('marketIndex') : (S.SECTORS[viewSector] ? (I.getLang() === 'zh' ? S.SECTORS[viewSector].zh : S.SECTORS[viewSector].en) : '');
  }

  // ---------------- 调试模式 ----------------
  var DBG = { on: localStorage.getItem('guhai.debug') === '1', errs: [], bad: [], frames: 0, lastT: 0 };
  window.addEventListener('error', function (e) {
    DBG.errs.push({ t: Date.now(), msg: (e.message || '') + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno });
    if (DBG.errs.length > 30) DBG.errs.shift();
  });
  function dbgCheck() {
    if (!world) return;
    var out = [];
    var diff = world._totalMoney() - world.stats.moneySupply;
    out.push({ k: 'M 守恒', v: Math.abs(diff) < 1000 ? 'OK' : ('偏差 ' + I.money(diff)), ok: Math.abs(diff) < 1000 });
    out.push({ k: '负现金 NPC', v: world.npcs.filter(function (n) { return !n.dead && n.cash < 0 && !n.marginMax; }).length, ok: true });
    var badPx = world.stocks.filter(function (s) { return !s.removed && (!(s.price > 0) || s.price % 1 !== 0); }).length;
    out.push({ k: '坏价格', v: badPx, ok: badPx === 0 });
    var cross = world.stocks.filter(function (s) {
      var b = s.book.bestBid(), a2 = s.book.bestAsk();
      return b && a2 && b >= a2;
    }).length;
    out.push({ k: '交叉盘口', v: cross, ok: cross === 0 });
    out.push({ k: '合同无客户', v: (world.co ? world.co.contracts.filter(function (c) { return !('cust' in c); }).length : 0), ok: true });
    out.push({ k: '年报份数', v: (selected && selected.halfs ? selected.halfs.length : 0), ok: true });
    DBG.bad = out;
    return out;
  }
  function renderDebug() {
    var box = document.getElementById('dbgBody');
    if (!box || !world) return;
    DBG.on = localStorage.getItem('guhai.debug') === '1';
    var p = document.getElementById('dbgPanel');
    if (!p) return;
    p.classList.toggle('hidden', !DBG.on);
    if (!DBG.on) return;
    DBG.frames++;
    var now = performance.now();
    if (!DBG.lastT || now - DBG.lastT > 1000) { DBG.fps = DBG.frames; DBG.frames = 0; DBG.lastT = now; }
    dbgCheck();
    var rows = [
      ['day / phase', world.day + ' / ' + world.phase + ' (' + (S.phaseClock ? S.phaseClock(world.phase) : '') + ')'],
      ['tick', world.tick],
      ['M', I.money(world.stats.moneySupply)],
      ['index', world.stats.index.toFixed(2)],
      ['stocks', world.stocks.length + ' / npc ' + world.npcs.length],
      ['selected', selected ? selected.code + ' ' + selected.zh : '-'],
      ['fps', (DBG.fps || '—')],
      ['jobs ms/day', (world.stats.msPerDay ? world.stats.msPerDay.toFixed(2) : '—')]
    ];
    var html = '<table class="dbg-tb">';
    rows.forEach(function (r) { html += '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>'; });
    html += '</table><div class="dbg-sec">不变量</div><table class="dbg-tb">';
    DBG.bad.forEach(function (r) {
      html += '<tr class="' + (r.ok ? 'ok' : 'bad') + '"><td>' + r.k + '</td><td>' + r.v + '</td></tr>';
    });
    html += '</table>';
    if (DBG.errs.length) {
      html += '<div class="dbg-sec">错误（' + DBG.errs.length + '）</div><div class="dbg-errs">' +
        DBG.errs.slice(-6).map(function (e) { return '<div>' + esc(e.msg) + '</div>'; }).join('') + '</div>';
    }
    box.innerHTML = html;
    document.getElementById('dbgTick').textContent = world.day + 'D ' + (S.phaseClock ? S.phaseClock(world.phase) : '');
  }
  window.__dbg = { on: function () { localStorage.setItem('guhai.debug', '1'); DBG.on = true; },
    off: function () { localStorage.setItem('guhai.debug', '0'); DBG.on = false; },
    check: dbgCheck, errs: function () { return DBG.errs; }, world: function () { return world; } };

  // ---------------- 启动自检（?selftest=boot）----------------
  function runBootSelfTest() {
    var checks = [];
    function ck(name, fn) {
      try { var r = fn(); checks.push([name, (r === false || (typeof r === 'string')) ? ('FAIL ' + (r || '')) : 'OK']); }
      catch (e) { checks.push([name, 'ERR ' + ((e && e.message) || e)]); }
    }
    var ids = ['stockList','chart','bookAsks','bookBids','bookTape','detailBody','ticketInfo',
      'btnSubmit','inpPrice','inpQty','myEquity','top1List','newsList','railTabs','dbgPanel'];
    ck('DOM 节点', function () {
      var miss = ids.filter(function (i) { return !document.getElementById(i); });
      return miss.length ? ('缺 ' + miss.join(',')) : true;
    });
    ck('renderList', function () { renderList(); return true; });
    ck('renderChart', function () { renderChart(); return true; });
    ck('renderBook', function () { renderBook(); return true; });
    ck('renderDetail', function () { renderDetail(); return true; });
    ck('renderTop1', function () { renderTop1(); return true; });
    ck('renderEvents', function () { renderEvents(); return true; });
    ck('annualHtml', function () {
      if (!selected || !selected.halfs || !selected.halfs.length) return '无快照可测';
      var h = annualHtml(selected);
      return h && h.length > 50 ? true : '输出过短';
    });
    ck('debug 面板', function () {
      localStorage.setItem('guhai.debug', '1');
      renderDebug();
      var p = document.getElementById('dbgPanel');
      if (!p) return '节点缺失';
      return !p.classList.contains('hidden') ? true : '仍隐藏';
    });
    ck('M 守恒', function () {
      if (!world) return '无 world';
      var d = world._totalMoney() - world.stats.moneySupply;
      return Math.abs(d) < 1000 ? true : ('偏差 ' + I.money(d));
    });
    window.__runBootTest = runBootSelfTest;
    var bad = checks.filter(function (c) { return c[1] !== 'OK'; });
    var el = document.createElement('div');
    el.id = 'bootTest';
    el.style.cssText = 'position:fixed;left:12px;top:12px;z-index:9999;background:rgba(8,12,18,.97);' +
      'border:1px solid ' + (bad.length ? '#e5484d' : '#2f9e77') + ';border-radius:8px;padding:8px 10px;' +
      'font:11px/1.6 ui-monospace,Consolas,monospace;color:#c8d2de;max-width:520px;';
    el.innerHTML = '<b style="color:' + (bad.length ? '#e5484d' : '#2f9e77') + '">启动自检 ' +
      (bad.length ? ('× ' + bad.length) : '全部通过') + '</b>' +
      checks.map(function (c) {
        return '<div>' + (c[1] === 'OK' ? '✓' : '✗') + ' ' + c[0] + ' <span style="color:' +
          (c[1] === 'OK' ? '#7d8a99' : '#e5484d') + '">' + c[1] + '</span></div>';
      }).join('');
    document.body.appendChild(el);
    window.__bootTest = checks;
    return checks;
  }

  function renderAll() {
    try { syncIdxMode(); } catch (e) {}
    try { if (!window.__dbgExt) renderDebug(); } catch (e) {
      window.__dbgErr = (e && e.message) || String(e);
      var _p = document.getElementById('dbgPanel'), _b = document.getElementById('dbgBody');
      if (_p && _b && localStorage.getItem('guhai.debug') === '1') {
        _p.classList.remove('hidden');
        _b.innerHTML = '<div class="dbg-errs">' + esc(String(window.__dbgErr)) + '</div>';
      }
    }
    try { syncLevCta(); } catch (e) { window.__levErr = e && e.message; }
    try { renderBreadth(); } catch (e) {}
    if (uiHold) return;
    if (!world) return;
    renderTopbar();
    renderSectors();
    renderList();
    renderStockHead();
    renderChart();
    renderBook();
    renderDetail();
    renderTicketInfo();
    renderAccount();
    renderPositions();
    renderOrders();
    renderTop1();
    renderNews();
    renderStatus();
    try { if (typeof bv2AutoTick === 'function') bv2AutoTick(); } catch (e) {}
    if (!$('fundPanel').classList.contains('hidden')) renderFund(true);
    try { bv2Refresh(); } catch (e) {}
  }

  // ---------------------------------------------------------------- topbar
  function renderTopbar() {
    var iv = $('idxValue');
    if (iv && !iv.__wired) {
      iv.__wired = 1;
      iv.style.cursor = 'pointer';
      iv.title = t('viewIndex');
      iv.addEventListener('click', function () {
        viewSector = (viewSector === '__index') ? null : '__index';
        renderStockHead(); renderChart();
      });
    }
    $('clockDate').textContent = S.dateStr(world.date);
    $('clockTime').textContent = S.phaseClock ? S.phaseClock(world.phase) : '09:30';
    $('clockDay').textContent = t('day', { n: world.day });

    var idx = world.stats.index || 3000;
    var prev = world.stats.indexPrev || idx;
    var chgv = prev > 0 ? (idx - prev) / prev : 0;
    $('idxValue').textContent = idx.toFixed(2);
    var ic = $('idxChg');
    ic.textContent = I.pct(chgv);
    ic.className = 'idx-chg ' + cls(chgv);

    $('mValue').textContent = I.money(world.stats.moneySupply);
  (function () {
    var el = $('mValue'), d = world.stats.debtTotal || 0;
    if (!el) return;
    var note = el.parentNode && el.parentNode.querySelector('.m-debt');
    if (d > 0) {
      if (!note) { note = document.createElement('span'); note.className = 'm-debt'; el.parentNode.appendChild(note); }
      note.textContent = '（融资负债 ' + I.money(d) + '）';
      note.title = '做市商与投资者的融资负债（毛额展示，M 已含银行与券商池）';
    } else if (note) { note.textContent = ''; }
  })();

    var pb = $('btnPlay');
    pb.textContent = running ? '❚❚' : '▶';
    pb.classList.toggle('playing', running);
  }

  // ---------------------------------------------------------------- list
  // 单季净利润（分）：用最近一季 EPS × 总股本
  function stockProfit(s) {
    var q = s.epsQ && s.epsQ.length ? s.epsQ[s.epsQ.length - 1] : s.epsTTM / 4;
    return q * s.shares;
  }

  function stockRows() {
    var arr = world.stocks.slice();
    var q = filter.trim().toLowerCase();
    if (q) {
      arr = arr.filter(function (s) {
        return s.code.indexOf(q) >= 0 || s.zh.toLowerCase().indexOf(q) >= 0 || s.en.toLowerCase().indexOf(q) >= 0;
      });
    }
    if (sectorFilter) arr = arr.filter(function (s) { return s.sector === sectorFilter; });
    if (boardFilter !== 'all') arr = arr.filter(function (s) { return (s.board || 'main') === boardFilter; });
    if (listTab === 'gainers') arr.sort(function (a, b) { return b.chg - a.chg; });
    else if (listTab === 'losers') arr.sort(function (a, b) { return a.chg - b.chg; });
    else if (listTab === 'profit') {
      arr.sort(function (a, b) { return stockProfit(b) - stockProfit(a); });
    } else if (listTab === 'mcap') {
      arr.sort(function (a, b) { return b.price * b.shares - a.price * a.shares; });
    } else if (listTab === 'mine') {
      arr = arr.filter(function (s) { return world.player.pos(s) > 0; });
      arr.sort(function (a, b) { return b.chg - a.chg; });
    } else if (listTab === 'watch') {
      arr = arr.filter(function (s) { return watch[s.id]; });
      arr.sort(function (a, b) { return b.chg - a.chg; });
    } else {
      var bo = { main: 0, chinext: 1, star: 2 };
      arr.sort(function (a, b) {
        var d = (bo[a.board || 'main'] || 0) - (bo[b.board || 'main'] || 0);
        return d !== 0 ? d : (a.code < b.code ? -1 : 1);
      });
    }
    return arr;
  }

  var lastBreadthDay = -1, prevTurnoverSum = 0, turnoverToday = 0;
  function renderBreadth() {
    var list = document.getElementById('stockList');
    if (!list) return;
    var box = document.getElementById('mktBreadth');
    if (!box) {
      box = document.createElement('div');
      box.id = 'mktBreadth';
      box.className = 'breadth';
      list.parentNode.insertBefore(box, list);
    }
    var up = 0, down = 0, flat = 0, lu = 0, ld = 0, turn = 0, i;
    for (i = 0; i < world.stocks.length; i++) {
      var s = world.stocks[i];
      if (s.removed) continue;
      var ch = s.change();
      if (ch > 0.0001) up++; else if (ch < -0.0001) down++; else flat++;
      if (s.atLimitUp && s.atLimitUp()) lu++;
      if (s.atLimitDown && s.atLimitDown()) ld++;
      turn += (s.dayTurnover || 0);
    }
    if (world.day !== lastBreadthDay) {
      if (lastBreadthDay >= 0) prevTurnoverSum = turnoverToday;
      turnoverToday = turn;
      lastBreadthDay = world.day;
    } else {
      turnoverToday = turn;
    }
    var diff = turnoverToday - prevTurnoverSum;
    var total = up + down + flat || 1;
    // v65：单行四段摘要，窄屏自动省略「较昨」，不再挤成两行
    var vs = prevTurnoverSum > 0
      ? '<span class="ls-item ls-dim">' + t('vsYesterday') + ' <b class="' + (diff >= 0 ? 'up' : 'down') + '">' + (diff >= 0 ? '+' : '') + I.money(diff) + '</b></span>'
      : '<span class="ls-item ls-dim">' + t('vsYesterday') + ' <b>—</b></span>';
    var h = '<div class="bd-row"><span class="bd-up">' + t('upN') + ' ' + up + '</span>' +
      '<span class="bd-bar"><i style="width:' + (up / total * 100).toFixed(1) + '%"></i></span>' +
      '<span class="bd-down">' + t('downN') + ' ' + down + '</span></div>';
    h += '<div class="bd-row2 list-sum">' +
      '<span class="ls-item">' + t('limitUpShort') + ' <b class="up">' + lu + '</b></span>' +
      '<span class="ls-item">' + t('limitDownShort') + ' <b class="down">' + ld + '</b></span>' +
      '<span class="ls-item">' + t('turnover') + ' <b>' + I.money(turnoverToday) + '</b></span>' +
      vs + '</div>';
    box.innerHTML = h;
  }

  function renderList() {
    var box = $('stockList');
    var arr = stockRows();
    var lang = I.getLang();
    var i, s;
    var now = Date.now();
    // 结构变化（筛选/排序/语言）才重建节点；平时只改文本。
    // 每次渲染都 innerHTML 重建会让 mousedown 和 mouseup 落在不同节点上，
    // 点击事件根本不会触发——这正是"要点好几次才能进公司页"的原因。
    var sig = arr.map(function (x) { return x.id; }).join(',') + '|' + lang;
    var sorted = (listTab === 'gainers' || listTab === 'losers' || listTab === 'mine' || listTab === 'watch');
    if (sig !== listSig && (!sorted || now - listSigTs > 700)) {
      listSig = sig;
      listSigTs = now;
      box.innerHTML = '';
      rowCache = {};
      if (!arr.length) {
        box.innerHTML = '<div class="empty">' + t('empty') + '</div>';
        return;
      }
      var frag = document.createDocumentFragment();
      for (i = 0; i < arr.length; i++) {
        s = arr[i];
        var row = el('div', 'row');
        row.dataset.id = s.id;
        row.innerHTML = '<span class="c-code"></span><span class="c-name"></span>' +
          '<span class="c-price"></span><span class="c-chg"></span>';
        rowCache[s.id] = {
          row: row, code: row.children[0], name: row.children[1],
          price: row.children[2], chg: row.children[3]
        };
        frag.appendChild(row);
      }
      box.appendChild(frag);
    }
    for (i = 0; i < arr.length; i++) {
      s = arr[i];
      var c = rowCache[s.id];
      if (!c) continue;
      c.code.textContent = s.code;
      c.code.className = 'c-code b-' + (s.board || 'main');
      c.name.textContent = lang === 'zh' ? s.zh : s.en;
      c.price.textContent = I.px(s.price);
      var k = cls(s.chg);
      c.price.className = 'c-price ' + k;
      c.chg.textContent = I.pct(s.chg);
      c.chg.className = 'c-chg ' + k;
      if (s === selected) c.row.classList.add('sel'); else c.row.classList.remove('sel');
    }
  }

  // ---------------------------------------------------------------- stock head
  var lastHeadPrice = 0;
  function renderHeadExtras() {
    var st = document.getElementById('stStats');
    if (!st || !selected) return;
    var s = selected;
    var vol = s.dayVolume || 0;
    var shares = s.shares || 1;
    var turnRate = vol / shares;
    var amp = s.high && s.low ? (s.high - s.low) / (s.prevClose || 1) : 0;
    var hist = (s.history || []).slice(-5);
    var avg5 = 0;
    for (var i = 0; i < hist.length; i++) avg5 += (hist[i].v || 0);
    avg5 = hist.length ? avg5 / hist.length : vol;
    var ratio = avg5 > 0 ? vol / avg5 : 1;
    var box = document.getElementById('shExtra');
    if (!box) {
      box = document.createElement('div');
      box.id = 'shExtra';
      box.className = 'sh-extra';
      st.parentNode.insertBefore(box, st.nextSibling);
    }
    box.innerHTML = '<span>' + t('turnoverRate') + ' <b>' + (turnRate * 100).toFixed(2) + '%</b></span>' +
      '<span>' + t('volRatio') + ' <b>' + ratio.toFixed(2) + '</b></span>' +
      '<span>' + t('amplitude') + ' <b>' + (amp * 100).toFixed(2) + '%</b></span>' +
      '<span>' + t('avgPrice') + ' <b>' + I.px(vwapOf(s)) + '</b></span>';    var fb = flowBuckets(s);    var fbNames = [t('flowXL'), t('flowL'), t('flowM'), t('flowS')];    var fbHtml = '';    for (var fi = 0; fi < 4; fi++) {      var fv = fb[fi];      fbHtml += '<span class="flow' + (fv >= 0 ? ' up' : ' down') + '">' + fbNames[fi] + ' ' + (fv >= 0 ? '+' : '') + I.money(fv) + '</span>';    }    var fbox = document.getElementById('shFlow');    if (!fbox) { fbox = document.createElement('div'); fbox.id = 'shFlow'; fbox.className = 'sh-flow'; box.parentNode.insertBefore(fbox, box.nextSibling); }    fbox.innerHTML = fbHtml;
  }
  function flowBuckets(s) {
    var b = [0, 0, 0, 0]; // 超大 / 大 / 中 / 小 的净流入（分）
    var tr = s.trades || [];
    var lo = world.tick - world.phase; // 当日第一格
    for (var i = 0; i < tr.length; i++) {
      var t0 = tr[i];
      if (t0.t < lo) continue;
      var amt = t0.price * t0.qty;
      var sign = t0.side === 'sell' ? -1 : 1;
      var idx = amt >= 1e9 ? 0 : amt >= 2e8 ? 1 : amt >= 5e7 ? 2 : 3;
      b[idx] += sign * amt;
    }
    return b;
  }
  function vwapOf(s) {
    var t = s.trades || [], vol = 0, amt = 0;
    for (var i = 0; i < t.length; i++) { vol += t[i].qty; amt += t[i].qty * t[i].price; }
    return vol > 0 ? Math.round(amt / vol) : s.price;
  }

  function renderStockHead() {
    try { renderHeadExtras(); } catch (e) {}
    var lang = I.getLang();
    // 正在看板块指数时，头部显示板块信息而不是某家公司
    if (viewSector) {
      var isMkt = viewSector === '__index';
    var idx = isMkt
      ? { name: t('mktIndex'), value: world.stats.index, history: world.indexHistory || [], chg: (world.stats.index / (world.stats.indexClose || world.stats.indexPrev || 1) - 1) }
      : (world.sectorIdx && world.sectorIdx[viewSector]);
      var nm = isMkt ? t('mktIndex') : sectorName(viewSector);
      $('stName').textContent = nm;
      $('stCode').textContent = t('sectorIdxLabel');
      $('stSector').textContent = '';
      var bb0 = $('stBoard');
      bb0.textContent = '';
      bb0.className = 'board-tag';
      if (idx) {
        var idxChg = (idx.chgPrev !== undefined && idx.chgPrev !== null) ? idx.chgPrev : idx.chg;
        $('stPrice').textContent = idx.value.toFixed(1);
        var chgTxt = (idxChg >= 0 ? '+' : '') + (idxChg * 100).toFixed(2) + '%';
        $('stChg').textContent = chgTxt;
        $('stPrice').className = 'big-price ' + cls(idxChg);
        $('stChg').className = 'big-chg ' + cls(idxChg);
        $('stStats').innerHTML = '';
        var star0 = $('btnWatch'); if (star0) star0.style.display = 'none';
        return;
      }
    }
    if (!selected) return;
    var star0 = $('btnWatch'); if (star0) star0.style.display = '';
    var s = selected;
    $('stName').textContent = lang === 'zh' ? s.zh : s.en;
    $('stCode').textContent = s.code;
    $('stSector').textContent = lang === 'zh' ? s.sectorDef.zh : s.sectorDef.en;
    var bd = s.boardDef || { zh: '主板', en: 'Main board' };
    var bb = $('stBoard');
    bb.textContent = lang === 'zh' ? bd.zh : bd.en;
    bb.className = 'board-tag b-' + (s.board || 'main');
    var gated = side === 'buy' && s.minEquity > 0 && playerEquity() < s.minEquity;
    bb.title = s.minEquity > 0
      ? t('boardGate', { need: I.money(s.minEquity), lim: Math.round((s.limitPct || 0.1) * 100) + '%' })
      : Math.round((s.limitPct || 0.1) * 100) + '%';
    var star = $('btnWatch');
    if (star) {
      star.textContent = watch[s.id] ? '★' : '☆';
      star.classList.toggle('on', !!watch[s.id]);
    }
    var btnBuy = $('btnSubmit');
    if (btnBuy) {
      btnBuy.classList.toggle('gated', !!gated);
      btnBuy.textContent = gated ? t('gatedShort') : (side === 'buy' ? t('buy') : t('sell'));
    }

    var c = cls(s.chg);
    $('stPrice').textContent = I.px(s.price);
    $('stPrice').className = 'big-price ' + c;
    if (lastHeadPrice && s.price !== lastHeadPrice) {
      var pEl = $('stPrice');
      void pEl.offsetWidth;
      pEl.classList.add(s.price > lastHeadPrice ? 'flash-up' : 'flash-down');
      setTimeout(function () {
        pEl.classList.remove('flash-up', 'flash-down');
      }, 560);
    }
    lastHeadPrice = s.price;
    var chgAbs = (s.price - s.prevClose) / 100;
    $('stChg').textContent = (chgAbs >= 0 ? '+' : '') + chgAbs.toFixed(2) + '  ' + I.pct(s.chg);
    $('stChg').className = 'big-chg ' + c;

    var pe = s.epsTTM > 0 ? s.price / s.epsTTM : 0;
    var pb = s.bookValue > 0 ? s.price / s.bookValue : 0;
    var wide = window.innerWidth >= 1400;
    var turn = s.shares > 0 ? (s.volume / s.shares * 100) : 0;
    var items = [
      [t('open'), I.px(s.open === null || s.open === undefined ? s.prevClose : s.open)],
      [t('high'), I.px(s.high || s.price)],
      [t('low'), I.px(s.low || s.price)],
      [t('prevClose'), I.px(s.prevClose)],
      [t('volume'), fmtVol(s.volume), fmtVolShort(s.volume)],
      [t('turnover'), I.money(s.turnover), shortMoney(s.turnover)],
      [I.getLang() === 'zh' ? '换手率' : 'Turn', turn.toFixed(2) + '%'],
      ['IPO', (s.shares / 1e8).toFixed(1) + (I.getLang() === 'zh' ? ' 亿股' : 'B sh')]
    ];
    var h = '';
    for (var i = 0; i < items.length; i++) {
      var fullV = items[i][1], shortV = items[i][2] || items[i][1];
      h += '<div class="stat"><span>' + items[i][0] + '</span><b title="' + fullV + '">' + (wide ? fullV : shortV) + '</b></div>';
    }
    $('stStats').innerHTML = h;

    // 快捷价按钮带上具体价格，省得自己去算（窄屏时只留数字）
    var lu = s.limitUp() / 100, ld = s.limitDown() / 100;
    $('btnLimitUp').innerHTML = '<span class="lb">' + t('limitUp') + ' </span>' + lu.toFixed(2);
    $('btnLimitDown').innerHTML = '<span class="lb">' + t('limitDown') + ' </span>' + ld.toFixed(2);
    $('btnLimitUp').title = t('limitUp') + ' ' + lu.toFixed(2);
    $('btnLimitDown').title = t('limitDown') + ' ' + ld.toFixed(2);
  }

  function fmtVolShort(shares) {
    if (!shares) return '—';
    if (shares >= 1e8) return (shares / 1e8).toFixed(1) + (I.getLang() === 'zh' ? '亿' : 'B');
    if (shares >= 1e4) return Math.round(shares / 1e4) + (I.getLang() === 'zh' ? '万' : 'K');
    return String(shares);
  }

  // 金额缩写（入参是分）
  function shortMoney(cents) {
    var yuan = (cents || 0) / 100;
    if (Math.abs(yuan) >= 1e8) return (yuan / 1e8).toFixed(2) + (I.getLang() === 'zh' ? '亿' : 'B');
    if (Math.abs(yuan) >= 1e4) return (yuan / 1e4).toFixed(0) + (I.getLang() === 'zh' ? '万' : 'K');
    return yuan.toFixed(0);
  }

  // 往前数 back 个交易日，返回 MM-DD
  function bdBack(date, back) {
    var d = new Date(date ? date.getTime() : Date.now());
    var k = 0;
    while (k < back) {
      d.setDate(d.getDate() - 1);
      if (d.getDay() !== 0 && d.getDay() !== 6) k++;
    }
    var mm = d.getMonth() + 1, dd = d.getDate();
    return (mm < 10 ? '0' : '') + mm + '-' + (dd < 10 ? '0' : '') + dd;
  }

  function fmtVol(shares) {
    if (!shares) return '—';
    if (shares >= 1e8) return (shares / 1e8).toFixed(2) + (I.getLang() === 'zh' ? '亿股' : 'B');
    if (shares >= 1e4) return (shares / 1e4).toFixed(1) + (I.getLang() === 'zh' ? '万股' : 'K');
    return String(shares) + (I.getLang() === 'zh' ? '股' : '');
  }

  // ---------------------------------------------------------------- chart
  // 把日线按 k 天合并成周/月线
  function aggBars(hist, k) {
    var out = [];
    for (var i = 0; i < hist.length; i += k) {
      var g = hist.slice(i, i + k);
      if (!g.length) break;
      var hi = -Infinity, lo = Infinity, v = 0;
      for (var j = 0; j < g.length; j++) {
        if (g[j].h > hi) hi = g[j].h;
        if (g[j].l < lo) lo = g[j].l;
        v += g[j].v;
      }
      out.push({ o: g[0].o, c: g[g.length - 1].c, h: hi, l: lo, v: v });
    }
    return out;
  }

  // 分时：今天的 24 格价格折线 + 昨收虚线
  function drawIntraday(ctx, w, h) {
    var s = selected;
    var src = (s.intraday || []).slice();
    var base = s.prevClose || 0;
    if (!base && !src.length) return;
    // 分时序列以"昨收"为起点：线条从左端平开，避免开盘两三个点时被拉成一条斜线
    var arr = [base].concat(src.length ? src : [s.price || base]);
    if (arr.length < 2) arr.push(arr[0]);
    var min = Math.min.apply(null, arr), max = Math.max.apply(null, arr);
    if (base < min) min = base;
    if (base > max) max = base;
    var pad = Math.max((max - min) * 0.12, base * 0.003);
    min -= pad; max += pad;
    var padR = 56, padB = 18;
    var plotW = w - padR, plotH = h - padB;
    function Y(p) { return plotH - (p - min) / (max - min) * (plotH - 6); }
    function X(i) { return arr.length > 1 ? i / (arr.length - 1) * plotW : 0; }

    ctx.strokeStyle = 'rgba(255,255,255,0.055)';
    ctx.fillStyle = 'rgba(160,175,195,0.75)';
    ctx.font = '11px ui-monospace, Menlo, monospace';
    var _prevLbl = null;
    for (var r = 0; r <= 4; r++) {
      var gy = 6 + r * (plotH - 6) / 4;
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(plotW, gy); ctx.stroke();
      var pv = max - (max - min) * r / 4;
      var _lbl = (pv / 100).toFixed(2);
      if (_lbl === _prevLbl) continue;   // 横盘时刻度会重复，跳过重复值
      _prevLbl = _lbl;
      ctx.fillText((pv / 100).toFixed(2), plotW + 6, gy + 4);
    }
    // 昨收基准线
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255,206,84,0.45)';
    ctx.beginPath(); ctx.moveTo(0, Y(base)); ctx.lineTo(plotW, Y(base)); ctx.stroke();
    ctx.setLineDash([]);

    var up = arr[arr.length - 1] >= base;
    var col = up ? '#f5455c' : '#1fc49a';
    // 面积填充：只填"价格线与昨收线之间"，不再一路填到底部
    ctx.beginPath();
    ctx.moveTo(X(0), Y(arr[0]));
    for (var i0 = 1; i0 < arr.length; i0++) ctx.lineTo(X(i0), Y(arr[i0]));
    ctx.lineTo(X(arr.length - 1), Y(base));
    ctx.lineTo(X(0), Y(base));
    ctx.closePath();
    var g = ctx.createLinearGradient(0, Y(max), 0, Y(min));
    g.addColorStop(0, up ? 'rgba(245,69,92,0.20)' : 'rgba(31,196,154,0.20)');
    g.addColorStop(1, up ? 'rgba(245,69,92,0.02)' : 'rgba(31,196,154,0.02)');
    ctx.fillStyle = g;
    ctx.fill();

    // 价格折线
    ctx.beginPath();
    for (var i = 0; i < arr.length; i++) {
      if (i === 0) ctx.moveTo(X(i), Y(arr[i])); else ctx.lineTo(X(i), Y(arr[i]));
    }
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // 分时均价线（当日成交均价，黄色虚线）
    var vwapPx = vwapOf(s);
    if (vwapPx >= min && vwapPx <= max) {
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(255, 206, 84, 0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, Y(vwapPx)); ctx.lineTo(plotW, Y(vwapPx)); ctx.stroke();
      ctx.setLineDash([]);
    }

    // 时间轴：9:30 → 15:00
    ctx.fillStyle = 'rgba(139,148,158,0.9)';
    ctx.font = '10px ui-monospace, Menlo, monospace';
    var tfl = ['09:30', '10:30', '11:30/13:00', '14:00', '15:00'];
    for (var tq = 0; tq < tfl.length; tq++) {
      var txx = tq / (tfl.length - 1) * plotW;
      ctx.textAlign = tq === 0 ? 'left' : (tq === tfl.length - 1 ? 'right' : 'center');
      ctx.fillText(tfl[tq], txx, h - 4);
    }
    ctx.textAlign = 'left';

    // 最后一格的点
    ctx.beginPath();
    ctx.arc(X(arr.length - 1), Y(arr[arr.length - 1]), 2.6, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
  }

  // 板块指数走势（替代个股图，直到再点一只票）
  function drawSectorChart(cv) {
    var isMkt = viewSector === '__index';
    var idx = isMkt
      ? { name: t('mktIndex'), value: world.stats.index, history: world.indexHistory || [], chg: (world.stats.index / (world.stats.indexClose || world.stats.indexPrev || 1) - 1) }
      : (world.sectorIdx && world.sectorIdx[viewSector]);
    var rect = cv.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.max(320, rect.width), h = Math.max(200, rect.height);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    var hist = (idx && idx.history && idx.history.length) ? idx.history.slice(-chartRange * 24) : [];
    if (hist.length === 1) hist.push(hist[0]);
    var name = sectorName(viewSector);
    if (hist.length < 2) {
      ctx.fillStyle = '#8b949e'; ctx.font = '13px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(name + ' · ' + t('noData'), w / 2, h / 2);
      return;
    }
    var lo = Math.min.apply(null, hist), hi = Math.max.apply(null, hist);
    var pad = Math.max(1, (hi - lo) * 0.08); lo -= pad; hi += pad;
    var pl = 8, pr = 56, pt = 14, pb = 18;
    var xs = function (i) { return pl + (w - pl - pr) * i / (hist.length - 1); };
    var ys = function (v) { return pt + (h - pt - pb) * (1 - (v - lo) / (hi - lo)); };
    var up = hist[hist.length - 1] >= hist[0];
    var col = up ? '#f5455c' : '#1fc49a';
    var g = ctx.createLinearGradient(0, pt, 0, h - pb);
    g.addColorStop(0, up ? 'rgba(245,69,92,0.28)' : 'rgba(31,196,154,0.28)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.beginPath();
    for (var i = 0; i < hist.length; i++) { i ? ctx.lineTo(xs(i), ys(hist[i])) : ctx.moveTo(xs(i), ys(hist[i])); }
    var pathTop = ctx;
    ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.lineTo(xs(hist.length - 1), h - pb); ctx.lineTo(xs(0), h - pb); ctx.closePath();
    ctx.fillStyle = g; ctx.fill();
    // 右轴刻度
    ctx.fillStyle = '#6e7681'; ctx.font = '10px monospace'; ctx.textAlign = 'left';
    for (var k = 0; k <= 4; k++) {
      var v = lo + (hi - lo) * k / 4, y = ys(v);
      ctx.fillText(v.toFixed(0), w - pr + 6, y + 3);
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath(); ctx.moveTo(pl, y); ctx.lineTo(w - pr, y); ctx.stroke();
    }
    // 图例
    ctx.textAlign = 'left'; ctx.font = '12px sans-serif';
    ctx.fillStyle = '#e6edf3';
    ctx.fillText(name, pl + 4, 12);
    ctx.fillStyle = col; ctx.font = '12px monospace';
    var last = hist[hist.length - 1];
    // 涨跌幅相对「前一交易日收盘」，而不是当前窗口的第一个点
    var base0 = isMkt
      ? (world.stats.indexClose || hist[0])
      : ((world.sectorIdx && world.sectorIdx[viewSector] && world.sectorIdx[viewSector].prevClose) || hist[0]);
    // 图例显示的数值取「实时点位」而不是最后一个历史点：历史点每 5 tick 才推一次，
    // 用它会比头部慢一拍（曾出现头部 -0.31%、图例 +0.00% 的对不上）
    var liveVal = isMkt
      ? (world.stats.index || last)
      : ((world.sectorIdx && world.sectorIdx[viewSector] && world.sectorIdx[viewSector].value) || last);
    var chg = base0 > 0 ? liveVal / base0 - 1 : 0;
    ctx.fillText(liveVal.toFixed(1) + '  ' + (chg >= 0 ? '+' : '') + (chg * 100).toFixed(2) + '%', pl + 4 + ctx.measureText(name).width + 46, 12);
  }

  // 空状态卡片：图标 + 引导 + 快捷动作（美术总监 v64）
  function emptyCard(ico, txt, actTxt, act) {
    if (window.Util) return window.Util.emptyCard(ico, txt, actTxt, act);
    if (true) return '<div class="empty-card ck-empty"></div>';
    return '<div class="empty-card"><div class="ec-ico">' + ico + '</div>' +
      '<div class="ec-txt">' + txt + '</div>' +
      (actTxt ? '<button class="ec-act" data-empty-act="' + act + '">' + actTxt + '</button>' : '') +
      '</div>';
  }

  // 底部明细区折叠 / 账户卡展开（v65：把纵向空间还给图表和行情）
  var detailMin = localStorage.getItem('guhai.detailMin') !== '0';
  function applyDetailMin() {
    var cm = document.querySelector('.col-mid');
    if (cm) cm.classList.toggle('detail-min', detailMin);
    var b = $('btnDetailToggle');
    if (b) b.textContent = detailMin ? '展开明细 ▴' : '收起明细 ▾';
    // 图表右下角的常驻按钮（tabs 行会随语言/宽度变形，放这里更稳）
    var box = document.querySelector('.chart-box');
    if (box && !box.querySelector('.detail-fab')) {
      var fab = document.createElement('button');
      fab.className = 'detail-fab';
      fab.id = 'btnDetailFab';
      fab.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        detailMin = !detailMin;
        localStorage.setItem('guhai.detailMin', detailMin ? '1' : '0');
        applyDetailMin();
      });
      box.appendChild(fab);
    }
    var fab2 = $('btnDetailFab');
    if (fab2) fab2.textContent = detailMin ? '明细 ▴' : '明细 ▾';
  }

  function renderChart() {
    var cv = $('chart');
    if (!cv || !selected) return;
    // 图表自适应：盘中数据不足时收起画布，避免大片空白占着最贵的版面
    var _sparse = !!(chartMode === 'min' && selected.intraday && selected.intraday.length < 30);
    var _row = document.querySelector('.chart-row');
    var _box = document.querySelector('.chart-box');
    if (_row) _row.classList.toggle('sparse', _sparse);
    if (_box) _box.classList.toggle('sparse', _sparse);
    var _hint = $('chartHint');
    if (_hint) {
      _hint.textContent = _sparse
        ? (I.getLang() === 'zh' ? '开盘不足 30 分钟，走势图稍后展开' : 'Less than 30 minutes of data — chart expands shortly')
        : '';
    }
    // 点了板块就看板块指数走势，直到再点一只个股
    if (viewSector) {
      var cm = document.querySelector('.chart-modes');
      if (cm) cm.style.visibility = 'hidden';
      drawSectorChart(cv);
      return;
    }
    var cm2 = document.querySelector('.chart-modes');
    if (cm2) cm2.style.visibility = '';
    var rect = cv.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    // 渲染分辨率按设备像素比走（上限 2，防止 4K 屏把重绘压垮）；不再跟「计算单元」设置挂钩
    var cap = 2;
    if (dpr > cap) dpr = cap;
    var w = Math.max(320, rect.width), h = Math.max(200, rect.height);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (chartMode === 'min') {
      drawIntraday(ctx, w, h);
      if ($('chartLegend')) {
        $('chartLegend').innerHTML = '<span>' + t('chartMin') + ' · ' + S.phaseClock(world.phase) + '</span>' +
          '<span class="lg" style="color:#ffce54">' + t('prevClose') + ' ' + I.px(selected.prevClose) + '</span>';
      }
      return;
    }

    var hist;
    // 按所选区间截取，避免"越走越挤成一团"
    var rangeDays = chartRange > 0 ? chartRange : selected.history.length;
    if (chartMode === 'week') {
      hist = aggBars(selected.history, 5).slice(-Math.max(6, Math.ceil(rangeDays / 5)));
    } else if (chartMode === 'month') {
      hist = aggBars(selected.history, 21).slice(-Math.max(3, Math.ceil(rangeDays / 21)));
    } else {
      hist = selected.history.slice(-Math.max(10, rangeDays));
    }
    // 盘中：把今天还没收盘的那根 K 线接在后面，价格才算真的"在动"
    if (chartMode === 'day' && selected.open !== null && selected.open !== undefined) {
      hist = hist.concat([{
        o: selected.open,
        h: selected.high || Math.max(selected.open, selected.price),
        l: selected.low || Math.min(selected.open, selected.price),
        c: selected.price, v: selected.dayVolume
      }]);
    }
    if (!hist.length && chartMode !== 'min') return;

    var volH = Math.round(h * 0.16);
    var priceH = h - volH - 22;
    var padR = 56;
    var min = Infinity, max = -Infinity, maxV = 0;
    for (var i = 0; i < hist.length; i++) {
      var b = hist[i];
      if (b.l < min) min = b.l;
      if (b.h > max) max = b.h;
      if (b.v > maxV) maxV = b.v;
    }
    if (min === max) { min *= 0.99; max *= 1.01; }
    var pad = (max - min) * 0.08;
    min -= pad; max += pad;

    var n = hist.length;
    var cw = (w - padR) / n;
    var bodyW = Math.max(1, Math.min(9, cw * 0.62));

    function X(i) { return i * cw + cw / 2; }
    function Y(p) { return priceH - (p - min) / (max - min) * (priceH - 6); }
    // v67：把当前绘图的坐标映射暴露给"拖拽取价"用（不做每帧重绘，纯 DOM 覆盖层）
    window.__chartScale = { min: min, max: max, priceH: priceH, padR: padR, w: w, h: h };

    // 网格与右侧价格刻度
    ctx.strokeStyle = 'rgba(255,255,255,0.055)';
    ctx.fillStyle = 'rgba(160,175,195,0.75)';
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.lineWidth = 1;
    var rows = 5;
    for (i = 0; i <= rows; i++) {
      var y = 6 + i * (priceH - 6) / rows;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w - padR, y); ctx.stroke();
      var pv = max - (max - min) * i / rows;
      ctx.fillText((pv / 100).toFixed(2), w - padR + 6, y + 4);
    }

    // 蜡烛
    var upC = '#f5455c', dnC = '#1fc49a';
    for (i = 0; i < n; i++) {
      var bar = hist[i];
      var x = X(i);
      var up = bar.c >= bar.o;
      ctx.strokeStyle = up ? upC : dnC;
      ctx.fillStyle = up ? upC : dnC;
      ctx.lineWidth = 1;
      // 影线
      ctx.beginPath();
      ctx.moveTo(x, Y(bar.h)); ctx.lineTo(x, Y(bar.l)); ctx.stroke();
      // 实体
      var yo = Y(bar.o), yc = Y(bar.c);
      var top = Math.min(yo, yc), hh = Math.max(1, Math.abs(yc - yo));
      if (up) { ctx.fillRect(x - bodyW / 2, top, bodyW, hh); }
      else {
        ctx.fillRect(x - bodyW / 2, top, bodyW, hh);
      }
    }

    // 均线
    function ma(period, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      var started = false;
      for (var i2 = 0; i2 < n; i2++) {
        if (i2 < period - 1) continue;
        var sum = 0;
        for (var k = 0; k < period; k++) sum += hist[i2 - k].c;
        var v = sum / period;
        if (!started) { ctx.moveTo(X(i2), Y(v)); started = true; }
        else ctx.lineTo(X(i2), Y(v));
      }
      ctx.stroke();
    }
    ma(5, 'rgba(255,206,84,0.9)');
    ma(10, 'rgba(120,180,255,0.85)');
    ma(20, 'rgba(214,120,255,0.8)');

    // v66 持仓成本线（虚线 + 标签），让"我该不该卖"一眼可见
    try {
      var _pos = selected && world.player ? world.player.positions.get(selected.id) : null;
      if (_pos && _pos.qty > 0 && _pos.cost > 0) {
        var _avg = _pos.cost / _pos.qty;
        var cy = Y(_avg);
        if (cy > 6 && cy < priceH) {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(255,206,84,0.75)';
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(w - padR, cy); ctx.stroke();
          ctx.setLineDash([]);
          var pl = (_avg / 100).toFixed(2);
          ctx.font = '10px ui-monospace, Menlo, monospace';
          ctx.textAlign = 'left';
          var lw = ctx.measureText(pl).width + 10;
          var pctv = (_avg > 0 ? (selected.price - _avg) / _avg : 0);
          var pctTxt = (pctv >= 0 ? '+' : '') + (pctv * 100).toFixed(1) + '%';
          var pw = ctx.measureText(pctTxt).width + 10;
          var bx = (lw + pw + 24 < w * 0.55) ? 4 : Math.max(4, w - padR - lw - pw - 8);
          ctx.fillStyle = 'rgba(255,206,84,0.16)';
          ctx.fillRect(bx, cy - 8, lw, 15);
          ctx.fillStyle = '#ffce54';
          ctx.fillText(pl, bx + 5, cy + 3);
          ctx.fillStyle = pctv >= 0 ? '#f5455c' : '#1fc49a';
          ctx.fillText(pctTxt, bx + lw + 4, cy + 3);
          ctx.restore();
        }
      }
    } catch (e) { window.__costErr = (e && e.message) || String(e); }

    // 成交量
    var vy = priceH + 14;
    for (i = 0; i < n; i++) {
      var bb = hist[i];
      var vh = maxV > 0 ? (bb.v / maxV) * (volH - 4) : 0;
      var xv = X(i);
      ctx.fillStyle = bb.c >= bb.o ? 'rgba(245,69,92,0.55)' : 'rgba(31,196,154,0.5)';
      ctx.fillRect(xv - bodyW / 2, vy + (volH - 4) - vh, bodyW, Math.max(1, vh));
    }

    // 时间轴：底部按区间给日期
    ctx.fillStyle = 'rgba(139,148,158,0.9)';
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    var stepBack = chartMode === 'week' ? 5 : (chartMode === 'month' ? 21 : 1);
    for (var tz = 0; tz < 5; tz++) {
      var bidx = Math.round(tz * (n - 1) / 4);
      var back = (n - 1 - bidx) * stepBack;
      var ds = bdBack(world.date, back);
      var lx = Math.min(Math.max(X(bidx), 20), w - padR - 20);
      ctx.fillText(ds, lx, h - 3);
    }
    ctx.textAlign = 'left';

    // 图例
    var last = hist[n - 1];
    $('chartLegend').innerHTML =
      '<span>' + t('dayChart') + ' · 90</span>' +
      '<span class="lg ma5">MA5</span><span class="lg ma10">MA10</span><span class="lg ma20">MA20</span>' +
      '<span class="' + cls(last.c - last.o) + '">O ' + I.px(last.o) + ' H ' + I.px(last.h) + ' L ' + I.px(last.l) + ' C ' + I.px(last.c) + '</span>';
  }

  // ---------------------------------------------------------------- book
  function levelQty(lvl) {
    var q = 0;
    for (var i = 0; i < lvl.orders.length; i++) q += Math.max(0, lvl.orders[i].remaining);
    return q;
  }

  function renderBook() {
    if (!selected) return;
    var book = selected.book;
    var bids = book.bids.slice(0, 5);
    var asks = book.asks.slice(0, 5);

    function rows(arr, kind) {
      var out = '', i, lvl, q;
      var maxQ = 1;
      for (i = 0; i < arr.length; i++) { q = levelQty(arr[i]); if (q > maxQ) maxQ = q; }
      // 卖档从高到低显示
      var list = kind === 'ask' ? arr.slice().reverse() : arr;
      for (i = 0; i < list.length; i++) {
        lvl = list[i];
        q = levelQty(lvl);
        if (q <= 0) continue;
        var w = Math.round(q / maxQ * 100);
        out += '<div class="bk-row ' + (kind === 'ask' ? 'ask' : 'bid') + '">' +
          '<span class="bk-bar" style="width:' + w + '%"></span>' +
          '<span class="bk-label">' + t(kind === 'ask' ? 'ask' : 'bid') + (kind === 'ask' ? list.length - i : i + 1) + '</span>' +
          '<span class="bk-price">' + I.px(lvl.price) + '</span>' +
          '<span class="bk-qty">' + q + '</span></div>';
      }
      if (!out) out = '<div class="bk-empty">—</div>';
      return out;
    }
    $('bookAsks').innerHTML = rows(asks, 'ask');
    $('bookBids').innerHTML = rows(bids, 'bid');

    var bb = bids.length ? bids[0].price : 0;
    var ba = asks.length ? asks[0].price : 0;
    $('bookMid').innerHTML = '<span class="mid-price ' + cls(selected.chg) + '">' + I.px(selected.price) + '</span>' +
      '<span class="mid-spread">' + (bb && ba ? ((ba - bb) / 100).toFixed(2) : '—') + '</span>';

    // 盘口下半区放实时成交，提高这块纵向空间的利用率（原来只有 6 行档位，剩下全空着）
    var tp = $('bookTape');
    if (tp) {
      var tr = (selected.trades || []).slice(-14).reverse();
      var th = '';
      for (var ti = 0; ti < tr.length; ti++) {
        var x = tr[ti];
        th += '<div class="tp-row">' +
          '<span class="tp-p ' + (x.side === 'buy' ? 'up' : 'down') + '">' + I.px(x.price) + '</span>' +
          '<span class="tp-q">' + qtyFmt(x.qty || 0) + '</span>' +
          '<span class="tp-side">' + (x.side === 'buy' ? 'B' : 'S') + '</span></div>';
      }
      tp.innerHTML = th || '<div class="bk-empty">—</div>';
    }
  }

  // ---------------------------------------------------------------- detail tabs
  var detailSig = '';
  function sectorDetailHtml() {
    var isMkt = viewSector === '__index';
    var arr = (world.stocks || []).filter(function (x) { return !x.removed; });
    if (!isMkt) arr = arr.filter(function (x) { return x.sector === viewSector; });
    arr.sort(function (a, b) { return b.price * b.shares - a.price * a.shares; });
    var tot = 0, up = 0, down = 0, i;
    for (i = 0; i < arr.length; i++) tot += arr[i].price * arr[i].shares;
    for (i = 0; i < arr.length; i++) { if (arr[i].chg > 0) up++; else if (arr[i].chg < 0) down++; }
    var h = '<div class="sec-sum"><span>' + t('secCount', { n: arr.length }) + '</span>' +
      '<span class="up">' + t('upN', { n: up }) + '</span><span class="down">' + t('downN', { n: down }) + '</span>' +
      '<span>' + t('marketCap') + ' ' + I.money(tot) + '</span></div>';
    h += '<div class="co-list">';
    for (i = 0; i < arr.length && i < 60; i++) {
      var x = arr[i];
      h += '<div class="sec-row" data-stock="' + x.id + '">' +
        '<span class="sr-code">' + x.code + '</span>' +
        '<span class="sr-name">' + (I.getLang() === 'zh' ? x.zh : x.en) + '</span>' +
        '<span class="sr-price">' + (x.price / 100).toFixed(2) + '</span>' +
        '<span class="sr-chg ' + cls(x.chg) + '">' + (x.chg >= 0 ? '+' : '') + (x.chg * 100).toFixed(2) + '%</span>' +
        '<span class="sr-cap">' + I.money(x.price * x.shares) + '</span></div>';
    }
    h += '</div>';
    return _h + h;
  }

  function renderDetail() {
    try {
      var _cm = document.querySelector('.col-mid');
      if (_cm) {
        _cm.classList.toggle('tab-tape', detailTab === 'tape');
        _cm.classList.toggle('tab-annual', detailTab === 'annual');
      }
    } catch (e) {}

    if (!selected) return;
    if (viewSector) {
      var bd = $('detailBody');
      var tbs = $('detailTabs');
      if (tbs) tbs.style.display = 'none';
      var bk = document.querySelector('.book-box');
      if (bk) bk.style.display = 'none';
      var tk = document.querySelector('.ticket');
      if (tk) tk.style.display = 'none';
      var sg = 'sector:' + viewSector + ':' + I.getLang() + ':' + world.day;
      if (sg !== detailSig || !bd.children.length) { detailSig = sg; bd.innerHTML = sectorDetailHtml(); }
      return;
    }
    var tbs2 = $('detailTabs');
    if (tbs2) tbs2.style.display = '';
    var bk2 = document.querySelector('.book-box');
    if (bk2) bk2.style.display = '';
    var tk2 = document.querySelector('.ticket');
    if (tk2) tk2.style.display = '';
    var box = $('detailBody');
    var sig = selected.id + '|' + detailTab + '|' + I.getLang();
    if (detailTab === 'holders') sig += '|' + (selected.majorHolders ? selected.majorHolders.length : 0) + '|' + selected.price;
    else if (detailTab === 'tape') sig += '|' + (selected.trades ? selected.trades.length : 0);
    else if (detailTab === 'financials') sig += '|' + selected.price + '|' + selected.epsTTM;
    else if (detailTab === 'news') sig += '|' + (world.newsOf ? world.newsOf(selected.id, 1).length && world.newsOf(selected.id, 1)[0].tick : 0);
    if (sig === detailSig && box.children.length) return;
    detailSig = sig;
    if (detailTab === 'financials') box.innerHTML = financialsHtml(selected);
    else if (detailTab === 'holders') box.innerHTML = holdersHtml(selected);
    else if (detailTab === 'chain') box.innerHTML = chainHtml(selected);
    else if (detailTab === 'tape') box.innerHTML = tapeHtml(selected);
    else if (detailTab === 'annual') box.innerHTML = annualHtml(selected);
    else {
      // 企业新闻页：只报道这家公司自己的事
      var items = world.newsOf ? world.newsOf(selected.id, 60) : [];
      box.innerHTML = '<div class="news-body" id="newsOfStock">' +
        (items.length ? newsHtml(items) : '<div class="empty">' + t('noNews') + '</div>') + '</div>';
    }
  }

  // 5% 以上的控股股东：个体 / 机构，全部是真实存在的 NPC（或玩家的基金）
  function holdersHtml(s) {
    var lang = I.getLang();
    var list = world.holdersOf(s);
    var h = '<div class="hold-head-note">' + t('holdersNote') + '</div>';
    if (!list.length) {
      return h + '<div class="hold-empty">' + t('noMajorHolders') + '</div>';
    }
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      var a = m.agent;
      var isInst = a.isFund || a.archKey === 'index';
      var nm = a.isFund ? a.name : dispName(a);
      if (a.isPlayer) nm = lang === 'zh' ? '你' : 'You';
      var ctrl = m.pct >= 0.51;
      h += '<div class="hold-row' + (ctrl ? ' ctrl' : '') + '"' +
        ' title="' + esc(nm) + (a.equity ? ' · ' + I.money(a.equity()) : '') + '"' +
        (a.isFund ? ' data-fund="' + a.id + '"' : ' data-npc="' + a.id + '"') + '>' +
        '<span class="hold-rank">' + (i + 1) + '</span>' +
        '<span class="hold-name">' + esc(nm) +
        '<span class="' + (isInst ? 'tag-inst' : 'tag-person') + '">' + (isInst ? t('inst') : t('person')) + '</span>' +
        (ctrl ? '<span class="tag-ctrl">' + t('ctrlTag') + '</span>' : '') + '</span>' +
        '<span class="hold-pct">' + (m.pct * 100).toFixed(2) + '%</span>' +
        '<span class="hold-qty">' + fmtVol(m.qty) + '</span>' +
        '<span class="hold-val">' + I.money(Math.round(m.qty * s.price)) + '</span>' +
        '<span class="hold-style">' + (a.isFund ? t('fundBtn') : (a.archKey ? I.archName(a.archKey) : t('playerStyle'))) + '</span>' +
        '</div>';
    }
    return h;
  }

  function financialsHtml(s) {
    var pe = s.epsTTM > 0 ? s.price / s.epsTTM : 0;
    var roe = s.bookValue > 0 ? s.epsTTM / s.bookValue : 0;
    var rows = [
      [t('marketCap'), I.money(s.price * s.shares)],
      [t('shares'), (s.shares / 1e8).toFixed(2) + (I.getLang() === 'zh' ? ' 亿股' : 'B')],
      [t('pe'), pe ? pe.toFixed(2) : '—'],
      [t('pb'), s.bookValue > 0 ? (s.price / s.bookValue).toFixed(2) : '—'],
      [t('eps'), (s.epsTTM / 100).toFixed(3) + (I.getLang() === 'zh' ? ' 元' : '')],
      [t('bookValue'), (s.bookValue / 100).toFixed(2)],
      ['ROE', (roe * 100).toFixed(1) + '%'],
      [t('divYield'), (s.divYield() * 100).toFixed(2) + '%'],
      [t('sentiment'), (s.sentiment * 100).toFixed(0)],
      [t('netInflow'), (s.flow * 100).toFixed(3) + '%'],
      [t('sectorLabel'), I.getLang() === 'zh' ? s.sectorDef.zh : s.sectorDef.en],
      ['IPO', (s.shares / 1e8).toFixed(1) + (I.getLang() === 'zh' ? ' 亿股本' : 'B shares')]
    ];
    var h = '<div class="fin-grid">';
    for (var i = 0; i < rows.length; i++) {
      h += '<div class="fin-item"><span>' + rows[i][0] + '</span><b>' + rows[i][1] + '</b></div>';
    }
    h += '</div>';
    return h;
  }

  function chainHtml(s) {
    if (window.Render) return window.Render.chainHtml(s, world);
    var lang = I.getLang();
    var ups = [], downs = [];
    for (var i = 0; i < S.CHAIN.length; i++) {
      var c = S.CHAIN[i];
      if (c[1] === s.sector) ups.push({ key: c[0], w: c[2] });
      if (c[0] === s.sector) downs.push({ key: c[1], w: c[2] });
    }
    function stocksOf(key, limit) {
      var out = [];
      for (var j = 0; j < world.stocks.length && out.length < limit; j++) {
        if (world.stocks[j].sector === key) out.push(world.stocks[j]);
      }
      return out;
    }
    function block(title, list) {
      if (!list.length) return '<div class="chain-empty">—</div>';
      var h = '<div class="chain-block"><h3>' + title + '</h3>';
      for (var k = 0; k < list.length; k++) {
        var sec = S.SECTORS[list[k].key];
        h += '<div class="chain-sec"><span class="sec-name">' + (lang === 'zh' ? sec.zh : sec.en) +
          '</span><span class="sec-w">×' + list[k].w.toFixed(2) + '</span></div>';
        var sts = stocksOf(list[k].key, 3);
        for (var m = 0; m < sts.length; m++) {
          var st = sts[m];
          h += '<div class="chain-stock" data-id="' + st.id + '">' +
            '<span>' + (lang === 'zh' ? st.zh : st.en) + '</span>' +
            '<span class="' + cls(st.chg) + '">' + I.px(st.price) + ' ' + I.pct(st.chg) + '</span></div>';
        }
      }
      return h + '</div>';
    }
    return '<div class="chain-wrap">' + block(t('upstream'), ups) + block(t('downstream'), downs) + '</div>';
  }

  function qtyFmt(n) {
    if (window.Util) return window.Util.qtyFmt(n);
    n = Math.round(n || 0);
    if (n >= 1e8) return (n / 1e8).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e4) return Math.round(n / 1e3) + 'K';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(n);
  }

  function annualHtml(s) {
    if (window.Tables) return window.Tables.annualHtml(s);
    var hs = s.halfs || [];
    if (!hs.length) return '<div class="empty">' + t('annualNone') + '</div>';
    var h = '<div class="annual-wrap">';
    for (var i = 0; i < Math.min(hs.length, 6); i++) {
      var x = hs[i], pl = x.pl, bs = x.bs, cf = x.cf, ind = x.ind;
      h += '<details class="an-item"' + (i === 0 ? ' open' : '') + '>' +
        '<summary><b>' + x.date + '</b><span class="an-cap">' + t('anCap') + ' ' + I.money(x.cap) + '</span>' +
        '<span class="an-roi">ROE ' + ind.roe + '%</span></summary>' +
        '<div class="an-grid">' +
        '<div class="an-col"><h5>' + t('anPL') + '</h5>' +
        anRow(t('anRev'), pl.rev) + anRow(t('anCost'), pl.cost) + anRow(t('anGross'), pl.gross) +
        anRow(t('anSell'), pl.sell) + anRow(t('anAdm'), pl.adm) + anRow(t('anRd'), pl.rd) +
        anRow(t('anFin'), pl.fin) + anRow(t('anTax'), pl.tax) + anRow(t('anNet'), pl.net, 1) +
        anRow(t('anEps'), null, 0, pl.eps.toFixed(3) + '元') + '</div>' +
        '<div class="an-col"><h5>' + t('anBS') + '</h5>' +
        anRow(t('anCash'), bs.cash) + anRow(t('anInv'), bs.inv) + anRow(t('anRec'), bs.rec) +
        anRow(t('anFix'), bs.fix) + anRow(t('anTA'), bs.ta, 1) + anRow(t('anDebt'), bs.debt) +
        anRow(t('anEq'), bs.equity, 1) + '</div>' +
        '<div class="an-col"><h5>' + t('anCF') + '</h5>' +
        anRow(t('anCFOp'), cf.op) + anRow(t('anCFInv'), cf.inv) + anRow(t('anCFFin'), cf.fin) +
        anRow(t('anCFNet'), cf.netCash, 1) + '<h5>' + t('anInd') + '</h5>' +
        anRow(t('anGrossM'), null, 0, ind.grossMargin + '%') + anRow(t('anNetM'), null, 0, ind.netMargin + '%') +
        anRow(t('anRoe'), null, 0, ind.roe + '%') + anRow(t('anRoa'), null, 0, ind.roa + '%') +
        anRow(t('anDR'), null, 0, ind.debtRatio + '%') + anRow(t('anCur'), null, 0, ind.current) +
        anRow(t('anQuick'), null, 0, ind.quick) + anRow(t('anBvps'), null, 0, ind.bvps + '元') + '</div>' +
        '</div></details>';
    }
    return h + '</div>';
  }

  function anRow(label, cents, strong, txt) {
    var v = txt != null ? txt : I.money(cents || 0);
    return '<div class="an-row' + (strong ? ' strong' : '') + '"><span>' + label + '</span><b>' + v + '</b></div>';
  }

  function tapeHtml(s) {
    if (window.Tables) return window.Tables.tapeHtml(s);
    var all = (s.trades || []).slice(-160);
    var map = {}, order = [];
    for (var i = all.length - 1; i >= 0; i--) {
      var x = all[i];
      var ph = Math.abs((x.t || 0) % 24);
      var key = ph + '|' + x.price;
      if (!map[key]) {
        map[key] = { ph: ph, price: x.price, n: 0, buy: 0, sell: 0 };
        order.push(key);
      }
      map[key].n++;
      if (x.side === 'buy') map[key].buy++; else map[key].sell++;
    }
    var rows = order.slice(0, 5).map(function (k) { return map[k]; });
    var h = '<div class="tape-head tape5h"><span>时间</span><span>方向</span><span>价格</span><span>笔数</span></div>';
    for (var j = 0; j < rows.length; j++) {
      var r = rows[j];
      var clk = (S.phaseClock ? S.phaseClock(r.ph) : '');
      var isBuy = r.buy >= r.sell;
      h += '<div class="tape-row tape5">' +
        '<span class="tp-t">' + clk + '</span>' +
        '<span class="tp-s ' + (isBuy ? 'up' : 'down') + '">' + (isBuy ? t('buy') : t('sell')) + '</span>' +
        '<span class="' + (isBuy ? 'up' : 'down') + '">' + I.px(r.price) + '</span>' +
        '<span class="tp-q">' + r.n + ' 笔</span></div>';
    }
    if (!rows.length) h += '<div class="empty">' + t('empty') + '</div>';
    return h;
  }

  function fmtTick(tk) {
    var d = world.dateOf ? world.dateOf(tk) : null;
    return 'T' + tk;
  }


  /* ============ 资讯中心（放大阅读 + 筛选 + 看点）============ */
  var nmEl = null, nmTab = 'all', nmSector = '', nmQ = '', nmSel = null, nmFeedSel = null;
  function nmNode() {
    if (nmEl && document.body.contains(nmEl)) return nmEl;
    nmEl = document.createElement('div');
    nmEl.id = 'newsModal';
    nmEl.className = 'panel hidden';
    nmEl.innerHTML = '<div class="panel-card nm-card">' +
      '<div class="panel-head"><h2 data-i18n="newsCenter">资讯中心</h2>' +
      '<button class="modal-close" id="nmClose">×</button></div>' +
      '<div class="nm-bar">' +
      '<div class="nm-tabs">' +
      '<button class="nm-t on" data-nmt="all" data-i18n="nmAll">全部</button>' +
      '<button class="nm-t" data-nmt="1" data-i18n="nmT1">一级</button>' +
      '<button class="nm-t" data-nmt="2" data-i18n="nmT2">二级</button>' +
      '<button class="nm-t" data-nmt="3" data-i18n="nmT3">三级</button>' +
      '<button class="nm-t" data-nmt="feed" data-i18n="nmFeed">看点</button>' +
      '</div>' +
      '<select id="nmSector" class="nm-sel"></select>' +
      '<input id="nmQ" class="nm-q" type="text" data-i18n-ph="nmSearch" placeholder="搜索">' +
      '</div>' +
      '<div class="nm-body"><div class="nm-list" id="nmList"></div><div class="nm-detail" id="nmDetail"></div></div>' +
      '</div>';
    document.body.appendChild(nmEl);
    var close = document.getElementById('nmClose');
    if (close) close.addEventListener('click', function () { nmClose(); });
    nmEl.addEventListener('click', function (e) {
      var tb = e.target.closest('[data-nmt]');
      if (tb) { nmTab = tb.getAttribute('data-nmt'); window.__nmTab = nmTab; nmSel = 0; if (nmTab !== 'feed') nmFeedSel = null; nmRender(); return; }
      var it = e.target.closest('[data-nm-id]');
      if (it) { nmSel = String(it.getAttribute('data-nm-id')); nmRender(); return; }
      var fo = e.target.closest('[data-feed-open]');
      if (fo) { nmFeedSel = String(fo.getAttribute('data-feed-open')); nmRender(); return; }
      if (e.target === nmEl) nmClose();
    });
    var sel = document.getElementById('nmSector');
    if (sel) sel.addEventListener('change', function () { nmSector = this.value; nmRender(); });
    var qn = document.getElementById('nmQ');
    if (qn) qn.addEventListener('input', function () { nmQ = this.value; nmRender(); });
    return nmEl;
  }
  function nmClose() { if (nmEl) nmEl.classList.add('hidden'); }
  function nmOpen() {
    var n = nmNode();
    window.__nmTab = nmTab;
    n.classList.remove('hidden');
    try { nmForumBind(); } catch (e) {}
    var sel = document.getElementById('nmSector');
    if (sel && !sel.options.length) {
      var opts = ['<option value="">' + t('nmAllSectors') + '</option>'];
      var keys = Object.keys(S.SECTORS);
      for (var i = 0; i < keys.length; i++) {
        var d = S.SECTORS[keys[i]];
        opts.push('<option value="' + keys[i] + '">' + (I.getLang() === 'zh' ? d.zh : d.en) + '</option>');
      }
      sel.innerHTML = opts.join('');
    }
    nmRender();
  }
  function nmFeedHtml() {
    if (window.Forum && window.Forum.ready) { try { return window.Forum.html(); } catch (e) { window.__ferr2 = (e && e.message) || String(e); } }
    var _h = '';
    if (nmTab === 'feed') {
      var z2 = I.getLang() === 'zh';
      _h += '<div class="fd-compose"><input id="fdTitle" maxlength="60" placeholder="' + (z2 ? '说点什么…（标题）' : 'Say something… (title)') + '">' +
        '<textarea id="fdBody" rows="2" maxlength="200" placeholder="' + (z2 ? '补充你的逻辑、仓位、止损（可选）' : 'Your logic, sizing, stop (optional)') + '"></textarea>' +
        '<button class="btn btn-primary" data-feed-post="1">' + (z2 ? '发帖' : 'Post') + '</button></div>';
    }

    var arr = world.feedOf ? world.feedOf(40) : [];
    if (!arr.length) return '<div class="nm-empty">' + t('nmEmpty') + '</div>';
    var h = '';
    for (var i = 0; i < arr.length; i++) {
      var f = arr[i];
      var zh = I.getLang() === 'zh';
      var pick = (nmFeedSel && String(nmFeedSel) === String(f.id));
      h += '<div class="fd-post' + (pick ? ' open' : '') + '" data-f-open="' + esc(f.id) + '">' +
        '<div class="fd-head">' + (f.pinned ? '<span class="fd-pin">🔥 ' + (I.getLang() === 'zh' ? '置顶' : 'TOP') + '</span>' : '') +
        '<span class="fd-avt' + (f.gov ? ' gov' : '') + '">' + (zh ? f.kindZh : f.kindEn) + '</span>' +
        (f.comeback ? '<span class="fd-cb">' + (zh ? '楼主回来了' : 'OP is back') + '</span>' : '') +
        '<b class="fd-author">' + esc(zh ? f.author : (f.authorEn || f.author)) + '</b>' +
        '<span class="fd-day">' + f.date + (f.time ? ' ' + f.time : '') + (f.ip ? ' · ' + f.ip : '') + '</span>' +
        '<span class="fd-like"><button class="fd-btn" data-feed-like="' + esc(f.id) + '">♥ ' + f.likes + '</button>' +
        '<button class="fd-btn" data-feed-repost="' + esc(f.id) + '">↻ ' + (f.reposts || 0) + '</button></span></div>' +
        '<div class="fd-title">' + esc((zh ? f.zh : f.en).slice(0, 52)) + ((zh ? f.zh : f.en).length > 52 ? '…' : '') + '</div>' +
        (pick ? '<div class="fd-body ' + (f.stance === 'up' ? 'up' : (f.stance === 'down' ? 'down' : '')) + '">' +
          esc(zh ? f.zh : f.en) + '</div><div class="fd-reps">' : '<div class="fd-more">' + (zh ? '点击查看全文与 ' + f.replies.length + ' 条评论' : 'Tap to read and ' + f.replies.length + ' replies') + '</div><div class="fd-reps" style="display:none">');
      for (var r = 0; r < f.replies.length; r++) {
        var p = f.replies[r];
        h += '<div class="fd-rep att-' + p.att + '"><b>' + esc(zh ? p.user : (p.userEn || p.user)) + '</b>' +
          '<span>' + esc(zh ? p.text : (p.textEn || p.text)) + '</span>' +
          (p.ip ? '<i class="fd-ip">' + esc(p.ip) + '</i>' : '') + '</div>';
      }
      h += '</div></div>';
    }
    return _h + h;
  }
  /* 论坛点击直连：不依赖事件冒泡/模块内部的 e.target 判断 */
  function nmForumBind() {
    var n = nmNode();
    if (n._fb) return;
    n._fb = true;
    n.addEventListener('click', function (e) {
      if (!(window.Forum && window.Forum.ready)) return;
      /* 先把所有控件（排序/只看楼主/回复/取消/点赞/转发/发评论/发帖）交给模块自己处理 */
      try { if (window.Forum.click(e) === true) { e.preventDefault(); return; } } catch (er) { window.__ferr = (er && er.message) || String(er); }
      var tg = e.target;
      var kids = tg.closest && tg.closest('[data-f-kids]');
      if (kids) { var k = kids.getAttribute('data-f-kids'); window.Forum.kids[k] = !window.Forum.kids[k]; window.Forum.render(); e.preventDefault(); return; }
      var hc = tg.closest && tg.closest('[data-f-hidecom]');
      if (hc) { window.Forum.hideCom = !window.Forum.hideCom; window.Forum.render(); e.preventDefault(); return; }
      var back = tg.closest && tg.closest('[data-f-back]');
      if (back) { window.Forum.sel = null; window.Forum.render(); e.preventDefault(); return; }
      var op = tg.closest && tg.closest('[data-f-open]');
      if (op) { window.Forum.sel = op.getAttribute('data-f-open'); window.Forum.render(); e.preventDefault(); return; }
    }, false);
  }

  function nmRender() {
    var list = document.getElementById('nmList');
    var det = document.getElementById('nmDetail');
    if (!list) return;
    var tabs = nmNode().querySelectorAll('.nm-t');
    for (var ti = 0; ti < tabs.length; ti++) {
      tabs[ti].classList.toggle('on', tabs[ti].getAttribute('data-nmt') === nmTab);
    }
    if (nmTab === 'feed') {
      det.innerHTML = '';
      list.classList.add('full');
      if (window.Forum && window.Forum.ready) {
        try { window.Forum.render(); return; } catch (e) { window.__ferr3 = (e && e.message) || String(e); }
      }
      list.innerHTML = nmFeedHtml();
      return;
    }
    list.classList.remove('full');
    var arr = world.newsFilter ? world.newsFilter({ tier: nmTab === 'all' ? 0 : +nmTab, sector: nmSector, q: nmQ, limit: 80 }) : [];
    if (!arr.length) { list.innerHTML = '<div class="nm-empty">' + t('nmEmpty') + '</div>'; det.innerHTML = ''; return; }
    if (nmSel === null || nmSel === undefined || nmSel === '' || +nmSel >= arr.length) nmSel = 0;
    var h = '';
    for (var i = 0; i < arr.length; i++) {
      var n = arr[i];
      h += '<div class="nm-item t' + (n.tier || 2) + (String(i) === String(nmSel) ? ' sel' : '') + '" data-nm-id="' + i + '">' +
        '<span class="nm-tag">T' + (n.tier || 2) + '</span>' +
        '<span class="nm-txt">' + esc(I.getLang() === 'zh' ? n.zh : n.en) + '</span>' +
        '<span class="nm-time">' + (n.date || '') + '</span></div>';
    }
    list.innerHTML = h;
    var cur = arr[+nmSel] || arr[0];
    var zh2 = I.getLang() === 'zh';
    var st = cur.stockId ? world.byId.get(cur.stockId) : null;
    det.innerHTML = '<div class="nd-head"><span class="nm-tag">T' + (cur.tier || 2) + '</span>' +
      '<span class="nd-date">' + (cur.date || '') + ' ' + (S.phaseClock ? S.phaseClock(cur.tick % 24) : '') + '</span></div>' +
      '<h3 class="nd-title">' + esc(zh2 ? cur.zh : cur.en) + '</h3>' +
      (st ? '<div class="nd-stock" data-stock="' + st.id + '">' + esc(zh2 ? st.zh : st.en) + ' · ' +
        (st.price / 100).toFixed(2) + ' <span class="' + cls(st.chg) + '">' + (st.chg >= 0 ? '+' : '') + (st.chg * 100).toFixed(2) + '%</span></div>' : '') +
      '<div class="nd-body">' + esc(zh2 ? cur.zh : cur.en) + '</div>' +
      '';
  }

  /* 右侧新闻卡：点条目或点「放大」进资讯中心 */
  document.addEventListener('click', function (e) {
    if (e.target.closest('#btnEvents')) { openPanel('evPanel'); renderEvents(); return; }
    var lk = e.target.closest && e.target.closest('[data-feed-like]');
    if (lk) { e.preventDefault(); world.likeFeed(lk.getAttribute('data-feed-like')); nmRender(); return; }
    var rp = e.target.closest && e.target.closest('[data-feed-repost]');
    if (rp) { e.preventDefault(); e.stopPropagation(); world.repostFeed(rp.getAttribute('data-feed-repost')); nmRender(); return; }
    var pb = e.target.closest && e.target.closest('[data-feed-post]');
    if (pb) {
      e.preventDefault();
      var tt = (document.getElementById('fdTitle') || {}).value || '';
      var bb = (document.getElementById('fdBody') || {}).value || '';
      var rs = world.postFeed(tt, bb);
      if (rs && rs.ok) { if (typeof toast === 'function') toast(I.getLang() === 'zh' ? '已发布' : 'Posted'); nmRender(); }
      else if (typeof toast === 'function') toast(I.getLang() === 'zh' ? '写点内容再发' : 'Write something first');
      return;
    }
    if (e.target.closest('#btnNewsZoom')) { nmOpen(); return; }
    var card = e.target.closest('#newsList .news-item');
    if (card) {
      if (e.target.closest('[data-stock]') || e.target.closest('a') || e.target.closest('button')) return;
      nmOpen();
    }
  }, true);

  function newsHtml(s) {
    if (window.Render) return window.Render.newsHtml(s, world);
    var lang = I.getLang();
    var items = world.news.slice(-40).reverse();
    var h = '';
    for (var i = 0; i < items.length; i++) {
      var n = items[i];
      var txt = lang === 'zh' ? n.zh : n.en;
      var mine = (lang === 'zh' ? s.zh : s.en) && txt.indexOf(lang === 'zh' ? s.zh : s.en) >= 0;
      h += '<div class="news-item' + (mine ? ' mine' : '') + '">' +
        '<span class="news-kind k-' + n.kind + '">' + I.kindName(n.kind) + '</span>' +
        '<span class="news-text">' + esc(txt) + '</span>' +
        '<span class="news-date">' + (S.phaseClock && n.tick != null ? S.phaseClock(n.tick % 24) + ' ' : '') + esc(n.date) + '</span></div>';
    }
    if (!items.length) h += '<div class="empty">' + t('noNews') + '</div>';
    return h;
  }

  // ---------------------------------------------------------------- ticket
  function oppPrice(s, sd) {
    // 对手价：买用卖一，卖用买一；盘口空了退回最新价
    var b = s.book;
    if (sd === 'buy') {
      var a = b.bestAsk();
      return a || s.price;
    }
    var bb = b.bestBid();
    return bb || s.price;
  }

  function setOppPrice() {
    if (!selected) return;
    var px = oppPrice(selected, side);
    $('inpPrice').value = (px / 100).toFixed(2);
    tickInfo();
  }

  function L(zh, en) { return I.getLang() === 'zh' ? zh : en; }

  function renderLevInfo() {
    var el = $('levInfo');
    if (!el || !world || !selected) return;
    var debt = world.playerDebt ? world.playerDebt() : 0;
    var lines = world.creditLines ? world.creditLines() : [];
    var room = 0, best = 9, i;
    for (i = 0; i < lines.length; i++) {
      room += lines[i].room;
      if (lines[i].rate < best) best = lines[i].rate;
    }
    var lev = Math.max(1, Math.min(50, parseFloat($('inpLev').value) || 1));
    var px = parseFloat($('inpPrice').value) || selected.price / 100;
    var qty = parseInt($('inpQty').value, 10) || 0;
    var cost = Math.round(px * 100) * qty;
    var needCredit = Math.max(0, cost - Math.round(cost / lev));
    el.innerHTML = L('可借 ', 'Credit ') + '<b>' + I.money(room) + '</b>' +
      L(' · 最优 ', ' · best ') + '<b>' + (best * 100).toFixed(2) + '%</b>' +
      (debt > 0 ? L(' · 负债 ', ' · debt ') + '<b>' + I.money(debt) + '</b>' : '') +
      (cost > 0 ? '<br>' + L('本单需借 ', 'need ') + I.money(needCredit) + ' (' + lev.toFixed(2) + '×)' : '');
  }

  function doLevBuy() {
    var s = selected;
    if (!s) return;
    var ask = s.book.bestAsk();
    var px = Math.round((parseFloat($('inpPrice').value) || (ask ? ask / 100 : s.price / 100)) * 100);
    var qty = Math.floor((parseInt($('inpQty').value, 10) || 0) / LOT) * LOT;
    var lev = Math.max(1, Math.min(50, Math.round((parseFloat($('inpLev').value) || 5) * 100) / 100));
    if (qty < LOT) { toast(t('noShares')); return; }
    var r = world.leveragedBuy(s.id, px, qty, lev);
    if (!r.ok) {
      if (r.why === 'nocredit') toast(L('银行额度不足，还差 ', 'Not enough credit, short ') + I.money(r.need));
      else if (r.why === 'order') toast(L('下单失败', 'Order rejected'));
      else toast(L('杠杆买入失败', 'Leverage buy failed'));
      return;
    }
    toast(L('杠杆 ', 'Leverage ') + lev.toFixed(2) + '× ' + L('买入 ', 'buy ') + qty + ' @ ' + (px / 100).toFixed(2) +
      (r.borrowed > 0 ? L('，借入 ', ', borrowed ') + I.money(r.borrowed) : ''));
    renderAll();
    renderLevInfo();
  }

  function renderEvents() {
    var box = $('evBody'); if (!box || !world) return;
    var evs = world.events || [];
    if (!evs.length) { box.innerHTML = '<div class="empty">' + t('eventsNone') + '</div>'; return; }
    var h = '';
    for (var i = 0; i < evs.length; i++) {
      var e = evs[i], st = world.byId.get(e.stockId);
      var span = e.done ? (e.days + ' ' + t('daysWord')) : (t('evOngoing') + ' ' + Math.max(0, e.left) + ' ' + t('daysWord'));
      var mv = e.moveSum >= 0 ? '+' + e.moveSum.toFixed(2) + '%' : e.moveSum.toFixed(2) + '%';
      var streak = e.streak > 0 ? (' · ' + e.streak + ' ' + t('evStreak')) : '';
      var who = (e.kind === 'player') ? '<span class="ev-me">' + t('evMine') + '</span>' : '';
      h += '<div class="ev-item k-' + (e.kind || 'other') + '">' +
        '<div class="ev-top"><span class="ev-kind">' + t('evKind_' + (e.kind || 'other')) + '</span>' + who +
        '<span class="ev-day">D' + e.day + '</span></div>' +
        '<div class="ev-txt">' + esc(I.getLang() === 'zh' ? e.zh : (e.en || e.zh)) + '</div>' +
        (st ? '<div class="ev-link" data-stock="' + st.id + '">' + esc(I.getLang() === 'zh' ? st.zh : st.en) + '</div>' : '') +
        '<div class="ev-meta">' + span + streak + ' · ' + t('evMove') + ' ' + mv + '</div>' +
        (e.verdict ? '<div class="ev-verdict">' + esc(I.getLang() === 'zh' ? e.verdict : e.verdictEn) + '</div>' : '') +
        '</div>';
    }
    box.innerHTML = h;
  }

  function renderTicketInfo() {
    var p = world.player, s = selected;
    if (!s) return;
    var f = world.fund;
    var fundReady = !!(f && f.state === 'open');
    $('btnUseFund').classList.toggle('hidden', !fundReady);
    $('btnUseFund').classList.toggle('active', fundMode && fundReady);
    var price = parseFloat($('inpPrice').value) || s.price / 100;
    var qty = parseInt($('inpQty').value, 10) || 0;
    var amount = Math.round(price * 100) * qty;
    var avail;
    if (fundMode && fundReady) avail = t('fundCash') + ' ' + I.money(f.cash);
    else if (side === 'buy') avail = t('cash') + ' ' + I.money(p.cash);
    else {
      var _lk = world.lockedSell ? world.lockedSell(p, s) : 0;
      var _av = p.pos(s) - _lk;
      avail = t('positionValue') + ' ' + p.pos(s) + ' 股' + (_lk > 0 ? L(' · 可卖 ' + _av + ' 股', ' · sellable ' + _av) : '');
    }
    var bg = $('btnSubmit');
    bg.textContent = side === 'buy' ? t('submitBuy') : t('submitSell');
    bg.className = 'btn btn-submit ' + side;
    var debt = world.playerDebt ? world.playerDebt() : 0;
    var _levv = Math.max(1, Math.min(50, parseFloat(($('inpLev') || {}).value) || 1));
    var _cred = world.creditLines ? world.creditLines().reduce(function (a2, l) { return a2 + (l.room || 0); }, 0) : 0;
    var _bpq = side === 'buy' ? (p.cash * _levv) : p.cash;   // 只按自有资金×倍数，不把银行授信算进来（否则数额离谱）
    var _maxQ = Math.floor(_bpq * _levv / Math.max(1, price * 100) / LOT) * LOT;
    $('ticketInfo').innerHTML = '<span class="ti-max">' + t('maxBuy') + ' ' + (_maxQ || 0) + '股</span>' +
      '<span>' + t('amount') + ' ' + I.money(amount) + '</span><span>' + avail + '</span>' +
      (debt > 0 ? '<span class="debt" style="color:#ff9f43">' + L('负债 ', 'Debt ') + I.money(debt) + '</span>' : '');
    var btns = document.querySelectorAll('.side-btn');
    for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('active', btns[i].dataset.side === side);
    renderLevInfo();
  }

  function tickInfo() {
    var s = selected;
    if (!s) return;
    var price = parseFloat($('inpPrice').value) || 0;
    var qty = parseInt($('inpQty').value, 10) || 0;
    $('ticketInfo').innerHTML = '<span>' + t('amount') + ' ' + I.money(Math.round(price * 100) * qty) +
      '</span><span>' + t('cash') + ' ' + I.money(world.player.cash) + '</span>';
  }

  function syncLevCta() {
    var el = $('inpLev'); if (!el) return;
    var lev = Math.max(1, Math.min(50, parseFloat(el.value) || 1));
    if (String(parseFloat(el.value || 1)) !== String(lev)) el.value = lev.toFixed(2);
    var btn = $('btnSubmit');
    if (btn && !fundMode) {
      var base = side === 'buy' ? t('buy') : t('sell');
      btn.textContent = (side === 'buy' && lev > 1) ? base + ' ×' + lev.toFixed(2) : base;
      btn.classList.toggle('levelled', side === 'buy' && lev > 1);
    }
    var info = $('levInfo');
    if (info && world.creditLines) {
      var tot = 0, best = 1;
      world.creditLines().forEach(function (l) { tot += l.room || 0; if (l.rate && (best === 1 || l.rate < best)) best = l.rate; });
      info.textContent = t('levInfoTxt', { n: I.money(tot), r: (best * 100).toFixed(2) + '%' });
    }
  }

  function bindQtySelect() {
    var sel = $('selQty');
    if (!sel || sel.__bound) return;
    sel.__bound = true;
    sel.addEventListener('change', function () {
      var v = this.value;
      this.value = '';
      if (!v) return;
      var btn = document.querySelector('.tk-quick .qbtn[data-q="' + v + '"]');
      if (btn) btn.click();
    });
  }

  function bindLevInline() {
    var el = $('inpLev');
    if (!el || el.__bound) return;
    el.__bound = true;
    try {
      var lm = (location.search || '').match(/[?&]lev=([0-9.]+)/);
      if (lm) el.value = Math.max(1, Math.min(50, parseFloat(lm[1]) || 1)).toFixed(2);
    } catch (e0) { window.__levErr1 = e0 && e0.message; }
    el.addEventListener('input', syncLevCta);
    el.addEventListener('change', syncLevCta);
    try {
      var more = $('btnLevMore'), pop = $('levPop');
      if (more && pop) {
        more.addEventListener('click', function (ev) { ev.stopPropagation(); pop.classList.toggle('hidden'); });
        pop.addEventListener('click', function (ev) {
          var b = ev.target.closest('[data-lev]');
          if (!b) return;
          el.value = parseFloat(b.getAttribute('data-lev')).toFixed(2);
          pop.classList.add('hidden');
          syncLevCta();
        });
        document.addEventListener('click', function () { pop.classList.add('hidden'); });
      }
    } catch (e1) { window.__levErr2 = e1 && e1.message; }
    try { syncLevCta(); } catch (e2) { window.__levErr3 = e2 && e2.message; }
  }
  try { bindLevInline(); } catch (eB) { window.__levErrB = eB && eB.message; }
  try { bindQtySelect(); } catch (eQ) { window.__qSelErr = eQ && eQ.message; }
  function submitOrder() {
    var s = selected;
    if (!s) return;
    var price = Math.round((parseFloat($('inpPrice').value) || s.price / 100) * 100);
    var qty = Math.floor((parseInt($('inpQty').value, 10) || 0) / LOT) * LOT;
    if (qty < LOT) { toast(t('noShares')); return; }
    if (price <= 0) { toast(t('invalidPrice') || '—'); return; }
    var useFund = fundMode && world.fund && world.fund.state === 'open';
    var lev = Math.max(1, Math.min(50, parseFloat($('inpLev') && $('inpLev').value) || 1));
    var o;
    if (!useFund && side === 'buy' && lev > 1 && world.leveragedBuy) {
      var lr = world.leveragedBuy(s.id, price, qty, lev);
      if (!lr || !lr.ok) {
        toast(t('levFail_' + ((lr && lr.why) || 'nocredit') || '—') + (lr && lr.need ? ' ' + I.money(lr.need) : ''));
        return;
      }
      toast(t('levBought', { n: lev.toFixed(2), b: I.money(lr.borrowed || 0) }));
      renderAll();
      return;
    }
    o = useFund
      ? world.fundOrder(s.id, side, price, qty, 'limit')
      : world.playerOrder(s.id, side, price, qty, 'limit');
    if (o && o.gated) {
      toast(t('gatedToast', { need: I.money(o.need), board: boardName(s.board) }));
      return;
    }
    if (o && o.blocked) {
      if (o.why === 'locked') toast(L('可卖数量不足：已有卖单挂着', 'Not enough sellable shares (orders pending)'));
      else if (o.why === 'noshort') toast(L('本局不允许做空', 'Shorting is disabled'));
      else if (o.why === 'shortcap') toast(L('做空额度不足', 'Short-sell cap reached'));
      else if (o.why === 'margin') toast(L('保证金不足，需要 ' + I.money(o.need), 'Margin needed ' + I.money(o.need)));
      else toast(L('下单被拒绝', 'Order rejected'));
      return;
    }
    if (!o) { toast(side === 'buy' ? t('insufficient') : t('noShares')); return; }
    if (o && o.remaining > 0 && o.type !== 'market') {
      toast(t('orderSent') + ' ' + (side === 'buy' ? t('buy') : t('sell')) + ' ' + o.remaining + ' @ ' + (o.price / 100).toFixed(2));
    } else {
      toast(t('orderFilled') + ' ' + (side === 'buy' ? t('buy') : t('sell')) + ' ' + (o ? qty - o.remaining : qty) + ' @ ' + (o ? o.price / 100 : price / 100).toFixed(2));
    }
    renderAll();
  }

  // ---------------------------------------------------------------- basket
  function addToBasket() {
    var s = selected;
    if (!s) return;
    var qty = Math.floor((parseInt($('inpQty').value, 10) || 0) / LOT) * LOT;
    if (qty < LOT) { toast(t('noShares')); return; }
    var px = Math.round((parseFloat($('inpPrice').value) || s.price / 100) * 100);
    basket.push({ stockId: s.id, side: side, price: px, qty: qty });
    renderBasket();
    toast(t('addedBasket'));
  }

  function renderBasket() {
    var bar = $('basketBar');
    if (!basket.length) { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');
    $('basketCount').textContent = basket.length + ' ' + t('items');
    var h = '';
    for (var i = 0; i < basket.length; i++) {
      var b = basket[i], s = world.byId.get(b.stockId);
      if (!s) continue;
      var lang = I.getLang();
      h += '<div class="basket-row">' +
        '<span class="bside ' + b.side + '">' + (b.side === 'buy' ? t('buy') : t('sell')) + '</span>' +
        '<span data-stock="' + s.id + '">' + esc(lang === 'zh' ? s.zh : s.en) + '</span>' +
        '<span>' + I.px(b.price) + '</span>' +
        '<span>' + b.qty + '</span>' +
        '<span>' + I.money(b.price * b.qty) + '</span>' +
        '<button class="link-btn" data-bidx="' + i + '">×</button>' +
        '</div>';
    }
    $('basketList').innerHTML = h;
  }

  function submitBasket() {
    var ok = 0, fail = 0;
    for (var i = 0; i < basket.length; i++) {
      var b = basket[i];
      var o = world.playerOrder(b.stockId, b.side, b.price, b.qty, 'limit');
      if (o && !o.blocked && !o.gated) ok++; else fail++;
    }
    toast(t('basketSent', { ok: ok, fail: fail }));
    basket = [];
    renderBasket();
    renderAll();
  }

  var toastTimer = null;
  function toast(msg) {
    var box = $('toast');
    if (!box) {
      box = el('div', 'toast');
      box.id = 'toast';
      document.body.appendChild(box);
    }
    box.textContent = msg;
    box.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.classList.remove('show'); }, 2200);
  }

  // ---------------------------------------------------------------- 音频接线（v125）
  // 思路：不往几十个按钮里各塞一行 Sfx.play()，而是
  //  · 全局委托一个 pointerdown —— 任何 button / tab / 可点卡片都有点击音
  //  · toast() 是全局唯一的反馈出口，按文案语义配音（成交 / 失败 / 奖励 / 到账）
  //  · 音乐按市场情绪切，其余时间 14 首轮播
  function wireAudio() {
    if (!window.Sfx) return;
    try { Sfx.applyPrefs(pref); } catch (e) { }

    document.addEventListener('pointerdown', function (e) {
      var t = e.target && e.target.closest ? e.target.closest(
        'button, .tab, .seg button, .side-item, [data-buy], [data-sell], [data-act], .chip, .nm-tab, .co-act a, input[type=checkbox]'
      ) : null;
      if (!t) return;
      var name = 'click';
      if (t.classList && (t.classList.contains('tab') || t.classList.contains('side-item'))) name = 'tab';
      else if (t.tagName === 'INPUT' && t.type === 'checkbox') name = 'toggle';
      else if (t.closest && t.closest('.seg')) name = 'toggle';
      else if (t.hasAttribute && (t.hasAttribute('data-buy') || t.hasAttribute('data-sell'))) name = 'click';
      Sfx.play(name);
    }, true);

    var _toast = toast;
    toast = function (msg) {
      try {
        var s = String(msg || '');
        if (/失败|不足|错误|无法|不能|超出|拒绝|无效|不可|没有/.test(s)) Sfx.play('error');
        else if (/成交|已买入|已卖出|委托已|下单成功/.test(s)) Sfx.play('fill');
        else if (/恭喜|达成|解锁|上市成功|成就/.test(s)) Sfx.play('tada');
        else if (/风险|警告|注意|强平|追保/.test(s)) Sfx.play('warn');
        else if (/分红|到账|入账|派息/.test(s)) Sfx.play('cash');
        else Sfx.play('popup');
      } catch (e) { }
      return _toast(msg);
    };

    // 市场情绪 → 音乐（只在「regime 变了」时切，避免来回抖）
    var lastRegime = '';
    setInterval(function () {
      if (!world || !window.Sfx) return;
      var idx = world.stats.index || 0, prev = world.stats.indexClose || idx;
      var d1 = prev > 0 ? idx / prev - 1 : 0;
      var r = 'neutral';
      if (d1 <= -0.06) r = 'panic';
      else if (d1 >= 0.06) r = 'euphoria';
      else if (world.mood === 'bear') r = 'bear';
      else if (world.mood === 'bull') r = 'bull';
      if (r !== lastRegime) {
        lastRegime = r;
        try {
          if (r === 'neutral') Sfx.music.resumeList();
          else Sfx.music.setMood(r);
        } catch (e) { }
      }
    }, 8000);
  }

  // ---------------------------------------------------------------- account
  function renderAccount() {
    var eq = playerEquity();
    var posVal = playerPosValue();
    var p = world.player;
    $('myEquity').textContent = I.money(eq);
    $('myCash').textContent = I.money(p.cash);
    $('myPosVal').textContent = I.money(posVal);

    var dayPnl = eq - playerDayStart;
    var dEl = $('myDayPnl');
    dEl.textContent = (dayPnl >= 0 ? '+' : '') + I.money(dayPnl);
    dEl.className = cls(dayPnl);

    var base = world.player.baseCash || 500000000;
    var total = eq - base;
    var tEl = $('myTotalPnl');
    tEl.textContent = (total >= 0 ? '+' : '') + I.money(total) + ' (' + I.pct(total / base) + ')';
    tEl.className = cls(total);

    var rank = world.playerRank || 0;
    $('myRank').textContent = rank ? t('rankOf', { r: rank, n: world.stats.npcs }) : '';
  }

  function renderPositions() {
    var p = world.player, rows = [];
    var lang = I.getLang();
    p.positions.forEach(function (pos) {
      var s = world.byId.get(pos.id);
      if (!s || pos.qty <= 0) return;
      var avg = pos.qty > 0 ? pos.cost / pos.qty : 0;
      var pnl = (s.price - avg) * pos.qty;
      rows.push({ s: s, qty: pos.qty, avg: avg, pnl: pnl, mv: s.price * pos.qty });
    });
    rows.sort(function (a, b) { return b.mv - a.mv; });

    // 只在持仓构成变化时重建行；价格/盈亏就地改文本，卖出按钮才点得动
    var sig = rows.map(function (r) { return r.s.id + ':' + r.qty; }).join(',') + '|' + lang;
    var box = $('myPositions');
    if (sig !== posSig) {
      posSig = sig;
      posRefs = {};
      if (!rows.length) {
        box.innerHTML = emptyCard('📊', t('noPositions'), t('emptyGoRank'), 'rank');
        return;
      }
      var h = '';
      for (var i = 0; i < rows.length; i++) {
        h += '<div class="pos-item" data-id="' + rows[i].s.id + '">' +
          '<div class="pi-top"><span class="pi-name" data-stock="' + rows[i].s.id + '"></span><span class="ppnl"></span></div>' +
          '<div class="pi-bot"><span class="pi-qty"></span><span class="pi-cost"></span>' +
          '<span class="pprice"></span>' +
          '<button class="link-btn psell" data-id="' + rows[i].s.id + '">' + t('sell') + '</button></div></div>';
      }
      box.innerHTML = h;
      var its = box.querySelectorAll('.pos-item');
      for (i = 0; i < its.length; i++) {
        var it = its[i];
        posRefs[it.getAttribute('data-id')] = {
          name: it.querySelector('.pi-name'),
          qty: it.querySelector('.pi-qty'),
          cost: it.querySelector('.pi-cost'),
          price: it.querySelector('.pprice'),
          pnl: it.querySelector('.ppnl')
        };
      }
    }
    for (var j = 0; j < rows.length; j++) {
      var r = rows[j], ref = posRefs[r.s.id];
      if (!ref) continue;
      ref.name.textContent = lang === 'zh' ? r.s.zh : r.s.en;
      ref.qty.textContent = r.qty + t('sharesUnit');
      ref.cost.textContent = t('costPrice') + ' ' + I.px(Math.round(r.avg));
      ref.price.textContent = t('lastPrice') + ' ' + I.px(r.s.price);
      var pctTxt = r.avg > 0 ? (' (') + (r.pnl >= 0 ? '+' : '') + ((r.s.price - r.avg) / r.avg * 100).toFixed(1) + '%)' : '';
      ref.pnl.textContent = (r.pnl >= 0 ? '+' : '') + I.money(r.pnl) + pctTxt;
      ref.pnl.className = 'ppnl ' + cls(r.pnl);
    }
  }

  function renderOrders() {
    var p = world.player;
    var lang = I.getLang();
    var sig = p.orders.map(function (o) { return o.id + ':' + o.remaining; }).join(',') + '|' + lang;
    if (sig === ordSig) return;
    ordSig = sig;
    var h = '';
    if (!p.orders.length) h = emptyCard('🧾', t('noOrders'), t('emptyGoTrade'), 'trade');
    for (var i = p.orders.length - 1; i >= 0; i--) {
      var o = p.orders[i];
      var s = o.stock;
      h += '<div class="order-row"><span class="' + (o.side === 'buy' ? 'up' : 'down') + '">' + (o.side === 'buy' ? t('buy') : t('sell')) + '</span>' +
        '<span data-stock="' + s.id + '">' + esc(lang === 'zh' ? s.zh : s.en) + '</span>' +
        '<span>' + I.px(o.price) + ' × ' + o.remaining + '</span>' +
        '<button class="link-btn cancel" data-oid="' + o.id + '">' + t('cancel') + '</button></div>';
    }
    $('myOrders').innerHTML = h;
  }

  // ---------------------------------------------------------------- leaderboards
  function renderTop1() {
    var lang = I.getLang();
    var b = world.boards || { wealth: world.topList || [], profit: [], loss: [], control: [] };
    var list = rankTab === 'wealth' ? (b.wealth || []) : (b[rankTab] || []);
    var isCtl = rankTab === 'control';
    var topN = Math.max(1, Math.round(world.npcs.length * 0.01));
    $('top1Count').textContent = rankTab === 'wealth'
      ? (topN + ' / ' + world.npcs.length) : (list.length + ' / ' + (world.npcs.length + 1));
    var rows = [], i;
    var cap = top1Expanded ? 60 : 10;
    for (i = 0; i < list.length && rows.length < cap; i++) {
      var it = list[i];
      var n = isCtl ? it.agent : it;
      if (!n || n.dead) continue;
      rows.push(isCtl ? it : n);
    }
    if (!top1Expanded && world.player && rankTab === 'wealth') {
      // 玩家没进前 10 也要能看到自己
      var inRows = false;
      for (i = 0; i < rows.length; i++) if (rows[i] === world.player) inRows = true;
      if (!inRows && list.indexOf(world.player) >= 0) rows.push(world.player);
    }
    var sig = rankTab + '|' + rows.map(function (x) {
      if (isCtl) return x.agent.id + ':' + x.cnt;
      return x.id + '|' + (x.name || '');
    }).join(',') + '|' + lang + '|' + top1Expanded;
    if (sig === top1Sig) { syncTop1Vals(rows, isCtl); return; }
    top1Sig = sig;
    var h = '<div class="lead-head"><span>#</span><span>' + t('name') + '</span><span>' + t('style') + '</span><span>' +
      (isCtl ? t('rankCtrlCol') : (rankTab === 'profit' ? t('rankPnlCol') : (rankTab === 'loss' ? t('rankPnlCol') : t('equity')))) +
      '</span></div>';
    for (i = 0; i < rows.length; i++) {
      var row = rows[i];
      var n2 = isCtl ? row.agent : row;
      var me = n2 === world.player;
      var nm = me ? (lang === 'zh' ? '你' : 'You') : dispName(n2);
      var val;
      if (isCtl) val = row.cnt + ' ' + t('rankCtrlUnit');
      else if (rankTab === 'profit' || rankTab === 'loss') val = I.money(n2._pnl || 0);
      else val = I.money(n2._eq !== undefined ? n2._eq : n2.equity());
      h += '<div class="lead-row' + (me ? ' me' : '') + '" data-npc="' + n2.id + '">' +
        '<span class="lead-rank">' + (i + 1) + '</span>' +
        '<span class="lead-name">' + esc(nm) + '</span>' +
        (isCtl ? '<span class="lead-ctrl" data-ctrl="' + n2.id + '">' + t('ctrlList') + '</span>' : '') +
        '<span class="lead-arch a-' + (n2.archKey || 'retail') + '">' +
        (n2.archKey ? I.archName(n2.archKey) : t('playerStyle')) + '</span>' +
        '<span class="lead-eq ' + (rankTab === 'profit' ? 'up' : (rankTab === 'loss' ? 'down' : '')) + '">' + val + '</span>' +
        '</div>';
    }
    if (!rows.length) h += '<div class="empty">' + (isCtl ? t('rankEmptyCtl') : '—') + '</div>';
    if (top1Expanded || list.length > 10) {
      h += '<div class="lead-more" id="btnTop1More">' +
        (top1Expanded ? t('collapse') : t('showAll')) + '</div>';
    }
    $('top1List').innerHTML = h;
    var cells = $('top1List').querySelectorAll('.lead-eq');
    top1Cells = [];
    for (var ci = 0; ci < cells.length && ci < rows.length; ci++) {
      top1Cells.push({ el: cells[ci], row: rows[ci] });
    }
  }

  function syncTop1Vals(rows, isCtl) {
    if (!top1Cells || top1Cells.length !== rows.length) { top1Sig = ''; return; }
    for (var i = 0; i < top1Cells.length; i++) {
      var c = top1Cells[i], n2 = isCtl ? c.row.agent : c.row;
      var val;
      if (isCtl) val = c.row.cnt + ' ' + t('rankCtrlUnit');
      else if (rankTab === 'profit' || rankTab === 'loss') val = I.money(n2._pnl || 0);
      else val = I.money(n2._eq !== undefined ? n2._eq : n2.equity());
      if (c.el.textContent !== val) c.el.textContent = val;
    }
  }

  function newsHtml(items) {
    var lang = I.getLang();
    var h = '';
    for (var i = 0; i < items.length; i++) {
      var n = items[i];
      var stock = n.stockId ? world.byId.get(n.stockId) : null;
      var name = stock ? (lang === 'zh' ? stock.zh : stock.en) : '';
      var body = esc(I.moneyify ? I.moneyify(lang === 'zh' ? n.zh : n.en) : (lang === 'zh' ? n.zh : n.en));
      if (name) {
        var safeName = esc(name);
        var link = '<a class="st-link" data-stock="' + n.stockId + '">' + safeName + '</a>';
        var at = body.indexOf(safeName);
        // 正文里出现公司名 → 就地变成链接；没出现 → 前面补一个
        body = at >= 0
          ? body.slice(0, at) + link + body.slice(at + safeName.length)
          : link + ' ' + body;
      }
      h += '<div class="news-item t' + (n.tier || 2) + '">' +
        '<span class="news-kind k-' + n.kind + '">' + I.kindName(n.kind) + '</span>' +
        '<span class="news-text">' + body + '</span>' +
        '<span class="news-date">' + esc(n.date) + '</span></div>';
    }
    return h;
  }

  // 右下角总新闻：只显示一级消息（政策、业绩超预期、重大事故这类真会推动股价的）
  function renderNews() {
    var items = world.topNews ? world.topNews(40) : world.news.slice(-40).reverse();
    var h = newsHtml(items);
    if (!items.length) h = '<div class="empty">' + t('noNews') + '</div>';
    checkBreakingNews();
    checkEarnReports();
    $('newsList').innerHTML = h;
  }

  // 个股自己的新闻列表

  function renderStatus() {
    var st = world.stats;
    var lang = I.getLang();
    $('statusLeft').innerHTML =
      '<b>' + t('npcCount') + '</b> ' + st.npcs +
      ' · <b>' + t('named') + '</b> ' + st.named +
      ' · <b>' + t('bankrupt') + '</b> ' + st.bankruptcies +
      ' · <b>' + t('retired') + '</b> ' + st.retirements +
      ' · <b>' + t('valuation') + '</b> ' + (st.valuation * 100).toFixed(0) + '%' +
      ' · <b>' + t('rate') + '</b> ' + (st.rate * 100).toFixed(2) + '%' +
      (st.riskOff ? ' · <b class="down">' + t('riskOff') + ' ' + st.riskOff + '</b>' : '');
  }

  // ---------------------------------------------------------------- profile modal
  // 控股榜点进去：这个人（或基金）控股了哪几家公司
  function showCtrl(agentId) {
    var lang = I.getLang(), n = null, want = String(agentId);
    if (world.player && String(world.player.id) === want) n = world.player;
    for (var i = 0; !n && i < world.npcs.length; i++) if (String(world.npcs[i].id) === want) n = world.npcs[i];
    if (!n && world.funds) {
      for (i = 0; i < world.funds.length; i++) if (String(world.funds[i].id) === want) n = world.funds[i];
    }
    if (!n) return;
    var list = world.controlledBy(n);
    var nm = n.isPlayer ? (lang === 'zh' ? '你' : 'You') : dispName(n);
    var h = '<div class="hold-head-note">' + esc(nm) + ' · ' + t('ctrlTitle') + ' (' + list.length + ')</div>';
    if (!list.length) h += '<div class="hold-empty">' + t('rankEmptyCtl') + '</div>';
    for (i = 0; i < list.length; i++) {
      var r = list[i];
      h += '<div class="hold-row" data-stock="' + r.stock.id + '">' +
        '<span class="hold-rank">' + (i + 1) + '</span>' +
        '<span class="hold-name">' + esc(lang === 'zh' ? r.stock.zh : r.stock.en) + '</span>' +
        '<span class="hold-pct">' + (r.pct * 100).toFixed(1) + '%</span>' +
        '<span class="hold-qty">' + fmtVol(r.qty) + '</span>' +
        '<span class="hold-style">' + I.money(r.value) + '</span></div>';
    }
    $('ctrlBody').innerHTML = h;
    openPanel('ctrlPanel');
  }

  function showProfile(npcId) {
    var n = null;
    if (world.player && String(world.player.id) === String(npcId)) n = world.player;
    if (!n) {
      var want = String(npcId);
      for (var i = 0; i < world.npcs.length; i++) {
        if (String(world.npcs[i].id) === want) { n = world.npcs[i]; break; }
      }
    }
    if (!n) return;
    var lang = I.getLang();
    var eq = n.equity();
    var holds = [];
    n.positions.forEach(function (p) {
      var s = world.byId.get(p.id);
      if (s && p.qty !== 0) holds.push({ s: s, qty: p.qty, mv: p.qty * s.price });
    });
    holds.sort(function (a, b) { return Math.abs(b.mv) - Math.abs(a.mv); });

    var h = '<div class="prof-head"><div class="avatar">' + esc((n.name || '?').slice(0, 1)) + '</div>' +
      '<div><h2>' + esc(dispName(n)) + '</h2>' +
      '<div class="prof-sub">' + I.archName(n.archKey) + ' · ' + t('since') + ' ' + esc(shownDate(n.born)) + '</div></div></div>';
    h += '<div class="prof-grid">' +
      '<div><span>' + t('equity') + '</span><b>' + I.money(eq) + '</b></div>' +
      '<div><span>' + t('cashHold') + '</span><b>' + I.money(n.cash) + '</b></div>' +
      '<div><span>' + t('positions') + '</span><b>' + holds.length + '</b></div>' +
      '</div>';
    if (holds.length) {
      h += '<h3 class="prof-h3">' + t('holdingsTitle') + '</h3><div class="prof-holds">';
      for (var k = 0; k < Math.min(8, holds.length); k++) {
        var hr = holds[k];
        h += '<div class="prof-hold" data-stock="' + hr.s.id + '"><span>' + esc(lang === 'zh' ? hr.s.zh : hr.s.en) + '</span>' +
          '<span>' + hr.qty + '</span><span class="' + cls(hr.s.chg) + '">' + I.pct(hr.s.chg) + '</span></div>';
      }
      h += '</div>';
    }
    $('profileBody').innerHTML = h;
    $('profileModal').classList.remove('hidden');
    $('profileModal').classList.add('open');
  }

  function shownDate(tick) {
    var days = Math.max(0, world.tick - tick);
    var d = new Date(world.date.getTime() - days * 86400000);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // ---------------------------------------------------------------- events
  function bind() {
    // 音频：全局点击音 + toast 配音 + 音量滑杆（v125）
    wireAudio();
    (function bindAudioSliders() {
      var mv = $('setMusic'), sv = $('setSfx');
      if (mv) {
        mv.value = pref.musicVol == null ? 40 : pref.musicVol;
        if ($('setMusicVal')) $('setMusicVal').textContent = mv.value;
        mv.addEventListener('input', function () {
          pref.musicVol = parseInt(mv.value, 10) || 0;
          if ($('setMusicVal')) $('setMusicVal').textContent = mv.value;
          if (window.Sfx) Sfx.applyPrefs(pref);
          savePrefs();
        });
        mv.addEventListener('change', function () { if (window.Sfx) Sfx.play('toggle'); });
      }
      if (sv) {
        sv.value = pref.sfxVol == null ? 60 : pref.sfxVol;
        if ($('setSfxVal')) $('setSfxVal').textContent = sv.value;
        sv.addEventListener('input', function () {
          pref.sfxVol = parseInt(sv.value, 10) || 0;
          if ($('setSfxVal')) $('setSfxVal').textContent = sv.value;
          if (window.Sfx) Sfx.applyPrefs(pref);
          savePrefs();
        });
        sv.addEventListener('change', function () { if (window.Sfx) Sfx.play('toggle'); });
      }
    })();
    // 开始界面 / 面板
    $('btnNewGame').addEventListener('click', function () {
      $('splash').classList.add('hidden');
      setTimeout(function () {
        newWorld(Date.now() % 100000000);
        enterGame(true);
      }, 20);
    });
    $('btnOpenSettings').addEventListener('click', function () { openPanel('settingsPanel'); });
    $('btnBackMenu').addEventListener('click', backToMenu);
    $('btnMenu').addEventListener('click', function () { openPanel('settingsPanel'); });
    $('btnSave').addEventListener('click', function () { openPanel('savePanel'); });
    $('btnFund').addEventListener('click', function () { openPanel('fundPanel'); });
    $('btnCo').addEventListener('click', function () { openPanel('coPanel'); });
    // 任意位置的企业名 / 人名 / 基金名都能点开。
    // 这里刻意不用 click：界面每 100ms 重建一次，按下与抬起之间节点可能被替换，
    // 浏览器就判定"不是同一次点击"。改用 pointerdown→pointerup 自己配对，
    // 只有真的拖动超过 8px 才算滑动而非点击。
    var tapStart = null;
    document.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      var el = e.target.closest('[data-ctrl],[data-stock],[data-npc],[data-fund]');
      if (!el) { tapStart = null; return; }
      tapStart = { x: e.clientX, y: e.clientY, el: el, moved: false };
    }, true);
    document.addEventListener('pointermove', function (e) {
      if (!tapStart) return;
      if (Math.abs(e.clientX - tapStart.x) > 8 || Math.abs(e.clientY - tapStart.y) > 8) tapStart.moved = true;
    }, true);
    document.addEventListener('click', function (e) {
    var t2 = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!t2) return;
    var act = t2.getAttribute('data-act') || '';
    var N0 = '\n';
  var bankActs = ['bnew', 'bdep', 'bwd', 'bloan', 'brepay', 'bco', 'bfound', 'brate', 'blend', 'bbond'];
    var isBankAct = false;
    for (var bi2 = 0; bi2 < bankActs.length; bi2++) if (act.indexOf(bankActs[bi2]) === 0) isBankAct = true;
    if (!isBankAct) return;
    var w = world, p = w.player, amt;
    function withBank(fn) {
      var want = null;
      for (var i9 = 0; i9 < w.banks.length; i9++) if (w.banks[i9].id === bankView) want = w.banks[i9];
      var saved = w.bank;
      if (want) w.bank = want;
      try { return fn(); } finally { w.bank = saved; }
    }

    if (act === 'bnew') {
      bankView = 'new';
      renderBank();
      return;
    }
    if (act === 'bdep') {
      amt = (parseInt(($('bankAmt') || {}).value, 10) || 0) * 1e6;
      var r1 = withBank(function () { return w.bankDeposit(p, ($('bankKind') || {}).value || 'm6', amt); });
      toast(r1.ok ? ('已存入 ' + I.money(r1.amount)) : ('存款失败：' + (r1.why || '')));
      if (r1.ok) renderBank();
    } else if (act.indexOf('bwd:') === 0) {
      var did = act.slice(4);
      var r2 = withBank(function () { return w.bankWithdraw(p, did); });
      if (r2.why === 'early') {
        var okGo = window.confirm('这笔定期还没到期。' + N0 + '提前取出只算活期利息，并扣违约金 ' + I.money(r2.penalty) + '（本金全额退还）。' + N0 + '确定要取吗？');
        if (okGo) {
          var r2b = withBank(function () { return w.bankWithdraw(p, did, { force: true }); });
          toast(r2b.ok ? ('已取出 ' + I.money(r2b.back) + '，违约金 ' + I.money(r2.penalty)) : ('取款失败：' + (r2b.why || '')));
        }
      } else {
        toast(r2.ok ? ('取出 ' + I.money(r2.back) + '（利息 ' + I.money(r2.interest) + '）')
          : ('取款失败：' + (r2.why === 'bankcash' ? '银行现金不足，请稍后再试' : (r2.why || ''))));
      }
    } else if (act === 'bloan') {
      amt = (parseInt(($('bankLoanAmt') || {}).value, 10) || 0) * 1e6;
      var r3 = withBank(function () { return w.bankLoan(p, amt); });
      toast(r3.ok ? ('已放款 ' + I.money(r3.amount) + '，' + r3.days + ' 天后到期') : ('借款被拒：' + (r3.why || '') + (r3.limit ? ' 上限 ' + I.money(r3.limit) : '')));
      if (r3.ok) renderBank();
    } else if (act.indexOf('brepay:') === 0) {
      var rr = w.bankRepay(p, act.slice(7), 1e18);
      toast(rr.ok ? ('已还款 ' + I.money(rr.paid)) : ('还款失败：' + (rr.why || '')));
    } else if (act === 'bfound') {
      var nmNew = ($('newBankName') || {}).value || '我的银行';
      var capNew = (parseInt(($('newBankCap') || {}).value, 10) || 0) * 1e10;
      var fsel = null;
      var rb = w.foundBank({ name: nmNew, capital: capNew, focus: newBankFocus || 'deposit' });
      if (rb.ok) { bankView = rb.bankId; toast('已获准设立 ' + nmNew); }
      else {
        var whyB = rb.why === 'hascompany' ? '你已经有一家公司了' : (rb.why === 'capital' ? '自有资金不足 10 亿' : (rb.why === 'cash' ? '现金不够' : rb.why));
        toast('设立失败：' + whyB);
      }
    } else if (act === 'brate') {
      var rr2 = w.bankSetRate(bankView, 'y1', (parseFloat(($('bankRate') || {}).value) || 3) / 100);
      toast(rr2.ok ? ('一年期利率已调到 ' + (rr2.rate * 100).toFixed(1) + '%') : '只有你自己开的银行能调利率');
    } else if (act === 'bbond') {
      var bAmt = (parseInt(($('bondAmt') || {}).value, 10) || 0) * 1e10;
      var bRate = (parseFloat(($('bondRate') || {}).value) || 5.5) / 100;
      var bDays = parseInt(($('bondDays') || {}).value, 10) || 365;
      var rbd = w.bankIssueBond(bankView, bAmt, bRate, bDays);
      if (rbd.ok) toast('已发行 ' + I.money(rbd.amount) + ' 债券，你已认购');
      else toast('发行失败：' + (rbd.why === 'cash' ? '你的现金不够认购' : (rbd.why === 'small' ? '规模太小（至少 1000 万）' : rbd.why)));
    } else if (act === 'blend') {
      var coSel = $('lendCo');
      var amtWan = parseInt(($('lendAmt') || {}).value, 10) || 0;
      var tp = LEND_TPL[lendTpl || 0];
      var rl = w.playerBankLend(bankView, coSel ? coSel.value : null, amtWan * 1e6, tp.days, tp.rate);
      if (rl.ok) toast('已放款 ' + I.money(rl.amount) + ' 给 ' + (rl.company || '该公司'));
      else toast('放款失败：' + (rl.why === 'cash' ? '银行现金不足' : (rl.why === 'nocorp' ? '该公司没有经营主体' : rl.why)));
    } else if (act === 'bco') {
      amt = (parseInt(($('bankCoAmt') || {}).value, 10) || 0) * 1e6;
      var r4 = w.bankLoanCompany(w.co.stockId, amt);
      toast(r4.ok ? ('公司到账 ' + I.money(r4.amount) + '，利率 ' + (r4.rate * 100).toFixed(1) + '%') : ('公司借款失败：' + (r4.why || '')));
    }
    renderBank();
  });
  // 空状态卡片的快捷动作
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-empty-act]') : null;
    if (!b) return;
    var a = b.getAttribute('data-empty-act');
    if (a === 'rank') { listTab = 'pct'; listSig = ''; renderList(); }
    else if (a === 'trade') { var q0 = $('inpQty'); if (q0) { q0.focus(); q0.select && q0.select(); } }
    e.preventDefault();
  }, true);

  document.addEventListener('pointerup', function (e) {
      var t = tapStart;
      tapStart = null;
      if (!t || t.moved || e.button !== 0) return;
      // 抬起时以当前坐标重新取元素：即使原节点已被替换，也能命中同一个逻辑目标
      var hit = document.elementFromPoint(e.clientX, e.clientY);
      var el = (hit && hit.closest('[data-ctrl],[data-stock],[data-npc],[data-fund]')) || t.el;
      if (!el) return;
      if (el.dataset.ctrl) { showCtrl(el.dataset.ctrl); return; }
      if (el.dataset.stock) {
        closePanel('coPanel'); closePanel('fundPanel'); closePanel('profileModal'); closePanel('ctrlPanel');
        selectStock(el.dataset.stock);
        return;
      }
      if (el.dataset.npc) { showProfile(el.dataset.npc); return; }
      if (el.dataset.fund) {
        viewFundId = el.dataset.fund;
        openPanel('fundPanel');
        renderFund();
        return;
      }
    }, true);
    $('btnWatch').addEventListener('click', function () {      if (!selected) return;
      if (watch[selected.id]) delete watch[selected.id];
      else watch[selected.id] = 1;
      saveWatch();
      renderStockHead();
      renderList();
      toast(watch[selected.id] ? t('addedWatch') : t('removedWatch'));
    });
    var _dtg = $('btnDetailToggle');
    if (_dtg) _dtg.addEventListener('click', function () {
      detailMin = !detailMin;
      localStorage.setItem('guhai.detailMin', detailMin ? '1' : '0');
      applyDetailMin();
    });
    applyDetailMin();
    // 账户卡：点标题在「三行摘要 / 完整明细」之间切换
    var _acct = document.querySelector('.card.account');
    if (_acct) {
      var _ah = _acct.querySelector('.card-head');
      if (_ah) _ah.addEventListener('click', function () {
        _acct.classList.toggle('acct-open');
        try { localStorage.setItem('guhai.acctOpen', _acct.classList.contains('acct-open') ? '1' : '0'); } catch (e) { }
      });
      if (localStorage.getItem('guhai.acctOpen') === '1') _acct.classList.add('acct-open');
    }
    $('chartModes').addEventListener('click', function (e) {
      var b = e.target.closest('.cm'); if (!b) return;
      chartMode = b.dataset.m;
      document.querySelectorAll('.cm').forEach(function (x) { x.classList.toggle('active', x === b); });
      renderChart();
    });
    $('rangeModes').addEventListener('click', function (e) {
      var rb = e.target.closest('.rg'); if (!rb) return;
      document.querySelectorAll('#rangeModes .rg').forEach(function (x) { x.classList.toggle('active', x === rb); });
      chartRange = parseInt(rb.dataset.r, 10) || 0;
      renderChart();
    });
    $('fundBody').addEventListener('click', function (e) {
      var it = e.target.closest('[data-fund]');
      if (!it) return;
      viewFundId = it.dataset.fund;
      renderFund();
    });
    $('coBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]'); if (!b) return;
      var act = b.dataset.act, res;

      if (act === 'govprop') {
        var gb = $('govBill') ? $('govBill').value : 'dividend';
        res = world.govPropose(co.stockId, gb, {});
        if (res.ok) toast((I.getLang() === 'zh' ? '议案已提交，需 ' : 'Proposed, needs ') + Math.round(res.need * 100) + '%');
        else toast(res.why === 'stake' ? (I.getLang() === 'zh' ? '持股不足 5%，无提案权' : 'Need ≥5% to propose') :
          (res.why === 'cool' ? (I.getLang() === 'zh' ? '冷却中还差 ' + res.days + ' 天' : 'Cooling down ' + res.days + 'd') : res.why));
      } else if (act.indexOf('govvote:') === 0) {
        res = world.govVoteNow(act.slice(8));
        if (res.ok) toast((I.getLang() === 'zh' ? (res.passed ? '通过 ' : '否决 ') : (res.passed ? 'Passed ' : 'Rejected ')) + Math.round(res.ratio * 100) + '%');
      } else if (act === 'govtender') {
        var pm = parseFloat(($('govPrem') || {}).value || 20) / 100;
        res = world.govTender(co.stockId, pm);
        if (res.ok) toast((I.getLang() === 'zh' ? '买到 ' + (res.filled / 1e4).toFixed(0) + ' 万股，持股 ' + (res.pct * 100).toFixed(1) + '%，花费 ' : 'Bought ') + I.money(res.cost));
        else toast(res.why === 'nofill' ? (I.getLang() === 'zh' ? '没人愿意卖：要价 ' + (res.px / 100).toFixed(2) + ' 低于其估值' : 'No sellers') : res.why);
      } else if (act.indexOf('submode:') === 0) {
        var smParts = act.slice(8).split(':');
        res = world.coSetSubMode(parseInt(smParts[0], 10), smParts[1]);
        if (res.ok) toast(res.mode === 'indep' ? '已改为独立董事会' : '已收回经营权');
        else toast(res.why === 'cash' ? ('现金不足，整合费用 ' + I.money(res.need)) : res.why);
      } else if (act.indexOf('subdraw:') === 0) {
        var sdId = parseInt(act.slice(8), 10);
        var sdEl = $('sgd_' + sdId);
        var sdAmt = Math.round((parseFloat(sdEl ? sdEl.value : 0) || 0) * 1e6);
        res = world.coSubDraw(sdId, sdAmt);
        if (res.ok) toast('撤资 ' + I.money(res.amount));
        else toast(res.why === 'board' ? '董事会否决了撤资' :
          (res.why === 'over' ? ('超过可撤资上限 ' + I.money(res.cap)) : res.why));
      } else if (act === 'proxy') {
        var pvAmt = Math.round((parseFloat(($('pxBudget') || {}).value || 500) || 500) * 1e6);
        res = world.govProxyStart(co.stockId, pvAmt);
        if (res.ok) toast('代理权争夺开始，目标 ' + Math.round(res.target * 100) + '%');
        else toast(res.why === 'stake' ? '持股不足 10%' : (res.why === 'budget' ? '预算至少 200 万' :
          (res.why === 'cash' ? '现金不足' : (res.why === 'busy' ? '已有一场争夺在进行' : res.why))));
      } else if (act === 'proxyabort') {
        world.govProxyAbort(co.stockId); toast('已放弃争夺');
      } else if (act === 'govelect') {
        world.govElect(world.byId.get(co.stockId));
        toast(I.getLang() === 'zh' ? '已按持股重新选举董事会' : 'Board re-elected');
      } else
      if (act === 'hirestaff' || act === 'firestaff') {
        var lvKey = $('coHireLv') ? $('coHireLv').value : 'basic';
        var hn = parseInt($('coHireN2').value, 10) || 1;
        res = act === 'hirestaff' ? world.coHireStaff(lvKey, hn) : world.coFireStaff(lvKey, hn);
        if (res.ok) toast(t('coHired2', { n: hn }));
      } else if (act === 'sub') {
        var ceoSel = $('coSubCeo');
        res = world.coCreateSub(ceoSel ? ceoSel.value : null);
        if (res.ok) toast(t('coSubOk', { n: res.name }));
      } else if (act.indexOf('closesub:') === 0) {
        res = world.coCloseSub(parseInt(act.slice(9), 10));
        if (res.ok) toast(t('coSubClosed', { amt: I.money(res.back) }));
      } else if (act === 'inject') {
        var ia = Math.round((parseFloat($('coInjectAmt').value) || 0) * 1e6);
        res = world.coInjectCapital(ia);
        if (res.ok) toast(t('coInjectOk', { amt: I.money(ia), cap: I.money(res.capital) }));
        else if (res.why === 'small') toast(t('coInjectSmall'));
        else toast(t('coFail_' + res.why) || res.why);
      } else if (act === 'raise') {
        var ra = Math.round((parseFloat($('coRaiseAmt').value) || 0) * 1e6);
        res = world.coRaise(ra);
        if (res.ok) toast(t('coRaiseOk', { amt: I.money(res.raised), dil: (res.dilute * 100).toFixed(1) }));
        else if (res.why === 'reject') toast(t('coRaiseReject', { pct: Math.round((res.yes || 0) * 100) }));
        else if (res.why === 'cooldown') toast(t('coRaiseCd', { d: res.days }));
        else if (res.why === 'undersub') toast(t('coRaiseUnder'));
        else toast(t('coFail_' + res.why) || res.why);
      } else if (act === 'borrow') {
        var ba = Math.round((parseFloat($('coBorrowAmt').value) || 0) * 1e6);
        res = world.coBorrow(ba);
        if (res.ok) toast(t('coBorrowOk', { amt: I.money(res.amount) }));
      } else if (act === 'repay') {
        var rp = Math.round((parseFloat($('coBorrowAmt').value) || 0) * 1e6);
        res = world.coRepay(rp);
        if (res.ok) toast(t('coRepayOk', { amt: I.money(res.amount) }));
      } else if (act === 'buyback') {
        var bb = Math.round((parseFloat($('coBuybackAmt').value) || 0) * 1e6);
        res = world.coBuyback(bb);
        if (res.ok) toast(t('coBuybackOk', { amt: I.money(res.spent) }));
        else if (res.why === 'cooldown') toast(t('coRaiseCd', { d: res.days }));
      } else if (act === 'acqstart') {
        var sel = $('coAcqSel');
        var pct = (parseFloat($('coAcqPct').value) || 51) / 100;
        res = world.coAcquireStart(parseInt(sel.value, 10), pct);
        if (res.ok) toast(t('coDealStart', { m: res.deal.months }));
        else if (res.why === 'vote') toast(t('coRaiseReject', { pct: Math.round((res.yes || 0) * 100) }));
      } else if (act.indexOf('acqcancel:') === 0) {
        res = world.coDealCancel(act.slice(10));
        if (res.ok) toast(t('coDealClosed'));
      } else if (act.indexOf('board:') === 0) {
        var bp = act.slice(6).split(':');
        res = world.coBoardMeet(parseInt(bp[0], 10), bp[1]);
        if (res.ok) toast(t('coBoard_' + res.msg + 'Ok'));
      } else if (act.indexOf('gov:') === 0) {
        var gk = act.slice(4);
        if (gk === 'layoff') { openLayoffModal(); return; }
        if (gk === 'indep') res = world.coIndepDirector();
        else if (gk === 'audit') res = world.coChangeAuditor();
        else if (gk === 'union') res = world.coUnion();
        else if (gk === 'esop') res = world.coEsop(0.01);
        else if (gk === 'tender') res = world.coTender(0.1);
        else if (gk === 'compliance') res = world.coCompliance();
        else if (gk === 'ir') res = world.coIR();
        else if (gk === 'aide') res = world.coChiefAide();
        if (res && res.ok) toast(t('coGov_' + gk + 'Ok'));
      } else if (act.indexOf('bid:') === 0) {
        res = world.coBid(parseInt(act.slice(4), 10));
      } else if (act === 'brate') {
      var el = document.getElementById('bv2Rate');
      var rv = el ? parseFloat(el.value) : NaN;
      if (!isFinite(rv)) { toast(t('bankSetRateFail')); return; }
      var res = world.bankSetRate ? world.bankSetRate(bv2Bank().id, 'y1', rv / 100) : { ok: false };
      toast(res && res.ok ? t('bankSetRateOk') : t('bankSetRateFail'));
      bv2Render();
    } else if (act === 'oexp') {
      coOrdersExpanded = !coOrdersExpanded;
      renderCo();
    } else if (act.slice(0, 7) === 'oabort:') {
        res = world.coOrderAbort(parseInt(act.slice(7), 10));
        toast(res.ok ? t('coWon') : t('coLost'));
      }
      if (res && !res.ok && act.indexOf('bid:') !== 0) toast(t('coFail_' + res.why) || res.why);
      renderCo();
      renderAll();
    });
    document.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { closePanel(b.dataset.close); });
    });
    // 人才市场弹窗：点候选人入职
    var hireModal = $('hireModal');
    if (hireModal) {
      hireModal.addEventListener('click', function (e) {
        var pk = e.target.closest('[data-pick]');
        if (!pk) return;
        var res = world.coHireFromPool(hireRole, pk.dataset.pick, hireDivId);
        toast(res.ok ? t('coHired', { n: (res.person && res.person.name) || '' }) : (t('coFail_' + res.why) || res.why));
        closeHireModal();
        renderCo();
      });
    }
    // 裁员名单弹窗
    var layModal = $('layoffModal');
    if (layModal) {
      layModal.addEventListener('click', function (e) {
        var lb = e.target.closest('[data-lpct]');
        if (lb) {
          layoffPct = parseFloat(lb.dataset.lpct);
          renderLayoffModal();
          return;
        }
        if (e.target.closest('#btnLayoffGo')) {
          var res = world.coLayoff(layoffPct);
          if (res.ok) toast(t('layoffDone', { n: res.n, s: I.money(res.saveMonthly) }));
          else toast(t('coFail_' + res.why) || res.why);
          closeLayoffModal();
          renderCo();
          renderAll();
        }
      });
    }
    document.querySelectorAll('.panel').forEach(function (p) {
      p.addEventListener('click', function (e) {
        if (e.target === p) p.classList.add('hidden');
      });
    });
    bindSlotClicks('splashSlots');
    bindSlotClicks('gameSlots');
    var bExp = $('btnExportSave'), bImp = $('btnImportSave'), fImp = $('importFile');
    if (bExp) bExp.addEventListener('click', exportSaveFile);
    if (bImp && fImp) {
      bImp.addEventListener('click', function () { fImp.click(); });
      fImp.addEventListener('change', function () {
        importSaveFile(this.files && this.files[0]);
        this.value = '';
      });
    }

    bindSeg('setLang', function (v) {
      pref.lang = v;
      I.setLang(v);
      applyStaticLang();
      document.querySelectorAll('.lang-btn').forEach(function (x) {
        x.classList.toggle('active', x.dataset.lang === v);
      });
      listSig = ''; top1Sig = '';
      renderAll();
    });
    bindSeg('setFps', function (v) { pref.fps = parseInt(v, 10); });
      // 股市设置：这几项都要新开一局才生效
    bindSeg('setCash', function (v) { pref.startCash = parseInt(v, 10); savePrefs(); });
    bindSeg('setNpc', function (v) { pref.npcCount = parseInt(v, 10); savePrefs(); });
    bindSeg('setFunds', function (v) { pref.maxFunds = parseInt(v, 10); savePrefs(); });
    bindSeg('setIpo', function (v) { pref.ipo = parseInt(v, 10); savePrefs(); });
    bindSeg('setDelist', function (v) { pref.delist = parseInt(v, 10); savePrefs(); });
    bindSeg('setIpoScale', function (v) { pref.ipoScale = v; savePrefs(); });
    bindSeg('setMood', function (v) { pref.mood = v; savePrefs(); });
    bindSeg('setShort', function (v) { pref.allowShort = parseInt(v, 10); savePrefs(); });
    bindSeg('setMargin', function (v) { pref.marginLevel = parseInt(v, 10); savePrefs(); });
    bindSeg('setFee', function (v) { pref.feeLevel = parseFloat(v); savePrefs(); });
    bindSeg('setDiv', function (v) { pref.divBase = parseFloat(v); savePrefs(); });
    bindSeg('setPopup', function (v) { pref.popup = parseInt(v, 10); savePrefs(); });

    $('setCash').addEventListener('input', function () {
      var cents = cashFromSlider(parseInt(this.value, 10));
      pref.startCash = cents;
      $('setCashVal').textContent = fmtWan(cents);
      savePrefs();
    });
    $('setNpc').addEventListener('input', function () {
      pref.npcCount = parseInt(this.value, 10);
      $('setNpcVal').textContent = pref.npcCount;
      savePrefs();
    });
    $('setFunds').addEventListener('input', function () {
      pref.maxFunds = parseInt(this.value, 10);
      $('setFundsVal').textContent = pref.maxFunds;
      savePrefs();
    });
    $('setIpoProb').addEventListener('input', function () {
      pref.ipoProb = parseInt(this.value, 10) / 100;
      $('setIpoProbVal').textContent = this.value + '%';
      savePrefs();
    });
    $('setIpoCount').addEventListener('input', function () {
      pref.ipoCount = parseInt(this.value, 10);
      $('setIpoCountVal').textContent = pref.ipoCount;
      savePrefs();
    });
    $('setSpeed').addEventListener('input', function () {
      speed = parseFloat($('setSpeed').value) || 1;
      pref.speed = speed;
      $('setSpeedVal').textContent = speed + '×';
      document.querySelectorAll('.spd').forEach(function (x) {
        x.classList.toggle('active', parseFloat(x.dataset.speed) === speed);
      });
      savePrefs();
    });
    $('setAggr').addEventListener('input', function () {
      pref.aggr = parseFloat($('setAggr').value) || 1;
      pref.event = pref.event;
      $('setAggrVal').textContent = pref.aggr.toFixed(1);
      applyPrefsToSim();
      savePrefs();
    });
    $('setEvent').addEventListener('input', function () {
      pref.event = parseFloat($('setEvent').value) || 1;
      $('setEventVal').textContent = pref.event.toFixed(1);
      applyPrefsToSim();
      savePrefs();
    });

    $('btnPlay').addEventListener('click', function () { running = !running; renderTopbar(); });
    $('btnStep').addEventListener('click', function () { stepOnce(); renderAll(); });
    document.querySelectorAll('.spd').forEach(function (b) {
      b.addEventListener('click', function () {
        speed = parseFloat(b.dataset.speed) || 1;
        document.querySelectorAll('.spd').forEach(function (x) { x.classList.toggle('active', x === b); });
      });
    });
    document.querySelectorAll('.lang-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        I.setLang(b.dataset.lang);
        document.querySelectorAll('.lang-btn').forEach(function (x) { x.classList.toggle('active', x === b); });
        applyStaticLang();
        renderAll();
      });
    });
    $('listTabs').addEventListener('click', function (e) {
      var b = e.target.closest('.tab'); if (!b) return;
      listTab = b.dataset.tab;
      document.querySelectorAll('#listTabs .tab').forEach(function (x) { x.classList.toggle('active', x === b); });
      renderList();
    });
    $('sectorGrid').addEventListener('click', function (e) {
      var c = e.target.closest('.sector-cell'); if (!c) return;
      var was = sectorFilter;
      sectorFilter = (sectorFilter === c.dataset.sector) ? null : c.dataset.sector;
      // 选中板块时把中间的图切到该板块指数走势；再点一次恢复个股
      viewSector = sectorFilter;
      listSig = '';
      renderSectors();
      renderList();
      renderChart();
      if (sectorFilter && sectorFilter !== was) {
        var d = S.SECTORS[sectorFilter];
        toast(t('sectorFiltered', { name: I.getLang() === 'zh' ? d.zh : d.en }));
      }
    });
    $('btnSectorClear').addEventListener('click', function () {
      sectorFilter = null; viewSector = null; listSig = '';
      renderSectors(); renderList(); renderChart();
    });
    $('boardFilter').addEventListener('click', function (e) {
      var b = e.target.closest('.bf'); if (!b) return;
      boardFilter = b.dataset.b;
      document.querySelectorAll('#boardFilter .bf').forEach(function (x) { x.classList.toggle('active', x === b); });
      listSig = '';
      renderList();
    });
    $('detailTabs').addEventListener('click', function (e) {
      var b = e.target.closest('.tab'); if (!b) return;
      detailTab = b.dataset.tab;
      document.querySelectorAll('#detailTabs .tab').forEach(function (x) { x.classList.toggle('active', x === b); });
      renderDetail();
    });
    $('search').addEventListener('input', function (e) { filter = e.target.value; renderList(); });

    $('stockList').addEventListener('click', function (e) {
      var row = e.target.closest('.row'); if (!row) return;
      selectStock(row.dataset.id);
    });
    $('detailBody').addEventListener('click', function (e) {
      // 股东行的点击交给 document 上的统一委托（data-npc / data-fund）处理
      if (e.target.closest('.hold-row')) return;
      var st = e.target.closest('.chain-stock'); if (!st) return;
      selectStock(st.dataset.id);
    });
    $('leadTabs').addEventListener('click', function (e) {
      var b = e.target.closest('.lt'); if (!b) return;
      rankTab = b.dataset.b;
      $('leadTabs').querySelectorAll('.lt').forEach(function (x) { x.classList.toggle('on', x === b); });
      top1Expanded = false;
      top1Sig = '';
      renderTop1();
    });
    $('top1List').addEventListener('click', function (e) {
      if (e.target.closest('#btnTop1More')) { top1Expanded = !top1Expanded; top1Sig = ''; renderTop1(); return; }
      var row = e.target.closest('.lead-row'); if (!row) return;
      showProfile(parseInt(row.dataset.npc, 10));
    });
    $('modalClose').addEventListener('click', function () { $('profileModal').classList.remove('open'); });
    $('profileModal').addEventListener('click', function (e) {
      if (e.target === $('profileModal')) $('profileModal').classList.remove('open');
    });
    $('profileBody').addEventListener('click', function (e) {
      var h = e.target.closest('.prof-hold'); if (!h) return;
      $('profileModal').classList.remove('open');
      selectStock(h.dataset.id);
    });

    document.querySelectorAll('.side-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        side = b.dataset.side;
        setOppPrice();
        renderTicketInfo();
      });
    });
    document.querySelectorAll('.qbtn').forEach(function (b) {
      b.addEventListener('click', function () {
        var f = parseFloat(b.dataset.q);
        if (!selected) return;
        var price = Math.round((parseFloat($('inpPrice').value) || selected.price / 100) * 100);
        if (side === 'buy') {
          var afford = Math.floor(world.player.cash / price / LOT) * LOT * f;
          $('inpQty').value = Math.max(LOT, Math.floor(afford / LOT) * LOT);
        } else {
          var have = world.player.pos(selected) - (world.lockedSell ? world.lockedSell(world.player, selected) : 0);
          if (have <= 0) { $('inpQty').value = 0; renderTicketInfo(); return; }
          $('inpQty').value = Math.max(LOT, Math.floor(have * f / LOT) * LOT);
        }
        renderTicketInfo();
      });
    });
    $('inpPrice').addEventListener('input', tickInfo);
    $('inpQty').addEventListener('input', tickInfo);
    $('btnSubmit').addEventListener('click', submitOrder);
    if ($('btnLevBuy')) $('btnLevBuy').addEventListener('click', doLevBuy);
    if ($('btnRepay')) $('btnRepay').addEventListener('click', function () {
      var d = world.playerDebt ? world.playerDebt() : 0;
      var zh = I.getLang() === 'zh';
      if (d <= 0) { toast(zh ? '没有负债' : 'No debt'); return; }
      var r = world.repayDebt(d);
      if (r && r.ok) {
        toast((zh ? '已还款 ' : 'Repaid ') + I.money(r.paid) +
          (world.playerDebt() > 0 ? ((zh ? '，还剩 ' : ', left ') + I.money(world.playerDebt())) : ''));
      } else { toast(zh ? '可用资金不足' : 'Not enough cash'); }
      renderTicketInfo();
      if (typeof renderLevInfo === 'function') renderLevInfo();
    });
    var lqs = document.querySelectorAll('.lev-quick .qbtn');
    for (var lqi = 0; lqi < lqs.length; lqi++) {
      lqs[lqi].addEventListener('click', function () {
        $('inpLev').value = parseFloat(this.getAttribute('data-lev')).toFixed(2);
        renderLevInfo();
      });
    }
    if ($('inpLev')) $('inpLev').addEventListener('input', renderLevInfo);
    $('btnOppPrice').addEventListener('click', setOppPrice);
    $('btnLimitUp').addEventListener('click', function () {
      $('inpPrice').value = (selected.limitUp() / 100).toFixed(2);
      renderTicketInfo();
    });
    $('btnLimitDown').addEventListener('click', function () {
      $('inpPrice').value = (selected.limitDown() / 100).toFixed(2);
      renderTicketInfo();
    });
    $('btnUseFund').addEventListener('click', function () {
      fundMode = !fundMode;
      renderTicketInfo();
    });
    $('btnAddBasket').addEventListener('click', addToBasket);
    $('btnBasketClear').addEventListener('click', function () { basket = []; renderBasket(); });
    $('btnBasketSubmit').addEventListener('click', submitBasket);
    $('basketList').addEventListener('click', function (e) {
      var b = e.target.closest('[data-bidx]'); if (!b) return;
      basket.splice(parseInt(b.dataset.bidx, 10), 1);
      renderBasket();
    });

    // 持仓里的"卖出"：直接填单，不用先点进公司
    $('myPositions').addEventListener('click', function (e) {
      var b = e.target.closest('.psell');
      if (b) {
        var id = b.dataset.id;
        selectStock(id);
        side = 'sell';
        var s = world.byId.get(id);
        $('inpPrice').value = (oppPrice(s, 'sell') / 100).toFixed(2);
        $('inpQty').value = world.player.pos(s) - (world.lockedSell ? world.lockedSell(world.player, s) : 0);
        renderTicketInfo();
        e.stopPropagation();
        return;
      }
      var tr = e.target.closest('tr[data-id]'); if (!tr) return;
      selectStock(tr.dataset.id);
    });

    $('myOrders').addEventListener('click', function (e) {
      var b = e.target.closest('.cancel'); if (!b) return;
      world.cancelPlayerOrder(parseInt(b.dataset.oid, 10));
      renderOrders();
    });
    $('btnCancelAll').addEventListener('click', function () {
      world.player.orders.slice().forEach(function (o) { world.cancelPlayerOrder(o.id); });
      renderOrders();
    });

    document.addEventListener('keydown', function (e) {
      if (e.target.tagName === 'INPUT') return;
      if (e.code === 'Space') { e.preventDefault(); running = !running; renderTopbar(); }
      if (e.code === 'ArrowRight') { stepOnce(); renderAll(); }
    });

    window.addEventListener('resize', function () { renderChart(); });
  }

  function selectStock(id) {
  try { if (world) { world.focusId = id; if (!world.focusIds) world.focusIds = []; var fi = world.focusIds.indexOf(id); if (fi >= 0) world.focusIds.splice(fi, 1); world.focusIds.unshift(id); if (world.focusIds.length > 8) world.focusIds.length = 8; } } catch (e) {}
  try { if (world) world.focusId = id; } catch (e) {}
    var s = world.byId.get(id);
    if (!s) return;
    selected = s; window.__selId = s.id;
    viewSector = null;   // 点了个股就从板块走势切回来
    // 重统计（M、指数）平时是分批算的，玩家点开时强制刷一次，数字立刻是准的
    if (world.refreshStats) world.refreshStats();
    $('inpPrice').value = (oppPrice(s, side) / 100).toFixed(2);
    renderAll();
  }

  function applyStaticLang() {
    document.querySelectorAll('[data-i18n]').forEach(function (n) {
      var k = n.getAttribute('data-i18n');
      if (!k) return;
      var v = t(k);
      if (!v || !String(v).trim()) { n.style.display = 'none'; n.textContent = ''; return; }
      n.style.display = '';
      n.textContent = v;
    });
    document.querySelectorAll('[data-i18n-ph]').forEach(function (n) {
      var k = n.getAttribute('data-i18n-ph');
      if (k) n.setAttribute('placeholder', t(k));
    });
    $('brandName').textContent = t('brand');
    $('brandSub').textContent = t('subtitle');
    document.title = t('brand') + ' · ' + t('subtitle');
  }

  // ---------------------------------------------------------------- panels
  function openPanel(id) {
    if (id === 'evPanel') { try { renderEvents(); } catch (e) { window.__evErr = e && e.message; } }
    // 银行面板是懒创建的（bv2El），此时 DOM 里还没有 #bankPanel
    if (id === 'bankPanel' && !$(id)) {
      if (typeof bv2Open === 'function') bv2Open();
      return;
    }
    var _el = $(id);
    if (!_el) { window.__panelMiss = (window.__panelMiss || []).concat(id); return; }
    _el.classList.remove('hidden');
    if (id === 'settingsPanel') syncSettingsUI();
    if (id === 'savePanel') renderSaveSlots();
    if (id === 'fundPanel') renderFund();
    if (id === 'coPanel') { renderCo(); bindCoPanel(); bindCoChange(); }
    if (id === 'bankPanel') renderBank();
  }
  function closePanel(id) {
    var el = $(id); if (!el) return;
    el.classList.add('hidden');
    el.classList.remove('open');
  }

  // 初始资金滑杆：0 = 白手起家；1..1000 在 $1,000 ~ $100B 之间按对数平滑推进
  // 全程以「分」为单位计算，显示统一走 I.money()，不再出现"万 / 亿"
  var CASH_MIN = 100000;            // 分 = $1,000
  var CASH_MAX = 10000000000000;    // 分 = $100B
  function _cashStep(v) {
    if (v < 10000000) return 10000;          // < $100K 按 $100 取整
    if (v < 1000000000) return 1000000;      // < $10M  按 $10K 取整
    if (v < 100000000000) return 100000000;  // < $1B   按 $1M 取整
    return 10000000000;                      // 以上按 $100M 取整
  }
  function cashFromSlider(t) {
    if (t <= 0) return 0;
    var k = (t - 1) / 999;
    var v = Math.exp(Math.log(CASH_MIN) + k * (Math.log(CASH_MAX) - Math.log(CASH_MIN)));
    var step = _cashStep(v);
    var r = Math.round(v / step) * step;
    return Math.max(CASH_MIN, r);
  }
  function sliderFromCash(cents) {
    if (!(cents > 0)) return 0;
    if (cents <= CASH_MIN) return 1;
    var t = 1 + 999 * (Math.log(cents) - Math.log(CASH_MIN)) / (Math.log(CASH_MAX) - Math.log(CASH_MIN));
    return Math.max(1, Math.min(1000, Math.round(t)));
  }
  function fmtWan(cents) {
    return cents > 0 ? I.money(cents) : '0';
  }

  // 按本机核数/内存推荐一个 NPC 数量，直接作为默认值（不是提示）
  function recommendNpcs() {
    var cores = navigator.hardwareConcurrency || 4;
    var mem = navigator.deviceMemory || 8;
    var n = cores * 900;
    if (mem <= 4) n = Math.min(n, 3000);
    else if (mem <= 8) n = Math.min(n, 8000);
    // 20 年长跑实测：1200 人以下的市场盘口太薄，指数会自己往下走（3 年 -40%）。
    // 所以推荐值下限压到 2000，用户仍然可以手动调低。
    return Math.max(2000, Math.min(8000, Math.round(n / 1000) * 1000));
  }

  function syncSettingsUI() {
    try {
      var dbgSeg = $('setDebug');
      if (dbgSeg) {
        var dbgOn = localStorage.getItem('guhai.debug') === '1';
        Array.prototype.forEach.call(dbgSeg.querySelectorAll('button'), function (b) {
          b.classList.toggle('on', (b.getAttribute('data-v') === '1') === dbgOn);
        });
        if (!dbgSeg.__bound) {
          dbgSeg.__bound = true;
          dbgSeg.addEventListener('click', function (e) {
            var b = e.target.closest('button'); if (!b) return;
            var on = b.getAttribute('data-v') === '1';
            localStorage.setItem('guhai.debug', on ? '1' : '0');
            Array.prototype.forEach.call(dbgSeg.querySelectorAll('button'), function (x) {
              x.classList.toggle('on', x === b);
            });
            var p = $('dbgPanel');
            if (p) p.classList.toggle('hidden', !on);
          });
        }
      }
    } catch (e) {}

    var segs = {
      setLang: pref.lang, setFps: String(pref.fps), 
      setIpo: String(pref.ipo), setDelist: String(pref.delist),
      setIpoScale: pref.ipoScale,
      setMood: pref.mood, setShort: String(pref.allowShort),
      setMargin: String(pref.marginLevel), setFee: String(pref.feeLevel),
      setDiv: String(pref.divBase), setPopup: String(pref.popup)
    };
    Object.keys(segs).forEach(function (id) {
      var box = $(id); if (!box) return;
      box.querySelectorAll('button').forEach(function (b) {
        b.classList.toggle('on', b.dataset.v === segs[id]);
      });
    });
    $('setSpeed').value = speed;
    $('setSpeedVal').textContent = speed + '×';
    $('setAggr').value = pref.aggr;
    $('setAggrVal').textContent = pref.aggr.toFixed(1);
    $('setEvent').value = pref.event;
    $('setEventVal').textContent = pref.event.toFixed(1);

    $('setCash').value = sliderFromCash(pref.startCash);
    $('setCashVal').textContent = fmtWan(pref.startCash);
    $('setNpc').value = pref.npcCount;
    $('setNpcVal').textContent = pref.npcCount;
    $('setFunds').value = pref.maxFunds;
    $('setFundsVal').textContent = pref.maxFunds;
    $('setIpoProb').value = Math.round(pref.ipoProb * 100);
    $('setIpoProbVal').textContent = Math.round(pref.ipoProb * 100) + '%';
    $('setIpoCount').value = pref.ipoCount;
    $('setIpoCountVal').textContent = pref.ipoCount;
    $('ipoDetail').style.display = pref.ipo ? '' : 'none';
    $('ipoScaleNote').textContent = t('ipoMix_' + pref.ipoScale);
  }

  function bindSeg(id, fn) {
    $(id).addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      fn(b.dataset.v);
      syncSettingsUI();
      savePrefs();
    });
  }

  // ---------------------------------------------------------------- prefs
    function loadPrefs() {
    var d = {
      lang: 'zh', speed: 1, fps: 60, compute: 'dgpu',
      startCash: 500000000, npcCount: 10000, maxFunds: 10,
      ipo: true, delist: true, aggr: 1, event: 1,
      mood: 'neutral', allowShort: true, marginLevel: 1, feeLevel: 1, divBase: 0.6, moneyGrowth: 0.045,
      popup: true, tips: true
    };
    try {
      var raw = localStorage.getItem('guhai.prefs');
      if (raw) {
        var o = JSON.parse(raw) || {};
        for (var k in d) if (o[k] !== undefined && o[k] !== null) d[k] = o[k];
      }
    } catch (e) {}
    return d;
  }
  function savePrefs() {
    try { localStorage.setItem('guhai.prefs', JSON.stringify(pref)); } catch (e) { /* ignore */ }
  }

  function applyPrefsToSim() {
    if (world) {
      world.aggr = pref.aggr;
      world.eventMul = pref.event;
    }
  }

  // ---------------------------------------------------------------- saves
  // 存档策略：世界状态 JSON 动辄 3~8MB，localStorage 只有 5MB（UTF-16 更紧），
  // 直接写必然 QuotaExceededError。这里用 CompressionStream('gzip') 压到 ~1MB 再存，
  // 并且始终提供"导出 / 导入文件"通道，file:// 下也一定能用。
  function slotKey(i) { return 'guhai.save.' + i; }
  function hasCS() { return typeof CompressionStream === 'function' && typeof DecompressionStream === 'function'; }
  function b64enc(u8) {
    var s = '', CH = 0x8000;
    for (var i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  }
  function b64dec(str) {
    var bin = atob(str), n = bin.length, u8 = new Uint8Array(n);
    for (var i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  function slimWorld(o) {
    var S = window.StockSim;
    var keepBars = Math.min(160, S.TICKS_PER_YEAR || 250);
    (o.stocks || []).forEach(function (st) {
      if (st.history && st.history.length > keepBars) st.history = st.history.slice(-keepBars);
      if (st.trades) st.trades.length = 0;
      if (st.intraday) st.intraday.length = 0;
    });
    if (o.news && o.news.length > 160) o.news = o.news.slice(-160);
    if (o.finReports && o.finReports.length > 200) o.finReports = o.finReports.slice(-200);
    return o;
  }
  async function packWorld() {
    var snap = world.serialize();
    try { snap = slimWorld(snap); } catch (e) { console.warn('slim failed', e); }
    var json = JSON.stringify(snap);
    var rec = {
      v: 3, ts: Date.now(), date: S.dateStr(world.date), day: world.day,
      equity: playerEquity(), npcs: world.npcs.length
    };
    if (hasCS()) {
      var cs = new CompressionStream('gzip');
      var wr = cs.writable.getWriter();
      wr.write(new TextEncoder().encode(json));
      wr.close();
      var buf = await new Response(cs.readable).arrayBuffer();
      rec.gz = b64enc(new Uint8Array(buf));
    } else {
      rec.raw = json;
    }
    return rec;
  }
  async function unpackWorld(rec) {
    if (!rec) return null;
    if (rec.data) return rec.data;                       // 旧档（v1/v2 明文）
    var json = rec.raw;
    if (!json && rec.gz) {
      if (!hasCS()) throw new Error('no DecompressionStream');
      var ds = new DecompressionStream('gzip');
      var wr = ds.writable.getWriter();
      wr.write(b64dec(rec.gz));
      wr.close();
      json = await new Response(ds.readable).text();
    }
    if (!json) throw new Error('empty save');
    return JSON.parse(json);
  }
  function readSlotMeta(i) {
    try {
      var raw = localStorage.getItem(slotKey(i));
      if (!raw) return null;
      var rec = JSON.parse(raw);
      return { ts: rec.ts, date: rec.date, day: rec.day, equity: rec.equity, npcs: rec.npcs, bytes: raw.length, hasData: !!(rec.gz || rec.raw || rec.data) };
    } catch (e) { return null; }
  }
  async function readSlotData(i) {
    var raw = localStorage.getItem(slotKey(i));
    return raw ? await unpackWorld(JSON.parse(raw)) : null;
  }
  function storeSlot(i, rec) {
    var str = JSON.stringify(rec);
    try {
      localStorage.setItem(slotKey(i), str);
      return { ok: true, bytes: str.length };
    } catch (e) {
      return { ok: false, why: e.name === 'QuotaExceededError' ? 'quota' : e.message };
    }
  }
  async function writeSlot(i) {
    try {
      var rec = await packWorld();
      var r = storeSlot(i, rec);
      if (!r.ok) {
        toast(t('saveQuota'));
        return false;
      }
      return true;
    } catch (e) {
      toast(t('saveFailed') + ': ' + e.message);
      return false;
    }
  }
  function deleteSlot(i) {
    try { localStorage.removeItem(slotKey(i)); } catch (e) { /* ignore */ }
  }

  function slotHtml(meta, i, mode) {
    var label = t('slotN', { n: i });
    if (!meta) {
      return '<div class="slot empty"><span class="slot-idx">' + label + '</span>' +
        '<span class="slot-main"><b>' + t('emptySlot') + '</b></span>' +
        (mode === 'save' ? '<button class="btn btn-mini" data-save="' + i + '">' + t('saveBtn') + '</button>' : '<span></span>') +
        '<span></span></div>';
    }
    return '<div class="slot"><span class="slot-idx">' + label + '</span>' +
      '<span class="slot-main"><b>' + esc(meta.date) + ' · ' + t('day', { n: meta.day }) + '</b>' +
      '<span>' + I.money(meta.equity) + ' · ' + (meta.bytes ? (meta.bytes / 1048576).toFixed(1) + 'MB' : '') + '</span></span>' +
      '<button class="btn btn-mini" data-load="' + i + '">' + t('loadBtn') + '</button>' +
      '<button class="btn btn-mini" data-del="' + i + '">' + t('deleteBtn') + '</button></div>';
  }

  function renderSaveSlots() {
    var h = '';
    for (var i = 1; i <= 3; i++) h += slotHtml(readSlotMeta(i), i, 'save');
    $('gameSlots').innerHTML = h;
  }

  function renderSplashSlots() {
    var h = '';
    for (var i = 1; i <= 3; i++) h += slotHtml(readSlotMeta(i), i, 'load');
    $('splashSlots').innerHTML = h;
  }

  function bindSlotClicks(boxId) {
    $(boxId).addEventListener('click', async function (e) {
      var b = e.target.closest('[data-save],[data-load],[data-del]');
      if (!b) return;
      if (b.dataset.save) {
        b.disabled = true; b.textContent = '…';
        var okSave = await writeSlot(parseInt(b.dataset.save, 10));
        if (okSave) { toast(t('saved')); }
        renderSaveSlots(); renderSplashSlots();
      } else if (b.dataset.load) {
        await loadSlot(parseInt(b.dataset.load, 10));
      } else if (b.dataset.del) {
        deleteSlot(parseInt(b.dataset.del, 10));
        renderSaveSlots(); renderSplashSlots();
        toast(t('deleted'));
      }
    });
  }

  async function loadSlot(i) {
    var data;
    try { data = await readSlotData(i); } catch (e) { toast(t('loadFailed') + ': ' + e.message); return; }
    if (!data) { toast(t('loadFailed')); return; }
    try {
      world = S.World.deserialize(data);
    } catch (e) {
      toast(t('loadFailed') + ': ' + e.message);
      return;
    }
    selected = world.stocks[0];
    lastDay = world.day;
    playerDayStart = playerEquity();
    basket = [];
    listSig = ''; top1Sig = ''; posSig = ''; ordSig = ''; newsSig = '';
    rowCache = {};
    enterGame(false);
    toast(t('loaded'));
  }

  // 文件通道：任何浏览器 / file:// 都能用
  async function exportSaveFile() {
    try {
      var rec = await packWorld();
      var blob = new Blob([JSON.stringify(rec)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'guhai-save-' + (rec.date || 'x') + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      toast(t('exported'));
    } catch (e) { toast(t('saveFailed') + ': ' + e.message); }
  }

  function importSaveFile(file) {
    if (!file) return;
    var fr = new FileReader();
    fr.onload = async function () {
      try {
        var rec = JSON.parse(String(fr.result));
        var data = await unpackWorld(rec);
        rec.data = null; delete rec.data;
        var stored = storeSlot(1, rec);
        if (!stored.ok) toast(t('saveQuota') || stored.why);
        await loadSlotFromData(data);
        renderSaveSlots(); renderSplashSlots();
        toast(t('imported'));
      } catch (e) { toast(t('loadFailed') + ': ' + e.message); }
    };
    fr.readAsText(file);
  }

  async function loadSlotFromData(data) {
    try {
      world = S.World.deserialize(data);
    } catch (e) { toast(t('loadFailed') + ': ' + e.message); return; }
    selected = world.stocks[0];
    lastDay = world.day;
    playerDayStart = playerEquity();
    basket = [];
    listSig = ''; top1Sig = ''; posSig = ''; ordSig = ''; newsSig = '';
    rowCache = {};
    enterGame(false);
  }
  // ---------------------------------------------------------------- company page
  function boardName(b) {
    if (window.Util) return window.Util.boardName(b);
    return b === 'chinext' ? t('boardChinext') : (b === 'star' ? t('boardStar') : t('boardMain'));
  }

  // 岗位/性格/学历的名字直接来自内核定义，不额外维护一份 i18n
  function roleName(id) {
    var d = S.ROLE_DEF && S.ROLE_DEF[id];
    return d ? (I.getLang() === 'zh' ? d.zh : d.en) : id;
  }
  function traitName(k) {
    var d = S.TRAITS && S.TRAITS[k];
    return d ? (I.getLang() === 'zh' ? d.zh : d.en) : k;
  }
  function eduName(i) {
    var d = S.EDU_NAMES && S.EDU_NAMES[i];
    return d ? (I.getLang() === 'zh' ? d[0] : d[1]) : '';
  }

  function tv(x) {
    if (window.Util) return window.Util.tv(x);    if (!x) return '';
    if (typeof x === 'string') return x;
    return I.getLang() === 'zh' ? (x.zh || x.en || '') : (x.en || x.zh || '');
  }

  // 中标概率（与 sim.js 里 coBid 的判定同构：power > reqQuality * U(0.8,1.3)）
  function odds(o) {
    var co = world.co;
    if (!co) return 0;
    var staffOk = co.staff >= o.reqStaff ? 1 : (co.staff + 8) / (o.reqStaff + 8);
    var power = co.quality() * staffOk * (1 + co.depts.sales * 0.10);
    var lo = o.reqQuality * 0.8, hi = o.reqQuality * 1.3;
    if (power <= lo) return 0;
    if (power >= hi) return 0.98;
    return (power - lo) / (hi - lo) * 0.98;
  }

  function sectorName(k) {
    var d = S.SECTORS[k];
    return d ? (I.getLang() === 'zh' ? d.zh : d.en) : k;
  }

  function acqOptions(co, self) {
    var owned = {};
    (co.acq || []).forEach(function (a) { owned[a.stockId] = 1; });
    var list = world.stocks.filter(function (x) {
      return !x.removed && (!self || x.id !== self.id) && !owned[x.id];
    }).sort(function (a, b) { return b.price * b.shares - a.price * a.shares; }).slice(0, 30);
    return list.map(function (x) {
      var cost = Math.round(x.shares * 0.51) * Math.round(x.price * 1.2);
      return '<option data-cost="' + cost + '" value="' + x.id + '">' + esc(x.zh) + ' · ' + I.money(x.price * x.shares) + ' · ' + I.money(cost) + '</option>';
    }).join('');
  }

  var coTab = 'ops';
  var coOrdersExpanded = false;
  var ROLES = ['ceo', 'hr', 'rd', 'sales', 'prod'];
  var hireRole = null;    // 正在招聘的岗位
  var hireDivId = null;   // 招聘目标部门（经理/组长必填，高管层为空）

  function coTabsHtml() {
    var tabs = [['ops', 'coTabOps'], ['hr', 'coTabHr'], ['dept', 'coTabDept'], ['fin', 'coTabFin'], ['gov', 'coTabGov']];
    return '<div class="co-tabs">' + tabs.map(function (x) {
      return '<button class="co-tab' + (coTab === x[0] ? ' active' : '') + '" data-cotab="' + x[0] + '">' + t(x[1]) + '</button>';
    }).join('') + '</div>';
  }

  function renderCo(quiet) {
    var box = $('coBody');
    var co = world.co;
    var eq = playerEquity();
    var i;
    if (quiet && !co) return;

    if (!co) {
      var _rg = world.coCapRange ? world.coCapRange([]) : { min: S.COMPANY_MIN_EQUITY, max: Math.min(eq, world.player.cash) };
      var _lo = Math.max(100, Math.ceil(_rg.min / 1e6 / 100) * 100);
      var _hi = Math.max(_lo, Math.floor(_rg.max / 1e6 / 100) * 100);
      var _def = Math.min(_hi, Math.max(_lo, Math.round(_lo * 2 / 100) * 100));
      var can = _rg.max > 0 && _hi >= _lo;
      var h = '<div class="fund-empty">' + t('coIntro') + '</div>' +
        '<div class="fund-sec"><h3>' + t('coSetup') + '</h3>' +
        '<div class="set-row"><label>' + t('coName') + '</label>' +
        '<input class="co-input" id="coNameInp" maxlength="16" value="' + esc(t('coDefaultName')) + '"></div>' +
        '<div class="set-row"><label>' + t('coSectors') + '</label>' +
        '<div class="co-sec-pick" id="coSecPick">' +
        Object.keys(S.SECTORS).map(function (k) {
          return '<button class="sec-chip" data-k="' + k + '">' + esc(sectorName(k)) + '</button>';
        }).join('') +
        '</div></div>' +
        '<div class="set-row"><label>' + t('coCapital') + '</label>' +
        '<input type="range" id="coCap" min="' + _lo + '" max="' + _hi + '" step="100" value="' + _def + '">' +
        '<b id="coCapVal">' + fmtWan(_def) + '</b></div>' +
        '<div class="set-row"><label>' + t('coFloat') + '</label>' +
        '<input type="range" id="coFloat" min="10" max="60" step="5" value="30">' +
        '<b id="coFloatVal">30%</b></div>' +
        '<div class="set-row"><label>' + t('coStartTeam') + '</label>' +
        '<div class="co-team">' +
        '<span><i>' + t('coTeamBasic') + '</i><input type="number" id="coTeamB" min="0" max="5000" value="0"></span>' +
        '<span><i>' + t('coTeamTech') + '</i><input type="number" id="coTeamT" min="0" max="5000" value="0"></span>' +
        '<span><i>' + t('coTeamEng') + '</i><input type="number" id="coTeamE" min="0" max="5000" value="0"></span>' +
        '</div></div>' +
        '<div class="set-row"><label>' + t('coWageBase') + '</label>' +
        '<input type="range" id="coWage" min="4000" max="15000" step="500" value="7000">' +
        '<b id="coWageVal">7000元</b></div>' +
        '<p class="set-note" id="coTeamNote"></p>' +
        '<p class="set-note" id="coNeedNote">' + t('coNeed', { need: I.money(_rg.min), have: I.money(eq) }) +
        (can ? '' : ' · ' + t('coTooSmall')) + '</p>' +
        '<div class="fund-cta"><button class="btn btn-primary" id="btnFoundCo"' +
        (can ? '' : ' disabled') + '>' + t('coFound') + '</button></div></div>';
      box.innerHTML = h;
      bindCoSetup();
      return;
    }

    var s = world.byId.get(co.stockId);
    var px = s ? s.price : 0;
    var myPos = world.player.positions.get(co.stockId);
    var myQty = myPos ? myPos.qty : 0;
    var shares = s ? s.shares : S.COMPANY_SHARES;
    var h2 = '<div class="co-hero">' +
      '<div class="co-badge">' + esc(co.name.slice(0, 1)) + '</div>' +
      '<div><div class="co-title">' + esc(co.name) + '</div>' +
      '<div class="co-sub">' + (s ? s.code : '') + ' · ' +
      co.sectors.map(sectorName).join(' / ') + ' · ' + t('coListed') + '</div></div></div>';

    h2 += '<div class="co-kv">' +
      '<div class="cell"><span>' + t('coPrice') + '</span><b class="' + (s ? cls(s.chg) : '') + '">' + I.px(px) + '</b></div>' +
      '<div class="cell"><span>' + t('coMktCap') + '</span><b>' + I.money(px * shares) + '</b></div>' +
      '<div class="cell"><span>' + t('coCapital') + '</span><b>' + I.money(co.capital) + '</b></div>' +
      '<div class="cell"><span>' + t('coMyStake') + '</span><b>' + (shares ? (myQty / shares * 100).toFixed(1) : '0') + '%</b></div>' +
      '<div class="cell"><span>' + t('coRnd') + '</span><b>' + I.money(co.rnd) + '</b></div>' +
      '<div class="cell"><span>' + t('coStaff') + '</span><b>' + co.staffTotal() + '</b></div>' +
      '<div class="cell"><span>' + t('coQuality') + '</span><b>' + co.quality().toFixed(2) + '</b></div>' +
      '<div class="cell"><span>' + t('coProfit') + '</span><b class="' + cls(co.totalProfit) + '">' + I.money(co.totalProfit) + '</b></div>' +
      '<div class="cell"><span>' + t('coCash') + '</span><b>' + I.money(s ? s.cash : 0) + '</b></div>' +
      '</div>';

    h2 += coTabsHtml();

    if (coTab === 'ops') {
    var LV = S.WAGE_LEVELS || [];
    var happy = co.happiness(), prodv = co.productivity(), rdv = co.rdPower(), ppv = co.productPower();
    var mgmt = co.mgmtCount();

    function powBar(label, val, max) {
      var pct = Math.max(4, Math.min(100, val / max * 100));
      return '<div class="pow-bar"><span class="pb-n">' + label + '</span>' +
        '<i style="width:' + pct.toFixed(0) + '%"></i><b>' + val.toFixed(2) + '</b></div>';
    }
    h2 += '<div class="fund-sec"><h3>' + t('coPowersTitle') + '</h3><div class="pow-bars">' +
      powBar(t('coProductPower'), ppv, 3) +
      powBar(t('coProductivity'), prodv, 3) +
      powBar(t('coRdPower'), rdv, 3) +
      '<div class="pow-bar"><span class="pb-n">' + t('coHappiness') + '</span>' +
      '<i class="hp" style="width:' + happy + '%"></i><b>' + happy + '</b></div>' +
      '</div></div>';

    // ---- 订单流水线（放在最前面，一眼能看到）----
    // ---- 订单流水线：送样 → 试制 → 小批量 → 大批量 → 战略合作 ----
    var allOrders = (co.orders || []).filter(function (x) {
      if (x.status === 'aborted') return false;
      // 失败/完成只保留 2 个交易日，之后不再占位
      if ((x.status === 'fail' || x.status === 'done') && x.endDay && world.day - x.endDay > 2) return false;
      return true;
    });
    var liveOrders = allOrders.slice(0, coOrdersExpanded ? 999 : 5);
    if (allOrders.length) {
      var netOrd = 0;
      for (i = 0; i < allOrders.length; i++) netOrd += (allOrders[i].earned || 0) - (allOrders[i].paid || 0);
      h2 += '<div class="fund-sec"><h3>' + t('coOrdersTitle') + '</h3>' +
        '<div class="co-note" style="margin-bottom:6px">' + t('coOrdersHint') +
        ' ' + t('coOrdNet') + ' <b class="' + (netOrd >= 0 ? 'up' : 'down') + '">' + I.money(netOrd) + '</b>' +
        ' · ' + t('coOrdCount', { n: allOrders.length }) + '</div>';
      for (i = 0; i < liveOrders.length; i++) {
        var od = liveOrders[i];
        var stgDef = (S.ORDER_STAGES || [])[od.stage] || { zh: '—', en: '—' };
        var badge = '', cardCls = '';
        if (od.status === 'fail') { badge = t('coOrdFail'); cardCls = ' fail'; }
        else if (od.status === 'done') { badge = t('coOrdDone'); cardCls = ' done'; }
        else if (od.status === 'stalled') { badge = t('coOrdStalled'); cardCls = ' stalled'; }
        else { badge = t('coOrdRun'); }
        var dots = '';
        for (var si = 0; si < (S.ORDER_STAGES || []).length; si++) {
          var st2 = S.ORDER_STAGES[si];
          var dc = si < od.stage ? ' past' : (si === od.stage ? ' cur' : '');
          if (si > od.maxStage) dc += ' locked';
          dots += '<span class="od-step' + dc + '">' + t('coStage_' + st2.key) + '</span>';
        }
        var meta = (od.status === 'run' ? t('coOrdLeft', { n: od.dayLeft }) : '') +
          ' · ' + t('coOrdPaid') + ' ' + I.money(od.paid) +
          ' · ' + t('coOrdEarned') + ' ' + I.money(od.earned);
        h2 += '<div class="ord-card' + cardCls + '">' +
          '<div class="oc-top"><span class="oc-client">「' + esc(od.clientZh) + '」</span>' +
          '<span class="oc-title">' + esc(tv(od.title)) + '</span>' +
          '<span class="oc-val">' + I.money(od.base) + '</span>' +
          '<span class="oc-badge">' + badge + '</span></div>' +
          '<div class="oc-stages">' + dots + '</div>' +
          '<div class="oc-meta">' + meta +
          (od.status === 'run' ? ' <button class="od-abort" data-act="oabort:' + od.id + '">' + t('coOrdAbort') + '</button>' : '') +
          '</div></div>';
      }
      h2 += '</div>';
      if (allOrders.length > 5) {
        h2 += '<button class="btn btn-mini" data-act="oexp">' +
          (coOrdersExpanded ? t('coOrdCollapse') : t('coOrdExpand', { n: allOrders.length - 5 })) + '</button>';
      }
    }

    // ---- 员工人数与人力成本 ----
    h2 += '<div class="fund-sec"><h3>' + t('coHeadcount') + '</h3><div class="co-list">';
    for (var li = 0; li < LV.length; li++) {
      var lv = LV[li], hn = co.head[lv.key] || 0;
      h2 += '<div class="co-row"><span>' + t('coWage_' + lv.key) + '</span>' +
        '<span>' + hn + ' ' + t('coPersons') + '</span>' +
        '<span class="d">' + I.money(co.wage[lv.key]) + '/' + t('coMonth') + '</span></div>';
    }
    h2 += '<div class="co-row"><span>' + t('coMgmt') + '</span><span>' + mgmt + ' ' + t('coPersons') + '</span>' +
      '<span class="d">' + t('coMgmtWageNote') + '</span></div>';
    h2 += '<div class="co-row total"><span>' + t('coStaffTotal') + '</span><span>' + co.staffTotal() + ' ' + t('coPersons') + '</span>' +
      '<span class="d">' + I.money(co.wageMonthly()) + '/' + t('coMonth') + '</span></div>';
    h2 += '<div class="co-row total"><span>' + t('coBenefitCost') + '</span><span>' + t('coMonthlyOut') + '</span>' +
      '<span class="d">' + I.money(co.benefitMonthly()) + '/' + t('coMonth') + '</span></div>';
    h2 += '</div><div class="co-act">' +
      '<select id="coHireLv" class="co-sel">' +
      LV.map(function (x) { return '<option value="' + x.key + '">' + t('coWage_' + x.key) + '</option>'; }).join('') +
      '</select>' +
      '<input id="coHireN2" placeholder="' + t('coPeople') + '" value="10">' +
      '<button class="btn btn-mini" data-act="hirestaff">' + t('coDoHire2') + '</button>' +
      '<button class="btn btn-mini danger" data-act="firestaff">' + t('coDoFire') + '</button>' +
      '</div></div>';

    // ---- 薪水设定 ----
    h2 += '<div class="fund-sec"><h3>' + t('coWageSet') + '</h3>';
    for (li = 0; li < LV.length; li++) {
      lv = LV[li];
      h2 += '<div class="co-act"><span class="co-lab">' + t('coWage_' + lv.key) + '</span>' +
        '<input type="range" data-wage="' + lv.key + '" min="' + (lv.min / 100) + '" max="' + (lv.max / 100) +
        '" step="100" value="' + Math.round(co.wage[lv.key] / 100) + '">' +
        '<b class="co-val">' + Math.round(co.wage[lv.key] / 100) + t('coYuan') + '</b></div>';
    }
    h2 += '<div class="co-act"><label class="co-chk"><input type="checkbox" data-wageauto' +
      (co.wageAuto ? ' checked' : '') + '> ' + t('coWageAuto') + '</label>' +
      '<span class="co-note">' + t('coWageHint', { p: Math.round((S.PROMO_STEP || 0.1) * 100) }) + '</span></div>';
    h2 += '<div class="co-act"><span class="co-note">' + t('coHappinessHint') + '</span></div></div>';

    // ---- 福利 ----
    h2 += '<div class="fund-sec"><h3>' + t('coBenefits') + '</h3>';
    h2 += '<div class="co-act"><label class="co-chk"><input type="checkbox" data-tea' + (co.tea.on ? ' checked' : '') + '> ' +
      t('coTea') + '</label><input id="coTeaVal" value="' + Math.round(co.tea.value / 100) + '" ' +
      (co.tea.on ? '' : 'disabled') + '><span class="co-note">' + t('coTeaHint') + '</span></div>';
    h2 += '<div class="co-act"><label class="co-chk"><input type="checkbox" data-leave' + (co.leave.on ? ' checked' : '') + '> ' +
      t('coLeave') + '</label><input id="coLeaveDays" value="' + co.leave.days + '" ' +
      (co.leave.on ? '' : 'disabled') + '><span class="co-note">' + t('coLeaveHint') + '</span></div>';
    var INS = S.INS_ITEMS || [];
    h2 += '<div class="co-sub-h">' + t('coInsurance') + '</div>';
    for (var ii = 0; ii < INS.length; ii++) {
      var it = INS[ii], iv = co.ins[it.key] || { on: false, pct: 0 };
      h2 += '<div class="co-act"><label class="co-chk"><input type="checkbox" data-ins="' + it.key + '"' +
        (iv.on ? ' checked' : '') + '> ' + t('coIns_' + it.key) + '</label>' +
        '<input type="range" data-inspct="' + it.key + '" min="0" max="' + it.pct + '" step="1" value="' + iv.pct + '">' +
        '<b class="co-val">' + iv.pct + '%</b></div>';
    }
    h2 += '</div>';

    // ---- 补贴 ----
    var AL = S.ALLOW_ITEMS || [];
    h2 += '<div class="fund-sec"><h3>' + t('coAllowances') + '</h3>';
    for (var ai = 0; ai < AL.length; ai++) {
      var at = AL[ai], av = co.allow[at.key] || { on: false, pct: 0 };
      h2 += '<div class="co-act"><label class="co-chk"><input type="checkbox" data-allow="' + at.key + '"' +
        (av.on ? ' checked' : '') + '> ' + t('coAll_' + at.key) + '</label>' +
        '<input type="range" data-allowpct="' + at.key + '" min="0" max="' + at.pct + '" step="1" value="' + av.pct + '">' +
        '<b class="co-val">' + av.pct + '%</b></div>';
    }
    h2 += '</div>';

    // ---- 工作制度 / 加班制度 ----
    var WS = S.WORK_SYSTEMS || [], OT = S.OVERTIME_SYSTEMS || [];
    h2 += '<div class="fund-sec"><h3>' + t('coWorkSystem') + '</h3><div class="co-chips">';
    for (var wi = 0; wi < WS.length; wi++) {
      h2 += '<button class="chip' + (co.workSys === WS[wi].key ? ' on' : '') + '" data-worksys="' + WS[wi].key + '">' +
        t('coWs_' + WS[wi].key) + '</button>';
    }
    h2 += '</div><div class="co-note">' + t('coWsHint') + '</div>' +
      '<h3 style="margin-top:10px">' + t('coOvertime') + '</h3><div class="co-chips">';
    for (var oi2 = 0; oi2 < OT.length; oi2++) {
      h2 += '<button class="chip' + (co.overtime === OT[oi2].key ? ' on' : '') + '" data-ot="' + OT[oi2].key + '">' +
        t('coOt_' + OT[oi2].key) + '</button>';
    }
    h2 += '</div><div class="co-note">' + t('coOtHint') + '</div></div>';

    // 追加投资：直接往公司里注资，按每股净资产折新股
    var cdLeft = co.raiseCd ? Math.max(0, co.raiseCd - world.day) : 0;
    var _myPct = s ? (world.player.pos(s) || 0) / Math.max(1, s.shares) : 0;
    h2 += '<div class="fund-sec"><h3>' + t('coFinance') + '</h3>' +
      '<div class="co-act">' +
      '<input id="coInjectAmt" placeholder="' + t('coAmountWan') + '" value="' +
      Math.max(1, Math.round(co.capital * 0.2 / 1e6)) + '">' +
      '<button class="btn btn-mini" data-act="inject">' + t('coDoInject') + '</button>' +
      '<span class="co-note">' + t('coInjectHint', { p: (_myPct * 100).toFixed(1) }) + '</span>' +
      '</div>' +
      '<div class="co-act">' +
      '<div class="co-act">' +
      '<input id="coRaiseAmt" placeholder="' + t('coAmountWan') + '" value="' +
      Math.max(1, Math.round((s ? s.price * shares * 0.12 : 0) / 1e6)) + '">' +
      '<button class="btn btn-mini" data-act="raise">' + t('coDoRaise') + '</button>' +
      '<span class="co-note">' + (cdLeft > 0 ? t('coRaiseCd', { d: cdLeft }) : t('coRaiseHint')) + '</span>' +
      '</div></div>';

    h2 += '<div class="fund-sec"><h3>' + t('coCapitalOps') + '</h3>' +
      '<div class="co-act">' +
      '<span class="co-note">' + t('coDividend') + '</span>' +
      '<input type="range" id="coDiv" min="0" max="60" step="5" value="' + Math.round((co.divPayout || 0.3) * 100) + '">' +
      '<b id="coDivVal">' + Math.round((co.divPayout || 0.3) * 100) + '%</b>' +
      '</div>' +
      '<div class="co-act">' +
      '<span class="co-note">' + t('coDebt') + ' ' + I.money(co.debt || 0) +
      ' · ' + t('coInterest') + ' ' + I.money(co.interestQ ? co.interestQ() : 0) + '/' + t('coQ') + '</span>' +
      '<input id="coBorrowAmt" placeholder="' + t('coAmountWan') + '" value="' + Math.max(1, Math.round(co.capital * 0.1 / 1e6)) + '">' +
      '<button class="btn btn-mini" data-act="borrow">' + t('coDoBorrow') + '</button>' +
      '<button class="btn btn-mini" data-act="repay">' + t('coDoRepay') + '</button>' +
      '</div>' +
      '<div class="co-act">' +
      '<input id="coBuybackAmt" placeholder="' + t('coAmountWan') + '" value="' + Math.max(1, Math.round((s ? s.cash : 0) * 0.1 / 1e6)) + '">' +
      '<button class="btn btn-mini" data-act="buyback">' + t('coDoBuyback') + '</button>' +
      '<span class="co-note">' + (co.buybackCd && co.buybackCd > world.day ? t('coRaiseCd', { d: co.buybackCd - world.day }) : t('coBuybackHint')) + '</span>' +
      '</div>' +
      '<div class="co-act">' +
      '<select id="coAcqSel" class="co-sel">' + acqOptions(co, s) + '</select>' +
      '<button class="btn btn-mini" data-act="acq">' + t('coDoAcq') + '</button>' +
      '<span class="co-note">' + t('coAcqHint') + '</span>' +
      '</div>' +
      '</div>';

    if (co.acq && co.acq.length) {
      h2 += '<div class="fund-sec"><h3>' + t('coAcqList') + ' (' + co.acq.length + ')</h3><div class="co-list">';
      for (i = 0; i < co.acq.length; i++) {
        var ac = co.acq[i], at2 = world.byId.get(ac.stockId);
        if (!at2) continue;
        h2 += '<div class="co-row co-row-link" data-stock="' + ac.stockId + '"><span>' + esc(at2.zh) + ' · 51%</span>' +
          '<span>' + I.money(at2.epsTTM * at2.shares / 4 * 0.51) + '/' + t('coQ') + '</span>' +
          '<span class="d">' + I.money(ac.cost) + '</span></div>';
      }
      h2 += '</div></div>';
    }

    h2 += '<div class="fund-sec"><h3>' + t('coOffers') + '</h3>' +
      '<div class="co-note" style="margin-bottom:6px">' + t('coBidHint') + '</div>';
    if (!co.offers.length) h2 += '<div class="fund-empty">' + t('coNoOffers') + '</div>';
    for (i = 0; i < co.offers.length; i++) {
      var o = co.offers[i];
      var otDef = null, ots = S.ORDER_TYPES || [];
      for (var oi3 = 0; oi3 < ots.length; oi3++) if (ots[oi3].key === o.type) otDef = ots[oi3];
      var reach = (S.ORDER_STAGES || [])[o.maxStage] || { zh: '', en: '' };
      h2 += '<div class="co-offer"><div><div class="t">「' + esc(o.clientZh) + '」' + esc(tv(o.title)) + '</div>' +
        '<div class="m">' + (otDef ? t('coOrd_' + otDef.key) : '') + ' · ' + t('coNeedStaff') + ' ' + o.reqStaff +
        ' · ' + t('coNeedQuality') + ' ' + o.reqQuality.toFixed(1) +
        ' · ' + t('coOrdReach') + ' ' + t('coStage_' + reach.key) + '</div></div>' +
        '<div class="m">' + I.money(o.value) + '</div>' +
        '<div class="m">' + t('coBidChance') + ' ' + Math.round(odds(o) * 100) + '%</div>' +
        '<button class="btn btn-mini" data-act="bid:' + o.id + '">' + t('coBid') + '</button></div>';
    }
    h2 += '</div>';

    if (co.contracts.length) {
      h2 += '<div class="fund-sec"><h3>' + t('coContracts') + '</h3><div class="co-list">';
      for (i = 0; i < co.contracts.length; i++) {
        var c = co.contracts[i];
        h2 += '<div class="co-row"><span>' + esc(tv(c.title)) + '</span><span>' + I.money(c.perQ) + '/' + t('coQ') + '</span>' +
          '<span class="d">' + t('coLeft', { n: c.left }) + '</span></div>';
      }
      h2 += '</div></div>';
    }

    // ---- 子公司 ----
    var cands = world.coSubCandidates ? world.coSubCandidates() : [];
    h2 += '<div class="fund-sec"><h3>' + t('coSubs') + ' (' + co.subs.length + '/6)</h3>' +
      '<div class="co-note" style="margin-bottom:6px">' + t('coSubHint') + '</div>';
    if (cands.length) {
      h2 += '<div class="co-act"><select id="coSubCeo" class="co-sel">' +
        cands.map(function (c2) {
          var tpl = (S.SUB_BY_DEPT && S.SUB_BY_DEPT[c2.dept]) || { zh: '控股平台', en: 'Holdings' };
          return '<option value="' + c2.ref + '">' + c2.roleZh + ' ' + esc(c2.person.name) + ' → ' + tpl.zh + '</option>';
        }).join('') + '</select>' +
        '<button class="btn btn-mini" data-act="sub">' + t('coDoSub') + ' ' + I.money(S.SUB_COST) + '</button></div>';
    } else {
      h2 += '<div class="co-note">' + t('coSubNoCeo') + '</div>';
    }
    if (!co.subs.length) h2 += '<div class="fund-empty">' + t('coNoSubs') + '</div>';
    for (i = 0; i < co.subs.length; i++) {
      var sb = co.subs[i];
      h2 += '<div class="co-row"><span>' + esc(sb.name) + '<br><small>' + (sb.person ? esc(sb.person.name) : '') + ' · ' +
        (S.ROLE_ZH ? (S.ROLE_ZH[sb.role] || '') : '') + '</small></span>' +
        '<span class="' + (sb.kind === 'profit' ? cls(sb.profitQ) : 'd') + '">' +
        (sb.kind === 'profit' ? I.money(sb.profitQ) + '/' + t('coQ') : t('coSubBuff')) + '</span>' +
        '<span class="d">' + I.money(sb.upkeep) + '/' + t('coQ') + '</span>' +
        '<button class="btn btn-mini danger" data-act="closesub:' + sb.id + '">×</button></div>';
    }
    h2 += '</div>';
    }

    if (coTab === 'hr') {
      var ROLE_TREE = S.ROLE_TREE;
      // 高管层（tier 1~2，一人一岗）
      var officerRoot = ROLE_TREE.filter(function (r) { return r.tier <= 2; });
      var kids = {};
      officerRoot.forEach(function (r) {
        var k = r.parent || '_root';
        (kids[k] = kids[k] || []).push(r);
      });
      var nodeHtml = function (r, depth) {
        var p0 = co.people[r.id];
        var locked = !co.roleUnlocked(r.id);
        var cls = 'org-node d' + depth + (p0 ? '' : ' vacant');
        var inner;
        if (!p0) {
          inner = '<div class="on-main"><b>' + roleName(r.id) + '</b>' +
            '<span class="on-sub">' + (locked ? t('coLocked') : t('coVacant')) + '</span>' +
            (locked ? '' : '<button class="btn btn-mini" data-open-hire="' + r.id + '::">' + t('coHireNow') + '</button>') +
            '</div>';
        } else {
          inner = '<div class="on-main"><b>' + roleName(r.id) + '</b>' +
            '<span class="on-name">' + esc(I.getLang() === 'zh' ? p0.name : p0.nameEn) + '</span>' +
            '<span class="on-sub">' + eduName(p0.edu) + ' · ' + p0.exp + t('coYears') +
            ' · ' + traitName(p0.trait) + '</span>' +
            '<span class="on-abil">' + t('coAbil') + ' ' + p0.abil.toFixed(2) + '</span>' +
            '<span class="on-pay">' + I.money(p0.salary) + t('coPerMonth') +
            (p0.equityPct ? ' · <span class="eq">' + t('coEqShort', { p: Math.round(p0.equityPct * 100) }) + '</span>' : '') +
            '</span>' +
            '<button class="btn btn-mini" data-fire="' + r.id + '">' + t('coFire') + '</button>' +
            '<select class="co-sel" data-movesel="' + r.id + '"><option value="">' + t('coMoveTo') + '</option>' +
            ROLE_TREE.filter(function (x) { return x.tier <= 2 && x.id !== r.id && !co.people[x.id]; })
              .map(function (x) { return '<option value="' + x.id + '">' + roleName(x.id) + '</option>'; }).join('') +
            '</select>' +
            '<select class="co-sel" data-eqsel="' + r.id + '"><option value="">' + t('coEqTo') + '</option>' +
            '<option value="0.1">10%</option><option value="0.2">20%</option><option value="0.3">30%</option></select>' +
            '</div>';
        }
        var out = '<div class="' + cls + '">' + inner;
        var ch = kids[r.id] || [];
        if (ch.length) out += '<div class="org-kids">' + ch.map(function (c2) { return nodeHtml(c2, depth + 1); }).join('') + '</div>';
        return out + '</div>';
      };
      h2 += '<div class="fund-sec"><h3>' + t('coOfficers') + '</h3><div class="org-tree">' +
        (kids._root || []).map(function (r) { return nodeHtml(r, 0); }).join('') + '</div></div>';

      // 部门管理岗（tier 3~4，一个部门一个岗，可多个）
      h2 += '<div class="fund-sec"><h3>' + t('coDeptRoles') + '</h3>';
      var divs = co.divisions || [];
      if (!divs.length) h2 += '<p class="set-note">' + t('coDeptEmpty') + '</p>';
      for (var dv = 0; dv < divs.length; dv++) {
        var d = divs[dv], dt = S.DEPT_TYPES[d.key] || {};
        var rolesFor = ROLE_TREE.filter(function (r) {
          return r.tier >= 3 && (r.dept === dt.group || r.dept === d.key);
        });
        if (!rolesFor.length) continue;
        h2 += '<div class="mg-dept"><div class="mg-dept-name">' + esc(d.name) + '</div>';
        for (var ri = 0; ri < rolesFor.length; ri++) {
          var r = rolesFor[ri];
          var mgr = (co.managers || []).filter(function (m) { return m.role === r.id && m.divId === d.id; })[0];
          var mgrPerson = mgr ? mgr.person : null;
          h2 += '<div class="mg-row">' +
            '<b>' + roleName(r.id) + '</b>' +
            (mgrPerson ?
              '<span class="on-name">' + esc(I.getLang() === 'zh' ? mgrPerson.name : mgrPerson.nameEn) + '</span>' +
              '<span class="on-sub">' + t('coAbil') + ' ' + mgrPerson.abil.toFixed(2) + ' · ' + I.money(mgrPerson.salary) + t('coPerMonth') + '</span>' +
              '<button class="btn btn-mini" data-fire-manager="' + mgr.id + '">' + t('coFire') + '</button>' :
              '<span class="on-sub">' + t('coVacant') + '</span>' +
              '<button class="btn btn-mini" data-open-hire="' + r.id + ':' + d.id + '">' + t('coHireNow') + '</button>') +
            '</div>';
        }
        h2 += '</div>';
      }
      // 冗余岗位：部门被撤销/合并后，原岗位不会自动消失，需要手动删除
      var aliveIds = {};
      divs.forEach(function (d) { aliveIds[d.id] = 1; });
      var orphans = (co.managers || []).filter(function (m) { return !aliveIds[m.divId]; });
      if (orphans.length) {
        h2 += '<div class="mg-dept"><div class="mg-dept-name" style="color:#f0a04b">' + t('coRedundant') + '</div>';
        for (var oi = 0; oi < orphans.length; oi++) {
          var om = orphans[oi], op = om.person;
          var od = (co.divisions || []).filter(function (d) { return d.id === om.divId; })[0];
          h2 += '<div class="mg-row"><b>' + roleName(om.role) + '</b>' +
            '<span class="on-name">' + esc(I.getLang() === 'zh' ? op.name : op.nameEn) + '</span>' +
            '<span class="on-sub">' + t('coAbil') + ' ' + op.abil.toFixed(2) + ' · ' + I.money(op.salary) + t('coPerMonth') + '</span>' +
            '<button class="btn btn-mini danger" data-fire-manager="' + om.id + '">' + t('coFire') + '</button></div>';
        }
        h2 += '</div>';
      }
      h2 += '<p class="set-note">' + t('coOrgHint') + '</p></div>';
    }

    if (coTab === 'dept') {
      h2 += '<div class="fund-sec"><h3>' + t('coDeptCtl') + ' · ' + (co.divisions || []).length + '/' + (S.DIV_MAX || 7) + '</h3>';

      // 每个部门一张卡：名称 · 职责 · 实际人数 · 本季预算 · 结余 · 操作
      var divs = co.divisions || [];
      for (var dv = 0; dv < divs.length; dv++) {
        var d = divs[dv], dt = S.DEPT_TYPES[d.key] || {};
        var lvl = co.divLevel(d);
        var capStaff = Math.max(10, Math.floor((co.capital || 0) / 1e9 * 20));
        function goodDay(n) { return t('dayWord') + ' ' + n; }
        h2 += '<div class="div-card">' +
          '<div class="dc-top"><b>' + esc(d.name) + '</b>' +
          '<span class="dc-type">' + (I.getLang() === 'zh' ? (dt.zh || d.key) : (dt.en || d.key)) + ' · ' + t('coDeptLevel') + ' ' + lvl + '</span>' +
          '<span class="dc-cash">' + t('coDeptCash') + ' ' + I.money(d.cash || 0) + '</span></div>' +
          '<div class="dc-desc">' + (I.getLang() === 'zh' ? (dt.desc || '') : (dt.descEn || dt.desc || '')) +
          '<span class="dc-cap">' + t('coDivCap') + ' ' + capStaff + '</span></div>' +
          (d.last ? '<div class="dc-rep">' + t('coDivRep', { d: goodDay(d.last.day), b: (d.last.budget / 1e6).toFixed(0),
            s: (d.last.spent / 1e6).toFixed(0), n: d.last.staff, g: I.money(d.last.gain), l: (d.last.left / 1e6).toFixed(0) }) +
            ' · ' + d.last.note + '</div>' : '<div class="dc-rep muted">' + t('coDivNoRep') + '</div>') +
          (d.project ? '<div class="dc-proj">' + t('coDivProject') + ' ' + (S.DIV_PROJECTS && S.DIV_PROJECTS[d.key] ? (I.getLang() === 'zh' ? S.DIV_PROJECTS[d.key].zh : S.DIV_PROJECTS[d.key].en) : d.project.key) +
            ' · ' + t('coDivLeftQ', { n: d.project.left }) + '</div>' : '') +
          '<div class="co-act">' +
          '<input id="db_' + d.id + '" placeholder="' + t('coAmountWan') + '" value="' + Math.max(0, Math.round((d.budget || 0) / 1e6)) + '">' +
          '<span class="co-note">' + t('coPerQ') + '</span>' +
          '<input id="ds_' + d.id + '" placeholder="' + t('coPeople') + '" value="' + (d.staff || 0) + '" max="' + capStaff + '">' +
          '<button class="btn btn-mini" data-divset="' + d.id + '">' + t('coApply') + '</button>' +
          '<input id="dn_' + d.id + '" class="dn" placeholder="' + t('coDeptRename') + '">' +
          '<button class="btn btn-mini" data-divname="' + d.id + '">' + t('coDeptDoRename') + '</button>' +
          (divs.length > 1 ? '<select class="co-sel" id="dm_' + d.id + '"><option value="">' + t('coDeptMergeTo') + '</option>' +
            divs.filter(function (x) { return x.id !== d.id; }).map(function (x) {
              return '<option value="' + x.id + '">' + esc(x.name) + '</option>';
            }).join('') + '</select>' +
            '<button class="btn btn-mini" data-divmerge="' + d.id + '">' + t('coDeptMerge') + '</button>' : '') +
          '<button class="btn btn-mini danger" data-divclose="' + d.id + '">' + t('coDeptClose') + '</button>' +
          '</div></div>';
      }
      if (!divs.length) h2 += '<p class="set-note">' + t('coDeptEmpty') + '</p>';

      // 新建部门
      h2 += '<div class="co-act" style="margin-top:8px">' +
        '<select class="co-sel" id="coNewDiv">' +
        S.DEPT_KEYS.map(function (k) {
          var x = S.DEPT_TYPES[k];
          return '<option value="' + k + '">' + (I.getLang() === 'zh' ? x.zh : x.en) + ' — ' + t('coDeptUnlock') + ' ' + (x.unlock.length ? x.unlock.map(roleName).join('/') : '—') + '</option>';
        }).join('') + '</select>' +
        '<input id="coNewDivName" class="dn" placeholder="' + t('coDeptName') + '">' +
        '<button class="btn btn-mini" data-divadd="1">' + t('coDeptAdd') + '</button></div>' +
        '<p class="set-note">' + t('coDeptHint') + '</p></div>';
    }

    if (coTab === 'gov') {

      // ===== 治理：董事会 / 议案 / 席位 / 举牌（v56） =====
      var gv2 = world.govState ? world.govState(co.stockId) : null;
      if (gv2) {
        var zhL = I.getLang() === 'zh';
        h2 += '<div class="fund-sec"><h3>' + (zhL ? '董事会与股东' : 'Board & shareholders') + '</h3>' +
          '<div class="co-kv">' +
          '<div class="cell"><span>' + (zhL ? '治理分 G' : 'Governance G') + '</span><b class="' + (gv2.g >= 60 ? 'up' : (gv2.g < 45 ? 'down' : '')) + '">' + gv2.g.toFixed(0) + '</b></div>' +
          '<div class="cell"><span>' + (zhL ? '你的席位' : 'Your seats') + '</span><b>' + gv2.mySeats + ' / 5</b></div>' +
          '<div class="cell"><span>' + (zhL ? '你的持股' : 'Your stake') + '</span><b>' + (gv2.myPct * 100).toFixed(1) + '%</b></div>' +
          '<div class="cell"><span>CEO</span><b>' + esc(gv2.ceo) + '</b></div>' +
          '</div>';
        // 席位
        h2 += '<h4 class="co-sub-h">' + (zhL ? '董事会席位（累积投票 · 5 席）' : 'Board seats (cumulative voting)') + '</h4><div class="seat-row">';
        for (var si3 = 0; si3 < gv2.seats.length; si3++) {
          var who = gv2.seats[si3];
          h2 += '<div class="seat' + (who === '你' ? ' mine' : (who ? '' : ' empty')) + '">' + (who ? esc(who) : '—') + '</div>';
        }
        h2 += '</div><div class="co-act"><button class="btn btn-mini" data-act="govelect">' + (zhL ? '按当前持股重新选举' : 'Re-elect seats') + '</button></div>';
        // 议案
        h2 += '<h4 class="co-sub-h">' + (zhL ? '议案' : 'Resolutions') + '</h4>';
        if (!gv2.proposals.length) h2 += '<p class="co-note">' + (zhL ? '当前没有待表决的议案。' : 'No pending resolutions.') + '</p>';
        for (var pi2 = 0; pi2 < gv2.proposals.length; pi2++) {
          var pp = gv2.proposals[pi2];
          var st = pp.status === 'open' ? (zhL ? '待表决' : 'open') : (pp.status === 'passed' ? (zhL ? '已通过' : 'passed') : (zhL ? '已否决' : 'rejected'));
          h2 += '<div class="gov-bill"><div class="gb-top"><b>' + (zhL ? pp.zh : pp.en) + '</b>' +
            '<span class="gb-need">' + (zhL ? '需 ' : 'need ') + Math.round(pp.need * 100) + '%</span>' +
            '<span class="gb-st ' + pp.status + '">' + st + (pp.status === 'open' ? '' : ' ' + Math.round(pp.yesPct * 100) + '%') + '</span>' +
            (pp.status === 'open' ? '<button class="btn btn-mini" data-act="govvote:' + pp.id + '">' + (zhL ? '现在表决' : 'Vote now') + '</button>' : '') +
            '</div></div>';
        }
        // 提议案
        var bills = [['dividend', zhL ? '提高分红' : 'Raise dividend'], ['buyback', zhL ? '回购股份' : 'Buyback'],
          ['raise', zhL ? '增发新股（特别决议）' : 'Equity raise (special)'], ['charter', zhL ? '修改章程（特别决议）' : 'Amend charter (special)'],
          ['fireceo', zhL ? '罢免 CEO' : 'Remove CEO'], ['seat', zhL ? '任命董事' : 'Appoint director'],
          ['acquire', zhL ? '对外并购' : 'Acquisition'], ['pill', zhL ? '毒丸增发（特别决议）' : 'Poison pill (special)']];
        var bopt = '';
        for (var bi2 = 0; bi2 < bills.length; bi2++) bopt += '<option value="' + bills[bi2][0] + '">' + bills[bi2][1] + '</option>';
        h2 += '<div class="co-act"><select class="co-sel" id="govBill">' + bopt + '</select>' +
          '<button class="btn btn-mini" data-act="govprop">' + (zhL ? '提出议案' : 'Propose') + '</button></div>';
        h2 += '<p class="set-note">' + (zhL ? '持股 ≥5% 或担任 CEO 才有提案权；特别决议需 2/3 通过。' : 'Needs ≥5% or CEO to propose; special resolutions need 2/3.') + '</p>';
        // 要约收购
        h2 += '<h4 class="co-sub-h">' + (zhL ? '要约收购（溢价买入全体股东股份）' : 'Tender offer') + '</h4>' +
          '<div class="co-act"><input id="govPrem" type="number" value="20" min="10" max="40" step="1">' +
          '<span class="co-note">% ' + (zhL ? '溢价' : 'premium') + '</span>' +
          '<button class="btn btn-mini" data-act="govtender">' + (zhL ? '发起要约' : 'Launch offer') + '</button></div>';
        // 子公司董事会
        var subs2 = world.coSubList ? world.coSubList() : [];
        h2 += '<h4 class="co-sub-h">' + (zhL ? '子公司董事会' : 'Subsidiary boards') + '</h4>';
        if (!subs2.length) {
          h2 += '<p class="set-note">' + (zhL ? '还没有子公司。先在"经营"页成立子公司，再来这里决定放权还是收权。' : 'No subsidiaries yet.') + '</p>';
        } else {
          for (var sb2 = 0; sb2 < subs2.length; sb2++) {
            var sg2 = subs2[sb2];
            h2 += '<div class="sub-gov' + (sg2.mode === 'indep' ? ' indep' : '') + '">' +
              '<div class="sg-top"><b>' + esc(sg2.name) + '</b>' +
              '<span class="sg-mode">' + (sg2.mode === 'indep' ? (zhL ? '独立董事会' : 'Independent') : (zhL ? '跟随母公司' : 'Follow parent')) + '</span>' +
              '<span class="sg-g">G ' + sg2.g + '</span></div>' +
              '<div class="sg-meta">' + (zhL ? '董事长 ' : 'Chair ') + esc(sg2.ceo || '—') +
              ' · ' + (zhL ? '季度贡献 ' : 'Q profit ') + I.money(sg2.profitQ) +
              ' · ' + (zhL ? '可撤资 ' : 'Drawable ') + I.money(sg2.free) + '</div>' +
              '<div class="sg-act">' +
              '<button class="btn btn-mini" data-act="submode:' + sg2.id + ':' + (sg2.mode === 'indep' ? 'follow' : 'indep') + '">' +
              (sg2.mode === 'indep' ? (zhL ? '收回归母公司' : 'Take back') : (zhL ? '改为独立董事会' : 'Independent board')) + '</button>' +
              '<input id="sgd_' + sg2.id + '" type="number" placeholder="' + (zhL ? '撤资金额(万)' : 'Draw (10k)') + '" min="1" step="100">' +
              '<button class="btn btn-mini" data-act="subdraw:' + sg2.id + '">' + (zhL ? '撤资' : 'Draw') + '</button>' +
              '</div>' +
              '<div class="sg-board">' + (sg2.board || []).map(function (x) { return '<span class="sg-seat' + (x ? '' : ' empty') + '">' + esc(x || '—') + '</span>'; }).join('') + '</div>' +
              '</div>';
          }
          h2 += '<p class="set-note">' + (zhL ? '独立董事会：运营更专业（子公司利润 +12%），但你的撤资要过董事会批准；跟随母公司：撤资随时可以，利润随母公司产品力放大。' : 'Independent boards run better (+12%) but block cash draws.') + '</p>';
        }
        // 代理权争夺
        var px2 = world.govProxyState ? world.govProxyState(co.stockId) : null;
        h2 += '<h4 class="co-sub-h">' + (zhL ? '代理权争夺（拉票改组董事会）' : 'Proxy fight') + '</h4>';
        if (px2) {
          var pctSup = Math.round(px2.supportPct * 100), pctTar = Math.round(px2.target * 100);
          h2 += '<div class="proxy-box"><div class="px-bar"><i style="width:' + Math.min(100, pctSup) + '%"></i>' +
            '<span class="px-tar" style="left:' + Math.min(100, pctTar) + '%"></span></div>' +
            '<div class="px-meta">' + (zhL ? '支持率 ' : 'Support ') + pctSup + '% / ' + (zhL ? '目标 ' : 'target ') + pctTar + '% · ' +
            (zhL ? '还剩 ' : '') + px2.left + (zhL ? ' 天' : 'd left') + ' · ' + (zhL ? '已投入 ' : 'spent ') + I.money(px2.budget) + '</div>' +
            '<div class="sg-act"><button class="btn btn-mini" data-act="proxyabort">' + (zhL ? '放弃' : 'Abort') + '</button></div></div>';
        } else {
          h2 += '<div class="sg-act"><input id="pxBudget" type="number" placeholder="' + (zhL ? '预算(万)' : 'Budget(10k)') + '" value="500" min="200" step="100">' +
            '<button class="btn btn-mini" data-act="proxy">' + (zhL ? '发起代理权争夺' : 'Launch proxy fight') + '</button></div>' +
            '<p class="set-note">' + (zhL ? '需持股 ≥10%、预算 ≥200 万元；10 天内支持率过半即改组成功。' : 'Needs ≥10% stake and ≥2M budget.') + '</p>';
        }
        // 大股东
        h2 += '<h4 class="co-sub-h">' + (zhL ? '主要股东' : 'Major holders') + '</h4><div class="hold-list">';
        for (var hi2 = 0; hi2 < gv2.holders.length; hi2++) {
          var hh = gv2.holders[hi2];
          var _hk = (hh.npcId !== null && hh.npcId !== undefined) ? ' data-npc="' + hh.npcId + '"'
            : (hh.fundId ? ' data-fund="' + hh.fundId + '"' : '');
          h2 += '<div class="hold-row' + (_hk ? ' clickable' : '') + '"' + _hk + '><span class="hold-rank">' + (hi2 + 1) + '</span>' +
            '<span class="hold-name">' + esc(hh.name) + '</span>' +
            '<span class="hold-pct' + (hh.pct >= 0.51 ? ' ctrl' : '') + '">' + (hh.pct * 100).toFixed(2) + '%</span>' +
            '<span class="hold-qty">' + (hh.qty / 1e4).toFixed(1) + (zhL ? ' 万股' : '0k') + '</span></div>';
        }
        h2 += '</div></div>';
      }
      var stake = world.coStake();
      var seats = world.coSeats();
      var pw = world.coPowers();
      h2 += '<div class="fund-sec"><h3>' + t('coGov') + '</h3>' +
        '<div class="co-kv">' +
        '<div class="cell"><span>' + t('coStake') + '</span><b class="' + (stake >= 0.51 ? 'up' : '') + '">' + (stake * 100).toFixed(1) + '%</b></div>' +
        '<div class="cell"><span>' + t('coSeats') + '</span><b>' + (gv2 ? gv2.mySeats : seats) + ' / 5</b></div>' +
        '<div class="cell"><span>' + t('coVotePower') + '</span><b>' + (stake >= 0.51 ? t('coOneWord') : t('coNeedVote')) + '</b></div>' +
        '</div>';

      h2 += '<h4 class="co-sub-h">' + t('coMyPowers') + '</h4><div class="pow-list">';
      for (var pi = 0; pi < S.SHARE_POWERS.length; pi++) {
        var sp = S.SHARE_POWERS[pi];
        var has = stake >= sp.pct - 1e-9;
        h2 += '<div class="pow-row' + (has ? ' on' : '') + '"><span class="pow-pct">' + (sp.pct * 100).toFixed(0) + '%</span>' +
          '<b>' + (I.getLang() === 'zh' ? sp.zh : sp.en) + '</b>' +
          '<span class="pow-desc">' + (I.getLang() === 'zh' ? sp.desc : (sp.descEn || sp.desc)) + '</span></div>';
      }
      h2 += '</div>';

      // ---- 收购与控股
      h2 += '<h4 class="co-sub-h">' + t('coAcqTitle') + '</h4>';
      var opts = [], si2, optList = [];
      for (si2 = 0; si2 < world.stocks.length; si2++) {
        var tg = world.stocks[si2];
        if (tg.removed || tg.id === co.stockId) continue;
        var es0 = world.coAcqEstimate(tg.id, 0.51);
        if (!es0) continue;
        optList.push({ tg: tg, es: es0 });
      }
      // 由小到大排，默认选中的就是最现实的标的
      optList.sort(function (a, b) { return a.es.targetCap - b.es.targetCap; });
      for (si2 = 0; si2 < optList.length; si2++) {
        var tg2 = optList[si2].tg, es1 = optList[si2].es;
        opts.push('<option value="' + tg2.id + '">' + esc(I.getLang() === 'zh' ? tg2.zh : tg2.en) + ' · ' + (es1.targetCap / 1e8).toFixed(1) + t('yiUnit') +
          ' · ' + (es1.fast ? t('coAcqFast') : es1.months + t('coMonthUnit')) + ' · ' + I.money(es1.cost) + '</option>');
      }
      h2 += '<div class="co-act"><select class="co-sel" id="coAcqSel">' + opts.join('') + '</select>' +
        '<input id="coAcqPct" value="51" title="' + t('coAcqPctTip') + '">' +
        '<span class="co-note">%</span>' +
        '<button class="btn btn-mini" data-act="acqstart">' + t('coDoAcqStart') + '</button></div>';
      h2 += '<p class="set-note">' + t('coAcqHint2') + '</p>';

      // 进行中的收购
      var deals = (co.deals || []).filter(function (d) { return d.status !== 'cancelled'; });
      if (deals.length) {
        h2 += '<div class="deal-list">';
        for (var di = 0; di < deals.length; di++) {
          var dd = deals[di], dts = world.byId.get(dd.stockId);
          if (!dts) continue;
          var prog = dts.shares > 0 ? Math.min(1, dd.boughtQty / (dts.shares * dd.targetPct)) : 0;
          if (dd.status === 'done') prog = 1;
          h2 += '<div class="deal-row' + (dd.status === 'done' ? ' ok' : '') + '">' +
            '<div class="dr-top"><b>' + esc(I.getLang() === 'zh' ? dts.zh : dts.en) + '</b>' +
            '<span class="dr-st">' + t('coDeal_' + dd.status) + '</span>' +
            '<span class="dr-num">' + (dd.targetPct * 100).toFixed(0) + '% · ' + I.money(dd.spent) + '</span></div>' +
            '<div class="dr-bar"><i style="width:' + (prog * 100).toFixed(1) + '%"></i></div>' +
            '<div class="dr-bot"><span>' + t('coDealLeft', { d: Math.max(0, dd.buyDays) }) + '</span>' +
            (dd.status !== 'done' ? '<button class="btn btn-mini danger" data-act="acqcancel:' + dd.id + '">' + t('coDealCancel') + '</button>' : '') +
            '</div></div>';
        }
        h2 += '</div>';
      }

      // 需要开董事会的控股公司
      var pbs = (co.pendingBoard || []).filter(function (b) { return !b.done; });
      if (pbs.length) {
        h2 += '<h4 class="co-sub-h">' + t('coBoardTitle') + '</h4>';
        for (var bi = 0; bi < pbs.length; bi++) {
          var bt = world.byId.get(pbs[bi].stockId);
          if (!bt) continue;
          h2 += '<div class="board-card"><div class="bc-h"><b>' + esc(I.getLang() === 'zh' ? bt.zh : bt.en) + '</b><span>' + t('coBoardNew') + '</span></div>' +
            '<p class="co-note">' + t('coBoardHint') + '</p><div class="co-act">' +
            '<button class="btn btn-mini" data-act="board:' + bt.id + ':integrate">' + t('coBoard_integrate') + '</button>' +
            '<button class="btn btn-mini" data-act="board:' + bt.id + ':keep">' + t('coBoard_keep') + '</button>' +
            '<button class="btn btn-mini danger" data-act="board:' + bt.id + ':squeeze">' + t('coBoard_squeeze') + '</button>' +
            '</div></div>';
        }
      }

      // 公司持股
      var hd = (co.holdings || []);
      if (hd.length) {
        h2 += '<h4 class="co-sub-h">' + t('coHoldTitle') + '</h4><div class="hold-list">';
        for (var hj = 0; hj < hd.length; hj++) {
          var hs = world.byId.get(hd[hj].stockId);
          if (!hs) continue;
          var hpct = hs.shares > 0 ? hd[hj].qty / hs.shares : 0;
          h2 += '<div class="hold-row" data-stock="' + hs.id + '"><span>' + esc(I.getLang() === 'zh' ? hs.zh : hs.en) + '</span>' +
            '<span class="' + (hpct >= 0.51 ? 'up' : '') + '">' + (hpct * 100).toFixed(1) + '%</span>' +
            '<span>' + I.money(hd[hj].qty * hs.price) + '</span></div>';
        }
        h2 += '</div>';
      }

      // ---- 治理工具箱：十项
      h2 += '<h4 class="co-sub-h">' + t('coGovTools') + '</h4><div class="gov-grid">';
      var TOOLS = [
        ['layoff', t('coGov_layoff'), t('coGov_layoffD')],
        ['indep', t('coGov_indep'), t('coGov_indepD')],
        ['audit', t('coGov_audit'), t('coGov_auditD')],
        ['union', t('coGov_union'), t('coGov_unionD')],
        ['esop', t('coGov_esop'), t('coGov_esopD')],
        ['tender', t('coGov_tender'), t('coGov_tenderD')],
        ['compliance', t('coGov_compliance'), t('coGov_complianceD')],
        ['ir', t('coGov_ir'), t('coGov_irD')],
        ['aide', t('coGov_aide'), t('coGov_aideD')]
      ];
      for (var ti = 0; ti < TOOLS.length; ti++) {
        h2 += '<div class="gov-card"><b>' + TOOLS[ti][1] + '</b><span>' + TOOLS[ti][2] + '</span>' +
          '<button class="btn btn-mini" data-act="gov:' + TOOLS[ti][0] + '">' + t('coGovDo') + '</button></div>';
      }
      h2 += '</div>';

      h2 += '<h4 class="co-sub-h">' + t('coVoteLog') + '</h4>';
      var votes = co.votes || [];
      if (!votes.length) h2 += '<p class="set-note">' + t('coNoVotes') + '</p>';
      for (var vi = 0; vi < Math.min(6, votes.length); vi++) {
        var v = votes[vi];
        h2 += '<div class="vote-row"><span class="vr-day">' + t('dayN', { n: v.day }) + '</span>' +
          '<span>' + t('coVote_' + v.kind) + '</span>' +
          '<span class="' + (v.passed ? 'up' : 'down') + '">' + (v.passed ? t('coPassed') : t('coRejected')) + '</span>' +
          '<span class="vr-pct">' + Math.round(v.pct * 100) + '%</span></div>';
      }
      h2 += '<p class="set-note">' + t('coGovHint') + '</p></div>';
    }

    if (coTab === 'fin') {
      if (!co.metrics && world && world._coRate) {
      var _cs = selected && selected.co === co ? selected : (world.byId ? world.byId.get(co.stockId) : null);
      if (_cs) { try { world._coRate(co, _cs); } catch (e) {} }
    }
      var rep0 = co.lastReported === undefined ? co.lastProfit : co.lastReported;
      var taxRate = co.taxEvade ? '5%' : (co.taxPlan ? '15%' : '25%');
      h2 += '<div class="fund-sec"><h3>' + t('coFin') + '</h3>' +
        '<div class="co-kv">' +
        '<div class="cell"><span>' + t('coLastProfit') + '</span><b class="' + cls(co.lastProfit) + '">' + I.money(co.lastProfit) + '</b></div>' +
        '<div class="cell"><span>' + t('coTax') + '</span><b>' + I.money(co.taxOwed || 0) + '</b></div>' +
        '<div class="cell"><span>' + t('coTaxRate') + '</span><b>' + taxRate + '</b></div>' +
        '<div class="cell"><span>' + t('coExposure') + '</span><b>' + Math.round((co.exposure || 0) * 100) + '%</b></div>' +
        '</div>' +
        '<div class="co-act"><span class="co-note">' + t('coReport') + '</span>' +
        '<button class="btn btn-mini' + (co.reportMode !== 'inflate' ? ' on' : '') + '" data-report="fair">' + t('coReportFair') + '</button>' +
        '<button class="btn btn-mini' + (co.reportMode === 'inflate' ? ' on' : '') + '" data-report="inflate">' + t('coReportFake') + '</button>' +
        '<span class="co-note">' + t('coReportTip') + '</span></div>' +
        '<div class="co-act"><span class="co-note">' + t('coTaxPlan') + '</span>' +
        '<button class="btn btn-mini' + (co.taxPlan ? ' on' : '') + '" data-tax="plan">' + t('coTaxPlanDo') + '</button>' +
        '<button class="btn btn-mini' + (co.taxEvade ? ' on' : '') + '" data-tax="evade">' + t('coTaxEvadeDo') + '</button>' +
        '<span class="co-note">' + t('coTaxTip') + '</span></div>' +
        '<p class="set-note">' + t('coFinHint') + '</p>' +
        '</div>' +

        // ---- 半年报 ----
        (function () {
          var hist = (co.reportHist || []);
          var last = hist.length ? hist[hist.length - 1] : null;
          var mx = Math.max(0.01, Math.min(1, co.exposure || 0));
          var g = '<div class="fund-sec"><h3>' + t('coHalfReport') + '</h3>' +
            '<div class="co-kv">' +
            '<div class="cell"><span>' + t('coRating') + '</span><b class="co-rating r-' + String(co.rating || 'BBB').toLowerCase() + '">' + (co.rating || 'BBB') + '</b></div>' +
            '<div class="cell"><span>' + t('coTarget') + '</span><b>' + (co.target ? (co.target / 100).toFixed(2) : '—') + '</b></div>' +
            '<div class="cell"><span>' + t('coReported') + '</span><b class="' + cls(last ? last.reported : (co.lastReported || 0)) + '">' + I.money(last ? last.reported : (co.lastReported || 0)) + '</b></div>' +
            '<div class="cell"><span>' + t('coActual') + '</span><b class="' + cls(last ? last.actual : (co.lastProfit || 0)) + '">' + I.money(last ? last.actual : (co.lastProfit || 0)) + '</b></div>' +
            '</div>' +
            '<div class="co-exp"><span class="co-note">' + t('coExposure') + ' ' + Math.round((co.exposure || 0) * 100) + '%</span>' +
            '<i style="width:' + Math.round(mx * 100) + '%"></i></div>' +
            (co.noRaiseUntil > world.day ? '<p class="co-note co-warn">' + t('coBanned', { n: Math.ceil((co.noRaiseUntil - world.day) / 21) }) + '</p>' : '') +
            '<p class="set-note">' + t('coHalfHint') + '</p></div>';
          return g;
        })() +

        // ---- 盈余管理工具箱 ----
        '<div class="fund-sec"><h3>' + t('coMgmt') + '</h3>' +
        '<p class="set-note">' + t('coMgmtHint') + '</p>' +
        (function () {
          var S2 = window.StockSim, tools = (S2 && S2.MGMT_TOOLS) || [];
          var hh = '<div class="co-tools">';
          for (var i = 0; i < tools.length; i++) {
            var tl = tools[i], on = !!(co.mgmt && co.mgmt[tl.key]);
            hh += '<button class="co-tool' + (on ? ' on' : '') + '" data-mgmt="' + tl.key + '">' +
              '<b>' + tl.zh + '</b><i>' + tl.note + '</i>' +
              '<em>' + t('coRisk') + ' ' + Math.round(tl.risk * 100) + '%</em></button>';
          }
          return hh + '</div>';
        })() +
        '</div>' +

        // ---- 体检表 ----
        (function () {
          var m = co.metrics;
          if (!m) return '<div class="fund-sec"><h3>' + t('coCheckup') + '</h3><p class="set-note">' + t('coCheckupNo') + '</p></div>';
          var bm = 0.12;
          var cell = function (label, v, good) {
            return '<div class="cell"><span>' + label + '</span><b class="' + (good ? 'up' : 'down') + '">' + (v * 100).toFixed(1) + '%</b></div>';
          };
          return '<div class="fund-sec"><h3>' + t('coCheckup') + '</h3><div class="co-kv">' +
            cell(t('coNetMargin'), m.net, m.net > bm) +
            cell(t('coCostRatio'), m.costR, m.costR < 0.85) +
            cell('ROE', m.roe, m.roe > 0.08) +
            cell(t('coLeverage'), m.lev, m.lev < 0.45) +
            cell(t('coGrowth'), m.growth, m.growth > 0) +
            '</div><p class="set-note">' + t('coCheckupHint') + '</p></div>';
        })();
    }

    box.innerHTML = h2;

    // 分红滑块：即时写入公司，不等重新渲染
    var dv = $('coDiv');
    if (dv) {
      dv.addEventListener('input', function () {
        var v = (parseInt(dv.value, 10) || 0) / 100;
        if (world.co) world.co.divPayout = v;
        $('coDivVal').textContent = Math.round(v * 100) + '%';
      });
    }
  }

  function renderHireModal() {
    var body = $('hireBody');
    if (!body || !hireRole) return;
    var role = hireRole;
    var divName = '';
    if (hireDivId && world.co) {
      var dd = (world.co.divisions || []).filter(function (d) { return d.id === hireDivId; })[0];
      divName = dd ? dd.name : '';
    }
    var cands = world.coPoolFor(role, 5);
    var h = '<h4>' + t('hireFor', { role: roleName(role) }) + (divName ? ' · ' + esc(divName) : '') + '</h4>';
    if (!cands.length) {
      h += '<p class="set-note">' + t('hireEmpty') + '</p>';
    } else {
      for (var i = 0; i < cands.length; i++) {
        var c = cands[i];
        h += '<div class="hire-card">' +
          '<div class="hc-top"><b>' + esc(I.getLang() === 'zh' ? c.name : c.nameEn) + '</b>' +
          '<span class="on-abil">' + t('coAbil') + ' ' + c.abil.toFixed(2) + '</span></div>' +
          '<div class="hc-mid">' + eduName(c.edu) + ' · ' + c.exp + t('coYears') + ' · ' + traitName(c.trait) +
          (c.skim ? ' · <span class="flaw">' + t('coSkim') + '</span>' : '') +
          (c.quitMul > 1.2 ? ' · <span class="flaw">' + t('coRestless') + '</span>' : '') + '</div>' +
          '<div class="hc-mid">' + I.money(c.salary) + t('coPerMonth') + '</div>' +
          '<button class="btn btn-mini" data-pick="' + c.id + '">' + t('coHirePerson') + '</button>' +
          '</div>';
      }
    }
    body.innerHTML = h;
  }

  function openHireModal(role, divId) {
    hireRole = role;
    hireDivId = divId || null;
    renderHireModal();
    var m = $('hireModal');
    if (m) m.classList.remove('hidden');
  }

  function closeHireModal() {
    var m = $('hireModal');
    if (m) m.classList.add('hidden');
    hireRole = null; hireDivId = null;
  }

  // ---- 裁员名单弹窗
  var layoffPct = 0.1;

  function renderLayoffModal() {
    var body = $('layoffBody');
    if (!body || !world.co) return;
    var plan = world.coLayoffPlan(layoffPct);
    var h = '<div class="co-act">' + t('layoffCut') + '：';
    var pts = [0.05, 0.1, 0.2, 0.3];
    for (var i = 0; i < pts.length; i++) {
      h += '<button class="btn btn-mini' + (Math.abs(layoffPct - pts[i]) < 1e-6 ? ' on' : '') + '" data-lpct="' + pts[i] + '">' + Math.round(pts[i] * 100) + '%</button>';
    }
    h += '</div>';
    if (!plan) {
      h += '<p class="set-note">' + t('layoffEmpty') + '</p>';
    } else {
      h += '<div class="co-kv"><div class="cell"><span>' + t('layoffN') + '</span><b>' + plan.n + '</b></div>' +
        '<div class="cell"><span>' + t('layoffSaveM') + '</span><b class="up">' + I.money(plan.saveMonthly) + '</b></div>' +
        '<div class="cell"><span>' + t('layoffSev') + '</span><b class="down">' + I.money(plan.severance) + '</b></div></div>';
      h += '<p class="set-note">' + t('layoffHint') + '</p><div class="layoff-list">';
      for (var k = 0; k < plan.list.length; k++) {
        var p = plan.list[k];
        h += '<div class="layoff-row"><span>' + esc(p.name) + '</span><span class="lr-lv">' + p.levelZh + '</span>' +
          '<span class="lr-w">' + I.money(p.wage) + '/月</span></div>';
      }
      if (plan.n > plan.list.length) h += '<div class="layoff-row more">… 共 ' + plan.n + ' 人</div>';
      h += '</div><div class="co-act"><button class="btn btn-primary" id="btnLayoffGo">' + t('layoffGo') + '</button></div>';
    }
    body.innerHTML = h;
  }

  function openLayoffModal() {
    renderLayoffModal();
    var m = $('layoffModal');
    if (m) m.classList.remove('hidden');
  }

  function closeLayoffModal() {
    var m = $('layoffModal');
    if (m) m.classList.add('hidden');
  }

  function bindCoPanel() {
    var box = $('coBody');
    if (!box || box.dataset.bound) return;
    box.dataset.bound = '1';
    box.addEventListener('click', function (e) {
      var tab = e.target.closest('[data-cotab]');
      if (tab) { coTab = tab.dataset.cotab; renderCo(); return; }

      var ws = e.target.closest('[data-worksys]');
      if (ws) { world.coSetWorkSys(ws.dataset.worksys); renderCo(); return; }
      var otb = e.target.closest('[data-ot]');
      if (otb) { world.coSetOvertime(otb.dataset.ot); renderCo(); return; }

      var hire = e.target.closest('[data-open-hire]');
      if (hire) {
        var parts = hire.dataset.openHire.split(':');
        openHireModal(parts[0], parts[1] || null);
        return;
      }
      var fire = e.target.closest('[data-fire]');
      if (fire) {
        world.coFirePerson(fire.dataset.fire);
        renderCo(); return;
      }
      var fm = e.target.closest('[data-fire-manager]');
      if (fm) {
        world.coFireManager(fm.dataset.fireManager);
        renderCo(); return;
      }
      var autoEl = e.target.closest('[data-auto]');
      if (autoEl) {
        world.coSetAuto(autoEl.dataset.auto, autoEl.checked);
        toast(t('coAutoSet'));
        return;
      }
      var mv = e.target.closest('[data-movesel]');
      if (mv && mv.value) {
        var fromRole = mv.dataset.movesel;
        var person = world.co.people[fromRole];
        var res = world.coTransfer(person.id, mv.value);
        if (res.ok) toast(t('coMoved', { n: person.name }));
        else if (res.why === 'quit') toast(t('coQuitOnMove', { n: person.name }));
        else toast(t('coFail_' + res.why) || res.why);
        renderCo(); return;
      }
      var eq = e.target.closest('[data-eqsel]');
      if (eq && eq.value !== '') {
        var rEq = world.coEquitySwap(eq.dataset.eqsel, parseFloat(eq.value));
        toast(rEq.ok ? t('coEqOk', { p: Math.round(rEq.pct * 100), n: rEq.shares }) : (t('coFail_' + rEq.why) || rEq.why));
        renderCo(); return;
      }
      var dvs = e.target.closest('[data-divset]');
      if (dvs) {
        var id = dvs.dataset.divset;
        world.coSetDivBudget(id, Math.round((parseFloat($('db_' + id).value) || 0) * 1e6));
        world.coSetDivStaff(id, parseInt($('ds_' + id).value, 10) || 0);
        toast(t('coApplied')); renderCo(); return;
      }
      var dvn = e.target.closest('[data-divname]');
      if (dvn) {
        var rid = dvn.dataset.divname;
        var rn = world.coRenameDivision(rid, $('dn_' + rid).value);
        if (!rn.ok) toast(t('coFail_' + rn.why) || rn.why); else toast(t('coApplied'));
        renderCo(); return;
      }
      var dvm = e.target.closest('[data-divmerge]');
      if (dvm) {
        var kid = dvm.dataset.divmerge;
        var sel = $('dm_' + kid);
        if (sel && sel.value) {
          var mr = world.coMergeDivision(kid, sel.value);
          toast(mr.ok ? t('coApplied') : (t('coFail_' + mr.why) || mr.why));
        }
        renderCo(); return;
      }
      var dvc = e.target.closest('[data-divclose]');
      if (dvc) {
        var cr = world.coCloseDivision(dvc.dataset.divclose);
        if (!cr.ok) toast(t('coFail_' + cr.why) || cr.why); else toast(t('coApplied'));
        renderCo(); return;
      }
      var dva = e.target.closest('[data-divadd]');
      if (dva) {
        var key = $('coNewDiv').value;
        var nm = ($('coNewDivName').value || '').trim();
        var ar = world.coAddDivision(key, nm || null);
        if (!ar.ok) toast(t('coFail_' + ar.why, { n: S.DIV_MAX }) || ar.why);
        else toast(t('coDeptAdded'));
        renderCo(); return;
      }
      var dep = e.target.closest('[data-dept]');
      if (dep) {
        var dk = dep.dataset.dept;
        var bAmt = Math.round((parseFloat($('cb_' + dk).value) || 0) * 1e6);
        var nStaff = parseInt($('cs_' + dk).value, 10) || 0;
        world.coSetBudget(dk, bAmt);
        world.coSetDeptStaff(dk, nStaff);
        toast(t('coApplied'));
        renderCo(); return;
      }
      var mg = e.target.closest('[data-mgmt]');
      if (mg) {
        var rs = world.coToggleMgmt(mg.getAttribute('data-mgmt'));
        if (rs && rs.ok) { renderCo(); }
        return;
      }
      var rp = e.target.closest('[data-report]');
      if (rp) { world.coSetReport(rp.dataset.report); renderCo(); return; }
      var tx = e.target.closest('[data-tax]');
      if (tx) {
        var co = world.co;
        if (tx.dataset.tax === 'plan') world.coSetTax(!co.taxPlan, co.taxEvade);
        else world.coSetTax(co.taxPlan, !co.taxEvade);
        toast(co.taxEvade ? t('coTaxWarn') : t('coTaxOk'));
        renderCo(); return;
      }
    });
  }

  // 组织架构里的下拉框（调动 / 股权）要监听 change，click 时值还没定
  function bindCoChange() {
    var box = document.getElementById('coBody');
    if (!box || box.dataset.chgBound) return;
    box.dataset.chgBound = '1';
    // 滑杆拖动时只更新旁边的数字，松手才提交（避免每帧重建 DOM）
    box.addEventListener('input', function (e) {
      var t2 = e.target;
      if (!t2.getAttribute) return;
      var nb = t2.parentNode && t2.parentNode.querySelector('.co-val');
      if (!nb) return;
      if (t2.type === 'range') {
        nb.textContent = (/pct$/.test(Object.keys(t2.dataset || {}).join('') || '') ||
          t2.hasAttribute('data-inspct') || t2.hasAttribute('data-allowpct'))
          ? t2.value + '%' : t2.value + t('coYuan');
      }
    });
    box.addEventListener('change', function (e) {
      var el = e.target;
      if (!el || !el.getAttribute) return;
      if (el.hasAttribute('data-wage')) {
        world.coSetWage(el.getAttribute('data-wage'), parseInt(el.value, 10) * 100);
        renderCo(); return;
      }
      if (el.hasAttribute('data-wageauto')) {
        world.coSetWageAuto(el.checked); renderCo(); return;
      }
      if (el.hasAttribute('data-tea')) {
        world.coSetTea(el.checked, parseInt(($('coTeaVal') || {}).value, 10) * 100); renderCo(); return;
      }
      if (el.id === 'coTeaVal') {
        world.coSetTea(world.co.tea.on, parseInt(el.value, 10) * 100); renderCo(); return;
      }
      if (el.hasAttribute('data-leave')) {
        world.coSetLeave(el.checked, parseInt(($('coLeaveDays') || {}).value, 10)); renderCo(); return;
      }
      if (el.id === 'coLeaveDays') {
        world.coSetLeave(world.co.leave.on, parseInt(el.value, 10)); renderCo(); return;
      }
      if (el.hasAttribute('data-ins')) {
        var k1 = el.getAttribute('data-ins');
        world.coSetIns(k1, el.checked); renderCo(); return;
      }
      if (el.hasAttribute('data-inspct')) {
        var k2 = el.getAttribute('data-inspct');
        world.coSetIns(k2, true, parseInt(el.value, 10)); renderCo(); return;
      }
      if (el.hasAttribute('data-allow')) {
        var k3 = el.getAttribute('data-allow');
        world.coSetAllow(k3, el.checked); renderCo(); return;
      }
      if (el.hasAttribute('data-allowpct')) {
        var k4 = el.getAttribute('data-allowpct');
        world.coSetAllow(k4, true, parseInt(el.value, 10)); renderCo(); return;
      }
      var mv = e.target.closest('[data-movesel]');
      if (mv && mv.value) {
        var pp = world.co.people[mv.dataset.movesel];
        if (!pp) return;
        var r = world.coTransfer(pp.id, mv.value);
        if (r.ok) toast(t('coMoved', { n: pp.name }));
        else if (r.why === 'quit') toast(t('coQuitOnMove', { n: pp.name }));
        else toast(t('coFail_' + r.why) || r.why);
        renderCo(); return;
      }
      var eq = e.target.closest('[data-eqsel]');
      if (eq && eq.value !== '') {
        var r2 = world.coEquitySwap(eq.dataset.eqsel, parseFloat(eq.value));
        toast(r2.ok ? t('coEqOk', { p: Math.round(r2.pct * 100), n: r2.shares })
                    : (t('coFail_' + r2.why) || r2.why));
        renderCo(); return;
      }
    });
  }

  function bindCoSetup() {
    var chips = $('coSecPick');
    if (!chips) return;
    chips.addEventListener('click', function (e) {
      var b = e.target.closest('.sec-chip'); if (!b) return;
      var on = chips.querySelectorAll('.sec-chip.on');
      if (!b.classList.contains('on') && on.length >= 3) { toast(t('coMaxSectors')); return; }
      b.classList.toggle('on');
      syncCapRange();
    });
    // 滑块单位是「万元」；显示统一走 fmtWan（≥1 万自动显示为「亿」），避免出现「445400亿」这种数字
    $('coCap').addEventListener('input', function () {
      $('coCapVal').textContent = fmtWan(parseInt(this.value, 10) || 0);
    });
    $('coFloat').addEventListener('input', function () {
      $('coFloatVal').textContent = this.value + '%';
    });
    // 按注册资本给一个建议班底，玩家可改
    function suggestTeam() {
      var cap = Math.round((parseInt($('coCap').value, 10) || 100) * 1e6);
      var n = Math.max(12, Math.min(1500, Math.round(cap / 160000000)));
      $('coTeamB').value = n;
      $('coTeamT').value = Math.max(1, Math.round(n * 0.15));
      $('coTeamE').value = Math.max(1, Math.round(n * 0.05));
    }
    function refreshTeamNote() {
      var team = {
        basic: parseInt($('coTeamB').value, 10) || 0,
        tech: parseInt($('coTeamT').value, 10) || 0,
        engineer: parseInt($('coTeamE').value, 10) || 0
      };
      var wb = (parseInt($('coWage').value, 10) || 7) * 100;
      var est = world.estimatePayroll(team, wb);
      var cap = (parseInt($('coCap').value, 10) || 1) * 1e6;   // 滑块单位万元 → 分
      var months = est.total > 0 ? Math.floor(cap / est.total) : 0;
      $('coTeamNote').textContent = t('coTeamNote', {
        n: est.staff, wage: I.money(est.wage), benefit: I.money(est.benefit),
        months: months
      });
    }
    // 选中的领域变了，注册资本上下限要跟着变——这是"注册资金对不上"的根因：
    // 原来滑块范围按"未选领域"算，选完领域提交时又被 clamp 一次，玩家看到的数字和最终拿到的不是一个。
    function syncCapRange() {
      var cEl = $('coCap'), vEl = $('coCapVal'), nEl = $('coNeedNote');
      if (!cEl) return;
      var sel = [].slice.call(chips.querySelectorAll('.sec-chip.on')).map(function (b) { return b.dataset.k; });
      var rg = world.coCapRange ? world.coCapRange(sel) : null;
      if (!rg || rg.max <= 0) {
        cEl.disabled = true;
        if (nEl) nEl.textContent = '当前领域的流通市值太小，开不了公司';
        return;
      }
      cEl.disabled = false;
      var lo = Math.max(100, Math.ceil(rg.min / 1e6 / 100) * 100);   // 万元，向上取整到 100 万
      var hi = Math.max(lo, Math.floor(rg.max / 1e6 / 100) * 100);   // 万元，向下取整到 100 万
      var cur = parseInt(cEl.value, 10) || lo;
      if (cur < lo || cur > hi) cur = Math.min(hi, Math.max(lo, cur));
      cEl.min = lo; cEl.max = hi; cEl.value = cur;
      if (vEl) vEl.textContent = fmtWan(cur);
      if (nEl) nEl.textContent = t('coNeed', { need: I.money(rg.min), have: I.money(playerEquity()) });
      suggestTeam(); refreshTeamNote();
    }

    syncCapRange();
    ['coTeamB', 'coTeamT', 'coTeamE'].forEach(function (id) {
      $(id).addEventListener('input', refreshTeamNote);
    });
    $('coWage').addEventListener('input', function () {
      $('coWageVal').textContent = this.value + '元';
      refreshTeamNote();
    });
    $('coCap').addEventListener('input', function () {
      suggestTeam(); refreshTeamNote();
    });

    $('btnFoundCo').addEventListener('click', function () {
      var sel = [].slice.call(chips.querySelectorAll('.sec-chip.on')).map(function (b) { return b.dataset.k; });
      if (!sel.length) { toast(t('coPickSector')); return; }
      var cap = Math.round((parseInt($('coCap').value, 10) || 100) * 1e6);
      var _rg2 = world.coCapRange ? world.coCapRange(sel) : null;
      if (_rg2) {
        if (_rg2.max <= 0) { toast('当前领域的流通市值太小，开不了公司'); return; }
        if (cap > _rg2.max) cap = _rg2.max;
        if (cap < _rg2.min) cap = _rg2.min;
      }
      var flt = (parseInt($('coFloat').value, 10) || 30) / 100;
      var res = world.foundCompany({
        name: ($('coNameInp').value || t('coDefaultName')).slice(0, 16),
        sectors: sel, capital: cap, float: flt,
        team: {
          basic: parseInt($('coTeamB').value, 10) || 0,
          tech: parseInt($('coTeamT').value, 10) || 0,
          engineer: parseInt($('coTeamE').value, 10) || 0
        },
        wageBasic: (parseInt($('coWage').value, 10) || 7) * 100
      });
      if (!res.ok) {
        var _fm = {
          exists: '你已经有一家公司了', capital: '注册资本不够，至少要 ' + I.money(res.need || 0),
          toobig: '注册资本超过行业流通市值的一半，最多 ' + I.money(res.capMax || 0),
          cash: '现金不足', sector: '请至少选择一个领域'
        };
        toast(_fm[res.why] || res.why); return;
      }
      toast(t('coFounded'));
      renderCo();
      renderAll();
    });
  }

  // ---------------------------------------------------------------- fund page
  function fundListHtml() {
    var fs = world.funds || [];
    if (!fs.length) return '';
    var h = '<div class="fund-sec"><h3>' + t('fundAll') + ' (' + fs.length + '/' + (world.maxFunds || 10) + ')</h3><div class="fund-list">';
    for (var i = 0; i < fs.length; i++) {
      var f = fs[i];
      var u = f.units, nv = u > 0 ? (f.equity() / 100) / u : 1;
      var mine = f.myUnits ? f.myUnits(world.player) : 0;
      h += '<div class="fund-item' + (f === world.fund ? ' me' : '') + (f.isShark ? ' shark' : '') + (f.id === viewFundId ? ' sel' : '') +
        '" data-fund="' + esc(f.id) + '">' +
        '<div><div class="nm">' + esc(f.name) + '</div><div class="st">' +
        (f.isShark ? t('sharkBadge') + ' · ' + t('sharkPhase_' + (f.phase || 'pump'))
          : (f.isPlayer ? t('fundMine') : (f.manager && f.manager.name ? esc(f.manager.name) : t('fundAiMgr')))) +
        ' · ' + t('fundState_' + f.state) +
        (mine > 0 ? ' · ' + t('fundMyUnits', { n: mine.toFixed(0) }) : '') +
        '</div></div>' +
        '<div class="st">' + (f.style && f.style.key ? t('fundStyle_' + f.style.key) : '—') + '</div>' +
        '<div class="st">' + I.money(f.equity()) + '</div>' +
        '<div class="' + cls(nv - 1) + '">' + nv.toFixed(4) + '</div></div>';
    }
    return h + '</div></div>';
  }

  function foundFundHtml() {
    var eq = playerEquity();
    var h = '<div class="fund-sec"><h3>' + t('fundSetup') + '</h3>';
    if (eq < S.FUND_MIN_EQUITY) {
      return h + '<div class="fund-empty">' +
        t('fundNeed', { need: I.money(S.FUND_MIN_EQUITY), have: I.money(eq) }) + '</div></div>';
    }
    return h +
      '<div class="set-row"><label>' + t('fundTarget') + '</label>' +
      '<input type="range" id="fundTarget" min="500" max="20000" step="500" value="3000">' +
      '<b id="fundTargetVal">3000万</b></div>' +
      '<div class="set-row"><label>' + t('fundDays') + '</label>' +
      '<input type="range" id="fundDays" min="5" max="60" step="1" value="21">' +
      '<b id="fundDaysVal">21</b></div>' +
      '<div class="fund-cta"><button class="btn btn-primary" id="btnFoundFund">' + t('fundFound') + '</button></div>' +
      '</div>';
  }

  function renderFund(quiet) {
    var list = world.funds || [];
    var f = viewFundId ? world.fundById(viewFundId) : (world.fund || list[0] || null);
    if (!f && list.length) f = list[0];
    if (f) viewFundId = f.id;   // 面板显示的是哪只，申购/赎回就作用于哪只
    var box = $('fundBody');
    var eq = playerEquity();
    // 安静模式（每帧调用）：只在真正变化时才重建，否则会把用户正在点的按钮/拖的滑杆换掉
    if (quiet) {
      var qs = (f ? f.id + f.state + f.holders.length + Math.round(f.equity() / 1e7) : 'none') +
        '|' + viewFundId + '|' + I.getLang() + '|' + list.length;
      if (qs === fundSig) return;
      fundSig = qs;
      if (!f || f.state === 'closed') return;
    }
    if (!f || f.state === 'closed') {
      var h = '<div class="fund-empty">' + t('fundIntro') + '</div>';
      if (!world.fund) h += foundFundHtml();
      h += fundListHtml();
      box.innerHTML = h;
      bindFundSetup();
      return;
    }

    var units = f.units;
    var nav = units > 0 ? (f.equity() / 100) / units : 1;   // 元/份
    var instUnits = 0, personUnits = 0;
    for (var i = 0; i < f.holders.length; i++) {
      var a = f.holders[i].agent;
      if (a.isFund || a.archKey === 'index') instUnits += f.holders[i].units;
      else personUnits += f.holders[i].units;
    }
    var hh = '<div class="fund-hero">' +
      '<canvas class="fund-pie" id="fundPie" width="240" height="240"></canvas>' +
      '<div class="fund-hero-info">' +
      kv(t('fundName'), esc(f.name)) +
      kv(t('fundNav'), nav.toFixed(4)) +
      kv(t('fundAum'), I.money(f.equity())) +
      kv(t('fundCash'), I.money(f.cash)) +
      kv(t('fundUnits'), (units >= 1e8 ? (units / 1e8).toFixed(2) + ' 亿份' : (units / 1e4).toFixed(1) + ' 万份')) +
      kv(t('fundHolders'), String(f.holders.length)) +
      kv(t('fundFee'), (f.feeRate * 100).toFixed(2) + '% / ' + t('perYear') + ' · ' + I.money(f.feePaid)) +
      kv(t('fundState'), t('fundState_' + f.state)) +
      '</div></div>';

    // 净值走势
    hh += '<div class="fund-sec"><h3>' + t('fundNavTrend') + '</h3>' +
      '<canvas class="fund-nav-cv" id="fundNavCv" width="720" height="160"></canvas>' +
      '<div class="fund-row"><span>' + t('fundNavPeriod') + '</span><span></span><span id="fundNavDelta"></span></div></div>';

    // 基金经理
    var mgr = f.manager;
    var mgrName;
    if (f.isShark) mgrName = t('sharkBadge') + ' · ' + t('sharkPhase_' + (f.phase || 'pump'));
    else if (!mgr || mgr === world.player) mgrName = t('fundMgrYou');
    else {
      var mn = I.getLang() === 'zh' ? (mgr.name || ('\u6295\u8d44\u8005 #' + mgr.id)) : (mgr.nameEn || mgr.name || ('Investor #' + mgr.id));
      mgrName = esc(mn) + (mgr.archKey ? ' \u00b7 ' + I.archName(mgr.archKey) : '');
    }
    var styleName = f.style && f.style.key ? t('fundStyle_' + f.style.key) : (f.ai ? t('fundStyle_balanced') : t('fundMgrYou'));
    hh += '<div class="fund-sec"><h3>' + t('fundMgr') + '</h3>' +
      '<div class="fund-row"><span>' + mgrName + '</span><span>' + styleName + '</span><span>' + I.money(f.equity()) + '</span></div></div>';

    if (f.state === 'raising') {
      var pct = Math.min(1, f.cash / f.target);
      hh += '<div class="fund-sec"><h3>' + t('fundRaising') + '</h3>' +
        '<div class="fund-bar"><i style="width:' + (pct * 100).toFixed(1) + '%"></i></div>' +
        '<div class="fund-row"><span>' + I.money(f.cash) + ' / ' + I.money(f.target) + '</span>' +
        '<span>' + (pct * 100).toFixed(0) + '%</span><span>' + t('daysLeft', { n: Math.max(0, f.raiseEnd - world.day) }) + '</span></div>' +
        '<div class="fund-sec"><h3>' + t('fundSelfInvest') + '</h3>' +
        '<div class="set-row"><label>' + t('amount') + '</label>' +
        '<input type="range" id="selfInvest" min="1" max="' + Math.max(1, Math.floor(world.player.cash / 1e6)) + '" step="1" value="1">' +
        '<b id="selfInvestVal">100万</b></div>' +
        '<div class="fund-cta"><button class="btn" id="btnSelfInvest">' + t('fundInvest') + '</button></div></div>' +
        '</div>';
    } else if (f.state === 'open') {
      hh += '<div class="fund-sec"><h3>' + t('fundTrade') + '</h3>' +
        '<div class="fund-row"><span>' + t('fundTradeHint') + '</span><span></span><span></span></div>' +
        (f === world.fund
          ? '<div class="fund-cta"><button class="btn' + (f.ai ? ' btn-primary' : '') + '" id="btnFundAi">' +
          (f.ai ? t('fundAiOn') : t('fundAiOff')) + '</button></div>'
          : '') + '</div>';
    } else if (f.state === 'liquidating') {
      hh += '<div class="fund-sec"><h3>' + t('fundLiquidating') + '</h3></div>';
    }

    // 外资机构：不可申购，只可观察
    if (f.isShark) {
      hh += '<div class="fund-sec"><h3>' + t('sharkTitle') + '</h3>' +
        '<div class="shark-note">' + t('sharkNote') + '</div>' +
        '<div class="fund-row"><span>' + t('sharkPhase') + '</span><span>' + t('sharkPhase_' + (f.phase || 'pump')) + '</span><span>' + I.money(f.equity()) + '</span></div>' +
        '</div>';
    }

    // 别人的基金：可以直接申购 / 赎回
    if (!f.isShark) {
      var myU = f.myUnits ? f.myUnits(world.player) : 0;
      var myVal = Math.round(myU * nav * 100);
      hh += '<div class="fund-sec"><h3>' + t('fundInvestSec') + '</h3>' +
        '<div class="fund-row"><span>' + t('fundMyUnitsTxt') + '</span><span>' + myU.toFixed(0) + '</span><span>' + I.money(myVal) + '</span></div>' +
        '<div class="set-row"><label>' + t('amount') + '</label>' +
        '<input type="range" id="buyFundAmt" min="1" max="' + Math.max(1, Math.floor(world.player.cash / 1e6)) + '" step="1" value="10">' +
        '<b id="buyFundAmtVal">10万</b></div>' +
        '<div class="fund-cta">' +
        '<button class="btn btn-primary" id="btnBuyFund">' + t('fundBuy') + '</button>' +
        (myU > 0 ? '<button class="btn" id="btnRedeemAll">' + t('fundRedeem') + '</button>' : '') +
        '</div></div>';
    }

    // 持有人结构饼图
    hh += fundListHtml();
    if (!world.fund && !f.isShark) hh += foundFundHtml();
    hh += '<div class="fund-sec"><h3>' + t('fundHolderMix') + '</h3>' +
      '<div class="fund-row"><span>' + t('inst') + '</span><span>' + (units > 0 ? (instUnits / units * 100).toFixed(1) : '0') + '%</span><span>' + I.money(instUnits * nav * 100) + '</span></div>' +
      '<div class="fund-row"><span>' + t('person') + '</span><span>' + (units > 0 ? (personUnits / units * 100).toFixed(1) : '0') + '%</span><span>' + I.money(personUnits * nav * 100) + '</span></div>' +
      '</div>';

    // 投了哪些公司
    var holds = [];
    f.positions.forEach(function (p) {
      var s = world.byId.get(p.id);
      if (s && p.qty > 0) holds.push({ s: s, qty: p.qty, mv: s.price * p.qty });
    });
    holds.sort(function (a, b) { return b.mv - a.mv; });
    var totMv = 0;
    for (i = 0; i < holds.length; i++) totMv += holds[i].mv;
    var aum = f.equity();
    hh += '<div class="fund-sec"><h3>' + t('fundAlloc') + '</h3>';
    if (!holds.length) hh += '<div class="fund-empty">' + t('fundNoHoldings') + '</div>';
    for (i = 0; i < holds.length && i < 12; i++) {
      var hr = holds[i];
      var w = aum > 0 ? hr.mv / aum * 100 : 0;
      hh += '<div class="fund-row"><span data-stock="' + hr.s.id + '">' + esc(I.getLang() === 'zh' ? hr.s.zh : hr.s.en) +
        '</span><span>' + w.toFixed(1) + '%</span><span>' + I.money(hr.mv) + '</span></div>';
    }
    if (holds.length) {
      hh += '<div class="fund-row"><span>' + t('fundCashW') + '</span><span>' + (aum > 0 ? (f.cash / aum * 100).toFixed(1) : '0') + '%</span><span>' + I.money(f.cash) + '</span></div>';
    }
    hh += '</div>';

    // 定投 / 定减（外资机构不参与）
    var a = !f.isShark && world.fundAuto && world.fundAuto.fundId === f.id ? world.fundAuto : null;
    if (!f.isShark) {
    var dca = (a && a.dca) || { on: false, amount: 5000000, every: 21 };
    var trim = (a && a.trim) || { on: false, pct: 0.1, every: 21 };
    var nextD = a && a.lastDca ? (dca.every - ((world.day - a.lastDca) % dca.every)) : 0;
    var nextT = a && a.lastTrim ? (trim.every - ((world.day - a.lastTrim) % trim.every)) : 0;
    hh += '<div class="fund-sec"><h3>' + t('fundAuto') + '</h3>' +
      '<div class="fauto-row"><b>' + t('fundDca') + '</b>' +
      '<input id="dcaAmt" class="finp" value="' + Math.round(dca.amount / 1e6) + '"><span class="fauto-u">' + t('wanUnit') + '</span>' +
      '<span class="fauto-u">' + t('fundEvery') + '</span>' +
      '<input id="dcaEvery" class="finp sm" value="' + dca.every + '"><span class="fauto-u">' + t('dayUnit') + '</span>' +
      '<button class="btn btn-mini' + (dca.on ? ' btn-primary' : '') + '" id="btnDcaToggle">' + (dca.on ? t('fundAutoOn') : t('fundAutoOff')) + '</button>' +
      '</div>' +
      '<div class="fauto-row"><b>' + t('fundTrim') + '</b>' +
      '<input id="trimPct" class="finp" value="' + Math.round(trim.pct * 100) + '"><span class="fauto-u">%</span>' +
      '<span class="fauto-u">' + t('fundEvery') + '</span>' +
      '<input id="trimEvery" class="finp sm" value="' + trim.every + '"><span class="fauto-u">' + t('dayUnit') + '</span>' +
      '<button class="btn btn-mini' + (trim.on ? ' btn-primary' : '') + '" id="btnTrimToggle">' + (trim.on ? t('fundAutoOn') : t('fundAutoOff')) + '</button>' +
      '</div>' +
      (dca.on ? '<div class="fauto-next">' + t('fundAutoNext', { n: nextD }) + '</div>' : '') +
      (trim.on ? '<div class="fauto-next">' + t('fundAutoNext', { n: nextT }) + '</div>' : '') +
      '<p class="set-note">' + t('fundAutoHint') + '</p></div>';
    }

    // 季度报告
    var reps = (f.reports || []).slice().reverse();
    hh += '<div class="fund-sec"><h3>' + t('fundReports') + '</h3>';
    if (!reps.length) hh += '<div class="fund-empty">' + t('fundReportEmpty') + '</div>';
    for (i = 0; i < reps.length && i < 8; i++) {
      var rp = reps[i];
      hh += '<div class="frep"><div class="frep-top"><span>' + t('dayN', { n: rp.day }) + '</span>' +
        '<span class="' + cls(rp.ret) + '">' + (rp.ret >= 0 ? '+' : '') + (rp.ret * 100).toFixed(2) + '%</span></div>' +
        '<div class="frep-body">' + esc(I.getLang() === 'zh' ? rp.zh : rp.en) + '</div></div>';
    }
    hh += '</div>';

    box.innerHTML = hh;
    drawPie(instUnits, personUnits);
    drawFundNav(f);
    bindFundSetup();
  }

  function drawFundNav(f) {
    var cv = $('fundNavCv');
    if (!cv) return;
    var ctx = cv.getContext('2d');
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var W = cv.clientWidth || 720, H = 160;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var hist = (f.navHistory || []).slice(-180);
    if (hist.length < 2) {
      ctx.fillStyle = '#6b7a8f'; ctx.font = '12px sans-serif';
      ctx.fillText(t('fundReportEmpty'), 12, H / 2);
      return;
    }
    var min = Math.min.apply(null, hist), max = Math.max.apply(null, hist);
    if (max - min < 1e-6) { max = min + 0.01; }
    var pad = 10;
    var x = function (i) { return pad + (W - pad * 2) * (i / (hist.length - 1)); };
    var y = function (v) { return H - pad - (H - pad * 2) * ((v - min) / (max - min)); };
    var up = hist[hist.length - 1] >= hist[0];
    var col = up ? '#f5455c' : '#1fc49a';
    var grd = ctx.createLinearGradient(0, 0, 0, H);
    grd.addColorStop(0, up ? 'rgba(245,69,92,.28)' : 'rgba(31,196,154,.28)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.beginPath();
    ctx.moveTo(x(0), H - pad);
    for (var i = 0; i < hist.length; i++) ctx.lineTo(x(i), y(hist[i]));
    ctx.lineTo(x(hist.length - 1), H - pad);
    ctx.closePath();
    ctx.fillStyle = grd; ctx.fill();
    ctx.beginPath();
    for (i = 0; i < hist.length; i++) { if (i) ctx.lineTo(x(i), y(hist[i])); else ctx.moveTo(x(i), y(hist[i])); }
    ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = '#7d8 da0'.replace(' ', '');
    ctx.font = '11px monospace';
    ctx.fillStyle = '#7d8da0';
    ctx.fillText(max.toFixed(4), W - 60, 12);
    ctx.fillText(min.toFixed(4), W - 60, H - 4);
    var d = hist[hist.length - 1] / hist[0] - 1;
    var el = $('fundNavDelta');
    if (el) {
      el.textContent = (d >= 0 ? '+' : '') + (d * 100).toFixed(2) + '%';
      el.className = cls(d);
    }
  }

  function kv(k, v) {
    return '<div class="fund-kv"><span>' + k + '</span><b>' + v + '</b></div>';
  }

  function drawPie(inst, person) {
    var cv = $('fundPie');
    if (!cv) return;
    var ctx = cv.getContext('2d');
    var w = cv.width, h = cv.height, cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2 - 4;
    ctx.clearRect(0, 0, w, h);
    var tot = inst + person;
    if (tot <= 0) {
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = '#232f3d'; ctx.fill();
      return;
    }
    var a0 = -Math.PI / 2;
    var a1 = a0 + Math.PI * 2 * (inst / tot);
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, r, a0, a1); ctx.closePath();
    ctx.fillStyle = '#4aa3ff'; ctx.fill();
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, r, a1, a0 + Math.PI * 2); ctx.closePath();
    ctx.fillStyle = '#ffce54'; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.52, 0, Math.PI * 2);
    ctx.fillStyle = '#12181f'; ctx.fill();
  }

  function bindFundSetup() {
    var cf = (viewFundId && world.fundById(viewFundId)) || world.fund || (world.funds || [])[0] || null;
    function readNum(id, dflt) {
      var el = $(id);
      if (!el) return dflt;
      var v = parseFloat(el.value);
      return isNaN(v) ? dflt : v;
    }
    var dcaBtn = $('btnDcaToggle');
    if (dcaBtn) dcaBtn.addEventListener('click', function () {
      var f0 = viewFundId ? world.fundById(viewFundId) : (world.fund || (world.funds || [])[0]);
      if (!f0) return;
      var cur = world.fundAuto && world.fundAuto.fundId === f0.id ? world.fundAuto.dca : null;
      var on = !(cur && cur.on);
      world.setFundAuto(f0.id, 'dca', {
        on: on,
        amount: Math.max(1, readNum('dcaAmt', 5)) * 1e6,
        every: Math.max(1, readNum('dcaEvery', 21))
      });
      toast(on ? t('fundAutoOn') : t('fundAutoOff'));
      renderFund();
    });
    var trimBtn = $('btnTrimToggle');
    if (trimBtn) trimBtn.addEventListener('click', function () {
      var f0 = viewFundId ? world.fundById(viewFundId) : (world.fund || (world.funds || [])[0]);
      if (!f0) return;
      var cur = world.fundAuto && world.fundAuto.fundId === f0.id ? world.fundAuto.trim : null;
      var on = !(cur && cur.on);
      world.setFundAuto(f0.id, 'trim', {
        on: on,
        pct: Math.max(1, Math.min(90, readNum('trimPct', 10))) / 100,
        every: Math.max(1, readNum('trimEvery', 21))
      });
      toast(on ? t('fundAutoOn') : t('fundAutoOff'));
      renderFund();
    });
    var ai = $('btnFundAi');
    if (ai) {
      ai.addEventListener('click', function () {
        var f = world.fund;
        if (!f) return;
        f.ai = !f.ai;
        if (f.ai && !(f.style && f.style.key)) f.style = S.FUND_STYLES[1];
        toast(f.ai ? t('fundAiOn') : t('fundAiOff'));
        renderFund();
      });
    }
    var tgt = $('fundTarget');
    if (tgt) {
      tgt.addEventListener('input', function () {
        $('fundTargetVal').textContent = tgt.value + '万';
      });
    }
    var dys = $('fundDays');
    if (dys) {
      dys.addEventListener('input', function () { $('fundDaysVal').textContent = dys.value; });
    }
    var si = $('selfInvest');
    if (si) {
      si.addEventListener('input', function () {
        $('selfInvestVal').textContent = si.value + '万';
      });
    }
    var bf = $('btnFoundFund');
    if (bf) {
      bf.addEventListener('click', function () {
        var target = parseInt($('fundTarget').value, 10) * 1e6;
        var days = parseInt($('fundDays').value, 10);
        var r = world.foundFund({ name: t('defaultFundName'), target: target, days: days });
        if (!r.ok) { toast(t(r.why === 'capital' ? 'fundNeedMore' : 'fundExists')); return; }
        toast(t('fundCreated'));
        renderFund();
        renderAll();
      });
    }
    var bi = $('btnSelfInvest');
    if (bi) {
      bi.addEventListener('click', function () {
        var amt = parseInt($('selfInvest').value, 10) * 1e6;
        if (world.fundInvest(amt)) { toast(t('fundInvested')); renderFund(); }
        else toast(t('insufficient'));
      });
    }
    // 申购 / 赎回别的基金
    var fa = $('buyFundAmt');
    if (fa) fa.addEventListener('input', function () { $('buyFundAmtVal').textContent = fa.value + '万'; });
    var bb2 = $('btnBuyFund');
    if (bb2) {
      bb2.addEventListener('click', function () {
        var amt = Math.round((parseInt($('buyFundAmt').value, 10) || 1) * 1e6);
        var r = cf ? world.investInFund(cf.id, amt) : { ok: false };
        if (!r.ok) { toast(t('insufficient')); return; }
        toast(t('fundBought', { n: r.units.toFixed(0) }));
        renderFund();
        renderAccount();
      });
    }
    var br = $('btnRedeemAll');
    if (br) {
      br.addEventListener('click', function () {
        var ff = cf || null;
        if (!ff) return;
        var my = ff.myUnits ? ff.myUnits(world.player) : 0;
        if (!my) { toast(t('fundNoUnits')); return; }
        var r = world.redeemFund(ff.id, my);
        if (!r.ok) { toast(t('insufficient')); return; }
        toast(t('fundRedeemed'));
        renderFund();
        renderAccount();
      });
    }
  }

  // ---------------------------------------------------------------- boot
  var booted = false;
  /* ================= 银行界面 v2（重写，不复用旧实现） ================= */
  var bv2Idx = 0;
  var bv2Day = -1;
  // 面板开着时，每过一个交易日刷新一次：活期利息要能看到每天在涨
  function bv2Refresh() {
    var p = document.getElementById('bankV2');
    if (!p || p.classList.contains('hidden') || !world) return;
    if (world.day === bv2Day) return;
    var ae = document.activeElement;
    if (ae && p.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT')) { bv2Day = world.day; return; }
    bv2Day = world.day;
    var amtEl = document.getElementById('bv2Amt'), kindEl = document.getElementById('bv2Kind');
    var amtVal = amtEl ? amtEl.value : null, kindVal = kindEl ? kindEl.value : null;
    bv2Render();
    if (amtVal !== null && document.getElementById('bv2Amt')) document.getElementById('bv2Amt').value = amtVal;
    if (kindVal !== null && document.getElementById('bv2Kind')) document.getElementById('bv2Kind').value = kindVal;
  }
  function bv2Banks() { return (world && world.banks) || []; }
  function bv2Bank() { var l = bv2Banks(); return l[Math.min(bv2Idx, l.length - 1)] || null; }
  function bv2El() {
    var p = document.getElementById('bankV2');
    if (!p) {
      p = document.createElement('div');
      p.id = 'bankV2';
      p.className = 'panel hidden';
      document.body.appendChild(p);
    }
    return p;
  }
  function bv2Open() { var p = bv2El(); p.classList.remove('hidden'); bv2Render(); }
  function bv2Close() { var p = bv2El(); p.classList.add('hidden'); }
  function bv2Accrued(d) {
    var b = bv2Bank(); var r = d.rate || (b && b.rateDemand) || 0;
    if (!(r > 0)) r = 0;
    return Math.round(d.amount * r * Math.max(0, world.day - d.startDay) / 250);
  }
  function bv2Render() {
    var p = bv2El();
    var banks = bv2Banks();
    var b = bv2Bank();
    if (!b) { p.innerHTML = '<div class="panel-card wide"><div class="panel-body">' + t('bankNone') + '</div></div>'; return; }
    var bs = world.byId.get(b.stockId);
    var me = world.player;
    var depAmt = 0, loanAmt = 0, i;
    for (i = 0; i < b.deposits.length; i++) depAmt += b.deposits[i].amount;
    for (i = 0; i < b.loans.length; i++) loanAmt += (b.loans[i].outstanding || 0);
    var mine = b.deposits.filter(function (d) { return d.owner === me.id; });
    var myLoans = b.loans.filter(function (l) { return l.owner === me.id && l.status === 'live'; });
    var h = '<div class="panel-card wide">';
    h += '<div class="panel-head"><h2>' + t('bankTitle') + '</h2><button class="modal-close" data-bv2="close">×</button></div>';
    h += '<div class="panel-body">';
    h += '<div class="bank-tabs">';
    for (i = 0; i < banks.length; i++) {
      h += '<button class="bank-tab' + (i === bv2Idx ? ' active' : '') + '" data-bv2="pick" data-i="' + i + '">' +
        (banks[i].ownerType === 'state' ? t('bankState') : ((banks[i].ownerType === 'player' ? t('bankMine') : (I.getLang() === 'zh' ? '民营银行' : 'Private bank')))) + '<i>' + banks[i].id + '</i></button>';
    }
    if (!world.co && !banks.some(function (x) { return x.ownerType === 'player'; })) {
      h += '<button class="bank-tab plus" data-bv2="new"><span>＋</span><i>' + t('bankFound') + '</i></button>';
    }
    h += '</div>';
    h += '<div class="bank-hero"><div><div class="bh-name">' + (bs ? bs.zh : t('bankTitle')) + '</div>' +
      '<div class="bh-sub">' + (function () {
        var ps = [];
        if (bs && bs.code) ps.push(bs.code);
        ps.push(t('bankMcap') + ' ' + I.money(bs ? bs.price * bs.shares : 0));
        var st = (b.ownerType === 'state') ? t('bankStateBacked') : t('bankPrivate');
        if (st && String(st).trim()) ps.push(st);
        return esc(ps.join(' · '));
      })() + '</div></div>' +
      '<div class="bh-kv"><span>' + t('bankDeposits') + '</span><b>' + I.money(depAmt) + '</b></div>' +
      '<div class="bh-kv"><span>' + t('bankLoans') + '</span><b>' + I.money(loanAmt) + '</b></div>' +
      '<div class="bh-kv"><span>' + t('bankCash') + '</span><b>' + I.money(b.cash) + '</b></div>' +
      '<div class="bh-kv"><span>' + t('bankRateY1') + '</span><b>' + (b.rateY1 * 100).toFixed(2) + '%</b></div></div>';
    h += '<div class="bank-note">' + t('bankNote') + '</div>';
    h += '<div class="co-sec">' + t('bankDepSec') + '</div>';
    h += '<div class="bank-act">';
    h += '<select id="bv2Kind"><option value="demand">' + t('bankDemand') + ' ' + (b.rateDemand * 100).toFixed(2) + '%</option>' +
      '<option value="m3">' + t('bankM3') + ' ' + (b.rateM3 * 100).toFixed(2) + '%</option>' +
      '<option value="m6">' + t('bankM6') + ' ' + (b.rateM6 * 100).toFixed(2) + '%</option>' +
      '<option value="y1" selected>' + t('bankY1') + ' ' + (b.rateY1 * 100).toFixed(2) + '%</option></select>';
    h += '<input id="bv2Amt" type="number" min="1" step="1" value="100" style="width:90px"> ' + t('bankWan');
    h += '<button class="btn btn-mini btn-primary" data-bv2="dep">' + t('bankDep') + '</button>';
    h += '<span class="bank-hint">' + t('bankMyDep') + ' ' + (mine.length ? mine.length + ' ' + t('bankCnt', { n: mine.length }) : t('bankNone2')) + '</span></div>';
    if (mine.length) {
      h += '<div class="bank-list">';
      for (i = 0; i < mine.length; i++) {
        var d = mine[i];
        var left = Math.max(0, d.due - world.day);
        h += '<div class="bank-item"><span>' + (d.kind === 'demand' ? t('bankDemand') : (d.kind === 'm3' ? t('bankM3') : (d.kind === 'm6' ? t('bankM6') : t('bankY1')))) +
          '</span><span>' + I.money(d.amount) + '</span><span>' + (d.rate * 100).toFixed(2) + '%</span>' +
          '<span>' + (d.kind === 'demand' ? t('bankOnDemand') : (t('bankLeft') + ' ' + left + ' ' + t('bankDays'))) + '</span>' +
          '<span>' + (d.startDate || '') + '</span>' +
          '<span class="flow up">' + t('bankInterest') + ' +' + I.money(bv2Accrued(d)) + '</span>' +
          '<button class="btn btn-mini" data-bv2="wd" data-id="' + d.id + '">' + t('bankWd') + '</button></div>';
      }
      h += '</div>';
    }
    if (b.ownerType === 'player') {
      var nmOf = function (aid) {
        if (aid === me.id) return t('coYou') || '你';
        var sid = String(aid).replace(/^CO:/, '');
        var st = world.byId.get(sid) || world.stocks.filter(function (x) { return x.code === sid; })[0];
        if (st) return (I.getLang() === 'zh' ? st.zh : st.en);
        var a = world.npcs.filter(function (x) { return String(x.id) === String(aid); })[0];
        return a ? dispName(a) : ('#' + aid);
      };
      var cor = world._rateCorridor();
      h += '<div class="co-sec">' + t('bankManage') + ' <span class="bank-hint">' + t('bankCorridor') +
        ' ' + (cor.lo * 100).toFixed(2) + '% ~ ' + (cor.hi * 100).toFixed(2) + '%</span></div>' +
        '<div class="rate-grid">';
      var RT = [['demand', 'bankDemand', b.rateDemand], ['m3', 'bankM3', b.rateM3], ['m6', 'bankM6', b.rateM6], ['y1', 'bankY1', b.rateY1]];
      for (var ri = 0; ri < RT.length; ri++) {
        h += '<div class="rate-cell"><span>' + t(RT[ri][1]) + '</span>' +
          '<input id="bv2R_' + RT[ri][0] + '" type="number" step="0.01" value="' + (RT[ri][2] * 100).toFixed(2) + '">' +
          '<button class="btn btn-mini" data-bv2="brate" data-k="' + RT[ri][0] + '">' + t('bankSetRate') + '</button></div>';
      }
      h += '</div>';
      var _cor = world._rateCorridor();
      var _depSum = 0;
      for (var _di = 0; _di < (b.deposits || []).length; _di++) _depSum += b.deposits[_di].amount || 0;
      var _liq = b.cash / Math.max(1, _depSum);
      var _stress = (b.defaulted || 0) / Math.max(1, b.cash);
      var _risk = Math.min(1, Math.max(0, 0.5 - (_liq - 0.6) * 0.8 + _stress * 2));
      var _pos = 0.30 + 0.40 * _risk + (b.ownerType === 'player' ? 0.05 : 0);
      var _base = _cor.lo + (_cor.hi - _cor.lo) * Math.min(0.95, _pos);
      var plan = {
        lo: _cor.lo, hi: _cor.hi,
        demand: _cor.lo * 0.55,
        m3: _base * 0.62, m6: _base * 0.80, y1: _base,
        loan: Math.min(0.12, _base + 0.020 + (b.loanMul || 1) * 0.008)
      };
      if (plan) {
        world.__bv2Auto = world.__bv2Auto || {};
        var autoOn = !!world.__bv2Auto[b.id];
        h += '<div class="bv2-plan"><span class="bp-t">' + (I.getLang() === 'zh' ? '系统建议' : 'Suggested') + '</span>' +
          '<span class="bp-v">' + (I.getLang() === 'zh' ? '存款 ' : 'Dep ') + (plan.demand * 100).toFixed(2) + '~' + (plan.y1 * 100).toFixed(2) + '%' +
          ' · ' + (I.getLang() === 'zh' ? '放款 ' : 'Loan ') + ((plan.y1 + 0.02) * 100).toFixed(2) + '~' + (plan.loan * 100).toFixed(2) + '%</span>' +
          '<button class="bp-btn' + (autoOn ? ' on' : '') + '" data-bv2="bauto">' +
          (autoOn ? (I.getLang() === 'zh' ? '托管中' : 'Auto ON') : (I.getLang() === 'zh' ? '开启自动托管' : 'Auto OFF')) + '</button></div>';
        var _lg = I.getLang() === 'zh';
        var _lt = plan.loan;
        var _rows = [
          [_lg ? '活期存款' : 'Demand', plan.demand],
          [_lg ? '定期 3 个月' : 'Time 3M', plan.m3],
          [_lg ? '定期 6 个月' : 'Time 6M', plan.m6],
          [_lg ? '定期 1 年' : 'Time 1Y', plan.y1],
          [_lg ? '放款 3 个月' : 'Loan 3M', _lt * 0.86],
          [_lg ? '放款 6 个月' : 'Loan 6M', _lt * 0.93],
          [_lg ? '放款 1 年' : 'Loan 1Y', _lt]
        ];
        h += '<div class="plan-table">';
        for (var _pi = 0; _pi < _rows.length; _pi++) {
          var _v = _rows[_pi][1];
          h += '<div class="pt-row"><span class="pt-k">' + _rows[_pi][0] + '</span>' +
            '<span class="pt-v">' + (_v * 0.9 * 100).toFixed(2) + '% ~ ' + (_v * 1.1 * 100).toFixed(2) + '%</span>' +
            '<span class="pt-mid">' + (_v * 100).toFixed(2) + '%</span></div>';
        }
        h += '</div>';
        h += '<div class="bank-act"><span>' + (I.getLang() === 'zh' ? '放款利率' : 'Loan rate') + '</span>' +
          '<input id="bv2RLoan" type="number" step="0.01" value="' + ((b.loanRate || 0) * 100).toFixed(2) + '"> %' +
          '<button class="btn btn-mini" data-bv2="brloan">' + t('bankSetRate') + '</button>' +
          '<span class="bank-hint">' + (I.getLang() === 'zh' ? '上限 12%，托管开启时由系统按建议值调整' : 'Max 12%, auto when pilot is on') + '</span></div>';
      }
      h += '<div class="co-sec">' + t('bankDepList') + ' · ' + b.deposits.length + '</div>';
      if (b.deposits.length) {
        h += '<div class="bank-list">';
        var dShow = (typeof bv2Exp !== 'undefined' && bv2Exp.dep) ? 999 : 5;
        for (i = 0; i < b.deposits.length && i < dShow; i++) {
          var dd = b.deposits[i];
          h += '<div class="bank-item"><span>' + nmOf(dd.owner) + '</span><span>' + I.money(dd.amount) + '</span>' +
            '<span>' + (dd.rate * 100).toFixed(2) + '%</span><span>' + (dd.startDate || '') + '</span>' +
            '<span>' + t('bankDays') + ' ' + Math.max(0, dd.due - world.day) + '</span><span></span></div>';
        }
        h += '</div>';
      } else h += '<div class="bank-empty">' + t('bankNoDep') + '</div>';
      if (b.deposits.length > 5) h += '<button class="btn btn-mini bank-more" data-bv2="mdep">' +
        (bv2Exp.dep ? (I.getLang() === 'zh' ? '收起' : 'Collapse') : (I.getLang() === 'zh' ? '展开其余 ' + (b.deposits.length - 5) + ' 条' : 'Show ' + (b.deposits.length - 5) + ' more')) + '</button>';
      h += '<div class="co-sec">' + t('bankLoanList') + ' · ' + b.loans.length + '</div>';
      if (b.loans.length) {
        h += '<div class="bank-list">';
        var lShow = (typeof bv2Exp !== 'undefined' && bv2Exp.loan) ? 999 : 5;
        for (i = 0; i < b.loans.length && i < lShow; i++) {
          var ll = b.loans[i];
          h += '<div class="bank-item"><span>' + nmOf(ll.owner) + '</span><span>' + I.money(ll.outstanding || ll.amount || 0) + '</span>' +
            '<span>' + ((ll.rate || 0) * 100).toFixed(2) + '%</span>' +
            '<span>' + (ll.startDate || '—') + (ll.dueDate ? ' → ' + ll.dueDate : '') + '</span>' +
            '<span>' + t('bankDays') + ' ' + Math.max(0, (ll.due || world.day) - world.day) + '</span></div>';
        }
        h += '</div>';
      } else h += '<div class="bank-empty">' + t('bankNoLoan') + '</div>';
      if (b.loans.length > 5) h += '<button class="btn btn-mini bank-more" data-bv2="mloan">' +
        (bv2Exp.loan ? (I.getLang() === 'zh' ? '收起' : 'Collapse') : (I.getLang() === 'zh' ? '展开其余 ' + (b.loans.length - 5) + ' 条' : 'Show ' + (b.loans.length - 5) + ' more')) + '</button>';
    }
    h += '<div class="co-sec">' + t('bankBorrowSec') + '</div>';
    h += '<div class="bank-act"><input id="bv2Loan" type="number" min="1" step="1" value="50" style="width:90px"> ' + t('bankWan');
    h += '<button class="btn btn-mini" data-bv2="loan">' + t('bankApply') + '</button>';
    h += '<span class="bank-hint">' + t('bankLimit') + ' ' + I.money(Math.max(0, me.equity() * 1.2) + 20000000) + '，' + t('bankTerm') + '</span></div>';
    if (myLoans.length) {
      h += '<div class="bank-list">';
      for (i = 0; i < myLoans.length; i++) {
        var l2 = myLoans[i];
        h += '<div class="bank-item"><span>' + t('bankBorrowSec') + '</span><span>' + I.money(l2.outstanding) + '</span><span>' + (l2.rate * 100).toFixed(2) + '%</span>' +
          '<span>' + t('bankLeft') + ' ' + Math.max(0, l2.due - world.day) + ' ' + t('bankDays') + '</span><span>' + (l2.startDate || '') + '</span>' +
          '<button class="btn btn-mini" data-bv2="repay" data-id="' + l2.id + '">' + t('bankRepay') + '</button></div>';
      }
      h += '</div>';
    }
    h += '<div class="co-sec">' + t('bankRates') + '</div>';
    h += '<div class="bank-chart"><div class="bc-head"><span>' +
      '<i class="lg lg-dep"></i>' + t('bankDepLine') + ' <i class="lg lg-loan"></i>' + t('bankLoanLine') + '</span></div>' +
      '<canvas id="bv2Cv" height="140"></canvas></div>';
    h += '</div></div>';
    p.innerHTML = h;
    p.querySelectorAll('[data-bv2]').forEach(function (el) { el.addEventListener('click', bv2Click); });
    bv2Chart(b);
  }
  function bv2Click(e) {
    var el = e.currentTarget;
    var act = el.getAttribute('data-bv2');
    var b = bv2Bank(), me = world.player;
    if (act === 'close') { bv2Close(); return; }
    if (act === 'pick') { bv2Idx = parseInt(el.getAttribute('data-i'), 10) || 0; bv2Render(); return; }
    if (act === 'new') {
      var nm = prompt(t('bankTitle'), t('bankMine'));
      if (!nm) return;
      var r = world.foundBank({ name: nm, capital: 20000000000 });
      toast(r.ok ? t('bankFoundOk') : (t('bankFoundFail') + '：' + (r.why || '')));
      if (r.ok) { bv2Idx = bv2Banks().length - 1; bv2Render(); }
      return;
    }
    function onBank(fn) {
      var saved = world.bank; world.bank = b;
      try { return fn(); } finally { world.bank = saved; }
    }
    if (act === 'bauto') {
      var _c2 = world._rateCorridor();
      var _ds2 = 0;
      for (var _k2 = 0; _k2 < (b.deposits || []).length; _k2++) _ds2 += b.deposits[_k2].amount || 0;
      var _lq2 = b.cash / Math.max(1, _ds2);
      var _st2 = (b.defaulted || 0) / Math.max(1, b.cash);
      var _rk2 = Math.min(1, Math.max(0, 0.5 - (_lq2 - 0.6) * 0.8 + _st2 * 2));
      var _ps2 = 0.30 + 0.40 * _rk2 + (b.ownerType === 'player' ? 0.05 : 0);
      var _bs2 = _c2.lo + (_c2.hi - _c2.lo) * Math.min(0.95, _ps2);
      var pn = { demand: _c2.lo * 0.55, m3: _bs2 * 0.62, m6: _bs2 * 0.80, y1: _bs2,
                 loan: Math.min(0.12, _bs2 + 0.020 + (b.loanMul || 1) * 0.008) };
      world.__bv2Auto = world.__bv2Auto || {};
      world.__bv2Auto[b.id] = !world.__bv2Auto[b.id];
      if (world.__bv2Auto[b.id]) {
        world.bankSetRate(b.id, 'demand', pn.demand);
        world.bankSetRate(b.id, 'm3', pn.m3);
        world.bankSetRate(b.id, 'm6', pn.m6);
        world.bankSetRate(b.id, 'y1', pn.y1);
        b.loanRate = Math.round(pn.loan * 10000) / 10000;
        toast(I.getLang() === 'zh' ? '已开启自动托管' : 'Auto-pilot on');
      } else toast(I.getLang() === 'zh' ? '已关闭自动托管' : 'Auto-pilot off');
      bv2Render();
      return;
    }
    if (act === 'brloan') {
      var rl = parseFloat((document.getElementById('bv2RLoan') || {}).value) || 0;
      b.loanRate = Math.max(0.005, Math.min(0.12, Math.round(rl) / 100));
      (b.rateHistory = b.rateHistory || []).push({ day: world.day, dep: b.rateY1 || 0, loan: b.loanRate });
      toast(I.getLang() === 'zh' ? '放款利率已调整为 ' + (b.loanRate * 100).toFixed(2) + '%' : 'Loan rate set');
      bv2Render();
      return;
    }
    if (act === 'mdep') { bv2Exp.dep = !bv2Exp.dep; bv2Render(); return; }
    if (act === 'mloan') { bv2Exp.loan = !bv2Exp.loan; bv2Render(); return; }
    if (act === 'brate') {
      var k = el.getAttribute('data-k') || 'y1';
      var inp = document.getElementById('bv2R_' + k);
      var v = inp ? parseFloat(inp.value) : NaN;
      if (!isFinite(v)) { toast(t('bankSetRateFail')); return; }
      var rr = world.bankSetRate(b.id, k, v / 100);
      if (!rr.ok) { toast(t('bankSetRateFail')); return; }
      toast(rr.clamped ? (t('bankSetRateClamp') + ' ' + (rr.rate * 100).toFixed(2) + '%') : t('bankSetRateOk'));
      bv2Render();
      return;
    }
    if (act === 'dep') {
      var amt = Math.round((parseFloat(document.getElementById('bv2Amt').value) || 0) * 1e6);
      var kind = document.getElementById('bv2Kind').value;
      var r1 = onBank(function () { return world.bankDeposit(me, kind, amt); });
      toast(r1.ok ? (t('bankDepOk') + ' ' + I.money(r1.amount)) : (t('bankDepFail') + '：' + (r1.why || '')));
      bv2Render(); return;
    }
    if (act === 'wd') {
      var id = el.getAttribute('data-id');
      var r2 = onBank(function () { return world.bankWithdraw(me, id); });
      if (r2.why === 'early') {
        if (window.confirm(t('bankEarlyConfirm'))) {
          var r2b = onBank(function () { return world.bankWithdraw(me, id, { force: true }); });
          toast(r2b.ok ? (t('bankWdOk') + ' ' + I.money(r2b.back)) : (t('bankFoundFail') + '：' + (r2b.why || '')));
        }
      } else {
        toast(r2.ok ? (t('bankWdOk') + ' ' + I.money(r2.back)) : (t('bankWdFail') + '：' + (r2.why || '')));
      }
      bv2Render(); return;
    }
    if (act === 'loan') {
      var la = Math.round((parseFloat(document.getElementById('bv2Loan').value) || 0) * 1e6);
      var r3 = onBank(function () { return world.bankLoan(me, la); });
      toast(r3.ok ? (t('bankLoanOk') + ' ' + I.money(r3.amount)) : (t('bankLoanFail') + '：' + (r3.why || '')));
      bv2Render(); return;
    }
    if (act === 'repay') {
      var lid = el.getAttribute('data-id');
      var r4 = onBank(function () { return world.bankRepay(me, lid, 1e18); });
      toast(r4.ok ? (t('bankRepayOk') + ' ' + I.money(r4.paid)) : (t('bankRepayFail') + '：' + (r4.why || '')));
      bv2Render(); return;
    }
  }
  function bv2Chart(b) {
    var cv = document.getElementById('bv2Cv');
    if (!cv || !b) return;
    var W = cv.clientWidth || 640, H = cv.clientHeight || 140;
    if (!W || !H) return;
    var dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var depNow = b.rateY1 || 0, loanNow = b.loanRate || (depNow + 0.025);
    var pts = (b.rateHistory || []).slice();
    if (!pts.length) pts = [{ day: world.day - 30, dep: depNow, loan: loanNow }];
    var lastP = pts[pts.length - 1];
    if (lastP.day !== world.day) pts.push({ day: world.day, dep: depNow, loan: loanNow });
    else { lastP.dep = depNow; lastP.loan = loanNow; }
    if (pts.length === 1) pts.unshift({ day: pts[0].day - 30, dep: depNow, loan: loanNow });
    var range = (typeof bankRateRange !== 'undefined' && bankRateRange) ? bankRateRange : 365;
    var vis = pts.filter(function (p) { return p.day >= world.day - range - 1; });
    if (vis.length < 2) vis = pts.slice(-2);
    var dMin = vis[0].day, dMax = Math.max(world.day, vis[vis.length - 1].day);
    var span = Math.max(1, dMax - dMin);
    var lo = 1, hi = 0, i;
    for (i = 0; i < vis.length; i++) {
      lo = Math.min(lo, vis[i].dep || 0, vis[i].loan || 0);
      hi = Math.max(hi, vis[i].dep || 0, vis[i].loan || 0);
    }
    var pad = Math.max(0.004, (hi - lo) * 0.28);
    lo = Math.max(0, lo - pad); hi += pad;
    var PL = 6, PR = 46, PT = 8, PB = 16;
    function px(dd) { return PL + (W - PL - PR) * ((dd - dMin) / span); }
    function py(v) { return PT + (H - PT - PB) * (1 - (v - lo) / Math.max(1e-6, hi - lo)); }
    ctx.font = '10px ui-monospace, Menlo, monospace';
    for (var g = 0; g <= 2; g++) {
      var vv = lo + (hi - lo) * g / 2, yy = py(vv);
      ctx.strokeStyle = 'rgba(255,255,255,.05)';
      ctx.beginPath(); ctx.moveTo(PL, yy); ctx.lineTo(W - PR, yy); ctx.stroke();
      ctx.fillStyle = '#6f7f95';
      ctx.fillText((vv * 100).toFixed(2) + '%', W - PR + 5, yy + 3);
    }
    ctx.fillStyle = '#6f7f95';
    ctx.fillText('D' + dMin, PL, H - 4);
    ctx.fillText('D' + dMax, W - PR - 30, H - 4);
    function line(key, color) {
      ctx.beginPath();
      for (var j = 0; j < vis.length; j++) {
        var x = px(vis[j].day), y = py(vis[j][key] || 0);
        if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke();
      var lp = vis[vis.length - 1];
      ctx.beginPath(); ctx.arc(px(lp.day), py(lp[key] || 0), 2.6, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      ctx.fillText(((lp[key] || 0) * 100).toFixed(2) + '%', Math.max(PL + 2, px(lp.day) - 34), Math.max(10, py(lp[key] || 0) - 7));
    }
    line('dep', '#1fc49a');
    line('loan', '#f5455c');
  }
  // 顶栏「银行」接管：捕获阶段拦下，不再走旧面板
  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('#btnBank')) {
      e.stopPropagation(); e.preventDefault();
      bv2Open();
    }
  }, true);

  function boot() {
    if (booted) return;
    if (/[?&]bankv2=1/.test(location.search)) { setTimeout(function () { bv2Open(); }, 1200); }
    if (/[?&]bvd=1/.test(location.search)) {
      setTimeout(function () {
        bv2Open();
        world.player.cash = 500000000;
        document.getElementById('bv2Amt').value = '100';
        document.querySelector('[data-bv2="dep"]').click();
      }, 1200);
    }
    booted = true;
    // ?debug=1 时把运行时错误写进标题，方便 headless 抓
    if (/[?&]debug=1/.test(location.search)) {
      window.addEventListener('error', function (ev) {
        document.title = 'ERR ' + ev.message + ' @' + (ev.filename || '').split('/').pop() + ':' + ev.lineno;
      });
    }
    loadPrefs();
    // 链接带 ?lang= 时以链接为准（方便截图与分享），并记住这次选择
    (function () {
      var qm = (location.search || '').match(/[?&]lang=(zh|en)/);
      if (qm) { pref.lang = qm[1]; savePrefs(); }
    })();
    I.setLang(pref.lang);
    speed = pref.speed || 1;
    applyStaticLang();
    bind();
    document.querySelectorAll('.lang-btn').forEach(function (x) {
      x.classList.toggle('active', x.dataset.lang === pref.lang);
    });
    document.querySelectorAll('.spd').forEach(function (x) {
      x.classList.toggle('active', parseFloat(x.dataset.speed) === speed);
    });

    // ?play=1 直接开始跑（方便演示 / 截图）；?speed=5 指定初始档位
    var q = location.search;
    var mc = q.match(/[?&]cash=(\d+)/);
    if (mc) pref.startCash = parseInt(mc[1], 10);
    var ms2 = q.match(/[?&]sector=([a-z]+)/);
    if (ms2) { sectorFilter = ms2[1]; viewSector = ms2[1]; }
    var ms = q.match(/[?&]speed=([\d.]+)/);
    if (ms) {
      var v = parseFloat(ms[1]);
      if (v >= 0.5 && v <= 5) {
        speed = v;
        document.querySelectorAll('.spd').forEach(function (x) {
          x.classList.toggle('active', parseFloat(x.dataset.speed) === v);
        });
      }
    }

    renderSplashSlots();
    requestAnimationFrame(frame);

    if (/[?&]play=1/.test(q)) {
      newWorld(20261115);
      if (/[?&]selftest=govclick/.test(q)) {
        setTimeout(function () {
          try {
            if (window.__app && window.__app.setRunning) window.__app.setRunning(false);
            openPanel('coPanel');
            coTab = 'gov'; renderCo();
            var row = document.querySelector('#coBody .hold-row[data-npc]');
            var info = 'rows=' + document.querySelectorAll('#coBody .hold-row').length +
              ' npcRows=' + document.querySelectorAll('#coBody .hold-row[data-npc]').length +
              ' repayBtn=' + (document.getElementById('btnRepay') ? 'y' : 'n') +
              ' debt=' + (world.playerDebt ? world.playerDebt() : -1);
            if (row) {
              var rc = row.getBoundingClientRect();
              var cx = rc.left + 60, cy = rc.top + rc.height / 2;
              row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: cx, clientY: cy, button: 0 }));
              document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: cx, clientY: cy, button: 0 }));
              info += ' | clicked npc=' + row.dataset.npc +
                ' modalOpen=' + document.getElementById('profileModal').classList.contains('open') +
                ' z=' + getComputedStyle(document.getElementById('profileModal')).zIndex;
            } else info += ' | no npc row';
            var ov = document.createElement('div');
            ov.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#0b1015;color:#8ef;font:12px monospace;padding:8px;white-space:pre';
            ov.textContent = 'GOVTEST ' + info;
            document.body.appendChild(ov);
          } catch (e) { document.title = 'ERR ' + e.message; }
        }, 2600);
      }
      if (/[?&]selftest=found/.test(q)) {
        setTimeout(function () {
          var ov = document.createElement('div');
          ov.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#0b1015;color:#8ef;font:12px monospace;padding:8px;white-space:pre';
          var lines = [];
          function P(s) { lines.push(s); ov.textContent = lines.join(String.fromCharCode(10)); }
          document.body.appendChild(ov);
          P('FOUNDTEST start');
          try { if (window.__app && window.__app.setRunning) { window.__app.setRunning(false); P('paused'); } else P('pause skip'); } catch (e1) { P('pause ERR ' + e1.message); }
          try { openPanel('coPanel'); P('panel opened'); } catch (e2) { P('open ERR ' + e2.message); }
          try {
            var chips = document.querySelectorAll('#coSecPick .sec-chip');
            P('chips=' + chips.length);
            if (chips.length) chips[0].click();
            P('chip clicked');
          } catch (e3) { P('chip ERR ' + e3.message); }
          try {
            var btn = document.getElementById('btnFoundCo');
            P('btn=' + (btn ? ('disabled=' + btn.disabled) : 'null') + ' slider=' + ((document.getElementById('coCap') || {}).value || '?'));
            if (btn) btn.click();
            P('btn clicked');
          } catch (e4) { P('btn ERR ' + e4.message); }
          setTimeout(function () {
            P('co=' + (world && world.co ? 'y' : 'n'));
            if (world && world.co) P('capital=' + Math.round(world.co.capital / 1e6) + '万 stock=' + (world.byId.get(world.co.stockId) || {}).zh);
            P('toast=' + ((document.querySelector('.toast') || {}).textContent || '-'));
          }, 600);
        }, 2600);
      }
      if (/[?&]selftest=idx/.test(q)) {
        setTimeout(function () {
          try {
            var cell = document.querySelector('#sectorGrid .sector-cell');
            if (cell) cell.click();
            window.__idxSelftest = 'cell=' + (cell ? 'y' : 'n') + ' view=' + String(viewSector) +
              ' cls=' + document.querySelector('.col-mid').className +
              ' book=' + (getComputedStyle(document.querySelector('.book-box')).display) +
              ' ticket=' + (getComputedStyle(document.querySelector('.ticket')).display);
          } catch (e) { window.__idxSelftest = 'ERR ' + e.message; }
        }, 1800);
      }
      enterGame(true);
      running = true;
      if (/[?&]selftest=click/.test(q)) {
        setTimeout(function () {
          var row = document.querySelector('#top1List .lead-row');
          var nm = '';
          if (row) { row.click(); nm = ($('profileBody').querySelector('h2') || {}).textContent || ''; }
          var open = $('profileModal').classList.contains('open');
          var stockLink = document.querySelector('.prof-hold');
          var before = selected.id;
          if (stockLink) stockLink.click();
          document.title = 'CLICK row=' + (row ? 'y' : 'n') + ' modal=' + (open ? 'open' : 'closed') +
            ' name=' + nm + ' stockJump=' + (selected.id !== before ? 'y' : 'n');
        }, 1500);
      }
    } else if (/[?&](breakt|shark|earntest|newstest|selftest|modaltest|bankv2|bvd|demo|panel|acqtest|laytest|hiretest|rich|sector|watchall|tiptest|roetest|fundbottom)=/.test(q)) {
      setTimeout(function () {
        newWorld(20261115);
        running = false;
        renderAll();
      }, 30);
    }
    // ?breakt=1 直接造一条自选股一级新闻，验证快讯弹窗
    if (/[?&]breakt=1/.test(q)) {
      setTimeout(function () {
        var st = world.stocks[3];
        watch[st.id] = 1;
        world.news.push({
          zh: st.zh + '核心技术研发取得突破。实验室数据超出预期，同行开始加班加点追赶。',
          en: st.en + ' announces a core technology breakthrough. Lab results beat expectations.',
          kind: 'good', tier: 1, stockId: st.id, tick: world.tick + 1, date: world.dateStr || ''
        });
        lastBreakTick = 0;
        checkBreakingNews();
      }, 2500);
    }
    // ?shark=1 立刻造一个外资机构，便于截图
    if (/[?&]shark=1/.test(q)) {
      setTimeout(function () {
        world.pools.foreign += world._totalMoney() * 0.05;
        world._spawnShark();
        world.shark.day0 = world.day - 20;
        for (var i = 0; i < 24 * 22; i++) world.step();
        viewFundId = world.shark ? world.shark.id : null;
        openPanel('fundPanel');
        renderFund();
        var pb = document.getElementById('fundPanel').querySelector('.panel-card');
        if (pb) pb.scrollTop = 260;
      }, 2200);
    }
    // ?earntest=1 造一条持股公司财报并弹出
    if (/[?&]earntest=1/.test(q)) {
      setTimeout(function () {
        try {
        var st = world.stocks[2];
        world.investOrBuy = null;
        world.player.cash -= 0;
        var o = world.playerOrder(st.id, 'buy', Math.round(st.price * 1.2), 100, 'limit');
        world.step();
        if (!world.finReports) world.finReports = [];
        lastFinLen = world.finReports.length;
        world.finReports.push({
          stockId: st.id, day: world.day, period: 'Y', profit: 12345678900,
          eps: 0.42, yoy: 0.187, zh: st.zh, en: st.en
        });
        checkEarnReports();
        var dbg = document.createElement('div');
        dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
        var pp2 = world.player.positions.get(st.id);
        dbg.textContent = 'EARN report=' + world.finReports.length + ' stock=' + st.id + ' qty=' + (pp2 ? pp2.qty : 0) +
          ' last=' + lastFinLen + ' hidden=' + $('earnNews').classList.contains('hidden') +
          ' nodes=' + $('earnNews').children.length;
        document.body.appendChild(dbg);
        } catch (e) {
          var eb = document.createElement('div');
          eb.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#300;color:#f88;font:12px monospace;padding:3px 8px';
          eb.textContent = 'EARNTEST ERR ' + e.message;
          document.body.appendChild(eb);
        }
      }, 2600);
    }

    // ?modaltest=1 打开富豪榜第一名的档案，验证弹窗可见性
    if (/[?&]modaltest=1/.test(q)) {
      setTimeout(function () {
        var top = world.topList && world.topList[0];
        if (top) showProfile(top.agent ? top.agent.id : top.id);
      }, 2600);
    }

    // ?newstest=1 选中"三级新闻最多的那只票"并切到新闻页签，用于验收梗化文案
    if (/[?&]newstest=1/.test(q)) {
      setTimeout(function () {
        var cnt = {}, best = null, bk = null, i2, j2;
        for (i2 = 0; i2 < world.news.length; i2++) {
          var nn = world.news[i2];
          if (nn.tier !== 3 || !nn.stockId) continue;
          cnt[nn.stockId] = (cnt[nn.stockId] || 0) + 1;
        }
        for (bk in cnt) if (!best || cnt[bk] > cnt[best]) best = bk;
        var sid = best || (world.stocks[0] && world.stocks[0].id);
        if (sid) {
          selectStock(sid);
          detailTab = 'news';
          var tb = document.querySelector('#detailTabs .tab[data-tab="news"]');
          if (tb) {
            var all = document.querySelectorAll('#detailTabs .tab');
            for (j2 = 0; j2 < all.length; j2++) all[j2].classList.toggle('active', all[j2] === tb);
          }
          renderDetail();
        }
      }, 2200);
    }
    // ?selftest=click2 逐个验证：榜单人名 / 新闻企业名 / 股东行 / 悬停解释
    if (/[?&]selftest=click2/.test(q)) {
      setTimeout(function () {
        var log = [];
        try {
        function modalOpen() { return $('profileModal').classList.contains('open'); }
        // 榜单人名
        (function () {
          var row = document.querySelector('#top1List .lead-row');
          if (!row) { log.push('rank=miss'); return; }
          row.click();
          log.push('rank=' + (modalOpen() ? 'modal' : 'none'));
          if (modalOpen()) closePanel('profileModal');
        })();
        // 行情列表 → 个股
        (function () {
          var row = document.querySelector('#stockList .row');
          if (!row) { log.push('list=miss'); return; }
          var before = selected && selected.id;
          row.click();
          log.push('list=' + (selected && selected.id !== before ? 'jump' : 'none'));
        })();
        // 股东行
        (function () {
          detailTab = 'holders'; renderDetail();
          var row = document.querySelector('#detailBody .hold-row');
          if (!row) { log.push('holder=miss'); return; }
          var kind = row.dataset.fund ? 'fund' : (row.dataset.npc ? 'npc' : 'none');
          row.click();
          var ok = modalOpen() || $('fundPanel').classList.contains('open') || $('ctrlPanel').classList.contains('open');
          log.push('holder=' + kind + (ok ? ':ok' : ':dead'));
          closePanel('profileModal'); closePanel('fundPanel'); closePanel('ctrlPanel');
        })();
        // 新闻里的企业名
        (function () {
          
          var links = document.querySelectorAll('#newsList .st-link');
          if (!links.length) { log.push('newsLink=miss'); return; }
          var l = links[0], before = selected && selected.id;
          l.click();
          log.push('newsLink=' + (selected && selected.id !== before ? 'jump' : 'none'));
        })();
        // 名词手册：搜 ROE 应该能命中
        (function () {
          openPanel('glossaryPanel');
          $('glossQ').value = 'ROE';
          renderGlossary('ROE');
          var n = document.querySelectorAll('#glossBody .gloss-item').length;
          log.push('glossary=' + (n > 0 ? 'ok' : 'empty'));
          closePanel('glossaryPanel');
        })();
        document.title = 'CLICK2 ' + log.join(' ');
        var dbg = document.createElement('div');
        dbg.id = 'selftestOut';
        dbg.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px/1.5 monospace;padding:4px 8px';
        dbg.textContent = 'CLICK2 ' + log.join(' | ');
        document.body.appendChild(dbg);
      } catch (err) {
        var dbg2 = document.createElement('div');
        dbg2.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#000;color:#f55;font:12px/1.5 monospace;padding:4px 8px';
        dbg2.textContent = 'CLICK2 ERR ' + err.message;
        document.body.appendChild(dbg2);
      }
      }, 2600);
    }
    // ?rich=1 给玩家一笔钱（用于验收创建公司界面）
    if (/[?&]rich=1/.test(q)) {
      setTimeout(function () {
        world.player.cash = 30000000000;
        if (/[?&]panel=co/.test(q)) { openPanel('coPanel'); renderCo(); }
      }, 1200);
    }
    // ?selftest=click4 验证"按住鼠标时 DOM 不重建"（这是点击丢失的根因）
    if (/[?&]selftest=click4/.test(q)) {
      setTimeout(function () {
        var log = [];
        try {
        var r0 = document.querySelector('#top1List .lead-row');
        if (r0) {
          r0.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          var before = $('top1List').innerHTML + '||' + $('detailBody').innerHTML;
          for (var k = 0; k < 6; k++) renderAll();
          var after = $('top1List').innerHTML + '||' + $('detailBody').innerHTML;
          log.push('hold=' + (before === after ? 'frozen' : 'churn'));
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
          var clock0 = $('clockTime') ? $('clockTime').textContent : '';
          world.step(); renderAll();
          var clock1 = $('clockTime') ? $('clockTime').textContent : '';
          log.push('resume=' + (clock0 !== clock1 ? 'live' : 'stuck'));
        } else log.push('row=miss');
        // 真正的 click 是否还能命中（合成点击走同一条委托）
        var r1 = document.querySelector('#top1List .lead-row');
        if (r1) { r1.click(); log.push('click=' + (document.getElementById('profileModal').classList.contains('open') ? 'modal' : 'none')); }
        var dbg = document.createElement('div');
        dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
        dbg.textContent = 'CLICK4 ' + log.join(' | ');
        document.body.appendChild(dbg);
        } catch (e) {
          var eb = document.createElement('div');
          eb.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#400;color:#f99;font:12px monospace;padding:3px 8px';
          eb.textContent = 'CLICK4 ERR ' + e.message;
          document.body.appendChild(eb);
        }
      }, 3000);
    }
    // ?selftest=click5 真实点击榜单人名 / 股东人名，验证是否打开档案
    if (/[?&]selftest=click5/.test(q)) {
      setTimeout(function () {
        var log = [];
        function isOpen() { return document.getElementById('profileModal').classList.contains('open'); }
        var row = document.querySelector('#top1List .lead-row .lead-name');
        if (row) { row.click(); log.push('rank=' + (isOpen() ? 'ok' : 'fail')); } else log.push('rank=norow');
        if (isOpen()) closePanel('profileModal');
        detailTab = 'holders'; renderDetail();
        var hn = document.querySelector('#detailBody .hold-name') || document.querySelector('#detailBody .hold-row span');
        if (hn) { hn.click(); log.push('holder=' + (isOpen() ? 'ok' : 'fail')); } else log.push('holder=norow');
        var dbg = document.createElement('div');
        dbg.style.cssText='position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
        dbg.textContent = 'CLICK5 ' + log.join(' | ');
        document.body.appendChild(dbg);
      }, 3000);
    }
    // ?selftest=fund2 基金申购→赎回 + 持仓股一级新闻弹窗
    if (/[?&]selftest=fund2/.test(q)) {
      setTimeout(function () {
        var log = [];
        openPanel('fundPanel');
        var items = document.querySelectorAll('#fundBody .fund-item');
        if (items.length > 1) items[1].click();
        setTimeout(function () {
          log.push('view=' + (viewFundId ? 'set' : 'none'));
          var cash0 = world.player.cash;
          var bb = document.getElementById('btnBuyFund');
          if (bb) bb.click(); else log.push('noBuyBtn');
          setTimeout(function () {
            var f = world.fundById(viewFundId);
            var u1 = f ? Math.round(f.myUnits(world.player)) : -1;
            log.push('units=' + u1);
            var rb = document.getElementById('btnRedeemAll');
            log.push('btn=' + (rb ? 'yes' : 'no'));
            if (rb) rb.click();
            setTimeout(function () {
              var u2 = f ? Math.round(f.myUnits(world.player)) : -1;
              log.push('after=' + u2);
              log.push('cash=' + (world.player.cash >= cash0 ? 'back' : 'less'));
              // 快讯：持仓股一级新闻
              var s = world.stocks[3];
              world.player.positions.set(s.id, { id: s.id, qty: 100, cost: s.price });
              world.news.push({ zh: s.zh + '突发重大利好，订单排到明年。', en: s.en + ' lands a huge order.', kind: 'good', tier: 1, stockId: s.id, tick: world.tick + 1, date: '2026-07-01' });
              lastBreakTick = 0;
              checkBreakingNews();
              var bn = document.getElementById('breakNews');
              log.push('break=' + (bn && bn.classList.contains('show') ? 'shown' : 'hidden'));
              var dbg = document.createElement('div');
              dbg.style.cssText='position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
              dbg.textContent = 'FUND2 ' + log.join(' | ');
              document.body.appendChild(dbg);
            }, 700);
          }, 700);
        }, 500);
      }, 3000);
    }
    // ?selftest=click6 用 pointer 事件连点 6 个不同人名，验证不会偶发失效
    if (/[?&]selftest=click6/.test(q)) {
      setTimeout(function () {
        var log = [];
        function tap(el) {
          var b = el.getBoundingClientRect();
          var x = Math.round(b.left + b.width / 2), y = Math.round(b.top + b.height / 2);
          var opt = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true };
          el.dispatchEvent(new PointerEvent('pointerdown', opt));
          el.dispatchEvent(new PointerEvent('pointerup', opt));
        }
        var rows = document.querySelectorAll('#top1List .lead-row');
        var ok = 0, fail = 0;
        for (var i = 0; i < rows.length && i < 6; i++) {
          document.getElementById('profileModal').classList.remove('open');
          tap(rows[i]);
          if (document.getElementById('profileModal').classList.contains('open')) ok++; else fail++;
        }
        log.push('ok=' + ok, 'fail=' + fail);
        document.getElementById('profileModal').classList.remove('open');
        var hn = document.querySelector('#detailBody .hold-row .hold-name');
        if (!hn) {
          var th = document.querySelector('#detailTabs .tab[data-tab="holders"]');
          if (th) th.click();
          hn = document.querySelector('#detailBody .hold-row .hold-name');
        }
        if (hn) { tap(hn); log.push('holder=' + (document.getElementById('profileModal').classList.contains('open') ? 'ok' : 'fail')); }
        else log.push('holder=norow');
        var dbg = document.createElement('div');
        dbg.style.cssText='position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
        dbg.textContent = 'CLICK6 ' + log.join(' | ');
        document.body.appendChild(dbg);
      }, 3200);
    }
    // ?selftest=modal2 复现"股东人名 → 档案 → 点持仓进个股 → 再点股东人名失效"：
    // 关键在 closePanel 会把 hidden 加回去，showProfile 必须能重新打开
    if (/[?&]selftest=modal2/.test(q)) {
      setTimeout(function () {
        var log = [], modal = document.getElementById('profileModal');
        function visible() { var cs = getComputedStyle(modal); return cs.display !== 'none' && cs.visibility !== 'hidden' && modal.getBoundingClientRect().height > 0; }
        var ids = [];
        for (var i = 0; i < world.npcs.length && ids.length < 2; i++) if (world.npcs[i].named) ids.push(world.npcs[i].id);
        showProfile(ids[0]);
        log.push('first=' + (visible() ? 'ok' : 'fail'));
        closePanel('profileModal');            // 模拟点持仓跳个股时的那一步
        log.push('afterClose=' + (visible() ? 'VISIBLE(bug)' : 'hidden'));
        showProfile(ids[1]);                    // 第二次打开：修复前这里会一直 hidden
        log.push('second=' + (visible() ? 'ok' : 'fail'));
        var dbg = document.createElement('div');
        dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
        dbg.textContent = 'MODAL2 ' + log.join(' | ');
        document.body.appendChild(dbg);
      }, 3200);
    }

    // ?selftest=newsc 在资讯中心点第 3 条新闻，看详情是否切换
    if (/[?&]selftest=newsc/.test(q)) {
      setTimeout(function () {
        var log = [];
        nmOpen();
        nmTab = 'all'; window.__nmTab = 'all'; nmRender();
        var items = document.querySelectorAll('#nmList .nm-item');
        log.push('items=' + items.length);
        if (items.length >= 3) {
          var before = (document.querySelector('#nmDetail .nd-title') || {}).textContent || '';
          items[2].click();
          var after = (document.querySelector('#nmDetail .nd-title') || {}).textContent || '';
          log.push('clicked3=' + (after && after !== before ? 'changed' : 'SAME'));
          log.push('selCount=' + document.querySelectorAll('#nmList .nm-item.sel').length);
          log.push('selIdx=' + Array.prototype.indexOf.call(document.querySelectorAll('#nmList .nm-item'), document.querySelector('#nmList .nm-item.sel')));
        }
        var dbg = document.createElement('div');
        dbg.id = 'newsOut';
        dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:99999;background:#000;color:#0f0;font:13px monospace;padding:4px 10px';
        dbg.textContent = 'NEWSC ' + log.join(' | ');
        document.body.appendChild(dbg);
        document.title = dbg.textContent;
      }, 2600);
    }
    // ?selftest=auto 点一次「开启自动托管」，验证真的被点中并改了利率
    if (/[?&]selftest=auto/.test(q)) {
      setTimeout(function () {
        var log = [];
        world.player.cash = 1200000000000;
        var rb = world.foundBank({ name: '星海银行', capital: 20000000000 });
        log.push('found=' + (rb.ok ? rb.ok : rb.why));
        if (typeof bv2Idx !== 'undefined') bv2Idx = (world.banks || []).length - 1;
        bv2Open();
        var b0 = world.banks[bv2Idx];
        var r0 = b0.rateY1, l0 = b0.loanRate;
        var btn = document.querySelector('[data-bv2="bauto"]');
        log.push('btn=' + (btn ? 'yes' : 'no'));
        if (btn) btn.click();
        setTimeout(function () {
          var on = world.__bv2Auto && world.__bv2Auto[b0.id];
          log.push('auto=' + (on ? 'ON' : 'OFF'));
          log.push('y1 ' + (r0 * 100).toFixed(2) + '->' + (b0.rateY1 * 100).toFixed(2));
          log.push('loan ' + (l0 * 100).toFixed(2) + '->' + (b0.loanRate * 100).toFixed(2));
          var rows = document.querySelectorAll('.plan-table .pt-row').length;
          log.push('planRows=' + rows);
          document.title = 'AUTO ' + log.join(' | ');
          var dbg = document.createElement('div');
          dbg.id = 'autoOut';
          dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:99999;background:#000;color:#0f0;font:13px monospace;padding:4px 10px';
          dbg.textContent = document.title;
          document.body.appendChild(dbg);
        }, 900);
      }, 2500);
    }
    // ?selftest=bank3 存一笔活期，快进 10 天，验证利息在面板里会涨
    if (/[?&]selftest=bank3/.test(q)) {
      setTimeout(function () {
        var log = [];
        bv2Open();
        var r = (function () { var sv = world.bank; world.bank = world.banks[0]; try { return world.bankDeposit(world.player, 'demand', 100000000); } finally { world.bank = sv; } })();
        log.push('dep=' + (r && r.ok ? 'ok' : 'fail'));
        bv2Render();
        function intTxt() { var e = document.querySelector('#bankV2 .flow.up'); return e ? e.textContent.trim() : 'none'; }
        var t0 = intTxt();
        for (var d0 = 0; d0 < 10 * 24; d0++) world.step();
        renderAll();
        var t1 = intTxt();
        log.push('t0=' + t0.replace(/[^0-9+]/g, ''), 't1=' + t1.replace(/[^0-9+]/g, ''));
        log.push('grew=' + (parseInt(t1.replace(/[^0-9]/g, ''), 10) > parseInt(t0.replace(/[^0-9]/g, ''), 10) ? 'Y' : 'N'));
        var dbg = document.createElement('div');
        dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
        dbg.textContent = 'BANK3 ' + log.join(' | ');
        document.body.appendChild(dbg);
        document.title = 'BANK3 ' + log.join(' | ');
      }, 3000);
    }

    // ?selftest=bank 直接打开银行面板并存一笔，验证链路
    if (/[?&]selftest=bank/.test(q)) {
      setTimeout(function () {
        openPanel('bankPanel');
        world.bankDeposit(world.player, 'm6', 20000000);
        if (typeof bv2Open === 'function') bv2Open();
      }, 2200);
    }
    // ?selftest=pbank 建一家玩家银行并存贷，验证多银行链路
    if (/[?&]selftest=feed/.test(q)) setTimeout(function () {
    var log = [];
    try {
      nmOpen(); nmTab = 'feed'; window.__nmTab = 'feed'; nmRender();
      var p = document.querySelector('#nmList .fd-post');
      log.push('post=' + (p ? 'y' : 'n'));
      if (p) p.click();
      log.push('sel=' + (window.Forum ? String(Forum.sel) : 'noForum'));
      log.push('detail=' + (document.querySelector('#nmList .fdm-top') ? 'y' : 'n'));
      log.push('floors=' + document.querySelectorAll('#nmList .fl').length);
      var more = document.querySelector('#nmList [data-f-kids]');
      log.push('kidsBtn=' + (more ? 'y' : 'n'));
      if (more) { more.click(); log.push('kids=' + document.querySelectorAll('#nmList .kid').length); }
      log.push('hideBtn=' + (document.querySelector('#nmList [data-f-hidecom]') ? 'y' : 'n'));
      var sBtn = document.querySelector('#nmList [data-f-sort="asc"]');
      log.push('sortAsc=' + (sBtn ? 'y' : 'n'));
      if (sBtn) { sBtn.click(); log.push('sortNow=' + window.Forum.sort); }
      var opBtn = document.querySelector('#nmList [data-f-op]');
      if (opBtn) { opBtn.click(); log.push('onlyOp=' + window.Forum.onlyOp); }
      var rBtn = document.querySelector('#nmList [data-f-rto]');
      if (rBtn) { rBtn.click(); log.push('replyTo=' + window.Forum.replyTo); }
      log.push('newBtn=' + (document.querySelector('#nmList [data-f-new]') ? 'y' : 'n'));
      var snd = document.querySelector('#nmList [data-f-send]');
      log.push('sendLabel=' + (snd ? snd.textContent : 'none'));
      log.push('err=' + (window.__ferr || 'none'));
      log.push('err2=' + (window.__ferr2 || 'none'));
      log.push('hasFopen=' + (document.querySelector('#nmList [data-f-open]') ? 'y' : 'n'));
      log.push('F=' + (window.Forum ? 'y' : 'n') + ' ready=' + (window.Forum && window.Forum.ready ? 'y' : 'n'));
      log.push('nmListCount=' + document.querySelectorAll('#nmList').length +
        ' posts=' + document.querySelectorAll('.fd-post').length +
        ' fOpenAll=' + document.querySelectorAll('[data-f-open]').length +
        ' inList=' + document.querySelectorAll('#nmList .fd-post').length +
        ' cls=' + (document.getElementById('nmList') || {}).className);
      log.push('postAttr=' + (document.querySelector('.fd-post') || {getAttribute:function(){return '?'}}).getAttribute('data-f-open') +
        ' feedAttr=' + (document.querySelector('.fd-post') || {getAttribute:function(){return '?'}}).getAttribute('data-feed-open'));
      try { var _h = nmFeedHtml(); log.push('hLen=' + _h.length + ' hHead=' + _h.slice(0, 40)); } catch (e) { log.push('hErr=' + e.message); }
      var dv = document.createElement('div');
      dv.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99999;background:#000;color:#0f0;font:12px/1.5 monospace;padding:8px 10px;white-space:pre;border:1px solid #0f0';
      dv.textContent = 'FEEDTEST\n' + log.join('\n');
      document.body.appendChild(dv);
      document.title = 'FEEDTEST ' + log.join(' | ');
    } catch (e) { document.title = 'FEEDTEST ERR ' + e.message; }
  }, 3400);
  if (/[?&]news=/.test(q)) { setTimeout(function () { nmOpen(); if (/[?&]news=feed/.test(q)) { nmTab = 'feed'; nmRender(); } }, 2600); }
    if (/[?&]bvi=1/.test(q)) { setTimeout(function () { bv2Idx = 1; if (!$('bankV2') || $('bankV2').classList.contains('hidden')) bv2Open(); else bv2Render(); }, 1200); }
    if (/[?&]selftest=pbank/.test(q)) {
      setTimeout(function () {
        world.player.cash = 1200000000000;
        var rb = world.foundBank({ name: '星海银行', capital: 20000000000 });
        var log = ['found=' + (rb.ok ? rb.bankId : rb.why)];
        if (rb.ok) {
          bankView = rb.bankId;
          if (typeof bv2Idx !== 'undefined') { bv2Idx = (world.banks || []).length - 1; if (typeof bv2Open === 'function') bv2Open(); }
          world.bankSetRate(rb.bankId, 'y1', 0.05);
          var co = world.stocks[5];
          log.push('lend=' + (co ? co.zh : 'none'));
          if (co) {
            var rl = world.playerBankLend(rb.bankId, co.id, 5000000000, 365, 0.06);
            log.push('lendOk=' + (rl.ok ? 'y' : rl.why));
          }
        }
        openPanel('bankPanel');
        renderBank();
        var dbg = document.createElement('div');
        dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
        dbg.textContent = 'PBANK ' + log.join(' | ');
        document.body.appendChild(dbg);
      }, 2500);
    }
    // ?selftest=bond 建债券型银行并发一笔债，验证债券链路
    if (/[?&]selftest=bond/.test(q)) {
      setTimeout(function () {
        world.player.cash = 60000000000;
        var rb2 = world.foundBank({ name: '星海银行', capital: 20000000000, focus: 'bond' });
        var log = ['found=' + (rb2.ok ? 'ok' : rb2.why)];
        if (rb2.ok) {
          bankView = rb2.bankId;
          var rbd2 = world.bankIssueBond(rb2.bankId, 20000000000, 0.055, 365);
          log.push('bond=' + (rbd2.ok ? 'ok' : rbd2.why));
          world.bankSetRate(rb2.bankId, 'y1', (world.corridor.lo + world.corridor.hi) / 2);
        }
        openPanel('bankPanel');
        renderBank();
        var dbg = document.createElement('div');
        dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
        dbg.textContent = 'BOND ' + log.join(' | ');
        document.body.appendChild(dbg);
      }, 2500);
    }
    // ?selftest=bank2 存一笔定期、借一笔钱、快进 70 天，检查记录与利率图
    if (/[?&]selftest=bank2/.test(q)) {
      setTimeout(function () {
        var w2 = world, p2 = w2.player;
        p2.cash = Math.max(p2.cash, 3000000000);
        w2.bankDeposit(p2, 'y1', 100000000);
        w2.bankDeposit(p2, 'm3', 30000000);
        w2.bankLoan(p2, 50000000);
        for (var d2 = 0; d2 < 70 * 24; d2++) w2.step();
        bankView = w2.banks[0].id;
        openPanel('bankPanel');
        renderBank();
        var dbg = document.createElement('div');
        dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
        dbg.textContent = 'BANK2 day=' + w2.day + ' hist=' + (w2.banks[0].rateHistory || []).length +
          ' dep=' + w2.banks[0].deposits.length + ' loan=' + w2.banks[0].loans.length;
        document.body.appendChild(dbg);
      }, 2000);
    }
    // ?selftest=dep 点一次「存入」，把结果写进标题
    if (/[?&]selftest=dep/.test(q)) {
      setTimeout(function () {
        try {
          var out = [];
          world.player.cash = 500000000;
          bankView = world.banks[0].id;
          openPanel('bankPanel');
          renderBank();
          var inp = document.getElementById('bankAmt');
          out.push('inp=' + (inp ? inp.value : 'null'));
          var btn = document.querySelector('[data-act="bdep"]');
          out.push('btn=' + (btn ? 'y' : 'n'));
          if (btn) {
            if (inp) inp.value = '100';
            document.querySelector('[data-act="bdep"]').click();
          }
          out.push('dep=' + (world.bank.deposits.length));
          var box = document.getElementById('bankBody');
          out.push('amt=' + ((document.getElementById('bankAmt') || {}).value));
          document.title = 'DEP ' + out.join(' | ');
          var dbg = document.createElement('div');
          dbg.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#000;color:#0f0;font:12px monospace;padding:3px 8px';
          dbg.textContent = document.title;
          document.body.appendChild(dbg);
        } catch (err) {
          var e2 = document.createElement('div');
          e2.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;background:#300;color:#f88;font:12px monospace;padding:3px 8px';
          e2.textContent = 'DEP ERR ' + err.message + ' @' + (err.stack || '').split('\n')[1];
          document.body.appendChild(e2);
        }
      }, 2500);
    }
    // ?banknew=1 直接打开「成立银行」界面
    if (/[?&]banknew=1/.test(q)) {
      setTimeout(function () {
        world.player.cash = 300000000000;
        bankView = 'new';
        openPanel('bankPanel');
        if (typeof bv2Open === 'function') bv2Open();
      }, 2200);
    }
    // ?watchall=1 把所有股票加进自选（测快讯弹窗）
    if (/[?&]watchall=1/.test(q)) {
      setTimeout(function () {
        world.stocks.forEach(function (st) { watch[st.id] = 1; });
      }, 200);
    }
    // ?panel=settings|save|fund &tab=holders 供调试/截图直接打开某个面板
    var pp = q.match(/[?&]panel=(\w+)/);
    if (pp) {
      var id = pp[1] + 'Panel';
      if ($(id)) setTimeout(function () {
        if (id === 'glossaryPanel') openGlossary('');
        else openPanel(id);
        renderAll();
        // ?fundbottom=1：滚到面板底部，便于截图验收定投与季报
        if (/[?&]fundbottom=1/.test(q)) {
          setTimeout(function () {
            var pb = $(id).querySelector('.panel-card') || $(id).querySelector('.panel-body');
            if (pb) pb.scrollTop = pb.scrollHeight;
          }, 1200);
        }
      }, 60);
    }
    // ?selftest=1：用真实点击走一遍下单流程，把结果写进 document.title（供 headless 检查）
    if (/[?&]selftest=save/.test(q)) {
      setTimeout(async function () {
        var log = [];
        try {
          for (var i = 0; i < 24 * 3; i++) stepOnce();
          var d0 = world.day, px0 = world.stocks[0].price, m0 = world._totalMoney();
          var t0 = Date.now();
          var ok = await writeSlot(1);
          log.push('write=' + ok + ' ' + (Date.now() - t0) + 'ms');
          var meta = readSlotMeta(1);
          log.push('meta=' + (meta ? meta.date + '/' + meta.day + '/' + (meta.bytes / 1048576).toFixed(2) + 'MB' : 'none'));
          await loadSlot(1);
          log.push('day=' + world.day + '(exp ' + d0 + ')');
          log.push('px=' + world.stocks[0].price + '(exp ' + px0 + ')');
          log.push('Mdiff=' + (world._totalMoney() - m0));
        } catch (e) { log.push('ERR ' + e.message); }
        document.title = 'SAVETEST ' + log.join(' | ');
      }, 600);
    }

    if (/[?&]selftest=1/.test(q)) {
      setTimeout(function () {
        var log = [];
        try {
          var s = world.stocks.filter(function (x) { return !x.removed && x.book.bestAsk(); })[0];
          selectStock(s.id);
          log.push('sel=' + s.code + ' px=' + $('inpPrice').value + ' qty=' + $('inpQty').value);
          var before = (world.player.orders || []).length;
          $('btnSubmit').click();
          var after = (world.player.orders || []).length;
          log.push('orders ' + before + '->' + after);
          log.push('toast=' + ($('toast') ? $('toast').textContent : 'NA'));
          for (var i = 0; i < 3; i++) stepOnce();
          log.push('pos=' + world.player.pos(s));
          log.push('cash=' + Math.round(world.player.cash / 1e4) + 'w');
        } catch (e) { log.push('ERR ' + e.message); }
        document.title = 'SELFTEST ' + log.join(' | ');
      }, 600);
    }

    // ?selftest=inject：真实点击「追加投资」，结果同时写 title 与 toast（截图可见）
    if (/[?&]selftest=inject/.test(q)) {
      setTimeout(function () {
        var msg = '';
        try {
          if (!world.co) { msg = 'INJ noco'; }
          else {
            openPanel('coPanel'); coTab = 'ops'; renderCo();
            var inp = $('coInjectAmt'), btn = document.querySelector('[data-act="inject"]');
            var cap0 = world.co.capital;
            if (!inp || !btn) msg = 'INJ missing inp=' + !!inp + ' btn=' + !!btn;
            else {
              inp.value = '500';
              btn.click();
              msg = 'INJ ' + (world.co.capital > cap0 ? 'ok' : 'nochange') +
                ' ' + Math.round(cap0 / 1e6) + 'w->' + Math.round((world.co ? world.co.capital : 0) / 1e6) + 'w' +
                ' pct=' + ((world.player.pos(world.byId.get(world.co.stockId)) || 0) / world.byId.get(world.co.stockId).shares * 100).toFixed(1) + '%';
            }
          }
        } catch (e) { msg = 'INJ ERR ' + e.message; }
        document.title = msg;
        toast(msg);
      }, 800);
    }

    // ?selftest=co：把现金设成正好 1 亿，走真实点击成立公司，结果写进 title
    if (/[?&]selftest=co/.test(q)) {
      setTimeout(function () {
        var log = [];
        try {
          world.player.cash = 10000000000;
          openPanel('coPanel');
          renderCo();
          log.push('capMax=' + $('coCap').max + ' cap=' + $('coCap').value);
          var chip = document.querySelector('.sec-chip');
          if (chip) chip.click();
          $('btnFoundCo').click();
          log.push('co=' + (world.co ? ('ok ' + world.co.name + ' ' + Math.round(world.co.capital / 1e6) + 'w') : 'FAILED'));
          if (world.co) {
            closePanel('coPanel');
            selectStock(world.co.stockId);
            detailTab = 'holders';
            renderDetail();
            log.push('holders=' + world.holdersOf(world.byId.get(world.co.stockId)).length);
            $('btnLimitUp'); log.push('luBtn=' + ($('btnLimitUp') ? 'yes' : 'no'));
          }
        } catch (e) { log.push('ERR ' + e.message); }
        document.title = 'COTEST ' + log.join(' | ');
      }, 600);
    }

    // ?demo=pos：买三只票（其中一只卖到剩零股），用来验收持仓的成本/浮盈显示
    if (/[?&]demo=pos/.test(q)) {
      setTimeout(function () {
        var picks = world.stocks.filter(function (x) { return !x.removed && x.book.bestAsk(); }).slice(0, 3);
        for (var k = 0; k < picks.length; k++) {
          var pk = picks[k];
          world.playerOrder(pk.id, 'buy', Math.round(pk.book.bestAsk() * 1.02), 300 + k * 200, 'limit');
        }
        for (var t2 = 0; t2 < 24 * 3; t2++) stepOnce();
        // 卖掉一部分，制造零股与已实现盈亏
        var p0 = picks[0];
        if (p0) world.playerOrder(p0.id, 'sell', Math.round(p0.price * 0.95), 133, 'limit');
        for (var t3 = 0; t3 < 24 * 2; t3++) stepOnce();
        renderAll();
      }, 600);
    }

    // ?demo=co：直接成立一家公司、雇人、建部门、签一单，用于验收界面
    if (/[?&]demo=co/.test(q)) {
      setTimeout(function () {
        try {
        world.player.cash += 30000000000;
        var _capTry = [20000000000, 10000000000, 5000000000, 2000000000, 1000000000, 500000000, 200000000];
        var r = null;
        for (var _ci = 0; _ci < _capTry.length; _ci++) {
          r = world.foundCompany({ name: t('coDefaultName'), sectors: ['tech', 'internet'], capital: _capTry[_ci], float: 0.30 });
          if (r && r.ok) break;
        }
        if (r.ok) {
          // foundCompany 已默认建好 研发部/市场部/生产部，这里只演示给它们拨款配人
          world.coSetDivStaff(world.co.divisions[0].id, 34);
          world.coSetDivStaff(world.co.divisions[1].id, 18);
          world.coSetDivBudget(world.co.divisions[0].id, 400000000);
          world.coSetDivBudget(world.co.divisions[1].id, 250000000);
          world.coSetWage('basic', 900000);
          world.coSetTea(true, 150000);
          world.coSetLeave(true, 10);
          world.coSetIns('housingFund', true, 12);
          world.coSetIns('annuity', true, 8);
          world.coSetAllow('housing', true, 10);
          world.coSetAllow('transport', true, 6);
          world.coSetWorkSys('five2');
          world.coSetOvertime('legalHigh');
          if (world.co.subs.length === 0) { try { world.coCreateSub(null); } catch (e) { } }
          if (world.co.subs.length === 0) { try { world.co.subs.push({ id: 99, name: t('coDefaultName') + '（子公司）', kind: '科技', invested: 2000000000, profitQ: 80000000, upkeep: 5000000, dept: 'corp' }); } catch (e) { } }
          var ceoPick = world.coPoolFor('ceo', 1);
          if (ceoPick && ceoPick.length) world.coHireFromPool('ceo', ceoPick[0].id, null);
          var rdPick = world.coPoolFor('rd_tech', 1);
          if (rdPick && rdPick.length) world.coHireFromPool('rd_tech', rdPick[0].id, world.co.divisions[0].id);
          world.coHireStaff('engineer', 12);
          world.coHireStaff('tech', 30);
          // 演示：三张订单分别停在送样 / 小批量 / 大批量，另有一张已失败
          (function () {
            var co2 = world.co, stageSeeds = [0, 2, 3], k2;
            for (k2 = 0; k2 < stageSeeds.length; k2++) {
              var cl2 = world._pickClient(co2);
              if (!cl2) continue;
              var ot2 = S.ORDER_TYPES[(k2 * 2) % S.ORDER_TYPES.length];
              var sp2 = S.SUPPLY[ot2.key][k2 % S.SUPPLY[ot2.key].length];
              var od2 = {
                id: co2.orderSeq++, clientId: cl2.id, clientZh: cl2.zh, clientEn: cl2.en,
                type: ot2.key, title: { zh: sp2[0], en: sp2[1] },
                base: Math.round(co2.capital * 0.18), reqQuality: ot2.q[0], reqStaff: 80,
                stage: stageSeeds[k2], maxStage: ot2.maxStage,
                dayLeft: 9 + k2 * 4, status: 'run',
                paid: Math.round(co2.capital * 0.05 * (k2 + 1)),
                earned: Math.round(co2.capital * 0.09 * k2),
                startDay: world.day, stageStart: world.day, log: []
              };
              co2.orders.push(od2);
            }
            var cl3 = world._pickClient(co2);
            if (cl3) co2.orders.push({
              id: co2.orderSeq++, clientId: cl3.id, clientZh: cl3.zh, clientEn: cl3.en,
              type: 'tech', title: { zh: '先进封装样件', en: 'advanced packaging sample' },
              base: Math.round(co2.capital * 0.12), reqQuality: 1.6, reqStaff: 60,
              stage: 1, maxStage: 3, dayLeft: 0, status: 'fail',
              paid: Math.round(co2.capital * 0.03), earned: 0,
              startDay: world.day, stageStart: world.day, log: [{ stage: 1, day: world.day, ok: false }]
            });
          })();
          world.coCreateSub(null);
          // 演示收购：给公司一笔钱，向最小的一家发起要约，跑 20 个交易日看进度
          if (/[?&]acqtest=1/.test(q)) {
            world.coBorrow(30000000000);
            var cands = [], ci;
            for (ci = 0; ci < world.stocks.length; ci++) {
              var cg = world.stocks[ci];
              if (cg.removed || cg.id === world.co.stockId) continue;
              var ce = world.coAcqEstimate(cg.id, 0.51);
              if (ce) cands.push({ id: cg.id, cap: ce.targetCap });
            }
            cands.sort(function (a, b) { return a.cap - b.cap; });
            if (cands[0]) world.coAcquireStart(cands[0].id, 0.51);
          }
          for (var t2 = 0; t2 < 24 * 12; t2++) stepOnce();
          for (var b = 0; b < 3; b++) {
            var of = world.co.offers[b];
            if (of) world.coBid(of.id);
          }
        }
        if (/[?&]panel=ctrl/.test(q)) { enterGame(false); showCtrl(world.player.id); }
        else {
          var mt = q.match(/[?&]cotab=(ops|hr|dept|fin|gov)/);
          if (mt) coTab = mt[1];
          openPanel('coPanel');
          var hm = q.match(/[?&]hiretest=([a-z0-9_]+)/);
          if (hm) openHireModal(hm[1], null);
          if (/[?&]laytest=1/.test(q)) openLayoffModal();
        }
        renderAll();
        } catch (err) {
          document.title = 'CODEMO ' + err.message;
          console.error(err);
        }
      }, 80);
    }

    // ?demo=fund：造一只已经募资完成、并且已经买入若干公司的基金，用于验收界面
    if (/[?&]demo=fund/.test(q)) {
      setTimeout(function () {
        world.player.cash += 70000000 * 100;
        world.foundFund({ name: t('defaultFundName'), target: 20000000 * 100, days: 5 });
        for (var i = 0; i < 1200 && world.fund.state === 'raising'; i++) stepOnce();
        if (world.fund.state === 'open') {
          var picks = world.stocks.slice(0, 6);
          for (var k = 0; k < picks.length; k++) {
            var s2 = picks[k];
            var budget = Math.min(world.fund.cash * 0.15, s2.shares * 0.004 * s2.price);
            var qty = Math.floor(budget / s2.price / LOT) * LOT;
            var lim = s2.book.bestAsk() ? Math.round(s2.book.bestAsk() * 1.01) : Math.round(s2.price * 1.05);
            if (qty >= LOT) world.fundOrder(s2.id, 'buy', lim, qty, 'limit');
          }
          for (var j = 0; j < 40; j++) stepOnce();
        }
        openPanel('fundPanel');
        renderAll();
      }, 80);
    }
    var tt = q.match(/[?&]tab=(\w+)/);
    if (tt) {
      detailTab = tt[1];
      setTimeout(function () {
        document.querySelectorAll('#detailTabs .tab').forEach(function (x) {
          x.classList.toggle('active', x.dataset.tab === detailTab);
        });
        renderAll();
      }, 60);
    }
  }

  function enterGame(play) {
  try { if (world && selected) { world.focusId = selected.id; world.focusIds = [selected.id]; } } catch (e) {}
    started = true;
    $('splash').classList.add('hidden');
    running = !!play;
    renderAll();
    try { if (window.Sfx) { Sfx.applyPrefs(pref); Sfx.music.start(); } } catch (e) { }
  }

  function backToMenu() {
    running = false;
    started = false;
    closePanel('settingsPanel');
    closePanel('savePanel');
    closePanel('fundPanel');
    renderSplashSlots();
    $('splash').classList.remove('hidden');
  }


  // 每 600ms 刷新一次可悬停名词的标记（DOM 会被频繁重建）

  // ---------------------------------------------------------------- 名词手册
  var glossQ = "";


  // ---------------------------------------------------------------- 银行

  function bindBankClicks() {
    var box = $('bankBody');
    if (!box || box.__bound) return;
    box.__bound = true;
    box.addEventListener('click', function (e) {
      var bt = e.target.closest('[data-bank]');
      if (bt) { bankView = bt.getAttribute('data-bank'); renderBank(); return; }
      var tt = e.target.closest('[data-tpl]');
      if (tt) { lendTpl = parseInt(tt.getAttribute('data-tpl'), 10) || 0; renderBank(); return; }
      var fc = e.target.closest('[data-focus]');
      if (fc) { newBankFocus = fc.getAttribute('data-focus'); renderBank(); return; }
      var rg = e.target.closest('[data-rr]');
      if (rg) { bankRateRange = parseInt(rg.getAttribute('data-rr'), 10) || 0; renderBank(); return; }
    });
  }

  function renderBank() { return; }
  function _oldRenderBank() {
    var box = $('bankBody');
    if (!box) return;
    box.innerHTML = bankHtml();
    bindBankClicks();
    if (bankView !== 'new') {
      var bb = null, w0 = world;
      for (var k0 = 0; k0 < w0.banks.length; k0++) if (w0.banks[k0].id === bankView) bb = w0.banks[k0];
      if (bb) {
      if (bb.rateHistory && bb.rateHistory.length && bb.rateHistory[bb.rateHistory.length - 1].day !== world.day) {
        bb.rateHistory.push({ day: world.day, dep: bb.rateY1, loan: bb.loanRate || (bb.rateY1 + 0.025) });
      }
      drawBankRates(bb);
    }
    }
  }

  var bankView = null;
  var lendTpl = 0;
  var LEND_TPL = [
    { name: '流动资金贷', rate: 0.06, days: 365, hint: '一年期，按月付息，适合补运营现金' },
    { name: '设备按揭贷', rate: 0.055, days: 730, hint: '两年期，利率低，额度看资产' },
    { name: '信用快贷', rate: 0.085, days: 180, hint: '半年期，无抵押，利率最高' }
  ];

  var bankRateRange = 365;
  function bankNewHtml(w) {
    var eq = w.player.equity ? w.player.equity() : 0;
    var h = '<div class="bank-tabs"><button class="bank-tab" data-bank="' + (w.banks[0] && w.banks[0].id) + '">← 返回银行</button></div>';
    h += '<div class="co-sec">成立一家银行</div>';
    h += '<div class="bank-note">银行和公司只能选一个。银行赚的是存贷利差：' +
      '存款利率越高越容易吸收储户，放贷利率越高越赚钱但企业会绕开你。</div>';
    h += '<div class="bank-act"><span style="width:70px">银行名称</span><input id="newBankName" type="text" value="我的银行" style="width:180px"></div>';
    h += '<div class="bank-act"><span style="width:70px">注册资本</span><input id="newBankCap" type="number" min="10" step="10" value="20" style="width:90px"> 亿元' +
      '<span class="bank-hint">你目前净资产 ' + I.money(eq) + '，至少需要 10 亿元</span></div>';
    h += '<div class="co-sec">经营侧重</div><div class="bank-tpl">';
    var fs2 = [['deposit', '储蓄型', '吸储强，存款多、放贷保守'], ['retail', '零售型', '个人存贷都做，均衡'],
      ['corp', '对公型', '企业贷款利差大'], ['bond', '债券型', '靠发债扩表，风险高'], ['policy', '政策型', '跟着央行走，赚得少但稳']];
    for (var i2 = 0; i2 < fs2.length; i2++) {
      h += '<button class="bank-tpl-btn' + (newBankFocus === fs2[i2][0] ? ' on' : '') + '" data-focus="' + fs2[i2][0] + '">' +
        fs2[i2][1] + '<i>' + fs2[i2][2] + '</i></button>';
    }
    h += '</div>';
    h += '<div class="bank-act"><button class="btn btn-primary" data-act="bfound">出资并成立</button></div>';
    return h;
  }

  function drawBankRates(b) {
    // 画之前把"今天"的实时报价补进序列：曲线末端必须等于面板上的当前利率
    if (b) {
      b.rateHistory = b.rateHistory || [];
      var lp = b.rateHistory[b.rateHistory.length - 1];
      if (!lp || lp.day !== world.day || Math.abs((lp.dep || 0) - (b.rateY1 || 0)) > 1e-6) {
        b.rateHistory.push({ day: world.day, dep: b.rateY1 || 0, loan: b.loanRate || ((b.rateY1 || 0) + 0.025) });
      }
    }

    var cv = $('bankRateCv'); if (!cv) return;
    var hist = (b.rateHistory || []).slice();
    if (bankRateRange > 0) {
      var from = world.day - bankRateRange;
      hist = hist.filter(function (x) { return x.day >= from; });
    }
    var ctx = cv.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    var W = cv.clientWidth || 600, H = 150;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (hist.length < 2) {
      ctx.fillStyle = '#6f7f95'; ctx.font = '12px sans-serif';
      ctx.fillText('利率历史还在累积（每月调一次）', 12, H / 2);
      return;
    }
    var series = [
      { k: 'dep0', c: '#5aa9e6', n: '活期' },
      { k: 'dep3', c: '#4ec9a0', n: '3 个月' },
      { k: 'dep6', c: '#c9a227', n: '6 个月' },
      { k: 'dep', c: '#1fc49a', n: '12 个月' },
      { k: 'loan', c: '#f5455c', n: '贷款(长期)' },
      { k: 'loanL', c: '#ff9f43', n: '贷款(短期)' }
    ];
    var lo = 1, hi = 0, i, j;
    for (i = 0; i < hist.length; i++) {
      for (j = 0; j < series.length; j++) {
        var v = hist[i][series[j].k];
        if (v == null) continue;
        lo = Math.min(lo, v); hi = Math.max(hi, v);
      }
    }
    if (hi <= lo) { hi = lo + 0.01; }
    var padT = 14, padB = 16, padR = 40;
    var plotH = H - padT - padB;
    function X(k2) { return 8 + (W - padR - 8) * (hist.length === 1 ? 0 : k2 / (hist.length - 1)); }
    function Y(v) { return padT + plotH * (1 - (v - lo) / (hi - lo)); }
    ctx.strokeStyle = '#22303f'; ctx.lineWidth = 1;
    for (j = 0; j < 4; j++) {
      var yy = padT + plotH * j / 3;
      ctx.beginPath(); ctx.moveTo(8, yy); ctx.lineTo(W - padR, yy); ctx.stroke();
    }
    for (j = 0; j < 4; j++) {
      var val = hi - (hi - lo) * j / 3;
      ctx.fillStyle = '#6f7f95'; ctx.font = '10px sans-serif'; ctx.textAlign = 'right';
      ctx.fillText((val * 100).toFixed(2) + '%', W - 4, padT + plotH * j / 3 + 3);
    }
    for (j = 0; j < series.length; j++) {
      var sr = series[j], started = false;
      ctx.beginPath(); ctx.strokeStyle = sr.c; ctx.lineWidth = 1.5;
      for (i = 0; i < hist.length; i++) {
        var vv = hist[i][sr.k];
        if (vv == null) continue;
        if (!started) { ctx.moveTo(X(i), Y(vv)); started = true; }
        else ctx.lineTo(X(i), Y(vv));
      }
      ctx.stroke();
    }
    var leg = '';
    for (j = 0; j < series.length; j++) {
      leg += '<span style="color:' + series[j].c + '">● </span>' + series[j].n + (j < series.length - 1 ? '   ' : '');
    }
    var lg = $('bankRateLegend'); if (lg) lg.innerHTML = leg;
  }

  function termName(k) { return TERM_ZH[k] || ('定期 ' + k); }
  function loanTermName(days) {
    if (days <= 45) return '1 个月';
    if (days <= 120) return '3 个月';
    if (days <= 200) return '半年';
    if (days <= 400) return '1 年';
    return '2 年';
  }
  function dOrDay(d, day) { return d || ('第 ' + day + ' 天'); }

  function bankListHtml(w) {
    var h = '<div class="bank-tabs">';
    for (var i = 0; i < w.banks.length; i++) {
      var b = w.banks[i], s = w.byId.get(b.stockId);
      var on = (bankView === b.id) ? ' active' : '';
      h += '<button class="bank-tab' + on + (b.failed ? ' dead' : '') + '" data-bank="' + b.id + '">' +
        esc(s ? s.zh : '银行') + '<i>' + (b.ownerType === 'state' ? '国家控股' : '民营') + (b.failed ? ' · 已倒闭' : '') + '</i></button>';
    }
    var hasMine = w.banks.some(function (x) { return x.ownerType === 'player'; });
    if (!hasMine && !w.co) {
      h += '<button class="bank-tab plus" data-act="bnew"><span>＋</span><i>开银行</i></button>';
    }
    h += '</div>';
    return h;
  }

  function focusName(k) {
    var m = { deposit: '储蓄型', retail: '零售型', corp: '对公型', bond: '债券型', policy: '政策型' };
    return m[k] || '零售型';
  }

  function bankHtml() {
    var w = world;
    if (!w.banks || !w.banks.length) return '<div class="empty">这一局没有银行。</div>';
    if (bankView === 'new') return bankNewHtml(w);
    if (!bankView || !w.banks.some(function (x) { return x.id === bankView; })) bankView = w.banks[0].id;
    var b = null, i;
    for (i = 0; i < w.banks.length; i++) if (w.banks[i].id === bankView) b = w.banks[i];
    var bs = w.byId.get(b.stockId);
    var p = w.player;
    var dep = 0, loan = 0;
    for (i = 0; i < b.deposits.length; i++) dep += b.deposits[i].amount;
    for (i = 0; i < b.loans.length; i++) loan += b.loans[i].outstanding;
    var mine = b.deposits.filter(function (d) { return d.owner === p.id; });
    var myLoans = b.loans.filter(function (l) { return l.owner === p.id && l.status === 'live'; });

    var h = bankListHtml(w);
    if (b.failed) {
      h += '<div class="bank-failed">这家银行已经资不抵债被接管。储户按 60% 获赔，未偿贷款打折核销。</div>';
      return h;
    }
    h += '<div class="bank-hero">';
    h += '<div><div class="bh-name">' + esc(bs ? bs.zh : '银行') + '</div><div class="bh-sub">' +
      (function () {
        var ps = [];
        if (bs && bs.code) ps.push(bs.code);
        ps.push('上市银行');
        ps.push('市值 ' + I.money(bs ? bs.price * bs.shares : 0));
        var fn = focusName(b.focus);
        if (fn) ps.push('经营侧重：' + fn);
        return esc(ps.join(' · '));
      })() + '</div></div>';
    h += '<div class="bh-kv"><span>银行现金</span><b>' + I.money(b.cash) + '</b></div>';
    h += '<div class="bh-kv"><span>存款余额</span><b>' + I.money(dep) + '</b></div>';
    h += '<div class="bh-kv"><span>贷款余额</span><b>' + I.money(loan) + '</b></div>';
    h += '<div class="bh-kv"><span>利息收入</span><b>' + I.money(b.interestIn) + '</b></div>';
    h += '<div class="bh-kv"><span>核销/违约</span><b>' + I.money(b.writtenOff) + ' · ' + (b.defaulted || 0) + ' 笔</b></div>';
    if (b.bailouts) h += '<div class="bh-kv"><span>财政救助</span><b>' + I.money(b.bailouts) + '</b></div>';
    h += '</div>';

    if (b.focus === 'policy') {
      var modeTxt = w.cbMode === 'ease' ? '宽松（入场救市、低价放贷）' : (w.cbMode === 'tight' ? '收紧（卖出持仓、回笼资金）' : '中性（按兵不动）');
      h += '<div class="bank-note">央行指令：<b>' + modeTxt + '</b>。政策型银行不抢存款，它负责逆周期调节。</div>';
      if (b.holdings && b.holdings.length) {
        h += '<div class="bank-list">';
        b.holdings.forEach(function (hh) {
          var ss = w.byId.get(hh.stockId);
          if (!ss) return;
          h += '<div class="bank-item"><span>' + esc(ss.zh) + '</span><span>' + (hh.qty / 1e4).toFixed(1) + ' 万股</span><span>' +
            I.money(hh.qty * ss.price) + '</span><span>成本 ' + (hh.cost / 100).toFixed(2) + '</span></div>';
        });
        h += '</div>';
      }
    }
    if (b.ownerType === 'player') {
      h += '<div class="bank-note">你开的是银行：吸储、放贷、赚息差。<b>放贷的钱不能拿去买股票</b>——那是违规的，银行现金和你的交易账户是分开的。</div>';
      h += '<div class="co-sec">存款利率（你能自己定，但只能在央行走廊内）</div>';
      var cor2 = w.corridor || w._rateCorridor();
      h += '<div class="bank-hint">央行走廊：一年期 ' + (cor2.lo * 100).toFixed(2) + '%~' + (cor2.hi * 100).toFixed(2) +
        '%（市场温度 ' + (cor2.heat >= 0 ? '+' : '') + cor2.heat.toFixed(2) + '，市场过热时走廊上移、给降温留空间）</div>';
      h += '<div class="bank-act">一年期 <input id="bankRate" type="number" min="' + (cor2.lo * 100).toFixed(2) +
        '" max="' + (cor2.hi * 100).toFixed(2) + '" step="0.05" value="' +
        ((b.rateY1 || 0.03) * 100).toFixed(2) + '" style="width:70px"> %<button class="btn btn-mini" data-act="brate">调整</button></div>';

      h += '<div class="co-sec">发行债券（向市场借钱，到期还本付息）</div>';
      h += '<div class="bank-act"><input id="bondAmt" type="number" min="1" step="1" value="20" style="width:80px"> 亿元 · 票面利率 ' +
        '<input id="bondRate" type="number" min="1" max="9" step="0.1" value="5.5" style="width:60px"> % · ' +
        '<select id="bondDays"><option value="365">1 年</option><option value="730">2 年</option><option value="1825">5 年</option></select></div>';
      h += '<div class="bank-act"><button class="btn btn-primary" data-act="bbond">发行并让我认购</button>' +
        '<span class="bank-hint">债券不在存款保险范围：银行倒闭，债券持有人按残值分配</span></div>';
      var myBonds = (b.bonds || []).filter(function (x) { return x.holder === 'PLAYER'; });
      if (myBonds.length) {
        h += '<div class="bank-list">';
        myBonds.forEach(function (bd) {
          h += '<div class="bank-item"><span>债券 ' + bd.id + '</span><span>' + I.money(bd.amount) + '</span><span>' +
            (bd.rate * 100).toFixed(1) + '%</span><span>到期 第 ' + bd.due + ' 天</span><span>剩 ' +
            Math.max(0, bd.due - w.day) + ' 天</span></div>';
        });
        h += '</div>';
      }
      h += '<div class="co-sec">放贷（自己找需要钱的公司，模板只是默认值）</div>';
      h += '<div class="bank-tpl">';
      for (i = 0; i < LEND_TPL.length; i++) {
        h += '<button class="bank-tpl-btn' + (lendTpl === i ? ' on' : '') + '" data-tpl="' + i + '">' + LEND_TPL[i].name +
          '<i>' + (LEND_TPL[i].rate * 100).toFixed(1) + '% · ' + LEND_TPL[i].days + ' 天</i></button>';
      }
      h += '</div>';
      h += '<div class="bank-hint">' + LEND_TPL[lendTpl].hint + '</div>';
      var opts = '';
      for (i = 0; i < w.stocks.length; i++) {
        var s2 = w.stocks[i];
        if (s2.removed || s2.isBank || s2.id === b.stockId) continue;
        var debtNow = (s2.co && s2.co.bankDebt) || s2.bankDebt || 0;
        opts += '<option value="' + s2.id + '">' + esc(s2.zh) + ' · 市值 ' + I.money(s2.price * s2.shares) +
          (debtNow > 0 ? ' · 已借 ' + I.money(debtNow) : '') + '</option>';
      }
      h += '<div class="bank-act"><select id="lendCo">' + opts + '</select>' +
        '<input id="lendAmt" type="number" min="100" step="100" value="2000" style="width:90px"> 万元' +
        '<button class="btn btn-primary" data-act="blend">发放贷款</button></div>';
      if (!opts) h += '<div class="bank-empty">目前没有需要借钱的公司。</div>';
    }
    h += '<div class="bank-chart"><div class="bc-head"><span><i class="lg lg-dep"></i>存款利率 <i class="lg lg-loan"></i>放贷利率</span>' +
      '<span class="rr">' +
      '<button data-rr="90"' + (bankRateRange === 90 ? ' class="on"' : '') + '>3月</button>' +
      '<button data-rr="180"' + (bankRateRange === 180 ? ' class="on"' : '') + '>半年</button>' +
      '<button data-rr="365"' + (bankRateRange === 365 ? ' class="on"' : '') + '>1年</button>' +
      '<button data-rr="0"' + (bankRateRange === 0 ? ' class="on"' : '') + '>全部</button>' +
      '</span></div><canvas id="bankRateCv" height="120"></canvas></div>';

    h += '<div class="co-sec">存款</div>';
    h += '<div class="bank-row"><span>活期 0.5%</span><span>3 个月 2.0%</span><span>半年 2.4%</span><span>一年 ' + (((b.rateY1 || 0.03)) * 100).toFixed(1) + '%</span></div>';
    h += '<div class="bank-act"><select id="bankKind"><option value="demand">活期</option><option value="m3">定期 3 个月</option><option value="m6">定期 半年</option><option value="y1" selected>定期 1 年</option></select>';
    h += '<input id="bankAmt" type="number" min="1" step="1" value="100" style="width:90px"> 万元';
    h += '<button class="btn btn-primary" data-act="bdep">存入</button></div>';
    if (mine.length) {
      h += '<div class="bank-list">';
      mine.forEach(function (d) {
        var days = Math.max(0, w.day - d.startDay);
        var it2 = Math.round(d.amount * d.rate * days / 365);
        var left2 = Math.max(0, d.due - w.day);
        h += '<div class="bank-rec"><div class="br-top"><b>' + termName(d.kind) + '</b>' +
          '<span class="br-amt">' + I.money(d.amount) + '</span>' +
          '<span class="br-rate">年化 ' + (d.rate * 100).toFixed(2) + '%</span>' +
          '<span class="br-days">' + (d.kind === 'demand' ? '随取随用' : ('还剩 ' + left2 + ' 天')) + '</span>' +
          '<button class="btn btn-mini" data-act="bwd:' + d.id + '">取出</button></div>' +
          '<div class="br-sub">' + dOrDay(d.startDate, d.startDay) + ' 买入 · ' +
          (d.dueDate ? d.dueDate + ' 到期' : '无固定到期') +
          ' · 预计利息 ' + I.money(it2) + '</div></div>';
      });
      h += '</div>';
    } else {
      h += '<div class="bank-empty">还没有存款。存定期要到期才按约定利率，提前取按活期折算。</div>';
    }

    h += '<div class="co-sec">借款</div>';
    h += '<div class="bank-act"><input id="bankLoanAmt" type="number" min="1" step="1" value="50" style="width:90px"> 万元';
    h += '<button class="btn btn-primary" data-act="bloan">申请借款</button>';
    h += '<span class="bank-hint">金额越小期限越短（1 个月），越大期限越长（最长 1 年），利率 6.8%~8.5%</span></div>';
    if (myLoans.length) {
      h += '<div class="bank-list">';
      myLoans.forEach(function (l) {
        var left1 = Math.max(0, l.due - w.day);
        h += '<div class="bank-rec"><div class="br-top"><b>借款 ' + loanTermName(l.days) + '</b>' +
          '<span class="br-amt">' + I.money(l.outstanding) + '</span>' +
          '<span class="br-rate">年化 ' + (l.rate * 100).toFixed(2) + '%</span>' +
          '<span class="br-days">还剩 ' + left1 + ' 天</span>' +
          '<button class="btn btn-mini" data-act="brepay:' + l.id + '">还清</button></div>' +
          '<div class="br-sub">' + dOrDay(l.startDate, l.startDay) + ' 借入 · ' +
          dOrDay(l.dueDate, l.due) + ' 到期 · 到期应还 ' +
          I.money(Math.round(l.outstanding * (1 + l.rate * l.days / 250))) + '</div></div>';
      });
      h += '</div>';
    } else {
      h += '<div class="bank-empty">没有未结清的借款。</div>';
    }

    if (w.co) {
      var q = w.bankQuoteCompany(w.co.stockId, 0);
      if (q) {
        h += '<div class="co-sec">公司授信</div>';
        h += '<div class="bank-quote">银行评估你的公司：信用评分 <b>' + q.score.toFixed(2) + '</b>，可贷 <b>' + I.money(q.maxAmount) +
          '</b>，年利率 <b>' + (q.rate * 100).toFixed(1) + '%</b>，期限 ' + q.days + ' 天。</div>';
        h += '<div class="bank-act"><input id="bankCoAmt" type="number" min="1" step="1" value="1000" style="width:100px"> 万元';
        h += '<button class="btn" data-act="bco">用公司名义借款</button></div>';
      }
    }
    return h;
  }

  function renderGlossary(q) {
    var body = $("glossBody");
    if (!body) return;
    var cats = I.GLOSSARY ? I.GLOSSARY() : [];
    var kw = (q === undefined ? glossQ : q || "").trim().toLowerCase();
    var html = "", total = 0;
    for (var i = 0; i < cats.length; i++) {
      var c = cats[i], rows = "", hit = 0;
      for (var j = 0; j < c.items.length; j++) {
        var it = c.items[j];
        if (kw && (it[0] + " " + it[1]).toLowerCase().indexOf(kw) < 0) continue;
        hit++;
        rows += '<div class="gloss-item"><div class="gloss-term">' + esc(it[0]) +
          '</div><div class="gloss-desc">' + esc(it[1]) + '</div></div>';
      }
      if (!hit) continue;
      total += hit;
      html += '<div class="gloss-cat" id="gcat-' + c.key + '"><h3>' + esc(c.name) +
        ' <span class="gloss-n">' + hit + '</span></h3>' + rows + '</div>';
    }
    // 调试模式手册：只有 guhai.debug=1 时出现，关掉就整段消失
    if (window.__devOn || /[?&]dev=1/.test(location.search) || localStorage.getItem('guhai.debug') === '1') {
      var devItems = [
        ['怎么打开', 'Ctrl+Shift+D，或网址后加 ?dev=1；?dev=1&auto=1&devcmd=xx 会自动开一局并执行一条命令'],
        ['help', '列出全部调试命令'],
        ['world / pools', '世界总览；资金池与货币守恒差额（Mdiff 应当是 0）'],
        ['co <代码> / npc <id> / why <id>', '公司详情 / NPC 状态 / 该 NPC 当前的决策输入信号'],
        ['npcagg', '按投资原型聚合 NPC：人数、现金、挂单数、已停发工资的人数'],
        ['orders <代码>', '盘口五档 + 最近成交'],
        ['perf / prof [n] / conserve', '帧率与分阶段耗时 / 逐方法耗时排名 / 每 8 tick 的守恒采样'],
        ['freeze <模块> | off', '冻结名字匹配的方法（如 freeze event），让某段逻辑彻底不跑，用来隔离问题'],
        ['snap / restore / ff <n>', '内存快照 / 回滚 / 同步快进 n 个 tick'],
        ['set <path> <json> / eval <expr>', '直接改数据、在当前 world 作用域求值'],
        ['save / errors', 'serialize 体积与耗时 / 列出被 try-catch 吞掉的异常']
      ];
      var dRows = '', dHit = 0;
      for (var di = 0; di < devItems.length; di++) {
        if (kw && (devItems[di][0] + ' ' + devItems[di][1]).toLowerCase().indexOf(kw) < 0) continue;
        dHit++;
        dRows += '<div class="gloss-item"><div class="gloss-term">' + esc(devItems[di][0]) +
          '</div><div class="gloss-desc">' + esc(devItems[di][1]) + '</div></div>';
      }
      if (dHit) {
        total += dHit;
        // 放在最前面：调试模式下打开手册第一眼就能看到
        html = '<div class="gloss-cat gloss-debug" id="gcat-debug"><h3>' + t('debugManual') +
          ' <span class="gloss-n">' + dHit + '</span></h3>' + dRows + '</div>' + html;
      }
    }
    if (!total) html = '<div class="gloss-empty">' + t("glossaryEmpty") + '</div>';
    var chips = '';
    for (var k = 0; k < cats.length; k++) {
      if (kw) continue;
      chips += '<button class="gchip" data-gcat="' + cats[k].key + '">' + esc(cats[k].name) + '</button>';
    }
    if (chips) html = '<div class="gloss-chips">' + chips + '</div>' + html;
    body.innerHTML = html;
    var cnt = $("glossCount");
    if (cnt) cnt.textContent = t("glossaryHits", { n: total });
  }

  function openGlossary(q) {
    openPanel("glossaryPanel");
    var inp = $("glossQ");
    if (inp) inp.placeholder = t("glossarySearch");
    if (q !== undefined) {
      glossQ = q || "";
      if (inp) inp.value = glossQ;
    }
    renderGlossary(glossQ);
  }

  document.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest('#btnBank')) {
      e.preventDefault();
      openPanel('bankPanel');
      return;
    }
    if (e.target.closest && e.target.closest("#btnGlossary")) {
      e.preventDefault();
      openGlossary("");
    }
  });
  document.addEventListener("click", function (e) {
    var c = e.target.closest && e.target.closest("[data-gcat]");
    if (!c) return;
    var tgt = $("gcat-" + c.getAttribute("data-gcat"));
    if (tgt) tgt.scrollIntoView({ block: "start", behavior: "smooth" });
  });
  document.addEventListener("input", function (e) {
    if (e.target && e.target.id === "glossQ") {
      glossQ = e.target.value || "";
      renderGlossary(glossQ);
    }
  });

  // ---------------------------------------------------------------- 自选股重大新闻弹窗
  var lastBreakTick = 0, breakHideTimer = null;

  function breakNewsEl() {
    var box = $('breakNews');
    if (!box) {
      box = el('div', 'break-news');
      box.id = 'breakNews';
      box.addEventListener('click', function (e) {
        var link = e.target.closest('[data-stock]');
        if (link) selectStock(link.dataset.stock);
        box.classList.remove('show');
      });
      document.body.appendChild(box);
    }
    return box;
  }

  var lastFinLen = -1;

  function hideEarn() {
    var el = $('earnNews');
    if (el) el.classList.add('hidden');
  }

  function earnNewsEl() {
    var el = $('earnNews');
    if (!el) {
      el = document.createElement('div');
      el.id = 'earnNews';
      el.className = 'earn-news hidden';
      document.body.appendChild(el);
    }
    return el;
  }

  function renderEarnNews(r) {
    var el = earnNewsEl();
    if (!el) return;
    var isY = r.period === 'Y';
    var nm = I.getLang() === 'zh' ? r.zh : r.en;
    var profit = I.money(r.profit);
    var yoy = (r.yoy >= 0 ? '+' : '') + (r.yoy * 100).toFixed(1) + '%';
    el.innerHTML =
      '<div class="en-head"><span class="en-badge">' + t('finReportTitle') + '</span>' +
      '<span class="en-desk">' + (isY ? t('finReportAnnual') : t('finReportQ')) + ' · ' + t('dayN', { n: r.day }) + '</span>' +
      '<button class="en-x" id="btnEarnClose">×</button></div>' +
      '<div class="en-body">' +
      '<div class="en-title"><a data-stock="' + r.stockId + '">' + esc(nm) + '</a></div>' +
      '<div class="en-rows">' +
      '<div class="en-kv">' + t('finReportProfit') + '<b>' + profit + '</b></div>' +
      '<div class="en-kv">' + t('finReportEps') + '<b>' + (r.eps * 100).toFixed(1) + ' 分</b></div>' +
      '<div class="en-kv">' + t('finReportYoy') + '<b class="' + cls(r.yoy) + '">' + yoy + '</b></div>' +
      '<div class="en-kv">' + (isY ? t('finReportAnnual') : t('finReportQ')) + '<b>' + t('finReportOpen') + '</b></div>' +
      '</div>' +
      '<div class="en-foot">' + t('finReportOpen') + '</div>' +
      '</div>';
    el.classList.remove('hidden');
    var bx = $('btnEarnClose');
    if (bx) bx.addEventListener('click', hideEarn);
    if (!/[?&]hold=1/.test(location.search)) setTimeout(hideEarn, 13000);
  }

  function checkEarnReports() {
    if (!pref.popup) return;
    var reps = world.finReports || [];
    if (lastFinLen < 0) { lastFinLen = reps.length; return; }
    if (reps.length <= lastFinLen) return;
    var pick = null;
    for (var i = reps.length - 1; i >= lastFinLen; i--) {
      var r = reps[i];
      var p = world.player.positions.get(r.stockId);
      if (p && p.qty > 0) { pick = r; break; }
    }
    lastFinLen = reps.length;
    if (pick) renderEarnNews(pick);
  }

  function checkBreakingNews() {
    if (!pref.popup || !world || !world.news || !world.news.length) return;
    var list = world.news;
    var newest = list[list.length - 1].tick || 0;
    if (newest <= lastBreakTick) return;
    var pick = null;
    for (var i = list.length - 1; i >= 0 && i >= list.length - 8; i--) {
      var n = list[i];
      if (n.tick <= lastBreakTick) break;
      if ((n.tier || 2) !== 1) continue;
      if (!n.stockId) continue;
      var held = world.player.positions && world.player.positions.get(n.stockId);
      var mine = !!(held && held.qty > 0);
      if (!watch[n.stockId] && !mine) continue;
      pick = n;
      break;
    }
    lastBreakTick = newest;
    if (!pick) return;

    var stock = world.byId.get(pick.stockId);
    if (!stock) return;
    var lang = I.getLang();
    var name = lang === 'zh' ? stock.zh : stock.en;
    var body = lang === 'zh' ? pick.zh : pick.en;
    var box = breakNewsEl();
    box.innerHTML =
      '<div class="bn-head"><span class="bn-live">' + t('breakLive') + '</span>' +
      '<span class="bn-src">' + t('breakDesk') + '</span>' +
      '<span class="bn-date">' + esc(pick.date) + '</span>' +
      '<button class="bn-x">×</button></div>' +
      '<div class="bn-title"><a data-stock="' + pick.stockId + '">' + esc(name) + '</a></div>' +
      '<div class="bn-body">' + esc(body) + '</div>' +
      '<div class="bn-foot">' + t('breakHint') + '</div>';
    box.querySelector('.bn-x').addEventListener('click', function (ev) {
      ev.stopPropagation();
      box.classList.remove('show');
    });
    box.classList.add('show');
    clearTimeout(breakHideTimer);
    breakHideTimer = setTimeout(function () { box.classList.remove('show'); }, 11000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.__app = {
    viewSector: function () { return viewSector; },
    world: function () { return world; },
    selected: function () { return selected; },
    setRunning: function (v) { running = !!v; },
    step: stepOnce,
    I: I, t: t, esc: esc, S: S,
    render: function (name) {
      var map = {
        list: renderList, chart: renderChart, book: renderBook, detail: renderDetail,
        top1: renderTop1, events: renderEvents, sectors: renderSectors, breadth: renderBreadth
      };
      var fn = map[name];
      return fn ? fn() : false;
    }
  };
  /* ============================================================
     v66 右栏双态 + 交易辅助
     ============================================================ */
  var railMode = (function () {
    var m = (location.search || '').match(/[?&]rail=(watch|trade)/);
    return m ? m[1] : (localStorage.getItem('guhai.rail') || 'watch');
  })();

  function railSetSide(sd) {
    var b = document.querySelector('.side-btn[data-side="' + sd + '"]');
    if (b) b.click();
  }

  function railFillPrice(px) {
    var el = $('inpPrice');
    if (!el) return;
    el.value = (px / 100).toFixed(2);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function railQuickSell(sid, kind) {
    var st = world.byId.get(sid);
    var pos = world.player.positions.get(sid);
    if (!st || !pos || pos.qty <= 0) { toast(t('noShares')); return; }
    // 可卖 = 持仓 - 已挂卖单，避免挂超（v122）
    var avail = pos.qty - (world.lockedSell ? world.lockedSell(world.player, st) : 0);
    if (avail <= 0) { toast(L('已没有可卖股份（卖单还挂着）', 'No sellable shares left')); return; }
    var qty = kind === 'all' ? avail : Math.max(LOT, Math.floor(avail / 2 / LOT) * LOT);
    qty = Math.min(qty, avail);
    var px = (st.book && st.book.bestBid && st.book.bestBid()) || Math.round(st.price * 0.99);
    var o = world.playerOrder(sid, 'sell', px, qty, 'limit');
    if (!o) { toast(t('noShares')); return; }
    toast(t('orderSent') + ' ' + t('sell') + ' ' + qty + ' @ ' + (px / 100).toFixed(2));
    renderAll();
  }

  function railBookHtml() {
    var s = selected;
    if (!s) return '';
    var out = '';
    var side, arr, i, lv, px, qty, k;
    // 先扫一遍求最大档位量，用于背景深度条（复用 levelQty，O(10)）
    var maxQ = 1;
    for (side = 0; side < 2; side++) {
      arr = (side === 0 ? (s.book && s.book.asks) : (s.book && s.book.bids)) || [];
      for (i = 0; i < arr.length && i < 5; i++) {
        qty = levelQty(arr[i]);
        if (qty > maxQ) maxQ = qty;
      }
    }
    for (side = 0; side < 2; side++) {
      arr = (side === 0 ? (s.book && s.book.asks) : (s.book && s.book.bids)) || [];
      var rows = '';
      for (i = 0; i < 5; i++) {
        lv = arr[i];
        px = lv ? lv.price : 0;
        qty = lv ? levelQty(lv) : 0;
        var w = lv ? Math.max(1, Math.round(qty / maxQ * 100)) : 0;
        rows += '<div class="rt-lv ' + (side === 0 ? 'a' : 'b') + (lv ? '' : ' empty') + '"' +
          (lv ? ' data-rail-px="' + px + '" data-rail-side="' + (side === 0 ? 'ask' : 'bid') + '"' : '') + '>' +
          '<i class="rt-bar" style="width:' + w + '%"></i>' +
          '<span class="rt-lvn">' + (side === 0 ? ('卖' + (5 - i)) : ('买' + (i + 1))) + '</span>' +
          '<span class="rt-lvp">' + (lv ? I.px(px) : '—') + '</span>' +
          '<span class="rt-lvq">' + (qty || '') + '</span></div>';
      }
      out += (side === 0)
        ? rows + '<div class="rt-last">' + I.px(s.price) + '<span class="' + (s.change() >= 0 ? 'up' : 'down') + '">' + ((s.change() >= 0 ? '+' : '') + (s.change() * 100).toFixed(2) + '%') + '</span></div>'
        : rows;
    }
    return out;
  }

  function railPosHtml() {
    var arr = [];
    world.player.positions.forEach(function (v) { if (v && v.qty > 0) arr.push(v); });
    if (!arr.length) return '<div class="rt-none">' + t('noPositions') + '</div>';
    function pxOf(v) { var st = world.byId.get(v.id); return st ? st.price : 0; }
    arr.sort(function (a, b) { return (b.qty * pxOf(b)) - (a.qty * pxOf(a)); });
    var out = '', zh = I.getLang() === 'zh';
    for (var i = 0; i < Math.min(arr.length, 6); i++) {
      var v = arr[i], s = world.byId.get(v.id);
      if (!s) continue;
      var avg = v.qty > 0 ? v.cost / v.qty : 0;
      var pnl = (s.price - avg) * v.qty;
      out += '<div class="rt-pos">' +
        '<span class="rt-pos-n" data-stock="' + s.id + '">' + esc(zh ? s.zh : s.en) + '</span>' +
        '<span class="rt-pos-p ' + (pnl >= 0 ? 'up' : 'down') + '">' + I.money(pnl) + '</span>' +
        '<span class="rt-pos-q">' + v.qty + ' · ' + t('cost') + ' ' + I.px(avg) + '</span>' +
        '<span class="rt-acts">' +
        '<button class="rt-sell" data-rq="' + s.id + '" data-rk="half">' + t('halfPos') + '</button>' +
        '<button class="rt-sell danger" data-rq="' + s.id + '" data-rk="all">' + t('clearPos') + '</button>' +
        '</span></div>';
    }
    return out;
  }

  function railOrderHtml() {
    var list = (world.player.orders || []).slice(0, 6);
    if (!list.length) return '<div class="rt-none">' + t('noOrders') + '</div>';
    var out = '', zh = I.getLang() === 'zh';
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o.remaining <= 0) continue;
      var st = world.byId.get(o.stockId);
      out += '<div class="rt-fill"><span class="' + (o.side === 'buy' ? 'up' : 'down') + '">' +
        (o.side === 'buy' ? t('buy') : t('sell')) + '</span>' +
        '<span class="rt-fn">' + esc(st ? (zh ? st.zh : st.en) : '') + '</span>' +
        '<span>' + I.px(o.price) + ' × ' + o.remaining + '</span>' +
        '<button class="rt-sell" data-ocancel="' + o.id + '">×</button></div>';
    }
    return out || ('<div class="rt-none">' + t('noOrders') + '</div>');
  }

  function railFillHtml() {
    var list = (world.player.trades || []).slice(-8).reverse();
    if (!list.length) return '<div class="rt-none">' + t('noFills') + '</div>';
    var out = '', zh = I.getLang() === 'zh';
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      out += '<div class="rt-fill"><span class="' + (f.side === 'buy' ? 'up' : 'down') + '">' +
        (f.side === 'buy' ? t('buy') : t('sell')) + '</span>' +
        '<span class="rt-fn">' + esc(zh ? f.stock.zh : f.stock.en) + '</span>' +
        '<span>' + I.px(f.price) + ' × ' + f.qty + '</span></div>';
    }
    return out;
  }

  function safeRail(fn) { try { return fn(); } catch (e) { return '<div class="rt-none">— ' + ((e && e.message) || e) + '</div>'; } }

  function renderRail() {
    var colR = document.querySelector('.col-right');
    if (!colR) return;
    var tabs = document.querySelectorAll('#railTabs .rt'), i;
    colR.classList.toggle('trade-mode', railMode === 'trade');
    for (i = 0; i < tabs.length; i++) tabs[i].classList.toggle('active', tabs[i].getAttribute('data-rail') === railMode);
    var hint = $('railHint');
    if (hint) hint.textContent = railMode === 'trade' ? t('railTapTip') : '';
    var box = $('rightTrade');
    if (!box || railMode !== 'trade') return;
    var s = (window.__selId ? world.byId.get(window.__selId) : null) || selected;
    if (!s) return;
    box.innerHTML =
      '<div class="rt-sec"><div class="rt-hd"><span class="rt-name" data-stock="' + s.id + '">' +
      esc(I.getLang() === 'zh' ? s.zh : s.en) + '</span>' +
      '<b class="' + (s.change() >= 0 ? 'up' : 'down') + '">' + I.px(s.price) + '</b></div>' +
      '<div class="rt-book">' + railBookHtml() + '</div>' +
      '<div class="rt-tip">' + t('railTapTip') + '</div></div>' +
      '<div class="rt-sec"><div class="rt-hd">' + t('railQuickSell') + '</div>' + safeRail(railPosHtml) + '</div>' +
      '<div class="rt-sec"><div class="rt-hd">' + t('railMyFills') + '</div>' + railFillHtml() + '</div>' +
      '<div class="rt-sec"><div class="rt-hd">' + t('orders') + '</div>' + railOrderHtml() + '</div>';
  }

  (function initRail() {
    var colR = document.querySelector('.col-right');
    if (!colR) return;
    Array.prototype.forEach.call(colR.children, function (el) {
      if (el.classList && el.classList.contains('card')) el.classList.add('rail-watch');
    });
    colR.addEventListener('click', function (e) {
      var lv = e.target.closest('[data-rail-px]');
      if (lv && railMode === 'trade') {
        var px = parseInt(lv.getAttribute('data-rail-px'), 10);
        railSetSide(lv.getAttribute('data-rail-side') === 'ask' ? 'buy' : 'sell');
        railFillPrice(px);
        return;
      }
      var oc = e.target.closest('[data-ocancel]');
      if (oc) { world.cancelPlayerOrder(parseInt(oc.getAttribute('data-ocancel'), 10)); renderAll(); return; }
      var q = e.target.closest('[data-rq]');
      if (q) { railQuickSell(parseInt(q.getAttribute('data-rq'), 10), q.getAttribute('data-rk')); return; }
      var tb = e.target.closest('#railTabs .rt');
      if (tb) {
        railMode = tb.getAttribute('data-rail');
        localStorage.setItem('guhai.rail', railMode);
        var box = $('rightTrade');
        if (box) box.dataset.sig = '';
        renderRail();
      }
    }, false);
    renderRail();
    setInterval(function () { try { renderRail(); } catch (er) { window.__railErr = (er && er.stack) || String(er); var h = document.getElementById('railHint'); if (h) h.textContent = 'ERR: ' + ((er && er.message) || er); } }, 300);
  })();
})();



/* v34：看点发帖框（轮询注入，避免与动态节点的重建顺序打架） */
(function () {
  function composerHtml() {
    var zh = (typeof I !== 'undefined' && I.getLang) ? I.getLang() === 'zh' : true;
    return '<div class="fd-compose"><input id="fdTitle" maxlength="60" placeholder="' + (zh ? '说点什么…（标题）' : 'Say something… (title)') + '">' +
      '<textarea id="fdBody" rows="2" maxlength="200" placeholder="' + (zh ? '补充你的逻辑、仓位、止损（可选）' : 'Your logic, sizing, stop (optional)') + '"></textarea>' +
      '<button class="btn btn-primary" data-feed-post="1">' + (zh ? '发帖' : 'Post') + '</button></div>';
  }
  setInterval(function () {
    try {
      var list = document.getElementById('nmList');
      if (!list) return;
      return; // 发帖框只在看点页由模板渲染，轮询注入已停用
      if (list.querySelector('.fd-compose')) return;
      list.insertAdjacentHTML('afterbegin', composerHtml());
    } catch (e) { }
  }, 600);

/* ============ v37 银行面板增强（插在 IIFE 内部，覆盖旧 bv2Chart） ============ */
function bv2Chart(b) {
  var cv = document.getElementById('bv2Cv');
  if (!cv || !b) return;
  var W = cv.clientWidth || 640, H = cv.clientHeight || 140;
  if (!W || !H) return;
  var dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  var ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  var depNow = b.rateY1 || 0, loanNow = b.loanRate || (depNow + 0.025);
  var pts = (b.rateHistory || []).slice();
  if (!pts.length) pts = [{ day: world.day - 30, dep: depNow, loan: loanNow }];
  var lastP = pts[pts.length - 1];
  if (lastP.day !== world.day) pts.push({ day: world.day, dep: depNow, loan: loanNow });
  else { lastP.dep = depNow; lastP.loan = loanNow; }
  if (pts.length === 1) pts.unshift({ day: pts[0].day - 30, dep: depNow, loan: loanNow });
  var range = (typeof bankRateRange !== 'undefined' && bankRateRange) ? bankRateRange : 365;
  var vis = pts.filter(function (p) { return p.day >= world.day - range - 1; });
  if (vis.length < 2) vis = pts.slice(-2);
  var dMin = vis[0].day, dMax = Math.max(world.day, vis[vis.length - 1].day);
  var span = Math.max(1, dMax - dMin);
  var lo = 1, hi = 0, i;
  for (i = 0; i < vis.length; i++) {
    lo = Math.min(lo, vis[i].dep || 0, vis[i].loan || 0);
    hi = Math.max(hi, vis[i].dep || 0, vis[i].loan || 0);
  }
  var pad = Math.max(0.004, (hi - lo) * 0.28);
  lo = Math.max(0, lo - pad); hi += pad;
  var PL = 6, PR = 46, PT = 8, PB = 16;
  function px(d) { return PL + (W - PL - PR) * ((d - dMin) / span); }
  function py(v) { return PT + (H - PT - PB) * (1 - (v - lo) / Math.max(1e-6, hi - lo)); }
  ctx.font = '10px ui-monospace, Menlo, monospace';
  for (var g = 0; g <= 2; g++) {
    var vv = lo + (hi - lo) * g / 2, yy = py(vv);
    ctx.strokeStyle = 'rgba(255,255,255,.05)';
    ctx.beginPath(); ctx.moveTo(PL, yy); ctx.lineTo(W - PR, yy); ctx.stroke();
    ctx.fillStyle = '#6f7f95';
    ctx.fillText((vv * 100).toFixed(2) + '%', W - PR + 5, yy + 3);
  }
  ctx.fillStyle = '#6f7f95';
  ctx.fillText('D' + dMin, PL, H - 4);
  ctx.fillText('D' + dMax, W - PR - 30, H - 4);
  function line(key, color) {
    ctx.beginPath();
    for (var j = 0; j < vis.length; j++) {
      var x = px(vis[j].day), y = py(vis[j][key] || 0);
      if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke();
    var lp = vis[vis.length - 1];
    ctx.beginPath(); ctx.arc(px(lp.day), py(lp[key] || 0), 2.6, 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.fill();
    ctx.fillText(((lp[key] || 0) * 100).toFixed(2) + '%', Math.max(PL + 2, px(lp.day) - 34), Math.max(10, py(lp[key] || 0) - 7));
  }
  line('dep', '#1fc49a');
  line('loan', '#f5455c');
}

var bv2Auto = {};
var bv2Exp = { dep: false, loan: false };
var bv2AutoDay = -1;
function bv2AutoTick() {
  if (!world || !world.banks) return;
  if (bv2AutoDay === world.day) return;
  bv2AutoDay = world.day;
  for (var bi = 0; bi < world.banks.length; bi++) {
    var bb = world.banks[bi];
    if (!world.__bv2Auto || !world.__bv2Auto[bb.id] || bb.failed) continue;
    var pn2 = bv2Plan(bb);
    world.bankSetRate(bb.id, 'demand', pn2.demand);
    world.bankSetRate(bb.id, 'm3', pn2.m3);
    world.bankSetRate(bb.id, 'm6', pn2.m6);
    world.bankSetRate(bb.id, 'y1', pn2.y1);
    bb.loanRate = Math.round(pn2.loan * 10000) / 10000;
  }
}
function bv2Plan(b) {
  var cor = world._rateCorridor();
  var depSum = 0, i;
  for (i = 0; i < (b.deposits || []).length; i++) depSum += b.deposits[i].amount || 0;
  var liquid = b.cash / Math.max(1, depSum);
  var stress = (b.defaulted || 0) / Math.max(1, b.cash);
  var risk = Math.min(1, Math.max(0, 0.5 - (liquid - 0.6) * 0.8 + stress * 2));
  var pos = 0.30 + 0.40 * risk + (b.ownerType === 'player' ? 0.05 : 0);
  var base = cor.lo + (cor.hi - cor.lo) * Math.min(0.95, pos);
  return {
    lo: cor.lo, hi: cor.hi,
    demand: cor.lo * 0.55,
    m3: base * 0.62, m6: base * 0.80, y1: base,
    loan: Math.min(0.12, base + 0.020 + (b.loanMul || 1) * 0.008)
  };
}
function bv2EnhanceDisabled() {
  var b = (typeof bv2Bank === 'function') ? bv2Bank() : (world.banks || [])[bv2Idx || 0];
  if (!b) return;
  var grid = document.querySelector('.rate-grid');
  if (!grid) return;
  var zh = I.getLang() === 'zh';
  var plan = bv2Plan(b);
  var bar = document.getElementById('bv2PlanBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'bv2PlanBar';
    bar.className = 'bv2-plan';
    grid.parentNode.insertBefore(bar, grid.nextSibling);
    bar.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-auto]');
      if (!btn) return;
      bv2Auto[b.id] = !bv2Auto[b.id];
      if (world.__bv2Auto[b.id]) {
        world.bankSetRate(b.id, 'm3', plan.m3);
        world.bankSetRate(b.id, 'm6', plan.m6);
        world.bankSetRate(b.id, 'y1', plan.y1);
        world.bankSetRate(b.id, 'demand', plan.demand);
        b.loanRate = Math.round(plan.loan * 10000) / 10000;
        toast(zh ? '已开启自动托管：每月按市场与流动性自动调息' : 'Auto-pilot on');
      } else toast(zh ? '已关闭自动托管' : 'Auto-pilot off');
      bv2Render();
    });
  }
  var on = !!bv2Auto[b.id];
  bar.innerHTML = '<span class="bp-t">' + (zh ? '系统建议' : 'Suggested') + '</span>' +
    '<span class="bp-v">' + (zh ? '存款 ' : 'Dep ') + (plan.demand * 100).toFixed(2) + '~' + (plan.y1 * 100).toFixed(2) + '%' +
    ' · ' + (zh ? '贷款 ' : 'Loan ') + ((plan.y1 + 0.02) * 100).toFixed(2) + '~' + (plan.loan * 100).toFixed(2) + '%</span>' +
    '<button class="bp-btn' + (on ? ' on' : '') + '" data-auto="1">' + (on ? (zh ? '托管中' : 'Auto ON') : (zh ? '开启托管' : 'Auto OFF')) + '</button>';
  if (on && b._planDay !== world.day) {
    b._planDay = world.day;
    world.bankSetRate(b.id, 'y1', plan.y1);
    world.bankSetRate(b.id, 'm6', plan.m6);
    b.loanRate = Math.round(plan.loan * 10000) / 10000;
  }
}


  /* v67 图表拖拽取价：按下拖出虚线 → 松手把价格写进委托价（不重绘 canvas） */
  (function initDragPrice() {
    var cv = document.getElementById('chart');
    if (!cv || !cv.parentNode) return;
    var box = cv.parentNode;
    var line = document.createElement('div');
    line.className = 'drag-line';
    line.appendChild(document.createElement('b'));
    box.appendChild(line);
    cv.style.cursor = 'crosshair';
    var dragging = false;

    function scale() { return window.__chartScale || null; }
    function priceAt(clientY) {
      var sc = scale(); if (!sc) return 0;
      var r = cv.getBoundingClientRect();
      var y = clientY - r.top;
      if (y < 0) y = 0;
      if (y > sc.priceH) y = sc.priceH;
      var p = sc.min + (sc.priceH - y) / (sc.priceH - 6) * (sc.max - sc.min);
      return Math.max(1, Math.round(p));
    }
    function draw(clientY) {
      var sc = scale(); if (!sc) return;
      var p = priceAt(clientY); if (!p) return;
      var r = cv.getBoundingClientRect();
      var s = (window.__selId ? world.byId.get(window.__selId) : null) || selected;
      var rel = s && s.price ? (p - s.price) / s.price : 0;
      line.style.top = Math.round(clientY - r.top) + 'px';
      line.className = 'drag-line show' + (rel < 0 ? ' sell' : '');
      line.firstChild.textContent = (p / 100).toFixed(2) + '  ' + (rel >= 0 ? '+' : '') + (rel * 100).toFixed(2) + '%';
    }
    cv.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || viewSector) return;
      dragging = true;
      try { cv.setPointerCapture(e.pointerId); } catch (er) {}
      draw(e.clientY);
      e.preventDefault();
    });
    cv.addEventListener('pointermove', function (e) { if (dragging) draw(e.clientY); });
    cv.addEventListener('pointerup', function (e) {
      if (!dragging) return;
      dragging = false;
      var p = priceAt(e.clientY);
      line.className = 'drag-line';
      if (!p) return;
      railFillPrice(p);
      toast((side === 'buy' ? t('buy') : t('sell')) + ' @ ' + (p / 100).toFixed(2) + '  ' + t('dragPriced'));
    });
    cv.addEventListener('pointercancel', function () { dragging = false; line.className = 'drag-line'; });
  })();
})();

/* forum bridge */
;(function () {
  if (!window.Forum) return;
  document.addEventListener('click', function (e) {
    var m = document.getElementById('newsModal');
    if (!m || m.classList.contains('hidden')) return;
    try { window.Forum.click(e); } catch (er) { window.__ferr = (er && er.message) || String(er); }
  }, false);
  document.addEventListener('input', function (e) {
    var m = document.getElementById('newsModal');
    if (!m || m.classList.contains('hidden')) return;
    try { window.Forum.input(e); } catch (er) {}
  }, false);

  try { bindLevInline(); } catch (e) { window.__levErr = e && e.message; }
})();
/* boot selftest hook：脚本在 body 末尾，DOM 已就绪，直接定时执行（不依赖 load） */
(function () {
  if ((location.search || '').indexOf('selftest=boot') < 0) return;
  function fire(n) {
    try {
      if (window.__runBootTest) window.__runBootTest();
      else if (n > 0) setTimeout(function () { fire(n - 1); }, 400);
    } catch (e) { document.title = 'BOOTTEST ERR ' + (e && e.message); }
  }
  setTimeout(function () { fire(12); }, 2400);
})();
