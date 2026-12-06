/* 生成 14 首原创背景音乐（程序合成，无版权问题）
 * 用法：node tools/gen_music.js
 * 输出：music/bgm/*.wav  (22050Hz / 16bit / mono)
 *
 * 设计：每首由一个「段落引擎」渲染 —— pad(和弦铺底) / bass(低音) / arp(琶音) / perc(鼓点)
 * 组合出不同情绪。曲长都是整小节，首尾对齐，可直接 loop。
 */
const fs = require('fs');
const path = require('path');

const SR = 22050;
const OUT = path.join(__dirname, '..', 'music', 'bgm');

function mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }
function buf(sec) { return new Float32Array(Math.ceil(sec * SR)); }

// 波形
function wave(kind, ph) {
  var x = ph % 1;
  if (x < 0) x += 1;
  if (kind === 'sine') return Math.sin(2 * Math.PI * x);
  if (kind === 'tri') return 4 * Math.abs(x - 0.5) - 1;
  if (kind === 'saw') return 2 * x - 1;
  if (kind === 'square') return x < 0.5 ? 1 : -1;
  return Math.sin(2 * Math.PI * x);
}

// 单个音：写进 out，带 ADSR + 轻微颤音 + 一阶低通
function note(out, t0, dur, freq, amp, opt) {
  opt = opt || {};
  var kind = opt.wave || 'sine';
  var a = opt.a == null ? 0.01 : opt.a;
  var d = opt.d == null ? 0.15 : opt.d;
  var s = opt.s == null ? 0.6 : opt.s;
  var r = opt.r == null ? 0.2 : opt.r;
  var vib = opt.vib || 0;
  var det = opt.detune || 0;
  var lp = opt.lp || 1;
  var i0 = Math.floor(t0 * SR), n = Math.floor(dur * SR);
  var ph = 0, ph2 = 0, y = 0;
  var f1 = freq * (1 + det), f2 = freq * (1 - det);
  for (var i = 0; i < n; i++) {
    var idx = i0 + i;
    if (idx >= out.length) break;
    var t = i / SR;
    var env;
    if (t < a) env = t / a;
    else if (t < a + d) env = 1 - (1 - s) * ((t - a) / d);
    else if (t < dur - r) env = s;
    else env = Math.max(0, s * (1 - (t - (dur - r)) / Math.max(0.001, r)));
    var f = freq * (1 + vib * Math.sin(2 * Math.PI * 5.2 * t));
    ph += f / SR; ph2 += f1 / SR;
    var v = wave(kind, ph);
    if (det) v = 0.6 * v + 0.4 * wave(kind, ph2);
    y += (v - y) * lp;
    out[idx] += y * env * amp;
  }
}

function kick(out, t0, amp) {
  var i0 = Math.floor(t0 * SR), n = Math.floor(0.16 * SR), ph = 0;
  for (var i = 0; i < n; i++) {
    var idx = i0 + i; if (idx >= out.length) break;
    var t = i / SR;
    var f = 130 * Math.exp(-t * 26) + 42;
    ph += f / SR;
    out[idx] += Math.sin(2 * Math.PI * ph) * Math.exp(-t * 12) * amp;
  }
}
function hat(out, t0, amp) {
  var i0 = Math.floor(t0 * SR), n = Math.floor(0.06 * SR);
  for (var i = 0; i < n; i++) {
    var idx = i0 + i; if (idx >= out.length) break;
    var t = i / SR;
    out[idx] += (Math.random() * 2 - 1) * Math.exp(-t * 90) * amp;
  }
}

