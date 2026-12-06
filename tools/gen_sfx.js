/*
 * gen_sfx.js —— 生成 23 个音效（全部程序合成，无第三方素材，可自由分发）
 *
 * 用法： node tools/gen_sfx.js
 * 输出： music/sfx/<name>.wav  （22050Hz / 16bit / mono）
 *
 * 说明：文件名必须与 js/audio.js 里 SFX 的键一致，因为播放时是
 *       new Audio('music/sfx/' + name + '.wav')
 */
'use strict';
var fs = require('fs');
var path = require('path');

var SR = 22050;
var OUT = path.join(__dirname, '..', 'music', 'sfx');

function buf(sec) { return new Float32Array(Math.ceil(SR * sec)); }

/* 加一个带包络的音 */
function tone(out, start, dur, f0, f1, type, gain, decay) {
  var s0 = Math.round(start * SR), n = Math.round(dur * SR);
  if (s0 < 0) s0 = 0;
  var ph = 0, atk = Math.max(1, Math.round(0.004 * SR));
  for (var i = 0; i < n; i++) {
    var idx = s0 + i;
    if (idx >= out.length) break;
    var t = n > 1 ? i / (n - 1) : 0;
    var f = f0 + (f1 - f0) * t;
    ph += 2 * Math.PI * f / SR;
    var v;
    if (type === 'tri') v = 2 / Math.PI * Math.asin(Math.sin(ph));
    else if (type === 'squ') v = Math.sin(ph) >= 0 ? 1 : -1;
    else if (type === 'saw') v = ((ph / (2 * Math.PI)) % 1) * 2 - 1;
    else v = Math.sin(ph);
    var a = i < atk ? i / atk : 1;
    var d = Math.exp(-decay * t);
    out[idx] += v * a * d * gain;
  }
}

/* 加一段噪声（做"咔哒"用），一阶低通 */
function noise(out, start, dur, gain, lp) {
  var s0 = Math.round(start * SR), n = Math.round(dur * SR);
  if (s0 < 0) s0 = 0;
  var prev = 0, k = lp === undefined ? 0.3 : lp;
  for (var i = 0; i < n; i++) {
    var idx = s0 + i;
    if (idx >= out.length) break;
    var w = Math.random() * 2 - 1;
    prev = prev + k * (w - prev);
    var t = n > 1 ? i / (n - 1) : 0;
    out[idx] += prev * Math.exp(-9 * t) * gain;
  }
}

/* 琶音 */
function arp(out, freqs, step, dur, type, gain, decay) {
  for (var i = 0; i < freqs.length; i++) {
    tone(out, i * step, dur, freqs[i], freqs[i], type, gain, decay);
  }
}

/* 归一化 + 首尾淡入淡出，写 wav */
function writeWav(name, data) {
  var peak = 0;
  for (var i = 0; i < data.length; i++) { var a = Math.abs(data[i]); if (a > peak) peak = a; }
  var g = peak > 0 ? 0.88 / peak : 1;
  var fade = Math.round(0.004 * SR);
  var n = data.length;
  var pcm = Buffer.alloc(n * 2);
  for (var j = 0; j < n; j++) {
    var v = data[j] * g;
    if (j < fade) v *= j / fade;
    if (j > n - fade) v *= (n - j) / fade;
    v = Math.max(-1, Math.min(1, v));
    pcm.writeInt16LE(Math.round(v * 32767), j * 2);
  }
  var header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(path.join(OUT, name + '.wav'), Buffer.concat([header, pcm]));
  return 44 + pcm.length;
}

