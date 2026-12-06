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
  var chartMode = 'min';   // min 分时 | day 日K | week 周K | month 月K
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
    lang: 'zh', speed: 1, fps: 60, compute: 'dgpu', aggr: 1, event: 1,
    startCash: 500000000, npcCount: 3000, maxFunds: 10, ipo: 1, delist: 1,
    ipoProb: 0.30, ipoCount: 1, ipoScale: 'mid',
    mood: 'neutral', allowShort: 1, marginLevel: 1, feeLevel: 1, divBase: 0.6,
    popup: 1, tips: 1,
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

  function cls(x) { return x > 0 ? 'up' : (x < 0 ? 'down' : 'flat'); }

  var LOT = S.LOT;

  // ---------------------------------------------------------------- world
  function newWorld(seed) {
    var opts = {
      seed: seed || 20261115,
      population: pref.npcCount || 3000,
      warmup: 120,
      aggr: pref.aggr, eventMul: pref.event,
      ipo: !!pref.ipo, delist: !!pref.delist,
      maxFunds: pref.maxFunds,
      ipoProb: pref.ipoProb, ipoCount: pref.ipoCount, ipoScale: pref.ipoScale,
      mood: pref.mood, allowShort: !!pref.allowShort, marginLevel: pref.marginLevel,
      feeLevel: pref.feeLevel, divBase: pref.divBase,
      playerCash: pref.startCash || 500000000
    };
    world = new S.World(opts);
    selected = world.stocks[0];
    playerDayStart = world.player.equity();
    lastDay = world.day;
    basket = [];
    listSig = '';
    top1Sig = '';
    rowCache = {};
    setOppPrice();
    renderAll();
  }

  function playerEquity() {
    var p = world.player, v = p.cash;
    p.positions.forEach(function (pos) {
      var s = world.byId.get(pos.id);
      if (s) v += pos.qty * s.price;
    });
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
    if (!lastFrameTs) lastFrameTs = ts;
    var dt = Math.min(250, ts - lastFrameTs);
    lastFrameTs = ts;

    if (running && world) {
      var stepMs = PHASE_MS_1X / speed;
      phaseAcc += dt;
      var guard = 0;
      while (phaseAcc >= stepMs && guard++ < 240) {
        stepOnce();
        phaseAcc -= stepMs;
      }
    } else {
      phaseAcc = 0;
    }

    if (ts - lastRender > Math.max(16, 1000 / (pref.fps || 60))) {
      lastRender = ts;
      renderAll();
    }
    requestAnimationFrame(frame);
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

  function renderAll() {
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
    if (!$('fundPanel').classList.contains('hidden')) renderFund(true);
  }

  // ---------------------------------------------------------------- topbar
  function renderTopbar() {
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
  function renderStockHead() {
    var lang = I.getLang();
    // 正在看板块指数时，头部显示板块信息而不是某家公司
    if (viewSector) {
      var idx = world.sectorIdx && world.sectorIdx[viewSector];
      var nm = sectorName(viewSector);
      $('stName').textContent = nm;
      $('stCode').textContent = t('sectorIdxLabel');
      $('stSector').textContent = '';
      var bb0 = $('stBoard');
      bb0.textContent = '';
      bb0.className = 'board-tag';
      if (idx) {
        $('stPrice').textContent = idx.value.toFixed(1);
        var chgTxt = (idx.chg >= 0 ? '+' : '') + (idx.chg * 100).toFixed(2) + '%';
        $('stChg').textContent = chgTxt;
        $('stPrice').className = 'big-price ' + cls(idx.chg);
        $('stChg').className = 'big-chg ' + cls(idx.chg);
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
    var gated = s.minEquity > 0 && playerEquity() < s.minEquity;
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
    var items = [
      [t('open'), I.px(s.open === null || s.open === undefined ? s.prevClose : s.open)],
      [t('high'), I.px(s.high || s.price)],
      [t('low'), I.px(s.low || s.price)],
      [t('prevClose'), I.px(s.prevClose)],
      [t('volume'), fmtVol(s.volume)],
      [t('turnover'), I.money(s.turnover)],
      [t('pe'), pe ? pe.toFixed(1) : '—'],
      [t('pb'), pb ? pb.toFixed(2) : '—'],
      [t('marketCap'), I.money(s.price * s.shares)],
      [t('divYield'), (s.divYield() * 100).toFixed(2) + '%']
    ];
    var h = '';
    for (var i = 0; i < items.length; i++) {
      h += '<div class="stat"><span>' + items[i][0] + '</span><b>' + items[i][1] + '</b></div>';
    }
    $('stStats').innerHTML = h;

    // 快捷价按钮带上具体价格，省得自己去算（窄屏时只留数字）
    var lu = s.limitUp() / 100, ld = s.limitDown() / 100;
    $('btnLimitUp').innerHTML = '<span class="lb">' + t('limitUp') + ' </span>' + lu.toFixed(2);
    $('btnLimitDown').innerHTML = '<span class="lb">' + t('limitDown') + ' </span>' + ld.toFixed(2);
    $('btnLimitUp').title = t('limitUp') + ' ' + lu.toFixed(2);
    $('btnLimitDown').title = t('limitDown') + ' ' + ld.toFixed(2);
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
    var arr = (s.intraday || []).slice();
    // 刚开盘还没走过任何一格：用昨收和最新价凑两个点，别让画面空着
    if (arr.length < 2) arr = [s.prevClose, s.price];
    if (!arr.length) return;
    var base = s.prevClose || arr[0];
    var min = Math.min.apply(null, arr), max = Math.max.apply(null, arr);
    if (base < min) min = base;
    if (base > max) max = base;
    var pad = Math.max((max - min) * 0.15, base * 0.004);
    min -= pad; max += pad;
    var padR = 56, padB = 18;
    var plotW = w - padR, plotH = h - padB;
    function Y(p) { return plotH - (p - min) / (max - min) * (plotH - 6); }
    function X(i) { return arr.length > 1 ? i / (arr.length - 1) * plotW : 0; }

    ctx.strokeStyle = 'rgba(255,255,255,0.055)';
    ctx.fillStyle = 'rgba(160,175,195,0.75)';
    ctx.font = '11px ui-monospace, Menlo, monospace';
    for (var r = 0; r <= 4; r++) {
      var y = 6 + r * (plotH - 6) / 4;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      var pv = max - (max - min) * r / 4;
      ctx.fillText((pv / 100).toFixed(2), plotW + 6, y + 4);
    }
    // 昨收基准线
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255,206,84,0.55)';
    ctx.beginPath(); ctx.moveTo(0, Y(base)); ctx.lineTo(plotW, Y(base)); ctx.stroke();
    ctx.setLineDash([]);

    // 价格折线
    ctx.beginPath();
    for (var i = 0; i < arr.length; i++) {
      if (i === 0) ctx.moveTo(X(i), Y(arr[i])); else ctx.lineTo(X(i), Y(arr[i]));
    }
    ctx.strokeStyle = s.price >= base ? '#f5455c' : '#1fc49a';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    // 填充
    ctx.lineTo(X(arr.length - 1), plotH);
    ctx.lineTo(0, plotH);
    ctx.closePath();
    var g = ctx.createLinearGradient(0, 0, 0, plotH);
    g.addColorStop(0, s.price >= base ? 'rgba(245,69,92,0.22)' : 'rgba(31,196,154,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fill();
    // 最后一格的点
    ctx.beginPath();
    ctx.arc(X(arr.length - 1), Y(arr[arr.length - 1]), 2.6, 0, Math.PI * 2);
    ctx.fillStyle = s.price >= base ? '#f5455c' : '#1fc49a';
    ctx.fill();
  }

  // 板块指数走势（替代个股图，直到再点一只票）
  function drawSectorChart(cv) {
    var idx = world.sectorIdx && world.sectorIdx[viewSector];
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
    var chg = hist[0] > 0 ? last / hist[0] - 1 : 0;
    ctx.fillText(last.toFixed(1) + '  ' + (chg >= 0 ? '+' : '') + (chg * 100).toFixed(2) + '%', pl + 4 + ctx.measureText(name).width + 46, 12);
  }

  function renderChart() {
    var cv = $('chart');
    if (!cv || !selected) return;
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
    // 计算单元设置：独显全分辨率、集显 1.5x、纯 CPU 1x（像素越少，重绘越轻）
    var cap = pref.compute === 'cpu' ? 1 : (pref.compute === 'igpu' ? 1.5 : 2);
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

    var volH = Math.round(h * 0.18);
    var priceH = h - volH - 12;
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

    // 成交量
    var vy = priceH + 14;
    for (i = 0; i < n; i++) {
      var bb = hist[i];
      var vh = maxV > 0 ? (bb.v / maxV) * (volH - 4) : 0;
      var xv = X(i);
      ctx.fillStyle = bb.c >= bb.o ? 'rgba(245,69,92,0.55)' : 'rgba(31,196,154,0.5)';
      ctx.fillRect(xv - bodyW / 2, vy + (volH - 4) - vh, bodyW, Math.max(1, vh));
    }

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
  }

  // ---------------------------------------------------------------- detail tabs
  var detailSig = '';
  function renderDetail() {
    if (!selected) return;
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
      var nm = a.isFund ? a.name : (a.name || (lang === 'zh' ? '投资者 #' + a.id : 'Investor #' + a.id));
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
      [t('eps'), (s.epsTTM / 100).toFixed(3) + (I.getLang() === 'zh' ? ' 元' : '')],
      [t('bookValue'), (s.bookValue / 100).toFixed(2)],
      [t('pe'), pe ? pe.toFixed(2) : '—'],
      [t('pb'), s.bookValue > 0 ? (s.price / s.bookValue).toFixed(2) : '—'],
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

  function tapeHtml(s) {
    var tr = s.trades.slice(-22).reverse();
    var h = '<div class="tape-head"><span>时间</span><span>价格</span><span>数量</span></div>';
    for (var i = 0; i < tr.length; i++) {
      var x = tr[i];
      h += '<div class="tape-row"><span>' + fmtTick(x.t) + '</span>' +
        '<span class="' + (x.side === 'buy' ? 'up' : 'down') + '">' + I.px(x.price) + '</span>' +
        '<span>' + x.qty + '</span></div>';
    }
    if (!tr.length) h += '<div class="empty">' + t('empty') + '</div>';
    return h;
  }

  function fmtTick(tk) {
    var d = world.dateOf ? world.dateOf(tk) : null;
    return 'T' + tk;
  }

  function newsHtml(s) {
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
        '<span class="news-date">' + esc(n.date) + '</span></div>';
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
    else avail = t('positionValue') + ' ' + p.pos(s) + ' 股';
    var bg = $('btnSubmit');
    bg.textContent = side === 'buy' ? t('submitBuy') : t('submitSell');
    bg.className = 'btn btn-submit ' + side;
    $('ticketInfo').innerHTML = '<span>' + t('amount') + ' ' + I.money(amount) + '</span><span>' + avail + '</span>';
    var btns = document.querySelectorAll('.side-btn');
    for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('active', btns[i].dataset.side === side);
  }

  function tickInfo() {
    var s = selected;
    if (!s) return;
    var price = parseFloat($('inpPrice').value) || 0;
    var qty = parseInt($('inpQty').value, 10) || 0;
    $('ticketInfo').innerHTML = '<span>' + t('amount') + ' ' + I.money(Math.round(price * 100) * qty) +
      '</span><span>' + t('cash') + ' ' + I.money(world.player.cash) + '</span>';
  }

  function submitOrder() {
    var s = selected;
    if (!s) return;
    var price = Math.round((parseFloat($('inpPrice').value) || s.price / 100) * 100);
    var qty = Math.floor((parseInt($('inpQty').value, 10) || 0) / LOT) * LOT;
    if (qty < LOT) { toast(t('noShares')); return; }
    if (price <= 0) { toast(t('invalidPrice') || '—'); return; }
    var useFund = fundMode && world.fund && world.fund.state === 'open';
    var o = useFund
      ? world.fundOrder(s.id, side, price, qty, 'limit')
      : world.playerOrder(s.id, side, price, qty, 'limit');
    if (o && o.gated) {
      toast(t('gatedToast', { need: I.money(o.need), board: boardName(s.board) }));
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
      if (o) ok++; else fail++;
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
        box.innerHTML = '<div class="empty">' + t('noPositions') + '</div>';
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
    if (!p.orders.length) h = '<div class="empty">' + t('noOrders') + '</div>';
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
      var nm = me ? (lang === 'zh' ? '你' : 'You') : (n2.name || (lang === 'zh' ? '匿名投资者' : 'Anonymous'));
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
      var body = esc(lang === 'zh' ? n.zh : n.en);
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
    var nm = n.isPlayer ? (lang === 'zh' ? '你' : 'You') : (n.name || n.id);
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
      '<div><h2>' + esc(n.name || (lang === 'zh' ? '匿名投资者' : 'Anonymous')) + '</h2>' +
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
    $('profileModal').classList.add('open');
  }

  function shownDate(tick) {
    var days = Math.max(0, world.tick - tick);
    var d = new Date(world.date.getTime() - days * 86400000);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // ---------------------------------------------------------------- events
  function bind() {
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
    $('btnWatch').addEventListener('click', function () {
      if (!selected) return;
      if (watch[selected.id]) delete watch[selected.id];
      else watch[selected.id] = 1;
      saveWatch();
      renderStockHead();
      renderList();
      toast(watch[selected.id] ? t('addedWatch') : t('removedWatch'));
    });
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
    bindSeg('setCompute', function (v) { pref.compute = v; renderChart(); });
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
      var wan = cashFromSlider(parseInt(this.value, 10));
      pref.startCash = wan * 1e6;   // 万元 -> 分
      $('setCashVal').textContent = fmtWan(wan);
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
          var have = world.player.pos(selected);
          $('inpQty').value = Math.max(LOT, Math.floor(have * f / LOT) * LOT);
        }
        renderTicketInfo();
      });
    });
    $('inpPrice').addEventListener('input', tickInfo);
    $('inpQty').addEventListener('input', tickInfo);
    $('btnSubmit').addEventListener('click', submitOrder);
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
        $('inpQty').value = world.player.pos(s);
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
    var s = world.byId.get(id);
    if (!s) return;
    selected = s;
    viewSector = null;   // 点了个股就从板块走势切回来
    // 重统计（M、指数）平时是分批算的，玩家点开时强制刷一次，数字立刻是准的
    if (world.refreshStats) world.refreshStats();
    $('inpPrice').value = (oppPrice(s, side) / 100).toFixed(2);
    renderAll();
  }

  function applyStaticLang() {
    document.querySelectorAll('[data-i18n]').forEach(function (n) {
      var k = n.getAttribute('data-i18n');
      if (k) n.textContent = t(k);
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
    $(id).classList.remove('hidden');
    if (id === 'settingsPanel') syncSettingsUI();
    if (id === 'savePanel') renderSaveSlots();
    if (id === 'fundPanel') renderFund();
    if (id === 'coPanel') { renderCo(); bindCoPanel(); bindCoChange(); }
  }
  function closePanel(id) { $(id).classList.add('hidden'); }

  // 初始资金滑杆：0~1000 映射 500 万 ~ 1000 亿元（对数刻度，越往右跨度越大）
  var CASH_MIN = 500;          // 万元
  var CASH_MAX = 10000000;     // 万元（=1000 亿元）
  function cashFromSlider(t) {
    var v = CASH_MIN * Math.pow(CASH_MAX / CASH_MIN, t / 1000);
    if (v < 2000) return Math.round(v / 100) * 100;         // 万以下凑整到 100 万
    if (v < 100000) return Math.round(v / 1000) * 1000;     // 亿以下凑整到 1000 万
    return Math.round(v / 10000) * 10000;                   // 亿以上凑整到 1 亿
  }
  function sliderFromCash(wan) {
    var t = Math.log(wan / CASH_MIN) / Math.log(CASH_MAX / CASH_MIN);
    return Math.max(0, Math.min(1000, Math.round(t * 1000)));
  }
  function fmtWan(wan) {
    if (wan >= 10000) return (wan / 10000) + ' 亿';
    return wan + ' 万';
  }

  // 按本机核数/内存推荐一个 NPC 数量，直接作为默认值（不是提示）
  function recommendNpcs() {
    var cores = navigator.hardwareConcurrency || 4;
    var mem = navigator.deviceMemory || 8;
    var n = cores * 900;
    if (mem <= 4) n = Math.min(n, 3000);
    else if (mem <= 8) n = Math.min(n, 8000);
    return Math.max(1000, Math.min(8000, Math.round(n / 1000) * 1000));
  }

  function syncSettingsUI() {
    var segs = {
      setLang: pref.lang, setFps: String(pref.fps), setCompute: pref.compute,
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

    $('setCash').value = sliderFromCash(pref.startCash / 1e6);
    $('setCashVal').textContent = fmtWan(pref.startCash / 1e6);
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
      startCash: 500000000, npcCount: 3000, maxFunds: 10,
      ipo: true, delist: true, aggr: 1, event: 1,
      mood: 'neutral', allowShort: true, marginLevel: 1, feeLevel: 1, divBase: 0.6,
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
  async function packWorld() {
    var json = JSON.stringify(world.serialize());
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
        toast(t('saveQuota') || ('存档过大：' + r.why + '（可用"导出存档文件"）'));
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

  function tv(x) {    if (!x) return '';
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
      var can = eq >= S.COMPANY_MIN_EQUITY;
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
        '<input type="range" id="coCap" min="1" max="' + Math.max(1, Math.floor(Math.min(eq, world.player.cash) / 1e10)) + '" step="1" value="' +
        Math.min(2, Math.max(1, Math.floor(Math.min(eq, world.player.cash) / 1e10))) + '">' +
        '<b id="coCapVal">1亿</b></div>' +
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
        '<p class="set-note">' + t('coNeed', { need: I.money(S.COMPANY_MIN_EQUITY), have: I.money(eq) }) + '</p>' +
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
    var liveOrders = (co.orders || []).filter(function (x) { return x.status !== 'aborted'; });
    if (liveOrders.length) {
      h2 += '<div class="fund-sec"><h3>' + t('coOrdersTitle') + '</h3>' +
        '<div class="co-note" style="margin-bottom:6px">' + t('coOrdersHint') + '</div>';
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

    // 融资：增发要股东会通过，会稀释老股东
    var cdLeft = co.raiseCd ? Math.max(0, co.raiseCd - world.day) : 0;
    h2 += '<div class="fund-sec"><h3>' + t('coFinance') + '</h3>' +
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
        h2 += '<div class="div-card">' +
          '<div class="dc-top"><b>' + esc(d.name) + '</b>' +
          '<span class="dc-type">' + (I.getLang() === 'zh' ? (dt.zh || d.key) : (dt.en || d.key)) + ' · ' + t('coDeptLevel') + ' ' + lvl + '</span>' +
          '<span class="dc-cash">' + t('coDeptCash') + ' ' + I.money(d.cash || 0) + '</span></div>' +
          '<div class="dc-desc">' + (I.getLang() === 'zh' ? (dt.desc || '') : (dt.descEn || dt.desc || '')) + '</div>' +
          '<div class="co-act">' +
          '<input id="db_' + d.id + '" placeholder="' + t('coAmountWan') + '" value="' + Math.max(0, Math.round((d.budget || 0) / 1e6)) + '">' +
          '<span class="co-note">' + t('coPerQ') + '</span>' +
          '<input id="ds_' + d.id + '" placeholder="' + t('coPeople') + '" value="' + (d.staff || 0) + '">' +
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
      var stake = world.coStake();
      var seats = world.coSeats();
      var pw = world.coPowers();
      h2 += '<div class="fund-sec"><h3>' + t('coGov') + '</h3>' +
        '<div class="co-kv">' +
        '<div class="cell"><span>' + t('coStake') + '</span><b class="' + (stake >= 0.51 ? 'up' : '') + '">' + (stake * 100).toFixed(1) + '%</b></div>' +
        '<div class="cell"><span>' + t('coSeats') + '</span><b>' + seats + ' / 9</b></div>' +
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
        '</div>';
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
    });
    $('coCap').addEventListener('input', function () {
      $('coCapVal').textContent = (this.value / 1) + '亿';
    });
    $('coFloat').addEventListener('input', function () {
      $('coFloatVal').textContent = this.value + '%';
    });
    // 按注册资本给一个建议班底，玩家可改
    function suggestTeam() {
      var cap = (parseInt($('coCap').value, 10) || 1) * 1e10;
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
      var cap = (parseInt($('coCap').value, 10) || 1) * 1e10;
      var months = est.total > 0 ? Math.floor(cap / est.total) : 0;
      $('coTeamNote').textContent = t('coTeamNote', {
        n: est.staff, wage: I.money(est.wage), benefit: I.money(est.benefit),
        months: months
      });
    }
    suggestTeam();
    if ($('coCapVal')) $('coCapVal').textContent = $('coCap').value + '亿';
    refreshTeamNote();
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
      var cap = (parseInt($('coCap').value, 10) || 1) * 1e10;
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
      if (!res.ok) { toast(t('coFail_' + res.why) || res.why); return; }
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
  function boot() {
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
    } else {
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
        var r = world.foundCompany({
          name: t('coDefaultName'), sectors: ['tech', 'internet'],
          capital: 20000000000, float: 0.30
        });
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
    started = true;
    $('splash').classList.add('hidden');
    running = !!play;
    renderAll();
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
    world: function () { return world; },
    setRunning: function (v) { running = !!v; },
    step: stepOnce
  };
})();


