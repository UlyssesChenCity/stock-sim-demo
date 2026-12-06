/* ============================================================================
 * 股海 · 面板片段（独立文件）
 *
 * 每个函数都是 (world, stock, 附加状态) → HTML 字符串。
 * world 显式传入；不读写 app.js 的闭包变量，因此能脱离界面单独调用。
 * ==========================================================================*/
(function () {
  'use strict';

  function I() { return window.I18N || {}; }
  function T(k, v) { return I().t ? I().t(k, v) : k; }
  function M(v) { return I().money ? I().money(v) : String(v); }
  function U() { return window.Util || {}; }
  function qf(n) { return U().qtyFmt ? U().qtyFmt(n) : String(n); }

  /* -------------------------------------------------- 市场宽度（左栏摘要）
   * 输入：world + 上一交易日的成交额快照 { prevSum, today, lastDay }
   * 输出：两行摘要 HTML；同时把新的快照写回 state（调用方持有）
   */
  function breadthHtml(world, state) {
    if (!world) return '';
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

    state = state || { prev: 0, today: 0, day: -1 };
    if (world.day !== state.day) {
      if (state.day >= 0) state.prev = state.today;
      state.today = turn;
      state.day = world.day;
    } else {
      state.today = turn;
    }
    var diff = state.today - state.prev;
    var total = up + down + flat || 1;

    var vs = state.prev > 0
      ? '<span class="ls-item ls-dim">' + T('vsYesterday') + ' <b class="' + (diff >= 0 ? 'up' : 'down') + '">' +
        (diff >= 0 ? '+' : '') + M(diff) + '</b></span>'
      : '<span class="ls-item ls-dim">' + T('vsYesterday') + ' <b>—</b></span>';

    return '<div class="bd-row"><span class="bd-up">' + T('upN') + ' ' + up + '</span>' +
      '<span class="bd-bar"><i style="width:' + (up / total * 100).toFixed(1) + '%"></i></span>' +
      '<span class="bd-down">' + T('downN') + ' ' + down + '</span></div>' +
      '<div class="bd-row2 list-sum">' +
      '<span class="ls-item">' + T('limitUpShort') + ' <b class="up">' + lu + '</b></span>' +
      '<span class="ls-item">' + T('limitDownShort') + ' <b class="down">' + ld + '</b></span>' +
      '<span class="ls-item">' + T('turnover') + ' <b>' + M(state.today) + '</b></span>' +
      vs + '</div>';
  }

  /* ------------------------------------------------- 五档盘口（拆成两个函数）
   * 契约：#bookAsks 只接卖档、#bookBids 只接买档。
   * 之前一个 depthHtml 塞整块，买盘被 #bookAsks 的 overflow:hidden 裁掉。
   */
  function levelQtyOf(lvl) {
    var q = 0, o = (lvl && lvl.orders) || [];
    for (var i = 0; i < o.length; i++) q += Math.max(0, o[i].remaining || 0);
    return q;
  }

  function levels(s, side) {
    var b = s && s.book;
    var arr = (b && b[side]) || [];
    var out = [], i;
    for (i = 0; i < arr.length && out.length < 5; i++) if (arr[i]) out.push(arr[i]);
    return out;
  }

  function maxQty(list) {
    var m = 1;
    for (var i = 0; i < list.length; i++) { var q = levelQtyOf(list[i]); if (q > m) m = q; }
    return m;
  }

  function levelHtml(lvl, n, kind, maxQ) {
    var q = levelQtyOf(lvl);
    var w = Math.max(0, Math.min(100, q / maxQ * 100)).toFixed(1);
    var px = I().px ? I().px(lvl.price) : (lvl.price / 100).toFixed(2);
    return '<div class="bk-lv ' + kind + '">' +
      '<i class="bk-bar" style="width:' + w + '%"></i>' +
      '<span class="bk-n">' + ((I().getLang && I().getLang() === 'en') ? (kind === 'ask' ? 'A' : 'B') : (kind === 'ask' ? '卖' : '买')) + n + '</span>' +
      '<span class="bk-p">' + px + '</span>' +
      '<span class="bk-q">' + qf(q) + '</span></div>';
  }

  /* 卖档：从上往下 卖5 → 卖1（最靠近现价的在底部） */
  function asksHtml(s) {
    if (!s || !s.book) return '';
    var list = levels(s, 'asks');
    if (!list.length) return '<div class="bk-empty">—</div>';
    var mq = maxQty(list), h = '';
    for (var i = list.length - 1; i >= 0; i--) h += levelHtml(list[i], i + 1, 'ask', mq);
    var lp = I().px ? I().px(s.price) : (s.price / 100).toFixed(2);
    h += '<div class="bk-last"><b>' + lp + '</b></div>';
    return h;
  }

  /* 买档：从上往下 买1 → 买5 */
  function bidsHtml(s) {
    if (!s || !s.book) return '';
    var list = levels(s, 'bids');
    if (!list.length) return '<div class="bk-empty">—</div>';
    var mq = maxQty(list), h = '';
    for (var i = 0; i < list.length; i++) h += levelHtml(list[i], i + 1, 'bid', mq);
    return h;
  }

  /* ------------------------------------------------ 盘口区下方的逐笔成交带
   * 最近 14 笔：价格 / 量（K/M/B）/ 主动买或卖
   */
  function tapeStripHtml(s, limit) {
    if (!s || !s.trades) return '';
    var n = limit || 14;
    var arr = s.trades.slice(-n).reverse();
    var h = '';
    for (var i = 0; i < arr.length; i++) {
      var x = arr[i];
      var buy = x.side === 'buy';
      h += '<div class="tp-row"><span class="tp-p ' + (buy ? 'up' : 'down') + '">' +
        (I().px ? I().px(x.price) : x.price) + '</span>' +
        '<span class="tp-q">' + qf(x.qty || 0) + '</span>' +
        '<span class="tp-side ' + (buy ? 'up' : 'down') + '">' + (buy ? 'B' : 'S') + '</span></div>';
    }
    return h || '<div class="tp-empty">—</div>';
  }

  window.Panels = {
    breadthHtml: breadthHtml,
    asksHtml: asksHtml,
    bidsHtml: bidsHtml,
    tapeStripHtml: tapeStripHtml
  };
})();
