/* ============================================================================
 * 股海 · 表格渲染层（独立文件）
 *
 * 职责边界：
 *   输入  (world, stock, 语言) → 输出 HTML 字符串
 *   不读游戏内部变量、不绑定事件、不写 DOM
 *
 * 由 app.js 的 tapeHtml() / annualHtml() 委托调用；
 * 独立成文件是为了让这些长 HTML 模板不再和业务逻辑挤在同一个 7000 行文件里。
 *
 * 依赖（都从 window 取，不假设调用方作用域）：
 *   window.I18N  → t() / px() / money()
 *   window.StockSim → phaseClock()
 * ==========================================================================*/
(function () {
  'use strict';

  var FB = {
    empty:'暂无', time:'时间', side:'方向', price:'价格', count:'笔数', bi:'笔',
    buy:'买入', sell:'卖出', noAnnual:'还没有披露过半年报',
    pl:'利润表', bs:'资产负债表', cf:'现金流量表', metrics:'财务指标',
    revenue:'营业收入', cogs:'营业成本', gross:'毛利', sellExp:'销售费用', admExp:'管理费用',
    rdExp:'研发费用', finExp:'财务费用', tax:'所得税', netProfit:'净利润',
    grossMargin:'销售毛利率', netMargin:'销售净利率',
    cash:'货币资金', inventory:'存货', receivable:'应收账款', fixedAssets:'固定资产',
    totalAssets:'资产合计', debt:'负债合计', equity:'所有者权益', bookValuePs:'每股净资产',
    opCF:'经营净额', invCF:'投资净额', finCF:'筹资净额', netCF:'现金净增',
    cashBegin:'期初现金', cashEnd:'期末现金',
    roe:'净资产收益率', roa:'总资产收益率', debtRatio:'资产负债率',
    currentRatio:'流动比率', quickRatio:'速动比率'
  };
  FB.priceCol = '价格'; FB.sideCol = '方向';
  function T(k) {
    var I = window.I18N;
    if (I && I.t) { var v = I.t(k); if (v && v !== k) return v; }
    return FB[k] || k;
  }
  function PX(v) { return window.I18N ? window.I18N.px(v) : (v / 100).toFixed(2); }
  function MON(v) { return window.I18N ? window.I18N.money(v) : String(v); }
  function CLK(ph) {
    var S = window.StockSim;
    return (S && S.phaseClock) ? S.phaseClock(ph) : '';
  }
  // 百分比：数据可能是 37.15（已是百分数）或 0.3715（比例），统一两位小数
  function pct(v) {
    if (v == null || isNaN(v)) return '—';
    var x = Number(v);
    if (Math.abs(x) <= 1.2) x = x * 100;
    return (Math.round(x * 100) / 100).toFixed(2) + '%';
  }
  // 普通数值：两位小数
  function num(v) {
    if (v == null || isNaN(v)) return '—';
    return (Math.round(Number(v) * 100) / 100).toFixed(2);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  // 金额（分）→ 亿元/万元，用于年报
  function BIG(cents) {
    var v = Math.abs(cents || 0), s = (cents || 0) < 0 ? '-' : '';
    if (v >= 1e10) return s + (v / 1e10).toFixed(2) + ' 亿';
    if (v >= 1e6) return s + (v / 1e6).toFixed(1) + ' 万';
    return s + Math.round(v / 100);
  }

  /* ------------------------------------------------------------ 成交明细
   * 四列：时间 / 方向 / 价格 / 笔数
   * 按 (时刻, 价格) 聚合最近 160 笔，取最近 5 组 —— 回答"这个价位成交了多少笔"
   */
  function tapeHtml(s) {
    if (!s || !s.trades) return '<div class="empty">' + T('empty') + '</div>';
    var raw = s.trades;
    var map = {}, order = [];
    for (var i = Math.max(0, raw.length - 160); i < raw.length; i++) {
      var x = raw[i];
      var ph = Math.abs((x.t || 0) % 24);
      var key = ph + '|' + x.price;
      if (!map[key]) {
        map[key] = { ph: ph, price: x.price, n: 0, buy: 0, sell: 0 };
        order.push(key);
      }
      var g = map[key];
      g.n++;
      if (x.side === 'buy') g.buy++; else g.sell++;
    }
    var rows = order.slice(-5).reverse();
    var h = '<div class="t5 t5h"><span class="tp-t">' + T('time') + '</span><span class="tp-s">' + T('side') +
      '</span><span class="tp-p">' + T('priceCol') + '</span><span class="tp-q">' + T('count') + '</span></div>';
    for (var k = 0; k < rows.length; k++) {
      var r = map[rows[k]];
      var isBuy = r.buy >= r.sell;
      h += '<div class="t5 t5r">' +
        '<span class="tp-t">' + CLK(r.ph) + '</span>' +
        '<span class="tp-s ' + (isBuy ? 'up' : 'down') + '">' + (isBuy ? T('buy') : T('sell')) + '</span>' +
        '<span class="tp-p ' + (isBuy ? 'up' : 'down') + '">' + PX(r.price) + '</span>' +
        '<span class="tp-q">' + r.n + ' ' + T('bi') + '</span></div>';
    }
    if (!rows.length) h += '<div class="empty">' + T('empty') + '</div>';
    return h;
  }

  /* --------------------------------------------------------------- 年报
   * 三列折叠：利润表 / 资产负债表 / 现金流量表，右列指标
   * 数据来自 stock.halfs[]（sim.js 的 snapHalf 生成）
   */
  function row(label, cents, strong, txt) {
    var v = txt != null ? txt : BIG(cents);
    return '<div class="an-row"><span>' + esc(label) + '</span><b' +
      (strong ? ' class="strong"' : '') + '>' + esc(v) + '</b></div>';
  }

  function annualHtml(s) {
    var hs = (s && s.halfs) || [];
    if (!hs.length) return '<div class="empty">' + T('noAnnual') + '</div>';
    var h = '<div class="annual-wrap">';
    for (var i = 0; i < hs.length; i++) {
      var x = hs[i], pl = x.pl || {}, bs = x.bs || {}, cf = x.cf || {}, ind = x.ind || {};
      h += '<details class="an-item"' + (i === 0 ? ' open' : '') + '>' +
        '<summary><span class="an-t">' + esc(x.title || x.period || (x.date || '')) + '</span>' +
        '<span class="an-d">' + esc(x.date || '') + '</span>' +
        '<span class="an-pe">PE ' + (ind.pe != null ? num(ind.pe) : '—') + '</span></summary>' +
        '<div class="an-grid">' +

        '<div class="an-col"><div class="an-h">' + T('pl') + '</div>' +
        row(T('revenue'), pl.rev, true) +
        row(T('cogs'), pl.cogs) +
        row(T('gross'), pl.gross) +
        row(T('sellExp'), pl.sell) +
        row(T('admExp'), pl.adm) +
        row(T('rdExp'), pl.rd) +
        row(T('finExp'), pl.fin) +
        row(T('tax'), pl.tax) +
        row(T('netProfit'), pl.net, true) +
        row(T('grossMargin'), 0, false, (pl.gm != null ? pct(pl.gm) : '—')) +
        row(T('netMargin'), 0, false, (pl.nm != null ? pct(pl.nm) : '—')) +
        '</div>' +

        '<div class="an-col"><div class="an-h">' + T('bs') + '</div>' +
        row(T('cash'), bs.cash) +
        row(T('inventory'), bs.inv) +
        row(T('receivable'), bs.rec) +
        row(T('fixedAssets'), bs.fix) +
        row(T('totalAssets'), bs.ta, true) +
        row(T('debt'), bs.debt) +
        row(T('equity'), bs.equity, true) +
        row(T('bookValuePs'), 0, false, (bs.bps != null ? num(bs.bps) + ' 元' : '—')) +
        '</div>' +

        '<div class="an-col"><div class="an-h">' + T('cf') + '</div>' +
        row(T('opCF'), cf.op) +
        row(T('invCF'), cf.inv) +
        row(T('finCF'), cf.fin) +
        row(T('netCF'), cf.net, true) +
        row(T('cashBegin'), cf.begin) +
        row(T('cashEnd'), cf.end, true) +
        '</div>' +

        '<div class="an-col an-ind"><div class="an-h">' + T('metrics') + '</div>' +
        row(T('roe'), 0, false, (ind.roe != null ? pct(ind.roe) : '—')) +
        row(T('roa'), 0, false, (ind.roa != null ? pct(ind.roa) : '—')) +
        row(T('grossMargin'), 0, false, (ind.grossMargin != null ? pct(ind.grossMargin) : '—')) +
        row(T('netMargin'), 0, false, (ind.netMargin != null ? pct(ind.netMargin) : '—')) +
        row(T('debtRatio'), 0, false, (ind.debtRatio != null ? pct(ind.debtRatio) : '—')) +
        row(T('currentRatio'), 0, false, (ind.current != null ? num(ind.current) : '—')) +
        row(T('quickRatio'), 0, false, (ind.quick != null ? num(ind.quick) : '—')) +
        '</div>' +

        '</div></details>';
    }
    return h + '</div>';
  }

  window.Tables = { tapeHtml: tapeHtml, annualHtml: annualHtml, row: row, BIG: BIG, esc: esc };
})();