// 一段和弦进行 → 渲染
function render(cfg) {
  var bpm = cfg.bpm, beats = cfg.beats || 4;
  var beatSec = 60 / bpm;
  var barSec = beatSec * beats;
  var bars = cfg.progressions.length * (cfg.repeat || 1);
  var total = bars * barSec;
  var out = buf(total + 0.05);
  var progs = cfg.progressions;

  for (var b = 0; b < bars; b++) {
    var ch = progs[b % progs.length];
    var t0 = b * barSec;
    // pad
    if (cfg.pad !== false) {
      for (var k = 0; k < ch.notes.length; k++) {
        note(out, t0, barSec * 1.02, mtof(ch.notes[k]), cfg.padAmp || 0.10, {
          wave: cfg.padWave || 'sine', a: 0.35, d: 0.5, s: 0.65, r: 0.6, detune: 0.0025, lp: 0.35
        });
      }
    }
    // bass：每拍或每两拍一下
    if (cfg.bass !== false) {
      var bassStep = cfg.bassEvery || 2;
      for (var s2 = 0; s2 < beats; s2 += bassStep) {
        note(out, t0 + s2 * beatSec, beatSec * bassStep * 0.92, mtof(ch.root - 12), cfg.bassAmp || 0.16, {
          wave: cfg.bassWave || 'tri', a: 0.01, d: 0.18, s: 0.55, r: 0.12, lp: 0.8
        });
      }
    }
    // arp：八分音符循环和弦音
    if (cfg.arp !== false) {
      var div = cfg.arpDiv || 2;            // 每拍切成 div 份
      var step = beatSec / div;
      var seq = cfg.arpSeq || ch.notes;
      for (var q = 0; q < beats * div; q++) {
        var nm = seq[q % seq.length] + (cfg.arpOct || 12);
        note(out, t0 + q * step, step * 0.95, mtof(nm), cfg.arpAmp || 0.07, {
          wave: cfg.arpWave || 'tri', a: 0.004, d: 0.12, s: 0.15, r: 0.08, lp: 0.6
        });
      }
    }
    // perc
    if (cfg.perc) {
      for (var p = 0; p < beats; p++) {
        if (cfg.perc.kick && p % (cfg.perc.kickEvery || 1) === 0) kick(out, t0 + p * beatSec, cfg.perc.kickAmp || 0.22);
        if (cfg.perc.hat) hat(out, t0 + p * beatSec + beatSec / 2, cfg.perc.hatAmp || 0.05);
      }
    }
  }
  // 归一化到 -3dB，并做首尾 15ms 淡入淡出避免爆音
  var peak = 0, i;
  for (i = 0; i < out.length; i++) { var av = Math.abs(out[i]); if (av > peak) peak = av; }
  var g = peak > 0 ? 0.70 / peak : 1;
  var fade = Math.floor(0.015 * SR);
  for (i = 0; i < out.length; i++) {
    var e = 1;
    if (i < fade) e = i / fade;
    else if (i > out.length - fade) e = (out.length - i) / fade;
    out[i] *= g * e;
  }
  return out;
}

