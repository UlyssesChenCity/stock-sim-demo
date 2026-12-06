/* ============================================================================
 * 股海 · 纯函数工具（独立文件）
 *
 * 这里的函数全部是 (参数) → 值，不读全局状态（除 i18n 取文案）。
 * app.js 里的同名函数已改为"早退委托"，逻辑以本文件为准。
 * ==========================================================================*/
(function () {
  'use strict';

  function T(k, v) { return window.I18N ? window.I18N.t(k, v) : k; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /* 数量：K / M / B */
  function qtyFmt(n) {
    n = n || 0;
    var a = Math.abs(n), s = n < 0 ? '-' : '';
    function trim(v) {
      var t = v >= 100 ? v.toFixed(0) : (v >= 10 ? v.toFixed(1) : v.toFixed(2));
      return t.replace(/\.0+$/, '').replace(/(\.\d)0$/, '$1');
    }
    if (a >= 1e12) return s + trim(a / 1e12) + 'T';
    if (a >= 1e9) return s + trim(a / 1e9) + 'B';
    if (a >= 1e6) return s + trim(a / 1e6) + 'M';
    if (a >= 1e3) return s + trim(a / 1e3) + 'K';
    return String(n);
  }

  /* 涨跌配色类名 */
  function cls(x) { return x >= 0 ? 'up' : 'down'; }

  /* {zh,en} 取当前语言；非对象原样返回 */
  function tv(x) {
    if (x == null) return '';
    if (typeof x === 'string') return x;
    var lang = window.I18N ? window.I18N.getLang() : 'zh';
    return lang === 'zh' ? (x.zh || x.en || '') : (x.en || x.zh || '');
  }

  /* 竞标胜率：与 sim.js 的 coBid 同构 */
  function odds(o, co) {
    if (!o) return 0;
    var power = (co && co.quality ? co.quality() : 1) *
      Math.min(1, ((co && co.staff || 0) + 8) / ((o.reqStaff || 0) + 8)) *
      (1 + ((co && co.depts && co.depts.sales) || 0) * 0.10);
    var need = (o.reqQuality || 0) * 0.8;
    return Math.max(0, Math.min(1, (power - need) / ((o.reqQuality || 1) * 0.5)));
  }

  /* 板块名 */
  function boardName(b) {
    var m = { main: T('boardMain'), chinext: T('boardChinext'), star: T('boardStar') };
    return m[b] || m.main;
  }

  /* 空状态卡：刻意做成最小 —— 只有标题，占位极小 */
  function emptyCard() { return '<div class="empty-card ck-empty"></div>'; }

  window.Util = {
    qtyFmt: qtyFmt, cls: cls, tv: tv, odds: odds,
    boardName: boardName, emptyCard: emptyCard, esc: esc
  };
})();
