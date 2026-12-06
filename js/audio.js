/* 股海 · 音频层
 *
 * 设计原则
 *  - 音乐与音效都是「文件驱动」：music/bgm/*.wav（14 首原创合成曲）、music/sfx/*.wav
 *  - 浏览器的自动播放限制：第一次用户手势之前不主动播放；被拦了就等下一次手势再试
 *  - 音效走单元素复用（连点不会叠成一团噪音），音乐走单元素 + 交叉淡入淡出
 *  - 音量来自 pref.musicVol / pref.sfxVol（0~100），实时生效并持久化
 *
 * 对外的接口
 *  Sfx.play(name)            播一个音效
 *  Sfx.music.start()         开始放背景音乐（首次用户手势后调用）
 *  Sfx.music.stop()          停
 *  Sfx.music.setMood(key)    切到某个情绪曲（'bull' 'panic' 'bank' …）
 *  Sfx.music.resumeList()    回到 14 首轮播
 *  Sfx.applyPrefs(pref)      同步音量/开关
 */
(function () {
  'use strict';

  var BASE = 'music/';

  // ---- 音效表 -------------------------------------------------------------
  var SFX = {
    click:    0.35,   // 所有按钮 / 可点元素
    tab:      0.45,   // 侧栏、标签页切换
    toggle:   0.50,   // 勾选框、分段开关
    open:     0.45,   // 面板打开
    close:    0.40,   // 面板关闭
    buy:      0.55,   // 买入委托
    sell:     0.55,   // 卖出委托
    fill:     0.60,   // 成交回报
    error:    0.55,   // 失败 / 数量不足
    warn:     0.50,   // 风险提示
    news:     0.55,   // 重大新闻
    tada:     0.60,   // 成就 / 上市
    bankrupt: 0.60,   // 破产 / 退市
    cash:     0.55,   // 分红 / 资金到账
    dayopen:  0.55,   // 开局
    dayclose: 0.55,   // 收盘结账
    alert:    0.55,   // 强平 / 追保
    popup:    0.40,   // 小提示
    message:  0.45,   // 普通消息
    unlock:   0.55,   // 解锁
    logon:    0.55,   // 读档
    logoff:   0.50,   // 退出
    ring:     0.50    // 集合竞价
  };

  // ---- 音乐表 -------------------------------------------------------------
  var BGM = [
    { id: '01_title',       mood: 'title',       name: '开盘之前',   tip: '标题界面' },
    { id: '02_open',        mood: 'open',        name: '集合竞价',   tip: '每天开盘' },
    { id: '03_calm',        mood: 'calm',        name: '横盘整理',   tip: '平静交易日' },
    { id: '04_bull',        mood: 'bull',        name: '牛市上行',   tip: '单边上涨' },
    { id: '05_euphoria',    mood: 'euphoria',    name: '狂热追高',   tip: '情绪过热' },
    { id: '06_bear',        mood: 'bear',        name: '阴跌不止',   tip: '慢熊' },
    { id: '07_panic',       mood: 'panic',       name: '恐慌抛售',   tip: '暴跌踩踏' },
    { id: '08_close',       mood: 'close',       name: '收盘复盘',   tip: '收盘结算' },
    { id: '09_night',       mood: 'night',       name: '深夜复盘',   tip: '长时间无操作' },
    { id: '10_news',        mood: 'news',        name: '快讯',       tip: '重大新闻' },
    { id: '11_bank',        mood: 'bank',        name: '银行大厅',   tip: '银行界面' },
    { id: '12_company',     mood: 'company',     name: '董事会',     tip: '公司界面' },
    { id: '13_achievement', mood: 'achievement', name: '达成',       tip: '里程碑' },
    { id: '14_crisis',      mood: 'crisis',      name: '危机',       tip: '崩盘 / 挤兑' }
  ];

  var musicOn = true, musicVol = 0.40, sfxVol = 0.60;
  var unlocked = false;
  var pool = {};                 // name -> Audio
  var lastClick = 0;

  function byId(id) {
    for (var i = 0; i < BGM.length; i++) if (BGM[i].id === id) return BGM[i];
    return null;
  }
  function byMood(mood) {
    for (var i = 0; i < BGM.length; i++) if (BGM[i].mood === mood) return BGM[i];
    return null;
  }

  // ---- 音效 ---------------------------------------------------------------
  function audioFor(name) {
    if (pool[name]) return pool[name];
    var a = new Audio(BASE + 'sfx/' + name + '.wav');
    a.preload = 'auto';
    a.volume = 0;
    pool[name] = a;
    return a;
  }

  function play(name) {
    if (!musicOn && sfxVol <= 0) return;
    if (sfxVol <= 0) return;
    if (!audioFor(name)) return;
    var now = Date.now();
    if (name === 'click' && now - lastClick < 45) return;   // 连点节流
    if (name === 'click') lastClick = now;
    var a = audioFor(name);
    try {
      a.currentTime = 0;
      a.volume = Math.min(1, sfxVol * (SFX[name] || 0.5));
      var pr = a.play();
      if (pr && pr.catch) pr.catch(function () { });
    } catch (e) { }
  }

  // ---- 音乐 ---------------------------------------------------------------
  var mEl = null;          // 当前 Audio
  var mCur = null;         // 当前曲目对象
  var mTimer = null;       // 淡入淡出定时器
  var mAuto = false;       // 是否是"轮播"模式（情绪曲播完自动回轮播）
  var mOrder = [];         // 轮播顺序
  var mPos = -1;

  function shuffleOrder() {
    mOrder = BGM.slice();
    for (var i = mOrder.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = mOrder[i]; mOrder[i] = mOrder[j]; mOrder[j] = t;
    }
    mPos = -1;
  }

  function fadeTo(target, ms, done) {
    if (!mEl) { if (done) done(); return; }
    if (mTimer) { clearInterval(mTimer); mTimer = null; }
    var start = mEl.volume, steps = Math.max(1, Math.round(ms / 50)), i = 0;
    mTimer = setInterval(function () {
      i++;
      var v = start + (target - start) * (i / steps);
      try { mEl.volume = Math.max(0, Math.min(1, v)); } catch (e) { }
      if (i >= steps) {
        clearInterval(mTimer); mTimer = null;
        if (done) done();
      }
    }, 50);
  }

  function playTrack(t, fadeMs) {
    if (!t) return;
    if (mCur && mCur.id === t.id && mEl && !mEl.paused) return;
    var start = function () {
      if (mEl) { try { mEl.pause(); } catch (e) { } }
      mEl = new Audio(BASE + 'bgm/' + t.id + '.wav');
      mEl.loop = false;
      mEl.volume = 0;
      mEl.addEventListener('ended', onEnded);
      mCur = t;
      var pr = mEl.play();
      if (pr && pr.catch) pr.catch(function () { /* 被自动播放策略拦下，等下一次手势 */ });
      fadeTo(Math.min(1, musicVol), fadeMs == null ? 900 : fadeMs);
    };
    if (!mEl) { start(); return; }
    fadeTo(0, 500, start);
  }

  function onEnded() {
    if (!mAuto) {            // 情绪曲播完 → 回到轮播
      resumeList();
      return;
    }
    nextTrack();
  }

  function nextTrack() {
    mAuto = true;
    if (!mOrder.length) shuffleOrder();
    mPos++;
    if (mPos >= mOrder.length) { shuffleOrder(); mPos = 0; }
    playTrack(mOrder[mPos], 800);
  }

  function resumeList() {
    mAuto = true;
    if (!mOrder.length) shuffleOrder();
    nextTrack();
  }

  function start() {
    if (!musicOn || musicVol <= 0) return;
    if (mEl && !mEl.paused) return;
    if (mCur) { playTrack(mCur, 600); return; }
    mAuto = true;
    nextTrack();
  }

  function stop(fadeMs) {
    if (!mEl) return;
    var el = mEl;
    fadeTo(0, fadeMs == null ? 600 : fadeMs, function () {
      try { el.pause(); } catch (e) { }
    });
  }

  // 情绪切换：立刻换曲（不打断轮播记录）
  function setMood(key) {
    if (!musicOn || musicVol <= 0) return;
    var t = byMood(key);
    if (!t) return;
    if (mCur && mCur.id === t.id && mEl && !mEl.paused) return;
    mAuto = false;            // 这首放完回轮播
    playTrack(t, 1000);
  }

  function applyPrefs(p) {
    if (!p) return;
    if (typeof p.musicVol === 'number') musicVol = p.musicVol / 100;
    if (typeof p.sfxVol === 'number') sfxVol = p.sfxVol / 100;
    if (typeof p.musicOn === 'boolean') musicOn = p.musicOn;
    if (mEl) { try { mEl.volume = Math.min(1, musicVol); } catch (e) { } }
    if (!musicOn) stop(300);
  }

  // ---- 首次手势解锁 -------------------------------------------------------
  function unlock() {
    if (unlocked) return;
    unlocked = true;
    if (musicOn && musicVol > 0) start();
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) {
    window.addEventListener(ev, unlock, { once: false, passive: true });
  });

  window.Sfx = {
    play: play,
    get vol() { return sfxVol; },
    applyPrefs: applyPrefs,
    debug: function () {
      var keys = Object.keys(pool), ready = keys.filter(function (k) { return pool[k].readyState >= 2; });
      var bg = mEl ? ('rs=' + mEl.readyState + (mEl.paused ? ' 暂停' : ' 播放中') + ' ' + Math.round(mEl.currentTime) + 's') : '无元素';
      return 'sfx 池 ' + keys.length + ' 个（已就绪 ' + ready.length + '）· BGM ' + BGM.length +
        ' 首 · 当前 ' + (mCur ? (mCur.id + '「' + mCur.name + '」') : '未播放') + ' [' + bg + ']' +
        ' · 音量 音乐 ' + Math.round(musicVol * 100) + '% / 音效 ' + Math.round(sfxVol * 100) + '%';
    },
    music: {
      start: start,
      stop: stop,
      setMood: setMood,
      resumeList: resumeList,
      next: nextTrack,
      list: BGM,
      get current() { return mCur ? mCur.id : null; },
      get name() { return mCur ? mCur.name : ''; }
    }
  };
})();