/* ---------------- 23 个音效 ---------------- */
var RECIPES = {
  // 一切按钮：短促"嗒"
  click: function () {
    var o = buf(0.12);
    noise(o, 0, 0.05, 0.7, 0.5);
    tone(o, 0, 0.05, 1800, 900, 'sine', 0.35, 26);
    return o;
  },
  // 标签页切换：稍软、带一点音高
  tab: function () {
    var o = buf(0.16);
    noise(o, 0, 0.04, 0.35, 0.35);
    tone(o, 0, 0.09, 760, 620, 'sine', 0.42, 22);
    return o;
  },
  // 开关：清脆单音
  toggle: function () {
    var o = buf(0.14);
    tone(o, 0, 0.09, 1150, 1150, 'sine', 0.5, 24);
    noise(o, 0, 0.02, 0.2, 0.6);
    return o;
  },
  // 面板打开：上行两音
  open: function () {
    var o = buf(0.3);
    tone(o, 0.00, 0.10, 520, 760, 'sine', 0.38, 12);
    tone(o, 0.06, 0.18, 780, 1040, 'sine', 0.28, 9);
    return o;
  },
  // 面板关闭：下行两音
  close: function () {
    var o = buf(0.3);
    tone(o, 0.00, 0.10, 820, 560, 'sine', 0.38, 12);
    tone(o, 0.06, 0.18, 560, 380, 'sine', 0.28, 9);
    return o;
  },
  // 买入：上行大三和弦
  buy: function () {
    var o = buf(0.42);
    arp(o, [523.25, 659.25, 783.99], 0.055, 0.24, 'tri', 0.34, 8);
    noise(o, 0, 0.03, 0.15, 0.5);
    return o;
  },
  // 卖出：下行大三和弦
  sell: function () {
    var o = buf(0.42);
    arp(o, [783.99, 659.25, 523.25], 0.055, 0.24, 'tri', 0.34, 8);
    return o;
  },
  // 成交回报：明亮双音
  fill: function () {
    var o = buf(0.34);
    tone(o, 0.00, 0.22, 880, 880, 'sine', 0.36, 8);
    tone(o, 0.07, 0.22, 1174.66, 1174.66, 'sine', 0.26, 9);
    return o;
  },
  // 失败：低闷嗡
  error: function () {
    var o = buf(0.3);
    tone(o, 0, 0.24, 190, 140, 'squ', 0.26, 6);
    noise(o, 0, 0.18, 0.16, 0.9);
    return o;
  },
  // 风险提示：两短声
  warn: function () {
    var o = buf(0.34);
    tone(o, 0.00, 0.09, 720, 720, 'squ', 0.18, 10);
    tone(o, 0.13, 0.09, 720, 720, 'squ', 0.18, 10);
    return o;
  },
  // 重大新闻：铃
  news: function () {
    var o = buf(0.75);
    tone(o, 0, 0.70, 880, 880, 'sine', 0.30, 5);
    tone(o, 0, 0.70, 1320, 1320, 'sine', 0.14, 7);
    tone(o, 0, 0.70, 1760, 1760, 'sine', 0.08, 9);
    noise(o, 0, 0.02, 0.2, 0.6);
    return o;
  },
  // 成就 / 上市：小号角
  tada: function () {
    var o = buf(0.8);
    arp(o, [523.25, 659.25, 783.99, 1046.50], 0.085, 0.42, 'tri', 0.28, 5);
    noise(o, 0.25, 0.2, 0.10, 0.5);
    return o;
  },
  // 破产 / 退市：下坠
  bankrupt: function () {
    var o = buf(1.0);
    tone(o, 0, 0.85, 420, 80, 'saw', 0.24, 3.5);
    tone(o, 0, 0.85, 210, 55, 'sine', 0.18, 3.0);
    noise(o, 0.1, 0.5, 0.10, 0.25);
    return o;
  },
  // 分红 / 到账：金属"叮"
  cash: function () {
    var o = buf(0.5);
    tone(o, 0, 0.42, 1568, 1568, 'sine', 0.32, 9);
    tone(o, 0, 0.30, 2349, 2349, 'sine', 0.16, 12);
    tone(o, 0.04, 0.30, 1046, 1046, 'sine', 0.12, 10);
    return o;
  },
  // 开局：上行扫频
  dayopen: function () {
    var o = buf(0.6);
    tone(o, 0, 0.5, 330, 880, 'tri', 0.30, 4.5);
    tone(o, 0.1, 0.35, 660, 1320, 'sine', 0.12, 6);
    return o;
  },
  // 收盘：下行扫频
  dayclose: function () {
    var o = buf(0.6);
    tone(o, 0, 0.48, 880, 300, 'tri', 0.30, 4.5);
    tone(o, 0.1, 0.35, 1320, 600, 'sine', 0.12, 6);
    return o;
  },
  // 强平 / 追保：三连警报
  alert: function () {
    var o = buf(0.55);
    tone(o, 0.00, 0.08, 880, 880, 'squ', 0.20, 9);
    tone(o, 0.12, 0.08, 880, 880, 'squ', 0.20, 9);
    tone(o, 0.24, 0.10, 660, 660, 'squ', 0.22, 8);
    return o;
  },
  // 小提示：轻快一挑
  popup: function () {
    var o = buf(0.2);
    tone(o, 0, 0.10, 1000, 1320, 'sine', 0.34, 14);
    return o;
  },
  // 普通消息：两声轻铃
  message: function () {
    var o = buf(0.4);
    tone(o, 0.00, 0.14, 900, 900, 'sine', 0.26, 12);
    tone(o, 0.12, 0.16, 1120, 1120, 'sine', 0.22, 11);
    return o;
  },
  // 解锁：上行闪光
  unlock: function () {
    var o = buf(0.55);
    tone(o, 0, 0.32, 600, 1600, 'sine', 0.28, 6);
    tone(o, 0.18, 0.3, 1600, 2400, 'sine', 0.14, 8);
    return o;
  },
  // 读档：平稳和弦
  logon: function () {
    var o = buf(0.9);
    arp(o, [261.63, 392.00, 523.25], 0.05, 0.75, 'sine', 0.22, 3.2);
    return o;
  },
  // 退出：下行和弦
  logoff: function () {
    var o = buf(0.9);
    arp(o, [523.25, 392.00, 261.63], 0.05, 0.75, 'sine', 0.22, 3.2);
    return o;
  },
  // 集合竞价：带颤音的钟
  ring: function () {
    var o = buf(0.9);
    var n = o.length, ph = 0, ph2 = 0;
    for (var i = 0; i < n; i++) {
      var t = i / n;
      var trem = 0.75 + 0.25 * Math.sin(2 * Math.PI * 11 * (i / SR));
      ph += 2 * Math.PI * 1200 / SR;
      ph2 += 2 * Math.PI * 1800 / SR;
      o[i] = (Math.sin(ph) * 0.26 + Math.sin(ph2) * 0.10) * Math.exp(-4.5 * t) * trem;
    }
    noise(o, 0, 0.02, 0.15, 0.6);
    return o;
  }
};

(function main() {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
  var total = 0, n = 0;
  Object.keys(RECIPES).forEach(function (name) {
    var bytes = writeWav(name, RECIPES[name]());
    total += bytes; n++;
    console.log('  ' + name + '.wav  ' + (bytes / 1024).toFixed(1) + ' KB');
  });
  console.log('\n共 ' + n + ' 个音效，合计 ' + (total / 1024 / 1024).toFixed(2) + ' MB');
})();