function writeWav(file, data) {
  var n = data.length;
  var b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (var i = 0; i < n; i++) {
    var v = Math.max(-1, Math.min(1, data[i]));
    b.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  fs.writeFileSync(file, b);
  return b.length;
}

// 和弦：root + 三和弦音（大/小/挂留）
function chord(root, type) {
  var third = type === 'min' ? 3 : (type === 'sus' ? 5 : 4);
  var fifth = 7;
  return { root: root, notes: [root, root + third, root + fifth, root + 12] };
}

// ---------------- 14 首 ----------------
const TRACKS = [
  {
    id: '01_title', name: '开盘之前', tip: '标题界面 / 主菜单',
    bpm: 58, padWave: 'sine', arpWave: 'tri', padAmp: 0.12, arpAmp: 0.05, bassAmp: 0.12,
    progressions: [chord(50, 'min'), chord(46, 'maj'), chord(48, 'maj'), chord(45, 'min')],
    repeat: 2, arpDiv: 2
  },
  {
    id: '02_open', name: '集合竞价', tip: '每天开盘',
    bpm: 96, padWave: 'tri', arpWave: 'tri', padAmp: 0.09, arpAmp: 0.08, bassAmp: 0.15,
    progressions: [chord(48, 'maj'), chord(53, 'maj'), chord(55, 'maj'), chord(50, 'maj')],
    repeat: 2, arpDiv: 3, perc: { kick: true, kickEvery: 2, hat: true }
  },
  {
    id: '03_calm', name: '横盘整理', tip: '平静的交易日',
    bpm: 72, padWave: 'sine', arpWave: 'sine', padAmp: 0.13, arpAmp: 0.05, bassAmp: 0.10,
    progressions: [chord(57, 'min'), chord(53, 'maj'), chord(55, 'maj'), chord(52, 'maj')],
    repeat: 2, arpDiv: 2
  },
  {
    id: '04_bull', name: '牛市上行', tip: '指数单边上涨',
    bpm: 112, padWave: 'tri', arpWave: 'tri', padAmp: 0.08, arpAmp: 0.09, bassAmp: 0.18,
    progressions: [chord(55, 'maj'), chord(62, 'maj'), chord(60, 'maj'), chord(57, 'maj')],
    repeat: 2, arpDiv: 4, perc: { kick: true, hat: true }
  },
  {
    id: '05_euphoria', name: '狂热追高', tip: '全线涨停 / 情绪过热',
    bpm: 128, padWave: 'square', arpWave: 'saw', padAmp: 0.06, arpAmp: 0.075, bassAmp: 0.19,
    progressions: [chord(52, 'maj'), chord(57, 'maj'), chord(59, 'maj'), chord(55, 'maj')],
    repeat: 2, arpDiv: 4, perc: { kick: true, hat: true, kickAmp: 0.26 }
  },
  {
    id: '06_bear', name: '阴跌不止', tip: '慢熊 / 持续下跌',
    bpm: 64, padWave: 'tri', arpWave: 'sine', padAmp: 0.12, arpAmp: 0.045, bassAmp: 0.14,
    progressions: [chord(59, 'min'), chord(55, 'min'), chord(52, 'min'), chord(57, 'min')],
    repeat: 2, arpDiv: 2
  },
  {
    id: '07_panic', name: '恐慌抛售', tip: '暴跌 / 踩踏',
    bpm: 144, padWave: 'saw', arpWave: 'square', padAmp: 0.05, arpAmp: 0.06, bassAmp: 0.20,
    progressions: [chord(48, 'min'), chord(49, 'min'), chord(51, 'min'), chord(48, 'min')],
    repeat: 2, arpDiv: 4, perc: { kick: true, hat: true, kickAmp: 0.30 }
  },
  {
    id: '08_close', name: '收盘复盘', tip: '收盘结算',
    bpm: 80, padWave: 'sine', arpWave: 'tri', padAmp: 0.13, arpAmp: 0.055, bassAmp: 0.12,
    progressions: [chord(53, 'maj'), chord(48, 'maj'), chord(50, 'maj'), chord(55, 'maj')],
    repeat: 2, arpDiv: 2
  },
  {
    id: '09_night', name: '深夜复盘', tip: '闲置 / 长时间不操作',
    bpm: 52, padWave: 'sine', arpWave: 'sine', padAmp: 0.14, arpAmp: 0.035, bassAmp: 0.10,
    progressions: [chord(54, 'min'), chord(57, 'min'), chord(50, 'maj'), chord(54, 'min')],
    repeat: 2, arpDiv: 1
  },
  {
    id: '10_news', name: '快讯', tip: '重大新闻 / 事件播报',
    bpm: 104, padWave: 'square', arpWave: 'tri', padAmp: 0.07, arpAmp: 0.085, bassAmp: 0.16,
    progressions: [chord(45, 'min'), chord(48, 'maj'), chord(45, 'min'), chord(52, 'min')],
    repeat: 2, arpDiv: 4, perc: { kick: true, kickEvery: 2, hat: true }
  },
  {
    id: '11_bank', name: '银行大厅', tip: '银行 / 存贷界面',
    bpm: 76, padWave: 'sine', arpWave: 'sine', padAmp: 0.11, arpAmp: 0.07, bassAmp: 0.11,
    progressions: [chord(58, 'maj'), chord(53, 'maj'), chord(55, 'maj'), chord(60, 'maj')],
    repeat: 2, arpDiv: 2
  },
  {
    id: '12_company', name: '董事会', tip: '我的公司 / 经营界面',
    bpm: 88, padWave: 'tri', arpWave: 'tri', padAmp: 0.10, arpAmp: 0.075, bassAmp: 0.14,
    progressions: [chord(50, 'maj'), chord(57, 'maj'), chord(55, 'maj'), chord(52, 'maj')],
    repeat: 2, arpDiv: 3, perc: { kick: true, kickEvery: 2 }
  },
  {
    id: '13_achievement', name: '达成', tip: '里程碑 / 上市成功',
    bpm: 108, padWave: 'tri', arpWave: 'square', padAmp: 0.10, arpAmp: 0.085, bassAmp: 0.16,
    progressions: [chord(48, 'maj'), chord(53, 'maj'), chord(55, 'maj'), chord(60, 'maj')],
    repeat: 2, arpDiv: 4, perc: { kick: true, hat: true }
  },
  {
    id: '14_crisis', name: '危机', tip: '崩盘 / 银行挤兑 / 退市',
    bpm: 60, padWave: 'saw', arpWave: 'sine', padAmp: 0.07, arpAmp: 0.04, bassAmp: 0.19,
    progressions: [chord(43, 'min'), chord(44, 'min'), chord(43, 'min'), chord(46, 'min')],
    repeat: 2, arpDiv: 2
  }
];

fs.mkdirSync(OUT, { recursive: true });
var total = 0;
TRACKS.forEach(function (t) {
  var data = render(t);
  var file = path.join(OUT, t.id + '.wav');
  var bytes = writeWav(file, data);
  total += bytes;
  console.log(
    t.id.padEnd(16),
    ('bpm ' + t.bpm).padEnd(8),
    (data.length / SR).toFixed(1) + 's',
    (bytes / 1024).toFixed(0) + 'KB'
  );
});
console.log('共 ' + TRACKS.length + ' 首，' + (total / 1024 / 1024).toFixed(2) + ' MB');
