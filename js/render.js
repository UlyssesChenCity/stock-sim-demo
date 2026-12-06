/* ============================================================================
 * 股海 · 展示块渲染（独立文件）
 *
 * 输入：(数据, 上下文) → 输出 HTML 字符串。
 * world 显式传入，不读 app.js 的内部变量，因此可以脱离界面单独调用/测试。
 * ==========================================================================*/
(function () {
  'use strict';

  function I() { return window.I18N || {}; }
  function T(k, v) { return I().t ? I().t(k, v) : k; }
  function L() { return I().getLang ? I().getLang() : 'zh'; }
  function S() { return window.StockSim || {}; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function clk(tick) {
    var st = S();
    return (st.phaseClock && tick != null) ? st.phaseClock(Math.abs(tick) % 24) + ' ' : '';
  }

  /* ---------------------------------------------------------- 公司新闻流
   * 只该公司的新闻，按时间倒序。用于个股「新闻」页签。
   */
  function newsHtml(s, world) {
    if (!s || !world) return '';
    var lang = L(), name = lang === 'zh' ? s.zh : s.en;
    var items = (world.newsOf ? world.newsOf(s.id, 60) : []);
    var h = '';
    for (var i = 0; i < items.length; i++) {
      var n = items[i];
      var txt = lang === 'zh' ? n.zh : n.en;
      var mine = name && txt.indexOf(name) >= 0;
      h += '<div class="news-item t' + (n.tier || 2) + (mine ? ' mine' : '') + '">' +
        '<span class="news-kind k-' + esc(n.kind) + '">' + (I().kindName ? I().kindName(n.kind) : n.kind) + '</span>' +
        '<span class="news-text">' + esc(txt) + '</span>' +
        '<span class="news-date">' + clk(n.tick) + esc(n.date || '') + '</span></div>';
    }
    if (!h) h = '<div class="empty">' + T('noNews') + '</div>';
    return '<div class="news-body" id="newsOfStock">' + h + '</div>';
  }

  /* ------------------------------------------------------------- 产业链
   * 上游（给我供货）/ 下游（买我产品），按权重降序，各列 4 家。
   */
  function chainHtml(s, world) {
    if (!s || !world) return '';
    var st = S(), chain = st.CHAIN || [];
    var ups = [], downs = [];
    for (var i = 0; i < chain.length; i++) {
      var c = chain[i];
      if (c[1] === s.sector) ups.push({ key: c[0], w: c[2] });
      if (c[0] === s.sector) downs.push({ key: c[1], w: c[2] });
    }
    function stocksOf(key, limit) {
      var out = [];
      for (var j = 0; j < world.stocks.length && out.length < limit; j++) {
        if (world.stocks[j].sector === key && !world.stocks[j].removed) out.push(world.stocks[j]);
      }
      return out;
    }
    function block(title, list, tip) {
      if (!list.length) return '<div class="chain-col"><h3>' + title + '</h3><div class="chain-empty">—</div></div>';
      var h = '<div class="chain-col"><h3>' + title + '</h3>';
      for (var k = 0; k < list.length; k++) {
        var it = list[k];
        var sec = (st.SECTORS && st.SECTORS[it.key]) || null;
        var nm = sec ? (L() === 'zh' ? sec.zh : sec.en) : it.key;
        h += '<div class="chain-row"><span class="chain-nm" data-sector="' + esc(it.key) + '">' +
          esc(nm) + '</span><span class="chain-w">' + Math.round(it.w * 100) + '%</span></div>';
        var arr = stocksOf(it.key, 4);
        for (var m = 0; m < arr.length; m++) {
          var x = arr[m];
          h += '<div class="chain-stk" data-stock="' + x.id + '"><span class="cs-nm">' +
            esc(L() === 'zh' ? x.zh : x.en) + '</span>' +
            '<span class="cs-px ' + (x.change() >= 0 ? 'up' : 'down') + '">' +
            (I().px ? I().px(x.price) : x.price) + '</span></div>';
        }
      }
      return h + '<div class="chain-tip">' + tip + '</div></div>';
    }
    ups.sort(function (a, b) { return b.w - a.w; });
    downs.sort(function (a, b) { return b.w - a.w; });
    return '<div class="chain-wrap">' +
      block(T('upstream'), ups, T('chainUpTip')) +
      block(T('downstream'), downs, T('chainDownTip')) +
      '</div>';
  }

  window.Render = { newsHtml: newsHtml, chainHtml: chainHtml };
})();
