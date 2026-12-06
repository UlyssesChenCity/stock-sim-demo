/* 指数 ETF 条：只在看指数/板块时出现，读写都在世界对象里 */
(function () {
  'use strict';
  var BAR = null, lastKey = null, busy = false;

  function W() { var A = window.__app; return A && A.world ? A.world() : null; }
  function VS() { var A = window.__app; return A && A.viewSector ? A.viewSector() : null; }
  function L() { var A = window.__app; return A && A.I ? A.I.getLang() : 'zh'; }
  function T(zh, en) { return L() === 'en' ? en : zh; }

  // 板块/大盘的「丰富参数」行：涨跌家数、涨跌停、成交额、换手、领涨领跌、PE 中位数
  function statsLine(world, key) {
    var I = window.__app.I;
    var list = world.stocks.filter(function (s) {
      if (s.removed) return false;
      return key === '__index' ? true : s.sector === key;
    });
    if (!list.length) return '';
    var up = 0, down = 0, lu = 0, ld = 0, turn = 0, cap = 0;
    var best = null, worst = null, pes = [];
    list.forEach(function (s) {
      var chg = s.change ? s.change() : 0;
      if (chg > 0.0001) up++; else if (chg < -0.0001) down++;
      var lp = s.limitPct || 0.1;
      if (chg >= lp - 0.0015) lu++;
      if (chg <= -lp + 0.0015) ld++;
      turn += s.dayTurnover || 0;
      cap += (s.price || 0) * (s.floatShares || s.shares || 0);
      if (!best || chg > best.chg) best = { s: s, chg: chg };
      if (!worst || chg < worst.chg) worst = { s: s, chg: chg };
      if (s.epsTTM > 0) pes.push(s.price / s.epsTTM);
    });
    pes.sort(function (a, b) { return a - b; });
    var peMed = pes.length ? pes[Math.floor(pes.length / 2)] : 0;
    var to = cap > 0 ? turn / cap : 0;
    var nm = function (s) { return I.getLang() === 'zh' ? s.zh : s.en; };
    var pc = function (x) { return (x * 100).toFixed(2) + '%'; };
    return '<div class="etf-stat">' +
      '<span>上涨 <b class="up">' + up + '</b></span>' +
      '<span>下跌 <b class="down">' + down + '</b></span>' +
      '<span>涨停 <b class="up">' + lu + '</b></span>' +
      '<span>跌停 <b class="down">' + ld + '</b></span>' +
      '<span>成交额 <b>' + I.money(turn) + '</b></span>' +
      '<span>换手 <b>' + pc(to) + '</b></span>' +
      '<span>PE中位 <b>' + (peMed > 0 ? peMed.toFixed(1) : '—') + '</b></span>' +
      '<span>领涨 <b class="up">' + nm(best.s) + ' ' + pc(best.chg) + '</b></span>' +
      '<span>领跌 <b class="down">' + nm(worst.s) + ' ' + pc(worst.chg) + '</b></span>' +
      '</div>';
  }

  function ensureBar() {
    if (BAR && document.body.contains(BAR)) return BAR;
    var ticket = document.querySelector('.ticket');
    if (!ticket || !ticket.parentNode) return null;
    BAR = document.createElement('div');
    BAR.id = 'etfBar';
    BAR.className = 'etf-bar';
    BAR.addEventListener('click', onClick);
    ticket.parentNode.insertBefore(BAR, ticket);
    return BAR;
  }

  // 快捷比例：按现金（申购/买入）或持仓份额（卖出）折算，取代固定 5000 份
  function fracOfCash(w, f) { return Math.floor(Math.max(0, (w.player && w.player.cash) || 0) * f); }
  function fracOfUnits(w, key, f) { return Math.floor(Math.max(0, w.etfUnitsOf ? w.etfUnitsOf(w.player, key) : 0) * f); }

  function onClick(ev) {
    var t = ev.target.closest ? ev.target.closest('[data-etf]') : null;
    if (!t || busy) return;
    var w = W(); if (!w) return;
    var key = t.getAttribute('data-key');
    var act = t.getAttribute('data-etf');
    var frac = parseFloat(t.getAttribute('data-frac') || '0');
    busy = true;
    try {
      if (act === 'create' || act === 'redeem') {
        if (act === 'redeem') {
          var all = fracOfUnits(w, key, 1);
          if (!(all > 0)) { toast(T('没有可赎回的份额', 'no units to redeem')); return; }
          var rr = w.etfRedeem(w.player, key, all);
          toast(rr && rr.ok ? T('赎回已受理，T+1 到账', 'redemption accepted, T+1')
                            : T('失败了：', 'failed: ') + ((rr && rr.why) || ''));
          return;
        }
        var inp = document.getElementById('etfAmt');
        var v = parseFloat((inp && inp.value) || '0');
        if (!(v > 0)) { toast(T('请输入申购金额（$）', 'enter amount ($)')); return; }
        var r = w.etfCreate(w.player, key, Math.round(v * 100));   // $ → 分
        toast(r && r.ok ? T('申购已受理，收盘按净值确认', 'order accepted, settle at close')
                        : T('失败了：', 'failed: ') + ((r && r.why) || ''));
      } else if (act === 'f_create') {
        // 按现金比例把金额填进输入框（单位 $）
        var amtCents = fracOfCash(w, frac);
        var box = document.getElementById('etfAmt');
        if (box) box.value = (amtCents / 100).toFixed(0);
      } else if (act === 'f_buy' || act === 'buy') {
        var cash = frac > 0 ? fracOfCash(w, frac) : Math.min(fracOfCash(w, 1), 500000);
        var ask = (w.etfState(key).ask || 0);
        var units = ask > 0 ? Math.floor(cash / ask) : 0;
        if (units <= 0) { toast(T('可用资金不足一份', 'not enough cash for one unit')); return; }
        var rb = w.etfTrade(w.player, key, 'buy', units);
        toast(rb.ok ? T('买入 ' + units + ' 份 @', 'bought ' + units + ' @ ') + (rb.price / 100).toFixed(2)
                    : T('失败了：', 'failed: ') + rb.why);
      } else if (act === 'f_sell' || act === 'sell') {
        var mine = w.etfUnitsOf ? w.etfUnitsOf(w.player, key) : 0;
        var u2 = frac > 0 ? Math.floor(mine * frac) : mine;
        if (!(u2 > 0)) { toast(T('没有可卖的份额', 'no units to sell')); return; }
        var rs = w.etfTrade(w.player, key, 'sell', u2);
        toast(rs.ok ? T('卖出 ' + u2 + ' 份 @', 'sold ' + u2 + ' @ ') + (rs.price / 100).toFixed(2)
                    : T('失败了：', 'failed: ') + rs.why);
      }
    } catch (e) { toast('ERR ' + ((e && e.message) || e)); }
    finally { busy = false; setTimeout(render, 60); }
  }

  function toast(msg) {
    var A = window.__app;
    if (A && A.toast) return A.toast(msg);
    var d = document.getElementById('etfToast');
    if (!d) { d = document.createElement('div'); d.id = 'etfToast'; d.className = 'etf-toast'; document.body.appendChild(d); }
    d.textContent = msg; d.classList.add('on');
    clearTimeout(d._t); d._t = setTimeout(function () { d.classList.remove('on'); }, 1800);
  }

  function fracBtns(key, act, title) {
    return '<span class="etf-frac">' +
      '<button class="btn-mini" data-etf="' + act + '" data-frac="0.25" data-key="' + key + '">1/4</button>' +
      '<button class="btn-mini" data-etf="' + act + '" data-frac="0.33" data-key="' + key + '">1/3</button>' +
      '<button class="btn-mini" data-etf="' + act + '" data-frac="0.5" data-key="' + key + '">1/2</button>' +
      '<button class="btn-mini" data-etf="' + act + '" data-frac="1" data-key="' + key + '">' + T('全仓', 'All') + '</button>' +
      '</span>';
  }

  function render() {
    var w = W(), key = VS();
    var bar = ensureBar();
    if (!bar) return;
    if (!w || !key) { bar.style.display = 'none'; lastKey = null; return; }
    bar.style.display = '';
    if (!w.etfState) { bar.innerHTML = '<span class="etf-na">ETF 未启用</span>'; return; }
    var st = w.etfState(key);
    var mine = w.etfUnitsOf ? w.etfUnitsOf(w.player, key) : 0;
    var prem = st.premium * 100;
    var navY = st.nav / 100, bidY = st.bid / 100, askY = st.ask / 100;
    bar.innerHTML =
      statsLine(w, key) +
      '<div class="etf-hd">' +
        '<b class="etf-nm">' + (st.name || key) + '</b>' +
        '<span class="etf-kv">净值 <b>' + navY.toFixed(3) + '</b></span>' +
        '<span class="etf-kv">盘口 <b>' + bidY.toFixed(3) + ' / ' + askY.toFixed(3) + '</b></span>' +
        '<span class="etf-kv ' + (prem >= 0 ? 'up' : 'down') + '">溢价 ' + (prem >= 0 ? '+' : '') + prem.toFixed(2) + '%</span>' +
        '<span class="etf-kv">成分 <b>' + st.members + '</b></span>' +
        '<span class="etf-kv">我的份额 <b>' + mine.toFixed(0) + '</b></span>' +
      '</div>' +
      '<div class="etf-ops">' +
        '<span class="etf-lbl">' + T('申购', 'Subscribe') + '</span>' +
        '<span class="etf-cash">$<input id="etfAmt" class="etf-inp" type="number" min="0" step="1" placeholder="' + T('金额', 'amount') + '"></span>' +
        fracBtns(key, 'f_create') +
        '<button class="btn-mini" data-etf="create" data-key="' + key + '">' + T('申购', 'Subscribe') + '</button>' +
        '<button class="btn-mini" data-etf="redeem" data-key="' + key + '">' + T('赎回全部', 'Redeem all') + '</button>' +
        '<span class="etf-sep"></span>' +
        '<span class="etf-lbl">' + T('二级', 'Secondary') + '</span>' +
        fracBtns(key, 'f_buy') +
        '<button class="btn-mini" data-etf="buy" data-key="' + key + '">' + T('买', 'Buy') + '</button>' +
        fracBtns(key, 'f_sell') +
        '<button class="btn-mini" data-etf="sell" data-key="' + key + '">' + T('卖', 'Sell') + '</button>' +
        '<span class="etf-tip">' + T('申购按收盘净值确认；赎回 T+1 到账；盘口可即时成交；指数不提供杠杆',
                                     'primary settles at close NAV; redemption T+1; secondary fills instantly; no leverage on index') + '</span>' +
      '</div>';
  }

  setInterval(function () { try { render(); } catch (e) { window.__etfUiErr = e && e.message; } }, 500);
})();
