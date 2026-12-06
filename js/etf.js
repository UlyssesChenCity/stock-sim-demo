/* 指数 ETF 条：只在看指数/板块时出现，读写都在世界对象里 */
(function () {
  'use strict';
  var BAR = null, busy = false;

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

  function cashOf(w) { return Math.max(0, (w.player && w.player.cash) || 0); }
  function unitsOf(w, key) { return w.etfUnitsOf ? w.etfUnitsOf(w.player, key) : 0; }
  function amountBox() { return document.getElementById('etfAmt'); }

  /* 输入框里的「金额」单位是美元；空着或不填 = 用全部持仓（赎回/卖出时） */
  function amountCents() {
    var box = amountBox();
    var v = parseFloat((box && box.value) || '0');
    return isFinite(v) && v > 0 ? Math.round(v * 100) : 0;
  }

  /* 把世界返回的 why 翻译成人话，带上需要的数字（否则用户只看到"失败了："） */
  function whyText(r) {
    var why = (r && r.why) || '';
    var I = window.__app.I;
    if (why === 'small') return T('最小申购 ' + I.money(r.need || 1000000), 'min ' + I.money(r.need || 1000000));
    if (why === 'cash') return T('可用资金不足', 'not enough cash');
    if (why === 'depth') {
      if (!r.max) return T('盘口暂时没有对手量，可先申购建立流动性', 'no counterparty size yet — subscribe first to build liquidity');
      return T('盘口深度不足，最多 ' + r.max + ' 份', 'not enough depth, max ' + r.max);
    }
    if (why === 'nounits') return T('没有可赎回的份额', 'no units');
    if (why === 'short') return T('份额不足', 'not enough units');
    if (why === 'nomarket') return T('该指数还没建立盘口', 'no market yet');
    return why || T('未知原因', 'unknown');
  }

  function onClick(ev) {
    var t = ev.target.closest ? ev.target.closest('[data-etf]') : null;
    if (!t || busy) return;
    var w = W(); if (!w) return;
    var key = t.getAttribute('data-key');
    var act = t.getAttribute('data-etf');
    var frac = parseFloat(t.getAttribute('data-frac') || '0');
    busy = true;
    try {
      var st = w.etfState(key);
      var mine = unitsOf(w, key);
      var nav = st.nav || 0, bid = st.bid || 0, ask = st.ask || 0;
      var mineVal = mine * nav;                 // 分

      if (act === 'frac') {
        // 唯一一组比例按钮：按可用资金把金额填进输入框
        var box = amountBox();
        if (box) box.value = (cashOf(w) * frac / 100).toFixed(0);
        return;
      }

      if (act === 'create') {
        var c1 = amountCents();
        if (!(c1 > 0)) { toast(T('先填金额（$）', 'enter an amount first')); return; }
        var r = w.etfCreate(w.player, key, c1);
        toast(r && r.ok ? T('申购已受理，收盘按净值确认', 'accepted, settles at close NAV')
                        : T('申购失败：', 'failed: ') + whyText(r));
        return;
      }

      if (act === 'redeem') {
        if (!(mine > 0)) { toast(T('没有可赎回的份额', 'no units to redeem')); return; }
        var c2 = amountCents();
        var u1 = (c2 <= 0 || c2 >= mineVal) ? mine
                                            : Math.max(0, Math.floor(c2 / Math.max(1, nav)));
        if (!(u1 > 0)) { toast(T('金额太小，不足一份', 'amount too small')); return; }
        var rr = w.etfRedeem(w.player, key, u1);
        toast(rr && rr.ok ? T('赎回 ' + u1 + ' 份，T+1 到账', 'redeemed ' + u1 + ', T+1')
                          : T('赎回失败：', 'failed: ') + whyText(rr));
        return;
      }

      if (act === 'buy') {
        var c3 = amountCents();
        if (!(c3 > 0)) { toast(T('先填金额（$）', 'enter an amount first')); return; }
        var u2 = ask > 0 ? Math.floor(c3 / ask) : 0;
        if (!(u2 > 0)) { toast(T('可用资金不足一份', 'not enough for one unit')); return; }
        var rb = w.etfTrade(w.player, key, 'buy', u2);
        toast(rb.ok ? T('买入 ' + u2 + ' 份 @ ' + (rb.price / 100).toFixed(3), 'bought ' + u2 + ' @ ' + (rb.price / 100).toFixed(3))
                    : T('买入失败：', 'failed: ') + whyText(rb));
        return;
      }

      if (act === 'sell') {
        if (!(mine > 0)) { toast(T('没有可卖的份额', 'no units to sell')); return; }
        var c4 = amountCents();
        var u3 = (c4 <= 0 || c4 >= mineVal) ? mine
                                            : Math.max(0, Math.floor(c4 / Math.max(1, bid)));
        if (!(u3 > 0)) { toast(T('金额太小，不足一份', 'amount too small')); return; }
        var rs = w.etfTrade(w.player, key, 'sell', u3);
        toast(rs.ok ? T('卖出 ' + u3 + ' 份 @ ' + (rs.price / 100).toFixed(3), 'sold ' + u3 + ' @ ' + (rs.price / 100).toFixed(3))
                    : T('卖出失败：', 'failed: ') + whyText(rs));
        return;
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

  /* 说明行只在切板块时重建一次，避免每 500ms 把用户正在输入的金额吹掉 */
  function opsHtml(key) {
    return '<div class="etf-ops">' +
      '<span class="etf-lbl">金额 $</span>' +
      '<input id="etfAmt" class="etf-inp" type="number" min="0" step="1" placeholder="≥1万" title="申购最小 $10,000">' +
      '<span class="etf-frac">' +
        '<button class="btn-mini" data-etf="frac" data-frac="0.25" data-key="' + key + '">1/4</button>' +
        '<button class="btn-mini" data-etf="frac" data-frac="0.33" data-key="' + key + '">1/3</button>' +
        '<button class="btn-mini" data-etf="frac" data-frac="0.5" data-key="' + key + '">1/2</button>' +
        '<button class="btn-mini" data-etf="frac" data-frac="1" data-key="' + key + '">' + T('全仓', 'All') + '</button>' +
      '</span>' +
      '<span class="etf-grp"><i>' + T('一级', 'Primary') + '</i>' +
        '<button class="btn-mini" data-etf="create" data-key="' + key + '">' + T('申购', 'Subscribe') + '</button>' +
        '<button class="btn-mini" data-etf="redeem" data-key="' + key + '">' + T('赎回', 'Redeem') + '</button>' +
      '</span>' +
      '<span class="etf-grp"><i>' + T('二级', 'Secondary') + '</i>' +
        '<button class="btn-mini" data-etf="buy" data-key="' + key + '">' + T('买入', 'Buy') + '</button>' +
        '<button class="btn-mini" data-etf="sell" data-key="' + key + '">' + T('卖出', 'Sell') + '</button>' +
      '</span>' +
      '<span class="etf-tip">' + T('比例按可用资金填金额 · 赎回/卖出留空即全部 · 申购最小 $10,000，收盘按净值 T+1 · 二级按盘口即时成交 · 指数不提供杠杆',
                                   'fractions fill from cash · empty amount = all · primary settles at close NAV (T+1) · secondary fills instantly · no leverage') + '</span>' +
    '</div>';
  }

  function render() {
    var w = W(), key = VS();
    var bar = ensureBar();
    if (!bar) return;
    if (!w || !key) { bar.style.display = 'none'; bar.__key = null; return; }
    bar.style.display = '';
    if (!w.etfState) { bar.innerHTML = '<span class="etf-na">ETF 未启用</span>'; bar.__key = null; return; }
    var st = w.etfState(key);
    var mine = unitsOf(w, key);
    var nav = st.nav || 0, bid = st.bid || 0, ask = st.ask || 0;
    var prem = (st.premium || 0) * 100;
    var I = window.__app.I;

    // 头部（每次都刷）
    var hd = '<div class="etf-hd">' +
      '<b class="etf-nm">' + (st.name || key) + '</b>' +
      '<span class="etf-kv">净值 <b>' + (nav / 100).toFixed(3) + '</b></span>' +
      '<span class="etf-kv">盘口 <b>' + (bid / 100).toFixed(3) + ' / ' + (ask / 100).toFixed(3) + '</b></span>' +
      '<span class="etf-kv ' + (prem >= 0 ? 'up' : 'down') + '">溢价 ' + (prem >= 0 ? '+' : '') + prem.toFixed(2) + '%</span>' +
      '<span class="etf-kv">成分 <b>' + st.members + '</b></span>' +
      '<span class="etf-kv">我的份额 <b>' + mine + '</b></span>' +
      '<span class="etf-kv">可用 <b>' + I.money(cashOf(w)) + '</b></span>' +
    '</div>';

    var statBox = bar.querySelector('.etf-stat');
    var statHtml = statsLine(w, key);
    var hdBox = null;
    if (!statBox) {
      bar.innerHTML = statHtml + '<div class="etf-hd"></div>' + opsHtml(key);
      bar.__key = key;
      hdBox = bar.querySelector('.etf-hd');
      statBox = bar.querySelector('.etf-stat');
    } else {
      // 统计行原地更新
      statBox.innerHTML = statHtml.replace(/^<div class="etf-stat">/, '').replace(/<\/div>$/, '');
      if (bar.__key !== key) {
        var opsBox = bar.querySelector('.etf-ops');
        if (opsBox) opsBox.outerHTML = opsHtml(key);
        bar.__key = key;
      }
      hdBox = bar.querySelector('.etf-hd');
    }
    if (hdBox) hdBox.innerHTML = hd.replace(/^<div class="etf-hd">/, '').replace(/<\/div>$/, '');
  }

  setInterval(function () { try { render(); } catch (e) { window.__etfUiErr = e && e.message; } }, 500);
})();
