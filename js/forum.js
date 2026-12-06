/* 看点（论坛）独立模块：列表卡 / 主楼 / 楼层 / 楼中楼 / 排序 / 折叠 / 搜索 */
(function () {
  'use strict';
  var F = {};
  window.Forum = F;
  F.ready = true;
  F.sel = null;
  F.sort = 'hot';        // hot | asc | desc
  F.onlyOp = false;
  F.q = '';
  F.kids = {};           // rid -> true 展开
  F.hideCom = false;     // 详情页是否收起评论区
  F.replyTo = null;      // rid | 'root' | null

  var PAL = ['#c2410c', '#0f766e', '#7c3aed', '#b91c1c', '#0369a1', '#a16207', '#4d7c0f', '#be185d', '#4338ca', '#065f46'];

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function zh() {
    try { return (window.I18N && I18N.getLang) ? I18N.getLang() === 'zh' : true; } catch (e) { return true; }
  }
  function T(a, b) { return zh() ? a : b; }
  function hash(s) { s = String(s || ''); var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
  function avt(name, sm) {
    var nm = String(name || '?').trim();
    var bg = PAL[hash(nm) % PAL.length];
    return '<span class="avt' + (sm ? ' sm' : '') + '" style="background:' + bg + '">' + esc((nm.charAt(0) || '?').toUpperCase()) + '</span>';
  }
  function when(o) {
    var d = (o.date || '').slice(5);
    var t = o.time || '';
    var ip = o.ip || '';
    return (d ? d : '') + (t ? ' ' + t : '') + (ip ? ' · ' + ip : '');
  }
  function kindOf(f) { return zh() ? (f.kindZh || '散户') : (f.kindEn || 'Retail'); }
  function titleOf(f) { return (zh() ? f.zh : f.en) || ''; }
  function bodyOf(f) {
    var t1 = titleOf(f);
    var b = (zh() ? (f.bodyZh || f.zh) : (f.bodyEn || f.en)) || t1;
    if (b.indexOf(t1) === 0) b = b.slice(t1.length).replace(/^[：:，,\s]+/, '');
    return b;
  }
  function feeds() {
    try { return (window.__world && window.__world.feedOf) ? window.__world.feedOf(40) : []; } catch (e) { return []; }
  }
  function W() { return window.__world; }

  function toast(msg) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(F._tt);
    F._tt = setTimeout(function () { el.classList.add('hidden'); }, 1600);
  }

  /* ---------- 列表 ---------- */
  function listHtml(arr) {
    var h = '';
    h += '<div class="fd-compose">' +
      '<input id="fdTitle" maxlength="60" placeholder="' + T('说点什么…（标题）', 'Say something… (title)') + '">' +
      '<textarea id="fdBody" rows="2" maxlength="200" placeholder="' + T('补充你的逻辑、仓位、止损（可选）', 'Your logic, sizing, stop (optional)') + '"></textarea>' +
      '<button class="btn btn-primary" data-f-publish="1">' + T('发帖', 'Post') + '</button></div>';
    if (!arr.length) return h + '<div class="nm-empty">' + T('暂时没有内容', 'Nothing yet') + '</div>';
    for (var i = 0; i < arr.length; i++) {
      var f = arr[i];
      var sum = bodyOf(f);
      if (sum.length > 120) sum = sum.slice(0, 120) + '…';
      h += '<div class="fd-post" data-f-open="' + esc(f.id) + '">' +
        '<div class="fd-head">' + avt(zh() ? f.author : (f.authorEn || f.author)) +
        '<div class="fd-meta"><b>' + esc(zh() ? f.author : (f.authorEn || f.author)) + '</b>' +
        '<i class="fd-k' + (f.gov ? ' gov' : '') + '">' + esc(kindOf(f)) + '</i>' +
        (f.pinned ? '<span class="fd-pin" title="' + T('置顶', 'Pinned') + '">🔥</span>' : '') +
        '<span class="fd-when">' + esc(when(f)) + '</span></div>' +
        '<div class="fd-stats">♥ ' + (f.likes || 0) + ' · ↻ ' + (f.reposts || 0) + ' · 💬 ' + ((f.replies || []).length) + '</div></div>' +
        '<div class="fd-title">' + esc(titleOf(f)) + '</div>' +
        (sum ? '<div class="fd-sum">' + esc(sum) + '</div>' : '') +
        '<div class="fd-foot">' + T('点开查看全文与 ' + (f.replies || []).length + ' 条回复', 'Open thread · ' + (f.replies || []).length + ' replies') + '</div></div>';
    }
    return h;
  }

  /* ---------- 详情 ---------- */
  function detailHtml(f) {
    var reps = f.replies || [];
    var h = '<div class="fdm-top"><button class="fdm-back" data-f-back="1">‹ ' + T('返回看点', 'Back') + '</button>' +
'<button class="fdm-back fdm-toggle" data-f-hidecom="1">' + (F.hideCom ? T('展开评论区', 'Show comments') : T('收起评论区', 'Hide comments')) + '</button></div>';
    h += '<div class="fd-main"><div class="fdm-head">' + avt(zh() ? f.author : (f.authorEn || f.author)) +
      '<div class="fdm-meta"><b>' + esc(zh() ? f.author : (f.authorEn || f.author)) + '</b>' +
      '<i class="fd-k' + (f.gov ? ' gov' : '') + '">' + esc(kindOf(f)) + '</i>' +
      '<span class="fdm-when">' + esc(when(f)) + '</span></div>' +
      (f.pinned ? '<span class="fd-pin">🔥 ' + T('置顶', 'TOP') + '</span>' : '') + '</div>' +
      '<h3 class="fdm-title">' + esc(titleOf(f)) + '</h3>' +
      '<div class="fdm-body">' + esc(bodyOf(f)).replace(/\n/g, '<br>') + '</div>' +
      '<div class="fdm-act"><button class="fd-btn" data-f-like="' + esc(f.id) + '">♥ ' + (f.likes || 0) + '</button>' +
      '<button class="fd-btn" data-f-repost="' + esc(f.id) + '">↻ ' + (f.reposts || 0) + '</button>' +
      '<span class="fdm-cnt">💬 ' + reps.length + ' ' + T('条回复', 'replies') + '</span></div></div>';

    if (F.hideCom) return h + '<div class="fd-hidden-tip">' + T('评论区已收起 · 点上方「展开评论区」', 'Comments hidden · tap “Show comments”') + '</div></div>';
var roots = reps.filter(function (r) { return (r.depth || 0) === 0; });
    var view = roots.slice();
    if (F.onlyOp) view = view.filter(function (r) { return r.att === 'author' || r.att === 'author-return'; });
    if (F.q) {
      var q = F.q.toLowerCase();
      view = view.filter(function (r) {
        var kids = reps.filter(function (k) { return k.pid === r.rid; });
        if (String(r.text || '').toLowerCase().indexOf(q) >= 0) return true;
        if (String(r.user || '').toLowerCase().indexOf(q) >= 0) return true;
        return kids.some(function (k) { return String(k.text || '').toLowerCase().indexOf(q) >= 0; });
      });
    }
    function kidScore(r) { var s = 0; reps.forEach(function (k) { if (k.pid === r.rid) s += (k.likes || 0); }); return s; }
    if (F.sort === 'hot') view.sort(function (x, y) { return ((y.likes || 0) + kidScore(y)) - ((x.likes || 0) + kidScore(x)); });
    else if (F.sort === 'desc') view.reverse();

    h += '<div class="fd-bar">' +
      '<button class="fdb' + (F.sort === 'hot' ? ' on' : '') + '" data-f-sort="hot">' + T('热评', 'Top') + '</button>' +
      '<button class="fdb' + (F.sort === 'asc' ? ' on' : '') + '" data-f-sort="asc">' + T('正序', 'Oldest') + '</button>' +
      '<button class="fdb' + (F.sort === 'desc' ? ' on' : '') + '" data-f-sort="desc">' + T('倒序', 'Newest') + '</button>' +
      '<button class="fdb' + (F.onlyOp ? ' on' : '') + '" data-f-op="1">' + T('只看楼主', 'OP only') + '</button>' +
      '<input id="fRevQ" class="fd-q" placeholder="' + T('搜评论', 'Search replies') + '" value="' + esc(F.q) + '">' +
      '<span class="fd-cnt">' + T('共 ' + roots.length + ' 楼', roots.length + ' replies') + '</span></div>';

    h += '<div class="fd-floors">';
    if (!view.length) h += '<div class="nm-empty">' + T('没有匹配的回复', 'No matching replies') + '</div>';
    for (var i = 0; i < view.length; i++) {
      var r = view[i];
      var no = roots.indexOf(r) + 1;
      var kids = reps.filter(function (k) { return k.pid === r.rid; });
      var showN = F.kids[r.rid] ? kids.length : Math.min(3, kids.length);
      h += '<div class="fl"><div class="fl-h"><span class="fl-no">' + no + T('楼', 'F') + '</span>' + avt(r.user) +
        '<b class="fl-u">' + esc(zh() ? r.user : (r.userEn || r.user)) + '</b>' +
        (r.att === 'author' ? '<i class="fl-tag op">' + T('楼主', 'OP') + '</i>' : '') +
        (r.att === 'author-return' ? '<i class="fl-tag cb">' + T('楼主回来了', 'OP back') + '</i>' : '') +
        '<span class="fl-when">' + esc(when(r)) + '</span>' +
        '<span class="fl-act"><button class="fd-btn" data-f-rlike="' + esc(r.rid) + '">♥ ' + (r.likes || 0) + '</button>' +
        '<button class="fd-btn" data-f-rto="' + esc(r.rid) + '">' + T('回复', 'Reply') + '</button></span></div>' +
        '<div class="fl-b">' + esc(zh() ? r.text : (r.textEn || r.text)) + '</div>';
      if (kids.length) {
        h += '<div class="fl-k">';
        for (var k2 = 0; k2 < showN; k2++) {
          var kd = kids[k2];
          h += '<div class="kid">' + avt(kd.user, true) + '<b>' + esc(zh() ? kd.user : (kd.userEn || kd.user)) + '</b>' +
            (kd.to ? '<span class="kid-to">' + T('回复 @' + kd.to, 'to @' + kd.to) + '</span>' : '') +
            '<span class="kid-t">' + esc(zh() ? kd.text : (kd.textEn || kd.text)) + '</span>' +
            '<button class="fd-btn sm" data-f-rlike="' + esc(kd.rid) + '">♥ ' + (kd.likes || 0) + '</button></div>';
        }
        if (kids.length > 3) {
          h += '<button class="fl-more" data-f-kids="' + esc(r.rid) + '">' +
            (F.kids[r.rid] ? T('收起', 'Collapse') : T('展开其余 ' + (kids.length - 3) + ' 条回复', 'Show ' + (kids.length - 3) + ' more')) + '</button>';
        }
        h += '</div>';
      }
      h += '</div>';
    }
    h += '</div>';

    var toName = '';
    if (F.replyTo && F.replyTo !== 'root') {
      reps.forEach(function (x) { if (x.rid === F.replyTo) toName = x.user; });
    }
    h += '<div class="fd-rc">' +
      '<div class="fd-rt">' + (F.replyTo ? (F.replyTo === 'root' ? T('发一个新楼层', 'New floor') : T('回复 @' + toName, 'Reply to @' + toName)) +
        ' <button class="fd-btn sm" data-f-cancel="1">' + T('取消', 'Cancel') + '</button>' : T('参与讨论', 'Join the thread')) + '</div>' +
      '<textarea id="fdReplyBox" rows="2" maxlength="160" placeholder="' + T('说点什么…', 'Write a reply…') + '"></textarea>' +
      '<button class="btn btn-primary" data-f-send="' + esc(f.id) + '">' + T('发评论', 'Post comment') + '</button></div>';
    return h;
  }

  /* ---------- 对外 ---------- */
  F.html = function () {
    /* 正在输入保护：输入框有焦点时直接返回现有 DOM，避免打字被打断 */
    var ae = document.activeElement;
    if (ae && (ae.id === 'fdReplyBox' || ae.id === 'fdTitle' || ae.id === 'fdBody' || ae.id === 'fRevQ')) {
      var box0 = document.getElementById('nmList');
      if (box0 && box0.firstChild) return box0.innerHTML;
    }
    var arr2 = feeds();
    var arr = arr2;
    if (F.sel) {
      var cur = null;
      for (var i = 0; i < arr.length; i++) if (String(arr[i].id) === String(F.sel)) { cur = arr[i]; break; }
      if (cur) return detailHtml(cur);
      F.sel = null;
    }
    return listHtml(arr);
  };
  F.render = function () {
    var box = document.getElementById('nmList');
    if (!box) return;
    box.innerHTML = F.html();
    var b = box.querySelector('.fd-post') || box.querySelector('.fdm-title');
    if (b && b.scrollIntoView) try { box.scrollTop = 0; } catch (e) {}
  };
  F.click = function (e) {
    var box = document.getElementById('nmList');
    if (!box || !box.contains(e.target)) { if (!e.target.closest || !e.target.closest('#newsModal')) return false; }
    var t = e.target, el, W0 = W();

    if ((el = t.closest('[data-f-back]'))) { F.sel = null; F.replyTo = null; F.render(); return true; }
    if ((el = t.closest('[data-f-open]'))) { F.sel = el.getAttribute('data-f-open'); F.replyTo = null; F.children = null; F.render(); return true; }
    if ((el = t.closest('[data-f-sort]'))) { F.sort = el.getAttribute('data-f-sort'); F.render(); return true; }
    if ((el = t.closest('[data-f-op]'))) { F.onlyOp = !F.onlyOp; F.render(); return true; }
    if ((el = t.closest('[data-f-hidecom]'))) { F.hideCom = !F.hideCom; F.render(); return true; }
  if ((el = t.closest('[data-f-kids]'))) { var kk = el.getAttribute('data-f-kids'); F.kids[kk] = !F.kids[kk]; F.render(); return true; }
    if ((el = t.closest('[data-f-rto]'))) { F.replyTo = el.getAttribute('data-f-rto'); F.render(); var rb = document.getElementById('fdReplyBox'); if (rb) rb.focus(); return true; }
    if ((el = t.closest('[data-f-new]'))) { F.replyTo = 'root'; F.render(); var rb2 = document.getElementById('fdReplyBox'); if (rb2) rb2.focus(); return true; }
    if ((el = t.closest('[data-f-cancel]'))) { F.replyTo = null; F.render(); return true; }
    if ((el = t.closest('[data-f-rlike]'))) {
      var rid = el.getAttribute('data-f-rlike'), arr = feeds();
      for (var i = 0; i < arr.length; i++) {
        var rs = arr[i].replies || [];
        for (var j = 0; j < rs.length; j++) if (rs[j].rid === rid) { rs[j].likes = (rs[j].likes || 0) + 1; F.render(); return true; }
      }
      return true;
    }
    if ((el = t.closest('[data-f-like]'))) {
      var fid = el.getAttribute('data-f-like'), a2 = feeds();
      for (var m = 0; m < a2.length; m++) if (String(a2[m].id) === String(fid)) { a2[m].likes = (a2[m].likes || 0) + 1; F.render(); return true; }
      return true;
    }
    if ((el = t.closest('[data-f-repost]'))) {
      var fid2 = el.getAttribute('data-f-repost'), a3 = feeds();
      for (var n = 0; n < a3.length; n++) if (String(a3[n].id) === String(fid2)) { a3[n].reposts = (a3[n].reposts || 0) + 1; F.render(); return true; }
      return true;
    }
    if ((el = t.closest('[data-f-send]'))) {
      var bx = document.getElementById('fdReplyBox');
      var txt = bx ? bx.value.trim() : '';
      if (!txt) { toast(T('说点什么再发', 'Write something first')); return true; }
      var pid = (F.replyTo && F.replyTo !== 'root') ? F.replyTo : null;
      if (W0 && W0.replyFeed) W0.replyFeed(el.getAttribute('data-f-send'), txt, pid);
      F.replyTo = null;
      F.render();
      toast(T('已发布', 'Posted'));
      return true;
    }
    if ((el = t.closest('[data-f-publish]'))) {
      var ti = document.getElementById('fdTitle');
      var bd = document.getElementById('fdBody');
      var title = ti ? ti.value.trim() : '';
      if (!title) { toast(T('写个标题吧', 'Give it a title')); return true; }
      if (W0 && W0.postFeed) W0.postFeed(title, bd ? bd.value.trim() : '');
      if (ti) ti.value = '';
      if (bd) bd.value = '';
      F.render();
      toast(T('已发帖', 'Posted'));
      return true;
    }
    return false;
  };
  F.input = function (e) {
    if (e.target && e.target.id === 'fRevQ') {
      F.q = e.target.value;
      clearTimeout(F._qt);
      F._qt = setTimeout(function () { F.render(); var q = document.getElementById('fRevQ'); if (q) { q.focus(); try { q.setSelectionRange(q.value.length, q.value.length); } catch (er) {} } }, 240);
    }
  };
  /* 调试：?fopen=F1 直接打开某帖详情 */
  try {
    var fm = (location.search || '').match(/[?&]fopen=([^&]+)/);
    if (fm) F.sel = decodeURIComponent(fm[1]);
  } catch (e) {}
  F.reset = function () {
  F.hideCom = false; F.sel = null; F.replyTo = null; F.sort = 'hot'; F.onlyOp = false; F.q = ''; F.kids = {}; };
})();
