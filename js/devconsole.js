/* ============================================================================
 *  devconsole.js — 游戏内调试控制台（Ctrl+Shift+D 或 ?dev=1）
 *  只读优先：默认不改状态；`set` 才写。
 * ==========================================================================*/
(function () {
  'use strict';
  var HIST = [], HI = 0;

  // ---- 采样器：帧耗时 / 每 tick 耗时（环形缓冲，只在内存里）
  var SAMP = {
    fr: new Float64Array(240), fi: 0, fn: 0,
    tk: new Float64Array(240), ti: 0, tn: 0,
    lastFrame: 0, lastTick: -1, lastTickAt: 0, lastDay: -1,
    tpfSum: 0, tpfN: 0, tpfMax: 0
  };
  var SNAPS = [];
  var FROZEN = {};
  function pushRing(arr, idxKey, nKey, v) {
    SAMP[idxKey] = SAMP[idxKey] % arr.length;
    arr[SAMP[idxKey]] = v;
    SAMP[idxKey]++;
    if (SAMP[nKey] < arr.length) SAMP[nKey]++;
  }
  function samplesOf(arr, n) {
    var a = [];
    for (var i = 0; i < n; i++) a.push(arr[i]);
    return a;
  }
  function pct(a, p) {
    if (!a.length) return 0;
    var b = a.slice().sort(function (x, y) { return x - y; });
    var k = Math.min(b.length - 1, Math.max(0, Math.round((b.length - 1) * p)));
    return b[k];
  }
  function statLine(label, arr, n) {
    var a = samplesOf(arr, n);
    if (!a.length) return "  " + label + "  (无样本)";
    var max = 0; for (var i = 0; i < a.length; i++) if (a[i] > max) max = a[i];
    return "  " + label + "  p50 " + pct(a, 0.5).toFixed(1) + "ms  p95 " + pct(a, 0.95).toFixed(1) +
      "ms  max " + max.toFixed(1) + "ms  n=" + a.length;
  }
  (function frameLoop(ts) {
    var now = (typeof ts === "number") ? ts : performance.now();
    if (SAMP.lastFrame) pushRing(SAMP.fr, "fi", "fn", now - SAMP.lastFrame);
    SAMP.lastFrame = now;
    var w = null;
    try { w = W(); } catch (e) {}
    if (w && w.tick !== undefined) {
      if (SAMP.lastTick !== w.tick) {
        var d = (SAMP.lastTick >= 0) ? (w.tick - SAMP.lastTick) : 1;
        if (d > 0) { SAMP.tpfSum += d; SAMP.tpfN++; if (d > SAMP.tpfMax) SAMP.tpfMax = d; }
        if (SAMP.lastTick >= 0 && SAMP.lastTickAt && d === 1) pushRing(SAMP.tk, "ti", "tn", now - SAMP.lastTickAt);
        SAMP.lastTick = w.tick; SAMP.lastTickAt = now;
      }
      SAMP.lastDay = w.day;
    }
    requestAnimationFrame(frameLoop);
  })(performance.now());

  function W() {
    var a = window.__app;
    try { if (a && a.world) return a.world(); } catch (e) {}
    return window.__world || null;
  }
  function out(text) {
    var o = document.getElementById('devOut');
    if (!o) return;
    o.textContent += (o.textContent ? '\n' : '') + text;
    o.scrollTop = o.scrollHeight;
  }
  function ensure() {
    var p = document.getElementById('devPanel');
    if (p) return p;
    p = document.createElement('div');
    p.id = 'devPanel';
    p.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;height:44vh;z-index:99998;' +
      'background:rgba(10,14,20,.96);border:1px solid #2b3a4d;border-radius:8px;display:flex;' +
      'flex-direction:column;font:12px/1.5 Consolas,Menlo,monospace;color:#cfd8e3;box-shadow:0 8px 30px rgba(0,0,0,.6)';
    p.innerHTML =
      '<div style="display:flex;gap:8px;align-items:center;padding:6px 10px;border-bottom:1px solid #22303f">' +
      '<b style="color:#7fb0ff">DEV CONSOLE</b>' +
      '<span style="color:#6f7f90">co / npc / pools / perf / cache / chan / news / set / eval / help</span>' +
      '<span style="flex:1"></span><span id="devHint" style="color:#4f5f70"></span>' +
      '<a href="#" id="devClose" style="color:#9aa7b4;text-decoration:none">关闭 ×</a></div>' +
      '<div id="devOut" style="flex:1;overflow:auto;padding:8px 10px;white-space:pre-wrap"></div>' +
      '<div style="display:flex;gap:6px;padding:6px 10px;border-top:1px solid #22303f">' +
      '<span style="color:#5fbf8f">&gt;</span>' +
      '<input id="devIn" spellcheck="false" autocomplete="off" style="flex:1;background:#0b1118;border:1px solid #26364a;' +
      'border-radius:4px;color:#e8eef5;padding:5px 8px;font:12px Consolas,monospace"></div>';
    document.body.appendChild(p);
    p.querySelector('#devClose').onclick = function (e) { e.preventDefault(); p.style.display = 'none'; };
    var inp = p.querySelector('#devIn');
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { var v = inp.value.trim(); if (v) { HIST.push(v); HI = HIST.length; } inp.value = ''; out('> ' + v); try { out(exec(v)); } catch (err) { out('ERR ' + (err && err.message || err)); } }
      else if (e.key === 'ArrowUp') { if (HI > 0) { HI--; inp.value = HIST[HI] || ''; } e.preventDefault(); }
      else if (e.key === 'ArrowDown') { if (HI < HIST.length - 1) { HI++; inp.value = HIST[HI] || ''; } else { HI = HIST.length; inp.value = ''; } e.preventDefault(); }
      e.stopPropagation();
    });
    inp.addEventListener('keyup', function (e) { e.stopPropagation(); });
    return p;
  }
  function toggle(force) {
    var p = ensure();
    var show = force === undefined ? (p.style.display === 'none' || !p.style.display) : force;
    p.style.display = show ? 'flex' : 'none';
    if (show) { var i = document.getElementById('devIn'); if (i) i.focus(); }
    return show;
  }

  // ---------- 小工具
  function r(v, d) {
    if (typeof v === 'number') {
      if (!isFinite(v)) return String(v);
      var a = Math.abs(v);
      if (a >= 1e9) return (v / 1e9).toFixed(d === undefined ? 2 : d) + 'B';
      if (a >= 1e6) return (v / 1e6).toFixed(d === undefined ? 2 : d) + 'M';
      if (a >= 1e3) return (v / 1e3).toFixed(d === undefined ? 2 : d) + 'K';
      return v.toFixed(d === undefined ? 2 : d);
    }
    return v;
  }
  function money(c) {
    if (typeof c !== 'number') return c;
    var v = Math.abs(c) / 100, s = c < 0 ? '-' : '';
    if (v >= 1e9) return s + '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return s + '$' + (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return s + '$' + (v / 1e3).toFixed(2) + 'K';
    return s + '$' + v.toFixed(2);
  }
  function keys(o, n) { return o ? Object.keys(o).slice(0, n || 30).join(',') : '(none)'; }
  function fmtObj(o, depth) {
    depth = depth || 0;
    if (o === null || o === undefined) return String(o);
    if (typeof o === 'number') return r(o);
    if (typeof o !== 'object') return String(o);
    if (depth > 1) return Array.isArray(o) ? '[' + o.length + ' items]' : '{' + keys(o, 12) + '}';
    var parts = [];
    var ks = Object.keys(o).slice(0, 40);
    for (var i = 0; i < ks.length; i++) {
      var v = o[ks[i]];
      if (typeof v === 'object') parts.push('  ' + ks[i] + ': ' + (Array.isArray(v) ? '[' + v.length + ']' : '{' + keys(v, 10) + '}'));
      else parts.push('  ' + ks[i] + ': ' + fmtObj(v, depth + 1));
    }
    return '\n' + parts.join('\n');
  }

  // ---------- 命令
  function findStocks(w, q) {
    var all = w.stocks || (w.byId ? Array.from(w.byId.values()) : []);
    q = String(q || '').toLowerCase();
    return all.filter(function (s) {
      return !q || String(s.code).indexOf(q) === 0 || (s.zh || '').toLowerCase().indexOf(q) >= 0 || (s.en || '').toLowerCase().indexOf(q) >= 0;
    });
  }
  function fmtBook(book) {
    if (!book) return "-";
    var side = function (arr) {
      return (arr || []).filter(Boolean).slice(0, 5).map(function (o) {
        var q = (o.qty !== undefined ? o.qty : (o.size !== undefined ? o.size : (o.q !== undefined ? o.q : (o.vol !== undefined ? o.vol : (o.amount !== undefined ? o.amount : (o.left !== undefined ? o.left : o.n))))));
        return money(o.price) + "x" + (q === undefined ? "?" : r(q));
      }).join(" | ");
    };
    return "asks " + (side(book.asks) || "-") + "\n           bids " + (side(book.bids) || "-");
  }
  function dumpStock(w, s) {
    var price = s.price || 0, prev = (s.prevClose !== undefined ? s.prevClose : price);
    var chg = prev ? ((price - prev) / prev * 100) : 0;
    var lines = [
      "── " + s.zh + " (" + s.code + ") " + ((s.sectorDef && s.sectorDef.zh) || s.sector || "") + "   id " + s.id,
      "  price     " + money(price) + "   prevClose " + money(prev) + "  chg " + chg.toFixed(2) + "%",
      "  cap       " + money(price * (s.shares || 0)) + "   shares " + r(s.shares) + "  float " + r(s.floatShares),
      "  epsTTM    " + r(s.epsTTM || 0) + "   eps0 " + r(s.eps0 || 0) + "   bookValue " + money(s.bookValue || 0) + "   pe " + r(s.pe0 || 0),
      "  mood      " + r(s.sentiment || 0) + "  eventMul " + (s.eventMul || 1).toFixed(2) + "  drift " + r(s.drift || 0),
      "  volume    " + r(s.volume) + "  turnover " + money(s.dayTurnover || s.turnover),
      "  book      " + fmtBook(s.book),
      "  keys      " + keys(s, 26)
    ];
    if (s.company) lines.push("  company   cash " + money(s.company.cash) + "  debt " + money(s.company.debt) + "  staff " + s.company.staff);
    return lines.join("\n");
  }
  function dumpNpc(w, n) {
    return [
      '── NPC #' + n.id + '  ' + (n.name || '') + '  [' + (n.arch || n.type || '?') + '] ' + (n.style || ''),
      '  cash      ' + money(n.cash) + '   holdings ' + ((n.holdings && n.holdings.length) || 0) + '  orders ' + ((n.orders && n.orders.length) || 0),
      '  cashf      ' + money(n.freeCash || n.available || 0) + '  debt ' + money(n.debt || 0),
      '  keys      ' + keys(n, 30)
    ].join('\n');
  }

  function flowTagName(w, t) {
    if (!t) return '?';
    if (t === 'cb') return '央行';
    if (t === 'pool') return '蓄金池';
    if (t === 'retail') return '散户';
    if (t === 'corp') return '企业';
    if (t === 'holders') return '股东';
    if (t === 'borrower') return '借款方';
    if (t === 'burn') return '销毁';
    if (t === 'player') return '玩家';
    if (t === 'npc*') return '投资者';
    if (t.indexOf('bank') === 0) {
      var bid = t.indexOf(':') >= 0 ? t.slice(t.indexOf(':') + 1) : t.slice(4);
      if (w.bankById) { var b = w.bankById(bid); if (b) return '银行 ' + (b.zh || b.name || bid); }
      return '银行 ' + bid;
    }
    if (t.indexOf('stock:') === 0) {
      var sid = t.slice(6);
      if (w.byId) { var s = w.byId.get(sid); if (s) return s.code + ' ' + (s.zh || ''); }
      return sid;
    }
    if (t.indexOf('npc:') === 0) {
      var nid = t.slice(4), npcs = w.npcs || [];
      for (var i = 0; i < npcs.length; i++) if (String(npcs[i].id) === nid) return '#' + nid + ' ' + (npcs[i].name || '');
      return '#' + nid;
    }
    return t;
  }
  function tagMatch(t, tag) {
    if (!t) return false;
    if (t === tag) return true;
    if (tag === 'bank' && t.indexOf('bank') === 0) return true;
    if (tag === 'stock' && t.indexOf('stock:') === 0) return true;
    if (tag === 'npc' && t.indexOf('npc:') === 0) return true;
    return false;
  }
  function resolveFlowTag(w, arg) {
    if (!arg) return null;
    var a = String(arg).trim(), low = a.toLowerCase();
    if (low === 'cb' || low === 'mint' || low === '央行') return 'cb';
    if (low === 'pool' || low === 'gov' || low === '金库' || low === '蓄金池' || low === '蓄金') return 'pool';
    if (low === 'player' || low === '玩家') return 'player';
    if (low === 'retail' || low === '散户') return 'retail';
    if (low === 'corp' || low === '企业') return 'corp';
    if (low === 'burn' || low === '销毁') return 'burn';
    if (low === 'bank' || low === '银行') return 'bank';
    if (low === 'stock' || low === '公司') return 'stock';
    if (low === 'npc') return 'npc';
    var stocks = w.stocks || [], npcs = w.npcs || [], i, n, s;
    for (i = 0; i < stocks.length; i++) { s = stocks[i]; if (String(s.code) === a || (s.zh && s.zh === a)) return 'stock:' + s.code; }
    for (i = 0; i < npcs.length; i++) { n = npcs[i]; if (String(n.id) === a || (n.name && n.name === a)) return 'npc:' + n.id; }
    for (i = 0; i < stocks.length; i++) { s = stocks[i]; if ((s.zh && s.zh.indexOf(a) >= 0) || (s.en && s.en.toLowerCase().indexOf(low) >= 0)) return 'stock:' + s.code; }
    for (i = 0; i < npcs.length; i++) { n = npcs[i]; if (n.name && n.name.indexOf(a) >= 0) return 'npc:' + n.id; }
    return null;
  }

  function exec(line) {
    var w = W();
    var sp = line.indexOf(' ');
    var cmd = (sp < 0 ? line : line.slice(0, sp)).trim();
    var arg = sp < 0 ? '' : line.slice(sp + 1).trim();
    if (!cmd) return '';
    if (cmd === 'help') return [
      'help                这一页',
      'world               世界总览（tick/day/统计）',
      'co [代码/名称]       公司详情，留空列前 10 家',
      'npc [id/名字]        NPC 详情，留空列前 10 个',
      'pools               资金池 + 货币守恒差额',
      'perf                帧率/每 tick 耗时/通道',
      'cache               各处缓存规模',
      'chan                通道与阶段表',
      'news [n]            最近 n 条新闻原文',
      'orders <代码>       盘口五档 + 最近成交',
      'conserve            货币守恒采样（Mdiff）',
      'flow [实体]          资金流向链（每笔钱的出入，如 flow pool / flow 600101）',
      'prof [n]            微剖析：逐方法耗时排名（默认 200 tick）',
      'freeze <模块>|off   冻结匹配的方法（让某段逻辑彻底不跑）',
      'why <npcId>         这个 NPC 的决策输入信号',
      'snap / restore      存档快照与回滚（内存只留 1 份）',
      'ff <n>              快进 n 个 tick（同步阻塞）',
      'npcagg              按原型聚合 NPC',
      'errors              所有被 try/catch 吞掉的异常',
      'save                serialize 体积与耗时',
      'set <path> <json>   写数据，如 set player.cash 100000000',
      'eval <表达式>        在当前 world 作用域里求值'
    ].join('\n');
    if (!w) return 'world 还没创建（先开新游戏或读档）';
    if (cmd === 'world') {
      var st = w.stats || {};
      return ['world  tick ' + w.tick + '  day ' + w.day + '  phase ' + w.phase + '/' + (w.phases || 24),
        '  stocks ' + (w.stocks ? w.stocks.length : '?') + '  npcs ' + (w.npcs ? w.npcs.length : '?') + '  news ' + ((w.news && w.news.length) || 0),
        '  money  ' + money(st.moneySupply) + '  index ' + r(st.index || w.index),
        '  keys   ' + keys(w, 40)].join('\n');
    }
    if (cmd === 'co') {
      var list = findStocks(w, arg);
      if (!list.length) return '没找到：' + arg;
      if (!arg) return list.slice(0, 10).map(function (s) { return s.code + ' ' + s.zh + '  ' + money(s.price); }).join('\n');
      return dumpStock(w, list[0]);
    }
    if (cmd === 'npc') {
      var npcs = w.npcs || [];
      if (!arg) return npcs.slice(0, 10).map(function (n) { return '#' + n.id + ' ' + (n.name || '') + '  ' + money(n.cash); }).join('\n');
      var hit = npcs.filter(function (n) { return String(n.id) === arg || (n.name || '').indexOf(arg) >= 0; })[0];
      return hit ? dumpNpc(w, hit) : '没找到 NPC：' + arg;
    }
    if (cmd === 'pools') {
      var p = w.pools || {};
      var total = 0, ks = Object.keys(p);
      for (var i = 0; i < ks.length; i++) total += (p[ks[i]] || 0);
      var diff = (w._totalMoney ? w._totalMoney() : 0) - ((w.stats && w.stats.moneySupply) || 0);
      return '  pools     ' + keys(p, 20) + '\n  household ' + money(p.household || 0) +
        '\n  sum(pools)' + money(total) + '  （不含玩家/公司/NPC 手上现金）' + '\n  supply    ' + money((w.stats && w.stats.moneySupply) || 0) +
        '\n  Mdiff     ' + money(diff) + (Math.abs(diff) < 1 ? '  OK' : '  ⚠');
    }
    if (cmd === 'perf') {
      var lines = [];
      var tm = (w.stats && w.stats.tickMs) || null;
      if (tm && tm.length) {
        var a = tm.slice();
        lines.push(statLine('tick(cpu)', a, a.length));
        lines.push('  最近一次 ' + (w.stats.tickMsLast || 0).toFixed(2) + 'ms   样本 ' + a.length + '  累计 tick ' + (w.tick || 0));
      } else lines.push('  tick(cpu)  (无样本，先跑几步)');
      ['openDay', 'mmQuote', 'rest'].forEach(function (k) {
        var arr2 = w.stats && w.stats['st_' + k];
        if (arr2 && arr2.length) lines.push(statLine('stage ' + k, arr2, arr2.length));
      });
      var ttl = (w.stats && w.stats.tickMsLast) || 0;
      lines.push('  ' + (ttl > 8 ? '⚠ ' : '') + '本次 tick ' + ttl.toFixed(2) + 'ms（60fps 预算 16.7ms）');
      lines.push(statLine('frame  ', SAMP.fr, SAMP.fn));
      var tpf = SAMP.tpfN ? (SAMP.tpfSum / SAMP.tpfN) : 0;
      lines.push('  tick ' + (w.tick || 0) + '   day ' + (w.day || 0) + '   phase ' + (w.phase || 0) + '/' + (w.phases || 24) +
        '   ticks/帧 ' + tpf.toFixed(2) + ' 峰值 ' + SAMP.tpfMax);
      return lines.join('\n');
    }
    if (cmd === 'prof') {
      var pn = parseInt(arg, 10) || 200;
      var proto = Object.getPrototypeOf(w);
      var names2 = Object.getOwnPropertyNames(proto).filter(function (k) {
        return /^_?(npc|match|execute|event|etf|dividend|board|salary|readNews|quote)/i.test(k) && typeof proto[k] === 'function' && k !== '_mark' && k !== '_news';
      });
      var saved2 = {}, spent = {};
      names2.forEach(function (k) {
        var orig = proto[k];
        saved2[k] = orig;
        proto[k] = function () {
          var t0 = performance.now();
          try { return orig.apply(this, arguments); }
          finally { spent[k] = (spent[k] || 0) + (performance.now() - t0); }
        };
      });
      var tAll = performance.now();
      for (var qi = 0; qi < pn; qi++) w.step();
      tAll = performance.now() - tAll;
      names2.forEach(function (k) { proto[k] = saved2[k]; });
      var rows2 = Object.keys(spent).sort(function (a, b) { return spent[b] - spent[a]; });
      var lines2 = ['  ' + pn + ' tick 共 ' + tAll.toFixed(0) + 'ms（平均 ' + (tAll / pn).toFixed(2) + 'ms/tick）'];
      rows2.slice(0, 10).forEach(function (k, i) {
        var ms = spent[k], pct = ms / tAll * 100;
        lines2.push('  ' + String(i + 1).padStart(2) + '. ' + k.padEnd(26) + ms.toFixed(1).padStart(8) + 'ms  ' + pct.toFixed(1).padStart(5) + '%  ' + (ms / pn).toFixed(3) + 'ms/tick');
      });
      return lines2.join('\n');
    }
    if (cmd === 'freeze') {
      var proto2 = Object.getPrototypeOf(w);
      if (!arg || arg === 'list') {
        var ks2 = Object.keys(FROZEN);
        return ks2.length ? '  已冻结：' + ks2.join(', ') : '  没有冻结任何模块（用法：freeze npc / etf / events / board / off）';
      }
      if (arg === 'off') {
        var back = 0;
        Object.keys(FROZEN).forEach(function (k) { proto2[k] = FROZEN[k]; delete FROZEN[k]; back++; });
        return '  已恢复 ' + back + ' 个方法';
      }
      var hit2 = Object.getOwnPropertyNames(proto2).filter(function (k) { return new RegExp(arg, 'i').test(k) && typeof proto2[k] === 'function' && !FROZEN[k] && k !== '_mark' && k !== '_news'; });
      hit2.forEach(function (k) { FROZEN[k] = proto2[k]; proto2[k] = function () { return undefined; }; });
      return hit2.length ? '  已冻结：' + hit2.join(', ') + '\n  恢复用 freeze off' : '  没有方法匹配 ' + arg;
    }
    if (cmd === 'why') {
      var nn2 = parseInt(arg, 10);
      var nx = isNaN(nn2) ? null : (w.npcs || []).filter(function (x) { return x.id === nn2; })[0];
      if (!nx) return '  用法：why <npcId>（先 npc 列前 10 个）';
      var eq = nx.equity ? nx.equity() : 0;
      var tgt = -1, posv = 0;
      if (nx.positions && nx.positions.forEach) nx.positions.forEach(function (p2) { posv += (p2.qty || 0) * 1; });
      return [
        '  #' + nx.id + ' ' + (nx.name || '') + '  原型 ' + (nx.arch || nx.type || '?'),
        '  现金 ' + money(nx.cash) + '   权益 ' + money(eq) + '   持仓项 ' + ((nx.positions && nx.positions.size) || (nx.holdings && nx.holdings.length) || 0),
        '  情绪 ' + (nx.sentiment != null ? nx.sentiment : '-') + '   目标仓位 ' + (tgt < 0 ? '未知' : tgt) + '   已停发工资 ' + !!nx.wageOff,
        '  说明：这里只列 NPC 的当前输入信号；具体「为什么这一 tick 下单」没有逐笔记录，',

        '        要看行为请用 orders <代码> 看它在盘口留下的挂单。'
      ].join('\n');
    }
    if (cmd === 'snap') {
      var o = (typeof w.serialize === 'function') ? w.serialize() : null;
      if (!o) return '  这个 World 没有 serialize()，无法快照';
      var txt = JSON.stringify(o);
      SNAPS.length = 0; SNAPS.push(txt);
      return '  已快照 ' + (txt.length / 1024).toFixed(0) + 'KB  day ' + w.day + ' tick ' + w.tick;
    }
    if (cmd === 'restore') {
      if (!SNAPS.length) return '  没有快照，先 snap';
      var nw = w.constructor.deserialize(JSON.parse(SNAPS[0]));
      Object.assign(w, nw);
      return '  已回滚：day ' + w.day + ' tick ' + w.tick;
    }
    if (cmd === 'ff') {
      var nn = parseInt(arg, 10);
      if (!(nn > 0 && nn <= 20000)) return '  用法：ff <1..20000>（同步阻塞）';
      var tf = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      for (var fi = 0; fi < nn; fi++) w.step();
      var te = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      return '  快进 ' + nn + ' tick，用时 ' + (te - tf).toFixed(0) + 'ms → day ' + w.day + ' tick ' + w.tick;
    }
    if (cmd === 'conserve') {
      var ms = (w.stats && w.stats.mdiff) || [];
      if (!ms.length) return '  还没有采样（每 8 个 tick 取一次）';
      var worst = 0, sum = 0;
      for (var i = 0; i < ms.length; i++) { sum += ms[i]; if (Math.abs(ms[i]) > Math.abs(worst)) worst = ms[i]; }
      return '  Mdiff 样本 ' + ms.length + '  最新 ' + money(ms[ms.length - 1]) +
        '  平均 ' + money(sum / ms.length) + '  最差 ' + money(worst) +
        '\n  历史最差 ' + money((w.stats && w.stats.mdiffWorst) || 0) + (Math.abs(worst) < 1 ? '   ✓ 守恒' : '   ⚠ 有漂移');
    }
    if (cmd === 'flow') {
      var flog = w.flowLog || [];
      if (!arg) {
        var ff = w.flows || {}, cc = w.cum || {};
        var lines = ['── 资金流向（本期 flows / 累计 cum）'];
        lines.push('  本期: ' + (Object.keys(ff).map(function (k) { return k + '=' + money(ff[k]); }).join('  ') || '(空)'));
        lines.push('  累计: ' + (Object.keys(cc).map(function (k) { return k + '=' + money(cc[k]); }).join('  ') || '(空)'));
        lines.push('  流水样本 ' + flog.length + (w.flowDropped ? '（已丢弃 ' + w.flowDropped + ' 条）' : '') + '   — flow <实体> 看明细');
        lines.push('  实体：cb / pool / player / bank / stock:代码 / npc:id / 散户 / 企业 / 销毁');
        return lines.join('\n');
      }
      if (!flog.length) return '  还没有流水样本（先跑几个 tick）';
      var ftag = resolveFlowTag(w, arg);
      if (!ftag) return '  没识别出实体：' + arg + '（试 cb/pool/player/bank/600101/散户/企业/销毁）';
      var frows = [];
      for (var fi = flog.length - 1; fi >= 0 && frows.length < 40; fi--) {
        var fe = flog[fi];
        var fIn = tagMatch(fe.o, ftag), fOut = tagMatch(fe.f, ftag);
        if (!fIn && !fOut) continue;
        frows.push('  ' + String(fe.t).padStart(6) + ' ' + (fOut ? '出' : '入') + ' ' + money(fe.a).padStart(11) + ' ' +
          String(fe.w || '').padEnd(13) + '  ' + flowTagName(w, fe.f) + ' → ' + flowTagName(w, fe.o));
      }
      if (!frows.length) return '  实体 ' + arg + '（tag=' + ftag + '）没有流水记录';
      return '── ' + arg + ' 最近 ' + frows.length + ' 条流水（tick 出/入 金额 原因 路径）\n' + frows.join('\n');
    }
    if (cmd === 'npcagg') {
      var byArch = {};
      var npcs2 = w.npcs || [];
      for (var k = 0; k < npcs2.length; k++) {
        var n2 = npcs2[k];
        var key = n2.arch || n2.type || '?';
        var g = byArch[key] || (byArch[key] = { n: 0, cash: 0, ord: 0, wageOff: 0 });
        g.n++; g.cash += (n2.cash || 0); g.ord += ((n2.orders && n2.orders.length) || 0);
        if (n2.wageOff) g.wageOff++;
      }
      var rows = Object.keys(byArch).sort(function (a, b) { return byArch[b].n - byArch[a].n; });
      return rows.map(function (r) {
        var g2 = byArch[r];
        return '  ' + r.padEnd(14) + 'x' + String(g2.n).padStart(5) + '  现金 ' + money(g2.cash).padStart(11) +
          '  挂单 ' + String(g2.ord).padStart(5) + '  已停发 ' + g2.wageOff;
      }).join('\n');
    }
    if (cmd === 'errors') {
      var es = [];
      ['__frameErr', '__dbgErr', '__newWorldErr', '__bootErr', '__etfErr', '__costErr', '__levErr'].forEach(function (k) {
        if (window[k]) es.push('  ' + k + ': ' + window[k]);
      });
      if (w.__etfErr) es.push('  world.__etfErr: ' + w.__etfErr);
      return es.length ? es.join('\n') : '  没有任何被吞掉的异常 ✓';
    }
    if (cmd === 'orders') {
      var st = findStocks(w, arg)[0];
      if (!st) return '没找到：' + arg;
      var bk = st.book || {};
      var tr = (st.tape || st.trades || w.tapes && w.tapes[st.id] || []).slice(-8).reverse();
      return '── ' + st.zh + ' 盘口\n  ' + fmtBook(bk) + '\n  最近成交 ' + (tr.length ? tr.map(function (t) {
        return (t.day !== undefined ? 'D' + t.day + ' ' : '') + money(t.price) + 'x' + r(t.qty || t.size || t.vol);
      }).join(' | ') : '(无)');
    }
    if (cmd === 'save') {
      var t0 = performance.now();
      var txt = '';
      try { txt = JSON.stringify(w.serialize ? w.serialize() : w); } catch (e) { return 'serialize 失败：' + (e && e.message || e); }
      var dt = performance.now() - t0;
      return '  serialize ' + (txt.length / 1024).toFixed(0) + 'KB  用时 ' + dt.toFixed(1) + 'ms';
    }
    if (cmd === 'cache') {
      var c = [];
      ['forumCache', 'chartCache', 'news', 'events', 'orders'].forEach(function (k) {
        var v = w[k]; if (v && v.length !== undefined) c.push('  ' + k.padEnd(12) + v.length);
      });
      return c.join('\n') || '  (未发现常见缓存字段)\n  keys ' + keys(w, 40);
    }
    if (cmd === 'chan') {
      var list2 = w.channels || w.chan || null;
      return list2 ? fmtObj(list2, 0) : '  (world 没有 channels 字段)\n  相关键: ' + Object.keys(w).filter(function (k) { return /chan|pipe|phase|layer/i.test(k); }).join(',');
    }
    if (cmd === 'news') {
      var n = parseInt(arg, 10) || 8;
      var arr = (w.news || []).slice(-n).reverse();
      return arr.map(function (x) { return 'D' + x.day + ' [' + (x.kind || '') + '] ' + (x.zh || x.en || ''); }).join('\n') || '(无新闻)';
    }
    if (cmd === 'set') {
      var m = arg.match(/^(\S+)\s+([\s\S]+)$/);
      if (!m) return '用法：set <path> <json>，例：set player.cash 100000000';
      var path = m[1].split('.'), val;
      try { val = JSON.parse(m[2]); } catch (e) { val = m[2]; }
      var obj = (path[0] === 'world') ? (path.shift(), w) : w;
      for (var j = 0; j < path.length - 1; j++) { obj = obj[path[j]]; if (!obj) return '路径断了：' + path.slice(0, j + 1).join('.'); }
      var old = obj[path[path.length - 1]];
      obj[path[path.length - 1]] = val;
      return '  ' + path.join('.') + ': ' + fmtObj(old, 1) + ' → ' + fmtObj(val, 1);
    }
    if (cmd === 'eval') {
      var f = new Function('world', 'return (' + arg + ');');
      return fmtObj(f(w), 0);
    }
    return '未知命令：' + cmd + '（help 看列表）';
  }

  // ?dev=1&auto=1 : 自动点「新游戏」并在世界就绪后执行 devcmd（自动化调试用）
  function autoStart(cb) {
    var t0 = Date.now();
    (function poll() {
      if (W()) { cb(); return; }
      if (Date.now() - t0 > 15000) { out("autoStart 超时：world 仍未创建"); return; }
      var btns = document.querySelectorAll("button, .btn, .menu-btn");
      for (var i = 0; i < btns.length; i++) {
        if ((btns[i].textContent || "").trim() === "新游戏" && btns[i].offsetParent !== null) { btns[i].click(); break; }
      }
      setTimeout(poll, 300);
    })();
  }
  window.dev = { exec: exec, toggle: toggle, world: W, ensure: ensure };
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.shiftKey && (e.key === 'D' || e.key === 'd')) { e.preventDefault(); toggle(); }
  });
  window.addEventListener('load', function () {
    if (/[?&]dev=1/.test(location.search)) {
      ensure(); toggle(true); out('DEV ready. 输入 help 开始。');
      var m = location.search.match(/[?&]devcmd=([^&]+)/);
      if (m) {
        var cmd = decodeURIComponent(m[1].replace(/\+/g, ' '));
        var run = function () { out('> ' + cmd); try { out(exec(cmd)); } catch (e) { out('ERR ' + (e && e.message || e)); } };
        if (W() || !/[?&]auto=1/.test(location.search)) run(); else autoStart(run);
      }
    }
  });
})();
