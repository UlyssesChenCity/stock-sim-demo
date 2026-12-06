/* =========================================================================
 *  StockSim — 模拟内核（纯逻辑，无 DOM 依赖，可在 Node 中 headless 运行）
 *  - 价格完全由订单簿撮合产生，没有任何随机价格项
 *  - 复式记账，全系统现金 M 守恒；M 按年化 4.5% 注入居民储蓄池
 *  - NPC 破产 -> 清算 -> 新人从储蓄池取钱入场
 *  - 顶级 1% 的 NPC 会被赋予名字
 * ========================================================================= */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- consts
  var TICKS_PER_YEAR = 250;
  var ANNUAL_GROWTH = 0.045;
  var DAILY_GROWTH = Math.pow(1 + ANNUAL_GROWTH, 1 / TICKS_PER_YEAR);
  var LOT = 100;
  var COMM_RATE = 0.00025;   // 佣金
  var STAMP_RATE = 0.0005;   // 印花税（卖出）
  var LIMIT_PCT = 0.10;      // 涨跌停幅度

  // ---------------------------------------------------------------- utils
  function mulberry32(a) {
    var f = function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    f.getState = function () { return a | 0; };
    f.setState = function (v) { a = v | 0; };
    return f;
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function randn(rng) {
    var u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function nextBizDay(d) {
    var n = new Date(d.getTime());
    do { n.setDate(n.getDate() + 1); } while (n.getDay() === 0 || n.getDay() === 6);
    return n;
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function addBizDays(d0, n) {
  var d = new Date(d0.getTime());
  var step = n >= 0 ? 1 : -1;
  var left = Math.abs(n);
  while (left-- > 0) {
    if (step > 0) d = nextBizDay(d);
    else {
      do { d = new Date(d.getTime() - 86400000); } while (d.getDay() === 0 || d.getDay() === 6);
    }
  }
  return d;
}

function dateStr(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  // ---------------------------------------------------------------- sectors
  var SECTORS = {
    tech:      { zh: '科技',     en: 'Technology',      pe: 42, phase: 0.0,  growth: 0.11 },
    food:      { zh: '食品',     en: 'Food & Beverage', pe: 22, phase: 0.8,  growth: 0.04 },
    transport: { zh: '交通',     en: 'Transport',       pe: 15, phase: 1.6,  growth: 0.05 },
    pharma:    { zh: '医药',     en: 'Healthcare',      pe: 30, phase: 2.2,  growth: 0.08 },
    metal:     { zh: '有色金属', en: 'Metals & Mining', pe: 12, phase: 2.9,  growth: 0.02 },
    energy:    { zh: '能源',     en: 'Energy',          pe: 14, phase: 3.5,  growth: 0.04 },
    ce:        { zh: '消费电子', en: 'Consumer Electr', pe: 26, phase: 4.2,  growth: 0.06 },
    estate:    { zh: '地产',     en: 'Real Estate',     pe: 9,  phase: 4.8,  growth: 0.01 },
    finance:   { zh: '银行保险', en: 'Banks & Insure',  pe: 7,  phase: 5.2,  growth: 0.03 },
    internet:  { zh: '互联网',   en: 'Internet',        pe: 34, phase: 5.7,  growth: 0.09 },
    frontier:  { zh: '前沿概念', en: 'Frontier Tech',   pe: 48, phase: 1.2,  growth: 0.15 },
    media:     { zh: '文化传媒', en: 'Culture & Media', pe: 24, phase: 3.2,  growth: 0.06 }
  };
  var SECTOR_KEYS = Object.keys(SECTORS);
  for (var _sk = 0; _sk < SECTOR_KEYS.length; _sk++) SECTORS[SECTOR_KEYS[_sk]].key = SECTOR_KEYS[_sk];

  // 新股上市用的公司名（够用即可）
  var IPO_NAMES = [
    { zh: '锐昇科技', en: 'RuiSheng Tech' }, { zh: '云图数据', en: 'CloudMap Data' },
    { zh: '恒瑞智造', en: 'HengRui Mfg' },   { zh: '海川渔业', en: 'HaiChuan Fishery' },
    { zh: '金穗食品', en: 'GoldSpike Food' },{ zh: '沃野农业', en: 'Woye Agri' },
    { zh: '北辰物流', en: 'NorthStar Logi' },{ zh: '南岭矿业', en: 'NanLing Mining' },
    { zh: '宏图建材', en: 'HongTu Build' },  { zh: '万泽环保', en: 'WanZe Enviro' },
    { zh: '星弛电子', en: 'StarChi Electr' },{ zh: '博远医疗', en: 'BoYuan Medical' },
    { zh: '天成能源', en: 'TianCheng Energy' }, { zh: '灵犀互娱', en: 'LingXi Games' },
    { zh: '智联云服', en: 'ZhiLian Cloud' }, { zh: '沐阳家居', en: 'MuYang Home' },
    { zh: '鼎盛重工', en: 'DingSheng Heavy' }, { zh: '和顺乳业', en: 'HeShun Dairy' },
    { zh: '长风新材', en: 'ChangFeng Mat' }, { zh: '瀚海通信', en: 'HanHai Comm' },
    { zh: '嘉禾种业', en: 'JiaHe Seed' },    { zh: '锦程旅游', en: 'JinCheng Travel' },
    { zh: '泰合保险', en: 'TaiHe Insure' },  { zh: '晶科光电', en: 'JingKe Photon' }
  ];

  // 产业链： [上游行业, 下游行业, 权重]
  var CHAIN = [
    ['metal', 'energy', 0.4], ['metal', 'transport', 0.3], ['metal', 'estate', 0.2],
    ['energy', 'transport', 0.3], ['energy', 'ce', 0.25], ['energy', 'food', 0.2],
    ['tech', 'ce', 0.35], ['tech', 'transport', 0.25], ['tech', 'internet', 0.25], ['tech', 'frontier', 0.3],
    ['finance', 'estate', 0.4], ['finance', 'transport', 0.2], ['finance', 'ce', 0.15],
    ['internet', 'ce', 0.25], ['internet', 'media', 0.4], ['internet', 'food', 0.3],
    ['media', 'internet', 0.2], ['frontier', 'tech', 0.3],
    ['estate', 'metal', 0.2], ['estate', 'ce', 0.15],
    ['transport', 'food', 0.1]
  ];

  // 板块：'main' 主板 ±10%，'chinext' 创业板 ±20%（门槛 500 万），'star' 科创板 ±30%（门槛 1000 万）
  var BOARDS = {
    main: { zh: '主板', en: 'Main board', limit: 0.10, minEquity: 0 },
    chinext: { zh: '创业板', en: 'ChiNext', limit: 0.20, minEquity: 500000000 },
    star: { zh: '科创板', en: 'STAR', limit: 0.30, minEquity: 1000000000 }
  };

  // 按市值分板块：主板 < 1 亿，创业板 1 亿~10 亿，科创板 ≥ 10 亿（单位：分）
  // 板块门槛（单位：分）。主板 < 1 亿元，创业板 1 亿 ~ 10 亿，科创板 ≥ 10 亿元
  var BOARD_CAP = { main: 10000000000, chinext: 100000000000 };
  function boardForCap(cap) {
    if (cap >= BOARD_CAP.chinext) return 'star';
    if (cap >= BOARD_CAP.main) return 'chinext';
    return 'main';
  }

  // v126：初始货币总量下限（按 NPC 人数）。单位：分。
  // 3000 人 → $20B；3000~5000 人线性升到 $50B；此后每多 1000 人 +$20B。
  // 目的：让市场有足够深度，几千个 NPC 的资金不至于被一笔大单砸穿或抬飞。
  function mTargetByNpc(n) {
    if (!(n > 0)) n = 3000;
    var usd;
    if (n <= 3000) usd = 20e9;
    else if (n <= 5000) usd = 20e9 + (n - 3000) * 15e6;   // 2000 人 +$30B
    else usd = 50e9 + (n - 5000) * 20e6;                   // 每 1000 人 +$20B
    return Math.round(usd * 100);
  }

  World.prototype._setBoard = function (s, board, rename, keepId) {
    s.boardChangedDay = this.day;   // 换板日起 6 个月内锁定，不再变动
    var b = BOARDS[board] || BOARDS.main;
    s.board = board;
    s.boardDef = b;
    s.limitPct = b.limit;
    s.minEquity = b.minEquity;
    if (rename) {
      var num = s.code.slice(-3);
      var code = board === 'chinext' ? '300' + num : (board === 'star' ? '688' + num : '600' + num);
      // 代码撞车就沿用原代码（换板只影响规则，不影响唯一性）
      var taken = this.byId.get(code);
      if (taken && taken !== s) code = s.code;
      if (code !== s.code) {
        s.code = code;
        // 运行期只改显示代码，主键 id 保持稳定，否则持仓/委托会全部失联
        if (!keepId) {
          this.byId.delete(s.id);
          s.id = code;
          this.byId.set(code, s);
        }
      }
    }
  };

  // 这只票当前是否允许该账户交易（创业板/科创板有资金门槛）
  Stock.prototype.tradeGate = function (agent, side) {
    if (side !== 'buy') return null;   // 卖出不受门槛限制
    if (!this.minEquity) return null;
    if (!agent || !agent.equity) return null;
    if (agent.equity() >= this.minEquity) return null;
    return 'gate';
  };

  // 企业命名库：中文词根与英文写法成对出现，保证中英名指向同一家公司
  var NAME_ROOTS = [
    ['华芯', 'HuaXin'], ['中微', 'ZhongWei'], ['兆易', 'ZhaoYi'], ['澜起', 'LanQi'],
    ['北方', 'North'], ['长川', 'ChangChuan'], ['晶瑞', 'JingRui'], ['芯原', 'Chip'],
    ['远大', 'YuanDa'], ['晶辉', 'JingHui'], ['阳光', 'Sun'], ['金风', 'GoldWind'],
    ['赣新', 'GanXin'], ['天源', 'TianYuan'], ['星源', 'Star'], ['新宇', 'NewUni'],
    ['长风', 'ChangFeng'], ['蓝电', 'BlueVolt'], ['华驰', 'HuaChi'], ['福辰', 'FuChen'],
    ['鲁通', 'LuTong'], ['恒昌', 'HengChang'], ['海川', 'HaiChuan'], ['银河', 'Galaxy'],
    ['东岳', 'EastPeak'], ['南山', 'SouthHill'], ['金石', 'GoldStone'], ['云帆', 'CloudSail'],
    ['沧海', 'CangHai'], ['启明', 'QiMing'], ['天工', 'TianGong'], ['雪原', 'SnowField'],
    ['汇通', 'HuiTong'], ['安泰', 'AnTai'], ['百信', 'BaiXin'], ['仁和', 'RenHe'],
    ['广济', 'GuangJi'], ['明德', 'MingDe'], ['瑞康', 'RuiKang'], ['康宁', 'Corning'],
    ['江铜', 'JiangTong'], ['绿洲', 'Oasis'], ['锦绣', 'Splendid'], ['紫金', 'Zijin'],
    ['北辰', 'NorthStar'], ['明珠', 'Pearl'], ['璀璨', 'Bright'], ['博远', 'BoYuan'],
    ['朗诗', 'LangShi'], ['清风', 'Breeze'], ['万象', 'Vientiane'], ['同盛', 'TongSheng']
  ];
  var NAME_SUFFIX = {
    tech: [['科技', 'Tech'], ['半导体', 'Semi'], ['微电子', 'Micro'], ['集成电路', 'IC'], ['光刻', 'Litho']],
    food: [['食品', 'Foods'], ['乳业', 'Dairy'], ['酒业', 'Spirits'], ['农牧', 'Agri'], ['粮油', 'Grain']],
    transport: [['汽车', 'Auto'], ['车业', 'Motors'], ['零部件', 'Parts'], ['轨交', 'Rail'], ['航空', 'Aero']],
    pharma: [['医药', 'Pharma'], ['生物', 'Bio'], ['制药', 'Pharma'], ['疫苗', 'Vaccine'], ['医疗', 'Medical']],
    metal: [['矿业', 'Mining'], ['有色金属', 'Metals'], ['金属', 'Metal'], ['资源', 'Resources'], ['稀土', 'RareEarth']],
    energy: [['能源', 'Energy'], ['电力', 'Power'], ['石油', 'Petro'], ['燃气', 'Gas'], ['储能', 'Storage']],
    ce: [['电子', 'Electronics'], ['通讯', 'Comm'], ['智能', 'Smart'], ['光电', 'Opto'], ['家电', 'Appliances']],
    estate: [['置业', 'Estate'], ['地产', 'Realty'], ['物业', 'Property'], ['城建', 'Urban'], ['建工', 'Construction']],
    finance: [['银行', 'Bank'], ['证券', 'Securities'], ['保险', 'Insurance'], ['信托', 'Trust'], ['金控', 'FinHoldings']],
    internet: [['网络', 'Net'], ['数科', 'Digital'], ['互联', 'Internet'], ['云科', 'Cloud'], ['电商', 'Ecom']],
    frontier: [['智能', 'AI'], ['量子', 'Quantum'], ['机器人', 'Robotics'], ['航天', 'Aerospace'], ['基因', 'Genomics']],
    media: [['传媒', 'Media'], ['影业', 'Films'], ['文娱', 'Entertain'], ['出版', 'Publishing'], ['游戏', 'Games']]
  };
  // 基金命名库
  var FUND_NAMES = [
    ['远见', 'Foresight'], ['磐石', 'Bedrock'], ['恒星', 'Fixed Star'], ['潮汐', 'Tide'],
    ['长风', 'LongWind'], ['北辰', 'Polaris'], ['厚德', 'Virtue'], ['卓越', 'Excel'],
    ['沧海', 'BlueSea'], ['启元', 'Genesis'], ['恒信', 'EverTrust'], ['云帆', 'Sail']
  ];

  World.prototype._nameGen = function () {
    var self = this;
    var used = {};
    return function (sector) {
      for (var tries = 0; tries < 40; tries++) {
        var r = NAME_ROOTS[Math.floor(self.rng() * NAME_ROOTS.length)];
        var sf = (NAME_SUFFIX[sector] || NAME_SUFFIX.tech)[Math.floor(self.rng() * (NAME_SUFFIX[sector] || NAME_SUFFIX.tech).length)];
        var zh = r[0] + sf[0], en = r[1] + ' ' + sf[1];
        if (!used[zh]) { used[zh] = 1; return { zh: zh, en: en }; }
      }
      return { zh: '新公司' + (Object.keys(used).length + 1), en: 'NewCo' + (Object.keys(used).length + 1) };
    };
  };

  // ---------------------------------------------------------------- stocks
  // [code, zh, en, sector, shares, price(cents), pe]
  var STOCK_DEFS = [
    // 科技（半导体 / 光刻 / 新材料）
    ['600101', '华芯科技', 'HuaXin Tech', 'tech', 12e6, 4200, 45],
    ['600102', '中微晶圆', 'CM Wafer', 'tech', 8e6, 8800, 55],
    ['600103', '兆易存储', 'ZhaoYi Memory', 'tech', 6e6, 6500, 40],
    ['600104', '澜起微电', 'LanQi Micro', 'tech', 4.5e6, 12000, 50],
    ['600105', '北方薄膜', 'NorthFilm', 'tech', 7e6, 3300, 35],
    ['600106', '长川测试', 'ChangChuan Test', 'tech', 4e6, 5500, 42],
    ['600107', '晶瑞材料', 'JingRui Materials', 'tech', 9e6, 1800, 30],
    ['600108', '芯原设计', 'ChipOrigin', 'tech', 5.5e6, 7200, 48],
    ['600404', '三彩涂料', 'TriColor Coat', 'tech', 6e6, 2800, 20],
    ['600405', '金发新材', 'JinFa Materials', 'tech', 11e6, 1350, 18],
    ['600406', '巨鑫氟化', 'JuXin Fluor', 'tech', 7.5e6, 2100, 19],

    // 能源（电力 / 石油 / 化工）
    ['600201', '远大能源', 'YuanDa Energy', 'energy', 20e6, 2600, 16],
    ['600202', '晶辉光伏', 'JingHui Solar', 'energy', 18e6, 1250, 22],
    ['600203', '阳光逆变', 'SunPower Inv', 'energy', 11e6, 4800, 25],
    ['600204', '金风叶片', 'GoldWind Blade', 'energy', 9.5e6, 1500, 20],
    ['600205', '赣新锂业', 'GanXin Lithium', 'energy', 13e6, 3800, 14],
    ['600206', '天源锂业', 'TianYuan Lithium', 'energy', 10e6, 5200, 12],
    ['600207', '星源膜', 'StarMembrane', 'energy', 7e6, 2200, 23],
    ['600208', '新宇化学', 'NewUniverse Chem', 'energy', 8.5e6, 3000, 20],
    ['600401', '华鲁化工', 'HuaLu Chem', 'energy', 16e6, 1100, 12],
    ['600402', '恒源石化', 'HengYuan Petro', 'energy', 22e6, 820, 9],
    ['600403', '新安农化', 'XinAn Agro', 'energy', 9e6, 1600, 14],

    // 交通（汽车 / 高铁 / 航空）
    ['600301', '长风汽车', 'ChangFeng Auto', 'transport', 30e6, 1800, 12],
    ['600302', '蓝电汽车', 'BlueVolt Auto', 'transport', 26e6, 2400, 15],
    ['600303', '华驰零部件', 'HuaChi Parts', 'transport', 15e6, 950, 14],
    ['600304', '福辰玻璃', 'FuChen Glass', 'transport', 12e6, 1400, 13],
    ['600305', '鲁通轮胎', 'LuTong Tire', 'transport', 10e6, 780, 11],
    ['600306', '广通经销', 'GuangTong Motors', 'transport', 8e6, 650, 10],

    // 有色金属
    ['600501', '江铜矿业', 'JiangTong Mining', 'metal', 24e6, 1900, 10],
    ['600502', '中鑫铝业', 'ZhongXin Alu', 'metal', 28e6, 680, 9],
    ['600503', '金岭黄金', 'GoldRidge Gold', 'metal', 14e6, 3200, 14],
    ['600504', '北疆稀土', 'NorthLand Rare', 'metal', 9e6, 4500, 20],
    ['600505', '华鑫钴业', 'HuaXin Cobalt', 'metal', 7e6, 3600, 16],

    // 食品（加工食品 / 谷物肉蛋 / 酒水）
    ['600601', '黔山酒业', 'QianShan Liquor', 'food', 6e6, 18000, 28],
    ['600602', '蜀水酒业', 'ShuShui Liquor', 'food', 9e6, 9500, 24],
    ['600603', '北牧乳业', 'NorthPasture Dairy', 'food', 20e6, 850, 20],
    ['600604', '味源食品', 'WeiYuan Foods', 'food', 15e6, 520, 18],
    ['600608', '崂山啤酒', 'LaoShan Beer', 'food', 10e6, 1550, 22],
    ['600606', '惠民超市', 'HuiMin Mart', 'food', 12e6, 600, 15],

    // 消费电子（家电 / 通讯设备 / 智能穿戴）
    ['600605', '春风家电', 'SpringBreeze App', 'ce', 18e6, 1200, 14],
    ['600607', '云裳智能', 'CloudWear Smart', 'ce', 7e6, 900, 16],
    ['600609', '瀚海通信', 'HanHai Comm', 'ce', 8e6, 3800, 30],

    // 医药（创新药 / 疫苗）
    ['600701', '瑞康医药', 'RuiKang Pharma', 'pharma', 14e6, 2200, 26],
    ['600702', '明德医药', 'MingDe Pharma', 'pharma', 8e6, 3800, 32],
    ['600703', '智康疫苗', 'ZhiKang Vaccine', 'pharma', 6e6, 5500, 35],
    ['600704', '迈通医疗', 'MaiTong Medical', 'pharma', 9e6, 2600, 30],
    ['600705', '仁和堂', 'RenHeTang', 'pharma', 11e6, 1200, 24],
    ['600706', '百信药房', 'BaiXin Pharmacy', 'pharma', 7e6, 880, 20],
    ['600707', '康泰实验', 'KangTai Labs', 'pharma', 5e6, 6800, 34],

    // 银行保险
    ['600801', '华商银行', 'HuaShang Bank', 'finance', 80e6, 420, 6],
    ['600802', '兴华银行', 'XingHua Bank', 'finance', 70e6, 510, 6],
    ['600803', '江城银行', 'JiangCheng Bank', 'finance', 40e6, 730, 7],
    ['600804', '丰收农商', 'Harvest Rural', 'finance', 30e6, 360, 7],
    ['600805', '安泰保险', 'AnTai Insurance', 'finance', 35e6, 1250, 9],

    // 地产
    ['600901', '万景地产', 'WanJing Estates', 'estate', 30e6, 620, 8],
    ['600902', '保泰地产', 'BaoTai Estates', 'estate', 25e6, 540, 8],
    ['600903', '万汇商业', 'WanHui Commercial', 'estate', 18e6, 780, 9],
    ['600904', '海通建材', 'HaiTong Materials', 'estate', 16e6, 960, 11],
    ['600905', '绿洲物业', 'Oasis Property', 'estate', 12e6, 480, 12],

    // 互联网
    ['601001', '云讯科技', 'CloudCom', 'internet', 15e6, 5800, 38],
    ['601002', '星海电商', 'StarSea E-com', 'internet', 20e6, 3200, 30],
    ['601004', '团享生活', 'TuanXiang Life', 'internet', 14e6, 2800, 32],
    ['601005', '汇通支付', 'HuiTong Pay', 'internet', 10e6, 1600, 22],
    ['601007', '云枢计算', 'CloudPivot', 'internet', 9e6, 6600, 40],

    // 文化传媒（视频 / 游戏 / 影视）
    ['601003', '乐抖短视频', 'LeDou Video', 'media', 12e6, 7500, 35],
    ['601006', '幻游网络', 'Phantom Games', 'media', 8e6, 4200, 26],
    ['601011', '光华影业', 'Gloria Films', 'media', 6e6, 2600, 24],

    // 前沿概念（AI / 量子 / 机器人）
    ['601008', '灵犀智能', 'LingXi AI', 'frontier', 6e6, 7800, 60],
    ['601009', '量子跃迁', 'QuantumLeap', 'frontier', 4e6, 12000, 70],
    ['601010', '星舰机器人', 'StarBot', 'frontier', 5e6, 9800, 65]
  ];

  // ---------------------------------------------------------------- names
  var ZH_SURNAME = ('王李张刘陈杨黄赵吴周徐孙马朱胡林郭何高罗郑梁谢宋唐许韩冯邓曹彭曾萧田董潘袁蔡蒋余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤').split('');

  var ZH_GIVEN = ['伟', '芳', '娜', '敏', '静', '丽', '强', '磊', '军', '洋', '勇', '艳', '杰', '娟', '涛', '明', '超', '霞', '平', '刚',
    '桂英', '秀英', '建华', '文博', '志强', '晓明', '雨欣', '子涵', '浩然', '思远', '嘉怡', '天佑', '俊杰', '梦琪', '雅静', '海涛',
    '一鸣', '振宇', '承泽', '书瑶', '晨曦', '梓涵', '若曦', '明轩', '亦凡', '欣怡', '语桐', '博文', '思琪', '宇轩', '佳琪', '子墨',
    '皓宇', '诗涵', '峻熙', '可欣', '家豪', '雨桐', '泽宇', '梦瑶', '明哲', '安琪', '天宇', '静怡', '睿', '帆', '琳', '楠', '鑫', '璐', '倩', '航',
    '建平', '国栋', '立新', '志刚', '秀兰', '玉梅', '红梅', '春花', '国庆', '卫东', '晓东', '文军', '海燕', '丽娟', '雅琴', '振华'];

  var EN_FIRST = ['James', 'Mary', 'Robert', 'Patricia', 'John', 'Jennifer', 'Michael', 'Linda', 'David', 'Elizabeth',
    'William', 'Barbara', 'Richard', 'Susan', 'Joseph', 'Jessica', 'Thomas', 'Sarah', 'Charles', 'Karen',
    'Christopher', 'Nancy', 'Daniel', 'Lisa', 'Matthew', 'Betty', 'Anthony', 'Margaret', 'Mark', 'Sandra',
    'Donald', 'Ashley', 'Steven', 'Kimberly', 'Paul', 'Emily', 'Andrew', 'Donna', 'Joshua', 'Michelle',
    'Kenneth', 'Carol', 'Kevin', 'Amanda', 'Brian', 'Dorothy', 'George', 'Melissa', 'Edward', 'Deborah',
    'Ronald', 'Stephanie', 'Timothy', 'Rebecca', 'Jason', 'Sharon', 'Jeffrey', 'Laura', 'Ryan', 'Cynthia'];

  var EN_LAST = ['Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis', 'Rodriguez', 'Martinez',
    'Hernandez', 'Lopez', 'Gonzalez', 'Wilson', 'Anderson', 'Thomas', 'Taylor', 'Moore', 'Jackson', 'Martin',
    'Lee', 'Perez', 'Thompson', 'White', 'Harris', 'Sanchez', 'Clark', 'Ramirez', 'Lewis', 'Robinson',
    'Walker', 'Young', 'Allen', 'King', 'Wright', 'Scott', 'Torres', 'Nguyen', 'Hill', 'Flores',
    'Green', 'Adams', 'Nelson', 'Baker', 'Hall', 'Rivera', 'Campbell', 'Mitchell', 'Carter', 'Roberts',
    'Gordon', 'Foster', 'Bryant', 'Russell', 'Griffin', 'Hayes', 'Fleming', 'Barnes', 'Ross', 'Murray'];


  // 人名中英互转（拼音 / 音译）
  var PINYIN = (function () {
    var c = ('王李张刘陈杨黄赵吴周徐孙马朱胡林郭何高罗郑梁谢宋唐许韩冯邓曹彭曾萧田董潘袁蔡蒋余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤').split(''), p = ('Wang Li Zhang Liu Chen Yang Huang Zhao Wu Zhou Xu Sun Ma Zhu Hu Lin Guo He Gao Luo Zheng Liang Xie Song Tang Xu Han Feng Deng Cao Peng Zeng Xiao Tian Dong Pan Yuan Cai Jiang Yu Du Ye Cheng Su Wei Lv Ding Ren Shen Yao Lu Jiang Cui Zhong Tan Lu Wang Fan Jin Shi Liao Jia Xia Wei Fu Fang Bai Zou Meng Xiong Qin Qiu Jiang Yin Xue Yan Duan Lei Hou Long Shi Tao Li He Gu Mao Hao Gong Shao Wan Qian Yan Qin Wu Dai Mo Kong Xiang Tang').split(' '), o = {};
    for (var i = 0; i < c.length; i++) o[c[i]] = p[i];
    var g = ('伟芳娜敏静丽强磊军洋勇艳杰娟涛明超霞平刚桂英秀建华文博志晓雨欣子涵浩然思远嘉怡天佑俊梦琪雅海一鸣振宇承泽书瑶晨曦梓若轩亦凡语桐睿帆琳楠鑫璐倩航皓诗峻熙可家豪哲安国栋立新玉梅红春秋庆卫东燕琴').split(''), gp = ('Wei Fang Na Min Jing Li Qiang Lei Jun Yang Yong Yan Jie Juan Tao Ming Chao Xia Ping Gang Gui Ying Xiu Jian Hua Wen Bo Zhi Xiao Yu Xin Zi Han Hao Ran Si Yuan Jia Yi Tian You Jun Meng Qi Ya Hai Yi Ming Zhen Yu Cheng Ze Shu Yao Chen Xi Zi Ruo Xuan Yi Fan Yu Tong Rui Fan Lin Nan Xin Lu Qian Hang Hao Shi Jun Xi Ke Jia Hao Zhe An Guo Dong Li Xin Yu Mei Hong Chun Qiu Qing Wei Dong Yan Qin').split(' ');
    for (var j = 0; j < g.length; j++) if (!o[g[j]]) o[g[j]] = gp[j];
    return o;
  })();
  var TRANS_ZH = (function () {
    var a = ('James|Mary|Robert|Patricia|John|Jennifer|Michael|Linda|David|Elizabeth|William|Barbara|Richard|Susan|Joseph|Jessica|Thomas|Sarah|Charles|Karen|Christopher|Nancy|Daniel|Lisa|Matthew|Betty|Anthony|Margaret|Mark|Sandra|Donald|Ashley|Steven|Kimberly|Paul|Emily|Andrew|Donna|Joshua|Michelle|Kenneth|Carol|Kevin|Amanda|Brian|Dorothy|George|Melissa|Edward|Deborah|Ronald|Stephanie|Timothy|Rebecca|Jason|Sharon|Jeffrey|Laura|Ryan|Cynthia|Smith|Johnson|Williams|Brown|Jones|Garcia|Miller|Davis|Rodriguez|Martinez|Hernandez|Lopez|Gonzalez|Wilson|Anderson|Thomas|Taylor|Moore|Jackson|Martin|Lee|Perez|Thompson|White|Harris|Sanchez|Clark|Ramirez|Lewis|Robinson|Walker|Young|Allen|King|Wright|Scott|Torres|Nguyen|Hill|Flores|Green|Adams|Nelson|Baker|Hall|Rivera|Campbell|Mitchell|Carter|Roberts|Gordon|Foster|Bryant|Russell|Griffin|Hayes|Fleming|Barnes|Ross|Murray').split('|'), b = ('詹姆斯|玛丽|罗伯特|帕特里夏|约翰|詹妮弗|迈克尔|琳达|大卫|伊丽莎白|威廉|芭芭拉|理查德|苏珊|约瑟夫|杰西卡|托马斯|莎拉|查尔斯|凯伦|克里斯托弗|南希|丹尼尔|丽莎|马修|贝蒂|安东尼|玛格丽特|马克|桑德拉|唐纳德|阿什莉|史蒂文|金伯利|保罗|艾米丽|安德鲁|唐娜|约书亚|米歇尔|肯尼斯|卡罗尔|凯文|阿曼达|布莱恩|多萝西|乔治|梅丽莎|爱德华|黛博拉|罗纳德|斯蒂芬妮|蒂莫西|丽贝卡|杰森|莎伦|杰弗里|劳拉|瑞安|辛西娅|史密斯|约翰逊|威廉姆斯|布朗|琼斯|加西亚|米勒|戴维斯|罗德里格斯|马丁内斯|埃尔南德斯|洛佩斯|冈萨雷斯|威尔逊|安德森|托马斯|泰勒|摩尔|杰克逊|马丁|李|佩雷斯|汤普森|怀特|哈里斯|桑切斯|克拉克|拉米雷斯|刘易斯|罗宾逊|沃克|杨|艾伦|金|赖特|斯科特|托雷斯|阮|希尔|弗洛雷斯|格林|亚当斯|纳尔逊|贝克|霍尔|里维拉|坎贝尔|米切尔|卡特|罗伯茨|戈登|福斯特|布莱恩特|拉塞尔|格里芬|海斯|弗莱明|巴恩斯|罗斯|默里').split('|'), o = {};
    for (var i = 0; i < a.length; i++) o[a[i]] = b[i];
    return o;
  })();

  // ---------------------------------------------------------------- archetypes
  var ARCH = {
    value:      { wVal: 1.00, wMom: 0.05, wSent: 0.05, wDiv: 0.60, cad: 0.020, size: 0.12, noise: 0.20, chase: -0.35, rv: 0.85, sh: 1.0, dca: 0.55, compound: 0.35, zh: '价值', en: 'Value' },
    growth:     { wVal: 0.20, wMom: 0.70, wSent: 0.20, wDiv: 0.00, cad: 0.040, size: 0.15, noise: 0.30, chase: 0.35, rv: 0.40, sh: 0.35, dca: 0.20, compound: 0.60, zh: '成长', en: 'Growth' },
    momentum:   { wVal: 0.10, wMom: 0.90, wSent: 0.10, wDiv: 0.00, cad: 0.080, size: 0.18, noise: 0.25, chase: 0.90, rv: 0.20, sh: 0.55, dca: 0.10, compound: 0.10, zh: '趋势', en: 'Momentum' },
    contrarian: { wVal: 0.60, wMom: -0.50, wSent: 0.00, wDiv: 0.20, cad: 0.030, size: 0.12, noise: 0.20, chase: -0.85, rv: 0.45, sh: 0.30, dca: 0.35, compound: 0.25, zh: '逆向', en: 'Contrarian' },
    noise:      { wVal: 0.10, wMom: 0.30, wSent: 0.80, wDiv: 0.00, cad: 0.150, size: 0.25, noise: 0.50, chase: 0.50, rv: 0.30, sh: 0.00, dca: 0.15, compound: 0.00, zh: '散户', en: 'Retail' },
    day:        { wVal: 0.00, wMom: 0.60, wSent: 0.40, wDiv: 0.00, cad: 0.500, size: 0.30, noise: 0.60, chase: 1.00, rv: 0.10, sh: 0.20, dca: 0.00, compound: 0.00, zh: '短线', en: 'Day Trader' },
    index:      { wVal: 0.00, wMom: 0.00, wSent: 0.00, wDiv: 0.50, cad: 0.004, size: 0.05, noise: 0.05, chase: 0.00, rv: 0.90, sh: 0.80, dca: 1.00, compound: 0.30, zh: '指数', en: 'Index Fund' },
    founder:    { wVal: 0.30, wMom: 0.00, wSent: 0.00, wDiv: 0.30, cad: 0.002, size: 0.02, noise: 0.05, chase: 0.00, rv: 0.60, sh: 0.20, dca: 0.00, compound: 0.20, zh: '大股东', en: 'Founder' },
    whale:      { wVal: 0.50, wMom: 0.30, wSent: 0.10, wDiv: 0.10, cad: 0.010, size: 0.15, noise: 0.10, chase: 0.60, rv: 0.25, sh: 0.50, dca: 0.10, compound: 0.15, zh: '游资', en: 'Whale' }
  };

  // ---------------------------------------------------------------- order book
  function Book() { this.bids = []; this.asks = []; }

  // 盘口自检：万一有悬挂单把买价顶到卖价之上（做市商重挂、撤单竞争都可能造成），
  // 就把这些"卡住"的单从簿里摘掉，保证 bestBid < bestAsk 永远成立。
  Book.prototype.uncross = function () {
    var guard = 0;
    while (guard++ < 200) {
      var bb = this.bestBid(), ba = this.bestAsk();
      if (!bb || !ba || bb < ba) return;
      var bid = this.bids[0];
      if (!bid || !bid.orders.length) { this.bids.shift(); continue; }
      var o = bid.orders.pop();
      if (o) o.remaining = 0;
      if (!bid.orders.length) this.bids.shift();
    }
  };

  Book.prototype.add = function (order) {
    var arr = order.side === 'buy' ? this.bids : this.asks;
    var desc = order.side === 'buy';
    var i = 0;
    while (i < arr.length) {
      if (desc ? arr[i].price > order.price : arr[i].price < order.price) { i++; continue; }
      break;
    }
    if (arr[i] && arr[i].price === order.price) arr[i].orders.push(order);
    else arr.splice(i, 0, { price: order.price, orders: [order] });
  };

  Book.prototype.bestBid = function () { return this.bids.length ? this.bids[0].price : 0; };
  Book.prototype.bestAsk = function () { return this.asks.length ? this.asks[0].price : 0; };

  Book.prototype.sweepEmpty = function () {
    while (this.bids.length && this.bids[0].orders.length === 0) this.bids.shift();
    while (this.asks.length && this.asks[0].orders.length === 0) this.asks.shift();
  };

  // 撤掉某个主体留在簿上的所有挂单（做市商每日重报价前必须清干净，
  // 否则零剩余量的僵尸单会越堆越多，既挡撮合又污染盘口）
  // 清掉价格落在当日允许区间之外的挂单（昨日的旧报价、跨日跳空后的残留）
  Book.prototype.prune = function (bd) {
    if (!bd) return 0;
    var killed = 0, sides = [this.bids, this.asks];
    for (var k = 0; k < 2; k++) {
      var arr = sides[k];
      for (var i = arr.length - 1; i >= 0; i--) {
        var lv = arr[i];
        if (lv.price < bd.dn || lv.price > bd.up) {
          for (var j = 0; j < lv.orders.length; j++) { lv.orders[j].remaining = 0; killed++; }
          arr.splice(i, 1);
        }
      }
    }
    return killed;
  };

  Book.prototype.removeAgent = function (agent) {
    var sides = [this.bids, this.asks];
    for (var k = 0; k < 2; k++) {
      var arr = sides[k];
      for (var i = arr.length - 1; i >= 0; i--) {
        var keep = [];
        for (var j = 0; j < arr[i].orders.length; j++) {
          var o = arr[i].orders[j];
          if (o.agent === agent) { o.remaining = 0; continue; }
          if (o.remaining > 0) keep.push(o);
        }
        if (keep.length) arr[i].orders = keep;
        else arr.splice(i, 1);
      }
    }
  };

  // ---------------------------------------------------------------- market maker
  function MarketMaker(stock, cash, inventory) {
    this.id = 'MM_' + stock.id;
    this.isMM = true;
    this.isPlayer = false;
    this.stock = stock;
    this.cash = cash;
    this.positions = new Map();
    if (inventory > 0) this.positions.set(stock.id, { id: stock.id, qty: inventory, cost: inventory * stock.price });
    this.targetInv = inventory;
    this.orders = [];
    this.commission = 0;
    this.realized = 0;
    this.canShort = true;   // 做市商允许有限卖空，保证卖盘不消失
    this.maxShort = 0.03;
    this.marginMax = 0;       // 不再有无限授信，改用向银行借的真账本
    this.baseCash = cash;
    this.maxLong = 0.04;    // 做多库存上限（4% 股本）
    this.loans = [];        // 向银行借的钱：[{bank, amount, rate, day}]
    this.creditLimit = Math.round(cash * 5);  // 授信上限 = 自有资本 × 2
    this.qTicks = 0;        // 当日双边报价的格数
    this.qCalls = 0;        // 当日被调用报价的次数（考核分母）
    this.spreadSum = 0;     // 当日价差累计（用于算平均价差）
    this.volQty = 0;        // 当日作为做市方的成交额
    this.failDays = 0;      // 连续不达标天数
    this.suspendUntil = 0;  // 暂停做市到哪一天
    this.mmFailures = 0;
  }
  MarketMaker.prototype.quote = function (world) {
    var s = this.stock;
    this.world = world;
    s.book.removeAgent(this);
    this.orders = [];
    var fair = s.fairValue();
    if (fair <= 0) return;
    var px = s.price || fair;

    // 参考价向公允价值缓慢收敛：每天最多走 3.5%。
    // v132：价格偏离内在价值超过 12% 时，回拉力加倍——否则动量盘会
    // 把"没有利好的普涨"一路推高（实测 150 天 pf 从 1.02 漂到 1.22）。
    var devR = fair > 0 ? px / fair : 1;
    var kRev = (devR > 1.12 || devR < 0.88) ? 0.16 : 0.06;
    var ref = px + (fair - px) * kRev;
    var step = px * 0.035;
    if (ref - px > step) ref = px + step;
    if (px - ref > step) ref = px - step;

    // 订单流失衡推价（做市商被单边流冲库存，必须抬价/压价）
    ref = ref * (1 + clamp(s.flow * 34, -0.05, 0.05));

    // 危机时：价差拉大、深度抽走 —— 强制卖出的人拿到的是烂价格
    var risk = clamp((world.macro.riskOff || 0) / 40, 0, 1);
    var spread = Math.max(2, Math.round(ref * 0.0022 * (1 + 2.6 * risk)));

    // 库存偏移：库存高于目标就压低报价（偏移不能超过半个价差，否则买卖价会
    // 整体落到最新成交价之外，盘口看起来像穿价）
    // 做市义务：暂停资格期间只挂极小额、拉大价差
    this.qCalls++;
    var suspended = world.day < this.suspendUntil;
    if (suspended) { spread = Math.round(spread * 2.2); }
    if (!suspended) {
      var needCash = Math.round(s.price * Math.floor(s.shares * 0.0012) * 3);
      if (this.cash < needCash) this.mmBorrow(world, needCash - this.cash);
    }
    var invNow = this.pos(s);
    var invRatio = this.targetInv > 0 ? invNow / this.targetInv : 1;
    // 库存轻微偏移时只挪半个价差（避免盘口整体穿到最新价之外）；库存严重超配时
    // 允许更大偏移，做市商要主动把报价压低把货倒出去
    var skewMax = spread * (invRatio > 1.5 ? 6 : 0.6);
    var skew = ref * 0.006 * clamp(invRatio - 1, -2, 2);
    if (skew > skewMax) skew = skewMax;
    if (skew < -skewMax) skew = -skewMax;

    var baseQty = Math.floor((s.shares * 0.0012 * (1 - 0.7 * risk)) / LOT) * LOT;
    if (baseQty < LOT) baseQty = LOT;
    if (suspended) baseQty = Math.max(LOT, Math.floor(baseQty * 0.3 / LOT) * LOT);
    // 可卖量 = 手上的多头 + 还能新增的空头（空头额度用满也仍要挂卖单，
    // 否则库存一旦卖空、卖盘就整块消失，买的人无券可接）
    var shortCap = Math.floor(s.shares * this.maxShort / LOT) * LOT;
    var shortRoom = Math.max(0, shortCap + Math.min(0, invNow));
    var sellable = Math.max(0, invNow) + shortRoom;

    // 三档阶梯：越远越薄。既让盘口有层次，也让被吃穿一档后还有后备深度
    var band = world._band(s);
    var quoted = 0, askQuoted = 0;
    for (var L = 0; L < 3; L++) {
      var d = spread * (1 + L * 0.9);
      var bid = Math.round(ref - d - skew);
      var ask = Math.round(ref + d - skew);
      // 报价必须落在当日允许区间内，否则买单会被削价到区间里、永远吃不到卖一
      if (band) {
        if (bid < band.dn) bid = band.dn;
        if (bid > band.up) bid = band.up;
        if (ask > band.up) ask = band.up;
        if (ask < band.dn) ask = band.dn;
      }
      if (bid < 1) bid = 1;
      if (ask <= bid) ask = bid + 1;
      var qty = Math.floor(baseQty * (1 - L * 0.28) / LOT) * LOT;
      if (qty < LOT) continue;

      // 可用资金：做市商有授信额度，现金为负时仍能挂买单；但多头库存到顶就不再买
      var bp = this.buyingPower ? this.buyingPower() : Math.max(0, this.cash);
      var longFull = invNow >= Math.floor(s.shares * this.maxLong / LOT) * LOT;
      var bidQty = longFull ? LOT : Math.min(qty, Math.floor(bp / bid / LOT) * LOT);
      if (bidQty >= LOT) {
        var b = { id: world.nextOrderId(), agent: this, stock: s, side: 'buy', price: bid, remaining: bidQty, type: 'limit', t: world.tick };
        this.orders.push(b);
        world.submitOrder(b);
        quoted++;
      }
      var askQty = Math.min(qty, Math.floor(sellable / LOT) * LOT);
      if (askQty >= LOT) {
        var a = { id: world.nextOrderId(), agent: this, stock: s, side: 'sell', price: ask, remaining: askQty, type: 'limit', t: world.tick };
        this.orders.push(a);
        world.submitOrder(a);
        askQuoted++;
      }
    }
    // 做市义务统计：只要挂出一边就算"在场报价"（库存打满时另一侧本就只能挂单边，
    // 不能据此判它不履行义务）；价差考核按实际挂出的价差累计
  if (quoted > 0 || askQuoted > 0) {
    this.qTicks++;
    this.spreadSum += (spread * 2) / Math.max(1, ref);
  }
  // 兜底：额度用尽时仍挂 1 手，但价格只比参考价高 5%（而不是挂在涨停板上，
    // 那样盘口看起来像坏了）。市场永远有两边，但代价是明显的。
    if (askQuoted === 0 && band) {
      var lastAsk = Math.min(band.up, Math.max(band.dn, Math.round(ref * 1.05)));
      var ta = { id: world.nextOrderId(), agent: this, stock: s, side: 'sell', price: lastAsk, remaining: LOT, type: 'limit', t: world.tick };
      this.orders.push(ta);
      world.submitOrder(ta);
    }
    // 兜底：买单也保证至少 1 手，避免盘口只剩一边
    if (quoted === 0 && band) {
      var lastBid = Math.max(band.dn, Math.min(band.up, Math.round(ref * 0.95)));
      var tb = { id: world.nextOrderId(), agent: this, stock: s, side: 'buy', price: lastBid, remaining: LOT, type: 'limit', t: world.tick };
      this.orders.push(tb);
      world.submitOrder(tb);
    }
  };

  // ---------------------------------------------------------------- stock
  function Stock(def, idx) {
    this.id = def[0];
    this.code = def[0];
    this.zh = def[1];
    this.en = def[2];
    this.sector = def[3];
    this.sectorDef = SECTORS[def[3]];
    this.shares = def[4];
    this.floatShares = def[4];   // 流通股：只有这部分计入指数
    this.price = def[5];
    this.prevClose = def[5];
    this.chg = 0;
    this.open = null;
    this.high = 0;
    this.low = 0;
    this.volume = 0;        // 上一交易日成交量
    this.turnover = 0;      // 上一交易日成交额
    this.dayVolume = 0;     // 当日
    this.dayTurnover = 0;
    this.flow = 0;          // 净流入的指数衰减累计（驱动做市商报价偏移）
    this.shortQty = 0;      // 在场空头余额（受限售券源约束）
    this.pe0 = def[6];
    // 初始 EPS 由行业基准 PE 反推，保证开盘 P/E 就是行业倍数
    this.epsTTM = def[5] / this.sectorDef.pe;
    this.epsQ = [this.epsTTM / 4, this.epsTTM / 4, this.epsTTM / 4, this.epsTTM / 4];
    this.bookValue = this.epsTTM * 6;
    this.cash = Math.round(this.epsTTM * this.shares * 1.5);
    this.sentiment = 0;
    this.eventMul = 1;
    this.divPerShare = 0;
    this.history = [];
    this.trades = [];
    this.book = new Book();
    this.mm = null;
    this.idx = idx;
    this.world = null;
    this.board = 'main';
    this.limitPct = LIMIT_PCT;
    this.minEquity = 0;
    this.intraday = [];      // 当日分时：每格最新的成交价
  }
  Stock.prototype.fairValue = function () {
  if (this._fvTick === (this.world ? this.world.tick : -1) && this._fvVal > 0) return this._fvVal;
    var pe = this.sectorDef.pe;
    var val = this.world ? this.world.valuation : 1;
    var _rb = (this.co && this.co.ratingBias) ? (1 + this.co.ratingBias) : 1;
    if (this.govBoard) _rb *= 1 + ((this.govBoard.g || 55) - 55) / 100 * 0.25;   // 治理溢价/折价 ±10%
    var v = Math.max(1, Math.round(this.epsTTM * pe * val * this.eventMul * (1 + this.sentiment * 0.25) * _rb));
  this._fvTick = this.world ? this.world.tick : -1;
  this._fvVal = v;
  return v;
    return v;
  };
  Stock.prototype.change = function () {
    // 盘中实时涨跌幅（相对昨收），收盘后 _settleDay 写入的 chg 与之相同
    return this.prevClose > 0 ? (this.price - this.prevClose) / this.prevClose : 0;
  };
  Stock.prototype.limitUp = function () {
    return Math.round(this.prevClose * (1 + (this.limitPct || LIMIT_PCT)));
  };
  Stock.prototype.limitDown = function () {
    return Math.round(this.prevClose * (1 - (this.limitPct || LIMIT_PCT)));
  };
  Stock.prototype.atLimitUp = function () { return this.price >= this.limitUp(); };
  Stock.prototype.atLimitDown = function () { return this.price <= this.limitDown(); };
  Stock.prototype.marketCap = function () { return this.price * this.shares; };
  Stock.prototype.divYield = function () {
    return this.price > 0 ? (this.divPerShare * 4) / this.price : 0;
  };

  // ---------------------------------------------------------------- NPC
  function NPC(world, opts) {
    this.world = world;
    this.id = opts.id;
    this.isPlayer = false;
    this.isMM = false;
    this.cash = opts.cash;
    this.positions = new Map();
    this.realized = 0;
    this.name = null;
    this.nameCulture = world.rng() < 0.55 ? 'zh' : 'en';
    this.archKey = opts.arch;
    this.arch = ARCH[opts.arch];
    this.baseCash = opts.cash;
    this.born = world.tick;
    this.life = (1800 + Math.floor(world.rng() * 4200)) * PHASES;
    this.dead = false;
    this.named = false;
    this.trades = [];
    this.history = [];
    this.riskMul = 1;
    this.canShort = !!opts.canShort;
    this.maxShort = opts.maxShort || 0;
    this.shortTimer = 0;
    // 融资倍数：0 = 不用杠杆；现金变负的部分就是融资负债
    this.marginMax = opts.margin || 0;
    this.marginCalled = false;

    var a = this.arch;
    this.p = {
      wVal: a.wVal * (0.8 + world.rng() * 0.4),
      wMom: a.wMom * (0.8 + world.rng() * 0.4),
      wSent: a.wSent * (0.8 + world.rng() * 0.4),
      wDiv: a.wDiv * (0.8 + world.rng() * 0.4),
      cad: Math.min(0.92, a.cad * (0.6 + world.rng() * 0.8) * 2.4),
      size: a.size * (0.7 + world.rng() * 0.6),
      noise: a.noise,
      // 行为参数（每个 NPC 在原型基线上再抖一点，同一原型的人也不会整齐划一）
      chase: (a.chase || 0) * (0.6 + world.rng() * 0.8),
      rv: clamp((a.rv === undefined ? 0.5 : a.rv) * (0.7 + world.rng() * 0.6), 0, 1.2),
      sh: (a.sh || 0) * (0.5 + world.rng()),
      dca: (a.dca || 0) * (0.5 + world.rng()),
      compound: (a.compound || 0) * (0.5 + world.rng())
    };
    if (this.canShort) this.p.size *= 1.5;

    this.watch = [];
    var n = 6 + Math.floor(world.rng() * 18);
    for (var i = 0; i < n; i++) {
      var s = world.stocks[Math.floor(world.rng() * world.stocks.length)];
      if (this.watch.indexOf(s) < 0) this.watch.push(s);
    }
    this.beliefs = Object.create(null);
    this._eq = this.cash;
  }

  NPC.prototype.equity = function () {
    var v = this.cash;
    for (var it = this.positions.values(), r = it.next(); !r.done; r = it.next()) {
      var p = r.value;
      var s = this.world.byId.get(p.id);
      if (s) v += p.qty * s.price;
    }
    return v;
  };

  NPC.prototype.pos = function (stock) {
    var p = this.positions.get(stock.id);
    return p ? p.qty : 0;
  };

  // 证券市值（含负持仓的绝对值不计，空头按负值抵减净值）
  NPC.prototype.posValue = function () {
    var v = 0;
    for (var it = this.positions.values(), r = it.next(); !r.done; r = it.next()) {
      var p = r.value;
      var s = this.world.byId.get(p.id);
      if (s) v += p.qty * s.price;
    }
    return v;
  };

  // 可动用购买力：自有现金 + 融资额度（按净值倍数上限）
  NPC.prototype.buyingPower = function () {
    if (!this.marginMax) return Math.max(0, this.cash);
    var eq = this.equity();
    if (eq <= 0) return Math.max(0, this.cash);
    var maxPos = eq * (1 + this.marginMax);
    return Math.max(0, Math.min(maxPos - this.posValue(), this.cash + eq * this.marginMax));
  };

  NPC.prototype.belief = function (stock) {
    var b = this.beliefs[stock.id];
    if (b === undefined) {
      // v132：对数正态要减掉方差项，否则 E[belief] = fv*exp(σ²/2) > fv，
      // 全体 NPC 会系统性地多付 5%~20%，股价于是在没有任何利好时也一路往上爬。
      var sg = this.arch.noise || 0;
      b = stock.fairValue() * Math.exp(randn(this.world.rng) * sg - 0.5 * sg * sg);
      this.beliefs[stock.id] = b;
    }
    return b;
  };

  NPC.prototype.score = function (stock) {
    var p = this.p;
    var price = stock.price || 1;
    var val = clamp((this.belief(stock) - price) / price, -0.6, 0.6) * 2;
    var mom = 0;
    var h = stock.history;
    if (h.length >= 20) mom = clamp((price / h[h.length - 20].c - 1) * 4, -1, 1);
    else if (h.length >= 5) mom = clamp((price / h[h.length - 5].c - 1) * 6, -1, 1);
    var sent = stock.sentiment;
    var div = stock.divYield() * 10;
    // 动量打三折：绝对动量在全体 NPC 里同向放大，会把个股推成 90 天翻倍的妖股
    var s = p.wVal * val + p.wMom * mom * 0.25 + p.wSent * sent + p.wDiv * div;

    // —— 涨停/跌停的行为差异 ——
    // 激进的（追涨型）看到涨停更想上车、跌停更敢抄底；保守的（风险厌恶高）反过来，
    // 涨停时怕接盘、跌停时怕继续跌。这一条让"同一根涨停板"在不同性格眼里是相反信号。
    var chg = stock.chg || 0;
    var atUp = chg > 0 && stock.price >= stock.limitUp();
    var atDn = chg < 0 && stock.price <= stock.limitDown();
    if (atUp) s += p.chase * 1.0 - p.rv * 0.75;
    if (atDn) s += p.chase * 0.7 - p.rv * 0.55;
    // 单日大幅波动：波动本身劝退保守资金
    if (Math.abs(chg) > 0.06) s -= p.rv * Math.abs(chg) * 2.2;

    // —— 夏普比率：同样预期收益，波动小的更受青睐 ——
    var st = stock.stats60();
    if (p.sh > 0 && st.vol > 0) {
      var sharpe = clamp(st.mean / st.vol, -1.5, 3);
      s += p.sh * clamp(sharpe, -2, 2) * 0.10;
    }

    // —— 长期复利偏好：看三年 EPS 趋势而不是单季 ——
    if (p.compound) {
      var g = stock.epsQ && stock.epsQ.length ? stock.epsQ[3] / Math.max(0.0001, stock.epsQ[0]) : 1;
      s += p.compound * clamp((g - 1) * 0.6, -0.35, 0.35);
    }
    return s * this.riskMul;
  };

  // 最近 60 个交易日的收益均值/波动/夏普（按日缓存，3000 个 NPC 反复调用也不贵）
  Stock.prototype.stats60 = function () {
    var world = this.world;
    var day = world ? world.day : 0;
    if (this._stDay === day && this._st) return this._st;
    var h = this.history, rets = [], i;
    var from = Math.max(1, h.length - 60);
    for (i = from; i < h.length; i++) {
      if (h[i - 1].c > 0) rets.push(h[i].c / h[i - 1].c - 1);
    }
    var mean = 0, vol = 0;
    if (rets.length > 2) {
      for (i = 0; i < rets.length; i++) mean += rets[i];
      mean /= rets.length;
      for (i = 0; i < rets.length; i++) vol += (rets[i] - mean) * (rets[i] - mean);
      vol = Math.sqrt(vol / rets.length);
    }
    this._st = { mean: mean, vol: vol || 0.02, n: rets.length };
    this._stDay = day;
    return this._st;
  };

  // 每月定投：性格里 dca 高的人（指数基金、价值派、部分散户）不管价格高低，
  // 每月固定拿一笔现金买自己最看好的那只票。这是"工资进来就买"的散户本能。
  World.prototype._monthlyDca = function () {
    var i, j;
    for (i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      if (n.dead || !n.p.dca || n.p.dca < 0.3) continue;
      if (n.cash < 3000000) continue;             // 3 万元以下不投
      if (this.rng() > 0.35 * n.p.dca) continue;
      var best = null, bestScore = -9;
      var uni = n.watch.length ? n.watch : null;
      if (!uni) continue;
      for (j = 0; j < uni.length; j++) {
        var s = uni[j];
        if (!s || s.removed) continue;
        var sc = n.score(s);
        if (sc > bestScore) { bestScore = sc; best = s; }
      }
      if (!best) continue;
      // 定投金额：现金的 5%~12%；而且越贵买得越少（估值贵的时候定投也要打折）
      var cheap = clamp(1 - (best.price / Math.max(1, best.fairValue()) - 1), 0.25, 1.4);
      var amt = Math.round(n.cash * (0.05 + this.rng() * 0.07) * cheap);
      var qty = Math.floor(amt / Math.max(1, best.price) / LOT) * LOT;
      if (qty < LOT) continue;
      n._order(this, best, qty);
    }
  };

  NPC.prototype.act = function (world, scheduled) {
    if (this.dead) return;
    // scheduled=true 表示开盘抽签时已被选中，今天确定进场，这里不再掷骰子
    if (!scheduled && world.rng() > this.p.cad * PHASE_FRAC) return;

    // 信念缓慢更新（私有估值误差，这就是"噪声"的来源——在脑子里，不在价格里）
    var n = 1 + Math.floor(world.rng() * 3);
    var k, x;
    for (k = 0; k < n; k++) {
      x = this.watch[Math.floor(world.rng() * this.watch.length)];
      if (!x) continue;
      if (world.rng() < 0.35) {
        var sg2 = this.arch.noise || 0;
        this.beliefs[x.id] = x.fairValue() * Math.exp(randn(world.rng) * sg2 - 0.5 * sg2 * sg2);
      }
    }
    this.rebalance(world);
  };

  // 目标权重法：先把评分归一化成组合权重，再和当前权重比，这样"总需求"跟净值成比例，
  // 而不是跟评分的绝对大小成比例（否则价格会系统性偏离）。
  NPC.prototype.rebalance = function (world) {
    var eq = this.equity();
    if (eq <= 0) return;
    // 调仓标的 = 关注列表 ∪ 已持仓。只算关注列表会让"拿了 20% 股本但没关注这家公司"
    // 的大股东永远不减持；但反过来把大股东也当基金经理去调仓，他们会瞬间砸盘腰斩。
    // 大股东和指数基金是"粘性持有人"：只看自己手里的票，仓位顶格，不追热点。
    var sticky = (this.archKey === 'founder' || this.archKey === 'index');
    var uni = sticky ? [] : this.watch.slice();
    if (this.positions.size) {
      for (var it = this.positions.keys(), r = it.next(); !r.done; r = it.next()) {
        var ps = world.byId.get(r.value);
        if (ps && uni.indexOf(ps) < 0) uni.push(ps);
      }
    }
    var n = uni.length;
    if (!n) return;
    var scores = [], mean = 0, i, wsum = 0;
    for (i = 0; i < n; i++) {
      var sc = this.score(uni[i]);
      scores.push(sc);
      mean += sc;
    }
    mean /= n;

    // 仓位上限：情绪/动量偏好强的原型更满仓
    // 仓位中枢：全市场现金约等于市值的两倍多，中枢定太高会让所有人永远只买不卖
    var base = sticky ? 0.95
                      : clamp(0.34 + 0.26 * mean + (this.arch.wMom - 0.3) * 0.08, 0.10, 0.86);
    // 逆着估值做：市值/货币总量明显高于常态时，整体降仓位（否则钱一多就单边推高股价，
    // 十年下来 cap/M 会从 0.25 涨到几十倍，市场贵得离谱）。
    var cm = world.stats.marketCap / Math.max(1, world.stats.moneySupply);
    var cmBase = world.cmBase || 0.25;
    base *= clamp(1 + (cmBase - cm) * 760, 0.18, 1.12);
    // 上杠杆的人真的会加杠杆，否则永远等不到爆仓
    if (this.marginMax) base = Math.min(2.6, base * (1 + 1.6 * this.marginMax));

    var weights = [];
    for (i = 0; i < n; i++) {
      var w = Math.max(0, scores[i] + 0.20);   // 基线为正，避免全部清仓
      // 凯利公式定仓：把"看对的概率 × 赔率"折算成下注比例。
      // 只用半凯利（f*×2 后封顶），因为模型里的胜率本身就是有噪声的估计。
      var s0 = uni[i];
      var val0 = clamp((this.belief(s0) - s0.price) / Math.max(1, s0.price), -0.5, 0.5);
      var pWin = clamp(0.45 + scores[i] * 0.22, 0.15, 0.88);
      var payoff = clamp(1 + Math.abs(val0) * 3, 0.5, 3.0);
      var kelly = (pWin * payoff - (1 - pWin)) / payoff;
      w *= clamp(kelly * 2, 0.25, 1.9);
      weights.push(w);
      wsum += w;
    }
    if (wsum <= 0) return;

    var ideas = [];
    for (i = 0; i < n; i++) {
      var s = uni[i];
      var tw = base * weights[i] / wsum;
      var tgtQty = Math.floor((tw * eq) / s.price / LOT) * LOT;
      var d = tgtQty - this.pos(s);

      // 定减：浮盈超过 45% 且不是追涨型选手，就落袋一部分（保住复利）
      var pos0 = this.positions.get(s.id);
      if (pos0 && pos0.qty > 0 && this.p.chase < 0.4) {
        var avg0 = pos0.cost / pos0.qty;
        if (avg0 > 0 && s.price / avg0 > 1.45 && world.rng() < 0.5) {
          var trim = Math.floor(pos0.qty * 0.25 / LOT) * LOT;
          if (trim >= LOT) d = -trim;
        }
      }

      if (Math.abs(d) * s.price < eq * 0.0009) continue;
      ideas.push({ s: s, d: d });
    }
    ideas.sort(function (a, b) { return Math.abs(b.d * b.s.price) - Math.abs(a.d * a.s.price); });
    var maxOrders = 1 + Math.floor(world.rng() * 3);
    if (world.aggr > 1) maxOrders = Math.round(maxOrders * Math.min(2, world.aggr));
    for (i = 0; i < ideas.length && i < maxOrders; i++) this._order(world, ideas[i].s, ideas[i].d);
  };

  NPC.prototype._order = function (world, s, d) {
    var px = s.price;
    if (px <= 0) return;
    if (d > 0) {
      var bp = this.buyingPower();
      var budget = Math.min(bp * 0.4, d * px) * world.aggr;
      var q = Math.floor(budget / px / LOT) * LOT;
      if (q < LOT) return;
      // 限价是"最多肯出多少"，成交价仍由盘口决定；挂太窄会让公允价值偏离大的票
      // 整天没人能成交（宁可追价也不能干看着）
      var lim = Math.round(px * (1 + 0.03 + world.rng() * 0.04));
      world.submitOrder({
        id: world.nextOrderId(), agent: this, stock: s, side: 'buy',
        price: lim, remaining: q, type: 'limit', t: world.tick, expire: true
      });
    } else {
      var have = this.pos(s);
      // 可卖 = 持仓 - 已挂在卖盘的（冻结），避免连续挂单卖超（v122）
      var locked = world.lockedSell(this, s);
      var avail = have - locked;
      if (this.canShort) avail = have + Math.floor(s.shares * this.maxShort / LOT) * LOT - locked;
      var q2 = Math.min(-d, avail);
      if (q2 < LOT) return;
      var lim2 = Math.round(px * (1 - 0.03 - world.rng() * 0.04));
      if (lim2 < 1) lim2 = 1;
      world.submitOrder({
        id: world.nextOrderId(), agent: this, stock: s, side: 'sell',
        price: lim2, remaining: q2, type: 'limit', t: world.tick, expire: true
      });
    }
  };

  // 长线持有者：极低频调仓
  NPC.prototype.actPassive = function (world, scheduled) {
    if (this.dead) return;
    if (!scheduled && world.rng() > this.p.cad * PHASE_FRAC) return;
    var s = world.stocks[Math.floor(world.rng() * world.stocks.length)];
    if (!s) return;
    if (this.pos(s) > 0) return;
    var budget = Math.min(this.cash * 0.03, this.equity() * 0.02);
    var qty = Math.floor(budget / s.price / LOT) * LOT;
    if (qty < LOT) return;
    world.submitOrder({ id: world.nextOrderId(), agent: this, stock: s, side: 'buy', price: Math.round(s.price * 1.002), remaining: qty, type: 'limit', t: world.tick, expire: true });
  };

  // ---------------------------------------------------------------- player
  function Player(world, cash) {
    this.world = world;
    this.id = 'PLAYER';
    this.isPlayer = true;
    this.isMM = false;
    this.cash = cash;
    this.positions = new Map();
    this.realized = 0;
    this.name = '你';
    this.nameEn = 'You';
    this.orders = [];
    this.trades = [];
    // 玩家也能做空：需要市场开启做空、并且留足保证金（见 playerOrder 的卖出分支）
    this.canShort = world.allowShort !== false;
    this.maxShort = 0.02;
  }
  Player.prototype.equity = NPC.prototype.equity;
  Player.prototype.pos = NPC.prototype.pos;
  MarketMaker.prototype.pos = NPC.prototype.pos;
  MarketMaker.prototype.equity = NPC.prototype.equity;

  // ---------------------------------------------------------------- world
  function World(opts) {
    opts = opts || {};
    this.moneyGrowth = opts.moneyGrowth || ANNUAL_GROWTH;
    this.dailyGrowth = Math.pow(1 + this.moneyGrowth, 1 / TICKS_PER_YEAR);
    opts = opts || {};
    this.seed = opts.seed || 20261115;
    this.rng = mulberry32(this.seed);
    this.tick = 0;
    this.day = 0;
    this.phase = 0;
    this.date = new Date(2026, 0, 5);
    this.stocks = [];
    this.byId = new Map();
    this.npcs = [];
    this.mms = [];
    this.player = null;
    this.news = [];
    this.pools = { household: 0, gov: 0, foreign: 0, broker: 0 };
    this.poolsDebt = [];
    this.moneySupply = 0;
    this.targetM = 0;
    // v118：把本期流量累加进 cum（面板看历史 = cum，看本期 = flows）
    var _cumS = this.cum || (this.cum = {});
    this.flows = { inflow: 0, dividend: 0, fee: 0 , support: 0, credit: 0, rebate: 0, fee: 0, interest: 0, bad: 0 };
    this.stats = {};
    this.macro = { riskOff: 0, rate: 0.03, cycle: 0 };
    this.orderSeq = 1;
    this.nameSet = new Set();
    this.namedCount = 0;
    this.topList = [];
    this.playerRank = 0;
    this.population = opts.population || 3000;
    // 可调参数：NPC 激进度（下单规模/频率）、突发事件频率倍数
    this.aggr = clamp(opts.aggr === undefined ? 1 : opts.aggr, 0.2, 3);
    this.eventMul = clamp(opts.eventMul === undefined ? 1 : opts.eventMul, 0.1, 5);
    // 市场结构参数：每月是否有新股上市 / 是否会有公司退市 / 基金数量上限
    this.ipoOn = opts.ipo === undefined ? true : !!opts.ipo;
    this.delistOn = opts.delist === undefined ? true : !!opts.delist;
    this.maxFunds = opts.maxFunds === undefined ? 10 : Math.max(0, Math.min(100, opts.maxFunds | 0));
    // IPO 细节：每月概率、每月只数、企业规模结构（低/中/高）
    this.ipoProb = clamp(opts.ipoProb === undefined ? 0.30 : opts.ipoProb, 0.01, 1);
    this.ipoCount = clamp(opts.ipoCount === undefined ? 1 : opts.ipoCount, 1, 5) | 0;
    this.ipoScale = opts.ipoScale || 'mid';
    // 玩法规则：市场风格（牛/平衡/熊）、是否允许做空、融资额度档位
    this.mood = opts.mood || 'neutral';
    this.feeLevel = clamp(opts.feeLevel === undefined ? 1 : opts.feeLevel, 0.5, 2);
    this.marginRate = clamp(opts.marginRate === undefined ? 0.03 : opts.marginRate, 0.01, 0.08);
    this.divBase = clamp(opts.divBase === undefined ? 0.6 : opts.divBase, 0.2, 0.85);
    this.allowShort = opts.allowShort === undefined ? true : !!opts.allowShort;
    this.marginLevel = opts.marginLevel === undefined ? 1 : clamp(opts.marginLevel, 0, 2);
    this.funds = [];       // 场上所有基金（含玩家那只）
    this.fund = null;      // 玩家自己的基金
    this.companySeq = 0;
    this.co = null;        // 玩家控股的上市公司
    this.bankruptcies = 0;
    this.retirements = 0;
    this.spawnQueue = [];
    this.indexBase = 0;
    this.indexValue = 3000;
    this.indexHistory = [];
    this._eqCache = 0;

    this._setup(opts);
  }

  World.prototype.nextOrderId = function () { return this.orderSeq++; };

  // ------ setup
  World.prototype._setup = function (opts) {
    var rng = this.rng;
    var i, s;

    // 每局随机命名：所有上市公司都从命名库里生成名字（中英成对）
    var genName = this._nameGen();
    this._genName = genName;
    for (i = 0; i < STOCK_DEFS.length; i++) {
      s = new Stock(STOCK_DEFS[i], i);
      s.world = this;
      if (this.randomNames !== false) {
        var nm = genName(s.sector);
        s.zh = nm.zh;
        s.en = nm.en;
      }
      this.stocks.push(s);
      this.byId.set(s.id, s);
    }

    // 公司规模有差异：少数大公司才有资格上创业板/科创板（市值决定板块）
    var order = [];
    for (i = 0; i < this.stocks.length; i++) order.push(i);
    for (i = order.length - 1; i > 0; i--) {
      var jj = (rng() * (i + 1)) | 0;
      var tmp = order[i]; order[i] = order[jj]; order[jj] = tmp;
    }
    var SIZE_MUL = [14, 8, 5, 4, 3, 3, 2, 2];
    for (i = 0; i < SIZE_MUL.length && i < order.length; i++) {
      this.stocks[order[i]].shares = Math.floor(this.stocks[order[i]].shares * SIZE_MUL[i] / LOT) * LOT;
      this.stocks[order[i]].sizeTier = SIZE_MUL[i];
    }

    // v126：创业板/科创板给更大的股本 —— 市值不变（股本 ×k、股价 ÷k），
    // 板块由「市值」决定，所以这样改不会改变板块归属。
    // 好处：同市值下股价更低、可流通股更多，能承接大额买入，开局也不会「一股上百美元」。
    (function (W) {
      var BOARD_MUL = { chinext: 4, star: 6 };
      for (var bi2 = 0; bi2 < W.stocks.length; bi2++) {
        var sb = W.stocks[bi2];
        var bm2 = BOARD_MUL[boardForCap(sb.price * sb.shares)];
        if (!bm2) continue;
        // 只把「贵」的票拆细：保证拆完股价还不低于 $1.5，避免出现 0.3 美元一股的怪票
        bm2 = Math.min(bm2, Math.max(1, Math.floor(sb.price / 150)));
        if (bm2 <= 1) continue;
        sb.shares = Math.floor(sb.shares * bm2 / LOT) * LOT;
        sb.floatShares = Math.floor(sb.floatShares * bm2 / LOT) * LOT;
        sb.price = Math.max(1, Math.round(sb.price / bm2));
        sb.prevClose = sb.price;
        sb.boardSeed = bm2;
      }
    })(this);

    // 做市商
    for (i = 0; i < this.stocks.length; i++) {
      s = this.stocks[i];
      var cap = s.price * s.shares;
      // v129：做市商现金按市值 8% 凭空给是 v40 遗留的旧口径 —— 市值一大就会凭空造出
      // 几百亿「假货币」，把 M 顶住，还让「按市值定 M0」永远失效。改成 1%，
      // 只够挂单周转，后续缺钱由 _fundMM 按需补。
      var mm = new MarketMaker(s, Math.round(cap * 0.01), Math.floor(s.shares * 0.012));
      s.mm = mm;
      this.mms.push(mm);
    }

    // 玩家
    var _pc = (opts.playerCash === undefined || opts.playerCash === null) ? 500000000 : opts.playerCash;
    this.player = new Player(this, _pc); // 默认 500 万元
    // v102 玩家事件监测：每只票的 5 日净买入流水 / 里程碑达成标记 / 操控冷却
    this.playerExt = { flow: {}, msDone: {}, manipCd: 0, lastManipDay: -999, peak: 0, startEq: this.player.equity() };
    this.playerPoor = _pc < 1000;   // 起始资金为 0 → 白手起家，第一天发一份工资（不弹提示）
    this._playerSeed = false;

    // NPC 人群
    var archPlan = [];
    function pushMany(key, n) { for (var j = 0; j < n; j++) archPlan.push(key); }
    // 主力稀少、散户为主体：机构类合计约 4.5%，其余为个人投资者
    pushMany('founder', Math.round(this.population * 0.005));
    pushMany('index', Math.round(this.population * 0.015));
    pushMany('whale', Math.round(this.population * 0.010));
    pushMany('arb', Math.round(this.population * 0.010));
    pushMany('quant', Math.round(this.population * 0.005));
    pushMany('value', Math.round(this.population * 0.22));
    pushMany('growth', Math.round(this.population * 0.16));
    pushMany('momentum', Math.round(this.population * 0.13));
    pushMany('contrarian', Math.round(this.population * 0.11));
    pushMany('noise', Math.round(this.population * 0.29));
    pushMany('day', Math.round(this.population * 0.06));
    pushMany('dca', Math.round(this.population * 0.04));
    pushMany('panic', Math.round(this.population * 0.05));

    var id = 1;
    for (i = 0; i < archPlan.length; i++) {
      var key = archPlan[i];
      var cash;
      if (key === 'founder') cash = Math.round((5e6 + rng() * 25e6) * 100);
      else if (key === 'index') cash = Math.round((8e6 + rng() * 40e6) * 100);
      else if (key === 'whale') cash = Math.round((10e6 + rng() * 60e6) * 100);
      else cash = Math.round(Math.exp(randn(rng) * 0.9) * 420000 * 100);
      cash = clamp(cash, 2000000, 30000000000);
      var npc = new NPC(this, { id: id++, arch: key, cash: cash });
      if (key === 'whale' && rng() < 0.5) {
        npc.canShort = this.allowShort;
        npc.maxShort = 0.02;
      }
      if (!this.allowShort) npc.canShort = false;
      // 融资账户：一部分投资者上杠杆，这是"爆仓"与人口更新的来源
      var mm = this.marginLevel;
      if (mm > 0) {
        if (key === 'whale' || key === 'momentum' || key === 'day') {
          npc.marginMax = (0.5 + rng() * 0.7) * mm;
        } else if (key === 'noise' || key === 'growth') {
          if (rng() < 0.25) npc.marginMax = (0.3 + rng() * 0.5) * mm;
        }
      }
      this.npcs.push(npc);
    }

    // 财富分布：按身份标签分配（取消「20% 掌握 80%」的帕累托归一）
    // 塔尖：机构/大股东人数极少但资金集中；塔基：散户人均接近 1~5 年工资存款
    (function (w) {
      var i, capSumN = 0;
      for (i = 0; i < w.stocks.length; i++) capSumN += w.stocks[i].price * w.stocks[i].shares;
      var oldTotal = 0;
      for (i = 0; i < w.npcs.length; i++) oldTotal += w.npcs[i].cash;
      var want = Math.min(oldTotal, Math.round(capSumN * 0.25));   // 居民手上现金 ≈ 市值 / 4
      // 中位倍数：机构以「散户中位」为 1 的倍数（900 倍 ≈ 数千万级），散户按对数正态长尾
      var MED = { founder: 900, whale: 700, index: 400, arb: 160, quant: 130,
                  value: 1.6, growth: 1.2, momentum: 1.1, contrarian: 1.0,
                  noise: 0.85, day: 0.7, dca: 0.8, panic: 0.6 };
      var ws = [], sum = 0, j;
      for (i = 0; i < w.npcs.length; i++) {
        var n0 = w.npcs[i];
        var med = MED[n0.archKey] || 1;
        var mult;
        if (med >= 100) {
          mult = med * (0.4 + w.rng() * 1.2);            // 机构：中位 ±,
        } else {
          mult = med * Math.exp(1.1 * randn(w.rng));      // 散户：对数正态 σ=1.1
          var lo = med * 0.03, hi = med * 14;
          if (mult < lo) mult = lo;
          if (mult > hi) mult = hi;
        }
        ws.push(mult); sum += mult;
      }
      var give = 0;
      for (j = 0; j < w.npcs.length; j++) {
        var n = w.npcs[j];
        var c = Math.round(want * (ws[j] / sum));
        n.cash = Math.max(200000, c);                     // 至少 2,000 元，保证能下单
        n.baseCash = n.cash;
        give += n.cash;
      }
      // 没分完的钱 → 国家银行（做市与放贷本金）；银行不存在就直接进蓄金池
      var left = Math.max(0, oldTotal - give);
      if (left > 0) {
        var bk = (w.banks && w.banks.length) ? w.banks[0] : null;
        if (bk) { bk.cash += left; w._seedLeftToBank = (w._seedLeftToBank || 0) + left; }
        else w.pools.household = (w.pools.household || 0) + left;
      }
    })(this);

    // 开盘定标：让"总市值 / 货币总量"从第一天就落在均衡区间（约 0.25），
    // 否则初始持仓分布与目标仓位差得太远，预热期会先来一波 -40% 的无理由崩盘。
    var capSum0 = 0, cash0 = 0;
    for (i = 0; i < this.stocks.length; i++) capSum0 += this.stocks[i].price * this.stocks[i].shares;
    for (i = 0; i < this.npcs.length; i++) cash0 += this.npcs[i].cash;
    var k0 = capSum0 > 0 ? (0.34 * cash0) / capSum0 : 1;
    // v130：这步是「开盘点位定标」，但 k0 没有下限时会把股价直接打到几毛钱（$42 → $0.33）。
    // 价格不是调参自由变量、钱才是，所以给 k0 夹上下限，价格只做温和校正。
    if (!isFinite(k0) || k0 <= 0) k0 = 1;
    k0 = Math.max(0.35, Math.min(2.5, k0));
    if (k0 > 0 && isFinite(k0)) {
      for (i = 0; i < this.stocks.length; i++) {
        var st = this.stocks[i];
        st.price = Math.max(100, Math.round(st.price * k0));   // 股价下限 $1.00
        st.prevClose = st.price;
        st.epsTTM *= k0;
        st.bookValue *= k0;
        st.cash *= k0;
        for (var q = 0; q < st.epsQ.length; q++) st.epsQ[q] *= k0;
      }
    }

    // v132 修正：开盘价与「公允价值」严重脱节（price/fv ≈ 0.25，即全体便宜 75%），
    // NPC 一看便宜就无脑买，45 天能把指数推到 2.4 万。这里把每股收益按同一比例
    // 折算回价格水平，让开盘时 price/fv ≈ 0.85（轻微低估，给一点上涨空间，
    // 但不至于整轮行情都是"均值回归"）。
    (function alignEps(w) {
      var arr = [], i3;
      for (i3 = 0; i3 < w.stocks.length; i3++) {
        var s3 = w.stocks[i3];
        // 注意：这里不能用 fairValue()——此刻 eventMul / sentiment 可能还没初始化，
        // 算出来是 NaN，整段会被静默跳过（我就是这么踩的）。
        var fv3 = Math.round(s3.epsTTM * s3.sectorDef.pe * (w.valuation || 1) *
          (s3.eventMul || 1) * (1 + (s3.sentiment || 0) * 0.25));
        if (fv3 > 0 && s3.price > 0) arr.push(s3.price / fv3);
      }
      if (!arr.length) return;
      arr.sort(function (a, b) { return a - b; });
      var med = arr[Math.floor(arr.length / 2)];
      if (!(med > 0)) return;
      var kE = med / 1.02;
      if (!isFinite(kE) || kE <= 0 || Math.abs(kE - 1) < 0.02) return;
      for (i3 = 0; i3 < w.stocks.length; i3++) {
        var s4 = w.stocks[i3], q2;
        s4.epsTTM *= kE;
        s4.bookValue *= kE;
        if (s4.epsBase) s4.epsBase *= kE;
        for (q2 = 0; q2 < s4.epsQ.length; q2++) s4.epsQ[q2] *= kE;
        s4._fvTick = -1; s4._fvVal = 0;
      }
      if (w.epsBase) w.epsBase *= kE;
      w.__epsAlign = kE;
    })(this);

    // 保证科创板不落空：市场总市值锚定后，若没有任何一只股票市值达到 10 亿元，
    // 就把最大的那只抬成「国家级龙头」（约 12 亿），多出来的市值从其余股票等比扣掉，
    // 总市值不变、指数不跳。否则按绝对门槛分板，小市场里科创板永远是 0 家。
    (function ensureStar(w) {
      var cap = 0, biggest = null, i2;
      for (i2 = 0; i2 < w.stocks.length; i2++) {
        var s2 = w.stocks[i2];
        var c2 = s2.price * s2.shares;
        cap += c2;
        if (!biggest || c2 > biggest.price * biggest.shares) biggest = s2;
      }
      if (!biggest) return;
      var STAR_CAP = 120000000000;   // 12 亿元（略高于 10 亿门槛，留出跌回创业板的余量）
      var bigCap = biggest.price * biggest.shares;
      if (bigCap >= 100000000000) return;       // 已有科创板（10 亿元），不动
      if (cap <= STAR_CAP) return;              // 整个市场都不够 12 亿，放弃（极端小市场）
      var needAdd = STAR_CAP - bigCap;
      var othersCap = cap - bigCap;
      if (othersCap <= needAdd) return;
      var factor = (othersCap - needAdd) / othersCap;
      for (i2 = 0; i2 < w.stocks.length; i2++) {
        var s3 = w.stocks[i2];
        if (s3 === biggest) continue;
        var ns = Math.floor(s3.shares * factor / LOT) * LOT;
        s3.shares = Math.max(LOT, ns);
        s3.floatShares = Math.min(s3.floatShares, s3.shares);
      }
      biggest.shares = Math.floor((bigCap + needAdd) / biggest.price / LOT) * LOT;
      biggest.floatShares = biggest.shares;     // 龙头全流通，保证指数口径也够 10 亿
    })(this);

    // 板块按市值定：主板 <1亿、创业板 1亿~10亿、科创板 ≥10亿
    for (i = 0; i < this.stocks.length; i++) {
      s = this.stocks[i];
      this._setBoard(s, boardForCap(s.price * s.shares), true);
    }

    // 分配全部流通股
    this._distributeShares();

    // 资金池
    var capSum = 0;
    for (i = 0; i < this.stocks.length; i++) capSum += this.stocks[i].price * this.stocks[i].shares;
    // ---- 资金池：不再“凭空”写数（v114）----
    // 1) 先按 36 个月工资总额确定居民蓄金池的背书规模
    var payroll = this._monthlyPayroll();
    var poolTarget = Math.round(payroll * 36);
    // 2) 政府/外资/券商按总市值的固定小比例
    var govT = Math.round(capSum * 0.02);
    var forT = Math.round(capSum * 0.01);
    var brkT = Math.round(capSum * 0.005);
    // 3) 初始货币总量锚定 0.25×总市值；池子清零后 accounts 之和就是“已分配的现金”
    this.pools.household = 0; this.pools.household = 0; this.pools.foreign = 0; this.pools.broker = 0;
    // 4) 先把「散户现金总量」拉回合理量级：不超过总市值的 55%（防止身份定标叠加后现金膨胀）
    var INST = { index: 1, whale: 1, quant: 1, arb: 1, founder: 1 };
    var capCash = Math.round(capSum * 0.55), npcSum = 0, k2;
    for (k2 = 0; k2 < this.npcs.length; k2++) {
      var n3 = this.npcs[k2];
      if (n3.dead || INST[n3.archKey]) continue;       // v117：只压散户，机构后面按市值定标
      npcSum += Math.max(0, n3.cash || 0);
    }
    if (npcSum > capCash && npcSum > 0) {
      var f2 = capCash / npcSum;
      for (k2 = 0; k2 < this.npcs.length; k2++) {
        var n4 = this.npcs[k2];
        if (n4.dead || INST[n4.archKey]) continue;
        n4.cash = Math.round(Math.max(0, n4.cash || 0) * f2);
      }
      this._seedScale = f2;
    }
    // 4b) 机构资金按市值定标（v117）：指数基金 1.2%、大股东 0.8%、量化 0.4%、套利 0.2%（均为总市值比例，按人头平分）
    (function (W) {
      var idx = [], wh = [], qt = [], ab = [], fo = [];
      for (var i2 = 0; i2 < W.npcs.length; i2++) {
        var n2 = W.npcs[i2];
        if (n2.dead) continue;
        if (n2.archKey === 'index') idx.push(n2);
        else if (n2.archKey === 'whale') wh.push(n2);
        else if (n2.archKey === 'quant') qt.push(n2);
        else if (n2.archKey === 'arb') ab.push(n2);
        else if (n2.archKey === 'founder') fo.push(n2);
      }
      function setPool(arr, total) {
        if (!arr.length) return;
        var per = Math.round(total / arr.length);
        for (var j = 0; j < arr.length; j++) arr[j].cash = Math.max(0, per);
      }
      setPool(idx, capSum * 0.012);
      setPool(wh, capSum * 0.008);
      setPool(qt, capSum * 0.004);
      setPool(ab, capSum * 0.002);
      // 大股东：现金按其持仓市值的 0.8 倍定，最多总市值的 2%
      for (var k3 = 0; k3 < fo.length; k3++) {
        var hv = W._holderEquity(fo[k3]);
        fo[k3].cash = Math.max(0, Math.min(Math.round(hv * 0.8), Math.round(capSum * 0.02)));
      }
    })(this);

    // 5) 初始货币总量：v129 —— 改成「按市值定标」：M0 = m0Mul × capSum。
    //    理由：决定市场深度与价格的不是"有多少钱"，而是「钱 / 市值」这个比例；
    //    市值只跟股票数量、股数、股价有关，跟开局有多少 NPC 无关。
    //    m0Mul 由 tools/_t_m0sweep.js 扫出来（见 README），默认 1.6。
    var acct = this._totalMoney();                 // 池子已清零，这里只是账户现金（公司/NPC/银行/玩家）
    var m0Mul = opts.m0Mul === undefined ? 2.0 : Math.max(0.2, Number(opts.m0Mul) || 1.6);
    var m0Target = Math.round(capSum * m0Mul);
    // 底线：每个 NPC 至少有一份 $3,000 的零钱，避免人数很多时人人赤贫
    var mNpc = Math.round((this.npcs.length || 0) * 300000);
    var M0 = Math.max(m0Target, acct + poolTarget + govT + forT + brkT, mNpc);
    var rest = M0 - acct - poolTarget - govT - forT - brkT;   // 恒 >= 0
    // 6) 没分完的按 5 个单位拆：v126 ——
    //    基金 8% / 政府(蓄金池) 40% / 国家银行 16% / 私人银行 16% / 企业自身 20%
    //    基金那份一开始就会立刻买股票，比例给太大会让开局第一天指数被买飞；
    //    银行和蓄金池的钱是"深度"，只在放贷/发薪/采购时才慢慢流进市场。
    var restFund = Math.round(rest * 0.08);
    var restGov = Math.round(rest * 0.40);
    var restNB = Math.round(rest * 0.16);
    var restPB = Math.round(rest * 0.16);
    var restCo = rest - restFund - restGov - restNB - restPB;
    if (this.banks && this.banks.length) this.banks[0].cash = Math.round((this.banks[0].cash || 0) + restNB);
    else if (this.bank) this.bank.cash = Math.round((this.bank.cash || 0) + restNB);
    else this._pendingBankCapital = (this._pendingBankCapital || 0) + restNB;   // 银行尚未建立，先挂账
    this._pendingPrivateBankCash = Math.round((this._pendingPrivateBankCash || 0) + restPB);
    this._pendingFundCapital = Math.round((this._pendingFundCapital || 0) + restFund);
    this.pools.household = poolTarget + govT + restGov;   // v115：政府金库并入
    this.pools.foreign = forT;   // v115：政府金库已并入蓄金池，不再单独置位
    this.pools.broker = brkT;
    // 企业自身资金库：按各自市值比例分（公司现金用于扩产 / 研发 / 发薪）
    if (restCo > 0 && capSum > 0) {
      for (i = 0; i < this.stocks.length; i++) {
        var sCo = this.stocks[i];
        sCo.cash = Math.round((sCo.cash || 0) + restCo * (sCo.price * sCo.shares) / capSum);
      }
    }
    this.seedReport = { M0: M0, m0Target: m0Target, mNpc: mNpc, payroll: payroll, poolMonths: payroll > 0 ? this.pools.household / payroll : 0,
                        acct: acct, rest: rest, restFund: restFund, restGov: restGov, restNB: restNB, restPB: restPB, restCo: restCo,
                        capCash: capCash, npcCash: npcSum, scaled: this._seedScale || 1 };

    this.indexBase = this._floatCap();
    this.moneySupply = this._totalMoney();
    // v126：目标量从 M0 起步（M0 已包含基金/私人银行的挂账），
    // 否则预热期会判成「钱太多」而抽水，最后停在被挂账前的水位上。
    this.targetM = Math.max(this.moneySupply, M0);
    this.moneyBase = this.moneySupply;
    this.epsBase = this._aggEps();
    this.valuation = 1;

    // 机构基金（AI 经理）
    this._seedFunds();

    // 预热 120 个交易日，让图表有历史
    var warm = opts.warmup === undefined ? 120 : opts.warmup;
    for (i = 0; i < warm * PHASES; i++) this.step();
    // 预热结束后立刻按市值校正一次板块（否则开局那一整天都能看到"2 亿市值的科创板"）
    this._boardCheck();
    // 板块定了才能知道哪些票带门槛：给门槛票补齐够格的关注者
    try { this._ensureGatedWatchers(); } catch (e) { this.__gateErr = (e && e.message) || String(e); }
    // 预热期间价格会漂，把指数基点重新锚到 3000，玩家从"3000 点"开始看
    this.indexBase = Math.max(1, this._floatCap());
    this.indexHistory = [3000];
    this.stats.index = 3000;
    this.stats.indexPrev = 3000;
    // v132：估值倍数与货币增速的基准必须在「钱全部落地之后」再取一次。
    // 之前 moneyBase 是在分配前记的（$16.2B），而实际 M0 是 $23.5B，
    // 一开局 ratio 就 1.45 → 估值倍数直接顶到 1.26，等于白送 26% 的普涨。
    this.moneySupply = this._totalMoney();
    this.targetM = this.moneySupply;
    this.stats.moneySupply = this.moneySupply;
    this.moneyBase = this.moneySupply;
    this._aggEpsCache = 0;
    this.epsBase = this._aggEps() || this.epsBase;
    this.valuation = 1;
    this.stats.valuation = 1;
    // 预热期算出来的板块点位是用旧基点算的，留着会让走势图出现断崖
    for (var sk in this.sectorIdx) {
      if (!Object.prototype.hasOwnProperty.call(this.sectorIdx, sk)) continue;
      this.sectorIdx[sk].history = [];
      this.sectorIdx[sk].ver = 2;
    }
    this._updateStats();
    // 底定 M 的基准：预热结束、定标与重锚都做完之后才对齐，
    // 否则 targetM 会比实际货币量高出一截，第一年会被多印一次钱。
    this.targetM = this._totalMoney();
    this.moneySupply = this.targetM;
    this.stats.moneySupply = this.targetM;
    this.cmBase = Math.max(0.05, this._marketCap() / Math.max(1, this.targetM));
    this._initIndustry();
    this._ensureBank();
    this._applyBankPolicy();
    this.targetM = this._totalMoney();
    this.moneySupply = this.targetM;
    this.stats.moneySupply = this.targetM;
    // v132：_initIndustry / _ensureBank 还会给银行注资、可能新建银行股票，
    // 货币总量在这之后才是最终值。基准必须取在这里，否则
    // (M/moneyBase) 一开局就 >1，估值倍数白送上涨。
    this.moneyBase = this.targetM;
  };

  // v128：筹码零散化 —— 大股东 ≤70%、任何单一非控股股东 ≤10%、
  //       散户单票 ≤ 自己净值的 20%、机构单票 1%~3%。
  World.prototype._distributeShares = function () {
    var rng = this.rng, i, k, s;
    var INST = { founder: 1, index: 1, whale: 1, quant: 1, arb: 1 };
    var founders = [], indexers = [], retail = [];
    for (i = 0; i < this.npcs.length; i++) {
      var n0 = this.npcs[i];
      if (n0.dead) continue;
      if (n0.archKey === 'founder') founders.push(n0);
      else if (n0.archKey === 'index') indexers.push(n0);
      else if (!INST[n0.archKey]) retail.push(n0);
    }
    var fi = 0;
    var free = [];
    for (k = 0; k < this.stocks.length; k++) free.push(0);

    // 1) 大股东：22% 的公司单一大股东 30%~55%，其余 1~2 名创始人合计 12%~32%
    //    （stake 上限 0.55，加兜底也不会摸到 70%）
    for (k = 0; k < this.stocks.length; k++) {
      s = this.stocks[k];
      var abs1 = rng() < 0.22;
      var nF = abs1 ? 1 : (rng() < 0.45 ? 2 : 1);
      var stake = abs1 ? (0.30 + rng() * 0.25) : (0.12 + rng() * 0.20);
      var given = 0;
      for (var a = 0; a < nF && founders.length; a++) {
        var fo = founders[(fi++) % founders.length];
        var qf = Math.floor(s.shares * stake / nF / LOT) * LOT;
        if (qf <= 0) continue;
        this._give(fo, s, qf); given += qf;
      }
      free[k] = s.shares - given;

      // 2) 指数基金：10 家各 0.15%（合计 1.5%），单家远低于 10%
      for (var b = 0; b < 10 && indexers.length; b++) {
        var ix = indexers[Math.floor(rng() * indexers.length)];
        var qi = Math.floor(s.shares * 0.0015 / LOT) * LOT;
        if (qi <= 0 || free[k] < qi) continue;
        this._give(ix, s, qi); free[k] -= qi;
      }
    }

    // 3) 散户组合：每人挑 3~6 只票，花掉净值的 45%~65%，单票 10%~20%
    var order = retail.slice();
    for (i = order.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = order[i]; order[i] = order[j]; order[j] = tmp;
    }
    for (i = 0; i < order.length; i++) {
      var rr = order[i];
      var cash = Math.max(0, rr.cash || 0);
      if (cash < 100000) continue;                 // 净值不足 $1K 不建仓
      var budget = Math.round(cash * (0.45 + rng() * 0.20));
      var m = 2 + Math.floor(rng() * 3);           // 2~4 只，单只 12%~22% 净值
      for (var t2 = 0; t2 < m && budget > 0; t2++) {
        var kk = Math.floor(rng() * this.stocks.length);
        if (free[kk] <= 0) continue;
        var px = this.stocks[kk].price > 0 ? this.stocks[kk].price : 1;
        var per = Math.min(Math.round(cash * (0.12 + rng() * 0.10)), budget);
        var qty = Math.floor(per / px / LOT) * LOT;
        if (qty > free[kk]) qty = Math.floor(free[kk] / LOT) * LOT;
        if (qty <= 0) continue;
        this._give(rr, this.stocks[kk], qty);
        free[kk] -= qty; budget -= qty * px;
      }
    }

    // 4) 剩余份额：v128 —— 用一个「多轮铺开」的兜底，避免只剩几十个大户吃掉（会重新集中）
    //    每轮把所有散户洗一遍，每人最多再吃自己净值的 15%，单票上限 9.5% 股本
    var fillers = retail.slice();
    for (k = 0; k < this.stocks.length; k++) {
      s = this.stocks[k];
      var capMax = Math.floor(s.shares * 0.095 / LOT) * LOT;
      var px2 = s.price > 0 ? s.price : 1;
      for (var rd = 0; rd < 10 && free[k] > 0; rd++) {
        var moved = false;
        for (i = fillers.length - 1; i > 0; i--) {
          var jj = Math.floor(rng() * (i + 1));
          var tt = fillers[i]; fillers[i] = fillers[jj]; fillers[jj] = tt;
        }
        for (i = 0; i < fillers.length && free[k] > 0; i++) {
          var fz = fillers[i];
          if (fz.positions.size >= 5) continue;      // 每人最多 5 只，别摊得太碎
          var pos2 = fz.positions.get(s.id);
          var have = pos2 ? pos2.qty : 0;
          var room = capMax - have;
          if (room <= 0) continue;
          var fcash = Math.max(0, fz.cash || 0);
          var afford = Math.floor((fcash * 0.12) / px2 / LOT) * LOT;
          var take = Math.min(room, free[k], Math.max(0, afford));
          take = Math.floor(take / LOT) * LOT;
          if (take <= 0 || take * px2 < fcash * 0.06) continue;
          this._give(fz, s, take);
          free[k] -= take; moved = true;
        }
        if (!moved) break;
      }
      if (free[k] > 0 && founders.length) this._give(founders[k % founders.length], s, free[k]);
      else if (free[k] > 0 && retail.length) this._give(retail[k % retail.length], s, free[k]);
      free[k] = 0;
    }
  };

  World.prototype._give = function (agent, stock, qty) {
    var p = agent.positions.get(stock.id);
    if (!p) { p = { id: stock.id, qty: 0, cost: 0 }; agent.positions.set(stock.id, p); }
    p.qty += qty;
    p.cost += qty * stock.price;
  };

  // ------ money
  World.prototype._totalMoney = function () {
    var m = 0, i;
    for (i = 0; i < this.npcs.length; i++) m += this.npcs[i].cash;
    for (i = 0; i < this.mms.length; i++) m += this.mms[i].cash;
    for (i = 0; i < this.stocks.length; i++) m += this.stocks[i].cash;
    m += this.player ? this.player.cash : 0;
    for (i = 0; i < this.funds.length; i++) m += this.funds[i].cash;
    if (this.fund && this.funds.indexOf(this.fund) < 0) m += this.fund.cash;
    if (this.banks && this.banks.length) {
      for (i = 0; i < this.banks.length; i++) m += (this.banks[i].cash || 0);
    } else if (this.bank) m += this.bank.cash;
    if (this.etfs) { for (var _k in this.etfs) m += ((this.etfs[_k].agent && this.etfs[_k].agent.cash) || 0); }
    m += this.pools.household + this.pools.foreign + this.pools.broker;   // v115：政府金库已并入蓄金池
    return m;
  };
  World.prototype._floatCap = function () {
    var m = 0;
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (s.removed) continue;
      m += s.price * (s.floatShares || s.shares);
    }
    return m;
  };
  World.prototype._marketCap = function () {
    var m = 0;
    for (var i = 0; i < this.stocks.length; i++) m += this.stocks[i].price * this.stocks[i].shares;
    return m;
  };
  World.prototype._aggEps = function () {
    var e = 0;
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (s.epsTTM > 0) e += s.epsTTM * s.shares;
    }
    return e;
  };

  // 全市场估值水平：M 增速快于盈利增速 -> 抬估值，反之压估值。
  // 它只影响做市商的报价锚和 NPC 的信念，价格本身仍由订单簿决定。
  World.prototype._updateValuation = function () {
    var M = this._totalMoney();
    var E = this._aggEps();
    if (!this.moneyBase || !this.epsBase || E <= 0) return;
    // v132 修正：原来用「M / 初始M」当分子，而 M 是长期只增不减的（每年 +4.5%，
    // 还有补血），于是估值倍数会一路被抬到上限 1.7，等于给全市场装了个永久顺风。
    // 改成跟「按 4.5% 复利应该有的货币量」比：货币按政策增长时估值中性，只有超发/短缺才影响倍数。
    var yrs = (this.day || 0) / 250;
    var expectedM = this.moneyBase * Math.pow(1.045, yrs);
    var ratio = (M / expectedM) / (E / this.epsBase);
    var target = clamp(Math.pow(ratio, 0.9), 0.70, 1.70);
    // 市场风格：牛市长期给更高估值，熊市更低
    if (this.mood === 'bull') target *= 1.14;
    else if (this.mood === 'bear') target *= 0.86;
    this.valuation += (target - this.valuation) * 0.012;
  };

  // ------ matching
  // 当日允许的委托价区间：板块涨跌停价再各放宽 0.3%（允许挂在板的外沿排队）
  // 所有委托（玩家、NPC、做市商、强平）都必须经过这个区间
  World.prototype._band = function (s) {
    var lp = s.limitPct || LIMIT_PCT;
    if (!s.prevClose || s.prevClose <= 0) return null;
    var up = Math.round(s.prevClose * (1 + lp));
    var dn = Math.round(s.prevClose * (1 - lp));
    return { up: Math.round(up * 1.003), dn: Math.max(1, Math.round(dn * 0.997)) };
  };

  World.prototype.submitOrder = function (o) {
    var book = o.stock.book;
    // 板块门槛：创业板 500 万、科创板 1000 万，达不到的账户根本不能挂单
    if (o.side === 'buy' && o.stock.minEquity > 0 && o.agent && o.agent.equity) {
      // 板块资金门槛只限制买入：卖出永远不该被「钱不够」拦住
      if (o.agent._eqTick !== this.tick) {
        o.agent._eqTick = this.tick;
        o.agent._eqVal = o.agent.equity();
      }
      if (o.agent._eqVal < o.stock.minEquity) return null;
    }
    // 涨跌停：委托价超出区间的一律削到区间边界（涨停排队 / 跌停排队）
    var bd = this._band(o.stock);
    if (bd) {
      if (o.price > bd.up) o.price = bd.up;
      if (o.price < bd.dn) o.price = bd.dn;
    }
    while (o.remaining > 0) {
      var arr = o.side === 'buy' ? book.asks : book.bids;
      while (arr.length) {
        var lvl0 = arr[0];
        while (lvl0.orders.length && lvl0.orders[0].remaining <= 0) lvl0.orders.shift();
        if (lvl0.orders.length) break;
        arr.shift();
      }
      if (!arr.length) break;
      var lvl = arr[0];
      if (o.side === 'buy' ? o.price < lvl.price : o.price > lvl.price) break;
      var rest = lvl.orders[0];
      var qty = Math.min(o.remaining, rest.remaining);
      qty = this._execute(o.stock, o, rest, lvl.price, qty);
      if (qty <= 0) break;
      o.remaining -= qty;
      rest.remaining -= qty;
      if (rest.remaining <= 0) lvl.orders.shift();
      if (!lvl.orders.length) arr.shift();
    }
    if (o.remaining > 0 && o.type === 'limit') {
      // 没能成交就按原价挂进簿里。绝不把价格改成对手价——那会把"19 元买入"变成
      // "17.87 元挂在卖一"的僵尸单，用户看到的就是"委托价格失效"。
      book.add(o);
      book.uncross();
    }
    return o;
  };

  World.prototype._execute = function (stock, taker, maker, price, qty) {
    try {
      if (this.playerExt) {
        var _tk = taker.agent, _mk = maker.agent, _pv = price * qty;
        if (_tk === this.player && taker.side) stock._pflowDay = (stock._pflowDay || 0) + (taker.side === 'buy' ? _pv : -_pv);
        else if (_mk === this.player && maker.side) stock._pflowDay = (stock._pflowDay || 0) + (maker.side === 'buy' ? _pv : -_pv);
      }
    } catch (e) { }
    var takerAgent = taker.agent;
    var makerAgent = maker ? maker.agent : null;
    if (!takerAgent || !makerAgent) return 0;
  if (makerAgent.isMM) makerAgent.volQty += qty * price;
    var buyer = taker.side === 'buy' ? takerAgent : makerAgent;
    var seller = taker.side === 'buy' ? makerAgent : takerAgent;

    var bp = buyer.buyingPower ? buyer.buyingPower() : Math.max(0, buyer.cash);
    var maxQ = Math.floor(bp / (price * (1 + COMM_RATE * (this.feeLevel || 1))));
    if (maxQ <= 0) return 0;
    if (qty > maxQ) qty = maxQ;

    // 卖方持仓检查（允许做空的除外）
    // 能卖的量 = 手里的多头 + 还能新开的空头额度；卖方的空头已经很深时，
    // 只能卖"新增额度"那一部分，不能把已有的空头仓位再卖一遍。
    var sq = seller.pos(stock);
    if (sq < qty) {
      var owned = Math.max(0, sq);
      if (seller.canShort) {
        // 券源按"每个交易日可新增"计量：做市商每天都有一份额度，但当天用完就没了。
        // 用累计余额当上限会让做市商在牛市里被永久锁死（卖光了就再也不能做市）。
        var perAgent = Math.floor(stock.shares * seller.maxShort / LOT) * LOT;
        var totalCap = Math.floor(stock.shares * 0.02 / LOT) * LOT;
        // 玩家有独立的券源额度：做市商的日内额度用完后不该把玩家也锁死
        var usedToday = seller.isPlayer ? Math.max(0, -seller.pos(stock) - 0) : (stock.shortDay || 0);
        var room = seller.isPlayer ? perAgent : Math.max(0, Math.min(perAgent, totalCap - usedToday));
        if (seller.isPlayer) room = Math.max(0, perAgent - Math.max(0, -seller.pos(stock)));
        qty = Math.min(qty, owned + room);
      } else {
        qty = owned;
      }
    }
    qty = Math.floor(qty / 1);
    if (qty <= 0) return 0;

    var value = price * qty;
    var comm = Math.max(1, Math.round(value * COMM_RATE * (this.feeLevel || 1)));
    var stamp = Math.max(1, Math.round(value * STAMP_RATE * (this.feeLevel || 1)));

    buyer.cash -= value + comm;
    seller.cash += value - comm - stamp;
    this.pools.broker += comm * 2;
    this.pools.household += stamp;
    this._govIncome = (this._govIncome || 0) + stamp;   // v117：印花税计入财政收入
    this.flows.fee += comm * 2 + stamp;

    var posBefore = seller.pos(stock);
    this._addPos(buyer, stock, qty, price);
    this._addPos(seller, stock, -qty, price);
    // 空头余额：只有卖家持仓变负（或其空头加深）才计入
    var posAfter = seller.pos(stock);
    if (posBefore >= 0 && posAfter < 0) stock.shortQty += -posAfter;
    else if (posBefore < 0 && posAfter > posBefore) stock.shortQty -= Math.min(-posBefore, posAfter - posBefore);
    if (stock.shortQty < 0) stock.shortQty = 0;
    // 当日新增卖空（用于每日券源额度）：只有"从多头跨进空头"或"空头加深"才算
    if (seller.canShort) {
      var dShort = 0;
      if (posBefore >= 0 && posAfter < 0) dShort = -posAfter;
      else if (posBefore < 0 && posAfter < posBefore) dShort = posBefore - posAfter;
      if (dShort > 0) stock.shortDay = (stock.shortDay || 0) + dShort;
    }

    // 行情
    if (stock.open === null || stock.open === undefined) stock.open = price;
    if (stock.high === null || stock.high === undefined || price > stock.high) stock.high = price;
    if (stock.low === null || stock.low === undefined || price < stock.low) stock.low = price;
    stock.price = price;
    stock.chg = stock.change();
    stock.dayVolume += qty;
    stock.dayTurnover += value;
    stock.lastTradeDay = this.day;
    stock.volume = stock.dayVolume;
    stock.turnover = stock.dayTurnover;
    // 方向性流入的衰减累计：做市商据此偏移报价，这是价格"被别人买上去"的通道
    stock.flow = stock.flow * 0.88 + (taker.side === 'buy' ? qty : -qty) / stock.shares * 0.12;
    // 记录「大笔买入」：用于事后判定是否有人把股价拉起来（v116）
    try {
      if (taker && taker.side === 'buy' && stock.price > 0) {
        var nv = qty * stock.price;
        var capTwo = Math.max(1, stock.price * (stock.shares || 1)) * 0.002;
        if (nv >= capTwo) {
          stock._bigBuys = stock._bigBuys || [];
          stock._bigBuys.push({ h: taker, by: nv, day: this.day });
          if (stock._bigBuys.length > 40) stock._bigBuys.shift();
        }
      }
    } catch (e) {}

    stock.trades.push({ t: this.tick, price: price, qty: qty, side: taker.side });
    if (stock.trades.length > 60) stock.trades.shift();

    if (takerAgent.isPlayer) {
      this.player.trades.push({ t: this.tick, stock: stock, side: taker.side, price: price, qty: qty });
      if (taker.side === 'sell') this.autoRepayProceeds();
    }
    if (makerAgent.isPlayer) {
      this.player.trades.push({ t: this.tick, stock: stock, side: maker.side, price: price, qty: qty });
      if (maker.side === 'sell') this.autoRepayProceeds();
    }

    return qty;
  };

  World.prototype._addPos = function (agent, stock, dqty, price) {
    var p = agent.positions.get(stock.id);
    if (!p) { p = { id: stock.id, qty: 0, cost: 0 }; agent.positions.set(stock.id, p); }
    if (dqty > 0) {
      p.cost += dqty * price;
      p.qty += dqty;
    } else {
      var q = -dqty;
      var avg = p.qty > 0 ? p.cost / p.qty : price;
      p.cost -= avg * q;
      p.qty -= q;
      if (agent.realized !== undefined) agent.realized += (price - avg) * q;
    }
    if (p.qty === 0) agent.positions.delete(stock.id);
  };

  // ------ step
  // 一天被切成 24 个 10 分钟格子：9:30-11:30（0~11）、13:00-15:00（12~23）。
  // 价格是盘中一点点走出来的，而不是开盘瞬间把一整天的涨跌幅一次跳完。
  var PHASES = 24;
  var PHASE_FRAC = 1 / PHASES;
  var SALARY_MIN = 300000;   // 3,000 元（单位：分）
  var SALARY_MAX = 2000000;  // 20,000 元

  World.prototype.demoEv = function () {
    var s0 = this.stocks[0], s1 = this.stocks[1] || s0;
    this.logEvent({ kind: 'player', zh: '你创立了「星辰实业」并挂牌上市，注册资本 $200M。', en: 'You founded and listed a company.', stockId: s0.id, day: this.day - 60 });
    this._startRun(s1.id, 1, 6, 2.2, { kind: 'hype', zh: '某流量明星向黑粉发律师函，粉丝数创近一年新高，「' + s1.zh + '」被疯狂买入', en: 'Hype on ' + s1.en });
    this.logEvent({ kind: 'shark', zh: '境外资金集中做空「' + s0.zh + '」，累计抛压约 $210M', en: 'Foreign capital shorted ' + s0.en, stockId: s0.id, day: this.day - 20, amount: 210000000 });
  };

  // 计时包装：真实 CPU 耗时进 stats.tickMs（最近 240 个 tick）。
  // 注意：这是墙钟/CPU 时间，不受游戏内虚拟时钟影响，所以预热和加速下也有效。
  World.prototype.step = function () {
    var t0 = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
    this._mkLast = t0;
    try { return this._stepBody(); } finally {
      var t1 = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
      var arr = this.stats.tickMs || (this.stats.tickMs = []);
      arr.push(t1 - t0);
      if (arr.length > 240) arr.shift();
      this.stats.tickMsLast = t1 - t0;
      // 分阶段：把最后一个阶段补齐
      this._mark("rest");
      // 货币守恒采样（每 8 个 tick 取一次，避免 _totalMoney 本身变成成本）
      if (this.tick % 8 === 0) {
        try {
          var md = this._totalMoney() - this.stats.moneySupply;
          var ms = this.stats.mdiff || (this.stats.mdiff = []);
          ms.push(md); if (ms.length > 120) ms.shift();
          if (Math.abs(md) > Math.abs(this.stats.mdiffWorst || 0)) this.stats.mdiffWorst = md;
        } catch (e) { this.__consErr = (e && e.message) || String(e); }
      }
    }
  };
  // 阶段打点：name 之间互不重叠，全部进环形数组
  // 阶段打点：name 表示「刚刚结束的那一段」，累计进 stats.st_<name>（上限 240）
  World.prototype._mark = function (name) {
    var now = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
    if (this._mkLast == null) this._mkLast = now;
    var arr = this.stats["st_" + name] || (this.stats["st_" + name] = []);
    arr.push(now - this._mkLast);
    if (arr.length > 240) arr.shift();
    this._mkLast = now;
  };
  World.prototype._stepBody = function () {
    var i, n;
    if (this.phase === 0) this._openDay();
    this._mark("openDay");
    this.tick++;

    // 做市商每 40 分钟按盘中最新价重挂一次盘口
    if (this.phase > 0 && this.phase % 4 === 0) {
      for (i = 0; i < this.mms.length; i++) this.mms[i].quote(this);
      // 券源额度每 4 格恢复一次（相当于每小时补充一次可卖额度）。
      // 如果整天只给一次额度，上午用完下午就完全没有卖盘，买单全部失败。
      for (i = 0; i < this.stocks.length; i++) this.stocks[i].shortDay = 0;
      try { this._etfQuoteAll(); } catch (e) { this.__etfErr = (e && e.message) || String(e); }
    }

    // NPC 行动：开盘时已经抽签决定"今天谁进场"，并按仓位均分到 24 格。
    // 每格只处理自己这一批，单帧成本被摊平，不会所有人在同一刻一起算。
    this._mark("mmQuote");   // 到这里为止：开盘 + 做市重挂 + ETF 报价
    var bucket = (this.actorBuckets && this.actorBuckets[this.phase]) || null;
    if (bucket) {
      for (i = 0; i < bucket.length; i++) {
        n = bucket[i];
        if (n.dead) continue;
        if (n.archKey === 'index' || n.archKey === 'founder') n.actPassive(this);
        else n.act(this, true);          // true = 已在开盘时抽到签，不再掷骰子
      }
    }

    // 指数 ETF：把当日申购资金按 24 格慢慢买成分股（一格一次）
    try { this._etfRunSlice();
      if (this.phase === 6 && this._npcEtfBuy) this._npcEtfBuy(); } catch (e) { this.__etfErr = (e && e.message) || String(e); }
    try { if (this.phase === 6 && this._npcReadNews) this._npcReadNews(); } catch (e) { this.__npcNewsErr = (e && e.message) || String(e); }

    // 基金（AI 经理）在盘中也会下单
    for (i = 0; i < this.funds.length; i++) {
      var ff = this.funds[i];
      if (ff.ai) ff.aiAct(this);
    }

    // 分时：每格记一个最新价，用来画当日走势
    for (i = 0; i < this.stocks.length; i++) {
      var si = this.stocks[i];
      var _fl = this.focusIds;
      var _rec = (!_fl || !_fl.length) ? true : (_fl.indexOf(si.id) >= 0);
      if (_rec && !si.removed) { si.intraday.push(si.price); if (si.intraday.length > 240) si.intraday.shift(); }
    }

    // 玩家的挂单如果已经全部成交，就从委托列表里移除（不用手动撤单）
    if (this.player.orders.length) {
      var keep = [];
      for (i = 0; i < this.player.orders.length; i++) {
        if (this.player.orders[i].remaining > 0) keep.push(this.player.orders[i]);
      }
      if (keep.length !== this.player.orders.length) this.player.orders = keep;
    }

    this.phase++;
    if (this.phase >= PHASES) {
      this.phase = 0;
      this._closeDay();
    }
    // 重统计（M、指数、板块）不用每格都全量算：每 4 格一次，收盘再补一次。
    // UI 需要最新值时调用 world.refreshStats()。
    this._updateStats(this.phase % 4 !== 0);
  };

  // 供 UI 调用：玩家点开个股 / 打开面板时强制刷新一次重统计
  World.prototype.refreshStats = function () {
    this._updateStats(false);
    return this.stats;
  };

  // ---------------------------------------------------------------- v120 M 记账统一入口
// 所有“凭空造钱/销毁钱”的地方都必须走这里，moneySupply 增量同步，cum 记来源。
// 其余现金流动都是账户间转账（守恒），不经过这里。
World.prototype._mint = function (amt, why) {
  amt = Math.round(amt || 0);
  if (!amt) return 0;
  this.moneySupply += amt;
  this._mintedToday = (this._mintedToday || 0) + amt;
  if (this.stats) this.stats.moneySupply = this.moneySupply;
  this.cum = this.cum || {};
  this.cum['mint_' + (why || 'x')] = (this.cum['mint_' + (why || 'x')] || 0) + amt;
  return amt;
};
World.prototype._burn = function (amt, why) {
  amt = Math.round(amt || 0);
  if (!amt) return 0;
  this.moneySupply -= amt;
  if (this.stats) this.stats.moneySupply = this.moneySupply;
  this.cum = this.cum || {};
  this.cum['burn_' + (why || 'x')] = (this.cum['burn_' + (why || 'x')] || 0) + amt;
  return amt;
};

  // v133：股市之外的「衣食住行」——富人把超额净值的一部分取出来消费掉，
  //       钱真的离开股市（_burn），不是转到别的账户。
  // 闸门：非熊市时当日销毁总额 ≤ 当日增发额（保证货币总量仍然螺旋上升）；
  //       熊市放开到 3 倍增发 + 货币存量的 0.05%，让下跌更有戏剧性。
  // 分档费率：越富边际消费率越低，否则顶层会被抽血到门槛线上。
  World.prototype._consume = function () {
    // 熊市 = 连续 8 个交易日下跌，而不是「今天比昨天低」（否则一半的日子都算熊市）
    var idxNow = this.stats.index || 0;
    if (this._lastConsumeIdx !== undefined && idxNow < this._lastConsumeIdx) this._downStreak = (this._downStreak || 0) + 1;
    else this._downStreak = 0;
    this._lastConsumeIdx = idxNow;
    var bear = (this._downStreak || 0) >= 8;
    // 非熊市：只花掉「当日政策增发」的一半（约 0.0088% 存量），
    // 剩下的仍然注入市场，所以货币总量还是往上走的；熊市才放开成净收缩。
    var daily = Math.round(this.targetM * 0.000088);
    var budget = Math.max(0, Math.min(Math.round(this._mintedToday || 0), daily));
    if (bear) budget = Math.round(budget * 3 + this.moneySupply * 0.0005);
    if (this.consumeOff || budget <= 0) return 0;
    var FLOOR = 1000000;              // $10K（分）
    var spent = 0, i, n, eq, rate, need, got, fromCash;
    for (i = 0; i < this.npcs.length && spent < budget; i++) {
      n = this.npcs[i];
      if (!n || n.dead) continue;
      eq = n.equity();
      if (eq <= FLOOR) continue;
      // 分档：1M~10M 0.6%/日、10M~1B 0.2%、1B 以上 0.1%
      // 普惠消费：小账户也会花钱，只是比例更低；越富边际消费率越低
      rate = eq < 100000000 ? 0.004 : (eq < 1000000000 ? 0.004 : (eq < 100000000000 ? 0.002 : 0.001));
      need = Math.round((eq - FLOOR) * rate * (this.consumeScale || 1));
      if (need < 100) continue;
      if (spent + need > budget) need = budget - spent;
      if (need <= 0) break;
      got = 0;
      fromCash = Math.min(need, Math.max(0, Math.floor(n.cash)));
      if (fromCash > 0) { n.cash -= fromCash; got += fromCash; need -= fromCash; }
      // 现金不够：只在熊市里才被迫变现（牛市里「钱不够花就先不花」，
      // 否则强制卖股会在牛市里也能压价，反而变成人为打压）。
      if (need > 0 && bear) {
        var best = null, bv = -1;
        n.positions.forEach(function (p) {
          if (!p || p.qty <= 0) return;
          var st0 = this.world.byId.get(p.id);
          if (!st0 || st0.removed) return;
          var v = p.qty * st0.price;
          if (v > bv) { bv = v; best = p; }
        }, n);
        if (best && best.qty >= 100) {
          var st = this.byId.get(best.id);
          if (st && st.price > 0 && !(st.limitDown && st.price <= st.limitDown())) {
            var maxQ = Math.min(Math.floor(best.qty * 0.02 / 100) * 100,
                                Math.floor(st.shares * 0.001 / 100) * 100);
            var qty = Math.min(maxQ, Math.max(100, Math.floor(need / st.price / 100) * 100));
            if (qty >= 100) {
              var px = Math.max(1, Math.round(st.price * 0.985));
              var fill = this._execute(st, { agent: n, side: 'sell' }, { agent: st.mm, side: 'buy' }, px, qty);
              if (fill > 0) { got += Math.round(fill * px); need -= Math.round(fill * px); }
            }
          }
        }
      }
      if (got > 0) {
        this._burn(got, 'consume');
        this.targetM = Math.max(0, this.targetM - got);   // 销毁的不再补发
        this._logFlow('npc:' + ((n.id !== undefined) ? n.id : i), 'burn', got, 'consume');
        spent += got;
      }
    }
    this._consumedToday = spent;
    this.stats.consume = spent;
    this.stats.consumedTotal = (this.stats.consumedTotal || 0) + spent;
    return spent;
  };
World.prototype._logFlow = function (from, to, amt, why) {
  amt = Math.round(amt || 0);
  if (!amt) return;
  this.flowLog = this.flowLog || [];
  this.flowLog.push({ t: this.tick, f: from, o: to, a: amt, w: why });
  if (this.flowLog.length > 2000) { this.flowLog.splice(0, this.flowLog.length - 2000); this.flowDropped = (this.flowDropped || 0) + 1; }
};

World.prototype._openDay = function () {
  // v133：当日增发额从 0 起算，供「消费销毁不超过增发」的闸门使用
  this._mintedToday = 0;
  this._consumedToday = 0;
  if (this.day > 0 && this.day % 250 === 0 && this._fiscalDay !== this.day) {
    this._fiscalDay = this.day;
    try { this._govAnnualReport(); } catch (e) { if (typeof window !== 'undefined') window.__fiscalErr = e && e.message; }
  }

    // 白手起家：第一天收到一份 5,000 元工资做启动资金（不弹提示、不写新闻）
    if (this.day === 1 && this.playerPoor && !this._playerSeed) {
      var _seedAmt = 500000;                      // 5,000 元（分）
      if (this.pools.household < _seedAmt) this._poolTopUp(_seedAmt - this.pools.household);
      this.pools.household -= _seedAmt;
      this.player.cash += _seedAmt;
      if (this.flows) this.flows.salary = (this.flows.salary || 0) + _seedAmt;
      this._playerSeed = true;
    }
    var i, n0, n1, i0;
    this.day++;
    this.date = nextBizDay(this.date);
    // v128：新股上市满 21 个交易日，涨跌幅恢复到板块默认
    for (var lr = 0; lr < this.stocks.length; lr++) {
      var sLr = this.stocks[lr];
      if (sLr._limitRestore != null && sLr.listDay != null && this.day - sLr.listDay === 21) {
        sLr.limitPct = sLr._limitRestore;
        sLr._limitRestore = null;
      }
    }
    // v126：开局第一个交易日前把指数基点重新锚到 3000（见 _setup 里的 _anchorPending）
    if (this._anchorPending) {
      this._anchorPending = false;
      this.indexBase = Math.max(1, this._floatCap());
      this.indexHistory = [3000];
      this.stats.index = 3000;
      this.stats.indexPrev = 3000;
    }
    // v117：只清零已知键，别把 tax / fine / procure / bailout 这些新键整个丢掉
    if (!this.flows) this.flows = {};
    var _cumZ = this.cum || (this.cum = {});
    for (var _fz in this.flows) { if (this.flows[_fz]) _cumZ[_fz] = (_cumZ[_fz] || 0) + this.flows[_fz]; }
    for (var _fk in this.flows) if (Object.prototype.hasOwnProperty.call(this.flows, _fk)) this.flows[_fk] = 0;

    // 0) 开盘抽签：决定"今天谁进市场"，按 24 格随机分配。
    //    step() 每格只处理自己这一批，单帧成本被摊平；同时省掉了
    //    原来每格都要遍历全部 NPC 掷骰子的开销。
    this.actorBuckets = [];
    for (i = 0; i < PHASES; i++) this.actorBuckets.push([]);
    var actors = 0;
    for (i = 0; i < this.npcs.length; i++) {
      n0 = this.npcs[i];
      if (n0.dead) continue;
      if (this.rng() > n0.p.cad) continue;
      this.actorBuckets[Math.floor(this.rng() * PHASES)].push(n0);
      actors++;
    }
    this.stats.actorsToday = actors;

    // 0b) 机构对冷门股的"敏锐度"：换手极低 + 明显错价的票，由套利/量化/指数基金先下小额信号单
    try { this._liquidityInject(); } catch (e) { if (typeof window !== 'undefined') window.__liqErr = e && e.message; }
    // 0c) 监管平抑：股价长期虚高的票，政府约谈主要股东强制折价减持（v124）
    try { this._capSweep(); } catch (e2) { if (typeof window !== 'undefined') window.__capErr = e2 && e2.message; }

    // 1) 货币增速 4.5%：把 M 拉回这条目标曲线上——少了就补（居民新增储蓄），
    //    多了就抽（企业缴税/分红回流）。只补不抽的话，企业留存利润会让 M
    //    越滚越大，钱变松、股价单边上涨。新增的钱大部分直接进投资者手里
    //    （他们会拿去买股票），小部分进储蓄池用于新人入市、分红垫付和发工资。
    this.targetM = Math.round(this.targetM * (this.dailyGrowth || DAILY_GROWTH));
    // v131：M 跟着市值走 —— 股价涨了就把「钱」补上来（不然 M/市值 被稀释，
    // 市场变成钱荒，冷门股整日零成交）；跌了只做温和回收，避免把散户的血抽干。
    // v132 修正：原来的写法是「wantM = cap*2，立刻补齐」，等于给市场装了一台印钞机：
    //   印钱 → 有人拿钱买股票 → 价格涨 → 市值涨 → 印更多钱 → ……
    //   实测 45 个交易日就把指数从 3000 推到 24541、M 从 23.5B 打到 194.7B。
    //   现在改成「只用每天 0.1% 的步长腾挪」：补血慢、抽水也慢，钱不会自己生钱。
    (function (W) {
      var capNow = 0, k;
      for (k = 0; k < W.stocks.length; k++) capNow += W.stocks[k].price * W.stocks[k].shares;
      var ratio = W.m0Ratio || 2.0;
      var wantM = Math.round(capNow * ratio);
      // 只有真的「钱荒」（货币不足市值的 1.1 倍）才补，而且每天最多 0.05%；
      // 钱够用时什么都不做——不能让股价上涨变成印钞的理由。
      if (wantM > W.targetM && (W.moneySupply || 0) < capNow * 1.1) {
        W.targetM = Math.min(wantM, Math.round(W.targetM * 1.0005));
      }
    })(this);
    var M = this._totalMoney();
    // v133：股市之外的消费——排在货币投放之后，当日增发额已知，
    // 才能保证「非熊市时销毁 ≤ 增发」。
    try { this._consume(); } catch (e) { if (typeof window !== 'undefined') window.__consumeErr = e && e.message; }

    if (this.targetM > M) {
      var add = Math.round(this.targetM - M);
      this._mint(add, 'growth');
      // 年度增发：按“人口权重”均分给散户（机构不参与），符合用户设定（v114）

      var RETAIL = { noise: 1, value: 1, growth: 1, momentum: 1, contrarian: 1, day: 1, dca: 1, panic: 1 };
      var ret = [], totW = 0;
      for (i0 = 0; i0 < this.npcs.length; i0++) {
        n0 = this.npcs[i0];
        if (n0.dead || !RETAIL[n0.archKey]) continue;
        ret.push(n0); totW += 1;
      }
      if (totW > 0) {
        var per = Math.floor(add / totW);
        for (i0 = 0; i0 < ret.length; i0++) ret[i0].cash += per;
        var rem = add - per * totW;
        if (rem > 0 && ret.length) ret[0].cash += rem;
      } else {
        this.pools.household += add;
      }
      this.flows.inflow += add;
      this._logFlow('cb', totW > 0 ? 'retail' : 'pool', add, 'mint');
    } else if (M > this.targetM) {
      // 抽水：先抽公司账上的留存现金（相当于分红/缴税），不够再从居民储蓄池抽
      var over = Math.round(M - this.targetM);
      var take = 0;
      for (i = 0; i < this.stocks.length && take < over; i++) {
        var sc = this.stocks[i];
        if (!sc || sc.removed) continue;
        if (sc.co) continue;                     // 玩家公司在经营的，不从它账上抽
        var room2 = Math.floor(sc.cash * 0.01);   // 其它公司每天最多 1%
        if (room2 <= 0) continue;
        var d2 = Math.min(room2, over - take);
        sc.cash -= d2;
        take += d2;
      }
      if (take < over) {
        var d3 = Math.min(Math.max(0, this.pools.household), over - take);
        this.pools.household -= d3;
        take += d3;
      }
      if (take > 0) { this.flows.fee += take; this._burn(take, 'drain'); this._logFlow('corp', 'burn', take, 'drain'); }
    }

    // v120：大股东现金/持仓联动——分红吃太多现金就增持自家票，现金枯竭就减持
    if (this.day % 21 === 11) { try { this._holderRebalance(); } catch (e) { if (typeof window !== 'undefined') window.__holderErr = e && e.message; } }

    // 2) 宏观 + 个股事件
    this._macroStep();
    this._stockEvents();
    try { this._cycleTick(); } catch (e) { this.__cycErr = (e && e.message) || String(e); }
    if (this._specialEvents) this._specialEvents();
    if (this._tickRuns) this._tickRuns();
    if (this.day % 3 === 0) this._researchNotes();

    // 3) 个股日内状态复位（开盘价/最高/最低/当日成交量都从今早重新算）
    for (i = 0; i < this.stocks.length; i++) {
      var so = this.stocks[i];
      so._daily(this);
      so.open = null;
      so.high = null;
      so.low = null;
      so.dayVolume = 0;
    so.chg = so.prevClose > 0 ? (so.price - so.prevClose) / so.prevClose : 0;
      so.dayTurnover = 0;
      so.volume = 0;
      so.turnover = 0;
      so.intraday = [];
      so.shortDay = 0;
      // 昨日残留的挂单如果价格已经落在今天的涨跌停区间之外，直接作废
      so.book.prune(this._band(so));
    }

    // 4) 开盘报价
    for (i = 0; i < this.mms.length; i++) this.mms[i].quote(this);

    // 5) 每月发工资（21 个交易日 ≈ 一个月）：钱从居民储蓄池进投资者口袋，
    //    总额不变（是转移不是印钞），但能明显降低融资盘被强平的概率。
    if (this.day % 21 === 0) {
      if (this._poolTopUp) this._poolTopUp(1000000000);
      this._paySalaries();
      this._monthlyDca();
      this._monthlyCorporate();
      this._companyMonthly();
      if (this.day % 250 === 0) this._companyAnnual();
    }

    // v100/v101：新板块诞生 + 三类事件（双轨频率）
    try { if (this._maybeBirthSector) this._maybeBirthSector(); } catch (e) { this.__secErr = (e && e.message) || String(e); }
    try { if (this._maybeEvents) this._maybeEvents(); } catch (e) { this.__evErr = (e && e.message) || String(e); }
  };

  // ------------------------------------------------------------------
  // 每月一次的资本市场动作：新股上市（IPO）与不符合条件的公司退市
  // ------------------------------------------------------------------
  World.prototype._monthlyCorporate = function () {
    if (this._syncBanks) this._syncBanks();
    // 发行节奏跟着估值走：市场已经很贵（cap/M 高）就少发甚至不发，
    // 免得新股一路抽走流动性；便宜的时候多发一点，反而托住指数。
    var cmNow = this._marketCap() / Math.max(1, this.stats.moneySupply);
    var ipoGate = cmNow < 0.30 ? 1 : (cmNow < 0.40 ? 0.4 : 0);
    if (this.ipoOn && ipoGate > 0 && this.rng() < this.ipoProb * ipoGate) {
      for (var k = 0; k < this.ipoCount && this.stocks.length < 110; k++) this._ipoNewCompany();
    }
    this._boardCheck();
  };

  // 新股的规模结构：普通企业（千万级）/ 骨干企业（上亿级）/ 龙头企业（百亿级）
  // 低：90/9/1；中：80/18/2；高：65/30/5
  var IPO_MIX = {
    low:  [0.90, 0.09, 0.01],
    mid:  [0.80, 0.18, 0.02],
    high: [0.65, 0.30, 0.05]
  };
  function ipoTier(scale, r) {
    var m = IPO_MIX[scale] || IPO_MIX.mid;
    if (r < m[0]) return 0;
    if (r < m[0] + m[1]) return 1;
    return 2;
  }

  // 市值变了就换板块：主板 <1亿、创业板 1亿~10亿、科创板 ≥10亿（只改显示代码，主键不动）
  // 带 10% 缓冲，避免市值在阈值附近来回横跳时代码每个月都变
  World.prototype._boardCheck = function () {
    var rankOrder = { main: 0, chinext: 1, star: 2 };
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (!s || s.removed) continue;
      var cap = s.price * s.shares;
      var want = boardForCap(cap);
      if (want === s.board) continue;
      // 6 个月稳定期：刚换过板的一律不动（升板、降板都不行），换板频率最多半年一次
      if (s.boardChangedDay != null && this.day - s.boardChangedDay < 126) continue;
      var up = rankOrder[want] > rankOrder[s.board];
      var edge = up ? BOARD_CAP[s.board] : BOARD_CAP[want];
      // 升板要求超过门槛 10%，降板要求跌破门槛 10%
      if (up ? cap < edge * 1.10 : cap > edge * 0.90) continue;
      var fromZh = s.boardDef ? s.boardDef.zh : '', fromEn = s.boardDef ? s.boardDef.en : '';
      this._setBoard(s, want, true, true);
      // 新升到门槛板的票，立刻补够门槛的关注者，否则换板当天就变成"没人交易"
      if (s.minEquity > 0 && this._ensureGatedWatchers) {
        try { this._ensureGatedWatchers(s); } catch (e) { this.__gateErr = (e && e.message) || String(e); }
      }
      this._news('「' + s.zh + '」市值 ' + fmtC(cap) + '，从' + fromZh + '转入' + s.boardDef.zh + '（代码 ' + s.code + '）。',
        '"' + s.en + '" moved from ' + fromEn + ' to ' + s.boardDef.en + ' (' + s.code + ').', 'board', 2, s.id);
    }
  };

  // 新股：用行业模板生成一只新票，公开发行一部分股份，钱进公司、股份进投资者手里
  // 新上市的票要让一部分 NPC 真正"看到"它，否则没人交易、价格永远不动
  World.prototype._watchNewStock = function (s) {
    var n = this.npcs.length;
    if (!n) return;
    // 门槛票（创业板 500 万 / 科创板 1000 万）：先让够门槛的富 NPC 看到，
    // 否则随机关注很容易出现"一个够门槛的关注者都没有"，票就整日零成交
    if (s.minEquity > 0 && this._ensureGatedWatchers) this._ensureGatedWatchers(s);
    var count = Math.max(30, Math.floor(n * 0.22));
    for (var k = 0; k < count; k++) {
      var npc = this.npcs[Math.floor(this.rng() * n)];
      if (!npc || npc.dead || npc.archKey === 'founder') continue;
      if (npc.watch.indexOf(s) >= 0) continue;
      if (npc.watch.length >= 26) npc.watch[Math.floor(this.rng() * npc.watch.length)] = s;
      else npc.watch.push(s);
    }
  };

  // 给门槛票补齐"够门槛的关注者"：从最富的 NPC 里挑，保证至少 12 个够格的人看得到它。
  // 不改变任何资金/持仓，只动关注列表，所以不影响守恒。
  World.prototype._ensureGatedWatchers = function (only) {
    var gate = [];
    if (only) { if (only.minEquity > 0 && !only.removed) gate.push(only); }
    else {
      for (var q = 0; q < this.stocks.length; q++) {
        if (this.stocks[q].minEquity > 0 && !this.stocks[q].removed) gate.push(this.stocks[q]);
      }
    }
    if (!gate.length || !this.npcs.length) return;
    var pool = [];
    var seen = {};
    for (var q2 = 0; q2 < this.npcs.length; q2++) {
      var nn = this.npcs[q2];
      if (nn.dead) continue;
      var isInst = nn.archKey === 'founder' || nn.archKey === 'whale' || nn.archKey === 'index' ||
                   nn.archKey === 'arb' || nn.archKey === 'quant';
      if (isInst) { pool.push(nn); seen[nn.__uid || q2] = 1; }
    }
    // 再补一批"现金最厚"的散户（有些富散净值够门槛但现金不多，靠上面已覆盖；这里兜底）
    var byCash = this.npcs.slice().sort(function (a, b) { return (b.cash || 0) - (a.cash || 0); }).slice(0, 120);
    for (var q3 = 0; q3 < byCash.length; q3++) if (pool.indexOf(byCash[q3]) < 0) pool.push(byCash[q3]);
    for (var i = 0; i < gate.length; i++) {
      var s = gate[i], have = 0, k;
      // 只数「够门槛」的关注者：不够门槛的人关注了也买不进，等于没关注
      for (k = 0; k < pool.length; k++) {
        var w0 = pool[k];
        if (w0.watch.indexOf(s) < 0) continue;
        var e0 = 0;
        try { e0 = w0.equity ? w0.equity() : (w0.cash || 0); } catch (e) { e0 = w0.cash || 0; }
        if (e0 >= s.minEquity) have++;
      }
      for (k = 0; k < pool.length && have < 12; k++) {
        var n = pool[k];
        if (!n || n.dead) continue;
        // 门槛看的是「总资产」（含持仓），不是现金——大股东可能现金很少但净值很高
        var eqv = 0;
        try { eqv = n.equity ? n.equity() : (n.cash || 0); } catch (e) { eqv = n.cash || 0; }
        if (eqv < s.minEquity) continue;
        if (n.watch.indexOf(s) >= 0) continue;
        if (n.watch.length >= 26) n.watch[Math.floor(this.rng() * n.watch.length)] = s;
        else n.watch.push(s);
        have++;
      }
    }
  };

  // 机构/基金的"敏锐度"：日换手异常低（< 流通盘 0.02%/日）的票，由套利/量化/指数基金
  // 这些最盯估值的机构先下一笔小额信号单，制造成交与价格波动，把跟风盘引回来。
  // 只在明显错价（|price/fair - 1| > 5%）时出手，且单笔不超过自身现金 2%，
  // 所以是"试盘"而不是"操纵"——不会凭空造钱，也不改公司基本面。
  // 监管平抑股价（v124）：股价长期显著高于内在价值时，政府约谈主要股东，
  // 要求他们集体按折价减持一部分，把投机泡沫压回去。
  //   · 连续 30 个交易日收盘价 ≥ 内在价值 × 1.5 才触发（一次触发后重新计数）
  //   · 持股 ≥ 5% 的股东（含玩家）各减持 10%，按市价 92% 成交
  //   · 先吃盘口买盘，剩下的由做市商接走 —— 一定有价格冲击，不会「公告了却没成交」
  var CAP_HOT = 2.6;        // 触发阈值：价格 / 内在价值（下限；还会随全市场估值水位上调）
  var CAP_HOT_DAYS = 30;    // 连续多少个交易日
  var CAP_CUT = 0.10;       // 每个大股东减持比例
  var CAP_DISC = 0.92;      // 折价
  World.prototype._capSweep = function () {
    var fired = 0;
    // 全市场普遍在内在价值之上运行（实测中位数 1.6~1.8 倍），所以阈值不能写死，
    // 要按当天的市场估值中位数往上抬，否则一半的票天天"虚高"。
    var rs = [], i0, s0, f0;
    for (i0 = 0; i0 < this.stocks.length; i0++) {
      s0 = this.stocks[i0];
      if (s0.removed || !(s0.price > 0)) continue;
      f0 = s0.fairValue ? s0.fairValue() : 0;
      if (f0 > 0) rs.push(s0.price / f0);
    }
    rs.sort(function (a, b) { return a - b; });
    var med = rs.length ? rs[Math.floor(rs.length / 2)] : 0;
    var th = Math.max(CAP_HOT, med * 1.75);
    this.stats.pvMedian = med;
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (s.removed || !(s.price > 0)) continue;
      var fv = s.fairValue ? s.fairValue() : 0;
      if (!(fv > 0)) continue;
      if (s.price / fv < th) { s.hotDays = 0; continue; }
      s.hotDays = (s.hotDays || 0) + 1;
      if (s.hotDays < CAP_HOT_DAYS) continue;
      s.hotDays = 0;                       // 执行一次，重新计数
      // 谁是「主要股东」：持股 ≥ 5% 的账户（NPC + 玩家）
      var need = s.shares * 0.05;
      var who = [], k, a;
      for (k = 0; k < this.npcs.length; k++) {
        a = this.npcs[k];
        if (a.dead) continue;
        if (a.pos(s) >= need) who.push(a);
      }
      if (this.player && this.player.pos(s) >= need) who.push(this.player);
      if (!who.length) continue;
      var px = Math.max(1, Math.round(s.price * CAP_DISC));
      var soldQty = 0, soldVal = 0;
      for (k = 0; k < who.length; k++) {
        a = who[k];
        var q0 = a.pos(s);
        var q = Math.floor(q0 * CAP_CUT / LOT) * LOT;
        if (q < LOT) continue;
        var o = {
          id: this.nextOrderId(), agent: a, stock: s, side: 'sell',
          price: px, remaining: q, type: 'limit', t: this.tick, expire: true
        };
        try { this.submitOrder(o); } catch (e) { }
        if (o.remaining > 0) {            // 盘口吃不完的部分，做市商折价接走
          var rem = o.remaining;
          o.remaining = 0;
          try { this._execute(s, o, { agent: s.mm, side: 'buy' }, px, rem); } catch (e2) { }
        }
        var got = q0 - a.pos(s);
        if (got > 0) { soldQty += got; soldVal += got * px; }
      }
      if (soldQty > 0) {
        this.stats.capSweep = (this.stats.capSweep || 0) + 1;
        s.capSweepDay = this.day;
        this._logFlow('market', 'holders', soldVal, 'cap-sweep');
        var pctOver = Math.round((th - 1) * 100);
        this._news(
          '监管平抑：' + s.zh + '（' + s.code + '）股价已连续 ' + CAP_HOT_DAYS + ' 个交易日高于内在价值 ' + pctOver + '%，' +
          '证监会约谈主要股东，要求集体折价减持。本次共卖出 ' + (soldQty / 10000).toFixed(1) +
          ' 万股，成交价约为市价的 92%，套现 ' + fmtC(soldVal) + '。',
          'Regulator steps in: ' + s.en + ' (' + s.code + ') traded ' + pctOver + '% above intrinsic value for ' +
          CAP_HOT_DAYS + ' sessions. Major holders were ordered to sell down at a discount: ' +
          (Math.round(soldQty / 1000)) + 'k shares at about 92% of market, ' + fmtC(soldVal) + ' in total.',
          'policy', 1, s.id
        );
        fired++;
      }
    }
    this.stats.capSweepToday = fired;
  };

  World.prototype._liquidityInject = function () {
    if (this.day < 2) return;
    var inst = [];
    for (var q = 0; q < this.npcs.length; q++) {
      var a = this.npcs[q];
      // 谁最"敏锐"：套利/量化/指数基金盯估值，大股东与游资盯自己的票和异动。
      // 门槛票的合格买家本来就少，把这五类都算进来，冷门票才有人先出第一笔。
      if (!a.dead && (a.archKey === 'arb' || a.archKey === 'quant' || a.archKey === 'index' ||
                      a.archKey === 'whale' || a.archKey === 'founder')) inst.push(a);
    }
    if (!inst.length) return;
    var fired = 0;
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (s.removed || !(s.price > 0)) continue;
      var avg = s.avgVol || 0;
      var idle = (s.lastTradeDay === undefined || s.lastTradeDay === null) ? 99 : this.day - s.lastTradeDay;
      if (avg > s.shares * 0.0002 && idle < 2) continue;   // 既不算冷门、也没停摆
      var fv = s.fairValue ? s.fairValue() : 0;
      if (!(fv > 0)) continue;
      var dev = fv / s.price - 1;
      // 停摆越久，容忍的错价越小（机构会主动去探一下没人理的票）
      var need = idle >= 3 ? 0.02 : 0.05;
      var side = dev > 0 ? 1 : -1;
      if (Math.abs(dev) < need) {
        // 价格没明显错、但已经停摆好几天：机构也要下小额"试盘单"把成交带回来，
        // 否则没人先动第一笔，票就一直死着。单笔上限同样是流通盘的 0.08%。
        if (idle < 3) continue;
        side = 1;                                   // 试盘默认先买
      }
      var n = null;
      for (var k = 0; k < 8; k++) {
        var c = inst[Math.floor(this.rng() * inst.length)];
        if (!c) continue;
        if (s.minEquity > 0) {
          // _eqVal 只在挂单时刷新；日初没有就现算一次（结果缓存，供后面的门槛校验复用）
          var eqv = c._eqVal;
          if (!(eqv > 0)) { try { eqv = c.equity ? c.equity() : 0; } catch (e) { eqv = 0; } c._eqVal = eqv; }
          if (eqv < s.minEquity) continue;          // 够门槛才动
        }
        n = c; break;
      }
      if (!n) continue;
      if (n.watch.indexOf(s) < 0) {
        if (n.watch.length >= 26) n.watch[Math.floor(this.rng() * n.watch.length)] = s;
        else n.watch.push(s);
      }
      var budget = Math.min((n.cash || 0) * 0.02, s.shares * 0.0008 * s.price);
      var qty = Math.floor(budget / s.price / LOT) * LOT;
      if (qty >= LOT) { n._order(this, s, side * qty); fired++; }
    }
    this.stats.liqInject = fired;
  };

  World.prototype._ipoNewCompany = function () {
    var sd = SECTORS[SECTOR_KEYS[(this.rng() * SECTOR_KEYS.length) | 0]];
    var capBefore = this._floatCap();
    var n = this.companySeq++;
    var baseName = this._genName ? this._genName(sd.key) : IPO_NAMES[(this.rng() * IPO_NAMES.length) | 0];
    var code = String(603000 + n);
    var eps = Math.round((0.08 + this.rng() * 0.5) * 100);
    var pe = sd.pe * (0.8 + this.rng() * 0.5);
    var price = Math.max(200, Math.round(eps * pe));
    // 发行规模：按设置的企业结构抽一档。规模按"当前市场总市值的百分比"定，
    // 这样早期市场小的时候新股是千万级的，市场长大之后龙头才会是百亿级，
    // 不会因为固定档位把 cap/M 一下子顶飞。
    var tier = ipoTier(this.ipoScale, this.rng());
    var mcap = Math.max(this._marketCap(), 5e9);
    var capTarget;
    if (tier === 0) capTarget = mcap * (0.010 + this.rng() * 0.020);       // 普通：市值的 1%~3%
    else if (tier === 1) capTarget = mcap * (0.030 + this.rng() * 0.090);  // 骨干：3%~12%
    else capTarget = mcap * (0.120 + this.rng() * 0.280);                  // 龙头：12%~40%
    capTarget = Math.max(5e8, Math.round(capTarget));                      // 至少 500 万元
    var shares = Math.floor(Math.floor(capTarget / price) / LOT) * LOT;
    if (shares < 1000000) shares = 1000000;
    // v128：新股「多发股、低发行价」——把发行价压到 $1~$4，股数相应放大，市值不变。
    // 这样入市门槛低、盘口挂单股数多，换手更容易做起来。
    if (price > 400) {
      var cheapMul = Math.max(1, Math.floor(price / (100 + this.rng() * 200)));
      if (cheapMul > 1) {
        shares = Math.floor(shares * cheapMul / LOT) * LOT;
        price = Math.max(1, Math.round(price / cheapMul));
      }
    }
    // v126：创业板/科创板给更大的股本（市值不变，只是股价更低、盘口更宽）
    var ipoBd = boardForCap(price * shares);
    if (ipoBd === 'chinext' || ipoBd === 'star') {
      var ipoMul = Math.min(ipoBd === 'star' ? 6 : 4, Math.max(1, Math.floor(price / 150)));
      if (ipoMul > 1) {
        shares = Math.floor(shares * ipoMul / LOT) * LOT;
        price = Math.max(1, Math.round(price / ipoMul));
      }
    }
    var def = [code, baseName.zh, baseName.en, sd.key, shares, price, sd.pe];
    var s = new Stock(def, this.stocks.length);
    s.world = this;
    s.dyn = true;
    s.listDay = this.day;   // v119：记录上市日，首月价格发现不算操纵
    // v128：新股首月放宽涨跌幅（上市 21 个交易日后恢复板块默认）
    s._limitRestore = s.limitPct || 0.10;
    s.limitPct = Math.min(0.30, Math.max(s.limitPct || 0.10, 0.20));
    s.epsTTM = eps;
    s.epsQ = [eps, eps, eps, eps];
    s.bookValue = Math.round(price * (1.1 + this.rng() * 1.4));
    s.cash = 0;   // 公司账上只有募来的钱，不凭空发
    this.stocks.push(s);
    this.byId.set(s.id, s);
    var mm = new MarketMaker(s, Math.round(price * shares * 0.08), Math.floor(shares * 0.012));
    s.mm = mm;
    this.mms.push(mm);

    // 公开发行 35%：由指数基金与场上基金按发行价认购，钱进公司，货币总量不变
    var float = Math.floor(shares * 0.35 / LOT) * LOT;
    s.floatShares = Math.max(LOT, float);   // 只有流通盘计入指数
    var buyers = [];
    var i, n0;
    for (i = 0; i < this.npcs.length; i++) {
      n0 = this.npcs[i];
      if (!n0.dead && n0.archKey === 'index') buyers.push(n0);
    }
    for (i = 0; i < this.funds.length; i++) buyers.push(this.funds[i]);
    var left = float, raised = 0;
    for (i = 0; i < buyers.length && left > 0; i++) {
      var b = buyers[i];
      var budget = Math.min(b.cash * 0.18, left * price);
      var qty = Math.floor(budget / price / LOT) * LOT;
      if (qty <= 0) continue;
      if (qty > left) qty = left;
      b.cash -= qty * price;
      this._addPos(b, s, qty, price);
      left -= qty;
      raised += qty * price;
    }
    s.cash += raised;
    // 新股进入市场，指数基期同步放大，否则指数会凭空跳一截
    var capAfter = this._floatCap();
    if (capBefore > 0 && capAfter > capBefore) this.indexBase *= capAfter / capBefore;
    this._news(
      '新股上市：' + s.zh + '（' + code + '）发行 ' + (float / 1e4).toFixed(0) + ' 万股，募资 ' + (raised / 1e6).toFixed(0) + ' 万元。',
      'IPO: ' + s.en + ' (' + code + ') listed, raising ' + (raised / 1e8).toFixed(1) + 'M yuan.',
      'ipo', 1, s.id
    );
    this._watchNewStock(s);
    return s;
  };

  // 退市：股价长期低于 1 元才摘牌，股东按最后价拿补偿。刻意做得很稀有，
  // 否则几十年下来市场会被清空。
  // 退市：主板公司市值跌破 500 万、或股价长期低于 0.2 元（连续 60 个交易日）
  World.prototype._checkDelist = function () {
    if (!this.delistOn) return;
    if (this.stocks.length <= 40) return;          // 市场太薄就一律不摘
    // 退市要跟"市场自己的尺度"比：小盘市场里 5000 万市值的公司未必是垃圾，
    // 用绝对阈值会把小人口局的市场一年摘掉一大片，指数直接塌。
    var caps = [], i, s;
    for (i = 0; i < this.stocks.length; i++) {
      s = this.stocks[i];
      if (!s || s.removed || s.co) continue;
      caps.push(s.price * s.shares);
    }
    if (caps.length < 10) return;
    caps.sort(function (x, y) { return x - y; });
    var medCap = caps[Math.floor(caps.length / 2)] || 0;
    var floorCap = Math.max(500000000, medCap * 0.18);   // 低于中位数的 18% 才算烂
    // 每年最多摘 3 只：真实市场也不会一年退市一大批
    if (this._delistYear !== Math.floor(this.day / 250)) {
      this._delistYear = Math.floor(this.day / 250);
      this._delistCount = 0;
    }
    if ((this._delistCount || 0) >= 3) return;
    for (i = this.stocks.length - 1; i >= 0; i--) {
      s = this.stocks[i];
      if (!s || s.removed || s.co) continue;    // 玩家控股的公司不摘牌
      if (this.stocks.length <= 40) break;
      if ((this._delistCount || 0) >= 3) break;
      var cap = s.price * s.shares;
      var bad = s.board === 'main' && cap < floorCap && (cap < 500000000 || s.price < 20);
      if (!bad) { s._badDays = 0; continue; }
      s._badDays = (s._badDays || 0) + 1;
      if (s._badDays < 60) continue;
      this._delist(s, i);
      this._delistCount = (this._delistCount || 0) + 1;
    }
  };

  World.prototype._delist = function (s, idx) {
    var capBefore = this._floatCap();
    var buyPx = s.price;
    function buy(agent) {
      var p = agent.positions.get(s.id);
      if (!p || p.qty <= 0) return;
      var amt = Math.round(p.qty * buyPx);
      var give = Math.min(amt, Math.max(0, s.cash));
      if (give <= 0) return;
      s.cash -= give;
      agent.cash += give;
      agent.positions.delete(s.id);
    }
    var i;
    for (i = 0; i < this.npcs.length; i++) buy(this.npcs[i]);
    for (i = 0; i < this.mms.length; i++) buy(this.mms[i]);
    buy(this.player);
    for (i = 0; i < this.funds.length; i++) buy(this.funds[i]);

    s.removed = true;
    var mi = this.mms.indexOf(s.mm);
    if (mi >= 0) {
      // 做市商退场：它账上的现金要回到券商池，否则从 this.mms 里移除后就从 M 的统计里凭空消失
      var mc = Math.max(0, s.mm.cash || 0);
      s.mm.cash = 0;
      this.pools.broker += mc;
      this.mms.splice(mi, 1);
    }
    this.stocks.splice(idx, 1);
    this.byId.delete(s.id);

    // 指数基期同步缩放，避免摘牌当天指数出现断崖
    var capAfter = this._floatCap();
    if (capAfter > 0 && capBefore > 0) this.indexBase *= capAfter / capBefore;
    this._news(
      s.zh + '（' + s.code + '）因股价长期低迷终止上市，股东按最后价获得补偿。',
      s.en + ' (' + s.code + ') delisted after a prolonged slump; holders compensated at last price.',
      'delist', 1, s.id
    );
  };

  // 工资停发线：净资产 >= 2M 美元（分）就永久停发（富过一次就不再领，跌回去也不恢复）
  var WAGE_CUTOFF = 200000000;
  // 只算持仓市值（不含现金）
  // ---------------------------------------------------------------- v120 大股东现金/持仓联动
// 大股东（founder）现金太厚（> 持仓市值一半）就增持自己持仓最重的票；
// 现金枯竭（< 持仓市值 2%）就减持。让“分红→现金→回购/减持”闭环起来。
World.prototype._holderRebalance = function () {
  var i, n, s, j;
  for (i = 0; i < this.npcs.length; i++) {
    n = this.npcs[i];
    if (!n || n.dead || n.archKey !== 'founder') continue;
    var eq = this._holderEquity(n);
    if (eq <= 0) continue;
    var best = null, bestV = 0;
    for (j = 0; j < this.stocks.length; j++) {
      s = this.stocks[j];
      if (!s || s.removed) continue;
      var q = n.pos ? n.pos(s) : 0;
      if (q > 0) { var v = q * s.price; if (v > bestV) { bestV = v; best = s; } }
    }
    if (!best) continue;
    var ratio = (n.cash || 0) / Math.max(1, eq);
    if (ratio > 0.5) {
      var qty = Math.floor((n.cash || 0) * 0.2 / best.price / LOT) * LOT; // 增持自家票（20% 现金换股）
      if (qty >= LOT) n._order(this, best, qty);
    } else if (ratio < 0.02 && n.pos(best) > 0) {
      var qty2 = Math.floor(n.pos(best) * 0.5 / LOT) * LOT;              // 减持一半
      if (qty2 >= LOT) n._order(this, best, -qty2);
    }
  }
};

World.prototype._holderEquity = function (h) {
    var v = 0, self = this;
    if (!h) return 0;
    if (h.positions && typeof h.positions.forEach === "function") {
      h.positions.forEach(function (p, id) {
        var st = self.byId.get(id);
        if (st && p && p.qty) v += p.qty * st.price;
      });
      return v;
    }
    if (Array.isArray(h.holdings)) {
      for (var i = 0; i < h.holdings.length; i++) {
        var it = h.holdings[i];
        if (!it) continue;
        var st2 = it.stock || self.byId.get(it.id || it.stockId);
        if (st2 && it.qty) v += it.qty * st2.price;
      }
    }
    return v;
  };
  World.prototype._monthlyPayroll = function () {
  // 每个 NPC 出生后拿一份固定月薪（首次调用时锁定），玩家按 SALARY_MIN 起算
  var sum = 0;
  for (var i = 0; i < this.npcs.length; i++) {
    var n = this.npcs[i];
    if (n.dead) continue;
    if (!(n.wage > 0)) n.wage = Math.round(SALARY_MIN + this.rng() * (SALARY_MAX - SALARY_MIN));
    sum += n.wage;
  }
  return sum + SALARY_MIN;
};

// ---------------------------------------------------------------- v118 上下游订单
// 公司向「上游行业」下采购单、把货卖给「下游行业」，钱在公司之间转起来，
// 卖方按 15% 缴企业税进政府金库（与玩家公司同税率）。全程只转账、不造钱。
World.prototype._chainOrders = function () {
  var pot = Math.round(this._marketCap() * 0.004);          // 每月新增订单总额 ≈ 总市值 0.4%
  if (pot < 100000) return;
  var paid = 0, tax = 0, deals = 0, i, j;
  for (i = 0; i < CHAIN.length && paid < pot; i++) {
    var up = CHAIN[i][0], dn = CHAIN[i][1], w = CHAIN[i][2] || 0.5;
    var ups = [], dns = [];
    for (j = 0; j < this.stocks.length; j++) {
      var sj = this.stocks[j];
      if (!sj || sj.removed || sj.co) continue;             // 玩家公司在玩家公司面板里经营，不自动下单
      if (sj.sector === up) ups.push(sj);
      else if (sj.sector === dn) dns.push(sj);
    }
    if (!ups.length || !dns.length) continue;
    var rounds = Math.min(6, Math.floor(pot / 10000000) + 1);
    for (j = 0; j < rounds && paid < pot; j++) {
      var buyer = dns[Math.floor(this.rng() * dns.length)];
      var seller = ups[Math.floor(this.rng() * ups.length)];
      if (!buyer || !seller || buyer === seller) continue;
      var amt = Math.round(pot * (0.12 + this.rng() * 0.25) * w);
      amt = Math.min(amt, Math.floor((buyer.cash || 0) * 0.25));   // 买方最多动用 25% 现金
      if (amt < 100000) continue;
      buyer.cash -= amt;
      seller.cash += amt;
      var tx = Math.round(amt * 0.15);
      seller.cash -= tx;
      this.pools.household += tx;
      this._govIncome = (this._govIncome || 0) + tx;
      seller.coRev = (seller.coRev || 0) + amt;
      seller.coTax = (seller.coTax || 0) + tx;
      buyer.coCost = (buyer.coCost || 0) + amt;
      paid += amt; tax += tx; deals++;
      this._logFlow('stock:' + buyer.code, 'stock:' + seller.code, amt, 'chain');
      this._logFlow('stock:' + seller.code, 'pool', tx, 'tax');
    }
  }
  if (deals > 0) {
    this.flows.trade = (this.flows.trade || 0) + paid;
    this.flows.tax = (this.flows.tax || 0) + tax;
    this.cum = this.cum || {};
    this.cum.trade = (this.cum.trade || 0) + paid;
    this.cum.corptax = (this.cum.corptax || 0) + tax;

  }
};

// ---------------------------------------------------------------- v118 政府年度财政报告（T1）
// 玩家是普通人，看不到政府报表；政府每年只用一条 T1 新闻向股民交代调控结果。
World.prototype._govAnnualReport = function () {
  var cum = this.cum || {};
  var f = function (v) { return ((v||0)>=0 ? '$' + ((v||0)/100/1e6).toFixed(2) + 'M' : '-$' + ((-v)/100/1e6).toFixed(2) + 'M'); };
  var rate = this.stats && this.stats.moneyDriftRate ? (this.stats.moneyDriftRate * 100).toFixed(3) : '0.000';
  var pool = this.pools.household || 0;
  var months = this._monthlyPayroll ? (pool / Math.max(1, this._monthlyPayroll())).toFixed(1) : '-';
  var zh = '【年度财政通报】第 ' + this.day + ' 日：广义货币 ' + f(this.moneySupply) + '，账实偏差 ' + rate + '%；' +
    '本年度收缴企业税 ' + f(cum.corptax || cum.tax) + '、交易规费 ' + f(cum.fee) + '、罚没 ' + f(cum.fine) + '；' +
    '政府采购与产业链扶持 ' + f(cum.procure) + '、居民工资支出 ' + f(cum.salary) + '。' +
    '国库余额 ' + f(pool) + '（约 ' + months + ' 个月工资），全年为市场直接注入 ' + f(cum.inflow) + '、通过国家银行兜底 ' + f(cum.bailout) + '。';
  var en = 'Annual fiscal report (day ' + this.day + '): broad money ' + f(this.moneySupply) + ', book-vs-actual gap ' + rate + '%; ' +
    'corporate tax ' + f(cum.corptax || cum.tax) + ', trading fees ' + f(cum.fee) + ', fines ' + f(cum.fine) + '; ' +
    'procurement and supply-chain support ' + f(cum.procure) + ', wages paid ' + f(cum.salary) + '. ' +
    'Treasury ' + f(pool) + ' (~' + months + ' months of payroll); injected ' + f(cum.inflow) + ', bank backstop ' + f(cum.bailout) + '.';
  this._news(zh, en, 'policy', 1);
};

World.prototype._manipSweep = function () {
  // 只在收盘后跑；同一只票 30 天内只处理一次
  for (var i = 0; i < this.stocks.length; i++) {
    var st = this.stocks[i];
    if (!st || st.removed) continue;
    if (st.listDay != null && this.day - st.listDay < 21) continue;   // 新股首月是市场给实际价值定价，不算操纵
    st._pclose = st._pclose || [];
    st._pclose.push(st.price);
    if (st._pclose.length > 6) st._pclose.shift();
    if (st._pclose.length < 2) continue;
    if (st._manipDay != null && this.day - st._manipDay < 30) continue;
    var gain = st._pclose[0] > 0 ? st.price / st._pclose[0] - 1 : 0;      // 近 5 日涨幅
    if (gain < 0.35) continue;
    var buys = (st._bigBuys || []).filter(function (b) { return b.day > this.day - 6; }, this);
    var sum = buys.reduce(function (a, b) { return a + b.by; }, 0);
    var capd = st.price * (st.shares || 1);
    if (!(sum > capd * 0.01)) continue;                                  // 不是大资金推动，不罚
    st._manipDay = this.day;
    // 公司公开辩解（增强代入感）
    this.logEvent({ kind: 'manip', zh: '「' + st.zh + '」就近期股价大涨发布说明：公司经营正常，未参与任何形式的股价操纵。',
      en: '"' + st.en + '" issued a statement: operations are normal, the company is not involved in any share-price manipulation.',
      stockId: st.id, day: this.day });
    // 从大买单里挑 1~3 个不同主体罚款
    var seen = [], picks = [];
    for (var k = 0; k < 40 && picks.length < 3 && buys.length; k++) {
      var b = buys[Math.floor(this.rng() * buys.length)];
      if (!b || !b.h || seen.indexOf(b.h) >= 0) continue;
      seen.push(b.h); picks.push(b);
    }
    if (!picks.length) continue;
    var fineTot = 0;
    for (var j = 0; j < picks.length; j++) {
      var h = picks[j].h, fine = Math.round(picks[j].by * 0.05);
      var cash = h.cash != null ? h.cash : 0;
      fine = Math.min(fine, Math.max(0, cash));
      if (fine <= 0) continue;
      h.cash = cash - fine;
      this.pools.household += fine;
      this.flows.fine = (this.flows.fine || 0) + fine;
      this._logFlow(h === this.player ? 'player' : 'npc:' + h.id, 'pool', fine, 'fine');
      this._govIncome = (this._govIncome || 0) + fine;
      fineTot += fine;
      if (h === this.player) {
        this.logEvent({ kind: 'manip', zh: '你被认定为大额拉抬「' + st.zh + '」的参与者，罚款 ' + fmtC(fine) + '。',
          en: 'Fined ' + fmtC(fine) + ' for large buying in "' + st.en + '".', stockId: st.id, day: this.day, mine: true });
      }
    }
    if (fineTot > 0) {
      this.logEvent({ kind: 'manip', zh: '监管对「' + st.zh + '」近 5 日 ' + (gain * 100).toFixed(0) + '% 的异常上涨立案，对 ' + picks.length + ' 名大额买入者合计罚款 ' + fmtC(fineTot) + '。',
        en: 'Regulator fined ' + picks.length + ' large buyers ' + fmtC(fineTot) + ' over the ' + (gain * 100).toFixed(0) + '% run in "' + st.en + '".',
        stockId: st.id, day: this.day });
    }
  }
};

World.prototype._govProcurement = function () {
  // 政府按月向企业与银行下虚拟订单：预算按市值平分；前期高、后期低
  var Y = this._govIncome || 0, MI = this._govMint || 0;
  var pot = Math.round((Y + MI) * 1.0);           // 一年预算上限 = 财政收入 + M 增发
  var floorPot = Math.round(this._marketCap() * 0.02);   // 启动期保底：总市值的 2%
  if (pot < floorPot) pot = floorPot;                     // 收入还没起来时，先用保底预算拉动需求
  var dd = this.day % 250;
  var wgt = dd < 90 ? 1.6 : (dd < 180 ? 1.0 : 0.7);
  var monthly = Math.round(pot / 12 * wgt);
  var room = Math.round(Math.max(0, this.pools.household) * 0.06);
  monthly = Math.min(monthly, room);
  if (monthly < 10000) return;
  var cap = this._marketCap();
  if (!(cap > 0)) return;
  var paid = 0, best = null, bestV = 0;
  for (var i = 0; i < this.stocks.length && paid < monthly; i++) {
    var st = this.stocks[i];
    if (!st || st.removed) continue;
    var share = Math.round(monthly * (st.price * st.shares) / cap);
    if (share <= 0) continue;
    share = Math.min(share, monthly - paid);
    st.cash = (st.cash || 0) + share;
    st.govRev = (st.govRev || 0) + share;
    paid += share;
    if (share > bestV) { bestV = share; best = st; }
  }
  if (paid <= 0) return;
  this.pools.household -= paid;
  this.flows.procure = (this.flows.procure || 0) + paid;
  this._logFlow('pool', 'corp', paid, 'procure');
  if (best && paid > 0 && this.rng() < 0.5) {
    this.logEvent({ kind: 'policy', zh: '政府下达本年度采购计划：' + fmtC(paid) + ' 分散到 ' + this.stocks.length + ' 家企业，其中「' + best.zh + '」获得 ' + fmtC(bestV) + ' 订单。',
      en: 'Government procurement: ' + fmtC(paid) + ' spread across ' + this.stocks.length + ' companies; "' + best.en + '" won ' + fmtC(bestV) + '.', day: this.day });
  }
};

World.prototype._paySalaries = function () {
    var i, total = 0, want = [];
    for (i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      if (n.dead) { want.push(0); continue; }
      if (!n.wageOff) {
        var eqN = (n.cash || 0) + this._holderEquity(n);
        if (eqN >= WAGE_CUTOFF) n.wageOff = true;   // 富过一次，永久停发
      }
      if (n.wageOff) { want.push(0); continue; }
      var amt = Math.round((n.wage > 0 ? n.wage : (SALARY_MIN + this.rng() * (SALARY_MAX - SALARY_MIN))) / 100) * 100;
      want.push(amt);
      total += amt;
    }
    // 玩家也算「投资者」：同样没工作、同样领工资；净资产到线就停发
    var pAmt = 0;
    if (!this.playerExt.wageOff) {
      var eqP = (this.player.cash || 0) + this._holderEquity(this.player);
      if (eqP >= WAGE_CUTOFF) this.playerExt.wageOff = true;
    }
    // 预热期（day < 120）是历史模拟：玩家还没入场，不发工资——否则开局现金会变成 6 个月工资
    var playerIn = this.day >= 120;
    if (playerIn && !this.playerExt.wageOff) {
      if (!(this.playerExt.wage > 0)) this.playerExt.wage = Math.round((SALARY_MIN + this.rng() * (SALARY_MAX - SALARY_MIN)) / 100) * 100;
      pAmt = this.playerExt.wage;
      total += pAmt;
    }
    if (total <= 0) return;
    var pool = this.pools.household;
    var scale = pool >= total ? 1 : Math.max(0, pool / total);
    if (scale <= 0) return;
    var paid = 0;
    // v133：工资到手不会全部进股市——六成用于衣食住行（回流蓄金池），
    // 只有四成变成可投资现金。否则每发一次工资就凭空多一份买盘。
    var WAGE_SAVE = 0.4, spentWage = 0;
    for (i = 0; i < this.npcs.length; i++) {
      if (!want[i]) continue;
      var give = Math.round(want[i] * scale);
      if (give <= 0) continue;
      var keep = Math.round(give * WAGE_SAVE);
      this.npcs[i].cash += keep;
      spentWage += give - keep;
      paid += give;
    }
    if (pAmt > 0) {
      var pGive = Math.round(pAmt * scale);
      if (pGive > 0) {
        var pKeep = Math.round(pGive * WAGE_SAVE);
        this.player.cash += pKeep;
        spentWage += pGive - pKeep;
        paid += pGive;
      }
    }
    this.pools.household -= paid;
    if (spentWage > 0) {
      this.pools.household += spentWage;
      this.flows.consume = (this.flows.consume || 0) + spentWage;
      this.stats.wageConsumed = (this.stats.wageConsumed || 0) + spentWage;
      this._logFlow('npc*', 'pool', spentWage, 'consume');
    }
    this.flows.salary += paid;
    this._logFlow('pool', 'npc*', paid, 'salary');
    this._news(
      '本月工资到账，投资者合计获得 ' + fmtC(paid) + ' 现金。',
      'Monthly salaries paid out: ' + (paid / 100 / 1e6).toFixed(1) + 'M yuan to investors.',
      'salary', 3
    );
  };

  World.prototype._closeDay = function () {
    // v133：股市之外的消费（衣食住行）。放在收盘，当日增发额已全部确定。
    try { this._consume(); } catch (e) { if (typeof window !== 'undefined') window.__consumeErr = e && e.message; }
    // 收盘点位留档：走势图与头部的"今日涨跌"要相对前一日收盘，而不是窗口起点
    this.stats.indexClose = this.stats.index || 0;
    try { this._etfSettle(); } catch (e) { this.__etfErr = (e && e.message) || String(e); }
    this._debtPressure();
    this._poolFinance();
    this._chargePlayerLoans();
    this._playerMarginCheck();

    if (this.day % 62 === 0) { this._quarterly(); try { this._govQuarterly(); } catch (e) { window.__govErr = e && e.message; } }
    try { this._checkCompanyBankrupt(); } catch (e) { if (typeof window !== 'undefined') window.__coBankErr = e && e.message; }
    this._acqStep();
    this._coOrdersStep();
    try {
      this._playerDayRoll();
      var _mr = this._playerManipCheck();
      if (_mr) this._playerManipEscalate(_mr);
      this._playerMilestones();
      this._playerNegMilestones();
    } catch (e) { this.__pevErr = (e && e.message) || String(e); }
    this._settleDay();
    try { this._proxyTick(); } catch (e) { if (typeof window !== 'undefined') window.__proxyErr = e && e.message; }
    this._checkSolvency();
    this._checkDelist();
    this._fundStepAll();
    try { this._feedStep(); this._feedEval(); this._feedSocial(); this._feedMaintain(); } catch (e) { }
    this._sharkTick();
    if (this.day % 21 === 0) { this._applyBankPolicy(); this._bankCorpStep(); }
    if (this.day % 21 === 3) { try { this._govProcurement(); } catch (e) { if (typeof window !== 'undefined') window.__procErr = e && e.message; } }
    if (this.day % 21 === 5) { try { this._chainOrders(); } catch (e) { if (typeof window !== 'undefined') window.__chainErr = e && e.message; } }
    if (this.phase === PHASES - 1) { try { this._manipSweep(); } catch (e) { if (typeof window !== 'undefined') window.__manipErr = e && e.message; } }
    if (this.day % 250 === 0) { this._govIncome = 0; this._govMint = 0; }
    if (this.day % 21 === 7) this._policyStep();
    this._bankStep();
    this._bankNpcStep();
    if (this.day % 21 === 0 && this.npcs.length > (this.population || 3000) * 1.15) {
      this.npcs = this.npcs.filter(function (n) { return !n.dead; });
    }
    this._debtPressure();
    this._mmDaily();
    if (this.day % 5 === 0) this._rank();
  };


  // ------ macro
  World.prototype._macroStep = function () {
    if (this.macro.riskOff > 0) this.macro.riskOff--;
    if (this.rng() < 0.004 * this.eventMul * (this.mood === 'bull' ? 0.75 : (this.mood === 'bear' ? 1.4 : 1))) {
      var r = this.rng();
      // 熊市更容易出危机，牛市更容易出利好
      var crisisBias = this.mood === 'bear' ? 0.18 : (this.mood === 'bull' ? 0.04 : 0.10);
      if (r < crisisBias) this._crisis();
      else if (r < 0.32) this._rateChange(-0.0025);
      else if (r < 0.54) this._rateChange(0.0025);
      else if (r < 0.72) this._sectorShock();
      else this._goodNews();
    }
  };

  World.prototype._crisis = function () {
    this.macro.riskOff = 40;
    for (var i = 0; i < this.stocks.length; i++) {
      this.stocks[i].sentiment -= 1.1;
      this.stocks[i].eventMul *= 0.92;
    }
    this._news('全球市场恐慌抛售，流动性骤然收紧。', 'Global markets in panic selling as liquidity dries up.', 'crisis', 1);
  };
  World.prototype._rateChange = function (d) {
    this.macro.rate = clamp(this.macro.rate + d, 0.005, 0.08);
    var cut = d < 0;
    this._news(
      cut ? '央行宣布降息，风险资产估值获得支撑。' : '央行上调利率，成长股估值承压。',
      cut ? 'Central bank cuts rates, supporting risk assets.' : 'Central bank hikes rates, pressuring growth valuations.',
      cut ? 'rate-cut' : 'rate-hike', 1
    );
    for (var i = 0; i < this.stocks.length; i++) this.stocks[i].sentiment += cut ? 0.06 : -0.06;
  };
  World.prototype._sectorShock = function () {
    var keys = Object.keys(SECTORS);
    var k = keys[Math.floor(this.rng() * keys.length)];
    var good = this.rng() < 0.5;
    var mag = 0.15 + this.rng() * 0.25;
    for (var i = 0; i < this.stocks.length; i++) {
      if (this.stocks[i].sector === k) {
        this.stocks[i].sentiment += good ? mag : -mag;
        this.stocks[i].eventMul *= good ? 1 + mag * 0.3 : 1 - mag * 0.3;
      }
    }
    var sd = SECTORS[k];
    this._news(
      good ? '市场传闻' + sd.zh + '行业景气度超预期。' : '市场传闻' + sd.zh + '行业需求走弱。',
      good ? 'Rumors of stronger-than-expected demand in ' + sd.en + '.' : 'Rumors of weakening demand in ' + sd.en + '.',
      'sector', 1
    );
  };
  World.prototype._goodNews = function () {
    var s = this.stocks[Math.floor(this.rng() * this.stocks.length)];
    s.sentiment += 0.2;
    s.eventMul *= 1.05;
    this._news(s.zh + '发布超预期订单公告。', s.en + ' announces better-than-expected orders.', 'good', 2, s.id);
  };

  // 个股随机事件：订单、产能、政策、事故…… 每只股票每天 0.4% 概率
  // 一级：会明显推动股价（政策、研发突破、业绩超预期、腐败、泄密、股东大会）
  var EV1_GOOD = [
    // v99 新增：更专业/更好笑的文本
    ["获得海外头部客户五年期框架协议", "signs a five-year framework deal with an overseas marquee client", "合同金额约占去年营收的 38%，首年确认收入不低于 40%。", "The deal equals about 38% of last year's revenue, with at least 40% recognised in year one."],
    ["核心产品通过车规级认证", "passes automotive-grade certification for its core product", "认证周期历时 18 个月，已进入两家主机厂的合格供应商名录。", "The 18-month certification lands it on two OEM approved-vendor lists."],
    ["单季度经营性现金流由负转正", "turns operating cash flow positive", "经营性净现金流 $210M，应收账款周转天数下降 11 天。", "Operating cash flow reached $210M with receivable days down 11."],
    ["获批新建产线，设计产能提升 45%", "wins approval for a new production line", "项目总投资约 $680M，达产后毛利率有望提升 3 个百分点。", "The $680M project could add three points of gross margin at full ramp."],
    [
      "获得国家级产业政策支持",
      "wins national industrial policy support",
      "分析师连夜上调评级，产业链上下游跟着躁动。",
      "Analysts rushed out upgrades overnight and the whole supply chain stirred."
    ],
    [
      "核心技术研发取得突破",
      "announces a core technology breakthrough",
      "实验室数据超出预期，同行开始加班加点追赶。",
      "Lab results beat expectations and rivals are already working overtime to catch up."
    ],
    [
      "季度营收大幅超预期",
      "posts revenue well above expectations",
      "电话会上管理层连说三次\"产能不够\"。",
      "On the call, management said \"we are out of capacity\" three times."
    ],
    [
      "股东大会通过大额回购方案",
      "approves a large buyback at the shareholder meeting",
      "现场有股东鼓掌，也有人质疑这是在托股价。",
      "Some shareholders applauded; others called it a price prop."
    ],
    [
      "获得海外巨头长期订单",
      "lands a long-term order from a global giant",
      "合同排期已经看到明年三季度。",
      "The order book now runs into the third quarter of next year."
    ],
    [
      "新产品发布会现场爆满",
      "sells out the launch event for its new product",
      "直播间同时在线破百万，服务器一度卡死。",
      "The livestream passed a million concurrent viewers and the servers briefly died."
    ],
    [
      "入选国家重大工程供应商名录",
      "joins the supplier list of a national mega-project",
      "门口中介已经开始打听这家公司还招不招人。",
      "Headhunters were asking about openings before the day was out."
    ],
    [
      "获得百亿级产业基金战略投资",
      "attracts a multi-billion industrial fund as a strategic investor",
      "公告挑在收盘后发布，第二天集合竞价直接一字。",
      "The filing landed after the close; the stock opened limit-up the next morning."
    ],
    [
      "核心产品提价获批",
      "wins approval for a price increase on its flagship product",
      "渠道商连夜打款抢货，仓库门口排起长队。",
      "Distributors wired money overnight and trucks queued outside the warehouse."
    ],
    [
      "与头部企业达成联合研发协议",
      "signs a joint-development deal with an industry leader",
      "双方技术团队已经开始互相驻场。",
      "Engineering teams from both sides are already embedded with each other."
    ],
    [
      "海外市场准入获批",
      "clears regulatory approval to enter overseas markets",
      "首批发货清单上写着三个国家的港口名。",
      "The first shipment lists ports in three countries."
    ],
    [
      "毛利率创五年新高",
      "posts its highest gross margin in five years",
      "财报电话会被追问了四十分钟\"这毛利率能维持多久\"。",
      "The earnings call spent forty minutes on whether the margin can hold."
    ],
    [
      "获得专精特新\"小巨人\"认定",
      "is certified as a national specialist champion",
      "地方政府官网首页挂了三天。",
      "The provincial government kept it on its homepage for three days."
    ],
    [
      "大股东溢价增持",
      "sees its largest shareholder buy in at a premium",
      "市场把这条公告读成了\"老板觉得股价太便宜\"。",
      "The market read the filing as \"the boss thinks the stock is cheap\"."
    ],
    [
      "关键原材料自给项目投产",
      "starts production at its own raw-material plant",
      "成本曲线往下压了一截。",
      "The cost curve just shifted down a notch."
    ],
    [
      "被纳入国际指数成分股",
      "is added to a global index",
      "被动资金在生效日尾盘集中扫货。",
      "Passive money swept the tape into the effective-date close."
    ]
  ];
  var EV1_BAD = [
    // v99 新增
    ["收到交易所问询函", "receives a regulatory inquiry letter", "被要求说明应收账款大幅增长与关联方交易的商业实质。", "Regulators asked it to explain a jump in receivables and the substance of related-party deals."],
    ["控股股东质押比例升至 82%", "sees its controlling shareholder pledge ratio hit 82%", "平仓线距离当前股价不足 12%，市场担忧被动减持。", "The margin line sits under 12% away, stoking forced-selling worries."],
    ["核心技术人员集体离职", "loses several core technical staff", "涉及 3 名研发总监，其中 2 人已入职竞争对手。", "Three R&D directors left; two joined a competitor."],
    ["主要客户下调全年采购指引 30%", "sees its largest customer cut annual purchase guidance by 30%", "该客户贡献去年营收的 26%。", "That customer accounted for 26% of last year's revenue."],
    [
      "被曝财务造假遭调查",
      "is probed over accounting fraud",
      "举报材料厚达百余页。",
      "The whistleblower filing runs to more than a hundred pages."
    ],
    [
      "核心机密遭泄露",
      "suffers a leak of core trade secrets",
      "竞争对手的新品发布会时间点耐人寻味。",
      "A rival chose a curious date for its product launch."
    ],
    [
      "高管涉嫌腐败被带走",
      "sees an executive detained in a corruption case",
      "公司前台当天拒绝了所有媒体。",
      "The front desk turned away every reporter that day."
    ],
    [
      "股东大会否决关键议案",
      "has a key proposal voted down by shareholders",
      "现场一度冷场。",
      "The room went quiet for a while."
    ],
    [
      "被监管立案调查",
      "is formally investigated by regulators",
      "公告只有两行字，市场读出了很多行。",
      "The filing ran two lines; the market read a great deal more into it."
    ],
    [
      "主力产品出现质量事故",
      "is hit by a quality incident on its flagship product",
      "客服电话被打爆。",
      "Customer service lines were overwhelmed."
    ],
    [
      "大客户终止合作",
      "loses its biggest customer",
      "对方在年报里只提了一句\"供应链优化\"。",
      "The client mentioned only a \"supply chain optimization\" in its annual report."
    ],
    [
      "债务违约触发交叉条款",
      "trips a cross-default clause",
      "债券价格当天跌去三成。",
      "Its bonds lost a third of their value that day."
    ],
    [
      "实控人被限制高消费",
      "sees its controller placed under consumption restrictions",
      "一张执行信息截图在群里传了一圈。",
      "A screenshot of the enforcement notice made the rounds in chat groups."
    ],
    [
      "海外子公司遭税务稽查",
      "faces a tax audit at its overseas subsidiary",
      "补缴金额还没算清。",
      "Nobody has put a number on the back taxes yet."
    ],
    [
      "核心专利被判无效",
      "loses a key patent in an invalidation ruling",
      "对手当天发了一条意味深长的动态。",
      "A rival posted something pointed that same afternoon."
    ],
    [
      "产能扩张项目被叫停",
      "has an expansion project halted",
      "工地上的塔吊停在了半空。",
      "The cranes on site stopped mid-swing."
    ],
    [
      "审计机构出具保留意见",
      "receives a qualified opinion from its auditor",
      "这四个字在公告里格外刺眼。",
      "Those two words stood out in the filing."
    ],
    [
      "员工集体讨薪视频流传",
      "sees a wage-protest video circulate online",
      "视频里有人举着工牌。",
      "Someone in the clip is holding up a badge."
    ],
    [
      "被剔除出重要指数",
      "is removed from a major index",
      "被动基金必须在生效日前卖完。",
      "Index funds have to be out before the effective date."
    ],
    [
      "董事长失联传闻四起",
      "is hit by rumors that its chairman is unreachable",
      "公司只回了一句\"以公告为准\"。",
      "The company said only that announcements would follow."
    ]
  ];
  // 二级：小概率、小幅影响（人事、业绩小波动、异动声明）
  var EV2_GOOD = [
    // v99 新增
    ["披露股东增持计划", "announces a shareholder purchase plan", "拟增持金额不低于 $50M，期限 6 个月。", "At least $50M over six months."],
    ["中标地方专项采购", "wins a local government tender", "中标金额约占去年营收的 7%。", "Roughly 7% of last year's revenue."],
    [
      "宣布高管增持",
      "announces insider buying",
      "金额不大，但时间点很巧。",
      "Small money, interesting timing."
    ],
    [
      "利润小幅上修",
      "slightly raises its profit guidance",
      "幅度 3%，措辞很谨慎。",
      "Up 3%, and worded very carefully."
    ],
    [
      "获评行业优秀供应商",
      "is named a top supplier in its industry",
      "奖牌摆在了前台最显眼的位置。",
      "The plaque is now front and center at reception."
    ],
    [
      "回应股价异动称经营正常",
      "says operations are normal after a price swing",
      "公告措辞标准得像模板。",
      "The wording reads like a template."
    ],
    [
      "新签一份中型订单",
      "signs a mid-sized order",
      "金额约占去年营收的 4%。",
      "It is worth about 4% of last year revenue."
    ],
    [
      "一条产线完成技改",
      "completes a technical upgrade on one production line",
      "良率提升了一个百分点。",
      "Yield improved by a percentage point."
    ],
    [
      "获得地方财政补贴",
      "receives a local government subsidy",
      "金额不大，但到账很快。",
      "Modest, but it arrived fast."
    ],
    [
      "与高校共建实验室",
      "opens a lab with a local university",
      "挂牌仪式来了三位院领导。",
      "Three deans attended the plaque unveiling."
    ],
    [
      "董秘在互动平台积极回应",
      "gives an upbeat answer on the investor Q&A platform",
      "回复里带了两个感叹号。",
      "The reply contained two exclamation marks."
    ],
    [
      "行业展会接到意向订单",
      "collects intent orders at an industry expo",
      "名片收了一整盒。",
      "A full box of business cards came back."
    ],
    [
      "获得一项实用新型专利",
      "secures a utility-model patent",
      "专利号很长，含金量一般。",
      "A long patent number, moderate substance."
    ],
    [
      "大股东质押比例下降",
      "sees its controlling shareholder cut its pledge ratio",
      "市场解读为\"手头松了\"。",
      "The market read it as \"the owner is less stretched\"."
    ],
    [
      "中标一个市政小项目",
      "wins a small municipal contract",
      "金额不够发公告，但足够写进宣传稿。",
      "Too small to disclose, big enough for a press release."
    ],
    [
      "完成一轮小规模回购",
      "finishes a small buyback",
      "只用了授权额度的一成。",
      "Only a tenth of the authorized amount was used."
    ]
  ];
  var EV2_BAD = [
    // v99 新增
    ["财务总监因个人原因辞职", "loses its CFO for personal reasons", "距上一任离职不足一年。", "The second CFO exit in under a year."],
    ["发布业绩预告修正公告", "issues an earnings pre-announcement revision", "将全年净利指引下调 8%~12%。", "Full-year net profit guidance cut by 8-12%."],
    [
      "总经理因个人原因辞职",
      "sees its CEO resign for personal reasons",
      "公告里\"个人原因\"四个字被反复解读。",
      "Those two words got a lot of reading."
    ],
    [
      "利润小幅下修",
      "slightly cuts its profit guidance",
      "幅度 4%，理由是\"会计估计变更\"。",
      "Down 4%, blamed on a change in accounting estimates."
    ],
    [
      "发布股价异动澄清公告",
      "issues a clarification on unusual price moves",
      "越澄清越像有事。",
      "The clarification made it look worse."
    ],
    [
      "更换审计机构",
      "changes its auditor",
      "理由是\"服务年限到期\"。",
      "The reason given was a term limit."
    ],
    [
      "一位副总到龄退休",
      "sees a vice president retire",
      "内部邮件写得很体面。",
      "The internal note was gracious."
    ],
    [
      "一条产线临时停产检修",
      "pauses one production line for maintenance",
      "计划外的，多停了三天。",
      "Unscheduled, and three days longer than planned."
    ],
    [
      "应收账款周转天数上升",
      "sees receivables days stretch",
      "财报附注里藏着的细节。",
      "A detail tucked into the notes."
    ],
    [
      "被交易所下发关注函",
      "receives a letter of concern from the exchange",
      "要求说明三件事，回复了两件。",
      "Three questions asked, two answered."
    ],
    [
      "一份研报下调评级",
      "gets downgraded by a brokerage",
      "目标价一栏写着\"暂无\"。",
      "The target price line reads \"n.a.\""
    ],
    [
      "股东减持 1%",
      "sees a shareholder trim a 1% stake",
      "减持理由：自身资金需求。",
      "Reason given: personal liquidity needs."
    ],
    [
      "一项资质到期未续",
      "lets a qualification lapse",
      "影响不大，但流程上卡了两个月。",
      "Minor, but the paperwork stalled for two months."
    ],
    [
      "供应商起诉货款纠纷",
      "is sued by a supplier over unpaid bills",
      "金额 800 万，公司称\"已计提\"。",
      "Eight million yuan; the company says it is provided for."
    ],
    [
      "工厂所在园区限电",
      "faces power rationing at its industrial park",
      "排产表往后挪了一周。",
      "The production schedule slipped a week."
    ],
    [
      "核心技术人员离职",
      "loses a core engineer",
      "竞业协议正在走流程。",
      "The non-compete is being processed."
    ]
  ];
  // 三级：琐事绯闻，只在小圈子里传，不影响价格
  var EV3 = [
    // v99 新增：更搞笑的琐事
    ["年会特等奖是「与董事长共进午餐」", "grand prize at the annual party is lunch with the chairman", "中奖员工当场申请调岗。", "The winner immediately requested a transfer."],
    ["行政把「禁止加班」通知发在了加班群里", "posts the no-overtime notice in the overtime group chat", "群里一片「收到」。", "The group replied in unison: received."],
    ["保洁阿姨把 CEO 的收藏手办擦了", "has the office cleaner dust the CEO's figurine collection", "CEO 在群里发了 47 秒语音，没人敢点开。", "The CEO sent a 47-second voice note nobody dared open."],
    ["团建定在周六，HR 说「自愿参加」", "holds team building on Saturday, 'voluntary'", "报名表上出现了 100% 参与率。", "The sign-up sheet shows a suspicious 100% participation."],
    ["公司 Wi-Fi 改名叫「别卷了」", "renames its Wi-Fi 'stop grinding'", "当天下午改回原名。", "Reverted by the afternoon."],
    ["前台小哥用公司打印机印了 200 页考研资料", "has a receptionist print 200 pages of exam notes on the office printer", "纸盒空了，全公司都知道他要考研。", "The tray ran dry and everyone now knows about the exam."],
    ["食堂推出「打工人套餐」，定价 9.9", "launches a 'worker combo' at 9.9 yuan", "涨价到 12.9 用了三天。", "It took three days to hit 12.9."],
    ["会议室被改名为「冷静一下」", "renames a meeting room 'calm down'", "预约率反而上升。", "Bookings went up."],
    [
      "把食堂换了个承包商",
      "switches cafeteria contractors",
      "员工评价：duang 的一下，全是科技与狠活。",
      "Staff verdict: all additive, no flavour."
    ],
    [
      "前台在短视频里火了",
      "has a receptionist going viral",
      "评论区清一色：这波属于电子榨菜，下饭。",
      "The comment section calls it free entertainment."
    ],
    [
      "年会一等奖设成「免加班券」",
      "offers an overtime-exemption coupon as its top raffle prize",
      "现场一片「就这？」，有人当场表演「退！退！退！」。",
      "The room boos, then someone literally waves it away."
    ],
    [
      "内网帖子《世界那么大》被置顶",
      "pins an internal post titled The World Is Big",
      "HR 回复：已阅，工位先给你留着。",
      "HR replies: noted, your desk stays."
    ],
    [
      "要求全员学习「重要的事情说三遍」",
      "orders everyone to repeat key points three times",
      "早会连喊三遍「对齐颗粒度」。",
      "The morning meeting chants alignment three times."
    ],
    [
      "把办公室绿植全换成了塑料的",
      "replaces every office plant with plastic",
      "员工：主打一个松弛感。",
      "Staff call it effortless greenery."
    ],
    [
      "把团建改成了周五下午的飞盘",
      "moves the team-building event to Friday frisbee",
      "有人问这算不算上班，答：算，且有班味。",
      "Someone asks if it counts as work. It does."
    ],
    [
      "董事长在内部信里用了「遥遥领先」",
      "uses a much-overused slogan in an internal letter",
      "员工悄悄改成了「遥遥无期」。",
      "Staff quietly swap it for something less optimistic."
    ],
    [
      "招聘启事上写「我们不画饼」",
      "advertises that it never overpromises",
      "评论区：尊嘟假嘟？",
      "Commenters ask, sincerely, whether that is real."
    ],
    [
      "楼下开了家新咖啡店",
      "gets a new coffee shop downstairs",
      "早八门口排队，队尾有人喊「广智救我」。",
      "The eight-o'clock queue has its own battle cry."
    ],
    [
      "新来的实习生把打印机弄坏了",
      "has an intern break the printer",
      "前辈安慰：你算是踢到棉花啦。",
      "A senior colleague tells them it is fine, really."
    ],
    [
      "食堂推出「打工人套餐」",
      "launches a wage-slave set meal",
      "配文：打工人，打工魂。",
      "The poster reads: workers, working souls."
    ],
    [
      "部门群开始流行「已读乱回」",
      "sees reply-guy chaos spread through its group chats",
      "领导发通知，下面齐刷「收到，但不完全收到」。",
      "Every notice gets a chorus of half-acknowledgements."
    ],
    [
      "年会视频被传到了网上",
      "has its annual-party video leak online",
      "网友：这班味，隔着屏幕都闻到了。",
      "Strangers say they can smell the overtime."
    ],
    [
      "要求全员写周报",
      "makes everyone file weekly reports",
      "有人交了一篇《听君一席话，如听一席话》。",
      "One report is entirely tautology, on purpose."
    ],
    [
      "市场部提案里出现「泼天的富贵」",
      "puts a viral phrase in a marketing deck",
      "客户回：泼天的预算没有。",
      "The client replies: no such budget."
    ],
    [
      "把报销流程加到了三道审批",
      "adds a third approval step to expenses",
      "员工：我太难了。",
      "Staff: it is just too hard."
    ],
    [
      "厂区门口立了块安全牌",
      "puts up a safety sign at the gate",
      "当天就被人贴了张「退！退！退！」。",
      "By evening someone has pasted a charm over it."
    ],
    [
      "有员工在茶水间贴了「禁止内卷」",
      "sees an anti-grind poster in the pantry",
      "第二天被贴了张「卷不动就躺平」。",
      "The next day it is amended: if you cannot grind, lie down."
    ],
    [
      "组织了一次爬山团建",
      "organises a mountain hike",
      "群里有人问「一起爬山吗」，没人敢回。",
      "Someone quotes a famous line. Nobody replies."
    ],
    [
      "新品发布会 PPT 卡了三次",
      "has its launch deck freeze three times",
      "弹幕：还有这种操作？",
      "The livestream chat is impressed, badly."
    ],
    [
      "官微海报排版被吐槽",
      "gets mocked for its poster layout",
      "评论区：这审美是 2016 年的 duang。",
      "Critics date the taste to a decade ago."
    ],
    [
      "客服把「亲」改成了「宝」",
      "tells support staff to say dear instead of customer",
      "用户：嘴替，谢谢。",
      "Customers thank them for saying it out loud."
    ],
    [
      "HR 在群里发了「公司是我家」",
      "tells the group chat that the company is a family",
      "底下有人回：那我睡公司。",
      "Someone offers to move in."
    ],
    [
      "董事长视察车间戴了安全帽",
      "tours the workshop in a hard hat",
      "员工：这波老板亲自下场，得了 MVP。",
      "Staff award the boss the match MVP."
    ],
    [
      "新总监讲话爱用「抓手」",
      "hires a director who loves jargon",
      "会后有人统计：一场会说 27 次。",
      "Someone counts 27 uses in one meeting."
    ],
    [
      "换了台新考勤机",
      "installs a new attendance machine",
      "第一天就把它自己的人脸识别成「非本公司员工」。",
      "On day one it fails to recognise its own installer."
    ],
    [
      "办公室空调温度引发内战",
      "erupts into a thermostat war",
      "最后以「上四休三」提案被否告终。",
      "It ends with the four-day week proposal rejected."
    ],
    [
      "有人在群里发了张猫图",
      "gets a cat photo in the group chat",
      "十分钟后群里全是哈基米。",
      "Ten minutes later the chat is all cat."
    ],
    [
      "食堂的番茄炒蛋被投诉",
      "is complained about over its tomato eggs",
      "回应：这是我们的招牌，yyds。",
      "The reply: it is our signature dish, forever."
    ],
    [
      "组织全体员工看球赛",
      "puts the whole company in front of a match",
      "输球后群里刷屏「凉凉」。",
      "After the loss the chat is a wall of doom."
    ],
    [
      "行政通知周五穿正装",
      "asks everyone to dress formally on Friday",
      "结果全公司只有老板穿了。",
      "Only the boss complies."
    ],
    [
      "公众号推文标题用了三个感叹号",
      "publishes a three-exclamation headline",
      "阅读量 12。",
      "It gets twelve reads."
    ],
    [
      "有员工把工位搬到了窗边",
      "sees someone move their desk to the window",
      "理由是「想你的风别吹了」。",
      "The stated reason is that the breeze is too much."
    ],
    [
      "楼下便利店涨了五毛",
      "watches the corner shop raise prices",
      "员工：雪糕刺客之后，关东煮也开始了。",
      "Staff brace for the next price ambush."
    ],
    [
      "年会节目单上出现了诗朗诵",
      "puts poetry recital on the party agenda",
      "全场沉默，只有背景音乐在响。",
      "Silence, except the backing track."
    ],
    [
      "保安大叔学会了企业微信",
      "gets its security guard onto the company chat",
      "第一条消息是「收到」。",
      "His first message is simply: received."
    ],
    [
      "公司 Wi-Fi 改了密码",
      "rotates the office wifi password",
      "群里刷了 40 条「求密码」，没人发。",
      "Forty people ask for it. Nobody answers."
    ],
    [
      "总经理在群里发了个红包",
      "sees the GM drop a red packet in the chat",
      "抢完才有人问：为什么发？",
      "Only after grabbing it does anyone ask why."
    ],
    [
      "有同事把工牌挂到了二手平台",
      "finds a badge listed on a resale app",
      "标价 0.01 元，备注「包邮，附赠班味」。",
      "One cent, free shipping, work fatigue included."
    ],
    [
      "研发部通宵改了一版 UI",
      "has R&D rebuild the UI overnight",
      "第二天需求方说：还是第一版好。",
      "The next morning the requester prefers version one."
    ],
    [
      "公司门口开始修路",
      "has the road outside dug up",
      "全员迟到，只有老板准时。",
      "Everyone is late. The boss is not."
    ],
    [
      "财务的打印机又卡纸了",
      "jams the finance printer again",
      "这次卡住的是一张辞职信。",
      "This time it swallows a resignation letter."
    ],
    [
      "行政宣布周五有下午茶",
      "announces Friday afternoon tea",
      "到点只端上来两盒饼干。",
      "Two boxes of biscuits arrive."
    ],
    [
      "把公司公告写成了 114514",
      "publishes a notice that just says 114514",
      "员工在群里刷屏：这公司，味道对了。",
      "The group chat floods with: yes, this company smells right."
    ],
    [
      "官网首页自动播放背景音乐",
      "sets a background track to autoplay on its homepage",
      "点开的人集体被 Rickroll 了一遍，投诉电话打爆客服。",
      "Everyone who clicked got rickrolled; the hotline melts down."
    ],
    [
      "招了个自称哈吉米的实习生",
      "hires an intern who insists on being called Haji Mi",
      "入职第一天就占领了三楼茶水间，人称猫系新人。",
      "By day one they have claimed the third-floor pantry. Cat-type newcomer."
    ],
    [
      "年会上有人跳了一段鸡你太美",
      "sees someone perform the chicken dance at the annual gala",
      "全场起立鼓掌，只有 HR 在角落记名字。",
      "Standing ovation; HR quietly writes down names in the corner."
    ],
    [
      "发布会被一句「掀起波澜」刷屏",
      "gets flooded by one line at its launch event",
      "翻译成英文的时候，现场安静了整整八秒。",
      "When it got translated live, the room went silent for eight full seconds."
    ],
    [
      "把年会奖品换成自家产品",
      "swaps the annual gala prizes for its own products",
      "员工抽到三箱滞销库存，还得自己搬回家。",
      "Winners haul three crates of unsold inventory home themselves."
    ],
    [
      "在招聘启事里写「我们不加班」",
      "advertises \"we do not work overtime\"",
      "评论区第一条：已读乱回，简历已投，人在门口。",
      "Top comment: read-and-ignored, resume sent, standing outside."
    ],
    [
      "给全员发了「降本增效」主题帆布袋",
      "hands out \"cost efficiency\" tote bags to everyone",
      "袋子成本 38 元，行政说这波很省。",
      "Each bag cost 38 yuan; admin calls it a saving."
    ],
    [
      "部门群里开始流传一份「摸鱼指南」",
      "sees a \"slacking guide\" circulate in a department chat",
      "文档最后写着：本指南已被上级转发。",
      "The doc ends with: this guide was forwarded by your manager."
    ],
    [
      "把团建改成了线上云团建",
      "moves the team-building event online",
      "四十个人开着摄像头，一起看了两小时 PPT。",
      "Forty cameras on, two hours of slides."
    ],
    [
      "有位总监在朋友圈晒加班到凌晨",
      "has a director post a 2am office selfie",
      "评论区同事齐刷刷点了赞，没人说话。",
      "Colleagues like it in unison. Nobody comments."
    ],
    [
      "食堂推出「轻食窗口」",
      "opens a \"light meal\" counter in the canteen",
      "一份沙拉 46 元，排队的人比打饭的多。",
      "Salad at 46 yuan; the queue is longer than the hot-food line."
    ],
    [
      "给工位装上了智能坐垫",
      "installs smart cushions at every desk",
      "三天后数据被用来统计谁坐得最久。",
      "Three days later the data ranks who sits longest."
    ],
    [
      "有员工把会议纪要写成了诗",
      "receives meeting minutes written as a poem",
      "「周五之前，务必闭环。」押韵得很工整。",
      "\"Close the loop by Friday\" — perfectly rhymed."
    ],
    [
      "公司楼下开了家新咖啡店",
      "gets a new coffee shop downstairs",
      "第二杯半价，全公司都在凑单，没人干活。",
      "Half price on the second cup; nobody is working."
    ],
    [
      "组织了一场「不加班」签名活动",
      "holds a \"no overtime\" pledge drive",
      "签名簿第二天被要求补签「自愿加班」。",
      "The next day everyone is asked to sign a voluntary-overtime form."
    ],
    [
      "把工牌换成了电子工牌",
      "switches to digital badges",
      "结果定位显示市场部集体在健身房。",
      "Location data shows the whole sales team at the gym."
    ]
  ];
  var EV_GOOD = [
    ['获得大额订单', 'wins a large order'],
    ['新产品通过认证', 'gets a new product certified'],
    ['产能利用率超预期', 'reports better-than-expected utilization'],
    ['获得政府补贴', 'receives a government subsidy'],
    ['被纳入重要指数', 'is added to a major index'],
    ['核心专利获批', 'secures a key patent']
  ];
  var EV_BAD = [
    ['主要客户流失', 'loses a major customer'],
    ['生产线发生事故', 'suffers a production accident'],
    ['产品被召回', 'recalls a product'],
    ['遭遇反倾销调查', 'faces an anti-dumping probe'],
    ['高管离职', 'loses a senior executive'],
    ['原材料价格暴涨', 'hit by surging raw material costs']
  ];

  // ---- 机构研报：让新闻里出现"券商观点"这种真实存在的东西 ----
  var BROKERS = [
    ['中信建投', 'CITIC Securities'], ['华泰证券', 'Huatai'], ['国泰君安', 'Guotai Junan'],
    ['招商证券', 'CMB Securities'], ['广发证券', 'GF Securities'], ['中金公司', 'CICC'],
    ['海通证券', 'Haitong'], ['申万宏源', 'SWHY']
  ];
  var RATINGS = [['买入', 'Buy'], ['增持', 'Overweight'], ['中性', 'Neutral'], ['减持', 'Underweight']];
  var REPORT_FLAVOR = [
    ['分析师在报告里写：这个位置建议长期持有。（他本人上周刚满仓。）',
      'The note recommends holding for the long term. The analyst went all-in last week.'],
    ['报告一共 34 页，结论是"看情况"。',
      'Thirty-four pages, and the conclusion is: it depends.'],
    ['维持评级，目标价小幅上调，理由写满了两页。',
      'Rating unchanged, target nudged up, two pages of justification.'],
    ['目标价下调后，评论区出现了熟悉的"利好出尽是利空"。',
      'After the target cut, the comment section rediscovers an old saying about good news.'],
    ['正文里出现了四次"短期承压"，一次"长期看好"。',
      'Four mentions of near-term pressure, one of long-term optimism.'],
    ['这份报告的唯一增量信息是封面换了配色。',
      'The only new information is the cover design.']
  ];

  World.prototype._researchNotes = function () {
    var n = 1 + (this.rng() < 0.35 ? 1 : 0);
    for (var k = 0; k < n; k++) {
      var st = this.stocks[(this.rng() * this.stocks.length) | 0];
      if (!st || st.removed) continue;
      var b = BROKERS[(this.rng() * BROKERS.length) | 0];
      var fv = st.fairValue();
      var gap = fv / Math.max(1, st.price) - 1;
      var ri = gap > 0.25 ? 0 : (gap > 0.05 ? 1 : (gap > -0.10 ? 2 : 3));
      var rt = RATINGS[ri];
      var tp = Math.max(1, Math.round(fv * (0.92 + this.rng() * 0.16)));
    tp = Math.max(Math.round(st.price * 0.62), Math.min(Math.round(st.price * 1.38), tp));
      var fl = REPORT_FLAVOR[(this.rng() * REPORT_FLAVOR.length) | 0];
      this._news(
        b[0] + '研报：' + rt[0] + '「' + st.zh + '」，目标价 ' + (tp / 100).toFixed(2) + ' 元。' + fl[0],
        b[1] + ' rates ' + st.en + ' ' + rt[1] + ' with a target of ' + (tp / 100).toFixed(2) + '. ' + fl[1],
        'report', 2, st.id);
    }
  };

  World.prototype._stockEvents = function () {
    var rate = 0.030 * this.eventMul;
    for (var i = 0; i < this.stocks.length; i++) {
      if (this.rng() > rate) continue;
      var s = this.stocks[i];
      if (s.removed) continue;
      var roll = this.rng();
      var tier = roll < 0.20 ? 1 : (roll < 0.62 ? 2 : 3);   // 一级 20% / 二级 42% / 三级 38%，提升一级占比
      var good = this.rng() < 0.5;
      var mag = tier === 1 ? (0.24 + this.rng() * 0.34)
        : (tier === 2 ? (0.05 + this.rng() * 0.10) : (0.005 + this.rng() * 0.015));
      s.sentiment = clamp(s.sentiment + (good ? mag : -mag), -2.5, 2.5);
      if (tier === 1 && this.rng() < 0.75) s.eventMul = clamp(s.eventMul * (good ? (1 + mag * 0.42) : (1 - mag * 0.42)), 0.55, 1.8);
      else if (tier === 2 && this.rng() < 0.35) s.eventMul = clamp(s.eventMul * (good ? 1.05 : 0.95), 0.55, 1.8);
      if (this.rng() < (tier === 3 ? 0.5 : 0.7)) {
        var t;
        if (tier === 1) t = good ? EV1_GOOD[Math.floor(this.rng() * EV1_GOOD.length)]
          : EV1_BAD[Math.floor(this.rng() * EV1_BAD.length)];
        else if (tier === 2) t = good ? EV2_GOOD[Math.floor(this.rng() * EV2_GOOD.length)]
          : EV2_BAD[Math.floor(this.rng() * EV2_BAD.length)];
        else t = EV3[Math.floor(this.rng() * EV3.length)];
        var kind = tier === 1 ? (good ? 'good' : 'bad') : (tier === 2 ? 'company' : 'gossip');
        this._news(s.zh + t[0] + '。' + (t[2] || ''), s.en + ' ' + t[1] + '.' + (t[3] ? ' ' + t[3] : ''), kind, tier, s.id);
      }
      if (tier <= 2) this._chainPropagate(s, good ? 1 : -1, mag);
    }
  };

  // 产业链传导：
  //   上游景气（涨价/拿到大单）→ 下游成本上升，是坏事；
  //   上游出事（原料跌价）→ 下游成本下降，是好事；
  //   下游需求旺 → 上游订单变多，是好事。
  // 传导强度按 CHAIN 边的权重衰减，只影响情绪和盈利预期，不改价格公式——
  // 价格仍然要靠这些人真的去下单才会动。
  World.prototype._chainPropagate = function (s, dir, mag) {
    var self = this;
    function hit(sector, factor, senti) {
      var touched = 0;
      for (var k = 0; k < self.stocks.length; k++) {
        var t = self.stocks[k];
        if (t.sector !== sector || t === s) continue;
        t.sentiment = clamp(t.sentiment + senti, -2.5, 2.5);
        t.eventMul = clamp(t.eventMul * factor, 0.55, 1.8);
        touched++;
      }
      return touched;
    }
    for (var i = 0; i < CHAIN.length; i++) {
      var e = CHAIN[i];           // [上游, 下游, 权重]
      var w = e[2];
      if (e[0] === s.sector) {
        // 上游动了 → 下游成本反向
        hit(e[1], 1 - 0.45 * mag * dir * w, -0.55 * mag * dir * w);
        if (mag > 0.24 && this.rng() < 0.35) {
          var d = SECTORS[e[1]];
          this._news(
            s.zh + (dir > 0 ? '涨价' : '降价') + '，' + (d ? d.zh : e[1]) + '板块成本承压。',
            s.en + (dir > 0 ? ' raises prices; ' : ' cuts prices; ') + (d ? d.en : e[1]) + ' margins under pressure.',
            dir > 0 ? 'bad' : 'good');
        }
      } else if (e[1] === s.sector) {
        // 下游动了 → 上游订单同向
        hit(e[0], 1 + 0.35 * mag * dir * w, 0.45 * mag * dir * w);
        if (mag > 0.24 && this.rng() < 0.35) {
          var u = SECTORS[e[0]];
          this._news(
            (SECTORS[e[1]] ? SECTORS[e[1]].zh : e[1]) + (dir > 0 ? '需求回暖，' : '需求走弱，') + (u ? u.zh : e[0]) + '订单随之' + (dir > 0 ? '增加' : '减少') + '。',
            (SECTORS[e[1]] ? SECTORS[e[1]].en : e[1]) + (dir > 0 ? ' demand picks up; ' : ' demand softens; ') + (u ? u.en : e[0]) + ' orders follow.',
            dir > 0 ? 'good' : 'bad');
        }
      }
    }
  };

  // tier: 1 = 影响股价的一级消息, 2 = 一般公司事件, 3 = 琐事绯闻
  World.prototype._news = function (zh, en, kind, tier, stockId) {
    zh = moneyText(zh); en = moneyText(en);   // 新闻文案里的万元/亿元统一转成 $K/$M/$B
    // 一级新闻若关联公司，补一句当期财务口径，避免"空口喊话"
    if ((tier || 2) === 1 && stockId != null && this.byId && zh.indexOf('营业收入') < 0) {
      var sx = this.byId.get(stockId);
      if (sx && sx.lastProfit != null) {
        var mg0 = sx.marginNow != null ? sx.marginNow : 0;
        zh += '（' + sx.zh + '最近一季：营收 ' + fmtC(sx.revQ) + '，净利 ' + fmtC(sx.lastProfit) +
              '，净利率 ' + (mg0 * 100).toFixed(1) + '%，每股收益 ' + (sx.epsTTM / 4 / 100).toFixed(3) + ' 元）';
        en += ' (' + sx.en + ' latest quarter: revenue ' + fmtC(sx.revQ) + ', net profit ' + fmtC(sx.lastProfit) +
              ', net margin ' + (mg0 * 100).toFixed(1) + '%, EPS ' + (sx.epsTTM / 4 / 100).toFixed(3) + '.)';
      }
    }
    // 最近 30 条内出现过一模一样的文案就不再重复
    for (var qi = this.news.length - 1; qi >= Math.max(0, this.news.length - 30); qi--) {
      if (this.news[qi].zh === zh) return null;
    }
    this.news.push({
      zh: zh, en: en, kind: kind, tier: tier || 2,
      stockId: stockId || null, tick: this.tick, date: dateStr(this.date)
    });
    if (this.news.length > 400) this.news.shift();
  };

  // 大盘新闻栏：只留一级消息
  World.prototype.topNews = function (limit) {
    var out = [];
    for (var i = this.news.length - 1; i >= 0 && out.length < (limit || 40); i--) {
      if ((this.news[i].tier || 2) === 1) out.push(this.news[i]);
    }
    return out;
  };

  // 个股新闻：只报道这只票自己的事
  World.prototype.newsOf = function (id, limit) {
    var out = [];
    for (var i = this.news.length - 1; i >= 0 && out.length < (limit || 60); i--) {
      if (this.news[i].stockId === id) out.push(this.news[i]);
    }
    return out;
  };

  // ------ quarterly
  // 财报口径辅助：钱一律用分，输出人类可读
  // 财报/新闻口径辅助：钱一律用分，输出 $K/M/B
  // 把文案里的「N 万元 / N 亿元」就地换成 $K/$M/$B（亿元=1e10 分，万元=1e6 分）
  function moneyText(t) {
    if (t == null) return t;
    return String(t).replace(/(-?\d[\d,]*(?:\.\d+)?)\s*(亿元|万元)/g, function (_, n, unit) {
      var v = parseFloat(String(n).replace(/,/g, ""));
      if (!isFinite(v)) return _;
      return fmtC(Math.round(v * (unit === "亿元" ? 1e10 : 1e6)));
    });
  }
  function fmtC(v) {
    v = Math.abs(v || 0);
    var u = v / 100;
    if (u >= 1e9) return "$" + (u / 1e9).toFixed(2) + "B";
    if (u >= 1e6) return "$" + (u / 1e6).toFixed(2) + "M";
    if (u >= 1e3) return "$" + (u / 1e3).toFixed(2) + "K";
    return "$" + u.toFixed(2);
  }
  function fmtPct(p) {
    if (!isFinite(p)) return '—';
    return (p >= 0 ? '+' : '') + (p * 100).toFixed(1) + '%';
  }
  // 各行业的正常净利率（净利润 / 营业收入）
  var BASE_MARGIN = {
    tech: 0.17, food: 0.10, transport: 0.10, pharma: 0.20, metal: 0.07,
    energy: 0.09, ce: 0.11, estate: 0.12, finance: 0.30, internet: 0.22,
    frontier: 0.14, media: 0.16
  };
  // 各行业的分红性格：成长期少分，成熟期多分
  var BASE_PAYOUT = {
    tech: 0.26, food: 0.55, transport: 0.52, pharma: 0.36, metal: 0.58,
    energy: 0.55, ce: 0.30, estate: 0.50, finance: 0.40, internet: 0.24,
    frontier: 0.15, media: 0.34
  };

  // ===== 行业需求经济：池子 = 行业内实际营收之和（首季），之后由增速演化 =====
  World.prototype._initIndustry = function () {
    this.indPool = {}; this.indCap = {}; this.indCycle = {}; this.econBlend = 0;
    var sum = {}, cap = {}, i, s, k;
    for (i = 0; i < this.stocks.length; i++) {
      s = this.stocks[i]; k = s.sector;
      var m = BASE_MARGIN[k] || 0.12;
      var fsh = (s.floatShares && s.floatShares > 0) ? s.floatShares : s.shares;
      var prof0 = Math.max(1, (s.epsTTM * fsh) / 4);           // 季度净利（按流通盘，与指数同口径）
      s.prof0 = prof0;
      s.rev0 = prof0 / Math.max(0.03, m);                       // 反推季度营收（仅用于产能口径）
      s.capUnits = s.rev0;        // 产能用"可交付的季度营收"表示
      s.quality = 1;
      sum[k] = (sum[k] || 0) + prof0;
      cap[k] = (cap[k] || 0) + s.price * s.shares;
    }
    for (k in sum) this.indPool[k] = Math.round(sum[k]);
    for (k in cap) this.indCap[k] = cap[k];
    this.totalRevQ = Object.keys(this.indPool).reduce(function (a, b) { return a + 1; }, 0) ? 0 : 0;
    for (k in this.indPool) this.totalRevQ += this.indPool[k];
  };

  World.prototype._indStep = function (q) {
    if (!this.indPool) this._initIndustry();
    var k, sd, cNew, cOld, g, macro;
    for (k in this.indPool) {
      sd = SECTORS[k]; if (!sd) continue;
      cNew = 1 + 0.18 * Math.sin(2 * Math.PI * (q / 8 + (sd.phase || 0)));
      cOld = this.indCycle[k] != null ? this.indCycle[k] : cNew;
      g = Math.pow(1 + (sd.growth || 0.03), 0.25);
      macro = 1 + ((this.macro && this.macro.cycle) || 0) * 0.05;
      this.indPool[k] = Math.round(this.indPool[k] * g * (cNew / cOld) * macro);
      this.indCycle[k] = cNew;
    }
    // 份额：产能^0.6 × 产品力 × 品牌（情绪）
    var comp = {}, i, s;
    for (i = 0; i < this.stocks.length; i++) {
      s = this.stocks[i];
      if (s.removed) continue;
      if (!(s.capUnits > 0)) {
        var mm = BASE_MARGIN[s.sector] || 0.12;
        var fsh2 = (s.floatShares && s.floatShares > 0) ? s.floatShares : s.shares;
        s.capUnits = Math.max(1, ((s.epsTTM || 0.1) * fsh2) / 4 / Math.max(0.03, mm));
      }
      var c = Math.pow(Math.max(1, s.capUnits), 0.6) * (s.quality || 1) * (1 + (s.sentiment || 0) * 0.05);
      s._comp = c; comp[s.sector] = (comp[s.sector] || 0) + c;
    }
    for (i = 0; i < this.stocks.length; i++) {
      s = this.stocks[i];
      if (s.removed) continue;
      s.share = comp[s.sector] > 0 ? s._comp / comp[s.sector] : 0;
    }
  };

  World.prototype._quarterly = function () {
    var q = Math.floor(this.day / 62);
    this._indStep(q);
    var blend = Math.min(1, (this.econBlend || 0) + 0.25);   // 4 个季度线性过渡
    var wBlend = this.econBlend || 0;
    this.econBlend = blend;
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      var sd = s.sectorDef;
      var cycle = 1 + 0.18 * Math.sin(2 * Math.PI * (q / 8 + sd.phase));
      var qGrowth = Math.pow(1 + sd.growth, 0.25);
      if (s.capex > 0) {
        var mcap0 = Math.max(1, s.price * s.shares);
        var capexBoost = Math.min(0.06, (s.capex / mcap0) * 0.25);
        qGrowth *= (1 + capexBoost);
        s.capex = Math.round(s.capex * 0.55);
        s.capexY = (s.capexY || 0) + capexBoost;
      }
      if (q % 2 === 1 && s.snapHalf) { try { s.snapHalf(this); } catch (e) { window.__halfErr = e && e.message; } }
      var pay = 0;
      if (s.co) {
        // 玩家控股的公司：利润由经营系统算出（研发/员工/部门/订单/子公司）
        var secCap = this.indCap[s.sector] || 1;
        var sh = Math.min(0.08, (s.co.capital * 0.5) / Math.max(1, secCap));
        s.share = sh;
        var poolProfit = (this.indPool[s.sector] || 0) * sh;
        s.co._poolProfit = Math.round(poolProfit);
        s.co._poolRev = Math.round(poolProfit / Math.max(0.03, (BASE_MARGIN[s.sector] || 0.12)));
        var cp = s.co.quarter(this.rng);
        // 订单收入必须有真实发包方买单：发包方现金不足 → 本季利润按覆盖率打折，并从发包方划款到居民池
        var cAll = s.co.contracts || [], cv = 0, avail = 0, ci;
        for (ci = 0; ci < cAll.length; ci++) {
          cv += cAll[ci].perQ || 0;
          var cu = cAll[ci].cust ? this.byId.get(cAll[ci].cust) : null;
          if (cu && !cu.removed) avail += Math.max(0, cu.cash);
        }
        if (cv > 0) {
          var cover = Math.max(0, Math.min(1, avail / cv));
          cp = Math.round(cp * (0.45 + 0.55 * cover));
          for (ci = 0; ci < cAll.length; ci++) {
            var c2 = cAll[ci], cu2 = c2.cust ? this.byId.get(c2.cust) : null;
            if (!cu2 || cu2.removed) continue;
            var need2 = Math.round((c2.perQ || 0) * cover * 0.35);
            var payed = Math.min(need2, Math.max(0, cu2.cash));
            if (payed > 0) { cu2.cash -= payed; this.pools.household += payed; }
          }
        }
        this._coBook(s.co, s, cp);
        // 连续亏损 6 个月（每季记 3 个月）→ 破产清算，交由收盘后的 _checkCompanyBankrupt 处理，
        // 避免在遍历 this.stocks 的时候把股票从数组里删掉
        if (cp < 0) { s.co.lossMonths = (s.co.lossMonths || 0) + 3; s.co.lossStreak = (s.co.lossStreak || 0) + 1; }
        else { s.co.lossMonths = 0; s.co.lossStreak = 0; }
        this._checkUnlimited(s.co, s);
        if (cp > 0) {
          // 季度回款是「毛利」：利润 + 本季已经按月付掉的工资（工资是从现金里按月扣的，别重复计算）
          var wageQ = Math.round((s.co.wageMonthly() + s.co.benefitMonthly()) * 3);
          var inflow = cp + wageQ;
          if (this.pools.household < inflow) this._poolTopUp(inflow - this.pools.household);
          pay = Math.min(inflow, Math.max(0, this.pools.household));
          this.pools.household -= pay;
          s.cash += pay;
        } else if (cp < 0) {
          var loss = Math.min(-cp, Math.max(0, s.cash));
          s.cash -= loss;
          this.pools.household += loss;
        }
      } else {
        // 净利率与分红率不是常数：每季向行业中枢回归并带噪声（公司性质决定中枢）
        var bm = BASE_MARGIN[s.sector] || 0.12;
        if (s.margin == null) s.margin = bm * (0.86 + this.rng() * 0.30);
        s.margin = clamp(s.margin * (1 + (bm - s.margin) * 0.18 + (this.rng() - 0.5) * 0.07), bm * 0.42, bm * 2.15);
        var bp = BASE_PAYOUT[s.sector] || 0.5;
        if (s.payout == null) s.payout = bp * (0.88 + this.rng() * 0.26);
        s.payout = clamp(s.payout * (1 + (bp - s.payout) * 0.20 + (this.rng() - 0.5) * 0.06), 0.08, 0.80);

        var prof0 = s.epsTTM * s.shares;
        var profitOld = prof0 / 4 * qGrowth * cycle * s.eventMul * (0.9 + this.rng() * 0.2);
        if (profitOld < 0) profitOld = profitOld * 0.3;
        // 新模型：行业池子 × 自身份额，再受产能上限约束
        var profNew0 = Math.round((this.indPool[s.sector] || s.prof0) * (s.share || 0));
        var mg2 = s.margin || 0.12;
        var revWanted = Math.round(profNew0 / Math.max(0.03, mg2));
        var capRev = Math.round(s.capUnits * (1 + Math.min(0.35, (s.capexY || 0))));
        var revUse = Math.min(revWanted, capRev);
        if (revWanted > capRev && revWanted > 0) s.shareCapLose = (s.shareCapLose || 0) + 1;
        var profitNew = Math.round(revUse * mg2);
        var profit = profitOld * (1 - wBlend) + profitNew * wBlend;
        s.revQ = revUse; s.revWanted = revWanted;
        // 资本开支扩产能
        if (s.capex > 0) { s.capUnits += Math.round(s.capex * 0.5); }

        // 利润来自居民消费支出（闭环）
        pay = Math.min(profit, Math.max(0, this.pools.household));
        this.pools.household -= pay;
        s.cash += pay;

        // 企业所得税：只有玩家创立的公司真经营、真缴税（NPC 公司是空壳，年报利润是虚的）
        if (s.co && pay > 0) {
          var taxD = Math.round(pay * (s.co.taxRate || 0.15));
          if (taxD > 0 && s.cash >= taxD) {
            s.cash -= taxD;
            this.pools.household += taxD;     // 政府金库（含蓄金池）
            this.flows.tax = (this.flows.tax || 0) + taxD;
            this._logFlow('stock:' + s.code, 'pool', taxD, 'tax');
            this._govIncome = (this._govIncome || 0) + taxD;
            s.co.taxPaid = (s.co.taxPaid || 0) + taxD;
          }
        }
      }

      // 分红（v118）：按领域中枢 × 公司规模动态；设置里的「分红文化」只决定上下限；
      // 负利润除非虚报利润，否则一律不派息（虚报时用公司留存本金硬派，掏空现金）
      var div = 0; s.payoutNow = 0;
      var cfg = Math.min(0.9, Math.max(0.1, this.divBase || 0.6));
      var loD = Math.max(0.05, cfg - 0.15), hiD = Math.min(0.95, cfg + 0.15);
      var fake = !!(s.fakeReport || (s.co && (s.co.fakeProfit || s.co.fake || s.co.overstated)));
      var base = pay > 0 ? pay : (fake ? Math.round((s.cash || 0) * 0.05) : 0);
      if (base > 0) {
        var bp2 = s.payout != null ? s.payout : (BASE_PAYOUT[s.sector] != null ? BASE_PAYOUT[s.sector] : 0.5);
        var sz = Math.min(1, Math.max(0, Math.log10(Math.max(1e8, (s.price || 0) * (s.shares || 0)) / 1e8) / 2));
        var pl = Math.min(hiD, Math.max(loD, bp2 * (0.7 + 0.6 * sz) + (this.rng() - 0.5) * 0.08));
        if (s.co) pl = s.co.divPayout || pl;
        div = Math.round(base * pl);
        s.payoutNow = pl;
        if (pay <= 0) s.fakeDiv = (s.fakeDiv || 0) + 1;
      }
      var perShare = s.shares > 0 ? div / s.shares : 0;
      s.divPerShare = perShare;
      if (div > 0 && s.cash >= div) {
        s.cash -= div;
        this._payDividend(s, perShare, div);
        this.flows.dividend += div;
        this._logFlow('stock:' + s.code, 'holders', div, 'dividend');
      }
      // 工资回流 15%
      var wages = Math.round(pay * 0.15);
      if (s.cash >= wages) { s.cash -= wages; this.pools.household += wages; }

      // 更新 EPS
      var epsQ = profit / s.shares;
      s.epsQ.push(epsQ);
      if (s.epsQ.length > 4) s.epsQ.shift();
      s.epsTTM = s.epsQ.reduce(function (a, b) { return a + b; }, 0);
      s.eventMul = clamp(1 + (s.eventMul - 1) * 0.6, 0.55, 1.8);

      // 财报：每季都记录，玩家持有的公司会收到通知
      var isYear = (this.day % 250 === 0);
      var yoy = 0;
      if (s.profitY && s.profitY > 0) yoy = profit / s.profitY - 1;
      var qoq = (s.lastProfit != null && s.lastProfit > 0) ? (profit / s.lastProfit - 1) : 0;
      var mg = (s.margin != null ? s.margin : (BASE_MARGIN[s.sector] || 0.12));
      s.lastProfit = profit;
      s.revQ = mg > 0.001 ? profit / mg : profit * 4;
      s.marginNow = mg;
      s.payoutNow = (s.payout != null ? s.payout : 0.5);
      s.profitHist = s.profitHist || [];
      s.profitHist.push(Math.round(profit));
      if (s.profitHist.length > 8) s.profitHist.shift();
      s.revHist = s.revHist || [];
      s.revHist.push(Math.round(s.revQ));
      if (s.revHist.length > 8) s.revHist.shift();
      if (!this.finReports) this.finReports = [];
      this.finReports.push({
        stockId: s.id, day: this.day, period: isYear ? 'Y' : 'Q',
        profit: Math.round(profit), eps: epsQ, yoy: yoy,
        zh: s.zh, en: s.en
      });
      if (this.finReports.length > 900) this.finReports.shift();
      if (isYear) { s.profitY = profit; }

      if (this.rng() < 0.16) {
        var beat = profit > (prof0 / 4) * 1.05;
        var lastY = s.profitHist.length >= 5 ? s.profitHist[s.profitHist.length - 5] : null;
        var stratPool = [
          ['公司战略保持原有方向，', 'the strategy stays on its previous track, '],
          ['管理层表示将适度调整业务结构，', 'management says it will moderately adjust its business mix, '],
          ['公司称正在评估新的盈利模式，', 'the company says it is evaluating a new profit model, '],
          ['公司预计下一年度发生重大经营变革，', 'the company expects a material operating overhaul next year, ']
        ];
        var strat = stratPool[s.lastProfit >= 0 ? Math.floor(this.rng() * 2) : 2 + Math.floor(this.rng() * 2)];
        var divTxt = s.divPerShare > 0 ? ('本季每股派息 ' + (s.divPerShare / 100).toFixed(3) + ' 元，分红率 ' + (s.payoutNow * 100).toFixed(0) + '%。')
                                      : ('本季未派息，分红率 ' + (s.payoutNow * 100).toFixed(0) + '%。');
        var divTxtEn = s.divPerShare > 0 ? (' A dividend of ' + (s.divPerShare / 100).toFixed(3) + ' per share was declared, a payout ratio of ' + (s.payoutNow * 100).toFixed(0) + '%.')
                                         : (' No dividend this quarter; payout ratio ' + (s.payoutNow * 100).toFixed(0) + '%.');
        var cmpZh = (lastY != null && lastY > 0) ? ('净利润较去年同期 ' + fmtC(lastY) + ' 同比' + fmtPct(profit / lastY - 1) + '，') : '';
        var cmpEn = (lastY != null && lastY > 0) ? (' Net profit of ' + fmtC(profit) + ' versus ' + fmtC(lastY) + ' a year earlier (' + fmtPct(profit / lastY - 1) + '),') : '';
        this._news(
          s.zh + '发布' + (isYear ? '年度' : '季度') + '报告：营业收入 ' + fmtC(s.revQ) +
            '，净利润 ' + fmtC(profit) + '，净利率 ' + (s.marginNow * 100).toFixed(1) + '%，' +
            cmpZh + '环比' + fmtPct(qoq) + '。' + strat[0] + divTxt,
          s.en + ' released its ' + (isYear ? 'annual' : 'quarterly') + ' results: revenue ' + fmtC(s.revQ) +
            ', net profit ' + fmtC(profit) + ', net margin ' + (s.marginNow * 100).toFixed(1) + '%.' + cmpEn +
            ' That is ' + fmtPct(qoq) + ' quarter on quarter. ' + strat[1] + divTxtEn,
          beat ? 'good' : 'bad', 1, s.id
        );
      }
    }
  };

  World.prototype._payDividend = function (s, perShare, total) {
    var paid = 0;
    function pay(agent) {
      var p = agent.positions.get(s.id);
      if (!p || !p.qty) return;
      var amt = Math.round(p.qty * perShare);
      if (amt === 0) return;
      agent.cash += amt;
      paid += amt;
    }
    for (var i = 0; i < this.npcs.length; i++) pay(this.npcs[i]);
    for (i = 0; i < this.mms.length; i++) pay(this.mms[i]);
    pay(this.player);
    for (i = 0; i < this.funds.length; i++) pay(this.funds[i]);
    // 玩家公司持有的股份（并购/建仓得来）不是"账户"，单独结算分红
    var co = this.co;
    if (co && co.holdings) {
      var st = this.byId.get(co.stockId);
      for (i = 0; i < co.holdings.length; i++) {
        if (co.holdings[i].stockId !== s.id) continue;
        var amt2 = Math.round(co.holdings[i].qty * perShare);
        if (amt2 > 0 && st) { st.cash += amt2; paid += amt2; }
      }
    }
    // 未被领取的部分（舍入误差）退还公司现金，保证不凭空产生或消灭货币
    if (paid < total) s.cash += total - paid;
  };

  // ------ daily stock
  Stock.prototype._daily = function (world) {
    this.sentiment *= 0.97;
    this.flow *= 0.94;
    if (world.macro.riskOff > 0) this.sentiment -= 0.02;
    if (this.sentiment < -1) this.sentiment = -1;
    if (this.sentiment > 1) this.sentiment = 1;
  };

  // v128：收盘撮合 —— 挂了一整天还没成交的卖单，收盘前由做市商逐级接货，
  // 成交价可以低于最新价（但不破跌停）。量化/套利机构靠这个"收割"甩卖盘。
  World.prototype._closingSweep = function () {
    var i, k, total = 0;
    for (k = 0; k < this.stocks.length; k++) {
      var s = this.stocks[k];
      if (!s.book || !s.mm || s.removed) continue;
      var capQty = Math.floor(s.shares * 0.0015 / LOT) * LOT;   // 每天最多吃掉 0.15% 股本
      if (capQty <= 0) continue;
      var floorPx = Math.max(1, Math.round(s.price * (1 - (s.limitPct || 0.10))));
      var done = 0;
      for (var round = 0; round < 20 && done < capQty; round++) {
        var pick = null;
        for (i = 0; i < s.book.asks.length; i++) {
          var lvl = s.book.asks[i];
          if (!lvl.orders || !lvl.orders.length) continue;
          var rest = 0;
          for (var q = 0; q < lvl.orders.length; q++) {
            var od = lvl.orders[q];
            if (od.remaining > 0 && this.tick - (od.t || 0) >= 8) rest += od.remaining;
          }
          if (rest > 0 && (!pick || lvl.price < pick.price)) pick = { lvl: lvl, price: lvl.price, rest: rest };
        }
        if (!pick) break;
        var px = Math.min(pick.price, s.price);
        if (px < floorPx) break;
        var qty = Math.floor(Math.min(pick.rest, capQty - done, LOT * 20) / LOT) * LOT;
        if (qty <= 0) break;
        var need = qty;
        for (var j = 0; j < pick.lvl.orders.length && need > 0; j++) {
          var o2 = pick.lvl.orders[j];
          if (o2.remaining <= 0 || this.tick - (o2.t || 0) < 8) continue;
          var take = Math.min(o2.remaining, need);
          var got = this._execute(s, o2, { agent: s.mm, side: 'buy' }, px, take);
          if (!(got > 0)) break;
          o2.remaining -= got;
          need -= got; done += got;
        }
        if (done <= 0) break;
      }
      total += done;
    }
    if (total > 0 && this.stats) this.stats.closeSweep = (this.stats.closeSweep || 0) + total;
    return total;
  };

  World.prototype._settleDay = function () {
    var i, s;
    try { this._closingSweep(); } catch (e) { this.__csErr = (e && e.message) || String(e); }
    for (i = 0; i < this.stocks.length; i++) {
      s = this.stocks[i];
      // 撤销当日 NPC 委托
      s.book.bids = s.book.bids.filter(function (lvl) {
        lvl.orders = lvl.orders.filter(function (o) { return !o.expire; });
        return lvl.orders.length > 0;
      });
      s.book.asks = s.book.asks.filter(function (lvl) {
        lvl.orders = lvl.orders.filter(function (o) { return !o.expire; });
        return lvl.orders.length > 0;
      });

      var close = s.price;
      var o = s.open === null || s.open === undefined ? s.prevClose : s.open;
      var hi = s.high || Math.max(o, close);
      var lo = s.low || Math.min(o, close);
      s.history.push({ o: o, h: hi, l: lo, c: close, v: s.dayVolume });
      if (s.history.length > 400) s.history.shift();
      s.volume = s.dayVolume;
      s.turnover = s.dayTurnover;
      // 日均成交量（指数衰减）：给"冷门股敏锐度"判断用，不参与守恒
      s.avgVol = (s.avgVol || 0) * 0.95 + (s.dayVolume || 0) * 0.05;
      s.chg = s.prevClose > 0 ? (close - s.prevClose) / s.prevClose : 0;
      s.prevClose = close;
      s.open = null; s.high = 0; s.low = 0; s.dayVolume = 0; s.dayTurnover = 0;
    }
    // 收盘后重挂双边报价：当日 NPC 委托已全部撤销，做市商按收盘价重新摆盘口。
    // 这一步同时也是次日开盘的初始盘口（NPC 的委托只在当天有效）。
    for (i = 0; i < this.stocks.length; i++) {
      this.stocks[i].mm.quote(this);
    }
    // 融资利息：欠款按"基准利率 + 3% 利差"逐日计息，利息付给券商（真抽水）
    var rate = (this.macro.rate + (this.marginRate || 0.03)) / TICKS_PER_YEAR;
    for (i = 0; i < this.npcs.length; i++) {
      var nn = this.npcs[i];
      if (nn.dead || nn.cash >= 0) continue;
      var interest = Math.round(-nn.cash * rate);
      if (interest <= 0) continue;
      nn.cash -= interest;
      this.pools.broker += interest;
      this.flows.fee += interest;
    }
    // 退休 / 破产 / 补位
    this._lifecycle();
  };

  World.prototype._lifecycle = function () {
    var i;
    // 退休：组合传给新人（继承），10% 现金回池
    for (i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      if (n.dead) continue;
      if (this.tick - n.born > n.life && n.archKey !== 'founder') {
        this._retire(n);
      }
    }
    // 补位
    var now = this.tick;
    for (i = this.spawnQueue.length - 1; i >= 0; i--) {
      if (this.spawnQueue[i].at <= now) {
        this._spawn();
        this.spawnQueue.splice(i, 1);
      }
    }
  };

  World.prototype._retire = function (n) {
    n.dead = true;
    var heir = this._makeNpc(n.archKey, 0, n.positions);
    this.npcs[this.npcs.indexOf(n)] = heir;
    heir.cash = Math.round(n.cash * 0.9);
    this.pools.household += n.cash - heir.cash;
    n.positions = new Map();
    this.retirements++;
  };

  World.prototype._makeNpc = function (archKey, cash, positions) {
    var id = this.npcs.length + this.retirements + this.bankruptcies + 1;
    var npc = new NPC(this, { id: id, arch: archKey, cash: cash });
    if (positions) {
      for (var it = positions.entries(), r = it.next(); !r.done; r = it.next()) {
        npc.positions.set(r.value[0], r.value[1]);
      }
    }
    if (archKey === 'whale' && this.rng() < 0.5) { npc.canShort = true; npc.maxShort = 0.02; }
    return npc;
  };

  World.prototype._spawn = function () {
    var budget = 20000000; // 20 万元
    if (this.pools.household < budget) { this.spawnQueue.push({ at: this.tick + 10 * PHASES }); return; }
    this.pools.household -= budget;
    var keys = ['value', 'growth', 'momentum', 'contrarian', 'noise', 'day', 'index', 'arb', 'quant', 'dca', 'panic'];
    var k = keys[Math.floor(this.rng() * keys.length)];
    var npc = this._makeNpc(k, budget, null);
    npc.born = this.tick;
    // 找一个已死的槽位替换，保持人口恒定
    var slot = -1;
    for (var i = 0; i < this.npcs.length; i++) { if (this.npcs[i].dead) { slot = i; break; } }
    if (slot >= 0) this.npcs[slot] = npc;
    else this.npcs.push(npc);
  };

  World.prototype._checkSolvency = function () {
    for (var i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      if (n.dead) continue;
      var eq = n.equity();
      // 爆仓出局：资不抵债，或加杠杆亏掉八成以上本金（等同于被市场清退）
      if (eq <= 0 || (n.marginMax && n.cash < 0 && eq < n.baseCash * 0.2)) { this._bankrupt(n); continue; }
      // 追保线：维持担保比例（净资产/持仓市值）低于 55% 就强平，券商一次清光
      if (n.marginMax && n.cash < 0) {
        var pv = n.posValue();
        if (pv > 0 && eq < pv * 0.55) this._marginCall(n);
      }
    }
  };

  // 强制平仓：真实卖单打进订单簿，价格自己砸下去（这是"连环爆仓"的传导机制）
  World.prototype._marginCall = function (n) {
    var arr = [];
    for (var it = n.positions.values(), r = it.next(); !r.done; r = it.next()) {
      var s = this.byId.get(r.value.id);
      if (s && r.value.qty > 0) arr.push({ s: s, p: r.value });
    }
    arr.sort(function (a, b) { return b.p.qty * b.s.price - a.p.qty * a.s.price; });
    if (this.day < 40) return;                      // 开局不制造爆仓新闻
    if (n.lastMcDay && this.day - n.lastMcDay < 45) return;
    n.lastMcDay = this.day;
    n.marginCalled = true;
    // 券商一次性清仓（不是慢慢卖）：这是"连环爆仓"的来源
    for (var i = 0; i < arr.length; i++) {
      var s2 = arr[i].s;
      var qty = arr[i].p.qty;
      if (qty < LOT) continue;
      var lim = Math.round(s2.price * 0.94);
      if (lim < 1) lim = 1;
      this.submitOrder({
        id: this.nextOrderId(), agent: n, stock: s2, side: 'sell',
        price: lim, remaining: qty, type: 'limit', t: this.tick, expire: true
      });
      if (this.rng() < 0.12) {
        this._news('融资盘触及平仓线，' + s2.zh + '遭遇强制卖出。', 'Margin call triggers forced selling in ' + s2.en + '.', 'margin', 2, s2.id);
      }
    }
  };

  World.prototype._bankrupt = function (n) {
    n.dead = true;
    // 强平：多头砸盘、空头回补，都真打进订单簿（允许打穿多档），而不是凭空消失
    var ids = [];
    for (var it = n.positions.keys(), r = it.next(); !r.done; r = it.next()) ids.push(r.value);
    for (var j = 0; j < ids.length; j++) {
      var p = n.positions.get(ids[j]);
      var s = this.byId.get(ids[j]);
      if (!s || !p || p.qty === 0) continue;
      this.submitOrder({
        id: this.nextOrderId(), agent: n, stock: s,
        side: p.qty > 0 ? 'sell' : 'buy',
        price: p.qty > 0 ? 1 : 200000000,
        remaining: Math.abs(p.qty), type: 'limit', t: this.tick, expire: true
      });
    }
    // 残余（簿面深度不足）由做市商按现价接走，保证股份与现金不凭空消失
    var left = [];
    for (var it2 = n.positions.keys(), r2 = it2.next(); !r2.done; r2 = it2.next()) left.push(r2.value);
    for (var k = 0; k < left.length; k++) {
      var pp = n.positions.get(left[k]);
      var s3 = this.byId.get(left[k]);
      if (!pp || pp.qty === 0 || !s3 || !s3.mm) continue;
      var px = s3.price > 0 ? s3.price : 1;
      var q = pp.qty;
      var cashOut = px * q;
      n.cash += cashOut;
      s3.mm.cash -= cashOut;
      this._addPos(s3.mm, s3, q, px);
      this._addPos(n, s3, -q, px);
    }
    // 欠款由券商承担（券商再向风控池冲销）
    if (n.cash < 0) {
      this.pools.broker += n.cash;
      this.flows.bad = (this.flows.bad || 0) + n.cash;
    } else if (n.cash > 0) {
      this.pools.household += n.cash;
    }
    n.positions = new Map();
    n.cash = 0;
    n.marginMax = 0;
    this.bankruptcies++;
    if (this.rng() < 0.35) {
      this._news('一名投资者爆仓出局，本金归零。', 'An investor has been wiped out.', 'bankruptcy', 2);
    }
    this.spawnQueue.push({ at: this.tick + (5 + Math.floor(this.rng() * 25)) * PHASES });
  };

  // ------ ranking / names
  // 控股数：手上持股 ≥51% 的公司家数
  World.prototype._controlCount = function (agent) {
    var c = 0, w = this;
    agent.positions.forEach(function (pos) {
      var s = w.byId.get(pos.id);
      if (s && !s.removed && pos.qty > 0 && pos.qty >= s.shares * 0.50) c++;
    });
    return c;
  };

  World.prototype._rank = function () {
    var arr = [];
    var i;
    for (i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      if (n.dead) continue;
      n._eq = n.equity();
      n._pnl = n._eq - (n.baseCash || 0);
      arr.push(n);
    }
    arr.sort(function (a, b) { return b._eq - a._eq; });
    this.topList = arr;
    var topN = Math.max(1, Math.round(this.npcs.length * 0.01));
    for (i = 0; i < topN && i < arr.length; i++) {
      if (!arr[i].name) this._nameNpc(arr[i]);
    }

    var p = this.player;
    if (p) {
      if (!p.name) { p.name = '你'; p.nameEn = 'You'; }
      if (p.baseCash === undefined) p.baseCash = p.cash;
      p._eq = p.equity();
      p._pnl = p._eq - p.baseCash;
      var rank = 1;
      for (i = 0; i < arr.length; i++) { if (arr[i]._eq > p._eq) rank++; }
      this.playerRank = rank;
    }

    // 四类榜单（含玩家；玩家即使进不了前 40 也补在末尾，方便对照）
    var all = arr.slice();
    if (p) all.push(p);
    var byEq = function (a, b) { return b._eq - a._eq; };
    var wealth = all.slice().sort(byEq).slice(0, 40);
    var profit = all.filter(function (x) { return x._pnl > 0; })
      .sort(function (a, b) { return b._pnl - a._pnl; }).slice(0, 40);
    var loss = all.filter(function (x) { return x._pnl < 0; })
      .sort(function (a, b) { return a._pnl - b._pnl; }).slice(0, 40);
    var control = [];
    for (i = 0; i < all.length; i++) {
      var cc = this._controlCount(all[i]);
      if (cc > 0) control.push({ agent: all[i], cnt: cc });
    }
    control.sort(function (a, b) { return b.cnt - a.cnt || b.agent._eq - a.agent._eq; });
    control = control.slice(0, 40);
    if (p) {
      if (wealth.indexOf(p) < 0) wealth.push(p);
      if (p._pnl > 0 && profit.indexOf(p) < 0) profit.push(p);
      if (p._pnl < 0 && loss.indexOf(p) < 0) loss.push(p);
      var hasC = false;
      for (i = 0; i < control.length; i++) if (control[i].agent === p) hasC = true;
      if (!hasC) {
        var pc = this._controlCount(p);
        if (pc > 0) control.push({ agent: p, cnt: pc });
      }
    }
    this.boards = {
      wealth: wealth, profit: profit, loss: loss, control: control
    };
  };

  World.prototype._nameNpc = function (n) {
    var name, guard = 0;
    do {
      var s, g, f, l, nameZh, nameEn;
      if (n.nameCulture === 'zh') {
        s = ZH_SURNAME[Math.floor(this.rng() * ZH_SURNAME.length)];
        g = ZH_GIVEN[Math.floor(this.rng() * ZH_GIVEN.length)];
        name = s + g;
        var gp = '';
        for (var gi = 0; gi < g.length; gi++) gp += (gi ? ' ' : '') + (PINYIN[g[gi]] || g[gi]);
        nameEn = (PINYIN[s] || s) + ' ' + gp;
        nameZh = name;
      } else {
        f = EN_FIRST[Math.floor(this.rng() * EN_FIRST.length)];
        l = EN_LAST[Math.floor(this.rng() * EN_LAST.length)];
        name = f + ' ' + l;
        nameZh = (TRANS_ZH[f] || f) + '·' + (TRANS_ZH[l] || l);
        nameEn = name;
      }
      guard++;
    } while (this.nameSet.has(name) && guard < 200);
    this.nameSet.add(name);
    n.name = name;
    n.nameZh = nameZh;
    n.nameEn = nameEn;
    n.named = true;
    this.namedCount++;
  };

  // ------ stats
  // 板块指数：各板块指数之和 == 大盘指数（value = 大盘 × 板块市值占比）
  // chg 仍按本板块自己的市值相对当日开盘算，这样看得到板块独立涨跌
  World.prototype._updateSectors = function () {
    if (!this.sectorIdx) this.sectorIdx = {};
    var caps = {}, counts = {}, total = 0;
    var i, k;
    for (i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (s.removed) continue;
      k = s.sector;
      var cap = s.price * (s.floatShares || s.shares);
      caps[k] = (caps[k] || 0) + cap;
      counts[k] = (counts[k] || 0) + 1;
      total += cap;
    }
    for (k in caps) {
      if (!this.sectorIdx[k]) this.sectorIdx[k] = { value: 0, chg: 0, history: [], day: -1 };
      // 口径变了（早期版本用原始市值当点位）就丢弃旧历史，否则走势图会断成两截
      if (this.sectorIdx[k].ver !== 2) { this.sectorIdx[k].ver = 2; this.sectorIdx[k].history = []; }
      var idx = this.sectorIdx[k];
      // 开盘时记下本板块当日基准市值；prevClose 存的是上一交易日最后一个点位
      if (idx.day !== this.day) { idx.day = this.day; idx.prevClose = idx.value || idx.openCap || 0; idx.openCap = caps[k]; }
      idx.value = total > 0 ? this.stats.index * caps[k] / total : 0;
      idx.share = total > 0 ? caps[k] / total : 0;
      // 涨跌幅一律相对「前一交易日收盘」（开盘首日退回当日开盘基准）
      idx.chg = idx.prevClose > 0 ? idx.value / idx.prevClose - 1
              : (idx.openCap > 0 ? caps[k] / idx.openCap - 1 : 0);
      idx.chgPrev = idx.chg;
      idx.count = counts[k];
      // 每个 tick 都记一个点，走势图才连得起来（1200 点 ≈ 50 个交易日）
      idx.history.push(idx.value);
      if (idx.history.length > 1200) idx.history.shift();
    }
  };

  World.prototype._updateStats = function (lite) {
    var cap = this._marketCap();
    this.stats.indexPrev = this.stats.index || (this.indexBase > 0 ? 3000 : 3000);
    this.stats.marketCap = cap;
    // 全市场现金要遍历所有账户，只在非 lite 时重算，其余时刻沿用缓存值
    if (!lite) {
      // 全量扫描在 22400 NPC 时占 tick 27.7%，改为每 8 tick 重算一次；日初/日末强制对齐
      if (!lite) {
        if (this.tick % 8 === 0 || this.phase === 0 || this.phase === 23 || !(this.stats.moneySupply > 0)) {
          var _prevM = this.stats.moneySupply || 0;
          var _nowM = Math.max(0, this._totalMoney());
          if (_prevM > 0) {
            var _dM = _nowM - _prevM;
            this.stats.moneyDrift = _dM;
            this.stats.moneyDriftAbs = Math.abs(_dM);
            this.stats.moneyDriftMax = Math.max(this.stats.moneyDriftMax || 0, Math.abs(_dM));
            this.stats.moneyDriftRate = _nowM > 0 ? Math.abs(_dM) / _nowM : 0;
            if (Math.abs(_dM) > 0) { this.cum = this.cum || {}; this.cum.unaccounted = (this.cum.unaccounted || 0) + Math.abs(_dM); }
          }
          this.stats.moneySupply = _nowM;
          this.moneySupply = _nowM;   // 两个计数器必须同步，否则 _mint/_burn 会从陈旧基数起算
        }
      }
    }
    this.stats.index = this.indexBase > 0 ? 3000 * this._floatCap() / this.indexBase : 3000;
    this.stats.stocks = this.stocks.length;
    this.stats.npcs = this.npcs.length;
    this.stats.named = this.namedCount;
    this.stats.bankruptcies = this.bankruptcies;
    this.stats.retirements = this.retirements;
    this.stats.top1 = Math.max(1, Math.round(this.npcs.length * 0.01));
    this.stats.riskOff = this.macro.riskOff;
    this.stats.rate = this.macro.rate;
    this.stats.playerRank = this.playerRank;
    this.stats.valuation = this.valuation;
    var to = 0, vol = 0;
    for (var q = 0; q < this.stocks.length; q++) { to += this.stocks[q].turnover; vol += this.stocks[q].volume; }
    this.stats.turnover = to;
    this.stats.volume = vol;
    this.stats.turnoverRate = cap > 0 ? to / cap : 0;
    this._updateValuation();
    this._updateSectors();
    if (this.tick % 5 === 0) {
      this.indexHistory.push(this.stats.index);
      if (this.indexHistory.length > 600) this.indexHistory.shift();
    }
  };

  World.prototype.playerEquity = function () {
    return this.player.equity();
  };

  // 某账户在某只票上「已经挂在卖盘、还没成交」的股数（A 股叫冻结数量）。
  // 卖出可卖量必须是「持仓 - 已挂卖单」，否则连续挂单会卖超，成交后持仓变负（v122 修）。
  World.prototype.lockedSell = function (agent, s) {
    var locked = 0;
    if (!agent || !s || !s.book || !s.book.asks) return 0;
    var levels = s.book.asks;
    for (var li = 0; li < levels.length; li++) {
      var orders = levels[li].orders;
      if (!orders) continue;
      for (var oi = 0; oi < orders.length; oi++) {
        var o = orders[oi];
        if (o && o.remaining > 0 && o.side === 'sell' && o.agent === agent) locked += o.remaining;
      }
    }
    return locked;
  };

  // ------ player orders
  World.prototype.playerOrder = function (stockId, side, priceCents, qty, type) {
    var s = this.byId.get(stockId);
    if (!s || qty <= 0) return null;
    var p = this.player;
    if (s.tradeGate(p, side)) return { gated: true, why: 'gate', need: s.minEquity };
    // 整手买卖，但"清仓"例外：持仓 67 股这种零股必须能一次卖掉
    if (side === 'buy') {
      qty = Math.floor(qty / LOT) * LOT;
      if (qty < LOT) return null;
      var cost = priceCents * qty;
      if (cost > p.cash) {
        qty = Math.floor(p.cash / priceCents / LOT) * LOT;
        if (qty < LOT) return null;
      }
    } else {
      var have = p.pos(s);
      // 可卖 = 持仓 - 已挂在卖盘的（冻结）。否则连续挂单会卖超，成交后变空头（v122）
      var locked = this.lockedSell(p, s);
      if (have > 0) {
        var avail = have - locked;
        if (avail <= 0) return { blocked: true, why: 'locked', avail: 0 };
        if (qty >= avail) qty = avail;        // 全仓卖出：允许零股
        else {
          qty = Math.floor(qty / LOT) * LOT;
          if (qty < LOT) return null;
        }
      } else {
        // 手上没有这只票还能卖 = 做空。需要市场允许做空，且要留足保证金。
        if (!this.allowShort) return { blocked: true, why: 'noshort' };
        var cap = Math.floor(s.shares * 0.02 / LOT) * LOT;
        var used = Math.max(0, -have) + locked;   // 已挂出的卖单也会变成空头，算进已用额度
        var room = Math.max(0, cap - used);
        qty = Math.min(Math.floor(qty / LOT) * LOT, room);
        if (qty < LOT) return { blocked: true, why: 'shortcap', room: room };
        // 至少 30% 的保证金，否则一律拒绝（避免玩家无限裸卖）
        var need = Math.round(qty * priceCents * 0.3);
        if (p.cash < need) return { blocked: true, why: 'margin', need: need };
      }
    }
    var o = {
      id: this.nextOrderId(), agent: p, stock: s, side: side,
      price: Math.round(priceCents), remaining: qty, type: type || 'limit',
      t: this.tick, expire: false, player: true
    };
    this.submitOrder(o);
    // 成交完的单子不留在委托列表里（挂在簿里的才留）
    if (o.remaining > 0 && type !== 'market') p.orders.push(o);
    return o;
  };

  World.prototype.cancelPlayerOrder = function (id) {
    var p = this.player;
    for (var i = 0; i < p.orders.length; i++) {
      if (p.orders[i].id === id) {
        p.orders[i].remaining = 0;
        p.orders.splice(i, 1);
        return true;
      }
    }
    return false;
  };

  // ---------------------------------------------------------------- holders
  // 谁拿着这家公司 5% 以上的股份。每 6 格（1 小时）重算一次，UI 上就是"实时变化"。
  var HOLDER_MIN_PCT = 0.05;
  // 按需计算某只股票的 5% 以上控股股东（界面打开"股东"页时才调）。
  // 全市场每 tick 重算代价太大：3000 个 NPC × 人均几十个持仓，一天要跑几百万次。
  // 某个账户持股 ≥51% 的公司清单（控股榜点进去看这个）
  World.prototype.controlledBy = function (agent) {
    var out = [];
    if (!agent || !agent.positions) return out;
    var it = agent.positions.keys();
    for (var r = it.next(); !r.done; r = it.next()) {
      var s = this.byId.get(r.value);
      if (!s || s.removed) continue;
      var p = agent.positions.get(r.value);
      if (!p || p.qty <= 0) continue;
      var pct = p.qty / s.shares;
      if (pct >= 0.50) out.push({ stock: s, qty: p.qty, pct: pct, value: p.qty * s.price });
    }
    out.sort(function (a, b) { return b.value - a.value; });
    return out;
  };

  World.prototype.holdersOf = function (s) {
    if (s._hTick === this.tick && s.majorHolders) return s.majorHolders;
    var arr = [], i;
    for (i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      if (n.dead) continue;
      var p = n.positions.get(s.id);
      if (p && p.qty > 0) arr.push({ agent: n, qty: p.qty });
    }
    // 玩家和所有基金（含 AI 基金）也要算进来，否则"我 70% 控股"根本不出现在股东名单里
    var pp = this.player && this.player.positions.get(s.id);
    if (pp && pp.qty > 0) arr.push({ agent: this.player, qty: pp.qty });
    for (i = 0; i < this.funds.length; i++) {
      var ff = this.funds[i];
      if (!ff || ff.state === 'closed') continue;
      var fp = ff.positions.get(s.id);
      if (fp && fp.qty > 0) arr.push({ agent: ff, qty: fp.qty });
    }
    arr.sort(function (a, b) { return b.qty - a.qty; });
    var out = [];
    for (i = 0; i < arr.length; i++) {
      var pct = arr[i].qty / s.shares;
      if (pct < HOLDER_MIN_PCT) break;
      out.push({ agent: arr[i].agent, qty: arr[i].qty, pct: pct });
    }
    s.majorHolders = out;
    s._hTick = this.tick;
    return out;
  };

  // ---------------------------------------------------------------- fund
  // 玩家可以在身家过 5000 万后成立一只基金：向 NPC 募集资金、按净值发行份额，
  // 基金自己作为一个交易主体进场买卖，每年收 0.5% 管理费；净值跌破 100 万强制清盘。
  // 外资大鳄：每年有概率出现，出现后 5 年内不再出现
  var SHARK_NAMES = [
    ['黑石国际资本', 'Blackstone Global Capital'],
    ['阿波罗环球资管', 'Apollo Global Asset'],
    ['凯雷远东基金', 'Carlyle Far East Fund'],
    ['桥水宏观策略', 'Bridgewater Macro'],
    ['贝莱德亚太', 'BlackRock Asia Pacific'],
    ['高盛另类投资', 'Goldman Alternatives'],
    ['摩根士丹利直投', 'Morgan Stanley Direct'],
    ['软银愿景二期', 'SoftBank Vision II']
  ];
  var SHARK_COOLDOWN = 250 * 5;
  var SHARK_PROFIT_X = 3;

  var FUND_MIN_EQUITY = 5000000000;   // 5000 万元
  var FUND_FEE = 0.005;
  var FUND_LIQUIDATE_AT = 100000000;  // 100 万元

  function Fund(world, opts) {
    opts = opts || {};
    this.world = world;
    this.id = 'FUND';
    this.isPlayer = false;
    this.isMM = false;
    this.isFund = true;
    this.name = opts.name || '玩家基金';
    this.manager = world.player;
    this.cash = 0;
    this.positions = new Map();
    this.realized = 0;
    this.units = 0;
    this.nav = 1;
    this.navHistory = [];
    this.navDays = [];
    this.reports = [];      // 每季投资总结
    this.auto = { dca: { on: false, amount: 0, every: 21 }, trim: { on: false, pct: 0, every: 21 } };
    this.holders = [];      // { agent, units }
    this.state = 'raising'; // raising | open | liquidating | closed
    this.target = opts.target || 3000000000;   // 3000 万元
    this.raiseEnd = world.day + (opts.days || 21);
    this.createdDay = world.day;
    this.feeRate = FUND_FEE;
    this.feePaid = 0;
    this.orders = [];
    this.log = [];
  }
  Fund.prototype.pos = NPC.prototype.pos;
  Fund.prototype.posValue = NPC.prototype.posValue;
  Fund.prototype.equity = NPC.prototype.equity;
  Fund.prototype.buyingPower = function () { return Math.max(0, this.cash); };

  Fund.prototype.holdersOf = function () { return this.holders; };

  World.prototype.foundFund = function (opts) {
    opts = opts || {};
    if (this.fund && this.fund.state !== 'closed') return { ok: false, why: 'exists' };
    if (this.player.equity() < FUND_MIN_EQUITY) return { ok: false, why: 'capital' };
    if (this.funds.length >= this.maxFunds) return { ok: false, why: 'limit' };
    this.fund = new Fund(this, opts);
    this.funds.push(this.fund);
    this._news('你发起成立了「' + this.fund.name + '」，开始向市场募集资金。',
      'You launched "' + this.fund.name + '" and started raising capital.', 'fund');
    return { ok: true, fund: this.fund };
  };

  // 募集期：每天收盘时 NPC 决定认购多少
  World.prototype._fundRaise = function () {
    var f = this.fund;
    if (!f || f.state !== 'raising') return;
    var totalIn = 0;
    for (var i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      if (n.dead || n.cash < 200000) continue;
      var p = 0.06 + (n.archKey === 'index' ? 0.10 : 0) + (n.archKey === 'whale' ? 0.08 : 0);
      if (this.rng() > p) continue;
      var amt = Math.round(n.cash * (0.02 + this.rng() * 0.06) / 100) * 100;
      if (amt < 100000 || amt > n.cash * 0.5) continue;
      n.cash -= amt;
      f.cash += amt;
      totalIn += amt;
      f._addHolder(n, amt / 100 / f.nav);
    }
    if (totalIn > 0) {
      f.units += totalIn / 100 / f.nav;
    }
    if (this.day >= f.raiseEnd) this._fundOpen();
  };

  Fund.prototype._addHolder = function (agent, units) {
    if (units <= 0) return;
    for (var i = 0; i < this.holders.length; i++) {
      if (this.holders[i].agent === agent) { this.holders[i].units += units; return; }
    }
    this.holders.push({ agent: agent, units: units });
  };

  World.prototype._fundOpen = function () {
    var f = this.fund;
    if (!f) return;
    if (f.units <= 0) {
      f.state = 'closed';
      this._news('「' + f.name + '」募集失败，没有投资者认购。', '"' + f.name + '" raised nothing and closed.', 'fund');
      return;
    }
    f.nav = (f.cash / 100) / f.units;
    f.state = 'open';
    this._news('「' + f.name + '」募集结束：' + (f.cash / 1e6).toFixed(0) + ' 万元，净值 ' + f.nav.toFixed(4) + '。',
      '"' + f.name + '" closed its raise: ' + (f.cash / 1e8).toFixed(1) + 'M yuan, NAV ' + f.nav.toFixed(4) + '.', 'fund');
  };

  // 每日：管理费、净值、清盘判断
  World.prototype._fundStep = function () {
    var f = this.fund;
    if (!f || f.state === 'closed') return;
    if (f.state === 'raising') { this._fundRaise(); return; }

    var eq = f.equity();
    if (f.units > 0) f.nav = (eq / 100) / f.units;
    f.navHistory.push(f.nav);
    if (f.navHistory.length > 400) f.navHistory.shift();

    // 管理费：年 0.5%，按日计提，直接从基金账户付给基金经理（玩家）
    if (f.state === 'open') {
      var fee = Math.floor(eq * f.feeRate / TICKS_PER_YEAR);
      if (fee > 0 && f.cash >= fee) {
        f.cash -= fee;
        f.manager.cash += fee;
        f.feePaid += fee;
      }
      if (eq < FUND_LIQUIDATE_AT) {
        f.state = 'liquidating';
        this._news('「' + f.name + '」净值跌破 $1.00M 清盘线，开始强制平仓。',
          '"' + f.name + '" fell below the 1M liquidation line; forced selling begins.', 'fund');
      }
    }

    if (f.state === 'liquidating') this._fundLiquidate();
  };

  World.prototype._fundLiquidate = function () {
    var f = this.fund, i, left = 0;
    // 先撤掉昨天没卖完的挂单，再按最新的价格重新砸一遍，避免重复挂单
    for (i = 0; i < f.orders.length; i++) f.orders[i].remaining = 0;
    f.orders = [];
    var it = f.positions.keys();
    for (var r = it.next(); !r.done; r = it.next()) {
      var st = this.byId.get(r.value);
      var p = f.positions.get(r.value);
      if (!st || !p || p.qty <= 0) continue;
      left += p.qty;
      var px = Math.max(1, Math.round(st.price * 0.90));
      this.submitOrder({
        id: this.nextOrderId(), agent: f, stock: st, side: 'sell',
        price: px, remaining: p.qty, type: 'limit', t: this.tick
      });
    }
    if (left > 0) return;   // 还没卖完，明天继续
    // 清仓完毕：把现金按份额退还给持有人
    var cash = f.cash;
    var totalUnits = f.units;
    if (totalUnits > 0) {
      for (i = 0; i < f.holders.length; i++) {
        var h = f.holders[i];
        var amt = Math.round(cash * (h.units / totalUnits));
        if (h.agent.cash !== undefined) h.agent.cash += amt;
      }
      f.cash = 0;
      f.nav = 0;
    }
    f.state = 'closed';
    f.holders = [];
    this._news('「' + f.name + '」完成清盘，资金已按份额退还持有人。',
      '"' + f.name + '" liquidated; proceeds returned to unit holders.', 'fund');
  };

  // ---------------------------------------------------------------- 基金（机构）
  // 场上可以同时存在多只基金：玩家一只（自己下单）+ 若干 AI 经理打理的机构基金。
  var FUND_STYLES = [
    { key: 'value', wVal: 0.85, wMom: -0.2, cash: 0.10 },
    { key: 'growth', wVal: 0.45, wMom: 0.55, cash: 0.08 },
    { key: 'momentum', wVal: 0.10, wMom: 0.90, cash: 0.12 },
    { key: 'balanced', wVal: 0.45, wMom: 0.45, cash: 0.15 }
  ];

  World.prototype._seedFunds = function () {
    var want = Math.min(this.maxFunds, 4);
    // v126：初始化时划给基金的那一份本金（在 _setup 里挂账）
    var pfc = Math.round(this._pendingFundCapital || 0);
    this._pendingFundCapital = 0;
    for (var k = 0; k < want; k++) {
      var st = FUND_STYLES[k % FUND_STYLES.length];
      var mgr = null;
      for (var i = 0; i < this.npcs.length; i++) {
        if (this.npcs[i].archKey === 'index' && !this.npcs[i].fundOf) { mgr = this.npcs[i]; break; }
      }
      var fnm = FUND_NAMES[(this.rng() * FUND_NAMES.length) | 0];
      var tag = st.key === 'value' ? ['价值', 'Value'] : st.key === 'growth' ? ['成长', 'Growth']
        : st.key === 'momentum' ? ['动量', 'Momentum'] : ['均衡', 'Balanced'];
      var f = new Fund(this, { name: fnm[0] + tag[0] + '基金' });
      f.nameEn = fnm[1] + ' ' + tag[1];
      f.id = 'FUND_AI' + k;
      f.isPlayer = false;
      f.manager = mgr || this.player;
      f.ai = true;
      f.style = st;
      f.state = 'open';
      f.createdDay = this.day;
      f.raiseEnd = this.day;
      // 从一批投资者手里募一笔钱（认购 → 基金现金，货币总量不变）
      var raised = 0, units = 0;
      for (var j = 0; j < this.npcs.length; j++) {
        var n = this.npcs[j];
        if (n.dead || n.cash < 2000000) continue;
        if (this.rng() > 0.06) continue;
        var amt = Math.round(n.cash * (0.03 + this.rng() * 0.07) / 100) * 100;
        if (amt < 100000) continue;
        n.cash -= amt;
        raised += amt;
        units += amt / 100;
        f._addHolder(n, amt / 100);
      }
      if (raised <= 0) continue;
      f.cash = raised;
      if (pfc > 0) { var pf = Math.round(pfc / want); f.cash += pf; pfc -= pf; }
      f.units = units;
      f.nav = 1;
      if (mgr) mgr.fundOf = f;
      this.funds.push(f);
      this._news('机构「' + f.name + '」成立，募集 ' + (raised / 1e6).toFixed(0) + ' 万元。',
        'Institutional fund "' + f.name + '" launched with ' + (raised / 1e8).toFixed(1) + 'M yuan.', 'fund');
    }
    // 还有没分完的（比如所有基金都没募到钱），全部塞给第一只基金，避免凭空消失
    if (pfc > 0 && this.funds.length) this.funds[0].cash = Math.round((this.funds[0].cash || 0) + pfc);
  };

  // AI 基金经理：按自己的风格挑票、调仓。每次只评估少量标的，性能可控。
  Fund.prototype.aiAct = function (world) {
    if (this.state !== 'open' || this.holderCount === 0) { /* 仍可交易 */ }
    if (this.state !== 'open') return;
    if (world.rng() > 0.07) return;
    var st = this.style || FUND_STYLES[0];
    var pick = null, best = -1e9;
    for (var k = 0; k < 8; k++) {
      var s = world.stocks[(world.rng() * world.stocks.length) | 0];
      if (!s || s.removed) continue;
      var fair = s.fairValue();
      var val = fair > 0 ? (fair - s.price) / fair : 0;
      var h = s.history;
      var mom = 0;
      if (h.length > 20) mom = (s.price - h[h.length - 20].c) / Math.max(1, h[h.length - 20].c);
      var sc = st.wVal * val * 6 + st.wMom * mom * 3 + s.sentiment * 0.05;
      if (sc > best) { best = sc; pick = s; }
    }
    if (!pick) return;
    var have = this.pos(pick);
    var eq = this.equity();
    if (eq <= 0) return;
    if (best > 0.05 && have * pick.price < eq * 0.18) {
      var budget = Math.min(this.cash * 0.35, eq * 0.06);
      var qty = Math.floor(budget / pick.price / LOT) * LOT;
      if (qty >= LOT && qty * pick.price <= this.cash) {
        this.submit(world, pick, 'buy', pick.price * 1.02, qty);
      }
    } else if (best < -0.02 && have > 0) {
      var q2 = Math.floor(have * 0.5 / LOT) * LOT;
      if (q2 >= LOT) this.submit(world, pick, 'sell', pick.price * 0.98, q2);
    }
  };

  Fund.prototype.submit = function (world, s, side, price, qty) {
    var o = {
      id: world.nextOrderId(), agent: this, stock: s, side: side,
      price: Math.round(price), remaining: qty, type: 'limit', t: world.tick, fund: true
    };
    world.submitOrder(o);
    if (o.remaining > 0) this.orders.push(o);
    return o;
  };

  // 每天收盘：所有基金结算净值、管理费、清盘判断（玩家基金额外走募集/清盘流程）
  World.prototype._fundStepAll = function () {
    for (var i = 0; i < this.funds.length; i++) {
      if (this.funds[i].isShark) continue;
      this._fundStepOne(this.funds[i]);
    }
    if (this.fund && this.funds.indexOf(this.fund) < 0) this._fundStepOne(this.fund);
    if (this._fundAutoStep) this._fundAutoStep();
  };

  World.prototype._fundStepOne = function (f) {
    if (!f || f.state === 'closed') return;
    if (f.state === 'raising') { this._fundRaise(); return; }

    var eq = f.equity();
    if (f.units > 0) f.nav = (eq / 100) / f.units;
    f.navHistory.push(f.nav);
    f.navDays.push(this.day);
    if (f.navHistory.length > 400) { f.navHistory.shift(); f.navDays.shift(); }

    if (f.state === 'open') {
      // 管理费：年 0.5%，按日计提，付给基金经理（玩家基金 → 玩家本人）
      var fee = Math.floor(eq * f.feeRate / TICKS_PER_YEAR);
      if (fee > 0 && f.cash >= fee) {
        f.cash -= fee;
        if (f.manager && f.manager.cash !== undefined) f.manager.cash += fee;
        else this.pools.household += fee;
        f.feePaid += fee;
      }
      if (eq < FUND_LIQUIDATE_AT) {
        f.state = 'liquidating';
        this._news('「' + f.name + '」净值跌破 $1.00M 清盘线，开始强制平仓。',
          '"' + f.name + '" fell below the 1M liquidation line; forced selling begins.', 'fund');
      }
    }
    if (f.state === 'liquidating') this._fundLiquidateOne(f);
    if (f.state === 'open' && this.day % 62 === 0) this._fundReport(f);
  };

  // 每季投资总结：写了什么、赚在哪、犯的错
  World.prototype._fundReport = function (f) {
    var i, h = f.navHistory;
    var prev = h.length > 62 ? h[h.length - 62] : (h[0] || f.nav);
    var ret = prev > 0 ? f.nav / prev - 1 : 0;
    var aum = f.equity();
    var cashPct = aum > 0 ? f.cash / aum : 0;
    var tops = [];
    var it = f.positions.keys();
    for (var r = it.next(); !r.done; r = it.next()) {
      var st = this.byId.get(r.value), p = f.positions.get(r.value);
      if (!st || !p || p.qty <= 0) continue;
      tops.push({ s: st, v: p.qty * st.price });
    }
    tops.sort(function (a, b) { return b.v - a.v; });
    var topLine = '', topLineEn = '';
    if (tops.length) {
      var t1 = tops[0];
      var mv = t1.v;
      var w = aum > 0 ? mv / aum : 0;
      topLine = '第一重仓是' + t1.s.zh + '（占 ' + (w * 100).toFixed(1) + '%）';
      topLineEn = 'Top holding ' + t1.s.en + ' (' + (w * 100).toFixed(1) + '% of AUM)';
    }
    var stance, stanceEn;
    if (ret > 0.08) { stance = '这季度跑赢了大盘，仓位打得比较满'; stanceEn = 'A strong quarter; the fund stayed fully invested'; }
    else if (ret > 0) { stance = '这季度小幅盈利，主要靠持仓的估值修复'; stanceEn = 'A modest gain, mostly from valuation repair'; }
    else if (ret > -0.08) { stance = '这季度小幅回撤，主要是市场风格切换'; stanceEn = 'A small drawdown as the style rotated'; }
    else { stance = '这季度回撤偏大，判断上出错了'; stanceEn = 'A painful drawdown; the call was wrong'; }

    var zh = '「' + f.name + '」季度报告：净值 ' + f.nav.toFixed(4) + '，' +
      (ret >= 0 ? '涨' : '跌') + Math.abs(ret * 100).toFixed(2) + '%。' +
      (topLine ? topLine + '。' : '') + stance + '。现金占比 ' + (cashPct * 100).toFixed(1) + '%。';
    var en = '"' + f.name + '" quarterly: NAV ' + f.nav.toFixed(4) + ', ' +
      (ret >= 0 ? 'up ' : 'down ') + Math.abs(ret * 100).toFixed(2) + '%. ' +
      (topLineEn ? topLineEn + '. ' : '') + stanceEn + '. Cash ' + (cashPct * 100).toFixed(1) + '%.';

    f.reports.push({ day: this.day, nav: f.nav, ret: ret, aum: aum, cashPct: cashPct, zh: zh, en: en, top: tops.length ? tops[0].s.zh : '' });
    if (f.reports.length > 40) f.reports.shift();
    this._news(zh, en, 'fundreport', 2, null);
  };

  // 玩家的定投 / 定减
  // 外资大鳄：拉高 → 吸引跟风 → 做空 → 跑路
  World.prototype._spawnShark = function () {
    if (this.shark) return null;
    var nm = SHARK_NAMES[Math.floor(this.rng() * SHARK_NAMES.length)];
    var cap = Math.round(this._totalMoney() * 0.05);
    var src = this.pools.foreign;
    var take = Math.min(cap, Math.max(0, src));
    this.pools.foreign -= take;
    var rest = cap - take;
    if (rest > 0) { this.pools.household = Math.max(0, this.pools.household - rest); }
    var f = new Fund(this, { name: nm[0], target: cap, days: 0 });
    f.id = 'SHARK' + (this.sharkSeq = (this.sharkSeq || 0) + 1);
    f.nameEn = nm[1];
    f.isShark = true;
    f.ai = false;
    f.state = 'open';
    f.units = cap / 100;         // 让 nav = equity/units/100 直接可用
    f.nav = 1;
    f.cash = cap;
    f.initial = cap;
    f.capitalIn = take + rest;
    f.day0 = this.day;
    f.phase = 'pump';
    f.refinanced = false;
    f.targets = [];
    this.shark = f;
    try { this._sharkPost(f); } catch (e) { }
    this.funds.push(f);
    this._news('据报道，' + nm[0] + '宣布参与我国股市投资，长期看好，引起国外投资者跟随。',
      'Reportedly, ' + nm[1] + ' announced a long-term position in the domestic market, drawing followers abroad.',
      'crisis', 1, null);
    return f;
  };

  World.prototype._sharkPick = function () {
    var arr = [];
    for (var i = 0; i < this.stocks.length; i++) {
      var st = this.stocks[i];
      if (st.removed || st.co) continue;
      arr.push({ s: st, cap: st.price * (st.floatShares || st.shares) });
    }
    arr.sort(function (a, b) { return b.cap - a.cap; });
    return arr.slice(0, 5).map(function (x) { return x.s; });
  };

  World.prototype._sharkStep = function () {
    var sh = this.shark;
    if (!sh) return;
    if (sh.state === 'closed') { return; }
    var age = this.day - sh.day0;
    if (sh.phase === 'pump' && age >= 35) sh.phase = 'lure';
    if (sh.phase === 'lure' && age >= 60) {
      sh.phase = 'short';
      sh.targets = this._sharkPick();
      for (var si = 0; si < sh.targets.length; si++) {
        if (sh.targets[si]) sh.targets[si].sentiment = clamp(sh.targets[si].sentiment - 0.6, -2.5, 2.5);
      }
      this._news(' 有交易员注意到，前期大幅流入的资金开始反向操作。',
        ' Traders notice the money that flowed in is now flowing the other way.', 'crisis', 2, null);
    }
    if (sh.phase === 'short' && age >= 95) sh.phase = 'exit';
    if (sh.phase === 'exit') { this._sharkExitDay(sh); return; }

    var budget, i;
    if (sh.phase === 'pump') {
      if (!sh.targets.length) sh.targets = this._sharkPick();
      budget = Math.round(sh.cash * 0.04);
      if (budget > 1000000) {
        var per = Math.floor(budget / Math.max(1, sh.targets.length));
        for (i = 0; i < sh.targets.length; i++) {
          var t = sh.targets[i];
          if (!t || t.removed) continue;
          var ask = t.book.bestAsk() || t.price;
          var qty = Math.floor(per / Math.max(1, ask) / 100) * 100;
          if (qty < 100) continue;
          sh.submit(this, t, 'buy', Math.round(ask * 1.03), qty);
        }
      }
      // 拉高期持续造势：情绪抬升会直接推高做市商的公允价
      for (i = 0; i < sh.targets.length; i++) {
        var tp = sh.targets[i];
        if (tp && !tp.removed) tp.sentiment = clamp(tp.sentiment + 0.09, -2.5, 2.5);
      }
    } else if (sh.phase === 'lure') {
      if (sh.cash > sh.initial * 0.25 && this.rng() < 0.4) {
        var t3 = sh.targets[Math.floor(this.rng() * sh.targets.length)];
        if (t3 && !t3.removed) {
          var ask3 = t3.book.bestAsk() || t3.price;
          var q3 = Math.floor(sh.cash * 0.02 / Math.max(1, ask3) / 100) * 100;
          if (q3 >= 100) sh.submit(this, t3, 'buy', Math.round(ask3 * 1.02), q3);
        }
      }
    } else if (sh.phase === 'short') {
      // 先清货，再反手做空
      var sold = 0;
      var it = sh.positions.keys();
      for (var r = it.next(); !r.done; r = it.next()) {
        var st2 = this.byId.get(r.value), p2 = sh.positions.get(r.value);
        if (!st2 || !p2 || p2.qty <= 0) continue;
        var bid2 = st2.book.bestBid() || st2.price;
        var q5 = Math.max(100, Math.floor(p2.qty * 0.25 / 100) * 100);
        if (q5 > p2.qty) q5 = p2.qty;
        sh.submit(this, st2, 'sell', Math.round(bid2 * 0.98), q5);
        sold++;
      }
      if (!sold && sh.cash > sh.initial * 0.02) {
        if (!sh.targets.length) sh.targets = this._sharkPick();
        var t4 = sh.targets[Math.floor(this.rng() * sh.targets.length)];
        if (t4 && !t4.removed) {
          var bid4 = t4.book.bestBid() || t4.price;
          var q4 = Math.floor(sh.cash * 0.06 / Math.max(1, bid4) / 100) * 100;
          if (q4 >= 100) sh.submit(this, t4, 'sell', Math.round(bid4 * 0.96), q4);
        }
      }
    }

    // 净值记录（给基金面板画曲线）
    sh.nav = sh.equity() / 100 / Math.max(1, sh.units);
    sh.navHistory.push(sh.nav); sh.navDays.push(this.day);
    if (sh.navHistory.length > 400) { sh.navHistory.shift(); sh.navDays.shift(); }

    // 退出判定：赚够 3 倍，或弹药打光
    var eq = sh.equity();
    if (eq >= sh.initial * SHARK_PROFIT_X) {
      this._news('「' + sh.name + '」在本轮操作中获利超过三倍，开始离场。',
        '"' + (sh.nameEn || sh.name) + '" books a 3x gain and starts heading for the exit.', 'crisis', 1, null);
      sh.phase = 'exit';
    } else if (sh.cash < sh.initial * 0.05) {
      if (!sh.refinanced) {
        var add = Math.round(sh.initial * 0.5);
        var src2 = Math.min(add, Math.max(0, this.pools.foreign));
        this.pools.foreign -= src2;
        var left = add - src2;
        if (left > 0) this.pools.household = Math.max(0, this.pools.household - left);
        sh.cash += add;
        sh.refinanced = true;
        this._news('「' + sh.name + '」追加 50% 资金，继续做空。',
          '"' + (sh.nameEn || sh.name) + '" raises another 50% and keeps shorting.', 'crisis', 1, null);
        sh.phase = 'short';
      } else {
        sh.phase = 'exit';
      }
    }
  };

  World.prototype._sharkExitDay = function (sh) {
    var held = 0;
    var it = sh.positions.keys();
    for (var r = it.next(); !r.done; r = it.next()) {
      var st = this.byId.get(r.value), p = sh.positions.get(r.value);
      if (!st || !p || p.qty <= 0) continue;
      held += p.qty * st.price;
      var bid = st.book.bestBid() || st.price;
      var q6 = Math.max(100, Math.floor(p.qty * 0.35 / 100) * 100);
      if (q6 > p.qty) q6 = p.qty;
      sh.submit(this, st, 'sell', Math.round(bid * 0.96), q6);
    }
    if (held > sh.initial * 0.02) return;
    // 收工：撤掉还没成交的挂单
    for (var oi = 0; oi < sh.orders.length; oi++) sh.orders[oi].remaining = 0;
    sh.orders = [];
    // 钱回到境外池子（离开这个市场）
    var cash = Math.max(0, sh.cash);
    this.pools.foreign += cash;
    sh.cash = 0;
    sh.state = 'closed';
    this._news('「' + sh.name + '」结束投资安排，资金撤离。',
      '"' + (sh.nameEn || sh.name) + '" closes its position and pulls the money out.', 'crisis', 1, null);
    var idx = this.funds.indexOf(sh);
    if (idx >= 0) this.funds.splice(idx, 1);
    this.shark = null;
    this.sharkNextDay = this.day + SHARK_COOLDOWN;
  };

  World.prototype._sharkTick = function () {
    if (!this.shark && this.day >= (this.sharkNextDay || 0)) {
      // 每年一次机会
      if (this.day % 250 === 0 && this.rng() < 0.45) this._spawnShark();
    }
    if (this.shark) this._sharkStep();
  };

  World.prototype.setFundAuto = function (fundId, kind, cfg) {
    var f = this.fundById(fundId);
    if (!f) return { ok: false, why: 'nofund' };
    if (!this.fundAuto) this.fundAuto = { fundId: fundId, lastDca: 0, lastTrim: 0, dca: null, trim: null };
    this.fundAuto.fundId = fundId;
    cfg = cfg || {};
    if (kind === 'dca') this.fundAuto.dca = { on: !!cfg.on, amount: Math.max(0, Math.round(cfg.amount || 0)), every: Math.max(1, Math.round(cfg.every || 21)) };
    else if (kind === 'trim') this.fundAuto.trim = { on: !!cfg.on, pct: Math.min(0.9, Math.max(0, cfg.pct || 0)), every: Math.max(1, Math.round(cfg.every || 21)) };
    return { ok: true };
  };

  World.prototype._fundAutoStep = function () {
    var a = this.fundAuto;
    if (!a || !a.fundId) return;
    var f = this.fundById(a.fundId);
    if (!f || f.state !== 'open') return;
    var d = this.day;
    if (a.dca && a.dca.on && d - (a.lastDca || 0) >= a.dca.every) {
      var amt = Math.min(a.dca.amount, Math.floor(this.player.cash));
      if (amt >= 10000) {
        var r1 = this.investInFund(f.id, amt);
        if (r1 && r1.ok) a.lastDca = d;
      }
    }
    if (a.trim && a.trim.on && d - (a.lastTrim || 0) >= a.trim.every) {
      var mine = f.myUnits(this.player);
      var un = Math.floor(mine * a.trim.pct);
      if (un > 0) {
        var r2 = this.redeemFund(f.id, un);
        if (r2 && r2.ok) a.lastTrim = d;
      }
    }
  };

  World.prototype._fundLiquidateOne = function (f) {
    var i, left = 0;
    for (i = 0; i < f.orders.length; i++) f.orders[i].remaining = 0;
    f.orders = [];
    var it = f.positions.keys();
    for (var r = it.next(); !r.done; r = it.next()) {
      var st = this.byId.get(r.value);
      var p = f.positions.get(r.value);
      if (!st || !p || p.qty <= 0) continue;
      left += p.qty;
      var px = Math.max(1, Math.round(st.price * 0.90));
      this.submitOrder({
        id: this.nextOrderId(), agent: f, stock: st, side: 'sell',
        price: px, remaining: p.qty, type: 'limit', t: this.tick
      });
    }
    if (left > 0) return;
    var cash = f.cash, totalUnits = f.units;
    if (totalUnits > 0) {
      for (i = 0; i < f.holders.length; i++) {
        var h = f.holders[i];
        var amt = Math.round(cash * (h.units / totalUnits));
        if (h.agent && h.agent.cash !== undefined) h.agent.cash += amt;
      }
      f.cash = 0;
      f.nav = 0;
    }
    f.state = 'closed';
    f.holders = [];
    this._news('「' + f.name + '」完成清盘，资金已按份额退还持有人。',
      '"' + f.name + '" liquidated; proceeds returned to unit holders.', 'fund');
  };

  // 玩家用基金账户下单
  World.prototype.fundOrder = function (stockId, side, priceCents, qty, type) {
    var f = this.fund;
    if (!f || f.state !== 'open') return null;
    var s = this.byId.get(stockId);
    if (!s) return null;
    qty = Math.floor(qty / LOT) * LOT;
    if (qty <= 0) return null;
    if (side === 'sell') {
      var have = f.pos(s);
      if (qty > have) qty = Math.floor(have / LOT) * LOT;
      if (qty < LOT) return null;
    }
    var o = {
      id: this.nextOrderId(), agent: f, stock: s, side: side,
      price: Math.round(priceCents), remaining: qty, type: type || 'limit',
      t: this.tick, expire: false, fund: true
    };
    this.submitOrder(o);
    if (o.remaining > 0 && type !== 'market') f.orders.push(o);
    return o;
  };

  World.prototype.fundById = function (id) {
    for (var i = 0; i < this.funds.length; i++) if (this.funds[i].id === id) return this.funds[i];
    if (this.fund && this.fund.id === id) return this.fund;
    return null;
  };

  Fund.prototype.navNow = function () {
    if (this.state === 'raising') return 1;
    return this.units > 0 ? (this.equity() / 100) / this.units : 1;
  };

  Fund.prototype.myUnits = function (agent) {
    for (var i = 0; i < this.holders.length; i++) {
      if (this.holders[i].agent === agent) return this.holders[i].units;
    }
    return 0;
  };

  // 玩家申购任意一只基金：钱进基金、按当前净值换份额
  World.prototype.investInFund = function (id, amount) {
    var f = this.fundById(id);
    if (f && f.isShark) return { ok: false, why: 'closed' };
    if (!f) return { ok: false, why: 'none' };
    if (f.state !== 'open' && f.state !== 'raising') return { ok: false, why: 'state' };
    amount = Math.round(amount);
    if (amount <= 0) return { ok: false, why: 'amount' };
    if (this.player.cash < amount) return { ok: false, why: 'cash' };
    var nav = f.navNow();
    var units = amount / 100 / nav;
    this.player.cash -= amount;
    f.cash += amount;
    f.units += units;
    f._addHolder(this.player, units);
    return { ok: true, nav: nav, units: units };
  };

  // 赎回：按当前净值把份额卖回给基金，钱从基金现金里出（不够就按能付的比例）
  World.prototype.redeemFund = function (id, units) {
    var f = this.fundById(id);
    if (!f) return { ok: false, why: 'none' };
    if (f.state !== 'open') return { ok: false, why: 'state' };
    var owned = f.myUnits(this.player);
    units = Math.min(units, owned);
    if (units <= 0) return { ok: false, why: 'amount' };
    var nav = f.navNow();
    var money = Math.round(units * nav * 100);
    if (money > f.cash) return { ok: false, why: 'cash' };
    f.cash -= money;
    this.player.cash += money;
    f.units -= units;
    for (var i = 0; i < f.holders.length; i++) {
      if (f.holders[i].agent === this.player) {
        f.holders[i].units -= units;
        if (f.holders[i].units <= 0) f.holders.splice(i, 1);
        break;
      }
    }
    return { ok: true, nav: nav, money: money, units: units };
  };

  World.prototype.fundInvest = function (amount) {
    var f = this.fund;
    if (!f || f.state !== 'raising') return false;
    amount = Math.round(amount);
    if (amount <= 0 || this.player.cash < amount) return false;
    this.player.cash -= amount;
    f.cash += amount;
    f.units += amount / 100 / f.nav;
    f._addHolder(this.player, amount / 100 / f.nav);
    return true;
  };

  // ---------------------------------------------------------------- 玩家控股的公司
  // 资产达到 1 亿元（机构除外）就可以自己成立一家公司并把它推上市。
  // 公司是一个独立的经营主体：研发、招聘、建部门、竞标订单、开子公司，
  // 都会改变它的季度利润，进而改变 EPS、股价和分红。
  var EDU_NAMES = [['大专', 'College'], ['本科', 'Bachelor'], ['硕士', 'Master'], ['博士', 'PhD']];

  // 七美德 + 七宗罪：每条都给一点能力，代价各不相同
  var TRAITS = {
    // —— 七美德
    chastity:   { zh: '贞洁', en: 'Chastity',   abil: 0.10, salaryMul: 1.00, quit: 0.6,  scandal: 0.2, virtue: 1 },
    temperance: { zh: '节制', en: 'Temperance', abil: 0.06, salaryMul: 0.90, quit: 0.8,  scandal: 0.4, virtue: 1 },
    charity:    { zh: '慷慨', en: 'Charity',    abil: 0.04, salaryMul: 1.00, quit: 0.5,  scandal: 0.4, virtue: 1 },
    diligence:  { zh: '勤勉', en: 'Diligence',  abil: 0.18, salaryMul: 1.00, quit: 0.7,  scandal: 0.4, virtue: 1 },
    patience:   { zh: '忍耐', en: 'Patience',   abil: 0.08, salaryMul: 0.95, quit: 0.4,  scandal: 0.3, virtue: 1 },
    kindness:   { zh: '善良', en: 'Kindness',   abil: 0.03, salaryMul: 1.00, quit: 0.3,  scandal: 0.3, virtue: 1 },
    humility:   { zh: '谦逊', en: 'Humility',   abil: 0.02, salaryMul: 0.85, quit: 0.5,  scandal: 0.3, virtue: 1 },
    // —— 七宗罪
    lust:       { zh: '色欲', en: 'Lust',       abil: 0.05, salaryMul: 1.05, quit: 1.0,  scandal: 2.6 },
    gluttony:   { zh: '贪食', en: 'Gluttony',   abil: -0.04, salaryMul: 1.10, quit: 1.0, scandal: 1.2 },
    greed:      { zh: '贪婪', en: 'Greed',      abil: 0.20, salaryMul: 1.15, quit: 1.2,  scandal: 1.6, skim: 0.02 },
    sloth:      { zh: '懒惰', en: 'Sloth',      abil: -0.25, salaryMul: 0.80, quit: 0.9,  scandal: 0.6 },
    wrath:      { zh: '暴怒', en: 'Wrath',      abil: 0.16, salaryMul: 1.00, quit: 1.3,  scandal: 1.8 },
    envy:       { zh: '嫉妒', en: 'Envy',       abil: 0.12, salaryMul: 1.00, quit: 1.8,  scandal: 1.0 },
    pride:      { zh: '傲慢', en: 'Pride',      abil: 0.15, salaryMul: 1.30, quit: 1.4,  scandal: 1.0 }
  };
  var TRAIT_KEYS = Object.keys(TRAITS);

  // 职位树：tier1 CEO → tier2 总监 → tier3 经理 → tier4 组长
  // w = 能力权重，最高一级也只有 5%，避免一个超人撑起整家公司
  var ROLE_TREE = [
    { id: 'ceo',       parent: null,       tier: 1, dept: 'corp',  w: 0.05, zh: '首席执行官',     en: 'CEO',              salary: 3.2 },
    { id: 'cfo',       parent: 'ceo',      tier: 2, dept: 'fin',   w: 0.04, zh: '首席财务官',     en: 'CFO',              salary: 2.0 },
    { id: 'hr',        parent: 'ceo',      tier: 2, dept: 'hr',    w: 0.03, zh: '首席人力资源官', en: 'CHO',              salary: 1.6 },
    { id: 'rd',        parent: 'ceo',      tier: 2, dept: 'rd',    w: 0.04, zh: '首席技术官',     en: 'CTO',              salary: 2.0 },
    { id: 'sales',     parent: 'ceo',      tier: 2, dept: 'sales', w: 0.04, zh: '首席营销官',     en: 'CMO',              salary: 2.0 },
    { id: 'prod',      parent: 'ceo',      tier: 2, dept: 'prod',  w: 0.04, zh: '首席运营官',     en: 'COO',              salary: 2.0 },

    { id: 'fin_acc',   parent: 'cfo',      tier: 3, dept: 'fin',   w: 0.02, zh: '会计经理',   en: 'Accounting Mgr',   salary: 1.2 },
    { id: 'hr_rec',    parent: 'hr',       tier: 3, dept: 'hr',    w: 0.02, zh: '招聘经理',   en: 'Recruiting Mgr',   salary: 1.2 },
    { id: 'rd_tech',   parent: 'rd',       tier: 3, dept: 'rd',    w: 0.02, zh: '技术经理',   en: 'Tech Mgr',         salary: 1.3 },
    { id: 'rd_pm',     parent: 'rd',       tier: 3, dept: 'rd',    w: 0.02, zh: '产品经理',   en: 'Product Mgr',      salary: 1.3 },
    { id: 'sales_rep', parent: 'sales',    tier: 3, dept: 'sales', w: 0.02, zh: '销售经理',   en: 'Sales Mgr',        salary: 1.3 },
    { id: 'sales_brand', parent: 'sales',  tier: 3, dept: 'sales', w: 0.02, zh: '品牌经理',   en: 'Brand Mgr',        salary: 1.2 },
    { id: 'prod_line', parent: 'prod',     tier: 3, dept: 'prod',  w: 0.02, zh: '车间经理',   en: 'Workshop Mgr',     salary: 1.2 },
    { id: 'prod_qc',   parent: 'prod',     tier: 3, dept: 'prod',  w: 0.02, zh: '品控经理',   en: 'QC Mgr',           salary: 1.2 },

    { id: 'lead_rd',   parent: 'rd_tech',  tier: 4, dept: 'rd',    w: 0.01, zh: '研发组长',   en: 'R&D Lead',         salary: 0.8 },
    { id: 'lead_sales',parent: 'sales_rep',tier: 4, dept: 'sales', w: 0.01, zh: '销售组长',   en: 'Sales Lead',       salary: 0.8 },
    { id: 'lead_prod', parent: 'prod_line',tier: 4, dept: 'prod',  w: 0.01, zh: '生产组长',   en: 'Line Lead',        salary: 0.8 }
  ];
  var ROLE_DEF = {};
  for (var _r = 0; _r < ROLE_TREE.length; _r++) ROLE_DEF[ROLE_TREE[_r].id] = ROLE_TREE[_r];
  // 三级及以下岗位要先有对应部门才能任命（财务/人事归到 corp 类部门）
  ROLE_TREE.forEach(function (r) {
    if (r.tier >= 3) r.needDept = (r.dept === 'fin' || r.dept === 'hr') ? 'corp' : r.dept;
  });
  var ROLES = ROLE_TREE.map(function (x) { return x.id; });
  var ROLE_ZH = {}, ROLE_EN = {};
  ROLE_TREE.forEach(function (x) { ROLE_ZH[x.id] = x.zh; ROLE_EN[x.id] = x.en; });

  // 某部门（含子职位）的管理加成之和
  Company.prototype.deptBoost = function (dept) {
    var v = 1, i;
    for (i = 0; i < ROLE_TREE.length; i++) {
      var r = ROLE_TREE[i];
      if (r.dept !== dept) continue;
      v *= this.managerFactor(r.id);
    }
    // 经理/组长随部门多开，一部门一岗，逐个连乘
    for (i = 0; i < this.managers.length; i++) {
      var m = this.managers[i];
      var rd = ROLE_DEF[m.role];
      if (!rd || rd.dept !== dept) continue;
      var a = Math.max(0.2, Math.min(2, m.person.abil));
      v *= 1 + (a - 1) * rd.w;
    }
    return v;
  };

  // 部门类型：每一种都解锁不同的能力，而不是笼统的"加成"
  var DEPT_TYPES = {
    rd:      { zh: '研发部',     en: 'R&D',          group: 'rd',    quality: 0.10, cost: 0,    unlock: ['rd_tech'],            desc: '做产品与技术迭代，长期抬产品力' },
    rd2:     { zh: '研发二部',   en: 'R&D II',       group: 'rd',    quality: 0.08, cost: 0,    unlock: ['lead_rd'],            desc: '并行开新项目，产品力叠得更快' },
    lab:     { zh: '实验室中心', en: 'Lab',          group: 'rd',    quality: 0.12, cost: 80000000, unlock: [],                 desc: '做验证与测试，显著降低研发失败率' },
    process: { zh: '工艺技术部', en: 'Process Eng.', group: 'prod',  prod: 0.06,    cost: 0,    unlock: ['prod_line'],          desc: '改良制程，单位成本更低' },
    prod:    { zh: '生产部',     en: 'Production',   group: 'prod',  prod: 0.10,    cost: 0,    unlock: ['prod_qc'],            desc: '负责产能与交期' },
    equip:   { zh: '设备部',     en: 'Equipment',    group: 'prod',  prod: 0.08,    cost: 60000000, unlock: [],                 desc: '维护产线，减少停机损失' },
    qc:      { zh: '质检部',     en: 'Quality',      group: 'prod',  prod: 0.05,    cost: 0,    unlock: [],                     desc: '控制良率，降低召回风险' },
    it:      { zh: 'IT 部',      en: 'IT',           group: 'corp',  quality: 0.03, prod: 0.03, cost: 0, unlock: ['rd_pm'],        desc: '办公与数据系统，各部门效率小幅提升' },
    std:     { zh: '标准化部',   en: 'Standards',    group: 'corp',  quality: 0.02, cost: 0,    unlock: [],                     desc: '流程标准化，压降管理费用' },
    sales:   { zh: '市场部',     en: 'Marketing',    group: 'sales', sales: 0.10,   cost: 0,    unlock: ['sales_brand'],        desc: '品牌与渠道，直接带动订单' },
    project: { zh: '项目部',     en: 'Projects',     group: 'sales', sales: 0.06,   cost: 0,    unlock: [],                     desc: '专门投标与交付大单，提高中标率' },
    cs:      { zh: '客服部',     en: 'Customer Svc', group: 'sales', sales: 0.04,   cost: 0,    unlock: ['sales_rep'],          desc: '维系老客户，降低客户流失' },
    hr:      { zh: '人力资源部', en: 'HR',           group: 'corp',  quality: 0.02, cost: 0,    unlock: ['hr_rec'],             desc: '招聘与培训，降低核心人员流失' },
    fin:     { zh: '财务部',     en: 'Finance',      group: 'corp',  quality: 0.02, cost: 0,    unlock: ['fin_acc'],            desc: '核算与资金调度，降低融资成本' }
  };
  var DEPT_KEYS = Object.keys(DEPT_TYPES);

  var TAX_RATE = 0.25;
  var HALF_DAYS = 124;   // 半年报周期（交易日）
  var MGMT_TOOLS = [
    { key: 'pullrev',  zh: '提前确认收入',   en: 'Pull revenue forward',    rev: 0.18, prof: 0.30, risk: 0.10, note: '把下季度订单提前开票' },
    { key: 'delaybad', zh: '延后计提坏账',   en: 'Delay bad-debt provision', rev: 0.00, prof: 0.12, risk: 0.08, note: '应收账款不计提减值' },
    { key: 'capsrnd',  zh: '研发支出资本化', en: 'Capitalise R&D',           rev: 0.00, prof: 0.15, risk: 0.06, note: '把费用挂成资产慢慢摊' },
    { key: 'oneshot',  zh: '出售资产充利润', en: 'One-off asset sale',       rev: 0.05, prof: 0.22, risk: 0.05, note: '卖楼卖地，明年就没有了' },
    { key: 'related',  zh: '关联交易注水',   en: 'Related-party round-trip', rev: 0.22, prof: 0.36, risk: 0.16, note: '左手买右手卖' }
  ];
  function mgmtByKey(k) { for (var i = 0; i < MGMT_TOOLS.length; i++) if (MGMT_TOOLS[i].key === k) return MGMT_TOOLS[i]; return null; }
  var COMPANY_MIN_EQUITY = 10000000000;   // 1 亿元（分）
  var COMPANY_SHARES = 20000000;          // 2000 万股
  var DEPT_COST = 500000000;              // 建一个部门 500 万元
  var HIRE_COST = 200000;                 // 招一个人 2000 元
  var STAFF_WAGE_Q = 3600000;             // 兼容旧存档：每人每季度工资 3.6 万元（分）

  // ---- 人力体系（v12）：基层三档、福利、补贴、工时、加班 ----
  var PROMO_STEP = 0.10;
var DIV_MAX = 7;              // 部门上限（避免无限套娃）                  // 基层每晋升一级 +10% 薪水
  var WAGE_LEVELS = [
    { key: 'basic',    zh: '普通员工', en: 'Entry staff',  min: 400000,  max: 1200000, dflt: 600000,  monthlyDays: 22 },
    { key: 'tech',     zh: '技术员工', en: 'Technician',   min: 600000,  max: 2000000, dflt: 800000,  monthlyDays: 22 },
    { key: 'engineer', zh: '工程师',   en: 'Engineer',     min: 1000000, max: 3500000, dflt: 1400000, monthlyDays: 22 }
  ];
  var WAGE_KEYS = ['basic', 'tech', 'engineer'];
  // 六险三金（雇主缴纳比例上限，%）
  var INS_ITEMS = [
    { key: 'pension',     zh: '养老保险',   en: 'Pension',        pct: 16 },
    { key: 'medical',     zh: '医疗保险',   en: 'Medical',        pct: 8 },
    { key: 'unemployment',zh: '失业保险',   en: 'Unemployment',   pct: 1 },
    { key: 'injury',      zh: '工伤保险',   en: 'Work injury',    pct: 1 },
    { key: 'maternity',   zh: '生育保险',   en: 'Maternity',      pct: 1 },
    { key: 'bigMedical',  zh: '大额医疗',   en: 'Major medical',  pct: 2 },
    { key: 'housingFund', zh: '住房公积金', en: 'Housing fund',   pct: 12 },
    { key: 'annuity',     zh: '企业年金',   en: 'Annuity',        pct: 8 },
    { key: 'suppHousing', zh: '补充公积金', en: 'Extra housing',  pct: 5 }
  ];
  var ALLOW_ITEMS = [
    { key: 'housing',  zh: '住宿补贴', en: 'Housing allowance',  pct: 10 },
    { key: 'talent',   zh: '人才补贴', en: 'Talent allowance',   pct: 8 },
    { key: 'transport',zh: '交通补贴', en: 'Transport allowance',pct: 6 },
    { key: 'travel',   zh: '出差补贴', en: 'Travel allowance',   pct: 6 }
  ];
  var WORK_SYSTEMS = [
    { key: 'flex',   zh: '弹性工作制', en: 'Flexible hours', out: 0.97, happy: 12 },
    { key: 'four3',  zh: '上四休三',   en: '4-day week',      out: 0.90, happy: 16 },
    { key: 'five2',  zh: '上五休二',   en: '5-day week',      out: 1.00, happy: 0 },
    { key: 'bigSmall', zh: '大小周',   en: 'Alternating weeks', out: 1.06, happy: -9 },
    { key: 'six1',   zh: '上六休一',   en: '6-day week',      out: 1.12, happy: -16 },
    { key: 'none',   zh: '全年无休',   en: 'No rest days',    out: 1.20, happy: -30 }
  ];
  var OVERTIME_SYSTEMS = [
    { key: 'none',      zh: '加班无奖金',     en: 'Unpaid overtime',     cost: 0,    out: 0,    happy: -3 },
    { key: 'legal',     zh: '法定门槛加班费', en: 'Legal minimum pay',   cost: 0.04, out: 0.04, happy: 0 },
    { key: 'legalHigh', zh: '法定高标准加班', en: 'Legal high standard', cost: 0.10, out: 0.08, happy: 5 },
    { key: 'triple',    zh: '加班三倍薪资',   en: 'Triple overtime pay', cost: 0.18, out: 0.14, happy: 9 }
  ];
  function byKey(arr, key) { for (var i = 0; i < arr.length; i++) if (arr[i].key === key) return arr[i]; return null; }
  var SUB_COST = 1000000000;              // 开一家子公司 1000 万元
  var EQUIP_COST = 500000000;             // 一条生产线 500 万元
  var EQUIP_UPKEEP_Q = 3000000;           // 每条线每季度折旧维护 3 万元
  var EQUIP_MAX = 12;
  var RAISE_MAX_PCT = 0.35;               // 单次增发最多扩股本 35%

  function Company(world, opts) {
    this.world = world;
    this.name = opts.name;
    this.sectors = opts.sectors.slice(0, 3);
    this.stockId = opts.stockId;
    this.capital = opts.capital;
    this.rnd = 0;              // 累计研发投入
    this.staff = 0;            // 员工总数（head + 管理层，派生）
    this.head = { basic: 0, tech: 0, engineer: 0 };   // 基层人数
    this.wage = { basic: 600000, tech: 660000, engineer: 726000 }; // 月薪（分），默认按 +10% 递进
    this.wageAuto = true;      // 自动按"每跳一级 +10%"维持层级薪差
    this.tea = { on: false, value: 100000 };   // 下午茶：每人每月 100 元
    this.leave = { on: false, days: 5 };       // 带薪休假天数/年
    this.ins = {};                             // 六险三金 { key: {on, pct} }
    (function (self) {
      for (var i = 0; i < INS_ITEMS.length; i++) {
        var it = INS_ITEMS[i];
        self.ins[it.key] = { on: i < 6, pct: it.pct };   // 六险默认缴满，三金默认不开
      }
    })(this);
    this.allow = {};                           // 补贴 { key: {on, pct} }
    (function (self) {
      for (var i = 0; i < ALLOW_ITEMS.length; i++) {
        self.allow[ALLOW_ITEMS[i].key] = { on: false, pct: ALLOW_ITEMS[i].pct };
      }
    })(this);
    this.workSys = 'five2';    // 工作制度
    this.overtime = 'none';    // 加班制度
    this.depts = { rd: 0, sales: 0, prod: 0 };   // 部门等级（旧版兼容）
    this.divisions = [];                         // 部门列表
    this.divSeq = 0;
    this.subs = [];            // 子公司 [{name, sector, invested, profitQ, upkeep}]
    this.equip = 0;            // 生产线（设备）数量，每台提升 8% 产能
    this.raiseCd = 0;          // 上次增发被否/完成的冷却日
    this.raiseLog = [];        // 融资记录 [{day, amount, ok, why}]
    this.contracts = [];       // 已中标合同 [{title, value, quarters, left}]
    this.offers = [];          // 当前可竞标的订单
    this.orders = [];          // 五阶段订单流水线（送样→试制→小批量→大批量→战略合作）
    this.orderSeq = 1;
    this.offerSeq = 1;
    this.people = {};          // 管理岗 { role: person }（CEO + 各总监，一岗一人）
    this.managers = [];        // 经理/组长（tier3/4），随部门多开，一部门一岗
    this.pool = [];            // 人才市场
    this.poolDay = -1;
    this.deptBudget = { rd: 0, sales: 0, prod: 0 };   // 每季预算（分）
    this.deptStaff = { rd: 0, sales: 0, prod: 0 };    // 各部门人数目标
    this.taxPlan = false;      // 合法税务筹划
    this.taxEvade = false;     // 逃税（违法）
    this.reportMode = 'fair';  // fair | inflate
    this.taxOwed = 0;
    this.evaded = 0;
    this.fined = 0;
    this.exposure = 0;         // 违规累计，越高越容易被查
    this.mgmt = {};            // 本期启用的盈余管理手段
    this.reportHist = [];      // 半年报历史
    this.noRaiseUntil = 0;     // 被罚后禁止增发的截止日
    this.rating = 'BBB';
    this.ratingBias = 0;
    this.target = 0;
    this.metrics = null;
    this.halfTrue = 0;
    this.halfReported = 0;
    this.divPayout = 0.30;     // 分红比例（占当季利润）
    this.debt = 0;             // 有息负债（分）
    this.buybackCd = 0;        // 回购冷却
    this.acq = [];             // 并购来的子公司股权 [{stockId, stake, cost, day}]
    this.holdings = [];        // 在别人家的全部持股 [{stockId, qty, cost}]
    this.deals = [];           // 进行中的收购案
    this.acqSeq = 0;
    this.pendingBoard = [];    // 需要开董事会的控股公司 [{stockId, day, done, choice}]
    this.lastProfit = 0;
    this.totalProfit = 0;
    this.history = [];         // 季度利润历史
  }

  Company.prototype.person = function (role) { return this.people[role] || null; };

  // ---- 人力派生量（v12）----
  Company.prototype.mgmtCount = function () {
    return Object.keys(this.people).length + this.managers.length;
  };
  Company.prototype.headTotal = function () {
    return (this.head.basic || 0) + (this.head.tech || 0) + (this.head.engineer || 0);
  };
  Company.prototype.staffTotal = function () { return this.headTotal() + this.mgmtCount(); };
  Company.prototype.syncStaff = function () { this.staff = this.staffTotal(); return this.staff; };
  // 月薪总额（分/月）：基层按档位，管理岗按人才市场的薪水
  Company.prototype.wageMonthly = function () {
    if (this.wageAuto) {
      this.wage.tech = Math.round(this.wage.basic * (1 + PROMO_STEP));
      this.wage.engineer = Math.round(this.wage.basic * (1 + PROMO_STEP) * (1 + PROMO_STEP));
    }
    var w = this.head.basic * this.wage.basic + this.head.tech * this.wage.tech + this.head.engineer * this.wage.engineer;
    var i, p;
    for (i = 0; i < this.managers.length; i++) {
      p = this.managers[i].person;
      if (p) w += p.salary || 0;
    }
    for (var k in this.people) {
      p = this.people[k];
      if (p) w += p.salary || 0;
    }
    return w;
  };
  // 福利 + 补贴 + 加班成本（分/月）
  Company.prototype.benefitMonthly = function () {
    var staffWage = this.head.basic * this.wage.basic + this.head.tech * this.wage.tech + this.head.engineer * this.wage.engineer;
    var n = this.headTotal(), cost = 0, i, it;
    if (this.tea.on) cost += (this.tea.value || 0) * n;
    if (this.leave.on) cost += Math.round(staffWage * (this.leave.days || 0) / 260);
    for (i = 0; i < INS_ITEMS.length; i++) {
      it = INS_ITEMS[i];
      var iv = this.ins[it.key];
      if (iv && iv.on) cost += Math.round(staffWage * (iv.pct || 0) / 100);
    }
    for (i = 0; i < ALLOW_ITEMS.length; i++) {
      it = ALLOW_ITEMS[i];
      var av = this.allow[it.key];
      if (av && av.on) cost += Math.round(staffWage * (av.pct || 0) / 100);
    }
    var ot = byKey(OVERTIME_SYSTEMS, this.overtime);
    if (ot && ot.cost) cost += Math.round(staffWage * ot.cost);
    if (this.union) cost += Math.round(staffWage * 0.02);   // 工会经费
    return cost;
  };
  // 幸福度 0~100：给得越多越高，工时越狠越低；不会立刻暴涨/崩盘
  Company.prototype.happiness = function () {
    var h = 50;
    var ratio = this.wage.basic / WAGE_LEVELS[0].dflt;
    h += Math.max(-22, Math.min(22, (ratio - 1) * 40));
    if (this.tea.on) h += Math.max(0, Math.min(10, (this.tea.value / 100000) * 6));
    if (this.leave.on) h += Math.max(0, Math.min(14, (this.leave.days || 0) * 1.2));
    var ic = 0, i;
    for (i = 0; i < INS_ITEMS.length; i++) { var iv = this.ins[INS_ITEMS[i].key]; if (iv && iv.on) ic += (iv.pct || 0) / INS_ITEMS[i].pct; }
    h += ic * 1.8;
    var ac = 0;
    for (i = 0; i < ALLOW_ITEMS.length; i++) { var av = this.allow[ALLOW_ITEMS[i].key]; if (av && av.on) ac += (av.pct || 0) / ALLOW_ITEMS[i].pct; }
    h += ac * 2.2;
    var ws = byKey(WORK_SYSTEMS, this.workSys); if (ws) h += ws.happy;
    var ot = byKey(OVERTIME_SYSTEMS, this.overtime); if (ot) h += ot.happy;
    // 管理层性格：仁厚的加分，专横的减分
    for (var k in this.people) {
      var p = this.people[k];
      if (!p || !TRAITS[p.trait]) continue;
      h += (TRAITS[p.trait].abil > 0.2 ? 1.5 : -1.5);
    }
    for (var si = 0; si < this.subs.length; si++) {
      var sb = this.subs[si];
      if (sb.buff && sb.buff.happy) h += sb.buff.happy * 100;
    }
    if (this.union) h += 6;
    if (this.indep) h += 2;
    if (this.happinessPenalty) h -= this.happinessPenalty;
    return Math.max(0, Math.min(100, Math.round(h)));
  };
  // 生产力：人多、工时狠、加班多 → 高；幸福度也有一点点影响
  Company.prototype.productivity = function () {
    var p = 1 + ((this.head.basic || 0) * 0.5 + (this.head.tech || 0) * 0.9 + (this.head.engineer || 0) * 1.4) / 900;
    var ws = byKey(WORK_SYSTEMS, this.workSys); if (ws) p *= ws.out;
    var ot = byKey(OVERTIME_SYSTEMS, this.overtime); if (ot) p *= 1 + ot.out;
    p *= this.groupBoost('prod');
    p *= 1 + (this.happiness() - 50) / 100 * 0.25;
    for (var i = 0; i < this.subs.length; i++) if (this.subs[i].buff && this.subs[i].buff.prod) p *= 1 + this.subs[i].buff.prod;
    return Math.max(0.2, p);
  };
  // 研发力：工程师/技术员工 + 研发投入 + 研发部门
  Company.prototype.rdPower = function () {
    var p = 1 + ((this.head.tech || 0) * 0.9 + (this.head.engineer || 0) * 1.5) / 260;
    p *= this.groupBoost('rd');
    p *= 1 + (this.capital > 0 ? this.rnd / this.capital : 0) * 0.8;
    for (var i = 0; i < this.subs.length; i++) if (this.subs[i].buff && this.subs[i].buff.rd) p *= 1 + this.subs[i].buff.rd;
    return Math.max(0.2, p);
  };
  Company.prototype.managerAbil = function (role) {
    var p = this.people[role];
    return p ? p.abil : 0;
  };
  // 管理岗对经营的影响：能力 1.0 = 中性
  // 管理岗的加成：权重来自职位层级，最高一级也只有 5%
  Company.prototype.managerFactor = function (role) {
    var p = this.people[role];
    if (!p) return 1;                    // 空缺不惩罚，只是拿不到加成
    var rd = ROLE_DEF[role] || { w: 0.02 };
    var a = Math.max(0.2, Math.min(2, p.abil));
    return 1 + (a - 1) * rd.w;           // 能力 2.0 时 +w，能力 0.2 时 -0.8w
  };
  // 产品力：研发投入 + 工程师 + 研发部门
  Company.prototype.productPower = function () {
    var base = 1 + (this.capital > 0 ? this.rnd / this.capital : 0) * 1.5;
    var eng = (this.head.engineer || 0) / 120;
    var pp = (base + eng + this.depts.rd * 0.10 + this.depts.sales * 0.04) * this.deptBoost('rd');
    return clamp(pp, 0.5, 3.0);
  };
  Company.prototype.quality = function () { var q = clamp(this.productPower(), 0.5, 3.0); try { if (this.tech) q *= this.techBonus().quality; } catch (e) {} return clamp(q, 0.5, 4.0); };
  // 产能系数：由生产力换算（生产力 1.0 → 1.0）
  Company.prototype.staffFactor = function () {
    return 0.55 + 0.45 * this.productivity();
  };
  Company.prototype.deptFactor = function () {
    return (1 + this.depts.sales * 0.08 + this.depts.prod * 0.09) *
      this.managerFactor('sales', 0.22) * this.managerFactor('prod', 0.18);
  };
  Company.prototype.subProfitQ = function () {
    var v = 0;
    for (var i = 0; i < this.subs.length; i++) {
      var sb = this.subs[i], q = sb.profitQ;
      if (sb.gov && sb.gov.mode === 'indep') q = Math.round(q * 1.12);          // 独立董事会：职业经理人更专业
      else if (this.quality) q = Math.round(q * (1 + Math.max(0, this.quality() - 1) * 0.25)); // 跟随母公司：产品力外溢
      v += q;
    }
    return v;
  };
  Company.prototype.subUpkeepQ = function () {
    var v = 0;
    for (var i = 0; i < this.subs.length; i++) v += this.subs[i].upkeep;
    return v;
  };
  Company.prototype.interestQ = function () {
    if (!this.debt) return 0;
    var rate = (this.world.macro.rate || 0.03) + 0.03;   // 贷款利率 = 基准 + 3%
    return Math.round(this.debt * rate / 4);
  };
  // 持有的股份按持股比例贡献利润（并购来的 + 二级市场建仓的，用 holdings 统一算）
  Company.prototype.acqProfitQ = function () {
    var v = 0;
    for (var i = 0; i < this.acq.length; i++) {
      var t = this.world.byId.get(this.acq[i].stockId);
      if (!t || t.removed) continue;
      var profQ = (t.epsTTM * t.shares) / 4;
      if (profQ > 0) v += profQ * this.acq[i].stake;
    }
    return Math.round(v);
  };
  // 公司在别人家公司里的全部持股（并购 + 战略持股）
  Company.prototype.holdQty = function (stockId) {
    var q = 0;
    for (var i = 0; i < (this.holdings || []).length; i++) {
      if (this.holdings[i].stockId === stockId) q += this.holdings[i].qty;
    }
    return q;
  };
  Company.prototype.holdPct = function (stockId) {
    var t = this.world.byId.get(stockId);
    if (!t || !t.shares) return 0;
    return this.holdQty(stockId) / t.shares;
  };
  Company.prototype._addHold = function (stockId, qty, cost) {
    if (!this.holdings) this.holdings = [];
    for (var i = 0; i < this.holdings.length; i++) {
      if (this.holdings[i].stockId === stockId) {
        this.holdings[i].qty += qty;
        this.holdings[i].cost += cost;
        return;
      }
    }
    this.holdings.push({ stockId: stockId, qty: qty, cost: cost });
  };
  Company.prototype.contractRevQ = function () {
    var v = 0;
    for (var i = 0; i < this.contracts.length; i++) v += this.contracts[i].perQ;
    return v;
  };

  // 一个季度的经营结果（单位：分）
  Company.prototype.quarter = function (rng) {    var s = this.world.byId.get(this.stockId);
    this.syncStaff();
    // 工程师的工资里有 35% 是研发投入（自动累积，不再手动"投研发"）
    this.rnd += Math.round(((this.head.engineer || 0) * this.wage.engineer + (this.head.tech || 0) * this.wage.tech * 0.3) * 3);
    // 营收 = 行业池子 × 份额，并给一小块场外市场保底（小市场里新公司不至于一律倒闭）
    var _staffQ = this.staffTotal();
    var _floorRev = _staffQ > 0 ? _staffQ * 10000000 : (this.capital || 0) * 0.020;
    var base = Math.max((this._poolRev != null && this._poolRev > 0) ? this._poolRev : 0, _floorRev);
    var cycle = s ? (1 + 0.18 * Math.sin(2 * Math.PI * (Math.floor(this.world.day / 62) / 8 + s.sectorDef.phase))) : 1;
    var rev = base * this.productPower() * this.staffFactor() * this.deptFactor() * cycle;
    rev *= this.groupBoost('rd');                         // 研发口：抬产品力
    rev *= 1 + (this.groupBoost('sales') - 1) * 1.6;      // 市场口：直接带动订单
    rev *= 1 + (this.groupBoost('prod') - 1) * 1.2;       // 生产口：交得出货才收得到钱
    rev *= 1 + (this.rdPower() - 1) * 0.30;               // 研发力：技术溢价
    rev *= 1 + (this.happiness() - 50) / 100 * 0.20;      // 幸福度：士气影响交付
    rev += this.contractRevQ();
    rev += this.subProfitQ();
    rev += this.acqProfitQ();

    // 人力成本：工资 + 福利 + 补贴 + 加班（三个月）
    var cost = (this.wageMonthly() + this.benefitMonthly()) * 3;
    cost += this.rnd * 0.015;                             // 研发摊销
    cost += this.depts.rd + this.depts.sales + this.depts.prod; // 旧部门等级（兼容）
    cost += Math.min(this.divisions.length * 40000000, this.capital * 0.01);  // 部门运转费，随公司规模封顶
    cost += this.subUpkeepQ();
    cost += this.capital * 0.005;                         // 固定成本
    cost += this.interestQ();                             // 贷款利息

    // 部门预算：每季把预算额度记进部门账上（结余），实际花掉的部分才真的从公司现金流出
    var stk = this.world.byId.get(this.stockId);
    for (var di = 0; di < this.divisions.length; di++) {
      var dv = this.divisions[di];
      // 额度不是真钱：只结转 1.5 个季度，超出的额度作废（否则部门会囤一大笔永远花不掉的"预算"）
      dv.cash = (dv.cash || 0) + Math.max(0, dv.budget || 0);
      var _capCash = Math.max(100000000, Math.round((dv.budget || 0) * 1.5));
      if (dv.cash > _capCash) dv.cash = _capCash;
      var perHead = 2700000;  // 每人每季 2.7 万元（工资+设备+外包）
      var capSpend = Math.round((dv.staff || 0) * perHead);
      var spend = stk ? Math.min(dv.cash, Math.max(0, stk.cash), Math.round(dv.cash * 0.7), capSpend) : 0;
      if (spend > 0) {
        dv.cash -= spend;
        stk.cash -= spend;
        this.world.pools.household += spend;   // 花给外部供应商与员工，M 守恒
        cost += spend;
      }
      var t = DEPT_TYPES[dv.key];
      var gain = 0;
      var addRndQ = 0;
      if (t && t.quality) { var addRnd = Math.round(spend * 0.5 * t.quality); this.rnd += addRnd; gain = addRnd; addRndQ = addRnd; }
      if (t && t.sales) { var mul1 = (dv.cash + spend) / Math.max(1, this.capital) * (t.sales * 6); rev *= 1 + mul1; gain = mul1 * rev; }
      if (t && t.prod) { var mul2 = (dv.cash + spend) / Math.max(1, this.capital) * (t.prod * 4); rev *= 1 + mul2; gain = mul2 * rev; }
      // —— 部门作为独立小公司：内部结算价 → 自己的营收/成本/士气/离职 ——
      // 没人（或没钱）的部门不该白拿营收：市场部按"人头到位率"打折，0 人就 0 营收。
      var staffRate = Math.min(1, (dv.staff || 0) / 12);       // 12 人为满编
      var divRev;
      if (dv.key === 'sales') divRev = Math.round(rev * 0.06 * staffRate);        // 市场部按外部营收抽 6% 佣金 × 到位率
      else if (dv.key === 'prod') divRev = Math.round(spend * 1.25);     // 生产部按成本+25% 把货卖给公司
      else if (dv.key === 'rd') divRev = Math.round((addRndQ || 0) * 1.10); // 研发部按技术产出定价
      else divRev = Math.round(spend * 0.95);                            // 其它职能部门按成本九折结算
      var divCost = spend + Math.round((dv.staff || 0) * 60000);         // 自身的运营开销
      var divProfit = divRev - divCost;
      dv.revQ = divRev; dv.costQ = divCost; dv.profitQ = divProfit;
      // v68 士气按"人均经费到位率"判定：钱花够了就不该喊穷
      var heads = Math.max(1, dv.staff || 0);
      var coverage = spend / (heads * perHead);       // 1.0 = 足额
      // 大型项目：结余够就自己立项（部门自主权），做完变成公司的长期能力
      // 连续两季亏损 → 不许立新项目；项目要花公司真金白银，且有失败风险
      var _canStart = !(this.lossStreak >= 2);
      if (!dv.project && _canStart && stk && stk.cash > 0) {
        var plan = this._divPlan(dv);
        if (plan && (dv.cash || 0) >= plan.cost && stk.cash >= plan.cost) {
          dv.cash -= plan.cost;
          stk.cash -= plan.cost;
          this.world.pools.household += plan.cost;      // 付给外部合作方，M 守恒
          dv.project = { key: plan.key, left: plan.quarters, total: plan.quarters, cost: plan.cost };
        }
      }
      if (dv.project) {
        dv.project.left--;
        if (dv.project.left <= 0) {
          // 成功率：人手充足 + 士气高更靠谱，基础 72%
          var _ps = 0.72 + Math.min(0.18, (dv.staff || 0) / 200) + (dv.morale >= 65 ? 0.06 : 0);
          if (this.world.rng() < _ps) this._divFinishProject(dv, stk);
          else { dv.failedProjects = (dv.failedProjects || 0) + 1; dv.morale = Math.max(15, (dv.morale || 60) - 4); }
          dv.project = null;
        }
      }
      var mor = dv.morale == null ? 62 : dv.morale;
      var dm = 0;
      if (coverage >= 0.9) dm += 3; else if (coverage < 0.5) dm -= 6;
      if (dv.cash > Math.max(1, (dv.budget || 0)) * 2) dm += 1;      // 结余健康
      var isRevQ = (dv.key === 'sales' || dv.key === 'prod' || dv.key === 'rd');
      if (isRevQ) dm += (divProfit > 0 ? 4 : -2);
      if (dv.project) dm += 1;                                        // 有项目在做，士气稳
      mor += dm;
      if (mor < 0) mor = 0; if (mor > 100) mor = 100;
      var left0 = dv.staff || 0;
      if (mor < 40) { dv.staff = Math.max(0, Math.round(left0 * 0.92)); }
      mor += dv.staff < left0 ? 3 : 0;
      dv.morale = mor; dv.attrition = left0 - dv.staff;
      dv.last = {
        day: this.world.day, budget: Math.max(0, dv.budget || 0), spent: spend,
        staff: dv.staff || 0, left: dv.cash, gain: Math.round(gain), coverage: Math.round(coverage * 100),
        rev: divRev, cost: divCost, profit: divProfit, morale: Math.round(mor), out: left0 - dv.staff,
        note: spend <= 0 ? (dv.budget > 0 ? '公司现金不够，这笔预算没花出去' : '没批经费，这个季度什么也没做')
          : (mor < 40 ? '士气偏低，建议加薪或削减编制'
             : (coverage < 0.5 ? '人均经费只到位 ' + Math.round(coverage * 100) + '%，建议加预算'
                : (dv.cash > Math.max(1, dv.budget || 0) * 0.9 ? '结余充足，已自主立项推进长期项目' : '运转正常')))
      };
    }

    rev *= this.deptBoost('corp');                        // CEO 决定整体经营效率
    try { if (this.tech) rev *= this.techBonus().margin; } catch (e) {}   // 渠道/产能带来的溢价

    var gross = Math.round(rev * 0.62 - cost);            // 税前利润（毛利率 62%，成本里含工资与部门开支）

    // 所得税
    var rate = TAX_RATE;
    if (this.taxPlan) rate = 0.15;                        // 合法筹划：15%
    if (this.taxEvade) rate = 0.05;                       // 逃税：只交 5%
    var tax = gross > 0 ? Math.round(gross * rate) : 0;
    var planFee = this.taxPlan ? Math.round(rev * 0.004) : 0;
    var profit = gross - tax - planFee;
    var capProfit = Math.round(this.capital * 0.10);
    if (profit > capProfit) profit = capProfit;
    this.taxOwed = tax;
    if (this.taxEvade && gross > 0) this.evaded += Math.round(gross * (TAX_RATE - 0.05));
    // 贪婪的管理者会揩油
    for (var rk in this.people) {
      var pp = this.people[rk];
      if (pp && pp.trait === 'greedy' && profit > 0) profit -= Math.round(profit * 0.06);
    }
    // 合同到期
    for (var i = this.contracts.length - 1; i >= 0; i--) {
      this.contracts[i].left--;
      if (this.contracts[i].left <= 0) this.contracts.splice(i, 1);
    }
    // 子公司盈亏波动：只有盈利型会波动，服务型（研发中心等）固定维护费
    for (i = 0; i < this.subs.length; i++) {
      var sub = this.subs[i];
      if (sub.kind === 'profit') {
        var rate = sub.invested > 0 ? sub.profitQ / sub.invested : 0.04;
        sub.profitQ = Math.round(sub.invested * (rate + (rng() - 0.5) * 0.02));
      } else {
        sub.profitQ = 0;
      }
    }
    this.lastReported = this.reportMode === 'inflate' ? Math.round(profit * 1.6) : profit;
    this.lastProfit = profit;
    this.lastRev = rev;
    this.lastCost = cost;
    this.totalProfit += profit;
    this.history.push(profit);
    if (this.history.length > 24) this.history.shift();
    return profit;
  };

  // 开业前估算人力开销（供创公司界面实时回显）
  World.prototype.estimatePayroll = function (team, wageBasic) {
    team = team || {};
    var b = Math.max(0, Math.floor(Number(team.basic) || 0));
    var t = Math.max(0, Math.floor(Number(team.tech) || 0));
    var e = Math.max(0, Math.floor(Number(team.engineer) || 0));
    var w = Math.max(300000, Math.min(4000000, Math.round((wageBasic || 600000) / 100) * 100));
    var wage = b * w + t * Math.round(w * 1.1) + e * Math.round(w * 1.21);
    // 六险默认全开（约 29%），三金默认关闭；下午茶默认开，1000 元/人/月
    var ins = Math.round(wage * 0.29);
    var tea = (b + t + e) * 100000;
    var leave = Math.round(wage * 5 / 260);
    var benefit = ins + tea + leave;
    return {
      basic: b, tech: t, engineer: e, staff: b + t + e,
      wage: wage, benefit: benefit, total: wage + benefit, wageBasic: w
    };
  };

  // 注册资本的可行区间（UI 与内核共用同一套口径，避免"界面能点、内核拒绝"）
  World.prototype.coCapRange = function (sectors) {
    sectors = sectors || [];
    var _sectCap = 0, _i, _s;
    for (_i = 0; _i < this.stocks.length; _i++) {
      _s = this.stocks[_i];
      if (_s.removed) continue;
      if (sectors.length && sectors.indexOf(_s.sector) < 0) continue;
      _sectCap += _s.price * ((_s.floatShares && _s.floatShares > 0) ? _s.floatShares : _s.shares);
    }
    var eq = this.player.equity(), cash = this.player.cash;
    var maxBySect = Math.round(_sectCap * 0.5);            // 不超过行业流通市值的一半
    var maxByCash = Math.min(cash, Math.round(eq * 0.95));
    var max = Math.max(0, Math.min(maxBySect, maxByCash));
    var minCap = Math.min(COMPANY_MIN_EQUITY, Math.max(200000000, Math.round(_sectCap * 0.05)));
    if (max > 0 && minCap > max) minCap = Math.max(200000000, Math.round(max * 0.5));
    return { min: minCap, max: max, sectCap: _sectCap, cash: cash, equity: eq };
  };

  // 新做市商的本金必须从既有货币池划转（券商池 → 居民池），否则凭空造钱破坏 M 守恒
  World.prototype._fundMM = function (need) {
    need = Math.max(0, Math.round(need || 0));
    var fromBroker = Math.min(need, Math.max(0, Math.floor(this.pools.broker || 0)));
    this.pools.broker -= fromBroker;
    var rest = need - fromBroker;
    var fromHouse = Math.min(rest, Math.max(0, Math.floor(this.pools.household || 0)));
    this.pools.household -= fromHouse;
    return fromBroker + fromHouse;
  };

  World.prototype.foundCompany = function (opts) {
    opts = opts || {};
    if (this.co) return { ok: false, why: 'exists' };
    var _rng2 = this.coCapRange(opts.sectors);
    if (_rng2.max <= 0) return { ok: false, why: 'cash', need: _rng2.min };
    if (this.player.equity() < _rng2.min) return { ok: false, why: 'capital', need: _rng2.min };
    var capital = Math.round(opts.capital || 0);
    if (capital < _rng2.min) return { ok: false, why: 'capital', need: _rng2.min };
    if (capital > _rng2.max) return { ok: false, why: 'toobig', capMax: _rng2.max };
    // 现金校验放在算出「玩家实际出资 playerPay」之后（玩家只出 1-公众持股 那部分）
    var sectors = (opts.sectors || []).filter(function (k) { return !!SECTORS[k]; }).slice(0, 3);
    if (!sectors.length) return { ok: false, why: 'sector' };

    var floatPct = Math.min(0.6, Math.max(0.2, opts.float || 0.4));
    // 面值定价：总股本 × 面值 = 注册资本。
    // 玩家只出「1-公众持股」那部分钱，公众按面值认购 float 部分——
    // 这样「我的出资」与「我的持股」严格对应（原来玩家掏全部资本却只拿 70%，所以才对不上）。
    var price = 150;                                   // 面值 1.50 元/股（分）
    var shares = Math.floor(capital / price / LOT) * LOT;
    if (shares < LOT) { price = Math.max(1, Math.round(capital / LOT)); shares = LOT; }
    var mine = Math.floor(shares * (1 - floatPct) / LOT) * LOT;
    if (mine < LOT) mine = LOT;
    var playerPay = mine * price;
    if (playerPay > this.player.cash) return { ok: false, why: 'cash', need: playerPay };
    var code = '900' + String(100 + (this.companySeq = (this.companySeq || 0) + 1));
    var name = (opts.name || '我的公司').slice(0, 12);
    var def = [code, name, opts.nameEn || name, sectors[0], shares, price, SECTORS[sectors[0]].pe];
    var s = new Stock(def, this.stocks.length);
    s.world = this;
    s.dyn = true;
    s.listDay = this.day;   // v119：记录上市日
    s.epsTTM = Math.max(1, Math.round(capital * 0.06 / shares));
    s.epsQ = [s.epsTTM / 4, s.epsTTM / 4, s.epsTTM / 4, s.epsTTM / 4];
    s.bookValue = Math.max(1, Math.round(capital / shares));
    s.cash = 0;
    this.stocks.push(s);
    this.byId.set(s.id, s);
    var mm = new MarketMaker(s, this._fundMM(Math.round(price * shares * 0.05)), 0);
    s.mm = mm;
    this.mms.push(mm);
    mm.quote(this);   // 立刻挂上开盘双边报价，否则上市当天盘口是空的

    var co = new Company(this, { name: name, sectors: sectors, stockId: s.id, capital: capital });
    this.co = co;
    s.co = co;

    // 默认自带研发部、市场部、生产部三个部门（不是等着玩家去创建）
    var _defaultDivs = [['rd', '研发部'], ['sales', '市场部'], ['prod', '生产部']];
    for (var _dd = 0; _dd < _defaultDivs.length; _dd++) {
      var _dt = DEPT_TYPES[_defaultDivs[_dd][0]];
      co.divisions.push({
        id: 'D' + (co.divSeq = (co.divSeq || 0) + 1),
        key: _defaultDivs[_dd][0], name: _defaultDivs[_dd][1],
        level: 1, budget: 0, staff: 0, cash: 0, day: this.day, last: null
      });
    }

    // 开业班底：由玩家决定（普通/技术/工程师）；没填就按注册资本给建议值
    var team = opts.team || {};
    var suggest = Math.max(12, Math.min(1500, Math.round(capital / 160000000)));
    function pickNum(v, dflt) {
      var n = Math.floor(Number(v));
      if (!isFinite(n) || n < 0) return dflt;
      return Math.min(5000, n);
    }
    var nBasic = pickNum(team.basic, suggest);
    var nTech = pickNum(team.tech, Math.max(1, Math.round(suggest * 0.15)));
    var nEng = pickNum(team.engineer, Math.max(1, Math.round(suggest * 0.05)));
    if (nBasic + nTech + nEng <= 0) return { ok: false, why: 'team' };
    co.head.basic = nBasic;
    co.head.tech = nTech;
    co.head.engineer = nEng;
    var wageB = Math.round((opts.wageBasic || 600000) / 100) * 100;
    co.wage.basic = Math.max(300000, Math.min(4000000, wageB));
    co.wageAuto = true;
    co.syncStaff();
    var monthly = co.wageMonthly() + co.benefitMonthly();
    if (monthly * 3 > capital) return { ok: false, why: 'payroll' };

    // 玩家出资：只出自己那 (1-公众持股) 部分，钱从玩家口袋进公司
    this.player.cash -= playerPay;
    s.cash += playerPay;
    this._addPos(this.player, s, mine, price);
    this._watchNewStock(s);

    // 公开发行：机构与基金按发行价认购
    var floatQty = Math.floor(shares * floatPct / LOT) * LOT;
    s.floatShares = Math.max(LOT, floatQty);   // 只有流通盘计入指数
    var left = floatQty, raised = 0;
    var buyers = [];
    var i;
    for (i = 0; i < this.npcs.length; i++) {
      if (!this.npcs[i].dead && this.npcs[i].archKey === 'index') buyers.push(this.npcs[i]);
    }
    for (i = 0; i < this.funds.length; i++) buyers.push(this.funds[i]);
    for (i = 0; i < buyers.length && left > 0; i++) {
      var b = buyers[i];
      var budget = Math.min(b.cash * 0.15, left * price);
      var qty = Math.floor(budget / price / LOT) * LOT;
      if (qty <= 0) continue;
      if (qty > left) qty = left;
      b.cash -= qty * price;
      this._addPos(b, s, qty, price);
      left -= qty;
      raised += qty * price;
    }
    s.cash += raised;
    // 注册资本 = 公司实际收到的钱 = 玩家出资 + 公开募集，这样界面上三个数字互相对得上
    co.capital = playerPay + raised;
    s.bookValue = Math.max(1, Math.round(co.capital / Math.max(1, shares)));

    this._news('你创立了「' + name + '」并成功上市（' + code + '），发行价 ' + (price / 100).toFixed(2) +
      ' 元，募资 ' + (raised / 1e6).toFixed(0) + ' 万元。',
      'You founded and listed "' + name + '" (' + code + ') at ' + (price / 100).toFixed(2) +
      ' yuan, raising ' + (raised / 1e8).toFixed(1) + 'M.', 'ipo');
    for (var rk in co.people) {
      var mp = co.people[rk];
      if (!mp) continue;
      var pay = mp.salary;
      if (s.cash >= pay) { s.cash -= pay; this.pools.household += pay; }
      else { delete co.people[rk]; }
    }
    this._refreshOffers(co);
    return { ok: true, stock: s, co: co, staff: co.staffTotal(), monthly: co.monthlyCost ? co.monthlyCost() : (co.wageMonthly() + co.benefitMonthly()) };
  };

  // ---------------- 人事：人才市场、任免
  World.prototype._genPerson = function (role) {
    var edu = (this.rng() * 4) | 0;
    var exp = Math.floor(this.rng() * 18);
    var trait = TRAIT_KEYS[(this.rng() * TRAIT_KEYS.length) | 0];
    var abil = 0.55 + edu * 0.13 + Math.min(exp, 15) / 15 * 0.28 + TRAITS[trait].abil + (this.rng() - 0.5) * 0.12;
    abil = Math.max(0.35, Math.min(1.8, abil));
    // 岗位基准月薪（元）：组长 ≈ 工程师，经理略高，officer 高一个量级，CEO 最高
    var ROLE_PAY = {
      lead_rd: 12500, lead_sales: 12500, lead_prod: 12500,
      rd_tech: 15500, rd_pm: 15500, sales_rep: 15500, sales_brand: 15500,
      prod_line: 15500, prod_qc: 15500, fin_acc: 16000, hr_rec: 14500,
      cfo: 46000, hr: 42000, rd: 45000, sales: 42000, prod: 42000,
      ceo: 70000
    };
    var baseYuan = ROLE_PAY[role] || 9000;
    // 能力系数 0.6~1.6（能力 1.0 时拿基准），再乘性格的市场化系数
    var abilMul = 0.6 + (abil - 0.35) * 0.72;
    var salary = Math.round(baseYuan * 100 * abilMul * (TRAITS[trait].salaryMul || 1) / 100) * 100;
    var zs = ZH_SURNAME[(this.rng() * ZH_SURNAME.length) | 0];
    var zg = ZH_GIVEN[(this.rng() * ZH_GIVEN.length) | 0];
    var ef = EN_FIRST[(this.rng() * EN_FIRST.length) | 0];
    var el = EN_LAST[(this.rng() * EN_LAST.length) | 0];
    return {
      id: 'P' + (this.personSeq = (this.personSeq || 0) + 1),
      name: zs + zg, nameEn: ef + ' ' + el,
      edu: edu, exp: exp, trait: trait,
      abil: Math.round(abil * 100) / 100,
      salary: salary,
      skim: TRAITS[trait].skim || 0,
      quitMul: TRAITS[trait].quit || 1,
      scandal: TRAITS[trait].scandal || 1
    };
  };

  // 直接外部招聘（不走人才市场，猎头费三个月薪水）
  World.prototype.coHireRandom = function (role) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    if (!ROLE_DEF[role]) return { ok: false, why: 'role' };
    if (co.people[role]) return { ok: false, why: 'occupied' };
    var p = this._genPerson(role);
    var fee = p.salary * 3;
    if (s.cash < fee) return { ok: false, why: 'cash' };
    s.cash -= fee;
    this.pools.household += fee;
    co.people[role] = p;
    this._news('「' + co.name + '」聘任 ' + p.name + ' 为' + ROLE_ZH[role] + '。',
      co.name + ' hired ' + p.nameEn + ' as ' + ROLE_EN[role] + '.', 'company', 2, s.id);
    return { ok: true, person: p };
  };

  World.prototype.coSetAuto = function (role, on) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    if (!co.auto) co.auto = {};
    co.auto[role] = !!on;
    return { ok: true };
  };

  // 经理/组长岗位归到哪个部门组（fin/hr 归 corp）
  Company.prototype.roleGroup = function (role) {
    var rd = ROLE_DEF[role];
    if (!rd) return null;
    return (rd.dept === 'fin' || rd.dept === 'hr') ? 'corp' : rd.dept;
  };
  // 聘一个经理/组长（tier3/4），必须挂到某个部门，一部门一岗
  World.prototype.coHireManager = function (role, divId) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    var rd = ROLE_DEF[role];
    if (!rd || rd.tier < 3) return { ok: false, why: 'role' };
    var group = co.roleGroup(role);
    // 找目标部门：优先按 id，否则取同组的第一个
    var div = null;
    for (var i = 0; i < co.divisions.length; i++) {
      var t = DEPT_TYPES[co.divisions[i].key];
      if (!t || t.group !== group) continue;
      if (divId && co.divisions[i].id === divId) { div = co.divisions[i]; break; }
      if (!divId && !div) div = co.divisions[i];
    }
    if (!div) return { ok: false, why: 'nodiv' };
    // 同一部门同一岗位只能有一个
    for (i = 0; i < co.managers.length; i++) {
      if (co.managers[i].role === role && co.managers[i].divId === div.id) return { ok: false, why: 'occupied' };
    }
    var p = this._genPerson(role);
    var fee = p.salary * 3;
    if (s.cash < fee) return { ok: false, why: 'cash' };
    s.cash -= fee;
    this.pools.household += fee;
    var m = { id: 'M' + (co.managers.length + 1), role: role, divId: div.id, person: p };
    co.managers.push(m);
    this._news('「' + co.name + '」聘任 ' + p.name + ' 为' + ROLE_ZH[role] + '（' + div.name + '）。',
      co.name + ' hired ' + p.nameEn + ' as ' + ROLE_EN[role] + ' (' + div.name + ').', 'company', 2, s.id);
    return { ok: true, m: m };
  };
  // 解聘经理/组长（赔偿两个月薪水）
  World.prototype.coFireManager = function (mid) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    for (var i = 0; i < co.managers.length; i++) {
      if (co.managers[i].id !== mid) continue;
      var m = co.managers[i];
      var sev = m.person.salary * 2;
      s.cash -= Math.min(Math.max(0, s.cash), sev);
      this.pools.household += Math.min(Math.max(0, s.cash), sev);
      co.managers.splice(i, 1);
      this._news('「' + co.name + '」解聘' + ROLE_ZH[m.role] + ' ' + m.person.name + '。',
        co.name + ' dismissed ' + ROLE_EN[m.role] + ' ' + m.person.nameEn + '.', 'company', 2, s.id);
      return { ok: true };
    }
    return { ok: false, why: 'gone' };
  };

  // ---------------- 部门（可新建/改名/合并/撤销）
  Company.prototype.divisionsOf = function (group) {
    var out = [];
    for (var i = 0; i < this.divisions.length; i++) {
      var d = this.divisions[i];
      if (group && DEPT_TYPES[d.key] && DEPT_TYPES[d.key].group !== group) continue;
      if (group === 'all') out.push(d);
      else if (!group || DEPT_TYPES[d.key].group === group) out.push(d);
    }
    return out;
  };
  // 部门等级 = 1 + 人数/10（最多 5 级），等级越高该部门的效果越强
  Company.prototype.divLevel = function (d) {
    return Math.max(1, Math.min(5, 1 + Math.floor((d.staff || 0) / 10)));
  };
  Company.prototype.groupBoost = function (group) {
    var v = 1;
    for (var i = 0; i < this.divisions.length; i++) {
      var d = this.divisions[i], t = DEPT_TYPES[d.key];
      if (!t || t.group !== group) continue;
      var lvl = this.divLevel(d);
      if (t.quality) v *= 1 + t.quality * lvl * 0.5;
      if (t.sales) v *= 1 + t.sales * lvl * 0.5;
      if (t.prod) v *= 1 + t.prod * lvl * 0.5;
    }
    return v;
  };
  Company.prototype.deptCash = function () {
    var v = 0;
    for (var i = 0; i < this.divisions.length; i++) v += Math.max(0, this.divisions[i].cash || 0);
    return v;
  };
  // 某个岗位是否已经解锁（对应部门建起来才能任命）
  Company.prototype.roleUnlocked = function (roleId) {
    var rd = ROLE_DEF[roleId];
    if (!rd) return false;
    if (rd.tier === 1) return true;
    if (!rd.needDept) return true;
    for (var i = 0; i < this.divisions.length; i++) {
      var t = DEPT_TYPES[this.divisions[i].key];
      if (t && t.group === rd.needDept) return true;
    }
    return false;
  };

  // ---------------- 股权权力：股东大会与董事会
  // 持股比例决定你能干什么：5% 提案、10% 召集、30% 否决、51% 控制、67% 特别决议
  var SHARE_POWERS = [
    { pct: 0.67, key: 'special', zh: '特别决议权', en: 'Special resolution', desc: '修改章程、合并分立、重大资产处置', descEn: 'Amend the charter, merge, spin off or sell major assets' },
    { pct: 0.51, key: 'control', zh: '控制权', en: 'Control', desc: '一般决议一锤定音，任免董事会', descEn: 'Ordinary resolutions pass alone; appoints the board' },
    { pct: 0.30, key: 'veto', zh: '否决权', en: 'Veto', desc: '可否决增发、并购、回购', descEn: 'Can veto issuance, takeover and buybacks' },
    { pct: 0.10, key: 'call', zh: '召集权', en: 'Call EGM', desc: '可召集临时股东大会', descEn: 'Can call an extraordinary general meeting' },
    { pct: 0.05, key: 'propose', zh: '提案权', en: 'Propose', desc: '可向股东大会提交议案', descEn: 'Can put proposals to the general meeting' }
  ];
  World.prototype.coStake = function () {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return 0;
    return this.player.pos(s) / Math.max(1, s.shares);
  };
  World.prototype.coPowers = function () {
    var pct = this.coStake(), out = [];
    for (var i = 0; i < SHARE_POWERS.length; i++) {
      if (pct >= SHARE_POWERS[i].pct - 1e-9) out.push(SHARE_POWERS[i]);
    }
    return out;
  };
  World.prototype.coSeats = function () {
    return Math.round(this.coStake() * 9);   // 董事会 9 席，按持股比例分配
  };
  // 股东大会表决：按持股计票，NPC 的态度取决于性格
  World.prototype.coVote = function (kind) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    var yes = 0, no = 0, i;
    var add = function (agent, qty, favour) {
      if (qty <= 0) return;
      if (favour) yes += qty; else no += qty;
    };
    // 自己
    add(this.player, this.player.pos(s), true);
    // NPC
    for (i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      var q = n.pos(s);
      if (q <= 0) continue;
      var favour;
      // 不同议案，不同人站在不同边：增发稀释老股东，回购和并购则看是不是"壮大公司"
      var base;
      if (kind === 'raise') base = 0.38;
      else if (kind === 'buyback') base = 0.66;
      else if (kind === 'acquire') base = 0.52;
      else base = 0.55;
      if (n.archKey === 'founder') favour = this.rng() < base * 0.85;
      else if (n.archKey === 'index') favour = this.rng() < 0.5;
      else if (n.archKey === 'whale') favour = this.rng() < base * 0.7;
      else if (n.p && n.p.rv > 0.6) favour = this.rng() < base * 0.7;
      else favour = this.rng() < base;
      add(n, q, favour);
    }
    // 基金
    for (i = 0; i < this.funds.length; i++) {
      var f = this.funds[i], fq = f.pos(s);
      if (fq > 0) add(f, fq, this.rng() < 0.55);
    }
    var total = yes + no;
    var pct = total > 0 ? yes / total : 0;
    var passed = total > 0 && pct > 0.5;
    co.votes = co.votes || [];
    co.votes.unshift({ day: this.day, kind: kind, yes: yes, no: no, pct: pct, passed: passed });
    if (co.votes.length > 12) co.votes.pop();
    return { ok: true, passed: passed, pct: pct, yes: yes, no: no };
  };
  // 需要表决的资本运作：控股 51% 以上直接通过
  World.prototype._needVote = function (kind) {
    var pct = this.coStake();
    if (pct >= 0.51) return { ok: true, passed: true, auto: true, pct: 1 };
    var v = this.coVote(kind);
    return v;
  };

  World.prototype.coAddDivision = function (key, name) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    var t = DEPT_TYPES[key];
    if (!t) return { ok: false, why: 'role' };
    if (co.divisions.length >= DIV_MAX) return { ok: false, why: 'max' };
    // 控股 51% 以上基本一锤定音；不够就要过股东会
    var stake = this.player.pos(s) / Math.max(1, s.shares);
    if (stake < 0.51 && this.rng() < 0.45) return { ok: false, why: 'vote' };
    var cost = 300000000;   // 开一个部门 300 万
    if (s.cash < cost) return { ok: false, why: 'cash' };
    s.cash -= cost;
    this.pools.household += cost;
    var d = {
      id: 'D' + (co.divSeq = (co.divSeq || 0) + 1),
      key: key, name: name || t.zh, level: 1,
      budget: 0, staff: 0, cash: 0, day: this.day
    };
    co.divisions.push(d);
    this._news('「' + co.name + '」新设' + d.name + '。', co.name + ' established a new department.', 'company', 2, s.id);
    return { ok: true, div: d };
  };

  World.prototype.coRenameDivision = function (id, name) {
    var co = this.co; if (!co) return { ok: false, why: 'noco' };
    for (var i = 0; i < co.divisions.length; i++) {
      if (co.divisions[i].id === id) {
        var nm = (name || '').trim().slice(0, 12);
        if (!nm) return { ok: false, why: 'name' };
        co.divisions[i].name = nm;
        return { ok: true };
      }
    }
    return { ok: false, why: 'gone' };
  };

  World.prototype.coCloseDivision = function (id) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    for (var i = 0; i < co.divisions.length; i++) {
      if (co.divisions[i].id !== id) continue;
      var d = co.divisions[i];
      if (co.divisions.length <= 1) return { ok: false, why: 'last' };
      var sev = Math.min(d.staff || 0, 999) * 300000;   // 遣散费
      s.cash -= Math.min(Math.max(0, s.cash), sev);
      this.pools.household += Math.min(Math.max(0, s.cash), sev);
      co.divisions.splice(i, 1);
      this._news('「' + co.name + '」撤销' + d.name + '。', co.name + ' closed a department.', 'company', 2, s.id);
      return { ok: true };
    }
    return { ok: false, why: 'gone' };
  };

  World.prototype.coMergeDivision = function (keepId, dropId) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    if (keepId === dropId) return { ok: false, why: 'same' };
    var keep = null, drop = null, di = -1;
    for (var i = 0; i < co.divisions.length; i++) {
      if (co.divisions[i].id === keepId) keep = co.divisions[i];
      if (co.divisions[i].id === dropId) { drop = co.divisions[i]; di = i; }
    }
    if (!keep || !drop) return { ok: false, why: 'gone' };
    keep.staff = (keep.staff || 0) + (drop.staff || 0);
    keep.cash = (keep.cash || 0) + (drop.cash || 0);
    keep.budget = (keep.budget || 0) + (drop.budget || 0);
    co.divisions.splice(di, 1);
    this._news('「' + co.name + '」将' + drop.name + '并入' + keep.name + '。',
      co.name + ' merged two departments.', 'company', 2, s.id);
    return { ok: true };
  };

  World.prototype.coSetDivBudget = function (id, amount) {
    var co = this.co; if (!co) return { ok: false, why: 'noco' };
    for (var i = 0; i < co.divisions.length; i++) {
      if (co.divisions[i].id === id || co.divisions[i].key === id) {
        co.divisions[i].budget = Math.max(0, Math.round(amount));
        return { ok: true };
      }
    }
    return { ok: false, why: 'gone' };
  };

  World.prototype.coSetDivStaff = function (id, n) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    var capStaff = Math.max(10, Math.floor((co.capital || 0) / 1e9 * 20));
    n = Math.max(0, Math.min(Math.round(n) || 0, capStaff));
    for (var i = 0; i < co.divisions.length; i++) {
      var dv = co.divisions[i];
      if (dv.id === id || dv.key === id) {   // 同时接受部门 id（'D1'）与部门 key（'rd'/'sales'/'prod'）
        dv.staff = n;
        return { ok: true };
      }
    }
    return { ok: false, why: 'gone' };
  };

  World.prototype._refreshPool = function (co) {    if (co.poolDay === this.day && co.pool.length) return;
    co.poolDay = this.day;
    co.pool = [];
    for (var i = 0; i < 7; i++) {
      var role = ROLES[(this.rng() * ROLES.length) | 0];
      var p = this._genPerson(role);
      p.role = role;
      co.pool.push(p);
    }
  };

  // 针对某个岗位生成/取回 5 位候选人（当天缓存），用于"外部招聘"弹窗
  World.prototype.coPoolFor = function (role, n) {
    var co = this.co;
    if (!co) return [];
    if (!ROLE_DEF[role]) return [];
    if (!co.poolByRole) co.poolByRole = {};
    if (!co.poolDayRole) co.poolDayRole = {};
    if (co.poolDayRole[role] === this.day && co.poolByRole[role] && co.poolByRole[role].length) {
      return co.poolByRole[role];
    }
    co.poolDayRole[role] = this.day;
    var arr = [];
    for (var i = 0; i < (n || 5); i++) {
      var p = this._genPerson(role);
      p.role = role;
      arr.push(p);
    }
    co.poolByRole[role] = arr;
    return arr;
  };

  // 从弹窗候选人里任命（总监走 people，经理/组长走 managers）
  World.prototype.coHireFromPool = function (role, personId, divId) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    var rd = ROLE_DEF[role];
    if (!rd) return { ok: false, why: 'role' };
    var arr = co.poolByRole && co.poolByRole[role];
    var person = null;
    if (arr) for (var i = 0; i < arr.length; i++) if (arr[i].id === personId) person = arr[i];
    if (!person) return { ok: false, why: 'gone' };
    var fee = person.salary * 3;
    if (s.cash < fee) return { ok: false, why: 'cash' };

    if (rd.tier >= 3) {
      // 经理/组长：必须挂到对应部门
      var group = co.roleGroup(role);
      var div = null;
      for (var di = 0; di < co.divisions.length; di++) {
        var t = DEPT_TYPES[co.divisions[di].key];
        if (!t || t.group !== group) continue;
        if (divId && co.divisions[di].id === divId) { div = co.divisions[di]; break; }
        if (!divId && !div) div = co.divisions[di];
      }
      if (!div) return { ok: false, why: 'nodiv' };
      for (di = 0; di < co.managers.length; di++) {
        if (co.managers[di].role === role && co.managers[di].divId === div.id) return { ok: false, why: 'occupied' };
      }
      s.cash -= fee;
      this.pools.household += fee;
      co.managers.push({ id: 'M' + (co.managers.length + 1), role: role, divId: div.id, person: person });
      co.poolByRole[role] = arr.filter(function (x) { return x.id !== person.id; });
      this._news('「' + co.name + '」任命 ' + person.name + ' 为' + ROLE_ZH[role] + '（' + div.name + '）。',
        co.name + ' hired ' + person.nameEn + ' as ' + ROLE_EN[role] + ' (' + div.name + ').', 'company', 2, s.id);
      return { ok: true, person: person, isManager: true };
    }

    if (co.people[role]) return { ok: false, why: 'occupied' };
    s.cash -= fee;
    this.pools.household += fee;
    co.people[role] = person;
    co.poolByRole[role] = arr.filter(function (x) { return x.id !== person.id; });
    this._news('「' + co.name + '」任命 ' + person.name + ' 为' + ROLE_ZH[role] + '。',
      co.name + ' hired ' + person.nameEn + ' as ' + ROLE_EN[role] + '.', 'company', 2, s.id);
    return { ok: true, person: person };
  };

  World.prototype.coHirePerson = function (role, personId) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    if (ROLES.indexOf(role) < 0) return { ok: false, why: 'role' };
    var person = null;
    for (var i = 0; i < co.pool.length; i++) if (co.pool[i].id === personId) person = co.pool[i];
    if (!person) return { ok: false, why: 'gone' };
    var fee = person.salary * 3;                 // 三个月薪水当猎头费
    if (s.cash < fee) return { ok: false, why: 'cash' };
    s.cash -= fee;
    this.pools.household += fee;
    co.people[role] = person;
    co.pool = co.pool.filter(function (x) { return x.id !== person.id; });
    this._news('「' + co.name + '」任命 ' + person.name + ' 为' + ROLE_ZH[role] + '（' +
      EDU_NAMES[person.edu][0] + '·' + person.exp + '年经验）。',
      co.name + ' appointed ' + person.nameEn + ' as ' + ROLE_EN[role] + '.', 'company', 2, s.id);
    return { ok: true, person: person };
  };

  World.prototype.coFirePerson = function (role) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s || !co.people[role]) return { ok: false, why: 'none' };
    var p = co.people[role];
    var pay = Math.min(Math.max(0, s.cash), p.salary * 2);   // 两个月补偿
    s.cash -= pay;
    this.pools.household += pay;
    delete co.people[role];
    return { ok: true };
  };

  // 调动：可以把任何人放到任何岗位（哪怕他没应聘过）。
  // 层级跨度越大 / 能力越不匹配，越可能当场辞职。
  World.prototype.coTransfer = function (personId, toRole) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    if (!ROLE_DEF[toRole]) return { ok: false, why: 'role' };
    var from = null, person = null;
    for (var rk in co.people) {
      if (co.people[rk] && co.people[rk].id === personId) { from = rk; person = co.people[rk]; }
    }
    if (!person) return { ok: false, why: 'gone' };
    if (from === toRole) return { ok: false, why: 'same' };
    if (co.people[toRole]) return { ok: false, why: 'occupied' };

    var jump = Math.abs((ROLE_DEF[toRole].tier || 3) - (ROLE_DEF[from].tier || 3));
    var fit = Math.min(1, Math.max(0, person.abil - 0.45));
    var quit = (0.10 + 0.18 * jump) * (1 - fit * 0.5) * (person.quitMul || 1);
    if (this.rng() < quit) {
      delete co.people[from];
      this._news('「' + co.name + '」' + person.name + ' 拒绝调任' + ROLE_ZH[toRole] + '，当场辞职。',
        co.name + ': ' + person.nameEn + ' refused the transfer and quit.', 'bad', 2, s.id);
      return { ok: false, why: 'quit' };
    }
    delete co.people[from];
    co.people[toRole] = person;
    this._news('「' + co.name + '」' + person.name + ' 由' + ROLE_ZH[from] + '调任' + ROLE_ZH[toRole] + '。',
      co.name + ': ' + person.nameEn + ' moved from ' + ROLE_EN[from] + ' to ' + ROLE_EN[toRole] + '.', 'company', 2, s.id);
    return { ok: true, person: person };
  };

  // 薪资换股权：把某个管理岗的一部分薪水换成受限股（10 年内不能卖）
  World.prototype.coEquitySwap = function (role, pct) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s || !co.people[role]) return { ok: false, why: 'none' };
    pct = Math.max(0, Math.min(0.5, pct));
    var p = co.people[role];
    if (pct <= 0) { p.equityPct = 0; p.salary = p.salaryFull || p.salary; return { ok: true, pct: 0 }; }
    if (!p.salaryFull) p.salaryFull = p.salary;
    var annual = p.salaryFull * 4;                 // 年薪（分）
    var value = Math.round(annual * pct);          // 换成股票的金额
    var price = Math.max(1, s.price);
    var shares = Math.floor(value / price / LOT) * LOT;
    if (shares <= 0) return { ok: false, why: 'small' };
    p.equityPct = pct;
    p.salary = Math.round(p.salaryFull * (1 - pct));
    p.equityShares = (p.equityShares || 0) + shares;
    p.lockUntil = this.day + 2500;                 // 约十年
    s.shares += shares;                            // 增发用于员工持股
    this._news('「' + co.name + '」与' + p.name + '达成协议：' + Math.round(pct * 100) + '% 薪水转为 ' +
      (shares / 10000).toFixed(1) + ' 万股受限股，十年内不得出售。',
      co.name + ': ' + p.nameEn + ' swapped ' + Math.round(pct * 100) + '% of pay for ' +
      (shares / 10000).toFixed(1) + '0k restricted shares (10-year lock).', 'company', 2, s.id);
    return { ok: true, pct: pct, shares: shares };
  };

  // 每月：自动补位 / 晋升 / 离职
  World.prototype._peopleMonthly = function () {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return;
    if (!co.auto) co.auto = {};
    var i, r, p;
    // 1) 自动补位：没人管、且玩家没锁死的岗位，从下级晋升或外部招聘
    for (i = 0; i < ROLE_TREE.length; i++) {
      r = ROLE_TREE[i];
      if (co.people[r.id]) continue;
      if (co.auto[r.id] === false) continue;
      if (r.id === 'ceo' && co.auto.ceo === false) continue;
      var chance = r.tier >= 3 ? 0.35 : 0.18;
      if (this.rng() > chance) continue;
      // 先看同一部门有没有可晋升的下级
      var cand = null, candRole = null;
      for (var rk in co.people) {
        var q = ROLE_DEF[rk];
        if (!q || q.dept !== r.dept) continue;
        if ((q.tier || 3) <= (r.tier || 3)) continue;
        if (!cand || co.people[rk].abil > cand.abil) { cand = co.people[rk]; candRole = rk; }
      }
      if (cand) {
        delete co.people[candRole];
        co.people[r.id] = cand;
        this._news('「' + co.name + '」' + cand.name + ' 由' + ROLE_ZH[candRole] + '晋升为' + ROLE_ZH[r.id] + '。',
          co.name + ': ' + cand.nameEn + ' promoted to ' + ROLE_EN[r.id] + '.', 'company', 2, s.id);
      } else if (s.cash > 30000000) {
        var np = this._genPerson(r.id);
        co.people[r.id] = np;
        s.cash -= np.salary * 3;
        this.pools.household += np.salary * 3;
      }
    }
    // 2) 主动离职：能力越强、性格越不安分越容易走
    for (var rk2 in co.people) {
      p = co.people[rk2];
      if (!p) continue;
      var base = 0.006 * (p.quitMul || 1) * (0.6 + p.abil * 0.8);
      if (p.equityPct > 0) base *= 0.25;      // 拿了股权的人更稳
      if (this.rng() < base) {
        delete co.people[rk2];
        this._news('「' + co.name + '」' + ROLE_ZH[rk2] + ' ' + p.name + ' 递交辞呈。',
          co.name + ': ' + ROLE_EN[rk2] + ' ' + p.nameEn + ' resigned.', 'bad', 2, s.id);
      }
    }
  };

  World.prototype.coSetBudget = function (dept, amount) {
    var co = this.co;
    if (!co || !(dept in co.deptBudget)) return { ok: false, why: 'noco' };
    co.deptBudget[dept] = Math.max(0, Math.round(amount));
    return { ok: true };
  };
  World.prototype.coSetDeptStaff = function (dept, cnt) {
    var co = this.co;
    if (!co || !(dept in co.deptStaff)) return { ok: false, why: 'noco' };
    co.deptStaff[dept] = Math.max(0, Math.floor(cnt));
    return { ok: true };
  };
  World.prototype.coSetReport = function (mode) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    co.reportMode = mode === 'inflate' ? 'inflate' : 'fair';
    return { ok: true };
  };
  World.prototype.coSetTax = function (plan, evade) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    co.taxPlan = !!plan;
    co.taxEvade = !!evade;
    if (co.taxEvade) co.exposure += 0.02;
    return { ok: true };
  };

  // 每年一次：各部门的随机事件
  World.prototype._companyAnnual = function () {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return;
    var roll = this.rng();
    // 税务稽查：违规积累越高越可能被查，补税 + 罚款
    if (co.exposure > 0 && this.rng() < co.exposure) {
      var fine = Math.round(co.evaded * 1.5);
      var pay = Math.min(Math.max(0, s.cash), fine);
      s.cash -= pay;
      this.pools.household += pay;
      co.fined += pay;
      co.evaded = 0;
      co.exposure = Math.max(0, co.exposure - 0.15);
      this._news('「' + co.name + '」被税务部门稽查，补缴税款与罚款合计 ' + (pay / 1e6).toFixed(0) + ' 万元。',
        co.name + ' was audited; back taxes and fines cost ' + (pay / 1e8).toFixed(1) + 'M yuan.', 'bad', 1, s.id);
      s.sentiment = Math.max(-2.5, s.sentiment - 0.6);
      return;
    }
    if (roll < 0.22) {
      // 研发突破
      co.rnd += Math.round(co.capital * 0.08);
      this._news('「' + co.name + '」研发团队取得突破，产品力提升。',
        co.name + ' R&D broke through; product strength up.', 'good', 1, s.id);
      s.sentiment = Math.min(2.5, s.sentiment + 0.35);
    } else if (roll < 0.40) {
      // 核心人员被挖走
      var roles = ROLES.filter(function (r) { return !!co.people[r]; });
      if (roles.length) {
        var r0 = roles[(this.rng() * roles.length) | 0];
        var gone = co.people[r0];
        delete co.people[r0];
        this._news('「' + co.name + '」' + ROLE_ZH[r0] + ' ' + gone.name + ' 被同行挖走。',
          co.name + "\'s " + ROLE_EN[r0] + ' left for a rival.', 'bad', 2, s.id);
        s.sentiment = Math.max(-2.5, s.sentiment - 0.25);
      }
    } else if (roll < 0.56) {
      // 生产事故
      var loss = Math.round(co.capital * 0.03);
      var paid = Math.min(Math.max(0, s.cash), loss);
      s.cash -= paid;
      this.pools.household += paid;   // 赔偿/整改支出流向居民部门
      this._news('「' + co.name + '」生产线发生事故，停产整顿。',
        co.name + ' suffered a plant accident and halted production.', 'bad', 1, s.id);
      s.sentiment = Math.max(-2.5, s.sentiment - 0.45);
    } else if (roll < 0.70) {
      // 市场部拿到大单
      co.contracts.push({ title: { zh: '年度框架协议', en: 'Annual framework deal' }, perQ: Math.round(co.capital * 0.05), quarters: 4, left: 4, cust: null });
      this._news('「' + co.name + '」签下年度框架协议。', co.name + ' signed an annual framework deal.', 'good', 1, s.id);
    } else if (roll < 0.80) {
      // 人事丑闻
      co.exposure += 0.08;
      s.sentiment = Math.max(-2.5, s.sentiment - 0.2);
      this._news('「' + co.name + '」被曝人事丑闻，管理层动荡。',
        co.name + ' hit by an HR scandal.', 'gossip', 3, s.id);
    }
  };

  // ---------------- 资本运作：借钱、回购、并购
  World.prototype.coBorrow = function (amount) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    amount = Math.round(amount);
    if (!(amount > 0)) return { ok: false, why: 'amount' };
    var assets = co.capital + Math.max(0, s.cash);
    var maxDebt = Math.round(assets * 0.6) - co.debt;
    if (maxDebt <= 0) return { ok: false, why: 'limit' };
    if (amount > maxDebt) amount = maxDebt;
    var pool = Math.max(0, this.pools.household);
    if (pool <= 0) return { ok: false, why: 'nolender' };
    if (amount > pool) amount = pool;
    this.pools.household -= amount;
    s.cash += amount;
    co.debt += amount;
    this._news('「' + co.name + '」向银行借款 ' + (amount / 1e6).toFixed(0) + ' 万元，负债 ' + (co.debt / 1e6).toFixed(0) + ' 万元。',
      co.name + ' borrowed ' + (amount / 1e8).toFixed(1) + 'M yuan; total debt ' + (co.debt / 1e8).toFixed(1) + 'M.', 'company', 2, s.id);
    return { ok: true, amount: amount, debt: co.debt };
  };

  World.prototype.coRepay = function (amount) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    amount = Math.round(amount);
    if (!(amount > 0) || co.debt <= 0) return { ok: false, why: 'amount' };
    amount = Math.min(amount, co.debt, Math.max(0, s.cash));
    if (amount <= 0) return { ok: false, why: 'cash' };
    s.cash -= amount;
    co.debt -= amount;
    this.pools.household += amount;
    return { ok: true, amount: amount, debt: co.debt };
  };

  // 回购：向全体股东按比例回购并注销，股本变小、每股收益变高
  World.prototype.coBuyback = function (amount) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    if (this.day < co.buybackCd) return { ok: false, why: 'cooldown', days: co.buybackCd - this.day };
    amount = Math.round(amount);
    if (!(amount > 0)) return { ok: false, why: 'amount' };
    amount = Math.min(amount, Math.floor(Math.max(0, s.cash) * 0.8));
    if (amount < 1000000) return { ok: false, why: 'cash' };

    var price = Math.max(1, Math.round(s.price * 1.02));
    var ratio = Math.min(0.20, amount / (price * s.shares));
    var qty = Math.floor((s.shares * ratio) / LOT) * LOT;
    if (qty < LOT) return { ok: false, why: 'amount' };

    // 按持股比例向所有股东回购
    var spent = 0, self = this;
    function take(agent) {
      var have = agent.pos ? agent.pos(s) : 0;
      if (have <= 0) return;
      var sell = Math.min(have, Math.floor((have * qty) / s.shares / 1) * 1);
      sell = Math.floor(sell / LOT) * LOT;
      if (sell <= 0) return;
      agent.cash += sell * price;
      self._addPos(agent, s, -sell, price);
      spent += sell * price;
    }
    take(this.player);
    for (var i = 0; i < this.npcs.length; i++) if (!this.npcs[i].dead) take(this.npcs[i]);
    for (i = 0; i < this.funds.length; i++) take(this.funds[i]);
    if (this.fund) take(this.fund);

    if (spent <= 0) return { ok: false, why: 'amount' };
    s.shares -= Math.floor(spent / price / LOT) * LOT;
    s.floatShares = Math.max(LOT, (s.floatShares || s.shares) - Math.floor(spent / price / LOT) * LOT);
    s.cash -= spent;
    co.buybackCd = this.day + 21;
    this._news('「' + co.name + '」回购并注销 ' + (spent / price / 1e4).toFixed(0) + ' 万股，耗资 ' + (spent / 1e6).toFixed(0) + ' 万元。',
      co.name + ' bought back and cancelled shares for ' + (spent / 1e8).toFixed(1) + 'M yuan.', 'company', 1, s.id);
    return { ok: true, spent: spent, shares: s.shares };
  };

  // ------ 并购：不是一键买下，而是"董事会决议 → 谈判期 → 分批吸筹 → 董事会整合"
  var ACQ_NEGO_DAYS = 42;          // 谈判期（约两个月）
  var ACQ_MIN_MONTHS = 6;          // 谈判+吸筹至少六个月，除非体量差 10 倍以上

  World.prototype.coAcqEstimate = function (stockId, targetPct) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return null;
    var t = this.byId.get(stockId);
    if (!t || t.removed || t.id === s.id) return null;
    var pct = clamp(targetPct, 0.05, 1);
    var selfCap = s.price * (s.shares || 1);
    var tCap = t.price * (t.shares || 1);
    var fast = tCap * 10 <= selfCap;                     // 蛇吞象之外的小鱼，可以快
    var months = fast ? 1 : Math.max(ACQ_MIN_MONTHS, Math.round(4 + pct * 8));
    var premium = 1.12 + 0.55 * pct;                     // 5% 溢价 1.15，100% 溢价 1.67
    var price = Math.max(1, Math.round(t.price * premium));
    var cost = Math.round(Math.floor((t.shares * pct) / LOT) * LOT) * price;
    return {
      pct: pct, price: price, cost: cost, premium: premium,
      days: months * 21, months: months, fast: fast,
      affordable: s.cash >= cost, targetCap: tCap, selfCap: selfCap
    };
  };

  World.prototype.coAcquireStart = function (stockId, targetPct) {
    var co = this.co, s = co && this.byId.get(co.stockId);
    if (!co || !s) return { ok: false, why: 'noco' };
    var est = this.coAcqEstimate(stockId, targetPct);
    if (!est) return { ok: false, why: 'target' };
    for (var k = 0; k < co.deals.length; k++) {
      var d0 = co.deals[k];
      if (d0.stockId === stockId && d0.status !== 'done' && d0.status !== 'cancelled')
        return { ok: false, why: 'busy' };
    }
    if (!est.affordable) return { ok: false, why: 'cash', need: est.cost };
    // 持股不够一半时，先过董事会；够了一锤定音
    if (this.coStake() < 0.51) {
      var vv = this.coVote('acquire');
      if (!vv.passed) return { ok: false, why: 'vote', yes: vv.yes, total: vv.total };
    }
    var t = this.byId.get(stockId);
    var bk = est.days > ACQ_NEGO_DAYS ? ACQ_NEGO_DAYS : Math.round(est.days * 0.4);
    var deal = {
      id: 'A' + (++co.acqSeq), stockId: stockId, targetPct: est.pct,
      price: est.price, cost: est.cost, spent: 0, boughtQty: 0,
      dayStart: this.day, negoDays: bk, buyDays: Math.max(10, est.days - bk),
      status: 'nego', paused: 0, events: 0, months: est.months, fast: est.fast
    };
    co.deals.push(deal);
    this._news('「' + co.name + '」董事会通过决议：拟以每股 ' + (est.price / 100).toFixed(2) + ' 元收购「' + t.zh +
      '」' + (est.pct * 100).toFixed(0) + '% 股份，预计 ' + est.months + ' 个月完成。',
      co.name + ' board approved a bid for ' + (est.pct * 100).toFixed(0) + '% of ' + t.en +
      ' at ' + (est.price / 100).toFixed(2) + ', expected in ' + est.months + ' months.',
      'company', 1, co.stockId);
    return { ok: true, deal: deal };
  };

  // 每天推进一次：谈判倒计时 / 从股东手里吸筹 / 随机事件
  World.prototype._acqStep = function () {
    var co = this.co;
    if (!co || !co.deals || !co.deals.length) return;
    var s = this.byId.get(co.stockId);
    if (!s) return;
    var self = this;
    for (var k = 0; k < co.deals.length; k++) {
      var d = co.deals[k];
      if (d.status === 'done' || d.status === 'cancelled' || d.status === 'failed') continue;
      var t = this.byId.get(d.stockId);
      if (!t || t.removed) { d.status = 'failed'; continue; }

      if (d.paused > 0) { d.paused--; continue; }

      // 谈判期：不花钱，只走时间；期间可能出状况
      if (d.status === 'nego') {
        if (this.rng() < 0.03) {
          d.events++;
          if (this.rng() < 0.5) { d.paused = 5 + Math.floor(this.rng() * 10); this._news('「' + t.zh + '」就收购要约向监管问询，交易暂停。', t.en + ' seeks regulatory review; talks paused.', 'company', 2, t.id); }
          else { d.price = Math.round(d.price * 1.06); this._news('「' + t.zh + '」大股东要求提高报价，收购价上调 6%。', t.en + ' holders demand a higher price (+6%).', 'company', 2, t.id); }
        }
        d.negoDays--;
        if (d.negoDays <= 0) {
          d.status = 'buy';
          this._news('「' + co.name + '」与「' + t.zh + '」达成初步协议，进入要约收购阶段。', co.name + ' and ' + t.en + ' reached a tentative deal.', 'company', 1, co.stockId);
        }
        continue;
      }

      // 吸筹期：每天从全体股东手里按比例买一小口
      var wantQty = Math.floor((t.shares * d.targetPct) / d.buyDays / LOT) * LOT;
      if (wantQty <= 0) wantQty = LOT;
      var dayCost = wantQty * d.price;
      if (s.cash < dayCost) { d.status = 'stalled'; if (d.events < 99) d.events++; continue; }
      var bought = 0, paid = 0;
      function take(agent) {
        if (bought >= wantQty) return;
        var have = agent.pos ? agent.pos(t) : 0;
        if (have <= 0) return;
        var q = Math.floor((have * 0.12) / LOT) * LOT;
        if (q <= 0) q = 0;
        if (q > have) q = have;
        if (q > wantQty - bought) q = Math.floor((wantQty - bought) / LOT) * LOT;
        if (q <= 0) return;
        agent.cash += q * d.price;
        self._addPos(agent, t, -q, d.price);
        bought += q; paid += q * d.price;
      }
      take(this.player);
      for (var i = 0; i < this.npcs.length; i++) if (!this.npcs[i].dead) take(this.npcs[i]);
      for (i = 0; i < this.funds.length; i++) take(this.funds[i]);
      if (this.fund) take(this.fund);

      if (bought > 0) {
        s.cash -= paid;
        d.spent += paid;
        d.boughtQty += bought;
        co._addHold(t.id, bought, paid);
        t.price = Math.max(1, Math.round(t.price * 1.002));
      } else {
        d.status = 'stalled';
      }

      // 吸筹期随机事件
      if (this.rng() < 0.04) {
        d.events++;
        var roll = this.rng();
        if (roll < 0.35) {
          d.price = Math.round(d.price * 1.08);
          this._news('竞购方插足「' + t.zh + '」，收购价被迫上调 8%。', 'A rival bidder emerged for ' + t.en + '; price up 8%.', 'company', 2, t.id);
        } else if (roll < 0.6) {
          d.paused = 3 + Math.floor(this.rng() * 8);
          this._news('「' + t.zh + '」管理层公开反对收购，进程暂缓。', t.en + ' management publicly opposes the deal.', 'company', 2, t.id);
        } else if (roll < 0.8) {
          t.sentiment = clamp(t.sentiment + 0.25, -1, 1);
          this._news('收购消息推动「' + t.zh + '」股价走强。', 'Takeover talk lifts ' + t.en + '.', 'company', 3, t.id);
        } else {
          this._news('「' + t.zh + '」员工担心裁员，出现小规模停工。', 'Staff at ' + t.en + ' stage a brief walkout over job cuts.', 'company', 3, t.id);
        }
      }

      var heldPct = t.shares > 0 ? d.boughtQty / t.shares : 0;
      if (heldPct >= d.targetPct - 0.002 || d.buyDays-- <= 0) {
        d.status = 'done';
        var pctNow = co.holdPct(t.id);
        if (pctNow >= 0.51) {
          t.controlled = true;
          co.acq.push({ stockId: t.id, stake: pctNow, cost: d.spent, day: this.day });
          co.pendingBoard.push({ stockId: t.id, day: this.day, done: false });
          this._news('「' + co.name + '」完成对「' + t.zh + '」的收购，持股 ' + (pctNow * 100).toFixed(1) + '%，成为控股股东。',
            co.name + ' completed the takeover of ' + t.en + ', holding ' + (pctNow * 100).toFixed(1) + '%.',
            'company', 1, co.stockId);
        } else {
          this._news('「' + co.name + '」完成对「' + t.zh + '」的财务投资，持股 ' + (pctNow * 100).toFixed(1) + '%。',
            co.name + ' finished building a ' + (pctNow * 100).toFixed(1) + '% stake in ' + t.en + '.',
            'company', 2, co.stockId);
        }
      }
    }
  };

  // 控股之后开董事会：三个选项，各有代价
  World.prototype.coBoardMeet = function (stockId, choice) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    var t = this.byId.get(stockId);
    var s = this.byId.get(co.stockId);
    if (!t || !s) return { ok: false, why: 'target' };
    for (var i = 0; i < co.pendingBoard.length; i++) {
      if (co.pendingBoard[i].stockId === stockId && !co.pendingBoard[i].done) break;
    }
    if (i >= co.pendingBoard.length) return { ok: false, why: 'none' };
    co.pendingBoard[i].done = true;
    co.pendingBoard[i].choice = choice;
    if (choice === 'integrate') {
      // 派驻管理团队：整合技术，短期股价承压
      t.sentiment = clamp(t.sentiment - 0.2, -1, 1);
      co.rnd += Math.round(t.price * t.shares * 0.05);
      this._news('「' + co.name + '」向「' + t.zh + '」派驻管理团队，技术与渠道开始整合。',
        co.name + ' installed a new management team at ' + t.en + '.', 'company', 2, co.stockId);
      return { ok: true, msg: 'integrate' };
    }
    if (choice === 'keep') {
      // 保持原班人马：分红比例上调，团队稳定
      t.divPayout = 0.5;
      t.sentiment = clamp(t.sentiment + 0.15, -1, 1);
      this._news('「' + co.name + '」宣布保留「' + t.zh + '」原管理层，分红比例上调。',
        co.name + ' keeps ' + t.en + ' management and raises its payout ratio.', 'company', 2, co.stockId);
      return { ok: true, msg: 'keep' };
    }
    // 收紧：抽走一半现金补充母公司，失去人心
    var pull = Math.round(t.cash * 0.5);
    t.cash -= pull;
    s.cash += pull;
    t.sentiment = clamp(t.sentiment - 0.35, -1, 1);
    this._news('「' + co.name + '」将「' + t.zh + '」账上 ' + (pull / 1e6).toFixed(0) + ' 万元调往母公司，子公司士气受挫。',
      co.name + ' swept ' + (pull / 1e8).toFixed(1) + 'M yuan from ' + t.en + '; morale suffers.', 'company', 2, co.stockId);
    return { ok: true, msg: 'squeeze' };
  };

  World.prototype.coDealCancel = function (dealId) {    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    for (var i = 0; i < co.deals.length; i++) {
      var d = co.deals[i];
      if (d.id === dealId && (d.status === 'nego' || d.status === 'buy' || d.status === 'stalled')) {
        d.status = 'cancelled';
        return { ok: true };
      }
    }
    return { ok: false, why: 'none' };
  };

  // ------ 治理：十项可执行动作，每一项都真的改状态
  // 1) 裁员：HR 先出名单，玩家确认后执行
  World.prototype.coLayoffPlan = function (pct) {
    var co = this.co;
    if (!co) return null;
    var p = clamp(pct || 0.1, 0.02, 0.4);
    var cut = { basic: Math.floor((co.head.basic || 0) * p), tech: Math.floor((co.head.tech || 0) * p), engineer: Math.floor((co.head.engineer || 0) * p) };
    var total = cut.basic + cut.tech + cut.engineer;
    if (total <= 0) return null;
    var list = [], i, w, self = this;
    function push(level, n, zh) {
      for (var k = 0; k < n; k++) {
        if (list.length >= 12) return;
        list.push({
          name: ZH_SURNAME[Math.floor(self.rng() * ZH_SURNAME.length)] + ZH_GIVEN[Math.floor(self.rng() * ZH_GIVEN.length)],
          level: level, levelZh: zh,
          wage: level === 'basic' ? co.wage.basic : (level === 'tech' ? co.wage.tech : co.wage.engineer)
        });
      }
    }
    push('basic', cut.basic, '普通员工');
    push('tech', cut.tech, '技术员工');
    push('engineer', cut.engineer, '工程师');
    var save = cut.basic * co.wage.basic + cut.tech * co.wage.tech + cut.engineer * co.wage.engineer;
    var severance = Math.round(save * 0.5);
    return { pct: p, cut: cut, n: total, list: list, saveMonthly: save, severance: severance };
  };

  World.prototype.coLayoff = function (pct) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    var plan = this.coLayoffPlan(pct);
    if (!plan) return { ok: false, why: 'empty' };
    var s = this.byId.get(co.stockId);
    var sev = plan.severance;
    if (s.cash < sev) return { ok: false, why: 'cash', need: sev };
    s.cash -= sev;
    this.pools.household += sev;          // 遣散费流向居民部门，M 不变
    co.head.basic -= plan.cut.basic;
    co.head.tech -= plan.cut.tech;
    co.head.engineer -= plan.cut.engineer;
    co.syncStaff();
    co.happinessPenalty = (co.happinessPenalty || 0) + 10;
    s.sentiment = clamp(s.sentiment - 0.18, -1, 1);
    this._news('「' + co.name + '」宣布裁员 ' + plan.n + ' 人，遣散费 ' + (sev / 1e6).toFixed(0) + ' 万元。',
      co.name + ' laid off ' + plan.n + ' staff with ' + (sev / 1e8).toFixed(1) + 'M yuan in severance.',
      'company', 2, co.stockId);
    return { ok: true, n: plan.n, severance: sev, saveMonthly: plan.saveMonthly };
  };

  // 2) 独立董事：降低违规风险、提升治理
  World.prototype.coIndepDirector = function () {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    if (co.indep) return { ok: false, why: 'owned' };
    var s = this.byId.get(co.stockId);
    var fee = 200000000;  // 200 万元
    if (s.cash < fee) return { ok: false, why: 'cash', need: fee };
    s.cash -= fee; this.pools.household += fee;
    co.indep = true;
    co.exposure = Math.max(0, (co.exposure || 0) - 0.05);
    this._news('「' + co.name + '」聘请独立董事，公司治理结构进一步完善。', co.name + ' appointed an independent director.', 'company', 3, co.stockId);
    return { ok: true };
  };

  // 3) 更换审计机构：违规风险打四折
  World.prototype.coChangeAuditor = function () {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    var s = this.byId.get(co.stockId);
    var fee = 50000000;   // 50 万元
    if (s.cash < fee) return { ok: false, why: 'cash', need: fee };
    s.cash -= fee; this.pools.household += fee;
    co.exposure = Math.max(0, (co.exposure || 0) * 0.4);
    co.auditorDay = this.day;
    this._news('「' + co.name + '」改聘新的审计机构。', co.name + ' switched auditors.', 'company', 3, co.stockId);
    return { ok: true };
  };

  // 4) 设立工会：幸福度 +6，人力成本 +2%
  World.prototype.coUnion = function () {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    if (co.union) return { ok: false, why: 'owned' };
    co.union = true;
    this._news('「' + co.name + '」成立工会，员工诉求有了正式渠道。', co.name + ' recognized a labor union.', 'company', 3, co.stockId);
    return { ok: true };
  };

  // 5) 员工持股计划：增发 1% 给管理层与核心员工，短期稀释、长期稳定
  World.prototype.coEsop = function (pct) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    var s = this.byId.get(co.stockId);
    var p = clamp(pct || 0.01, 0.005, 0.05);
    if (this.day < (co.esopDay || 0)) return { ok: false, why: 'cooldown', days: co.esopDay - this.day };
    var qty = Math.floor((s.shares * p) / LOT) * LOT;
    if (qty <= 0) return { ok: false, why: 'small' };
    s.shares += qty;
    s.floatShares = (s.floatShares || s.shares) + qty;
    co.esopDay = this.day + 250;
    co.happinessPenalty = Math.max(0, (co.happinessPenalty || 0) - 6);
    this._news('「' + co.name + '」推出员工持股计划，增发 ' + qty.toLocaleString() + ' 股。',
      co.name + ' launched an ESOP, issuing ' + qty.toLocaleString() + ' shares.', 'company', 2, co.stockId);
    return { ok: true, qty: qty };
  };

  // 6) 要约增持：用公司现金从市场上买回股份并注销，间接提高控股比例
  World.prototype.coTender = function (pctOfFloat) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    var s = this.byId.get(co.stockId);
    if (!s) return { ok: false, why: 'noco' };
    var fl = s.floatShares || s.shares;
    var qty = Math.floor((fl * clamp(pctOfFloat || 0.1, 0.02, 0.5)) / LOT) * LOT;
    if (qty <= 0) return { ok: false, why: 'small' };
    var price = Math.round(s.price * 1.03);
    var need = qty * price;
    if (s.cash < need) return { ok: false, why: 'cash', need: need };
    var self = this, done = 0, paid = 0;
    function take(agent) {
      if (done >= qty) return;
      var have = agent.pos ? agent.pos(s) : 0;
      if (have <= 0) return;
      var q = Math.floor((have * 0.2) / LOT) * LOT;
      if (q <= 0) return;
      if (q > qty - done) q = Math.floor((qty - done) / LOT) * LOT;
      if (q <= 0) return;
      agent.cash += q * price;
      self._addPos(agent, s, -q, price);
      done += q; paid += q * price;
    }
    // 不从玩家自己手里收（那等于左手倒右手，还会把自己刚买的持股一起注销掉）
    for (var i = 0; i < this.npcs.length; i++) if (!this.npcs[i].dead) take(this.npcs[i]);
    for (i = 0; i < this.funds.length; i++) take(this.funds[i]);
    if (this.fund) take(this.fund);
    if (done <= 0) return { ok: false, why: 'empty' };
    s.cash -= paid;
    s.shares -= done;
    s.floatShares = Math.max(0, (s.floatShares || 0) - done);
    this._news('「' + co.name + '」以 ' + (price / 100).toFixed(2) + ' 元/股要约回购 ' + done.toLocaleString() + ' 股并注销。',
      co.name + ' tendered for ' + done.toLocaleString() + ' shares at ' + (price / 100).toFixed(2) + ' and cancelled them.',
      'company', 2, co.stockId);
    return { ok: true, qty: done, spent: paid, stake: this.coStake() };
  };

  // 7) 合规培训：把违规风险往下压一档
  World.prototype.coCompliance = function () {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    var s = this.byId.get(co.stockId);
    var fee = 100000000;  // 100 万元
    if (s.cash < fee) return { ok: false, why: 'cash', need: fee };
    s.cash -= fee; this.pools.household += fee;
    co.exposure = Math.max(0, (co.exposure || 0) - 0.03);
    this._news('「' + co.name + '」开展全员合规培训。', co.name + ' ran a company-wide compliance program.', 'company', 3, co.stockId);
    return { ok: true };
  };

  // 8) 投资者关系：花钱做市值管理，短期抬情绪
  World.prototype.coIR = function () {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    var s = this.byId.get(co.stockId);
    var fee = 150000000;  // 150 万元
    if (s.cash < fee) return { ok: false, why: 'cash', need: fee };
    s.cash -= fee; this.pools.household += fee;
    s.sentiment = clamp(s.sentiment + 0.28, -1, 1);
    this._news('「' + co.name + '」召开投资者交流会，机构关注度上升。', co.name + ' hosted an investor day.', 'company', 3, co.stockId);
    return { ok: true };
  };

  // 9) 剥离子公司（回笼资金）
  World.prototype.coSpinOff = function (subId) {
    return this.coCloseSub(subId);
  };

  // 10) 聘请高管之外的"董事长特别助理"，提升决策加成
  World.prototype.coChiefAide = function () {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    if (co.aide) return { ok: false, why: 'owned' };
    var s = this.byId.get(co.stockId);
    var fee = 300000000;
    if (s.cash < fee) return { ok: false, why: 'cash', need: fee };
    s.cash -= fee; this.pools.household += fee;
    co.aide = true;
    this._news('「' + co.name + '」设立董事长特别助理岗位。', co.name + ' created a chief-of-staff role.', 'company', 3, co.stockId);
    return { ok: true };
  };


  // 每月：工资、订单招标、子公司结算
  World.prototype._companyMonthly = function () {
    var co = this.co;
    if (!co) return;
    var s = this.byId.get(co.stockId);
    if (!s) { this.co = null; return; }

    // 员工工资与福利按月从公司账上出，付不出就裁员
    co.syncStaff();
    var wage = co.wageMonthly() + co.benefitMonthly();
    if (s.cash >= wage) {
      s.cash -= wage;
      this.pools.household += wage;   // 工资发到员工（居民部门）
    } else {
      var perWage = Math.max(1, Math.round(wage / Math.max(1, co.staffTotal())));
      var needCut = Math.ceil((wage - s.cash) / perWage);
      var maxCut = Math.max(1, Math.round(co.headTotal() * 0.10));   // 一个月最多裁 10%，别一次清盘
      var cut = Math.min(co.headTotal(), needCut, maxCut);
      var left = cut, order = ['basic', 'tech', 'engineer'];
      for (var oi = 0; oi < order.length && left > 0; oi++) {
        var take = Math.min(co.head[order[oi]], left);
        co.head[order[oi]] -= take;
        left -= take;
      }
      co.syncStaff();
      var paidPart = Math.min(wage, s.cash);
      s.cash = Math.max(0, s.cash - paidPart);        // 只扣真的付出去的那部分
      this.pools.household += Math.max(0, paidPart);
      if (cut > 0) {
        this._news('「' + co.name + '」资金周转不灵，裁员 ' + cut + ' 人。',
          '"' + co.name + '" missed payroll and laid off ' + cut + ' staff.', 'company');
      }
    }
    this._refreshOffers(co);
    this._peopleMonthly();
  };

  // 订单类型决定竞标看重什么：政府看产品力、大企业看生产力、社会组织看幸福度、高科技看研发力
  // 订单类型决定竞标看重什么，同时决定"这一单长什么样"
  // scale: 合同金额相对注册资本的范围；quarters: 执行季度；staff: 需要的人手
  var ORDER_TYPES = [
    { key: 'gov', zh: '政府采购 / 军工订单', en: 'Government / defence order',
      w: { product: 0.60, productivity: 0.15, rd: 0.10, happy: 0.15 },
      scale: [0.12, 0.34], quarters: [2, 5], staff: [60, 260], q: [1.10, 1.85], maxStage: 4,
      titles: [
        ['省级政务云平台一期采购', 'Provincial e-government cloud, phase one'],
        ['某部装备配套件定点采购', 'Fixed-point supply for a defence programme'],
        ['城市轨道交通信号系统采购', 'Metro signalling system procurement'],
        ['应急指挥系统升级改造', 'Emergency command system upgrade'],
        ['国家储备物资年度采购', 'Annual strategic-reserve procurement'],
        ['智慧口岸通关设备采购', 'Smart port clearance equipment']
      ] },
    { key: 'corp', zh: '大型企业批量订单', en: 'Large-volume enterprise order',
      w: { product: 0.25, productivity: 0.55, rd: 0.05, happy: 0.15 },
      scale: [0.15, 0.42], quarters: [2, 6], staff: [100, 400], q: [0.85, 1.40], maxStage: 4,
      titles: [
        ['整车厂年度零部件框架协议', 'Annual component framework with an automaker'],
        ['连锁商超全国供货协议', 'National supply agreement with a retail chain'],
        ['数据中心机柜批量交付', 'Bulk delivery of data-centre racks'],
        ['家电品牌代工订单', 'OEM order for a home-appliance brand'],
        ['工程机械液压件长单', 'Long-term order for hydraulic parts'],
        ['新能源电站组件供货', 'Module supply for a renewable project']
      ] },
    { key: 'soc',  zh: '社会组织 / 公益项目', en: 'Public / social organization',
      w: { product: 0.20, productivity: 0.15, rd: 0.15, happy: 0.50 },
      scale: [0.04, 0.14], quarters: [1, 3], staff: [20, 120], q: [0.60, 1.05], maxStage: 1,
      titles: [
        ['乡村学校照明改造公益项目', 'Rural school lighting charity project'],
        ['社区养老设备捐赠配套', 'Elderly-care equipment donation programme'],
        ['环保公益组织监测设备采购', 'Monitoring gear for an environmental NGO'],
        ['抗震救灾物资紧急采购', 'Emergency relief supplies procurement'],
        ['青少年科普基地共建', 'Youth science-base co-development'],
        ['城市无障碍设施改造', 'Urban accessibility retrofit']
      ] },
    { key: 'tech', zh: '特殊高科技订单', en: 'Special high-tech order',
      w: { product: 0.25, productivity: 0.05, rd: 0.55, happy: 0.15 },
      scale: [0.08, 0.26], quarters: [3, 6], staff: [40, 200], q: [1.20, 1.95], maxStage: 3,
      titles: [
        ['联合实验室关键技术攻关', 'Joint lab key-technology programme'],
        ['国产替代专项验证项目', 'Domestic-substitution validation project'],
        ['卫星载荷研制合同', 'Satellite payload development contract'],
        ['先进封装工艺联合开发', 'Advanced packaging joint development'],
        ['国防预研课题配套', 'Defence pre-research supporting task'],
        ['首台套重大装备示范应用', 'First-of-its-kind equipment pilot']
      ] },
    { key: 'chain', zh: '产业链配套订单', en: 'Supply-chain supporting order',
      w: { product: 0.35, productivity: 0.40, rd: 0.10, happy: 0.15 },
      scale: [0.06, 0.20], quarters: [1, 4], staff: [30, 160], q: [0.70, 1.20], maxStage: 3,
      titles: [
        ['上游材料年度锁量协议', 'Annual volume-lock agreement with an upstream supplier'],
        ['下游整机厂配套件订单', 'Supporting parts for a downstream OEM'],
        ['区域经销商包销协议', 'Regional distributor exclusivity deal'],
        ['跨境电商平台供货', 'Cross-border platform supply deal'],
        ['仓储物流自动化改造', 'Warehouse automation retrofit'],
        ['售后备件长期供应', 'Long-term aftermarket parts supply']
      ] }
  ];

  // 订单五阶段：送样（免费，自己掏钱）→ 试制 → 小批量 → 大批量 → 长期战略合作
  // cost/rev 都是相对订单基数 base 的比例；days 是该阶段占用的交易日
  var ORDER_STAGES = [
    { key: 'sample', zh: '送样', en: 'Sample', days: 18, cost: 0.012, rev: 0.000, pass: 0.80,
      note: '免费送样，先亏一笔' },
    { key: 'trial', zh: '试制', en: 'Trial run', days: 26, cost: 0.018, rev: 0.075, pass: 0.76,
      note: '小试产线开始跑' },
    { key: 'small', zh: '小批量', en: 'Small batch', days: 32, cost: 0.026, rev: 0.200, pass: 0.78,
      note: '开始有回款' },
    { key: 'mass', zh: '大批量', en: 'Mass production', days: 44, cost: 0.042, rev: 0.430, pass: 0.80,
      note: '真正赚钱的一段' },
    { key: 'strategic', zh: '长期战略合作', en: 'Strategic partnership', days: 0, cost: 0, rev: 0, pass: 1,
      note: '签成后按季持续供货' }
  ];
  var STAGE_PENALTY = [0, 0.04, 0.09, 0.15, 0.22];

  // 各行业自家能做的东西（订单标题与客户都从这里取，避免"食品公司接信号系统订单"）
  var SECTOR_PARTS = {
    tech:      [['半导体模组', 'semiconductor module'], ['传感器件', 'sensor component'], ['控制芯片封装', 'control-chip packaging']],
    food:      [['食品级包装材', 'food-grade packaging'], ['冷链设备组件', 'cold-chain unit'], ['调味料浓缩液', 'flavour concentrate']],
    transport: [['轨道信号部件', 'rail-signalling part'], ['充电桩模块', 'charging module'], ['车用线束', 'wiring harness']],
    pharma:    [['原料药中间体', 'API intermediate'], ['医用耗材', 'medical consumable'], ['临床试验试剂', 'assay reagent']],
    metal:     [['高纯金属靶材', 'high-purity target'], ['铜箔材料', 'copper foil'], ['合金结构件', 'alloy structural part']],
    energy:    [['储能电芯组件', 'storage cell module'], ['光伏边框', 'PV frame'], ['输配电开关', 'switchgear unit']],
    ce:        [['精密结构件', 'precision housing'], ['摄像头模组', 'camera module'], ['声学器件', 'acoustic component']],
    estate:    [['装配式建筑构件', 'prefab building part'], ['电梯配套件', 'elevator component'], ['智能家居面板', 'smart-home panel']],
    finance:   [['金融风控系统', 'risk-control system'], ['清结算终端', 'settlement terminal'], ['柜面设备', 'branch equipment']],
    internet:  [['云资源包', 'cloud resource package'], ['数据服务接口', 'data-service API'], ['内容分发模块', 'CDN module']],
    frontier:  [['卫星载荷样机', 'satellite payload'], ['先进封装样件', 'advanced packaging'], ['国产替代验证件', 'domestic-substitution article']],
    media:     [['数字内容制作', 'digital content'], ['户外广告载体', 'outdoor media unit'], ['IP 授权周边', 'licensed merchandise']]
  };
  // 客户能不能下单给你：同行业客户要的东西你得做得出
  // 客户供货内容（拼在客户名后面）
  var SUPPLY = {
    gov: [['装备配套件样件', 'defence supporting parts sample'], ['应急指挥终端样机', 'command terminal prototype'],
      ['信号系统模块样件', 'signalling module sample'], ['储备物资试制批次', 'reserve-goods trial batch']],
    corp: [['年度框架样件', 'framework sample'], ['批量供货样件', 'volume supply sample'],
      ['整机配套组件', 'OEM component set'], ['产线设备试制件', 'production-equipment trial parts']],
    soc: [['公益项目样品', 'charity project sample'], ['监测设备样机', 'monitoring device prototype']],
    tech: [['卫星载荷样机', 'satellite payload prototype'], ['先进封装样件', 'advanced packaging sample'],
      ['国产替代验证件', 'domestic-substitution test article'], ['联合攻关样机', 'joint-development prototype']],
    chain: [['铜箔样品', 'copper foil sample'], ['结构件样品', 'structural part sample'],
      ['电子元件样品', 'electronic component sample'], ['材料锁量样件', 'volume-lock material sample']]
  };

  function otByKey(k) {
    for (var i = 0; i < ORDER_TYPES.length; i++) if (ORDER_TYPES[i].key === k) return ORDER_TYPES[i];
    return ORDER_TYPES[0];
  }

  // 从产业链上下游 / 同行业里挑一家真实上市公司当客户
  World.prototype._pickClient = function (co) {
    var pool = [], i, j, e;
    var mine = {};
    for (i = 0; i < co.sectors.length; i++) mine[co.sectors[i]] = 1;
    for (i = 0; i < this.stocks.length; i++) {
      var st = this.stocks[i];
      if (st.removed || st.id === co.stockId) continue;
      if (mine[st.sector]) { pool.push(st); continue; }
      for (j = 0; j < CHAIN.length; j++) {
        e = CHAIN[j];
        if ((e[0] === st.sector && mine[e[1]]) || (e[1] === st.sector && mine[e[0]])) { pool.push(st); break; }
      }
    }
    if (!pool.length) return null;
    return pool[(this.rng() * pool.length) | 0];
  };

  World.prototype._refreshOffers = function (co) {
    var rng = this.rng;
    // v68：流程自动化/专利会加快订单刷新（冷却更短）
    var _tb = null; try { _tb = co.techBonus ? co.techBonus() : null; } catch (e) {}
    if (_tb && this.day < (co._offerDay || 0)) return;
    co._offerDay = this.day + Math.round(21 * (_tb ? _tb.cooldown : 1));
    co.offers = [];
    var n = 2 + ((rng() * 2) | 0);
    for (var i = 0; i < n; i++) {
      var ot = ORDER_TYPES[(rng() * ORDER_TYPES.length) | 0];
      var base = co.capital * (ot.scale[0] + rng() * (ot.scale[1] - ot.scale[0]));
      var cl = this._pickClient(co);
      var sp = SUPPLY[ot.key][(rng() * SUPPLY[ot.key].length) | 0];
      co.offers.push({
        id: co.offerSeq++,
        value: Math.round(base),
        quarters: ot.quarters[0] + ((rng() * (ot.quarters[1] - ot.quarters[0] + 1)) | 0),
        reqStaff: clamp(Math.round(6 + 120 * (base / Math.max(1, co.capital))), 6, 400),
        reqQuality: ot.q[0] + rng() * (ot.q[1] - ot.q[0]),
        type: ot.key,
        maxStage: ot.maxStage,
        clientId: cl ? cl.id : null,
        clientZh: cl ? cl.zh : '外部客户',
        clientEn: cl ? cl.en : 'an outside client',
        title: (function () {
          var pz = sp[0], pe = sp[1];
          var mine = SECTOR_PARTS[co.sectors[(rng() * co.sectors.length) | 0]] || null;
          if (mine) { var pp = mine[(rng() * mine.length) | 0]; pz = pp[0]; pe = pp[1]; }
          var who = cl ? cl.zh : '外部客户';
          var whoEn = cl ? cl.en : 'an outside client';
          return { zh: who + ' 采购' + pz, en: pz + ' for ' + whoEn };
        })()
      });
    }
  };

  World.prototype._contractTitle = function (ot) {
    var pool = ot.titles || [[ot.zh, ot.en]];
    var t = pool[(this.rng() * pool.length) | 0];
    return { zh: t[0], en: t[1] };
  };

  // 竞标：按订单类型加权 产品力 / 生产力 / 研发力 / 幸福度
  World.prototype.coBidScore = function (co, offer) {
    var w = otByKey(offer.type).w;
    var staffOk = co.staffTotal() >= offer.reqStaff ? 1 : Math.min(1, (co.staffTotal() * 1.6 + 10) / (offer.reqStaff + 10));
    return (w.product * co.productPower() +
      w.productivity * co.productivity() +
      w.rd * co.rdPower() +
      w.happy * (co.happiness() / 50)) * staffOk * (1 + (co.groupBoost('sales') - 1) * 0.8) *
      (co.techBonus ? co.techBonus().bid : 1);
  };
  World.prototype.coBidOdds = function (offer) {
    var co = this.co;
    if (!co) return 0;
    var sc = this.coBidScore(co, offer);
    var threshold = offer.reqQuality * 1.05;
    return Math.max(0.05, Math.min(0.95, 0.5 + (sc - threshold) * 0.8));
  };

  // 竞标：赢了只代表拿到「送样」资格，后面还有四道关
  World.prototype.coBid = function (offerId) {
    var co = this.co;
    if (!co) return { ok: false, why: 'none' };
    var s = this.byId.get(co.stockId);
    var offer = null;
    for (var i = 0; i < co.offers.length; i++) if (co.offers[i].id === offerId) offer = co.offers[i];
    if (!offer) return { ok: false, why: 'gone' };
    var power = this.coBidScore(co, offer);
    var win = power > offer.reqQuality * (0.8 + this.rng() * 0.5);
    if (win) {
      var o = {
        id: co.orderSeq++,
        clientId: offer.clientId, clientZh: offer.clientZh, clientEn: offer.clientEn,
        type: offer.type, title: offer.title, base: offer.value,
        reqQuality: offer.reqQuality, reqStaff: offer.reqStaff,
        stage: 0, maxStage: offer.maxStage,
        dayLeft: 0, status: 'idle', paid: 0, earned: 0,
        startDay: this.day, stageStart: this.day, log: []
      };
      co.orders.push(o);
      this._coStartStage(co, o);
      this._news('「' + co.name + '」拿下「' + offer.clientZh + '」的' + offer.title.zh + '项目，进入送样阶段。',
        '"' + co.name + '" wins the ' + offer.title.en + ' project from ' + offer.clientEn + ', now at sample stage.', 'company');
    } else {
      this._news('「' + co.name + '」竞标「' + offer.clientZh + '」的' + offer.title.zh + '失败。',
        '"' + co.name + '" lost the bid from ' + offer.clientEn + '.', 'company');
    }
    co.offers = co.offers.filter(function (o) { return o.id !== offerId; });
    return { ok: win };
  };

  // 进入下一个阶段：先掏钱（送样是纯投入），再等天数
  World.prototype._coStartStage = function (co, o) {
    var s = this.byId.get(co.stockId);
    if (!s) { o.status = 'fail'; return; }
    var stg = ORDER_STAGES[o.stage];
    var cost = Math.round(o.base * stg.cost);
    if (cost > 0) {
      if (s.cash < cost) { o.status = 'stalled'; return; }
      s.cash -= cost;
      this.pools.household += cost;
      o.paid += cost;
    }
    o.status = 'run';
    o.dayLeft = stg.days;
    o.stageStart = this.day;
  };

  // 每天推进一步：到期判定成败
  World.prototype._coOrdersStep = function () {
    var co = this.co;
    if (!co || !co.orders) return;
    for (var i = 0; i < co.orders.length; i++) {
      var o = co.orders[i];
      if (o.status === 'stalled') { this._coStartStage(co, o); continue; }
      if (o.status !== 'run') continue;
      o.dayLeft--;
      if (o.dayLeft > 0) continue;
      this._coResolveStage(co, o);
    }
  };

  World.prototype._coResolveStage = function (co, o) {
    var s = this.byId.get(co.stockId);
    var stg = ORDER_STAGES[o.stage];
    var offer = { type: o.type, reqStaff: o.reqStaff, reqQuality: o.reqQuality };
    var sc = this.coBidScore(co, offer);
    var odds = clamp(0.66 + (sc - o.reqQuality) * 0.45 - STAGE_PENALTY[o.stage], 0.22, 0.93);
    var ok = this.rng() < odds;
    if (!ok) {
      o.status = 'fail'; o.endDay = this.day;
      o.log.push({ stage: o.stage, day: this.day, ok: false });
      if (s) s.sentiment = clamp(s.sentiment - 0.15, -1, 1);
      this._news('「' + o.clientZh + '」的' + stg.zh + '没通过，' + (o.title.zh) + '项目终止。前面投入的 ' +
        Math.round(o.paid/1e5)/10 + 'M 打了水漂。',
        '"' + o.clientEn + '" rejected the ' + stg.en.toLowerCase() + ' for ' + o.title.en + '. The project is dead.', 'company', 2, s ? s.id : null);
      return;
    }
    var rev = Math.round(o.base * stg.rev);
    if (rev > 0) {
      var pay = Math.min(rev, this.pools.household);
      if (pay > 0) { this.pools.household -= pay; if (s) s.cash += pay; }
      o.earned += pay;
      if (s) s.sentiment = clamp(s.sentiment + 0.10, -1, 1);
    }
    o.log.push({ stage: o.stage, day: this.day, ok: true });
    if (o.stage >= o.maxStage) {
      o.status = 'done'; o.endDay = this.day;
      if (o.stage === 4) {
        var perQ = Math.round(o.base * 0.06);
        co.contracts.push({
          title: { zh: '为「' + o.clientZh + '」供货', en: 'Supplying ' + o.clientEn },
          value: o.base, quarters: 8, left: 8, perQ: perQ, cust: o.clientId || null
        });
        if (s) s.sentiment = clamp(s.sentiment + 0.35, -1, 1);
        this._news('「' + co.name + '」与「' + o.clientZh + '」签下长期战略合作，未来八个季度每季供货 ' +
          (perQ / 1e4).toFixed(1) + ' 万元。', '"' + co.name + '" signs a long-term strategic agreement with ' + o.clientEn + '.', 'company', 1, s ? s.id : null);
      } else {
        if (s) s.sentiment = clamp(s.sentiment + 0.20, -1, 1);
        this._news('「' + co.name + '」的' + (o.title.zh) + '通过「' + o.clientZh + '」' + stg.zh + '，进入下一阶段。',
          '"' + co.name + '" passed ' + stg.en + ' with ' + o.clientEn + '.', 'company', 2, s ? s.id : null);
      }
      return;
    }
    o.stage++;
    this._coStartStage(co, o);
    if (o.status === 'stalled') {
      this._news('「' + co.name + '」的' + o.title.zh + '项目因资金不足停在' + ORDER_STAGES[o.stage].zh + '前。',
        '"' + co.name + '" cannot fund the next stage of ' + o.title.en + '.', 'company');
    }
  };

  // 玩家主动放弃某一单
  World.prototype.coOrderAbort = function (orderId) {
    var co = this.co;
    if (!co || !co.orders) return { ok: false, why: 'none' };
    for (var i = 0; i < co.orders.length; i++) {
      var o = co.orders[i];
      if (o.id !== orderId) continue;
      if (o.status === 'done' || o.status === 'fail' || o.status === 'aborted') return { ok: false, why: 'closed' };
      o.status = 'aborted';
      return { ok: true };
    }
    return { ok: false, why: 'gone' };
  };

  // ---- 人力设定（v12）----
  World.prototype.coSetWage = function (level, amount) {
    var co = this.co;
    if (!co) return { ok: false, why: 'none' };
    var lv = byKey(WAGE_LEVELS, level);
    if (!lv) return { ok: false, why: 'level' };
    amount = Math.round(amount);
    amount = Math.max(lv.min, Math.min(lv.max, amount));
    co.wage[level] = amount;
    if (level === 'basic' && co.wageAuto) {
      co.wage.tech = Math.round(amount * (1 + PROMO_STEP));
      co.wage.engineer = Math.round(amount * (1 + PROMO_STEP) * (1 + PROMO_STEP));
    }
    return { ok: true, wage: co.wage, auto: co.wageAuto };
  };
  World.prototype.coSetWageAuto = function (on) {
    var co = this.co; if (!co) return { ok: false };
    co.wageAuto = !!on;
    if (co.wageAuto) this.coSetWage('basic', co.wage.basic);
    return { ok: true, auto: co.wageAuto };
  };
  World.prototype.coSetTea = function (on, value) {
    var co = this.co; if (!co) return { ok: false };
    co.tea.on = !!on;
    if (value !== undefined) co.tea.value = Math.max(0, Math.min(2000000, Math.round(value)));
    return { ok: true, tea: co.tea };
  };
  World.prototype.coSetLeave = function (on, days) {
    var co = this.co; if (!co) return { ok: false };
    co.leave.on = !!on;
    if (days !== undefined) co.leave.days = Math.max(0, Math.min(30, Math.round(days)));
    return { ok: true, leave: co.leave };
  };
  World.prototype.coSetIns = function (key, on, pct) {
    var co = this.co; if (!co) return { ok: false };
    var it = byKey(INS_ITEMS, key); if (!it) return { ok: false, why: 'item' };
    if (!co.ins[key]) co.ins[key] = { on: false, pct: it.pct };
    if (on !== undefined) co.ins[key].on = !!on;
    if (pct !== undefined) co.ins[key].pct = Math.max(0, Math.min(it.pct, Math.round(pct)));
    return { ok: true, ins: co.ins };
  };
  World.prototype.coSetAllow = function (key, on, pct) {
    var co = this.co; if (!co) return { ok: false };
    var it = byKey(ALLOW_ITEMS, key); if (!it) return { ok: false, why: 'item' };
    if (!co.allow[key]) co.allow[key] = { on: false, pct: it.pct };
    if (on !== undefined) co.allow[key].on = !!on;
    if (pct !== undefined) co.allow[key].pct = Math.max(0, Math.min(it.pct, Math.round(pct)));
    return { ok: true, allow: co.allow };
  };
  World.prototype.coSetWorkSys = function (key) {
    var co = this.co; if (!co) return { ok: false };
    if (!byKey(WORK_SYSTEMS, key)) return { ok: false, why: 'item' };
    co.workSys = key;
    return { ok: true, workSys: key };
  };
  World.prototype.coSetOvertime = function (key) {
    var co = this.co; if (!co) return { ok: false };
    if (!byKey(OVERTIME_SYSTEMS, key)) return { ok: false, why: 'item' };
    co.overtime = key;
    return { ok: true, overtime: key };
  };
  // 招基层员工：按档位招人，本月薪水从公司现金付
  World.prototype.coHireStaff = function (level, n) {
    var co = this.co;
    if (!co) return { ok: false, why: 'none' };
    var lv = byKey(WAGE_LEVELS, level);
    if (!lv) return { ok: false, why: 'level' };
    n = Math.max(1, Math.min(500, n | 0));
    var s = this.byId.get(co.stockId);
    var cost = n * HIRE_COST + n * co.wage[level];   // 招聘费 + 首月工资
    if (!s || s.cash < cost) return { ok: false, why: 'cash' };
    s.cash -= cost;
    this.pools.household += cost;
    co.head[level] += n;
    co.syncStaff();
    return { ok: true, head: co.head, staff: co.staff };
  };
  World.prototype.coFireStaff = function (level, n) {
    var co = this.co;
    if (!co) return { ok: false, why: 'none' };
    var lv = byKey(WAGE_LEVELS, level);
    if (!lv) return { ok: false, why: 'level' };
    n = Math.max(1, Math.min(co.head[level], n | 0));
    if (!n) return { ok: false, why: 'empty' };
    var s = this.byId.get(co.stockId);
    var sever = Math.round(n * co.wage[level] * 0.5);   // N/2 补偿
    if (s) {
      s.cash -= Math.min(s.cash, sever);
      this.pools.household += Math.min(s.cash, sever);
    }
    co.head[level] -= n;
    co.syncStaff();
    return { ok: true, head: co.head, staff: co.staff };
  };

  World.prototype.coBuildDept = function (key) {
    var co = this.co;
    if (!co || !(key in co.depts)) return { ok: false, why: 'none' };
    if (co.depts[key] >= 5) return { ok: false, why: 'max' };
    var s = this.byId.get(co.stockId);
    var cost = DEPT_COST * (co.depts[key] + 1);
    if (!s || s.cash < cost) return { ok: false, why: 'cash' };
    s.cash -= cost;
    this.pools.household += cost;
    co.depts[key]++;
    return { ok: true, level: co.depts[key] };
  };

  // 子公司类型由兼任 CEO 的岗位所在的部门决定
  var SUB_BY_DEPT = {
    rd:    { zh: '技术中心',             en: 'Technology Center',           kind: 'buff',   profit: 0,     upkeep: 0.018, buff: { rd: 0.12 } },
    sales: { zh: '营销中心',             en: 'Marketing Center',            kind: 'profit', profit: 0.050, upkeep: 0.008 },
    hr:    { zh: '劳务派遣股份有限公司', en: 'Staffing Services Co., Ltd.', kind: 'profit', profit: 0.030, upkeep: 0.006, buff: { happy: 0.05 } },
    fin:   { zh: '财务咨询有限公司',     en: 'Financial Advisory Co., Ltd.',kind: 'profit', profit: 0.032, upkeep: 0.006 },
    prod:  { zh: '制造基地',             en: 'Manufacturing Base',          kind: 'profit', profit: 0.042, upkeep: 0.010, buff: { prod: 0.06 } },
    corp:  { zh: '控股平台有限公司',     en: 'Holdings Platform Co., Ltd.', kind: 'profit', profit: 0.045, upkeep: 0.008 }
  };
  // 可兼任子公司 CEO 的人：高管（tier 2）与经理/组长（tier 3/4）
  World.prototype.coSubCandidates = function () {
    var co = this.co, out = [];
    if (!co) return out;
    var used = {};
    for (var i = 0; i < co.subs.length; i++) if (co.subs[i].personId) used[co.subs[i].personId] = 1;
    for (var rk in co.people) {
      var p = co.people[rk];
      if (!p || used['P' + p.id]) continue;
      out.push({ person: p, role: rk, roleZh: ROLE_ZH[rk], roleEn: ROLE_EN[rk], dept: ROLE_DEF[rk].dept, tier: ROLE_DEF[rk].tier, ref: 'P' + p.id });
    }
    for (var j = 0; j < co.managers.length; j++) {
      var m = co.managers[j];
      if (!m.person || used['M' + m.id]) continue;
      out.push({ person: m.person, role: m.role, roleZh: ROLE_ZH[m.role], roleEn: ROLE_EN[m.role], dept: ROLE_DEF[m.role].dept, tier: ROLE_DEF[m.role].tier, ref: 'M' + m.id, divId: m.divId });
    }
    return out;
  };

  World.prototype.coCreateSub = function (refId) {
    var co = this.co;
    if (!co) return { ok: false, why: 'none' };
    if (co.subs.length >= 6) return { ok: false, why: 'max' };
    var cands = this.coSubCandidates();
    var pick = null;
    for (var i = 0; i < cands.length; i++) if (cands[i].ref === refId) pick = cands[i];
    if (!pick && cands.length) pick = cands[0];
    if (!pick) return { ok: false, why: 'noceo' };
    var s = this.byId.get(co.stockId);
    if (!s || s.cash < SUB_COST) return { ok: false, why: 'cash' };
    var tpl = SUB_BY_DEPT[pick.dept] || SUB_BY_DEPT.corp;
    s.cash -= SUB_COST;
    this.pools.household += SUB_COST;
    var nm = this._subName(co, tpl);
    var sub = {
      id: (co.subSeq = (co.subSeq || 0) + 1),
      name: nm.zh, nameEn: nm.en,
      role: pick.role, divId: pick.divId || null,
      personId: pick.ref, person: pick.person,
      dept: pick.dept, kind: tpl.kind,
      invested: SUB_COST,
      profitQ: Math.round(SUB_COST * tpl.profit),
      upkeep: Math.round(SUB_COST * tpl.upkeep),
      buff: tpl.buff || null
    };
    co.subs.push(sub);
    this._news('「' + co.name + '」由' + pick.roleZh + ' ' + pick.person.name + ' 兼任 CEO，成立' + nm.zh + '。',
      co.name + ' set up ' + nm.en + ', with its ' + ROLE_EN[pick.role] + ' as CEO.', 'company', 2, s.id);
    return { ok: true, subs: co.subs.length, name: nm.zh, kind: tpl.kind };
  };

  World.prototype.coCloseSub = function (id) {
    var co = this.co;
    if (!co) return { ok: false, why: 'none' };
    for (var i = 0; i < co.subs.length; i++) {
      if (co.subs[i].id !== id) continue;
      var s = this.byId.get(co.stockId);
      var back = Math.round(co.subs[i].invested * 0.35);   // 清算残值退回
      // 残值由买家（居民部门）支付，钱只是换手，不凭空生
      if (s) { s.cash += back; this.pools.household -= back; }
      co.subs.splice(i, 1);
      return { ok: true, back: back };
    }
    return { ok: false, why: 'gone' };
  };

  // 子公司命名：像真的工商注册名——"某某（苏州）技术中心"
  var SUB_CITIES = ['苏州', '东莞', '宁波', '合肥', '无锡', '佛山', '青岛', '成都', '武汉', '西安', '杭州', '长沙'];
  var SUB_CITY_EN = ['Suzhou', 'Dongguan', 'Ningbo', 'Hefei', 'Wuxi', 'Foshan', 'Qingdao', 'Chengdu', 'Wuhan', "Xi'an", 'Hangzhou', 'Changsha'];
  World.prototype._subName = function (co, tpl) {
    var ci = (this.rng() * SUB_CITIES.length) | 0;
    var root = co.name.replace(/（.*?）|\(.*?\)|有限公司|股份|集团/g, '').slice(0, 6) || co.name.slice(0, 6);
    return {
      zh: root + '（' + SUB_CITIES[ci] + '）' + tpl.zh,
      en: root + ' (' + SUB_CITY_EN[ci] + ') ' + tpl.en
    };
  };

  // 生产线已取消：产能由人力与部门自动折算成「生产力」，不再单独购买设备

  // 增发：要开股东大会，其他股东按稀释程度投票；通过后向市场配售新股，
  // 钱进公司账户，老股东按持股比例被稀释。
  World.prototype.coRaise = function (amount) {
    var co = this.co;
    if (!co) return { ok: false, why: 'none' };
    var s = this.byId.get(co.stockId);
    if (!s) return { ok: false, why: 'none' };
    if (this.day < (co.noRaiseUntil || 0)) return { ok: false, why: 'banned', days: co.noRaiseUntil - this.day };
    if (this.day < co.raiseCd) return { ok: false, why: 'cooldown', days: co.raiseCd - this.day };

    amount = Math.round(amount || 0);
    if (amount < co.capital * 0.05) return { ok: false, why: 'small' };

    var price = Math.max(100, Math.round(s.price * 0.95));    // 折价 5% 发行
    var newShares = Math.floor(amount / price / LOT) * LOT;
    var capShares = Math.floor(s.shares * RAISE_MAX_PCT / LOT) * LOT;
    if (newShares > capShares) newShares = capShares;
    if (newShares < LOT) return { ok: false, why: 'small' };
    var dilute = newShares / s.shares;

    // ---- 股东大会表决：持股 51% 以上直接通过，否则按持股计票
    if (this.coStake() < 0.51) {
      var vv = this.coVote('raise');
      if (!vv.passed) {
        co.raiseCd = this.day + 21;
        co.raiseLog.push({ day: this.day, amount: amount, ok: false, why: 'reject', dilute: dilute });
        this._news('「' + co.name + '」增发方案未获股东大会通过（赞成 ' +
          Math.round(vv.pct * 100) + '%）。',
          '"' + co.name + '": shareholders voted down the equity raise (' +
          Math.round(vv.pct * 100) + '% in favour).', 'company', 2, s.id);
        return { ok: false, why: 'reject', yes: vv.pct };
      }
    }

    // ---- 向市场配售（老股东优先，其次其他投资者）
    var left = newShares, raised = 0;
    var buyers = [], i;
    for (i = 0; i < this.npcs.length; i++) buyers.push(this.npcs[i]);
    for (i = 0; i < this.funds.length; i++) buyers.push(this.funds[i]);
    buyers.sort(function (a, b) {
      var pa = a.positions.get(s.id), pb = b.positions.get(s.id);
      return (pb ? pb.qty : 0) - (pa ? pa.qty : 0);
    });
    for (i = 0; i < buyers.length && left > 0; i++) {
      var b = buyers[i];
      var budget = Math.min(b.cash * 0.25, left * price);
      var qty = Math.floor(budget / price / LOT) * LOT;
      if (qty < LOT) continue;
      if (qty > left) qty = left;
      b.cash -= qty * price;
      this._addPos(b, s, qty, price);
      left -= qty;
      raised += qty * price;
    }

    if (left > newShares * 0.4) {
      // 认购不足，发行失败，把钱退回去
      co.raiseCd = this.day + 14;
      co.raiseLog.push({ day: this.day, amount: amount, ok: false, why: 'undersub', dilute: dilute });
      return { ok: false, why: 'undersub' };
    }

    var issued = newShares - left;
    s.shares += issued;
    s.floatShares = (s.floatShares || s.shares) + issued;
    s.cash += raised;
    co.raiseCd = this.day + 63;
    co.raiseLog.push({ day: this.day, amount: raised, ok: true, dilute: issued / (s.shares - issued), shares: issued });
    this._news('「' + co.name + '」增发 ' + (issued / 1e4).toFixed(0) + ' 万股，募资 ' +
      (raised / 1e6).toFixed(0) + ' 万元，老股东被稀释 ' + (issued / (s.shares - issued) * 100).toFixed(1) + '%。',
      '"' + co.name + '" issued ' + (issued / 1e4).toFixed(0) + '0k shares for ' +
      (raised / 1e8).toFixed(1) + 'M yuan, diluting existing holders by ' +
      (issued / (s.shares - issued) * 100).toFixed(1) + '%.', 'fund', 2, s.id);
    if (s.co) s.sentiment = clamp(s.sentiment + 0.1, -1, 1);
    return { ok: true, raised: raised, shares: issued, dilute: issued / (s.shares - issued) };
  };


  // ---------------------------------------------------------------- save / load
  function posArr(a) {
    var out = [];
    if (!a || !a.positions) return out;
    var it = a.positions.keys();
    for (var r = it.next(); !r.done; r = it.next()) {
      var p = a.positions.get(r.value);
      if (p && p.qty !== 0) out.push([p.id, p.qty, p.cost]);
    }
    return out;
  }
  function loadPos(a, arr, byId) {
    a.positions = new Map();
    if (!arr) return;
    for (var i = 0; i < arr.length; i++) {
      if (!byId.has(arr[i][0])) continue;
      a.positions.set(arr[i][0], { id: arr[i][0], qty: arr[i][1], cost: arr[i][2] });
    }
  }

  World.prototype.serialize = function () {
    var self = this;
    var o = {
      v: 1,
      seed: this.seed, rng: this.rng.getState(),
      tick: this.tick, day: this.day, phase: this.phase, date: this.date.getTime(),
      aggr: this.aggr, eventMul: this.eventMul, mood: this.mood, allowShort: this.allowShort, marginLevel: this.marginLevel, feeLevel: this.feeLevel, marginRate: this.marginRate, divBase: this.divBase,
      macro: { riskOff: this.macro.riskOff, rate: this.macro.rate, cycle: this.macro.cycle },
      bank: this.bank ? JSON.parse(JSON.stringify(this.bank)) : null,
      banks: (this.banks || []).map(function (b) { return JSON.parse(JSON.stringify(b)); }),
      bankSeq: this.bankSeq || 1,
      poolsDebt: (this.poolsDebt || []).map(function (d) { return { id: d.bank.id, amount: d.amount, rate: d.rate, day: d.day, dueDay: d.dueDay, roll: d.roll || 0 }; }),
      pools: { household: this.pools.household, gov: 0, foreign: this.pools.foreign, broker: this.pools.broker },   // v115
      targetM: this.targetM, moneySupply: this.moneySupply, moneyBase: this.moneyBase,
      epsBase: this.epsBase, valuation: this.valuation,
      indexBase: this.indexBase, indexValue: this.indexValue, indexHistory: this.indexHistory.slice(-400),
      orderSeq: this.orderSeq, bankruptcies: this.bankruptcies, retirements: this.retirements,
      // v132：重要事件历史要跟着存档走，否则读档后「重要事件」面板永远是空的
      ev: this.events || [], evSeq: this.evSeq || 0,
      spawnQueue: this.spawnQueue.slice(), namedCount: this.namedCount,
      nameSet: Array.from(this.nameSet),
      news: this.news.slice(-80),
      ipoOn: this.ipoOn, delistOn: this.delistOn, maxFunds: this.maxFunds,
    playerExt: this.playerExt ? { flow: this.playerExt.flow, msDone: this.playerExt.msDone, negDone: this.playerExt.negDone || {}, manipCd: this.playerExt.manipCd, lastManipDay: this.playerExt.lastManipDay, peak: this.playerExt.peak, startEq: this.playerExt.startEq, manipCount: this.playerExt.manipCount || 0 } : null,
      ipoProb: this.ipoProb, ipoCount: this.ipoCount, ipoScale: this.ipoScale,
      population: this.population, companySeq: this.companySeq || 0,
      stocks: [], npcs: [],
      player: { cash: this.player.cash, realized: this.player.realized, pos: posArr(this.player) },
      fund: null, funds: [], co: null
    };
    var i;
    for (i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      o.stocks.push({
        i: i,
        def: [s.code, s.zh, s.en, s.sector, s.shares, s.price, s.pe0],
        id: s.id,   // 换板只改代码、不改主键，所以 id 必须单独存
        dyn: !!s.dyn, listDay: s.listDay != null ? s.listDay : 0,
        isBank: !!s.isBank, price: s.price, prevClose: s.prevClose, epsTTM: s.epsTTM, epsQ: s.epsQ.slice(),
        bookValue: s.bookValue, cash: s.cash, sentiment: s.sentiment, eventMul: s.eventMul,
        divPerShare: s.divPerShare, shortQty: s.shortQty, flow: s.flow,
        shortDay: s.shortDay || 0, badDays: s._badDays || 0,
        govBoard: s.govBoard ? { g: s.govBoard.g, indep: s.govBoard.indep, related: s.govBoard.related, ceo: s.govBoard.ceo || null, ceoName: s.govBoard.ceoName || null, seats: (s.govBoard.seats || []).slice(), electDay: s.govBoard.electDay || 0 } : null,
        gov: s.gov ? { proposals: (s.gov.proposals || []).slice(0, 24), cool: s.gov.cool || 0, pillUntil: s.gov.pillUntil || 0, char: s.gov.char || { specialUp: 0 }, raider: s.gov.raider || null, proxy: s.gov.proxy || null } : null,
        board: s.board, limitPct: s.limitPct, minEquity: s.minEquity, boardChangedDay: s.boardChangedDay,
        floatShares: s.floatShares,
        dayVolume: s.dayVolume, dayTurnover: s.dayTurnover,
        open: s.open, high: s.high, low: s.low,
        history: s.history.slice(-400)
      });
    }
    for (i = 0; i < this.mms.length; i++) {
      var mm = this.mms[i];
      o.stocks[i].mmCash = mm.cash;
      o.stocks[i].mmPos = posArr(mm);
    }
    for (i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      o.npcs.push({
        id: n.id, archKey: n.archKey, cash: n.cash, baseCash: n.baseCash, realized: n.realized,
        name: n.name, nameCulture: n.nameCulture, born: n.born, life: n.life, dead: n.dead,
        named: n.named, canShort: n.canShort, maxShort: n.maxShort,
        marginMax: n.marginMax, marginCalled: n.marginCalled,
        p: n.p, watch: n.watch.map(function (w) { return w.id; }),
        pos: posArr(n)
      });
    }
    var f = this.fund;
    if (f) o.fund = this._fundSave(f);
    for (i = 0; i < this.funds.length; i++) {
      if (this.funds[i] !== this.fund) o.funds.push(this._fundSave(this.funds[i]));
    }
    if (this.co) {
      var c = this.co;
      o.co = {
        name: c.name, sectors: c.sectors.slice(), stockId: c.stockId, capital: c.capital,
        rnd: c.rnd, staff: c.staff, depts: { rd: c.depts.rd, sales: c.depts.sales, prod: c.depts.prod },
        subs: c.subs.map(function (x) {
          return {
            id: x.id, name: x.name, nameEn: x.nameEn, role: x.role, divId: x.divId || null,
            personId: x.personId || null, dept: x.dept, kind: x.kind, invested: x.invested,
            profitQ: x.profitQ, upkeep: x.upkeep, buff: x.buff || null, gov: x.gov || null
          };
        }),
        contracts: c.contracts.map(function (x) { return { title: x.title, value: x.value, quarters: x.quarters, left: x.left, perQ: x.perQ, cust: x.cust || null }; }),
        offers: c.offers.map(function (x) {
          return { id: x.id, value: x.value, quarters: x.quarters, reqStaff: x.reqStaff, reqQuality: x.reqQuality,
            type: x.type, title: x.title, maxStage: x.maxStage, clientId: x.clientId, clientZh: x.clientZh, clientEn: x.clientEn };
        }),
        orders: (c.orders || []).map(function (o) {
          return { id: o.id, clientId: o.clientId, clientZh: o.clientZh, clientEn: o.clientEn,
            type: o.type, title: o.title, base: o.base, reqQuality: o.reqQuality, reqStaff: o.reqStaff,
            stage: o.stage, maxStage: o.maxStage, dayLeft: o.dayLeft, status: o.status,
            paid: o.paid, earned: o.earned, startDay: o.startDay, stageStart: o.stageStart, log: o.log || [] };
        }),
        orderSeq: c.orderSeq || 1,
        offerSeq: c.offerSeq, lastProfit: c.lastProfit, totalProfit: c.totalProfit,
        lossMonths: c.lossMonths || 0, lossStreak: c.lossStreak || 0, unlimited: !!c.unlimited,
        _baseName: c._baseName || null, _baseNameEn: c._baseNameEn || null,
        subSeq: c.subSeq || 0,
        head: { basic: c.head.basic || 0, tech: c.head.tech || 0, engineer: c.head.engineer || 0 },
        wage: { basic: c.wage.basic, tech: c.wage.tech, engineer: c.wage.engineer },
        wageAuto: !!c.wageAuto, tea: c.tea, leave: c.leave, ins: c.ins, allow: c.allow,
        workSys: c.workSys, overtime: c.overtime,
        raiseCd: c.raiseCd || 0, raiseLog: c.raiseLog || [],
        divSeq: c.divSeq || 0,
        divisions: (c.divisions || []).map(function (d) {
          return { id: d.id, key: d.key, name: d.name, level: d.level, budget: d.budget, staff: d.staff, cash: d.cash, day: d.day };
        }),
        people: c.people || {},
        managers: (c.managers || []).map(function (m) { return { id: m.id, role: m.role, divId: m.divId, person: m.person }; }),
        deptBudget: c.deptBudget || {}, deptStaff: c.deptStaff || {},
        taxPlan: !!c.taxPlan, taxEvade: !!c.taxEvade, reportMode: c.reportMode || 'fair',
        taxOwed: c.taxOwed || 0, evaded: c.evaded || 0, fined: c.fined || 0,
        exposure: c.exposure || 0, lastReported: c.lastReported || 0,
        divPayout: c.divPayout || 0.3, debt: c.debt || 0, buybackCd: c.buybackCd || 0,
        acq: (c.acq || []).map(function (a) { return { stockId: a.stockId, stake: a.stake, cost: a.cost, day: a.day }; }),
        holdings: (c.holdings || []).map(function (h) { return { stockId: h.stockId, qty: h.qty, cost: h.cost }; }),
        deals: (c.deals || []).map(function (d) { return JSON.parse(JSON.stringify(d)); }),
        acqSeq: c.acqSeq || 0,
        pendingBoard: (c.pendingBoard || []).map(function (b) { return { stockId: b.stockId, day: b.day, done: !!b.done, choice: b.choice || null }; }),
        union: !!c.union, indep: !!c.indep, aide: !!c.aide,
        happinessPenalty: c.happinessPenalty || 0, esopDay: c.esopDay || 0, auditorDay: c.auditorDay || 0,
        history: c.history.slice(-24)
      };
    }
    return o;
  };

  World.prototype._fundSave = function (f) {
    var self = this;
    return {
      name: f.name, id: f.id, cash: f.cash, units: f.units, nav: f.nav, state: f.state,
      target: f.target, raiseEnd: f.raiseEnd, createdDay: f.createdDay,
      feePaid: f.feePaid, navHistory: (f.navHistory || []).slice(-400),
      navDays: (f.navDays || []).slice(-400),
      reports: (f.reports || []).slice(-40),
      auto: f.auto || null,
      isPlayer: !!(f === self.fund), ai: !!f.ai, style: f.style || null,
      isShark: !!f.isShark, nameEn: f.nameEn || '', initial: f.initial || 0,
      day0: f.day0 || 0, phase: f.phase || '', refinanced: !!f.refinanced,
      realized: f.realized || 0,
      pos: posArr(f),
      holders: (f.holders || []).map(function (h) {
        return [h.agent === self.player ? 'PLAYER' : (h.agent.id !== undefined ? h.agent.id : 0), h.units];
      })
    };
  };

  World.deserialize = function (o) {
    var w = Object.create(World.prototype);
    w.seed = o.seed;
    w.rng = mulberry32(o.seed);
    w.rng.setState(o.rng);
    w.tick = o.tick; w.day = o.day; w.phase = o.phase;
    w.date = new Date(o.date);
    w.aggr = o.aggr === undefined ? 1 : o.aggr;
    w.eventMul = o.eventMul === undefined ? 1 : o.eventMul;
    w.mood = o.mood || 'neutral';
    w.allowShort = o.allowShort === undefined ? true : !!o.allowShort;
    w.marginLevel = o.marginLevel === undefined ? 1 : o.marginLevel;
    w.feeLevel = o.feeLevel === undefined ? 1 : o.feeLevel;
    w.marginRate = o.marginRate === undefined ? 0.03 : o.marginRate;
    w.divBase = o.divBase === undefined ? 0.6 : o.divBase;
    w.ipoOn = o.ipoOn === undefined ? true : !!o.ipoOn;
    // v132：恢复重要事件历史（老存档没有 ev 字段，按空处理）
    w.events = (o.ev || []).slice(0, 40);
    w.evSeq = o.evSeq || w.events.length;
    if (o.playerExt) {
      w.playerExt = {
        flow: o.playerExt.flow || {}, msDone: o.playerExt.msDone || {},
        manipCd: o.playerExt.manipCd || 0, lastManipDay: o.playerExt.lastManipDay === undefined ? -999 : o.playerExt.lastManipDay,
        peak: o.playerExt.peak || 0, startEq: o.playerExt.startEq || 0,
        negDone: o.playerExt.negDone || {}, manipCount: o.playerExt.manipCount || 0
      };
    }
    w.delistOn = o.delistOn === undefined ? true : !!o.delistOn;
    w.maxFunds = o.maxFunds === undefined ? 10 : o.maxFunds;
    w.ipoProb = o.ipoProb === undefined ? 0.30 : o.ipoProb;
    w.ipoCount = o.ipoCount === undefined ? 1 : o.ipoCount;
    w.ipoScale = o.ipoScale || 'mid';
    w.population = o.population || 3000;
    w.companySeq = o.companySeq || 0;
    w.funds = [];
    w.co = null;
    w.macro = o.macro;
    w.poolsDebt = (o.poolsDebt || []).map(function (d) { var b = null; for (var q = 0; q < w.banks.length; q++) if (w.banks[q].id === d.id) b = w.banks[q]; return b ? { bank: b, amount: d.amount, rate: d.rate, day: d.day, dueDay: d.dueDay, roll: d.roll || 0 } : null; }).filter(Boolean);
  w.pools = o.pools;
    /* 银行：优先用存档；旧档没有就按 isBank 股票重建（避免只剩国家银行） */
    if (o.banks && o.banks.length) {
      w.banks = o.banks;
      w.bank = o.bank || o.banks[0];
      w.bankSeq = o.bankSeq || o.banks.length;
      if (w.bank) {
        var _bf = false;
        for (var _bi = 0; _bi < w.banks.length; _bi++) {
          if (String(w.banks[_bi].id) === String(w.bank.id)) { w.banks[_bi] = w.bank; _bf = true; break; }
        }
        if (!_bf) w.banks.unshift(w.bank);
      }
    } else if (o.bank) {
      w.bank = o.bank;
      w.banks = [o.bank];
      w.bankSeq = o.bankSeq || 1;
    }
    w.targetM = o.targetM; w.moneySupply = o.moneySupply;
    w.moneyBase = o.moneyBase; w.epsBase = o.epsBase; w.valuation = o.valuation;
    w.indexBase = o.indexBase; w.indexValue = o.indexValue;
    w.indexHistory = o.indexHistory || [];
    w.orderSeq = o.orderSeq; w.bankruptcies = o.bankruptcies; w.retirements = o.retirements;
    w.spawnQueue = o.spawnQueue || [];
    w.namedCount = o.namedCount || 0;
    w.nameSet = new Set(o.nameSet || []);
    w.news = o.news || [];
    w.flows = { inflow: 0, dividend: 0, fee: 0, salary: 0 };
    w.stats = {};
    w.topList = [];
    w.playerRank = 0;
    w._eqCache = 0;
    w.fund = null;

    w.stocks = [];
    w.byId = new Map();
    w.mms = [];
    var i;
    for (i = 0; i < o.stocks.length; i++) {
      var d = o.stocks[i];
      var def = d.def || STOCK_DEFS[d.i];
      var st = new Stock(def, d.i);
      if (d.id !== undefined) st.id = d.id;   // 恢复原主键（换板后 code 变了）
      st.world = w;
      if (d.dyn) st.dyn = true;
      if (d.listDay) st.listDay = d.listDay;
      st.price = d.price; st.prevClose = d.prevClose;
      st.epsTTM = d.epsTTM; st.epsQ = d.epsQ.slice(); st.isBank = !!d.isBank;
      st.bookValue = d.bookValue; st.cash = d.cash;
      st.sentiment = d.sentiment; st.eventMul = d.eventMul;
      st.divPerShare = d.divPerShare; st.shortQty = d.shortQty;
      st.shortDay = d.shortDay || 0; st._badDays = d.badDays || 0;
      if (d.board) { st.board = d.board; st.limitPct = d.limitPct; st.minEquity = d.minEquity; }
      st.boardChangedDay = d.boardChangedDay;
      if (d.govBoard) st.govBoard = { g: d.govBoard.g, indep: d.govBoard.indep, related: d.govBoard.related, ceo: d.govBoard.ceo || null, ceoName: d.govBoard.ceoName || null, seats: (d.govBoard.seats || []).slice(0, GOV.SEATS), electDay: d.govBoard.electDay || 0 };
      if (d.gov) st.gov = { proposals: d.gov.proposals || [], cool: d.gov.cool || 0, pillUntil: d.gov.pillUntil || 0, char: d.gov.char || { specialUp: 0 }, raider: d.gov.raider || null, proxy: d.gov.proxy || null };
      if (d.floatShares) st.floatShares = d.floatShares;
      st.flow = d.flow; st.dayVolume = d.dayVolume; st.dayTurnover = d.dayTurnover;
      st.volume = d.dayVolume; st.turnover = d.dayTurnover;
      st.open = d.open; st.high = d.high; st.low = d.low;
      st.history = d.history || [];
      var mm = new MarketMaker(st, d.mmCash || 0, 0);
      mm.cash = d.mmCash || 0;
      loadPos(mm, d.mmPos, w.byId);
      st.mm = mm;
      w.stocks.push(st);
      w.byId.set(st.id, st);
      w.mms.push(mm);
    }

    w.player = new Player(w, o.player.cash);
    w.player.realized = o.player.realized || 0;
    loadPos(w.player, o.player.pos, w.byId);

    w.npcs = [];
    for (i = 0; i < o.npcs.length; i++) {
      var nd = o.npcs[i];
      var n = Object.create(NPC.prototype);
      n.world = w;
      n.id = nd.id;
      n.isPlayer = false;
      n.isMM = false;
      n.cash = nd.cash;
      n.baseCash = nd.baseCash;
      n.realized = nd.realized;
      n.name = nd.name;
      n.nameCulture = nd.nameCulture;
      n.archKey = nd.archKey;
      n.arch = ARCH[nd.archKey];
      n.born = nd.born;
      n.life = nd.life;
      n.dead = nd.dead;
      n.named = nd.named;
      n.canShort = nd.canShort;
      n.maxShort = nd.maxShort;
      n.marginMax = nd.marginMax;
      n.marginCalled = nd.marginCalled;
      n.p = nd.p;
      n.riskMul = 1;
      n.shortTimer = 0;
      n.trades = [];
      n.history = [];
      n.beliefs = Object.create(null);
      n.watch = [];
      for (var k = 0; k < nd.watch.length; k++) {
        var ws = w.byId.get(nd.watch[k]);
        if (ws) n.watch.push(ws);
      }
      loadPos(n, nd.pos, w.byId);
      w.npcs.push(n);
    }

    function buildFund(fd, isPlayerFund) {
      var f = Object.create(Fund.prototype);
      f.world = w;
      f.id = fd.id || (isPlayerFund ? 'FUND' : 'FUND_AI');
      f.isPlayer = false; f.isMM = false; f.isFund = true;
      f.isShark = !!fd.isShark; f.nameEn = fd.nameEn || '';
      f.initial = fd.initial || 0; f.day0 = fd.day0 || 0;
      f.phase = fd.phase || ''; f.refinanced = !!fd.refinanced; f.targets = [];
      if (f.isShark) { f.units = fd.units; f.nav = fd.nav; }
      f.name = fd.name;
      f.manager = w.player;
      f.cash = fd.cash;
      f.units = fd.units;
      f.nav = fd.nav;
      f.state = fd.state;
      f.target = fd.target;
      f.raiseEnd = fd.raiseEnd;
      f.createdDay = fd.createdDay;
      f.feeRate = FUND_FEE;
      f.feePaid = fd.feePaid;
      f.navHistory = fd.navHistory || [];
    f.navDays = fd.navDays || [];
    f.reports = fd.reports || [];
    f.auto = fd.auto || { dca: { on: false, amount: 0, every: 21 }, trim: { on: false, pct: 0, every: 21 } };
    f.navDays = fd.navDays || [];
    f.reports = fd.reports || [];
    f.auto = fd.auto || { dca: { on: false, amount: 0, every: 21 }, trim: { on: false, pct: 0, every: 21 } };
      f.orders = [];
      f.realized = fd.realized || 0;
      f.log = [];
      f.ai = !!fd.ai;
      f.style = fd.style || null;
      loadPos(f, fd.pos, w.byId);
      f.holders = [];
      for (var h = 0; h < (fd.holders || []).length; h++) {
        var hh = fd.holders[h];
        var ag = hh[0] === 'PLAYER' ? w.player : null;
        if (!ag) {
          for (var q2 = 0; q2 < w.npcs.length; q2++) if (w.npcs[q2].id === hh[0]) { ag = w.npcs[q2]; break; }
        }
        if (ag) f.holders.push({ agent: ag, units: hh[1] });
      }
      return f;
    }

    if (o.fund) {
      w.fund = buildFund(o.fund, true);
      w.funds.push(w.fund);
    }
    for (i = 0; i < (o.funds || []).length; i++) w.funds.push(buildFund(o.funds[i], false));

    if (o.co) {
      var cd = o.co;
      var co = Object.create(Company.prototype);
      co.world = w;
      co.name = cd.name; co.sectors = cd.sectors; co.stockId = cd.stockId;
      co.capital = cd.capital; co.rnd = cd.rnd; co.staff = cd.staff;
      co.depts = cd.depts; co.subs = cd.subs || []; co.contracts = cd.contracts || [];
      co.offers = cd.offers || []; co.offerSeq = cd.offerSeq || 1;
      co.orders = cd.orders || []; co.orderSeq = cd.orderSeq || 1;
      co.lastProfit = cd.lastProfit || 0; co.totalProfit = cd.totalProfit || 0;
      co.lossMonths = cd.lossMonths || 0; co.lossStreak = cd.lossStreak || 0; co.unlimited = !!cd.unlimited;
      co._baseName = cd._baseName || null; co._baseNameEn = cd._baseNameEn || null;
      co.subSeq = cd.subSeq || 0;
      co.head = cd.head || { basic: 0, tech: 0, engineer: 0 };
      co.wage = cd.wage || { basic: 600000, tech: 800000, engineer: 1400000 };
      co.wageAuto = cd.wageAuto !== false;
      co.tea = cd.tea || { on: false, value: 100000 };
      co.leave = cd.leave || { on: false, days: 5 };
      co.ins = cd.ins || {}; co.allow = cd.allow || {};
      co.workSys = cd.workSys || 'five2'; co.overtime = cd.overtime || 'none';
      co.raiseCd = cd.raiseCd || 0; co.raiseLog = cd.raiseLog || [];
      // 旧存档：只有 staff 没有 head，则把人数全算成普通员工
      if ((!cd.head || (!cd.head.basic && !cd.head.tech && !cd.head.engineer)) && cd.staff) {
        co.head = { basic: cd.staff, tech: 0, engineer: 0 };
      }
      co.people = cd.people || {};
      co.managers = cd.managers || [];
      co.syncStaff();
      co.divSeq = cd.divSeq || 0;
      co.divisions = (cd.divisions || []).map(function (d) {
        return { id: d.id, key: d.key, name: d.name, level: d.level, budget: d.budget, staff: d.staff, cash: d.cash, day: d.day };
      });
      co.people = cd.people || {};
      co.managers = (cd.managers || []).map(function (m) { return { id: m.id, role: m.role, divId: m.divId, person: m.person }; });
      co.pool = []; co.poolByRole = {}; co.poolDayRole = {};
      co.deptBudget = cd.deptBudget || {}; co.deptStaff = cd.deptStaff || {};
      co.taxPlan = !!cd.taxPlan; co.taxEvade = !!cd.taxEvade; co.reportMode = cd.reportMode || 'fair';
      co.taxOwed = cd.taxOwed || 0; co.evaded = cd.evaded || 0; co.fined = cd.fined || 0;
      co.exposure = cd.exposure || 0; co.lastReported = cd.lastReported || 0;
      co.divPayout = cd.divPayout || 0.3; co.debt = cd.debt || 0; co.buybackCd = cd.buybackCd || 0;
      co.acq = cd.acq || [];
      co.holdings = cd.holdings || [];
      co.deals = cd.deals || [];
      co.acqSeq = cd.acqSeq || 0;
      co.pendingBoard = cd.pendingBoard || [];
      co.union = !!cd.union; co.indep = !!cd.indep; co.aide = !!cd.aide;
      co.happinessPenalty = cd.happinessPenalty || 0;
      co.esopDay = cd.esopDay || 0; co.auditorDay = cd.auditorDay || 0;
      // 子公司 CEO 重新挂回人
      (function (cc) {
        for (var si = 0; si < cc.subs.length; si++) {
          var sb = cc.subs[si];
          if (!sb.personId) continue;
          if (sb.personId.charAt(0) === 'P') {
            for (var rk3 in cc.people) if (cc.people[rk3] && 'P' + cc.people[rk3].id === sb.personId) sb.person = cc.people[rk3];
          } else {
            for (var mi = 0; mi < cc.managers.length; mi++) {
              var mm = cc.managers[mi];
              if (mm.person && 'M' + mm.id === sb.personId) sb.person = mm.person;
            }
          }
        }
      })(co);
      co.history = cd.history || [];
      w.co = co;
      var cs = w.byId.get(co.stockId);
      if (cs) cs.co = co;
    }

    w._updateStats();
    w._rank();
    for (i = 0; i < w.mms.length; i++) w.mms[i].quote(w);
    return w;
  };

  // ---------------------------------------------------------------- exports
  var api = {
    World: World, Stock: Stock, NPC: NPC, Book: Book, MarketMaker: MarketMaker, Fund: Fund,
    Company: Company,
    SHARE_POWERS: SHARE_POWERS,
    ROLE_TREE: ROLE_TREE,
    DEPT_TYPES: DEPT_TYPES,
    DEPT_KEYS: DEPT_KEYS,
    ROLE_DEF: ROLE_DEF,
    TRAITS: TRAITS,
    EDU_NAMES: EDU_NAMES,
    SECTORS: SECTORS, ARCH: ARCH, CHAIN: CHAIN,
    LOT: LOT, TICKS_PER_YEAR: TICKS_PER_YEAR, ANNUAL_GROWTH: ANNUAL_GROWTH,
    PHASES: PHASES, FUND_MIN_EQUITY: FUND_MIN_EQUITY, FUND_LIQUIDATE_AT: FUND_LIQUIDATE_AT,
    COMPANY_MIN_EQUITY: COMPANY_MIN_EQUITY, COMPANY_SHARES: COMPANY_SHARES,
    DEPT_COST: DEPT_COST, HIRE_COST: HIRE_COST, SUB_COST: SUB_COST,
    RAISE_MAX_PCT: RAISE_MAX_PCT, MGMT_TOOLS: MGMT_TOOLS, HALF_DAYS: HALF_DAYS,
    WAGE_LEVELS: WAGE_LEVELS, INS_ITEMS: INS_ITEMS, ALLOW_ITEMS: ALLOW_ITEMS,
    WORK_SYSTEMS: WORK_SYSTEMS, OVERTIME_SYSTEMS: OVERTIME_SYSTEMS,
    ORDER_TYPES: ORDER_TYPES, ORDER_STAGES: ORDER_STAGES, SUPPLY: SUPPLY, PROMO_STEP: PROMO_STEP, DIV_MAX: DIV_MAX,
    SUB_BY_DEPT: SUB_BY_DEPT,
    FUND_STYLES: FUND_STYLES,
    dateStr: dateStr,
    // 盘中时钟：0~11 → 9:30-11:30，12~23 → 13:00-15:00，每格 10 分钟
    phaseClock: function (phase) {
      var m = phase < 12 ? (570 + phase * 10) : (780 + (phase - 12) * 10);
      var hh = Math.floor(m / 60), mm = m % 60;
      return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
    }
  };

  // ================================================================== 银行
  // 银行是一家上市公司（每股一盘必有），但存款不是它的股份：市值只看股票，
  // 存款是负债，贷款是资产。存款进出只是在两个现金账户之间搬，不动 M 总量。
  var BANK_NAMES = [['华夏工商银行','Huaxia ICB'], ['中兴商业银行','Zhongxing Commercial'], ['长河银行','Longriver Bank'], ['远东国民银行','Far East National']];
  var BANK_DEMAND_RATE = 0.005;                                  // 活期 0.5%
  var BANK_FIXED = { m3: { days: 90, rate: 0.020 }, m6: { days: 180, rate: 0.024 }, y1: { days: 365, rate: 0.030 } };
  var BANK_LEND = 0.075;                                         // 基础放款利率（对个人）
  var BANK_TERMS = [                                             // 金额越大期限越长、利率越低
    { max: 5000000, days: 30, rate: 0.085 },                      // ≤5 万元：一个月
    { max: 50000000, days: 90, rate: 0.080 },                     // ≤50 万：三个月
    { max: 500000000, days: 180, rate: 0.074 },                   // ≤500 万：半年
    { max: Infinity, days: 365, rate: 0.068 }                     // 更大：一年
  ];

  World.prototype._ensureBank = function () {
    var pick = null;
    // 已经有银行（含玩家自建）就不要再重建，否则会把民营银行冲掉
    if (this.banks && this.banks.length && this.bank) {
      for (var bi = 0; bi < this.banks.length; bi++) {
        if (String(this.banks[bi].id) === String(this.bank.id)) { this.banks[bi] = this.bank; break; }
      }
      if (this.banks.indexOf(this.bank) < 0) this.banks.unshift(this.bank);
      var p0 = this.byId.get(this.bank.stockId);
      if (p0) { p0.isBank = true; this._syncBanks(); return p0; }
    }
    for (var i = 0; i < this.stocks.length; i++) {
      if (this.stocks[i].sector === 'finance' && this.stocks[i].zh && /银行/.test(this.stocks[i].zh)) { pick = this.stocks[i]; break; }
    }
    if (!pick) {
      // 保留股里没有银行就现造一家，保证每局都有
      var nm = BANK_NAMES[Math.floor(this.rng() * BANK_NAMES.length)];
      var code = '600601';
      while (this.byId.get(code)) code = String(parseInt(code, 10) + 1);
      var sh = Math.floor((Math.max(3e9, this._marketCap() * 0.06)) / 800 / LOT) * LOT;
      var def = [code, nm[0], nm[1], 'finance', sh, 800, SECTORS.finance.pe];
      var s = new Stock(def, this.stocks.length);
      s.world = this; s.dyn = true;
      s.epsTTM = Math.max(1, Math.round(s.price / SECTORS.finance.pe));
      s.epsQ = [s.epsTTM / 4, s.epsTTM / 4, s.epsTTM / 4, s.epsTTM / 4];
      s.bookValue = Math.round(s.price / 1.4);
      s.cash = 0;
      s.isBank = true;
      this.stocks.push(s);
      this.byId.set(s.id, s);
      var mm = new MarketMaker(s, this._fundMM(Math.round(s.price * sh * 0.05)), 0);
      s.mm = mm; this.mms.push(mm); mm.quote(this);
      pick = s;
    }
    pick.isBank = true;
    var seed = Math.round(this._totalMoney() * 0.06);
    var _cor0 = this._rateCorridor ? this._rateCorridor() : { mid: 0.028 };
    this.bank = { focus: 'policy',
      rateY1: 0.03, rateM6: 0.0246, rateM3: 0.0192, rateDemand: 0.005,
  loanRate: 0.055, loanShort: 0.062, rateHistory: [],
      id: 'B1', stockId: pick.id, ownerType: 'state', cash: seed, capital: Math.round(seed * 0.22),
      deposits: [], loans: [], loanSeq: 1, depositSeq: 1,
      interestIn: 0, interestOut: 0, writtenOff: 0, defaulted: 0, profit: 0,
      history: [], failed: false, bailouts: 0
    };
    this.banks = [this.bank];
    if (this._pendingBankCapital) { this.banks[0].cash = Math.round((this.banks[0].cash || 0) + this._pendingBankCapital); this._pendingBankCapital = 0; }
    this.bankSeq = 1;
    this._syncBanks();
    // 每局至少保证两家银行：不足就把一只金融股改成银行（只改名字，不改 id/代码）
    var guard = 0;
    while (this.banks.length < 2 && guard++ < 8) {
      var cand = null;
      for (var ci = 0; ci < this.stocks.length; ci++) {
        var cs = this.stocks[ci];
        if (cs.removed || cs.sector !== 'finance' || cs.isBank) continue;
        if (cs.zh && /银行/.test(cs.zh)) continue;
        cand = cs; break;
      }
      if (!cand) break;
      var root = (cand.zh || '中信').slice(0, 2);
      cand.zh = root + '银行';
      cand.en = (root === '中信' ? 'CITIC' : (cand.en || 'Bank').split(' ')[0]) + ' Bank';
      this._syncBanks();
    }
    // v126：初始化时划给「私人银行」的那一份本金（在 _setup 里挂账），
    // 有两家银行就给第二家，否则并入国家银行
    if (this._pendingPrivateBankCash) {
      var pbc = Math.round(this._pendingPrivateBankCash);
      this._pendingPrivateBankCash = 0;
      var pbk = (this.banks && this.banks.length > 1) ? this.banks[1] : this.banks[0];
      if (pbk) pbk.cash = Math.round((pbk.cash || 0) + pbc);
    }
    return pick;
  };


  // 把行情里的每一家“银行”公司都注册成一家可访问的银行（含 IPO 新上市的）
  World.prototype._syncBanks = function () {
    if (!this.bank) return 0;
    var self = this, added = 0;
    var FOCUS_POOL = ['deposit', 'retail', 'corp', 'bond', 'retail', 'deposit'];
    var has = {};
    for (var bi = 0; bi < this.banks.length; bi++) has[String(this.banks[bi].stockId)] = this.banks[bi];
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (s.removed) continue;
      if (s.sector !== 'finance') continue;
      if (!s.zh || !/银行/.test(s.zh)) continue;
      if (has[String(s.id)]) { s.isBank = true; continue; }
      // 需要补一条记录：本金从居民部门划转（不是印钱，M 守恒）
      var seed = Math.min(Math.round(this.pools.household * 0.05), Math.round(this._totalMoney() * 0.012));
      seed = Math.max(0, Math.round(seed));
      if (seed < 1000000) { s.isBank = true; continue; }   // 池子太小就只做标记，不建账
      this.pools.household -= seed;
      var cor = this._rateCorridor ? this._rateCorridor() : { mid: 0.028, lo: 0.005, hi: 0.06 };
      var focus = FOCUS_POOL[Math.floor(this.rng() * FOCUS_POOL.length)];
      var focusDef = (BANK_FOCUS && BANK_FOCUS[focus]) || { pos: 0.5, loanMul: 1, aff: 1 };
      var mid = (cor.lo + cor.hi) / 2;
      var want = cor.lo + (mid - cor.lo) * focusDef.pos * 2;
      want = Math.max(cor.lo, Math.min(cor.hi, want));
      this.bankSeq = (this.bankSeq || 1) + 1;
      var nb = {
        focus: focus,
        rateY1: want, rateM6: want * 0.82, rateM3: want * 0.64, rateDemand: want * 0.16,
        loanRate: Math.min(0.12, want + 0.020 + (focusDef.loanMul || 1) * 0.008),
        loanShort: Math.min(0.12, want + 0.028), rateHistory: [],
        id: 'B' + this.bankSeq, stockId: s.id, ownerType: 'private',
        cash: seed, capital: Math.round(seed * 0.22),
        deposits: [], loans: [], loanSeq: 1, depositSeq: 1,
        interestIn: 0, interestOut: 0, writtenOff: 0, defaulted: 0, profit: 0,
        history: [], failed: false, bailouts: 0
      };
      nb.rateHistory.push({ day: this.day, dep: nb.rateY1, loan: nb.loanRate });
      this.banks.push(nb);
      has[String(s.id)] = nb;
      s.isBank = true;
      added++;
    }
    return added;
  };

  // 玩家可以自己开一家银行：吸储、放贷（放贷的钱不许进股市，这是规矩）
  World.prototype.foundBank = function (opts) {
    opts = opts || {};
    if (this.co) return { ok: false, why: 'hascompany' };          // 一个身份只能干一件事
    var need = 10000000000;                                        // 10 亿元
    if (this.player.equity() < need) return { ok: false, why: 'capital', need: need };
    var capital = Math.round(opts.capital || need);
    if (capital < need || capital > this.player.cash) return { ok: false, why: 'cash', need: need };
    var nm = opts.name || '我的银行';
    var code = '601601';
    while (this.byId.get(code)) code = String(parseInt(code, 10) + 1);
    var shares = Math.floor(capital / 400 / LOT) * LOT;
    var def = [code, nm, opts.nameEn || nm, 'finance', shares, 400, SECTORS.finance.pe];
    var s = new Stock(def, this.stocks.length);
    s.world = this; s.dyn = true; s.isBank = true;
    s.epsTTM = Math.max(1, Math.round(s.price / SECTORS.finance.pe));
    s.epsQ = [s.epsTTM / 4, s.epsTTM / 4, s.epsTTM / 4, s.epsTTM / 4];
    s.bookValue = Math.round(s.price / 1.4);
    s.cash = 0;
    this.stocks.push(s); this.byId.set(s.id, s);
    var mm = new MarketMaker(s, this._fundMM(Math.round(s.price * shares * 0.05)), 0);
    s.mm = mm; this.mms.push(mm); mm.quote(this);
    this.player.cash -= capital;
    var b = {
      id: 'B' + ((this.bankSeq = (this.bankSeq || 1) + 1)),
      stockId: s.id, ownerType: 'player', cash: capital, capital: capital,
      deposits: [], loans: [], loanSeq: 1, depositSeq: 1,
      interestIn: 0, interestOut: 0, writtenOff: 0, defaulted: 0, profit: 0,
      history: [], failed: false, bailouts: 0
    };
    b.focus = opts.focus || 'deposit';
    var cor0 = this._rateCorridor();
    b.rateY1 = cor0.lo + 0.5 * (cor0.hi - cor0.lo);
    b.rateM6 = b.rateY1 * 0.82; b.rateM3 = b.rateY1 * 0.64; b.rateDemand = b.rateY1 * 0.16;
    b.loanRate = Math.round((b.rateY1 + 0.025) * 10000) / 10000;
    if (!b.rateHistory) b.rateHistory = [];
    b.rateHistory.push({ day: this.day, dep: b.rateY1, dep0: b.rateDemand, dep3: b.rateM3, dep6: b.rateM6, loan: b.loanRate, loanL: (b.loanRate || 0.055) * 0.9 });
    if (b.rateHistory.length > 400) b.rateHistory.shift();
    this.banks.push(b);
    this._news(nm + '获准设立，注册资本 ' + (capital / 1e8).toFixed(1) + ' 亿元。', nm + ' is licensed as a bank.', 'company', 1, s.id);
    return { ok: true, bankId: b.id, stockId: s.id, capital: capital };
  };

  // 玩家银行放贷给某家公司（模板只是默认值，数值可改）
  World.prototype.playerBankLend = function (bankId, stockId, amount, days, rate) {
    var b = null, i;
    for (i = 0; i < this.banks.length; i++) if (this.banks[i].id === bankId) b = this.banks[i];
    if (!b || b.ownerType !== 'player' || b.failed) return { ok: false, why: 'nobank' };
    var s = this.byId.get(stockId);
    if (!s || s.removed) return { ok: false, why: 'nocorp' };
    if (s.isBank) return { ok: false, why: 'nocorp' };
    amount = Math.round(amount || 0);
    if (amount < 1000000) return { ok: false, why: 'small' };
    if (b.cash < amount) return { ok: false, why: 'bankcash' };
    days = Math.max(30, Math.min(1460, Math.round(days || 365)));
    rate = Math.max(0.02, Math.min(0.20, rate || 0.06));
    var l = {
      id: 'L' + (b.loanSeq++), owner: 'CO:' + stockId, company: stockId,
      principal: amount, rate: rate, days: days, startDay: this.day,
      due: this.day + days, outstanding: amount, status: 'live', lender: b.id
    };
    s.cash += amount; b.cash -= amount;
    b.loans.push(l);
    if (s.co) s.co.bankDebt = (s.co.bankDebt || 0) + amount;
    s.bankDebt = (s.bankDebt || 0) + amount;
    if (s.co) s.co.bankLoanIds = s.co.bankLoanIds || [];
    if (s.co) s.co.bankLoanIds.push(l.id);
    this._news((this.bankStockOf(b) ? this.bankStockOf(b).zh : '银行') + '向' + s.zh + '发放 ' + (amount / 1e6).toFixed(0) + ' 万元贷款。',
      'A bank lends ' + (amount / 1e8).toFixed(1) + 'M yuan to ' + s.en + '.', 'company', 2, s.id);
    return { ok: true, id: l.id, amount: amount, days: days, rate: rate };
  };

  World.prototype.bankStockOf = function (b) {
    return b ? this.byId.get(b.stockId) : null;
  };

  // 银行资不抵债：国家控股的由财政兜底（从无主的钱里抽），私人的直接倒闭
  World.prototype._bankResolve = function (b) {
    if (b.failed) return;
    var owed = 0, i;
    for (i = 0; i < b.deposits.length; i++) owed += b.deposits[i].amount;
    if (b.cash >= 0 && b.cash >= owed * 0.15) return;        // 还撑得住
    if (b.ownerType === 'state') {
      var need = Math.round(owed * 0.25 - b.cash);
      var pool = this.pools.household;   // v115：政府金库已并入
      if (need > 0 && pool > 0) {
        var take = Math.min(need, Math.round(this.pools.household * 0.8));
        this.pools.household -= take;
        b.cash += take;
        b.bailouts = (b.bailouts || 0) + take;
        this._news('监管部门对' + (this.bankStockOf(b) ? this.bankStockOf(b).zh : '银行') + '实施救助，财政注资 ' + (take / 1e8).toFixed(1) + ' 亿元。',
          'The regulator recapitalises a state bank with ' + (take / 1e8).toFixed(1) + 'M yuan.', 'bad', 1, null);
      }
    } else {
      b.failed = true;
      // 储户按 60% 赔付，剩下的就是损失；贷款被打折核销
      for (i = 0; i < b.deposits.length; i++) {
        var d = b.deposits[i], pay = Math.round(d.amount * 0.6);
        if (b.cash >= pay) { b.cash -= pay; } else { pay = Math.max(0, b.cash); b.cash = 0; }
        var ow = d.owner === 'PLAYER' ? this.player : null;
        if (!ow) for (var k = 0; k < this.npcs.length; k++) if (this.npcs[k].id === d.owner) { ow = this.npcs[k]; break; }
        if (ow) ow.cash += pay;
      }
      b.deposits = [];
      b.writtenOff += b.loans.reduce(function (x, y) { return x + y.outstanding; }, 0);
      b.loans = [];
      var bs = this.bankStockOf(b);
      if (bs) { bs.removed = true; }
      this._news('一家私人银行因资不抵债被接管，储户按 60% 获赔。', 'A private bank failed; depositors recovered 60%.', 'bad', 1, null);
    }
  };

  World.prototype.bankStock = function () {
    return this.bank ? this.byId.get(this.bank.stockId) : null;
  };

  // 存钱（活期 / 定期）。存款不是股份，只是负债。
  World.prototype.bankDeposit = function (agent, kind, amount) {
    var b = this.bank; if (!b) return { ok: false, why: 'nobank' };
    amount = Math.round(amount || 0);
    if (amount < 10000) return { ok: false, why: 'small' };
    if (agent.cash < amount) return { ok: false, why: 'cash' };
    var fixed = BANK_FIXED[kind];
    if (kind !== 'demand' && !fixed) return { ok: false, why: 'kind' };
    var termDays = fixed ? fixed.days : 0;
    var td = fixed ? Math.round(fixed.days * 250 / 365) : 0;   // 交易日口径
    var liveRate = kind === 'demand'
      ? (b.rateDemand || BANK_DEMAND_RATE)
      : (kind === 'm3' ? (b.rateM3 || fixed.rate) : (kind === 'm6' ? (b.rateM6 || fixed.rate) : (b.rateY1 || fixed.rate)));
    if (!(liveRate > 0)) liveRate = fixed ? fixed.rate : BANK_DEMAND_RATE;
    var d = {
      id: 'D' + (b.depositSeq++), owner: agent.id, kind: kind,
      amount: amount, rate: liveRate,
      startDay: this.day, due: fixed ? this.day + td : this.day, paid: 0,
      termDays: termDays, tradeDays: td,
      startDate: dateStr(this.date),
      dueDate: fixed ? dateStr(addBizDays(this.date, td)) : ''
    };
    agent.cash -= amount;
    b.cash += amount;
    b.deposits.push(d);
    if (!agent.deposits) agent.deposits = [];
    agent.deposits.push(d.id);
    return { ok: true, id: d.id, due: d.due, rate: d.rate, amount: amount };
  };

  World.prototype.bankWithdraw = function (agent, depositId, opts) {
    var b = this.bank; if (!b) return { ok: false, why: 'nobank' };
    for (var i = 0; i < b.deposits.length; i++) {
      var d = b.deposits[i];
      if (d.id !== depositId || d.owner !== agent.id) continue;
      var days = Math.max(0, this.day - d.startDay);
      var early = d.kind !== 'demand' && this.day < d.due;
      var interest = Math.round(d.amount * d.rate * days / 250);
      var penalty = 0;
      if (early) {
        interest = Math.round(interest * 0.5);            // 提前支取：利息按活期折算
        penalty = Math.min(interest, Math.round(d.amount * 0.005));  // 违约金 0.5% 本金，最多把利息扣光
        if (!(opts && opts.force)) {
          return { ok: false, why: 'early', interest: interest, penalty: penalty, early: true };
        }
      }
      var back = d.amount + Math.max(0, interest - penalty);   // 本金全额退还
      // 银行现金不足：政策性银行向财政拆借，民营银行按当日额度限流
      if (b.cash < back && b.ownerType === 'state') {
        var need = back - b.cash;
        var got = Math.min(need, Math.max(0, this.pools.household));
        this.pools.household -= got; b.cash += got; b.bailouts += got;
      }
      if (b.cash < back) return { ok: false, why: 'bankcash', short: back - b.cash };
      // 挤兑风控：非玩家取款时，单笔不得超过银行现金的 8%，超出部分排队到下一交易日
      if (agent.id !== this.player.id && back > b.cash * 0.08) {
        b.queued = (b.queued || 0) + 1;
        return { ok: false, why: 'queued' };
      }
      b.cash -= back; agent.cash += back;
      b.interestOut += interest;
      b.deposits.splice(i, 1);
      if (agent.deposits) agent.deposits.splice(agent.deposits.indexOf(d.id), 1);
      return { ok: true, back: back, interest: interest, early: early };
    }
    return { ok: false, why: 'nodeposit' };
  };

  World.prototype.bankTermsFor = function (amount) {
    for (var i = 0; i < BANK_TERMS.length; i++) if (amount <= BANK_TERMS[i].max) return BANK_TERMS[i];
    return BANK_TERMS[BANK_TERMS.length - 1];
  };

  // 借钱（个人/玩家）。先看银行有没有钱、这人信用够不够。
  World.prototype.bankLoan = function (agent, amount) {
    var b = this.bank; if (!b) return { ok: false, why: 'nobank' };
    amount = Math.round(amount || 0);
    if (amount < 10000) return { ok: false, why: 'small' };
    if (b.cash < amount) return { ok: false, why: 'bankcash' };
    var eq = agent.equity ? agent.equity() : 0;
    var limit = Math.round(Math.max(0, eq) * 1.2) + 20000000;   // 最多借到 1.2 倍净资产 + 20 万
    if (amount > limit) return { ok: false, why: 'credit', limit: limit };
    var tm = this.bankTermsFor(amount);
    var l = {
      id: 'L' + (b.loanSeq++), owner: agent.id, principal: amount,
      rate: tm.rate, days: tm.days, startDay: this.day, due: this.day + tm.days,
      outstanding: amount, status: 'live',
      startDate: dateStr(this.date),
      dueDate: dateStr(addBizDays(this.date, tm.days))
    };
    agent.cash += amount;
    b.cash -= amount;
    b.loans.push(l);
    agent.bankLoans = (agent.bankLoans || 0) + amount;
    agent.bankLoanIds = agent.bankLoanIds || [];
    agent.bankLoanIds.push(l.id);
    return { ok: true, id: l.id, amount: amount, rate: l.rate, due: l.due, days: l.days };
  };

  World.prototype.bankRepay = function (agent, loanId, amount) {
    var b = this.bank; if (!b) return { ok: false, why: 'nobank' };
    for (var i = 0; i < b.loans.length; i++) {
      var l = b.loans[i];
      if (l.id !== loanId || l.owner !== agent.id || l.status !== 'live') continue;
      amount = Math.min(Math.round(amount || l.outstanding), l.outstanding, agent.cash);
      if (amount <= 0) return { ok: false, why: 'cash' };
      agent.cash -= amount; b.cash += amount;
      l.outstanding -= amount;
      agent.bankLoans = Math.max(0, (agent.bankLoans || 0) - amount);
      if (l.outstanding <= 0) { l.status = 'done'; b.interestIn += Math.round(l.principal * l.rate * l.days / 365); }
      return { ok: true, paid: amount, left: l.outstanding };
    }
    return { ok: false, why: 'noloan' };
  };

  // 公司贷款：银行会给一个"综合能力"报价，越健康越便宜、额度越大
  World.prototype.bankQuoteCompany = function (stockId, amount) {
    var s = this.byId.get(stockId), b = this.bank;
    if (!s || !s.co || !b) return null;
    var co = s.co;
    var assets = (co.capital || 0) + Math.max(0, s.cash || 0);
    var debt = co.bankDebt || 0;
    var lever = assets > 0 ? debt / assets : 1;
    var quality = co.productPower ? co.productPower() : 1;
    var score = 0.55 + (quality - 1) * 0.5 + (co.happiness ? (co.happiness() - 50) / 200 : 0) - lever * 0.5 - (co.exposure || 0) * 1.6;
    score = Math.max(0.12, Math.min(1.35, score));
    var rate = Math.round((0.088 - score * 0.03) * 1000) / 1000;      // 5.8% ~ 8.5%
    var maxAmt = Math.round(assets * (0.35 + score * 0.55));
    var tm = this.bankTermsFor(amount || maxAmt);
    return { ok: true, score: score, rate: rate, maxAmount: maxAmt, days: tm.days, amount: Math.min(amount || maxAmt, maxAmt) };
  };

  World.prototype.bankLoanCompany = function (stockId, amount) {
    var s = this.byId.get(stockId), b = this.bank;
    if (!s || !s.co || !b) return { ok: false, why: 'noco' };
    var q = this.bankQuoteCompany(stockId, amount);
    if (!q) return { ok: false, why: 'quote' };
    amount = Math.round(amount || q.maxAmount);
    if (amount > q.maxAmount) return { ok: false, why: 'limit', max: q.maxAmount };
    if (b.cash < amount) return { ok: false, why: 'bankcash' };
    var l = {
      id: 'L' + (b.loanSeq++), owner: 'CO:' + stockId, company: stockId,
      principal: amount, rate: q.rate, days: q.days, startDay: this.day,
      due: this.day + q.days, outstanding: amount, status: 'live'
    };
    s.cash += amount; b.cash -= amount;
    b.loans.push(l);
    s.co.bankDebt = (s.co.bankDebt || 0) + amount;
    s.co.bankLoanIds = s.co.bankLoanIds || [];
    s.co.bankLoanIds.push(l.id);
    this._news(s.zh + '与' + (this.bankStock() ? this.bankStock().zh : '银行') + '签署 ' + (amount / 1e6).toFixed(0) + ' 万元授信协议。',
      s.en + ' signs a ' + (amount / 1e8).toFixed(1) + 'M yuan credit facility.', 'company', 2, s.id);
    return { ok: true, id: l.id, amount: amount, rate: l.rate, days: q.days };
  };

  // 每天：到期收本息、违约核销、给定期存款计提
  World.prototype._bankStep = function () {
    if (!this.banks) return;
    for (var bi = 0; bi < this.banks.length; bi++) this._bankStepOne(this.banks[bi]);
  };

  World.prototype._bankStepOne = function (b) {
    if (b && !b.failed) this._bankBonds(b);
    if (!b || b.failed) return;
    var i, l, agent;
    for (i = b.loans.length - 1; i >= 0; i--) {
      l = b.loans[i];
      if (l.status !== 'live') continue;
      var owed = Math.round(l.outstanding * (1 + l.rate * l.days / 365));
      if (this.day < l.due) continue;
      if (l.company) {
        var cs = this.byId.get(l.company);
        if (!cs || cs.removed) { b.writtenOff += owed; b.defaulted++; l.status = 'bad'; b.loans.splice(i, 1); continue; }
        var pay = Math.min(owed, Math.max(0, cs.cash));
        cs.cash -= pay; b.cash += pay;
        if (cs.co) cs.co.bankDebt = Math.max(0, (cs.co.bankDebt || 0) - l.outstanding);
        if (pay < owed) {
          b.writtenOff += owed - pay; b.defaulted++;
          if (cs.co) cs.co.exposure = (cs.co.exposure || 0) + 0.25;
          else cs.sentiment = Math.max(-2.5, (cs.sentiment || 0) - 0.35);
          this._news(cs.zh + '未能按期偿还银行贷款，' + (pay < owed ? '部分本息被核销。' : '已结清。'), cs.en + ' missed a bank repayment.', 'bad', 1, cs.id);
        } else b.interestIn += owed - l.outstanding;
        l.status = 'done'; b.loans.splice(i, 1);
        continue;
      }
      agent = null;
      if (l.owner === 'PLAYER') agent = this.player;
      else for (var k = 0; k < this.npcs.length; k++) if (this.npcs[k].id === l.owner) { agent = this.npcs[k]; break; }
      if (!agent || agent.dead) { b.writtenOff += owed; b.defaulted++; l.status = 'bad'; b.loans.splice(i, 1); continue; }
      if (agent.cash >= owed) {
        agent.cash -= owed; b.cash += owed;
        b.interestIn += owed - l.outstanding;
        agent.bankLoans = Math.max(0, (agent.bankLoans || 0) - l.outstanding);
        l.status = 'done'; b.loans.splice(i, 1);
      } else {
        // 还不上：先把他手里的持仓卖掉抵债（银行接手残值），剩下的才核销
        var pay2 = Math.max(0, agent.cash);
        agent.cash -= pay2; b.cash += pay2;
        var short2 = owed - pay2;
        if (short2 > 0 && agent.positions) {
          var ids2 = [];
          for (var it2 = agent.positions.keys(), r2 = it2.next(); !r2.done; r2 = it2.next()) ids2.push(r2.value);
          for (var q2 = 0; q2 < ids2.length && short2 > 0; q2++) {
            var ps2 = agent.positions.get(ids2[q2]);
            var st2 = this.byId.get(ids2[q2]);
            if (!ps2 || !st2 || ps2.qty <= 0) continue;
            var needQ = Math.ceil(short2 / Math.max(1, st2.price) / LOT) * LOT;
            var sellQ = Math.min(ps2.qty, needQ);
            var got = sellQ * st2.price;
            ps2.qty -= sellQ;
            if (ps2.qty <= 0) agent.positions.delete(ids2[q2]);
            agent.cash += got; b.cash -= got;      // 银行直接接手这批股份的现值
            st2.cash = (st2.cash || 0);
            short2 -= got;
            b.takenOver = (b.takenOver || 0) + got;
          }
        }
        b.writtenOff += Math.max(0, short2); b.defaulted++;
        agent.bankLoans = 0; agent.bankDefaulted = (agent.bankDefaulted || 0) + 1;
        l.status = 'bad'; b.loans.splice(i, 1);
        if (agent.isPlayer) this._news('你的银行贷款逾期，剩余本息被核销。', 'Your bank loan went delinquent.', 'bad', 1, null);
      }
    }
    // 存款利息按日计提，到期一次性付（这里只累计，取款时结算）
    b.profit = b.interestIn - b.interestOut - b.writtenOff;
    if (this.day % 5 === 0) {
      var bs = this.bankStock();
      if (bs) {
        var lv = b.loans.reduce(function (x, y) { return x + y.outstanding; }, 0);
        b.history.push({ day: this.day, deposits: b.deposits.reduce(function (x, y) { return x + y.amount; }, 0), loans: lv, profit: b.profit });
        if (b.history.length > 240) b.history.shift();
      }
    }
    this._bankResolve(b);
  };

  // NPC 行为：缺钱的借、有钱的存

  World.prototype._depositTo = function (b, agent, kind, amount) {
    var save = this.bank; this.bank = b;
    var r = this.bankDeposit(agent, kind, amount);
    this.bank = save;
    return r;
  };
  World.prototype._loanFrom = function (b, agent, amount) {
    var save = this.bank; this.bank = b;
    var r = this.bankLoan(agent, amount);
    this.bank = save;
    return r;
  };
  World.prototype.bankSetRate = function (bankId, key, rate) {
    var b = null, i;
    for (i = 0; i < this.banks.length; i++) if (this.banks[i].id === bankId) b = this.banks[i];
    if (!b || b.ownerType !== 'player') return { ok: false, why: 'nobank' };
    var cor = this._rateCorridor();
    if (!(rate > 0)) rate = cor.mid;
    var clamped = Math.max(cor.lo, Math.min(cor.hi, rate));
    var field = key === 'demand' ? 'rateDemand' : (key === 'm3' ? 'rateM3' : (key === 'm6' ? 'rateM6' : 'rateY1'));
    b[field] = clamped;
    // 一年期是最长端，顺带作为贷款报价的基准；其它期限不动
    if (key === 'y1' || key === 'm6') {
      var spread = 0.020 + ((BANK_FOCUS[b.focus] || {}).loanMul || 1) * 0.008;
      b.loanRate = Math.round(Math.min(0.12, b.rateY1 + spread) * 10000) / 10000;
    }
    // 活期：已存活期存单跟着走（定期按存入时锁定的利率，不受影响）
    if (key === 'demand') {
      for (i = 0; i < b.deposits.length; i++) {
        if (b.deposits[i].kind === 'demand' && b.deposits[i].status !== 'closed') b.deposits[i].rate = clamped;
      }
    }
    // 立刻在曲线上补一个点，保证"当前利率"与"最下方曲线"一致
    if (!b.rateHistory) b.rateHistory = [];
    b.rateHistory.push({ day: this.day, dep: b.rateY1, loan: b.loanRate || (b.rateY1 + 0.025) });
    if (b.rateHistory.length > 400) b.rateHistory = b.rateHistory.slice(-400);
    return { ok: true, rate: clamped, lo: cor.lo, hi: cor.hi, clamped: Math.abs(clamped - rate) > 1e-9 };
  };


  // 银行的"经营侧重"：不是所有银行都靠高息抢存款
  var BANK_FOCUS = {
    deposit: { zh: '储蓄型', en: 'Deposit-led', pos: 0.82, loanMul: 0.92, aff: 1.8, note: '靠近上限吸储，贷款保守' },
    retail: { zh: '零售型', en: 'Retail-led', pos: 0.48, loanMul: 1.06, aff: 1.1, note: '个人存贷都做，利率居中' },
    corp: { zh: '对公型', en: 'Corporate-led', pos: 0.26, loanMul: 1.14, aff: 0.7, note: '低息吸储、重仓企业贷款' },
    bond: { zh: '债券型', en: 'Bond-led', pos: 0.12, loanMul: 0.86, aff: 0.5, note: '主要靠发债，不太在乎存款' },
    policy: { zh: '政策型', en: 'Policy-led', pos: 0.5, loanMul: 1.0, aff: 0.9, note: '听央行指挥，利率贴着走廊中值' }
  };
  World.prototype._rateCorridor = function () {
    // 市场温度：市值/货币总量越高越热 → 走廊整体上移，给降温留空间
    var cm = this.stats.marketCap / Math.max(1, this.stats.moneySupply);
    var base = this.cmBase || 0.25;
    var heat = Math.max(-1, Math.min(1.6, (cm / Math.max(0.05, base) - 1) * 1.4));
    // 政策周期：约 180 个交易日一轮的基准利率摆动（模拟央行松紧），
    // 否则 heat 常年贴着基准值，利率与走势图看起来完全不动。
    var cyc = Math.sin(this.day / 180 * Math.PI * 2) * 0.75
            + Math.sin(this.day / 430 * Math.PI * 2 + 1.1) * 0.30;
    heat += cyc;
    var lo = 0.012 + heat * 0.010;      // 一年期下限
    var hi = 0.038 + heat * 0.026;      // 一年期上限
    lo = Math.max(0.004, Math.min(0.06, lo));
    hi = Math.max(lo + 0.004, Math.min(0.085, hi));
    return { lo: lo, hi: hi, mid: (lo + hi) / 2, heat: heat };
  };
  World.prototype._applyBankPolicy = function () {
    if (this.banks) for (var bi0 = 0; bi0 < this.banks.length; bi0++) this.banks[bi0].queued = 0;
    if (!this.banks) return;
    var cor = this._rateCorridor();
    this.corridor = cor;
    for (var i = 0; i < this.banks.length; i++) {
      var b = this.banks[i];
      if (b.failed) continue;
      var f = BANK_FOCUS[b.focus] || BANK_FOCUS.retail;
      var pos = (typeof f.pos === 'number') ? f.pos : 0.5;
      var want = cor.lo + pos * (cor.hi - cor.lo);
      var cur = (typeof b.rateY1 === 'number' && isFinite(b.rateY1)) ? b.rateY1 : want;
      // 每家银行自己的经营噪声：同一走廊里也会报出不同价格
      var next = cur * 0.55 + want * 0.45 + (this.rng() - 0.5) * 0.006;
      if (next < cor.lo) next = cor.lo;
      if (next > cor.hi) next = cor.hi;
      b.rateY1 = Math.round(next * 10000) / 10000;
      b.rateM6 = Math.round(Math.max(cor.lo * 0.9, b.rateY1 * 0.82) * 10000) / 10000;
      b.rateM3 = Math.round(Math.max(0.004, b.rateY1 * 0.64) * 10000) / 10000;
      b.rateDemand = Math.round(Math.max(0.001, b.rateY1 * 0.16) * 10000) / 10000;
      // 贷款利差随银行侧重与自身风险偏好在 2.0%~3.6% 之间浮动
      var spread = 0.020 + (f.loanMul || 1) * 0.008 + (this.rng() - 0.5) * 0.004;
      b.loanRate = Math.round(Math.min(0.12, b.rateY1 + spread) * 10000) / 10000;
      if (!b.rateHistory) b.rateHistory = [];
      b.rateHistory.push({ day: this.day, dep: b.rateY1, dep0: b.rateDemand, dep3: b.rateM3, dep6: b.rateM6, loan: b.loanRate, loanL: b.loanRate * 0.9 });
      if (b.rateHistory.length > 400) b.rateHistory.shift();
    }
  };
  World.prototype.bankFocusOf = function (bankId) {
    for (var i = 0; i < this.banks.length; i++) if (this.banks[i].id === bankId) return this.banks[i].focus || 'retail';
    return 'retail';
  };


  // ===== 债券：银行发债、玩家/NPC 认购 =====
  World.prototype.bankIssueBond = function (bankId, amount, rate, days, holderId) {
    var b = null, i;
    for (i = 0; i < this.banks.length; i++) if (this.banks[i].id === bankId) b = this.banks[i];
    if (!b || b.failed) return { ok: false, why: 'nobank' };
    amount = Math.round(amount || 0);
    if (amount < 1e7) return { ok: false, why: 'small' };
    days = Math.max(90, Math.min(1825, Math.round(days || 365)));
    var cap = 0.09;
    rate = Math.max(0.01, Math.min(cap, rate || 0.05));
    var holder = holderId ? null : this.player;
    if (!holderId && this.player.cash < amount) return { ok: false, why: 'cash' };
    if (!holderId) this.player.cash -= amount;
    else {
      for (i = 0; i < this.npcs.length; i++) if (this.npcs[i].id === holderId) { holder = this.npcs[i]; break; }
      if (!holder || holder.cash < amount) return { ok: false, why: 'cash' };
      holder.cash -= amount;
    }
    b.cash += amount;
    if (!b.bonds) b.bonds = [];
    var bd = { id: 'BD' + (b.bondSeq = (b.bondSeq || 0) + 1), holder: holder.id, amount: amount,
      rate: rate, days: days, startDay: this.day, due: this.day + days, status: 'live' };
    b.bonds.push(bd);
    this._news(b.name + '发行' + (amount / 1e8).toFixed(1) + '亿元金融债，票面利率' + (rate * 100).toFixed(1) + '%，期限' + days + '天。',
      ' issued a ' + (amount / 1e8).toFixed(1) + 'B bond at ' + (rate * 100).toFixed(1) + '%.', 'company', 2, b.stockId);
    return { ok: true, bondId: bd.id, amount: amount };
  };

  // 发债到期兑付（在 _bankStepOne 里调用）
  World.prototype._bankBonds = function (b) {
    if (!b.bonds || !b.bonds.length) return;
    for (var i = b.bonds.length - 1; i >= 0; i--) {
      var bd = b.bonds[i];
      if (bd.status !== 'live' || this.day < bd.due) continue;
      var pay = Math.round(bd.amount * (1 + bd.rate * bd.days / 365));
      var holder = null;
      if (bd.holder === 'PLAYER') holder = this.player;
      else for (var k = 0; k < this.npcs.length; k++) if (this.npcs[k].id === bd.holder) { holder = this.npcs[k]; break; }
      if (!holder) { bd.status = 'gone'; b.bonds.splice(i, 1); continue; }
      var cashOut = Math.min(pay, Math.max(0, b.cash));
      b.cash -= cashOut; holder.cash += cashOut;
      if (cashOut < pay) {
        b.writtenOff += pay - cashOut; b.defaulted++;
        this._news(b.name + '的债券未能足额兑付，持有人损失' + ((pay - cashOut) / 1e8).toFixed(2) + '亿元。',
          ' partially defaulted on its bonds.', 'bad', 1, b.stockId);
      }
      bd.status = 'done'; b.bonds.splice(i, 1);
    }
  };

  // ===== 政策型银行：听央行指令做事 =====
  World.prototype._policyStep = function () {
    var b = this.bank;
    if (!b || b.failed || b.focus !== 'policy') return;
    var cor = this.corridor || this._rateCorridor();
    var heat = cor.heat;
    var st = this.stats;
    var trend = st.indexPrev ? (st.index / st.indexPrev - 1) : 0;
    var mode = 'neutral';
    if (heat < -0.15 || trend < -0.02) mode = 'ease';       // 市场冷 → 放水救市
    else if (heat > 0.45) mode = 'tight';                  // 过热 → 收紧
    this.cbMode = mode;
    if (mode === 'ease') {
      // 1) 从恐慌的持有人手里买蓝筹（真金白银接盘，M 守恒）
      var picks = [], i2;
      for (i2 = 0; i2 < this.stocks.length; i2++) {
        var s2 = this.stocks[i2];
        if (s2.removed || s2.isBank) continue;
        var h2 = s2.history;
        if (!h2 || h2.length < 21) continue;
        var drop = s2.price / Math.max(1, h2[h2.length - 21].c) - 1;
        picks.push({ s: s2, drop: drop, cap: s2.price * s2.shares });
      }
      picks.sort(function (x, y) { return (x.drop - y.drop) || (y.cap - x.cap); });
      var budget = Math.round(b.cash * 0.06);
      for (i2 = 0; i2 < Math.min(4, picks.length) && budget > 1e7; i2++) {
        var st2 = picks[i2].s, px2 = st2.price;
        var wantQ = Math.floor(Math.min(budget, px2 * st2.shares * 0.002) / px2 / 100) * 100;
        if (wantQ < 100) continue;
        var got = 0;
        for (var q2 = 0; q2 < this.npcs.length && got < wantQ; q2++) {
          var n2 = this.npcs[q2];
          if (n2.dead) continue;
          var pos2 = n2.pos(st2);
          if (pos2 <= 0) continue;
          var take = Math.min(pos2, wantQ - got);
          n2.cash += take * px2; this._addPos(n2, st2, -take, px2);
          got += take;
          if (!b.holdings) b.holdings = [];
          b.holdings.push({ stockId: st2.id, qty: take, cost: px2 });
          b.cash -= take * px2; budget -= take * px2;
        }
        if (got > 0) st2.sentiment = Math.min(2.5, (st2.sentiment || 0) + 0.12);
      }
      // 2) 低价给公司放贷
      var lent = 0;
      for (i2 = 0; i2 < this.stocks.length && lent < 2; i2++) {
        var cs2 = this.stocks[i2];
        if (!cs2.co || cs2.removed) continue;
        var amt2 = Math.round(Math.min(5e9, b.cash * 0.03));
        if (amt2 < 1e8) break;
        var r2 = this.playerBankLend(b.id, cs2.id, amt2, 730, Math.max(0.02, cor.lo * 0.8));
        if (r2 && r2.ok) { lent++; }
      }
      if (this.day % 63 === 0) this._news('央行指导下，' + b.name + '启动逆周期调节：入场买入蓝筹、向实体低价放贷。',
        ' the policy bank began counter-cyclical support.', 'good', 1, b.stockId);
    } else if (mode === 'tight') {
      // 卖掉一部分持仓，回笼资金
      if (b.holdings && b.holdings.length) {
        for (var h3 = 0; h3 < b.holdings.length && h3 < 2; h3++) {
          var hh = b.holdings[h3], s3 = this.byId.get(hh.stockId);
          if (!s3 || s3.removed || hh.qty <= 0) continue;
          var sellQ = hh.qty;
          var got2 = 0, px3 = s3.price;
          for (var q3 = 0; q3 < this.npcs.length && got2 < sellQ; q3++) {
            var n3 = this.npcs[q3];
            if (n3.dead || n3.cash < px3 * 100) continue;
            var take3 = Math.min(sellQ - got2, 100 * (1 + Math.floor(this.rng() * 20)));
            if (n3.cash < take3 * px3) continue;
            n3.cash -= take3 * px3; this._addPos(n3, s3, take3, px3);
            got2 += take3;
          }
          hh.qty -= got2; b.cash += got2 * px3;
          s3.sentiment = Math.max(-2.5, (s3.sentiment || 0) - 0.08);
        }
        b.holdings = b.holdings.filter(function (x) { return x.qty > 0; });
      }
    }
  };


  // 银行对公业务：把闲置资金放给上市公司，企业拿钱扩产（capex 提升下一季利润增速）
  World.prototype._bankCorpStep = function () {
    if (!this.banks) return;
    var cor = this.corridor || this._rateCorridor();
    for (var bi = 0; bi < this.banks.length; bi++) {
      var b = this.banks[bi];
      if (b.failed) continue;
      if (b.cash < 2e8) continue;
      var tries = 0, i;
      for (i = 0; i < this.stocks.length && tries < 2; i++) {
        var st = this.stocks[(this.rng() * this.stocks.length) | 0];
        if (!st || st.removed || st.isBank) continue;
        if (st.co && st.co.stockId === st.id && this.co) continue;   // 玩家自己的公司走手动通道
        var mcap = st.price * st.shares;
        if (mcap < 2e8) continue;
        var debt = st.bankDebt || 0;
        if (debt > mcap * 0.5) continue;                            // 负债率太高
        var amt = Math.round(Math.min(b.cash * 0.06, mcap * 0.03));
        if (amt < 1e7) continue;
        var rate = Math.max(0.02, cor.mid + 0.015);
        var days = 365;
        var l = {
          id: 'CL' + (b.loanSeq = (b.loanSeq || 0) + 1), owner: 'CO:' + st.id, company: st.id,
          principal: amt, rate: rate, days: days, startDay: this.day,
          due: this.day + days, outstanding: amt, status: 'live', lender: b.id
        };
        b.loans.push(l);
        b.cash -= amt; st.cash += amt;
        st.bankDebt = debt + amt;
        st.capex = (st.capex || 0) + amt * 0.6;                     // 六成拿去扩产
        tries++;
      }
      // 闲置资金买国债，让本金自己生息（票息由政府部门支付）
      var idle = b.cash;
      var bondNow = b.govBonds || 0;
      if (idle > 2e9 && bondNow < (idle + bondNow) * 0.35) {
        var buy = Math.round(Math.min(idle * 0.2, (idle + bondNow) * 0.35 - bondNow));
        b.govBonds = (b.govBonds || 0) + buy;
        b.cash -= buy;
        this.pools.household += buy;   // v120 修复：政府发债收本金，M 守恒（原先凭空销毁）
        var cp = Math.round(buy * cor.mid / 12);
        var payGov = Math.min(cp, Math.max(0, this.pools.household));
        this.pools.household -= payGov;
        b.cash += payGov;
        b.interestIn += payGov;
      }
    }
  };

  World.prototype._bankNpcStep = function () {
    if (!this.banks || !this.banks.length) return;
    var i, n, k;
    // 存款利率最高的那家最吸储（玩家银行可以用高息抢存款）
    var live = this.banks.filter(function (x) { return !x.failed; });
    if (!live.length) return;
    var cor = this.corridor || this._rateCorridor();
    var pickBank = function (self, rich) {
      var w = [], tot = 0, q;
      for (q = 0; q < live.length; q++) {
        var bb = live[q], ff = BANK_FOCUS[bb.focus] || BANK_FOCUS.retail;
        var gap = Math.max(0, (bb.rateY1 || 0.03) - cor.lo) / Math.max(0.001, cor.hi - cor.lo);
        var aff = rich ? ff.aff : 1;
        var stab = bb.cash > 0 ? 1 : 0.2;
        var wt = (0.15 + gap) * aff * stab;
        w.push(wt); tot += wt;
      }
      if (tot <= 0) return live[0];
      var r = self.rng() * tot;
      for (q = 0; q < w.length; q++) { r -= w[q]; if (r <= 0) return live[q]; }
      return live[live.length - 1];
    };
    for (i = 0; i < this.npcs.length; i++) {
      n = this.npcs[i];
      if (n.dead) continue;
      if (this.rng() > 0.0025) continue;              // 每天约 0.25% 的人跟银行打交道
      var eq = n.equity();
      // 前 1% 的富人有闲钱就存定期
      if (eq > 3e9 && n.cash > 2e8 && this.rng() < 0.5) {
        this._depositTo(pickBank(this, true), n, this.rng() < 0.5 ? 'm6' : 'y1', Math.round(n.cash * (0.05 + this.rng() * 0.1)));
        continue;
      }
      // 激进型缺钱就借来加杠杆
      if (n.cash < 5e7 && n.marginMax > 0 && n.canShort === undefined) n.canShort = false;
      if (n.cash < 5e7 && (n.archKey === 'momentum' || n.archKey === 'whale' || n.archKey === 'day')) {
        if (n.bankLoans > 0) continue;                 // 已经有贷款就不再借
        var lend = null;
        for (k = 0; k < live.length; k++) {
          if (live[k].cash <= 5e8) continue;
          var ff2 = BANK_FOCUS[live[k].focus] || BANK_FOCUS.retail;
          var score2 = live[k].cash * ff2.loanMul;
          if (!lend || score2 > lend.__bestScore) { live[k].__bestScore = score2; lend = live[k]; }
        }
        live.forEach(function (x) { delete x.__bestScore; });
        if (!lend) continue;
        var amt = Math.min(Math.round(Math.max(0, eq) * 0.15), Math.max(0, lend.cash * 0.004));
        if (amt > 1000000) this._loanFrom(lend, n, amt);
      }
    }
  };

  api.bankDeposit = function (w, agent, kind, amount) { return w.bankDeposit(agent, kind, amount); };
  api.BANK_FIXED = BANK_FIXED;
  api.BANK_TERMS = BANK_TERMS;


  var GOV_ORGS = [['国务院常务会议', 'State Council executive meeting'], ['工业和信息化部', 'MIIT'],
    ['国家发展改革委', 'NDRC'], ['财政部', 'Ministry of Finance'], ['证监会', 'CSRC'],
    ['国家能源局', 'National Energy Administration'], ['商务部', 'MOFCOM']];
  var GOV_DOCS = [
    { zh: '印发《关于加快推进新型工业化的若干措施》，提出三年内重点产业链国产化率提升至 70%。', en: 'issued measures to accelerate new industrialization, targeting 70% localization in key supply chains within three years.', sec: 'tech' },
    { zh: '召开专题会议，强调"活跃资本市场、提振投资者信心"，研究降低交易成本的具体方案。', en: 'held a special meeting on revitalizing the capital market and studying cuts to trading costs.', sec: 'finance' },
    { zh: '发布《新能源汽车产业高质量发展行动计划》，明确公共领域车辆全面电动化的时间表。', en: 'released an action plan for high-quality growth of the EV industry, with a timetable for full electrification of public fleets.', sec: 'transport' },
    { zh: '就《数据要素市场管理办法》公开征求意见，提出建立数据产权与交易规则。', en: 'opened public consultation on data-factor market rules, proposing data property rights and trading rules.', sec: 'internet' },
    { zh: '下达中央预算内投资，重点支持粮食仓储物流与冷链设施建设。', en: 'allocated central budget investment to grain storage, logistics and cold-chain facilities.', sec: 'food' },
    { zh: '部署开展新一轮找矿突破战略行动，强化战略性矿产保供。', en: 'launched a new round of mineral exploration to secure strategic resources.', sec: 'metal' },
    { zh: '印发《医药工业数智化转型实施方案》，支持创新药与高端医疗器械攻关。', en: 'issued a plan to digitalize the pharma industry and support innovative drugs and high-end devices.', sec: 'pharma' },
    { zh: '召开房地产融资协调机制会议，扩大"白名单"项目覆盖范围。', en: 'expanded the property financing whitelist at a coordination meeting.', sec: 'estate' }
  ];
  var GOV_READ = [
    ['这条的分量比新闻稿看着重，落地细则才是关键。', 'The fine print matters more than the headline here.'],
    ['利好是利好，但市场已经提前反应过一轮了。', 'It is positive, but the market already front-ran it.'],
    ['重点在"三年内"，不是"今年"。别急。', 'Note "within three years", not "this year".'],
    ['注意措辞从"鼓励"变成"加快"，态度变了。', 'Wording shifted from "encourage" to "accelerate". That is a signal.'],
    ['对上游是直接需求，对下游是成本，别一概而论。', 'Direct demand for upstream, cost pressure for downstream.']
  ];

  var BAIT_UP = [
    ['我已经满仓了，这个位置谁卖谁傻。', 'I am all in; selling here is dumb.'],
    ['一根阳线改三观，明天大概率一字板。', 'One green candle changes everything; limit-up tomorrow.'],
    ['机构在扫货，我朋友在里面，别问。', 'Institutions are sweeping. A friend is inside. Do not ask.'],
    ['跌无可跌，破了就是黄金坑。', 'Nothing left to fall; a break here is a golden pit.']
  ];
  var BAIT_DOWN = [
    ['我先撤了，兄弟们自便。', 'I am out. Good luck, everyone.'],
    ['这波就是反弹出货，别接飞刀。', 'This is a bounce to distribute into. Do not catch it.'],
    ['业绩我来看了，水分不小，自己体会。', 'I read the numbers. A lot of water. Do your own math.'],
    ['主力已经跑了两周了，你们还在等什么？', 'Smart money left two weeks ago. What are you waiting for?']
  ];
  var COMEBACK = [
    ['回来看一眼。', 'Came back to take a look.'],
    ['帖子还在啊。', 'Still here, huh.'],
    ['该说的都说了，剩下的交给市场。', 'Said what needed saying. The market does the rest.'],
    ['有人骂我，我理解。', 'Some of you cursed me. I get it.'],
    ['这波节奏，跟着的人应该有肉吃。', 'Those who followed the rhythm ate well.']
  ];
  /* ================= 市场看点（KOL 发帖 + 评论区）================= */

  /* ---- 更丰富的语料：每类都够长，组合后不会撞车 ---- */
  var FEED_TECH = [
    ['日线上刚站上年线，量能是前五日均量的 1.6 倍。', 'It just reclaimed the 200-day on 1.6x five-day average volume.'],
    ['周线还在下降通道里，反弹到前高附近就有人砸。', 'Still in a weekly downtrend; sellers show up near the prior high.'],
    ['筹码峰在下面那个位置，上面几乎没有套牢盘。', 'The volume shelf sits lower down; almost no overhead supply.'],
    ['MACD 在零轴下方二次金叉，属于弱势中的修复。', 'A second MACD golden cross below zero — repair inside weakness.'],
    ['连续三天缩量横盘，这种形态一般要选择方向了。', 'Three sessions of shrinking volume — a direction is coming.'],
    ['分时上看，尾盘那波是有人主动买上去的，不是被动跟涨。', 'The closing push was active buying, not index drift.']
  ];
  var FEED_FUND = [
    ['三季度合同负债同比增长 34%，订单是实打实的。', 'Q3 contract liabilities up 34% YoY — the backlog is real.'],
    ['毛利率环比掉了 2 个点，成本端压力没解除。', 'Gross margin down 2pts QoQ; cost pressure is not over.'],
    ['应收账款周转天数在拉长，这个要盯。', 'Receivable days are stretching. Watch it.'],
    ['资本开支刚起来，折旧压力要到明年才体现。', 'Capex just started; depreciation hits next year.'],
    ['行业库存大概还有两个月才能出清。', 'Inventory needs about two more months to clear.'],
    ['下游那两家大客户的订单节奏是关键变量。', 'Order cadence from the two big downstream clients is the swing factor.']
  ];
  var FEED_EMO = [
    ['说句难听的，现在追进去就是给别人接盘。', 'Bluntly: buying here is providing exit liquidity.'],
    ['我在这个票上亏过，所以我说的话有偏见。', 'I lost money on this name before, so yes, I am biased.'],
    ['市场情绪已经到冰点，但冰点不是底。', 'Sentiment is at freezing point, but freezing is not a bottom.'],
    ['这种走势专治各种不服。', 'This chart is designed to humble everyone.'],
    ['别问我怎么看，我仓位已经说明一切。', 'Do not ask my view. My book already says it.'],
    ['散户最容易犯的错就是在最后一跌里割肉。', 'The classic retail mistake is capitulating on the last leg down.']
  ];
  var FEED_ADV = [
    ['真要参与，就用 1/3 仓位试，止损放在前低下面。', 'If you must, size at a third and stop under the prior low.'],
    ['我自己的做法是分批，不猜单日方向。', 'I scale in and out; I do not call single days.'],
    ['等回踩确认再加，不追高。', 'Wait for the retest before adding. Never chase.'],
    ['这种位置只适合做波段，不适合做配置。', 'This is a trading setup, not an allocation.'],
    ['如果明天低开不破昨低，我加一成。', 'If tomorrow opens lower but holds yesterday low, I add a tenth.'],
    ['先把仓位降到能睡着为止。', 'Cut size until you can sleep.']
  ];
  var FEED_SELF = [
    ['以上都是我的复盘，明天打脸也认。', 'All of this is my own recap. I will own it if tomorrow proves me wrong.'],
    ['我持仓成本不低，所以说多了。', 'My cost basis is high, hence the long post.'],
    ['有人问我为什么不割，因为割了就没故事了。', 'Why not sell? Because then there is no story left.'],
    ['我这套方法胜率也就五成多，别神化。', 'My hit rate is barely above half. Do not mythologize it.']
  ];
  var REPLY_LONG = [
    ['你这条逻辑的问题在于把季度数据当趋势，而且没算折旧摊销。', 'Your flaw is treating a quarter as a trend, and ignoring D&A.'],
    ['我不认同结论，但你提到的库存周期确实是关键变量，这点值得记。', 'I reject the conclusion, but the inventory cycle point is worth noting.'],
    ['上周你在另一个帖子里的说法和现在正相反，能解释一下吗？', 'Last week you said the opposite in another thread. Care to explain?'],
    ['仓位管理比观点重要得多，这点我同意。', 'Sizing matters more than the call. Agreed on that.'],
    ['数据我核了一遍，和你说的一致，我道歉。', 'I checked the numbers. You were right. My apology.'],
    ['别在这儿装大V了，实盘晒出来再说。', 'Stop playing guru. Post the actual account first.'],
    ['这种帖子最有价值的是评论区，正文可以直接跳过。', 'The comments are the value here; the original post is skippable.']
  ];
  var CURSE_TPL = ['{{X}}，又骗我接盘', '{{X}}真是{{X}}', '{{X}}的庄，{{X}}', '{{X}}，亏麻了', '{{X}}吧你', '{{X}}{{X}}，还我血汗钱'];
  var MASK_SETS = ['￥%&*', 'T*D', '*M*', '￥%#', '@#￥', 'T*%'];
  var IP_DOM = ['上海·浦东', '深圳·南山', '杭州·滨江', '北京·西城', '成都·高新', '广州·天河', '南京·建邺', '武汉·光谷', '西安·高新', '长沙·岳麓'];
  var IP_ABR = ['中国香港', '新加坡', '日本·东京', '美国·纽约', '英国·伦敦', '韩国·首尔', '阿联酋·迪拜', '加拿大·多伦多'];

  function maskCurse(rng) {
    var set = MASK_SETS[Math.floor(rng() * MASK_SETS.length)];
    var tpl = CURSE_TPL[Math.floor(rng() * CURSE_TPL.length)];
    return tpl.split('{{X}}').join(set);
  }
  function pickOne(list, rng) { return list[Math.floor(rng() * list.length)] || list[0]; }
  function ipOf(rng) { return rng() < 0.82 ? pickOne(IP_DOM, rng) : pickOne(IP_ABR, rng); }
  function clockOf(world) {
    try { return typeof phaseClock === 'function' ? phaseClock(world.phase) : '09:30'; } catch (e) { return '09:30'; }
  }

  var FEED_KIND = {
    hot:  { zh: '游资',     en: 'Hot money' },
    fund: { zh: '基金经理', en: 'Fund manager' },
    sell: { zh: '券商分析师', en: 'Sell-side analyst' },
    inst: { zh: '机构',     en: 'Institution' }
  };
  var FEED_OPEN = [
    ['先说结论：', 'Bottom line first: '], ['不废话，', 'No fluff: '], ['复盘一句：', 'One-line recap: '],
    ['我的持仓没动，', 'My book is unchanged, '], ['今天盘面很有意思，', 'Interesting tape today, '],
    ['别急着上头，', 'Do not chase this, '], ['简单说三点。第一，', 'Three points. First, ']
  ];
  var FEED_UP = [
    ['这个位置我只会加不会减。', 'I only add here, never trim.'],
    ['主力在吸筹，别在门口被震下车。', 'Accumulation is obvious; do not get shaken out at the door.'],
    ['估值还没走完，向上还有空间。', 'Rerating is not done; more room above.'],
    ['量能跟得上，这波是真的。', 'Volume confirms it. This leg is real.'],
    ['跌下来就是机会，我在下面接。', 'Any dip is a gift; I am bidding underneath.'],
    ['产业周期才刚开始，别用日线看它。', 'The cycle just started; stop reading it on the daily.']
  ];
  var FEED_DOWN = [
    ['这个位置我只减不加，别接飞刀。', 'I only trim here; do not catch the knife.'],
    ['量价背离，反弹就是给你出货的。', 'Price-volume divergence; bounces are exit liquidity.'],
    ['故事讲得太满了，业绩跟不上。', 'The story is priced in; earnings are not there.'],
    ['筹码全在散户手里，没人抬轿。', 'Retail owns the float; nobody is carrying it.'],
    ['先看能不能守住前低吧。', 'First question is whether it holds the prior low.'],
    ['下游需求在走弱，别只看订单。', 'Downstream demand is softening; do not just look at orders.']
  ];
  var FEED_FLAT = [
    ['这里我更愿意等，不猜方向。', 'I would rather wait here than guess direction.'],
    ['横着走也挺好，等一根放量。', 'Going sideways is fine; waiting for a volume bar.'],
    ['区间思路，高抛低吸，不追。', 'Range trading: sell strength, buy weakness, never chase.']
  ];
  var FEED_TAIL = [
    ['不构成投资建议，亏了别找我。', 'Not investment advice. Do not come for me if it goes wrong.'],
    ['以上仅为个人复盘。', 'Personal notes only.'],
    ['仓位自己管好。', 'Size it yourself.'],
    ['信不信随你，反正我仓位摆在这。', 'Believe it or not, my position is public.'],
    ['评论区见。', 'See you in the comments.']
  ];
  var REPLY_AGREE = [
    ['跟了，已上车。', 'In. Bought it.'], ['说得对，逻辑清晰。', 'Fair point, clean logic.'],
    ['老哥稳，我信你。', 'Solid, I trust you.'], ['刚加仓，感谢分享。', 'Just added. Thanks for sharing.']
  ];
  var REPLY_WATCH = [
    ['吃瓜，先看看。', 'Popcorn. Just watching.'], ['马克一下，回头来看。', 'Bookmarked for later.'],
    ['搬板凳，等下周验证。', 'Grabbing a seat; see you next week.'],
    ['这瓜有点大。', 'This is a big one.']
  ];
  var REPLY_DISAGREE = [
    ['不同意，估值已经透支了。', 'Disagree. Valuation is stretched.'],
    ['你这逻辑漏了库存周期。', 'You are ignoring the inventory cycle.'],
    ['上次这么说的时候腰斩了。', 'Last time you said this it halved.']
  ];
  var REPLY_RAGE = [
    ['{{X}}，亏麻了。', '{{X}}, I am down bad.'],
    ['{{X}}的庄，{{X}}。', '{{X}} of an operator, {{X}}.'],
    ['又骗我接盘，{{X}}。', 'Luring me into the bag again, {{X}}.'],
    ['{{X}}，还我血汗钱。', '{{X}}, give me back my money.']
  ];

  function pick2(list, rng) {
    var x = list[Math.floor(rng() * list.length)] || list[0];
    if (x[0] && x[0].indexOf('{{X}}') >= 0) {
      var set = MASK_SETS[Math.floor(rng() * MASK_SETS.length)];
      return { zh: x[0].split('{{X}}').join(set), en: x[1] };
    }
    return { zh: x[0], en: x[1] };
  }

  World.prototype._feedStep = function () {
    if (!this.feed) this.feed = [];
    var n = this.rng() < 0.45 ? 2 : 1;
    for (var k = 0; k < n; k++) {
      var kindKey = ['hot', 'fund', 'sell', 'inst'][Math.floor(this.rng() * 4)];
      var author = null, authorName = '', authorNameEn = '';
      var live = this.npcs.filter(function (x) { return !x.dead; });
      if (kindKey === 'hot' || kindKey === 'inst') {
        var pool = live.filter(function (x) { return x.name && (x.archKey === 'whale' || x.archKey === 'founder'); });
        author = pool[Math.floor(this.rng() * Math.max(1, pool.length))] || null;
      } else if (kindKey === 'fund') {
        var fs2 = (this.funds || []).filter(function (f) { return !f.isShark; });
        if (fs2.length) { var f0 = fs2[Math.floor(this.rng() * fs2.length)]; authorName = f0.name; }
      }
      if (author) { authorName = author.name; authorNameEn = author.nameEn || author.name; }
      if (!authorName) {
        authorName = '某券商自营';
        authorNameEn = 'A broker prop desk';
      }
      var ftype = 'talk';
      var roll2 = this.rng();
      if (roll2 < 0.16) ftype = 'gov'; else if (roll2 < 0.42) ftype = 'bait';
      var govDoc = null;
      if (ftype === 'gov') govDoc = GOV_DOCS[Math.floor(this.rng() * GOV_DOCS.length)];
      var useStock = ftype === 'gov' ? false : this.rng() < 0.6;
      var st = this.stocks[Math.floor(this.rng() * this.stocks.length)];
      var stanceRoll = this.rng();
      var stance = stanceRoll < 0.45 ? 'up' : (stanceRoll < 0.8 ? 'down' : 'flat');
      if (ftype === 'gov') {
        var org = GOV_ORGS[Math.floor(this.rng() * GOV_ORGS.length)];
        var rd = pick2(GOV_READ, this.rng.bind(this));
        var gzh = '【转发】' + org[0] + govDoc.zh + ' 我的解读：' + rd.zh;
        var gen2 = '[Repost] ' + org[1] + ' ' + govDoc.en + ' My read: ' + rd.en;
        var greps = [];
        var gn = 8 + Math.floor(this.rng() * 8);
        for (var gr = 0; gr < gn; gr++) {
          var rr2 = this.rng();
          var set2 = rr2 < 0.42 ? REPLY_AGREE : (rr2 < 0.7 ? REPLY_WATCH : (rr2 < 0.92 ? REPLY_DISAGREE : REPLY_RAGE));
          var tt2 = pick2(set2, this.rng.bind(this));
          var w2 = live[Math.floor(this.rng() * live.length)];
          greps.push({
            user: w2 && w2.name ? (w2.nameZh || w2.name) : ('散户' + ((w2 ? w2.id : gr) % 900 + 100)),
            userEn: w2 && w2.name ? (w2.nameEn || w2.name) : ('Retail' + ((w2 ? w2.id : gr) % 900 + 100)),
            text: tt2.zh, textEn: tt2.en, ip: ipOf(this.rng.bind(this)),
            att: set2 === REPLY_RAGE ? 'rage' : (set2 === REPLY_DISAGREE ? 'dis' : (set2 === REPLY_WATCH ? 'watch' : 'agree'))
          });
        }
        greps.push({ user: authorName, userEn: authorNameEn, text: '补充一句：细则出来之前，仓位别打满。', textEn: 'One more thing: keep dry powder until the fine print lands.', ip: ipOf(this.rng.bind(this)), att: 'author' });
        this.feed.push({
          id: 'F' + (this.feedSeq = (this.feedSeq || 0) + 1),
          day: this.day, date: dateStr(this.date), time: clockOf(this), ip: ipOf(this.rng.bind(this)), kind: 'gov', kindZh: '政策解读', kindEn: 'Policy',
          author: authorName, authorEn: authorNameEn, stockId: null, sector: govDoc.sec,
          stance: 'flat', gov: true, govOrg: org[0], govOrgEn: org[1],
          zh: gzh, en: gen2, likes: 200 + Math.floor(this.rng() * 1800), replies: greps
        });
        continue;
      }
      var body = pick2(FEED_OPEN, this.rng.bind(this));
      var core = pick2(stance === 'up' ? FEED_UP : (stance === 'down' ? FEED_DOWN : FEED_FLAT), this.rng.bind(this));
      var baitStance = null, basePrice = 0;
      if (ftype === 'bait' && st) {
        baitStance = stance === 'up' ? 'down' : (stance === 'down' ? 'up' : 'down');  // 嘴上说反的
        var bc = pick2(baitStance === 'up' ? BAIT_UP : BAIT_DOWN, this.rng.bind(this));
        core = bc;
        basePrice = st.price;
      }
      var tail = pick2(FEED_TAIL, this.rng.bind(this));
      var target = useStock ? this.rng() < 0.5 && st ? '股票' : 'stk' : 'sec';
      var extra = '';
      var extraEn = '';
      if (this.rng() < 0.85) { var t1 = pick2(FEED_TECH, this.rng.bind(this)); extra += t1.zh; extraEn += ' ' + t1.en; }
      if (this.rng() < 0.7) { var t2 = pick2(this.rng() < 0.5 ? FEED_FUND : FEED_EMO, this.rng.bind(this)); extra += t2.zh; extraEn += ' ' + t2.en; }
      if (this.rng() < 0.55) { var t3 = pick2(FEED_ADV, this.rng.bind(this)); extra += t3.zh; extraEn += ' ' + t3.en; }
      if (this.rng() < 0.4) { var t4 = pick2(FEED_SELF, this.rng.bind(this)); extra += t4.zh; extraEn += ' ' + t4.en; }
      var zh, en;
      if (useStock && st) {
        zh = body.zh + '「' + st.zh + '」' + core.zh + extra + tail.zh;
        en = body.en + st.en + '. ' + core.en + extraEn + ' ' + tail.en;
      } else {
        var sd = this.sectorDefs ? null : null;
        var sk = Object.keys(SECTORS)[Math.floor(this.rng() * Object.keys(SECTORS).length)];
        var sdef = SECTORS[sk];
        zh = body.zh + '「' + sdef.zh + '」板块' + core.zh + extra + tail.zh;
        en = body.en + 'the ' + sdef.en + ' sector. ' + core.en + extraEn + ' ' + tail.en;
      }
      var reps = [];
      var usedRep = {};
      var pushRep = function (arr, x) { if (usedRep[x.text]) return; usedRep[x.text] = 1; arr.push(x); };
      var rn = 2 + Math.floor(this.rng() * 4);
      for (var r = 0; r < rn; r++) {
        var rr = this.rng();
        var set = rr < 0.38 ? REPLY_AGREE : (rr < 0.62 ? REPLY_WATCH : (rr < 0.85 ? REPLY_DISAGREE : REPLY_RAGE));
        var txt;
        if (set === REPLY_RAGE) txt = { zh: maskCurse(this.rng.bind(this)), en: '{{masked}}' };
        else if (this.rng() < 0.32) txt = pick2(REPLY_LONG, this.rng.bind(this));
        else txt = pick2(set, this.rng.bind(this));
        var who2 = live[Math.floor(this.rng() * live.length)];
        pushRep(reps, {
          user: who2 && who2.name ? (who2.nameZh || who2.name) : ('散户' + ((who2 ? who2.id : r) % 900 + 100)),
          userEn: who2 && who2.name ? (who2.nameEn || who2.name) : ('Retail' + ((who2 ? who2.id : r) % 900 + 100)),
          text: txt.zh, textEn: txt.en, ip: ipOf(this.rng.bind(this)),
          att: set === REPLY_RAGE ? 'rage' : (set === REPLY_DISAGREE ? 'dis' : (set === REPLY_WATCH ? 'watch' : 'agree'))
        });
      }
      this.feed.push({
        id: 'F' + (this.feedSeq = (this.feedSeq || 0) + 1),
        day: this.day, date: dateStr(this.date), time: clockOf(this), ip: ipOf(this.rng.bind(this)), kind: kindKey,
        kindZh: FEED_KIND[kindKey].zh, kindEn: FEED_KIND[kindKey].en,
        author: authorName, authorEn: authorNameEn,
        stockId: useStock && st ? st.id : null,
        sector: useStock ? null : sk,
        stance: stance, zh: zh, en: en,
        bait: !!baitStance, truth: baitStance, basePrice: basePrice, stockIdBait: st ? st.id : null,
        evaluated: false, comeback: false,
        likes: 20 + Math.floor(this.rng() * 900),
        replies: reps
      });
    }
    if (this.feed.length > 240) this.feed = this.feed.slice(-240);
  };



  /* ---- 玩家发帖与互动 ---- */
  World.prototype.postFeed = function (title, body) {
    if (!this.feed) this.feed = [];
    var t = String(title || '').trim();
    if (!t) return { ok: false, why: 'empty' };
    var bd = String(body || '').trim();
    var f = {
      id: 'F' + (this.feedSeq = (this.feedSeq || 0) + 1),
      day: this.day, date: dateStr(this.date), time: clockOf(this),
      ip: '本地客户端', ipEn: 'Local client',
      kind: 'mine', kindZh: '个人观点', kindEn: 'My post',
      author: this.player && this.player.name ? this.player.name : '你',
      authorEn: 'You',
      stockId: null, sector: null, stance: 'flat',
      zh: t + (bd ? '。' + bd : ''), en: t + (bd ? '. ' + bd : ''),
      likes: 0, replies: [], mine: true, reposts: 0, lastTick: this.day
    };
    this.feed.push(f);
    if (this.feed.length > 220) this.feed.splice(0, this.feed.length - 220);
    return { ok: true, id: f.id };
  };

  World.prototype._feedFind = function (id) {
    var arr = this.feed || [];
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
    return null;
  };

  World.prototype.likeFeed = function (id) {
    var f = this._feedFind(id);
    if (!f) return { ok: false };
    f.likes = (f.likes || 0) + 1;
    if (f.mine) f.playerLiked = true;
    return { ok: true, likes: f.likes };
  };

  World.prototype.repostFeed = function (id) {
    var f = this._feedFind(id);
    if (!f) return { ok: false };
    f.reposts = (f.reposts || 0) + 1;
    return { ok: true, reposts: f.reposts };
  };

  /* 玩家帖子的热度：上榜单 + 有银行 + 有公司 会更多回复点赞，但有隐藏上限 */
  World.prototype._feedSocial = function () {
    if (!this.feed || !this.feed.length) return;
    var p = this.player;
    if (!p) return;
    var weight = 1;
    try {
      var mine = (this.boards && this.boards.wealth) ? this.boards.wealth : [];
      for (var i = 0; i < mine.length; i++) if (mine[i] && mine[i].agent === p) { weight += 1.2; break; }
    } catch (e) {}
    if (this.banks) for (var bi = 0; bi < this.banks.length; bi++) if (this.banks[bi].ownerType === 'player') { weight += 0.8; break; }
    if (this.co) weight += 0.8;
    var cap = 6;                         // 隐藏上限：单帖最多 6 条自动回复
    for (var k = 0; k < this.feed.length; k++) {
      var f = this.feed[k];
      if (!f.mine) continue;
      if (this.rng() > 0.34 * Math.min(2.2, weight)) continue;
      if ((f.replies || []).length >= cap) {
        f.likes = (f.likes || 0) + 1 + Math.floor(this.rng() * 3 * weight);
        continue;
      }
      var rr = this.rng();
      var set = rr < 0.42 ? REPLY_AGREE : (rr < 0.66 ? REPLY_WATCH : (rr < 0.88 ? REPLY_DISAGREE : REPLY_RAGE));
      var txt;
      if (set === REPLY_RAGE) txt = { zh: maskCurse(this.rng.bind(this)), en: '{{masked}}' };
      else if (this.rng() < 0.4) txt = pick2(REPLY_LONG, this.rng.bind(this));
      else txt = pick2(set, this.rng.bind(this));
      var live = this.npcs.filter(function (x) { return !x.dead; });
      var who = live[Math.floor(this.rng() * Math.max(1, live.length))];
      f.replies = f.replies || [];
      f.replies.push({
        user: who && who.name ? (who.nameZh || who.name) : '散户' + Math.floor(this.rng() * 900 + 100),
        userEn: who && who.name ? (who.nameEn || who.name) : 'Retail' + Math.floor(this.rng() * 900 + 100),
        text: txt.zh, textEn: txt.en, ip: ipOf(this.rng.bind(this)),
        att: set === REPLY_RAGE ? 'rage' : (set === REPLY_DISAGREE ? 'dis' : (set === REPLY_WATCH ? 'watch' : 'agree'))
      });
      f.likes = (f.likes || 0) + 2 + Math.floor(this.rng() * 9 * Math.min(2, weight));
    }
  };

  /* 外资进场自己发帖声明 */
  World.prototype._sharkPost = function (sh) {
    if (!sh || !this.feed) return;
    var nm = sh.name || '海外基金';
    var nmEn = sh.nameEn || 'Overseas fund';
    var zh = '【声明】' + nm + '：我们长期看好这个市场的结构性机会，本次为长期配置，不参与短线博弈。当前关注高流动性的大市值品种，建仓将分阶段完成。';
    var en = '[Statement] ' + nmEn + ': we are constructive on this market structurally; this is a long-term allocation, not short-term trading. We focus on liquid large caps and will build positions in stages.';
    var reps = [];
    var live = this.npcs.filter(function (x) { return !x.dead; });
    var pool = [
      ['外资都来了，还空什么。', 'Foreign money is here. Why stay short?', 'agree'],
      ['嘴上长期，手上做空，见多了。', 'Long-term in words, short in deeds. Seen it before.', 'dis'],
      ['搬板凳看戏。', 'Getting popcorn.', 'watch'],
      ['这种体量进来，小票没戏。', 'At this size, small caps are not the play.', 'watch'],
      ['欢迎来接我的货。', 'Welcome to take my bags.', 'rage']
    ];
    for (var i = 0; i < 4 + Math.floor(this.rng() * 4); i++) {
      var pr = pool[Math.floor(this.rng() * pool.length)];
      var w = live[Math.floor(this.rng() * Math.max(1, live.length))];
      reps.push({
        user: w && w.name ? (w.nameZh || w.name) : '散户' + Math.floor(this.rng() * 900 + 100),
        userEn: w && w.name ? (w.nameEn || w.name) : 'Retail' + Math.floor(this.rng() * 900 + 100),
        text: pr[0], textEn: pr[1], ip: ipOf(this.rng.bind(this)), att: pr[2]
      });
    }
    this.feed.push({
      id: 'F' + (this.feedSeq = (this.feedSeq || 0) + 1),
      day: this.day, date: dateStr(this.date), time: clockOf(this),
      ip: pickOne(IP_ABR, this.rng.bind(this)), ipEn: pickOne(IP_ABR, this.rng.bind(this)),
      kind: 'shark', kindZh: '外资声明', kindEn: 'Foreign statement',
      author: nm, authorEn: nmEn, stockId: null, sector: null, stance: 'up',
      zh: zh, en: en, likes: 1200 + Math.floor(this.rng() * 2600), replies: reps
    });
  };


  /* ---- 帖子生命周期：热量衰减 / 置顶 / 一年过期 ---- */
  World.prototype._feedMaintain = function () {
    if (!this.feed || !this.feed.length) return;
    var d = this.day, i;
    var PIN_DAYS = 63, PIN_MAX = 10, LIFE = 250;
    // 1) 初始化与衰减
    for (i = 0; i < this.feed.length; i++) {
      var f = this.feed[i];
      if (f.born === undefined) f.born = f.day || d;
      if (f.heat === undefined) f.heat = (f.gov ? 900 : 60) + (f.likes || 0) * 0.7;
      if (f.gov) {
        f.heat = Math.max(f.heat, 600) * 0.9997;      // 政策贴天然高热度，几乎不衰减
      } else if (f.pinned) {
        f.heat = f.heat * 0.998;
      } else {
        f.heat = f.heat * 0.988 - 0.8;
      }
      if (f.heat < 0) f.heat = 0;
    }
    // 2) 到期置顶
    if (d % 7 === 0) {
      var live = this.feed.filter(function (x) { return x.pinned && x.pinEnd && d < x.pinEnd; });
      var slots = PIN_MAX - live.length;
      if (slots > 0) {
        var cand = this.feed.filter(function (x) {
          return !x.pinned && !x.everPinned && x.heat > 5 && (d - x.born) < LIFE;
        }).sort(function (a, b) { return b.heat - a.heat; }).slice(0, slots);
        for (i = 0; i < cand.length; i++) {
          var c = cand[i];
          c.pinned = true; c.everPinned = true; c.pinStart = d; c.pinEnd = d + PIN_DAYS;
          // 置顶后把回复扩到 40~45 条
          var want = 40 + Math.floor(this.rng() * 6);
          c.replies = c.replies || [];
          var liveN = this.npcs.filter(function (x) { return !x.dead; });
          var guard = 0;
          while (c.replies.length < want && guard++ < 80) {
            var rr = this.rng();
            var set = rr < 0.42 ? REPLY_AGREE : (rr < 0.66 ? REPLY_WATCH : (rr < 0.88 ? REPLY_DISAGREE : REPLY_RAGE));
            var txt = set === REPLY_RAGE ? { zh: maskCurse(this.rng.bind(this)), en: '{{masked}}' } : pick2(set, this.rng.bind(this));
            var who = liveN[Math.floor(this.rng() * Math.max(1, liveN.length))];
            var txtZh = txt.zh || '';
            var dup = false;
            for (var q = 0; q < c.replies.length; q++) if (c.replies[q].text === txtZh) { dup = true; break; }
            if (dup && guard < 60) continue;
            if (dup) txtZh = txtZh + '（' + (c.replies.length + 1) + '楼）';
            c.replies.push({
              user: who && who.name ? (who.nameZh || who.name) : '散户' + Math.floor(this.rng() * 900 + 100),
              userEn: who && who.name ? (who.nameEn || who.name) : 'Retail' + Math.floor(this.rng() * 900 + 100),
              text: txt.zh, textEn: txt.en, ip: ipOf(this.rng.bind(this)),
              att: set === REPLY_RAGE ? 'rage' : (set === REPLY_DISAGREE ? 'dis' : (set === REPLY_WATCH ? 'watch' : 'agree'))
            });
          }
          c.likes = (c.likes || 0) + 120 + Math.floor(this.rng() * 400);
        }
      }
    }
    // 3) 置顶到期 / 一年过期
    var keep = [];
    for (i = 0; i < this.feed.length; i++) {
      var p = this.feed[i];
      if (p.pinned && p.pinEnd && d >= p.pinEnd) { p.pinned = false; }
      var age = d - (p.born === undefined ? p.day : p.born);
      if (age > LIFE && !p.pinned) continue;            // 满一年且不在置顶 → 消失
      if (age > LIFE + 400) continue;                   // 兜底
      keep.push(p);
    }
    keep.sort(function (a, b) {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) return (b.heat || 0) - (a.heat || 0);
      return (b.day || 0) - (a.day || 0);
    });
    this.feed = keep;
  };

  World.prototype._feedEval = function () {
    if (!this.feed || !this.feed.length) return;
    for (var i = 0; i < this.feed.length; i++) {
      var f = this.feed[i];
      if (!f.bait || f.evaluated) continue;
      if (this.day - f.day < 22) continue;
      var st = f.stockIdBait ? this.byId.get(f.stockIdBait) : null;
      if (!st || !f.basePrice) { f.evaluated = true; continue; }
      var mv = st.price / f.basePrice - 1;   // 真实涨跌
      // 他说"看多"想让别人接盘（truth=down），股价真跌 = 得手；反之亦然
      var worked = (f.truth === 'down' && mv < -0.05) || (f.truth === 'up' && mv > 0.05);
      f.evaluated = true;
      f.outcome = Math.round(mv * 1000) / 10;
      if (worked && this.rng() < 0.5) {
        var tx = COMEBACK[Math.floor(this.rng() * COMEBACK.length)];
        f.comeback = true;
        f.replies.push({
          user: f.author, userEn: f.authorEn || f.author,
          text: '（楼主）' + tx[0], textEn: '(OP) ' + tx[1], att: 'author-return'
        });
        if (f.likes < 800) f.likes += 120;
      }
    }
  };

  World.prototype.feedOf = function (limit) {
    var a = (this.feed || []).slice().reverse();
    return a.slice(0, limit || 60);
  };
  World.prototype.newsFilter = function (opt) {
    opt = opt || {};
    var out = (this.news || []).filter(function (n) {
      if (opt.tier && n.tier !== opt.tier) return false;
      if (opt.sector) {
        if (!n.stockId) return false;
        var st = this.byId.get(n.stockId);
        if (!st || st.sector !== opt.sector) return false;
      }
      if (opt.q) {
        var q = String(opt.q).toLowerCase();
        if ((n.zh || '').toLowerCase().indexOf(q) < 0 && (n.en || '').toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    }, this).reverse();
    return out.slice(0, opt.limit || 80);
  };


  /* ===== 论坛化：楼层 / 楼中楼 / 点赞 ===== */
  World.prototype._decorateFeed = function (f) {
    if (!f || f._dec) return f;
    f._dec = 1;
    var reps = f.replies || [];
    for (var i = 0; i < reps.length; i++) {
      var r = reps[i];
      if (r.rid == null) r.rid = 'r' + i;
      if (r.likes == null) r.likes = 1 + Math.floor(this.rng() * (r.att === 'author' ? 120 : 40));
      if (r.depth == null) {
        if (i > 0 && this.rng() < 0.38) {
          var cands = [];
          for (var j = 0; j < i; j++) if ((reps[j].depth || 0) === 0) cands.push(reps[j]);
          if (cands.length) {
            var par = cands[Math.floor(this.rng() * cands.length)];
            r.pid = par.rid; r.depth = 1;
            r.to = par.user; r.toEn = par.userEn || par.user;
          } else r.depth = 0;
        } else r.depth = 0;
      }
      if (r.date == null) {
        r.date = f.date;
        r.time = f.time || '09:30';
        r.ip = r.ip || (this.rng() < 0.5 ? '上海浦东' : '深圳南山');
      }
    }
    return f;
  };
  (function () {
    var orig = World.prototype.feedOf;
    if (!orig) return;
    World.prototype.feedOf = function (limit) {
      var arr = orig.call(this, limit) || [];
      for (var i = 0; i < arr.length; i++) { try { this._decorateFeed(arr[i]); } catch (e) {} }
      return arr;
    };
  })();
  World.prototype.replyFeed = function (feedId, text, pid) {
    if (!text) return null;
    var f = null;
    for (var i = 0; i < (this.feed || []).length; i++) if (String(this.feed[i].id) === String(feedId)) { f = this.feed[i]; break; }
    if (!f) return null;
    this._decorateFeed(f);
    f.replies = f.replies || [];
    var rep = {
      rid: 'p' + (this.day || 0) + '_' + f.replies.length,
      depth: pid ? 1 : 0, pid: pid || null,
      user: '你', userEn: 'You',
      text: String(text).slice(0, 160), likes: 0,
      date: this.date,
      time: (typeof phaseClock === 'function') ? phaseClock(this.phase) : '09:30',
      ip: '你所在城市', att: 'me'
    };
    if (pid) {
      for (var k = 0; k < f.replies.length; k++) if (f.replies[k].rid === pid) { rep.to = f.replies[k].user; rep.toEn = f.replies[k].userEn || f.replies[k].user; break; }
    }
    f.replies.push(rep);
    return rep;
  };


  // ---------------------------------------------------------------- 杠杆买入
  World.prototype.bankById = function (id) {
    var i;
    for (i = 0; i < (this.banks || []).length; i++) if (this.banks[i].id === id) return this.banks[i];
    return null;
  };

  World.prototype.playerDebt = function () {
    var ls = this.player.loans || [], i, d = 0;
    for (i = 0; i < ls.length; i++) d += ls[i].amount;
    return d;
  };

  // 各家银行还能放多少：现金的一半，留一半作兑付
  World.prototype.creditLines = function () {
    var out = [], i;
    for (i = 0; i < (this.banks || []).length; i++) {
      var b = this.banks[i];
      out.push({
        id: b.id, name: b.name, rate: b.loanRate || 0.06,
        room: Math.max(0, Math.floor((b.cash || 0) * 0.5))
      });
    }
    return out;
  };

  World.prototype.leveragedBuy = function (stockId, priceCents, qty, lev) {
    var s = this.byId.get(stockId);
    if (!s) return { ok: false, why: 'nostock' };
    lev = Math.max(1, Math.min(50, Math.round(lev * 100) / 100));
    qty = Math.floor(qty / LOT) * LOT;
    if (qty <= 0) return { ok: false, why: 'qty' };
    priceCents = Math.round(priceCents);
    if (priceCents <= 0) return { ok: false, why: 'price' };
    var cost = Math.round(priceCents * qty * (1 + COMM_RATE));
    var own = Math.min(this.player.cash, Math.ceil(cost / lev));
    var need = cost - own;
    var used = [], got = 0, i;
    if (need > 0) {
      var lines = this.creditLines();
      for (i = 0; i < lines.length && got < need; i++) {
        var take = Math.min(lines[i].room, need - got);
        if (take < 10000) continue;
        var b = this.bankById(lines[i].id);
        if (!b) continue;
        b.cash -= take;
        got += take;
        used.push({ bank: b.id, amount: take, rate: lines[i].rate, day: this.day });
      }
      if (got < need) {
        for (i = 0; i < used.length; i++) { var rb = this.bankById(used[i].bank); if (rb) rb.cash += used[i].amount; }
        return { ok: false, why: 'nocredit', need: need - got, got: got };
      }
      this.player.loans = this.player.loans || [];
      for (i = 0; i < used.length; i++) this.player.loans.push(used[i]);
      this.player.cash += got;
      this.flows.credit = (this.flows.credit || 0) + got;
      this._logFlow('bank', 'player', got, 'credit');
    }
    var o = this.playerOrder(stockId, 'buy', priceCents, qty, 'limit');
    if (!o) {
      var ls = this.player.loans || [];
      for (i = ls.length - 1; i >= 0; i--) {
        if (ls[i].day === this.day) {
          var bb = this.bankById(ls[i].bank);
          if (bb) bb.cash += ls[i].amount;
          this.player.cash -= ls[i].amount;
          ls.splice(i, 1);
        }
      }
      return { ok: false, why: 'order' };
    }
    return { ok: true, order: o, borrowed: need, own: own, cost: cost };
  };

  // 每日计息：玩家现金 → 银行现金（两边都计入 M，守恒）
  World.prototype._chargePlayerLoans = function () {
    var ls = this.player.loans || [], i, tot = 0;
    for (i = 0; i < ls.length; i++) {
      var it = ls[i];
      var interest = Math.round(it.amount * (it.rate || 0.06) / TICKS_PER_YEAR);
      if (!interest) continue;
      this.player.cash -= interest;
      tot += interest;
      var b = this.bankById(it.bank);
      if (b) b.cash += interest;
      this.flows.interest = (this.flows.interest || 0) + interest;
      this._logFlow('borrower', 'bank', interest, 'interest');
    }
    return tot;
  };

  // 主动还款：先还利率高的
  // 卖出所得先还负债（成交时调用），避免"卖光了债还在"
  World.prototype.autoRepayProceeds = function () {
    var d = this.playerDebt();
    if (d <= 0) return 0;
    var r = this.repayDebt(d);
    return (r && r.paid) || 0;
  };

  World.prototype.repayDebt = function (amount) {
    var ls = this.player.loans || [];
    if (!ls.length) return { ok: false, why: 'nodebt' };
    ls.sort(function (a, b) { return (b.rate || 0) - (a.rate || 0); });
    var pool = Math.min(this.player.cash, Math.max(0, amount || this.playerDebt()));
    if (pool <= 0) return { ok: false, why: 'cash' };
    var paid = 0, i;
    for (i = 0; i < ls.length && pool > 0; i++) {
      var pay = Math.min(ls[i].amount, pool);
      if (pay <= 0) continue;
      ls[i].amount -= pay;
      pool -= pay;
      paid += pay;
      var b = this.bankById(ls[i].bank);
      if (b) b.cash += pay;
    }
    this.player.cash -= paid;
    this.player.loans = ls.filter(function (x) { return x.amount > 0; });
    return { ok: true, paid: paid };
  };

  // 维持担保比：权益 < 债务×1.10 就强平
  World.prototype._playerMarginCheck = function () {
    var debt = this.playerDebt();
    if (debt <= 0) return;
    var p = this.player;
    if (p.equity() >= debt * 1.10) return;
    var self = this, arr = [];
    p.positions.forEach(function (pos, sid) {
      var st = self.byId.get(sid);
      if (st && pos.qty > 0) arr.push({ st: st, qty: pos.qty, val: pos.qty * st.price });
    });
    arr.sort(function (a, b) { return b.val - a.val; });
    for (var i = 0; i < arr.length; i++) {
      this.playerOrder(arr[i].st.id, 'sell', Math.max(1, Math.round(arr[i].st.price * 0.93)), arr[i].qty, 'limit');
    }
    var r = this.repayDebt(this.playerDebt());
    this._news('融资账户触及平仓线，' + (p.name || '你') + ' 的持仓被强制卖出。',
      'Margin account liquidated: positions of ' + (p.nameEn || 'you') + ' were force-sold.',
      'margin', 2, null);
    this.player.marginCalls = (this.player.marginCalls || 0) + 1;
    return r;
  };

  
/* ---------- 居民部门（household 池）短期融资 ----------
   池子允许为负，但负债有上限：缺口优先向银行借（一年期），到期连本带息偿还；
   还不上展期（利率 +1%），最多展期 2 次，之后按可用现金部分偿还。 */
World.prototype.poolDebtTotal = function () {
  var s = 0;
  for (var i = 0; i < this.poolsDebt.length; i++) s += this.poolsDebt[i].amount;
  return s;
};

World.prototype._poolTopUp = function (need) {
    need = Math.round(need || 0);
    if (need <= 0) return 0;
    var have = Math.max(0, this.pools.household || 0);
    if (have >= need) return 0;
    var want = need - have, got = 0;
    var lines = (this.creditLines ? this.creditLines() : []).slice().sort(function (a, b) { return a.rate - b.rate; });
    for (var i = 0; i < lines.length && got < want; i++) {
      var bk = null;
      for (var j = 0; j < this.banks.length; j++) { if (this.banks[j].id === lines[i].id) { bk = this.banks[j]; break; } }
      if (!bk) continue;
      var take = Math.min(Math.floor(Math.max(0, bk.cash) * 0.9), want - got);
      if (take < 100000) continue;
      bk.cash -= take;
      this.pools.household = (this.pools.household || 0) + take;
      this.poolsDebt = this.poolsDebt || [];
      this.flows.bailout = (this.flows.bailout || 0) + take;   // 国家银行兜底调拨，不记负债（v114）
      this._logFlow('bank', 'pool', take, 'bailout');
      got += take;
    }
    if (got < want) {
      // 银行也掏空：央行直接增发（M 同步上调，守恒仍成立）
      var short2 = want - got;
      this.pools.household = (this.pools.household || 0) + short2;
      this.targetM += short2;
      this.flows.inflow += short2;
      this._logFlow('cb', 'pool', short2, 'bailout-mint');
      this.flows.bailoutMint = (this.flows.bailoutMint || 0) + short2;
      this._govMint = (this._govMint || 0) + short2;
      this._mint(short2, 'bailout');
      got = want;
    }
    return got;
  };

  World.prototype._poolFinance = function () {
  var i;
  var payInterest = 0;

  /* 到期偿还 / 展期 */
  var keep = [];
  for (i = 0; i < this.poolsDebt.length; i++) {
    var d = this.poolsDebt[i];
    if (this.day < d.dueDay) { keep.push(d); continue; }
    var due = Math.round(d.amount * (1 + d.rate));
    if (this.pools.household >= due) {
      this.pools.household -= due;
      d.bank.cash += due;
      payInterest += due - d.amount;
      this.flows.interest = (this.flows.interest || 0) + (due - d.amount);
    } else if ((d.roll || 0) < 2) {
      d.roll = (d.roll || 0) + 1;
      d.rate = d.rate + 0.01;
      d.dueDay = this.day + TICKS_PER_YEAR;
      keep.push(d);
    } else {
      var part = Math.max(0, this.pools.household);
      this.pools.household -= part;
      d.bank.cash += part;
      d.amount -= part;
      if (d.amount > 1000000) { d.dueDay = this.day + TICKS_PER_YEAR; keep.push(d); }
    }
  }
  this.poolsDebt = keep;

  /* 缺口补借（有上限，避免恶性循环） */
  if (this.pools.household < 0) {
    var bankCash = 0;
    for (i = 0; i < this.banks.length; i++) bankCash += Math.max(0, this.banks[i].cash);
    var mAbs = Math.abs(this._totalMoney()) || 1;
    var capTotal = Math.min(bankCash * 0.5, mAbs * 0.30);
    var room = Math.floor(capTotal - this.poolDebtTotal());
    if (room > 0) {
      var need = -this.pools.household;
      var lines = this.creditLines().sort(function (a, b) { return a.rate - b.rate; });
      for (i = 0; i < lines.length && need > 0 && room > 0; i++) {
        var take = Math.min(lines[i].room, need, room);
        if (take < 100000) continue;
        var bk = this.bankById(lines[i].id);
        if (!bk) continue;
        bk.cash -= take;
        this.pools.household += take;
        this.poolsDebt.push({ bank: bk, amount: take, rate: Math.min(0.18, (bk.loanRate || 0.08) + 0.02), day: this.day, dueDay: this.day + TICKS_PER_YEAR, roll: 0 });
        need -= take; room -= take;
        this.flows.credit = (this.flows.credit || 0) + take;
      }
    }
  }

  if (this.stats.poolMin === undefined || this.pools.household < this.stats.poolMin) this.stats.poolMin = this.pools.household;
  this.stats.poolDebt = this.poolDebtTotal();
  this.flows.poolInterest = payInterest;
};


/* ---------- 债务压力：全市场货币总量为负时强制降杠杆 ----------
   负现金在系统里就是"欠券商的融资负债"。若全市场净现金 < 0，说明杠杆总量超过了真实现金，
   会让 M 增速、cap/M、利率走廊全部失真。这里对最负债的一批账户触发强平（真实卖单打簿），
   把资产换成现金去还债，直到 M 回到正值或当日处理数量到上限。 */
World.prototype._debtPressure = function () {
  if (this._dbDay === this.day || (this.day % 5) !== 0) return 0; this._dbDay = this.day;
  var M = this._totalMoney();
  if (M > 0) return 0;
  var list = [];
  this._pruneDebtors();
  var pool = this._debtors.concat(this.mms);
  for (var i = 0; i < pool.length; i++) {
    var n = pool[i];
    if (!n || n.dead || n.cash >= 0) continue;
    if (!n.marginMax) continue;
    list.push(n);
  }
  list.sort(function (a, b) { return a.cash - b.cash; });
  var done = 0, cap = 40;
  for (var k = 0; k < list.length && done < cap; k++) {
    var nn = list[k];
    if (nn.posValue && nn.posValue() <= 0) continue;
    this._marginCall(nn);
    done++;
    if (this._totalMoney() > 0) break;
  }
  if (done) this.stats.debtCalls = (this.stats.debtCalls || 0) + done;
  return done;
};


/* ---------- 做市商融资：向银行借真钱，按日计息 ---------- */
MarketMaker.prototype.mmLoanTotal = function () {
  var s = 0;
  for (var i = 0; i < this.loans.length; i++) s += this.loans[i].amount;
  return s;
};

MarketMaker.prototype.mmBorrow = function (world, need) {
  var room = this.creditLimit - this.mmLoanTotal();
  if (room <= 0 || need <= 0) return 0;
  var lines = world.creditLines().sort(function (a, b) { return a.rate - b.rate; });
  var got = 0;
  for (var i = 0; i < lines.length && need > 0 && room > 0; i++) {
    var take = Math.min(lines[i].room, need, room);
    if (take < 10000) continue;
    var bk = world.bankById(lines[i].id);
    if (!bk) continue;
    bk.cash -= take;
    this.cash += take;
    this.loans.push({ bank: bk, amount: take, rate: Math.min(0.18, (bk.loanRate || 0.08) + 0.01), day: world.day });
    need -= take; room -= take; got += take;
    world.flows.credit = (world.flows.credit || 0) + take;
  }
  return got;
};

MarketMaker.prototype.mmSettle = function (world) {
  var i, d;
  /* 利息：借多少付多少，钱从做市商现金划给银行 */
  for (i = 0; i < this.loans.length; i++) {
    d = this.loans[i];
    var interest = Math.round(d.amount * d.rate / TICKS_PER_YEAR);
    if (interest <= 0) continue;
    this.cash -= interest;
    d.bank.cash += interest;
    world.flows.interest = (world.flows.interest || 0) + interest;
  }
  /* 还款：现金充裕且库存回到目标带内，就先还高息的 */
  if (this.loans.length && this.cash > this.baseCash * 0.5) {
    var spare = Math.round((this.cash - this.baseCash * 0.5) * 0.6);
    this.loans.sort(function (a, b) { return b.rate - a.rate; });
    for (i = 0; i < this.loans.length && spare > 0; i++) {
      d = this.loans[i];
      var pay = Math.min(d.amount, spare);
      if (pay <= 0) continue;
      d.amount -= pay; spare -= pay;
      this.cash -= pay; d.bank.cash += pay;
      world.flows.credit = (world.flows.credit || 0) - pay;
    }
    this.loans = this.loans.filter(function (x) { return x.amount > 100000; });
  }
};

/* ---------- 借券费：库存卖成负数视为借券，费率随利用率上升 ---------- */
MarketMaker.prototype.mmShortFee = function (world) {
  var s = this.stock;
  var q = -this.pos(s);
  if (q <= 0) return 0;
  var capQ = Math.max(1, Math.floor(s.shares * this.maxShort));
  var util = Math.min(1.5, q / capQ);
  var fee = Math.round(q * s.price * (0.03 / TICKS_PER_YEAR) * (1 + util * util));
  if (fee <= 0) return 0;
  this.cash -= fee;
  world.pools.broker += fee;
  world.flows.fee = (world.flows.fee || 0) + fee;
  return fee;
};

/* ---------- 做市义务考核 + 返佣 ---------- */
World.prototype._mmCompliance = function () {
  var i, j;
  for (i = 0; i < this.mms.length; i++) {
    var mm = this.mms[i];
    if (!mm || !mm.stock || mm.stock.removed) continue;
    var ratio = mm.qCalls > 0 ? mm.qTicks / mm.qCalls : 0;
    var avgSpread = mm.qTicks > 0 ? mm.spreadSum / mm.qTicks : 1;
    var riskLv = Math.min(1, (this.macro.riskOff || 0) / 40);
    var px = mm.stock.price;
    // 价差上限要加一个"最小跳价"容差：低价股的最小报价步长（2 分）本身就占价格好几个点，
    // 不给容差的话低价股的做市商永远被判"价差过宽"而反复停牌（这是暂停次数爆表的真因）。
    var spreadCap = 0.05 + 0.10 * riskLv + (4 / Math.max(1, px));
    var ratioCap = 0.80 - 0.25 * riskLv;    // 平时要求 80% 在场，危机 55%
    var ok = ratio >= ratioCap && avgSpread <= spreadCap;
    if (ok) {
      mm.failDays = 0;
      var rebate = Math.round(mm.volQty * 0.00003);
      if (rebate > 0) {
        var pay = Math.min(rebate, Math.max(0, this.pools.broker));
        mm.cash += pay; this.pools.broker -= pay;
        this.flows.rebate = (this.flows.rebate || 0) + pay;
      }
    } else {
      mm.failDays++;
      var fine = Math.round(mm.baseCash * 0.0005);
      if (mm.failDays >= 5 && this.day > mm.suspendUntil) {
        mm.suspendUntil = this.day + 5;
        this.stats.mmSuspends = (this.stats.mmSuspends || 0) + 1;
        if (this._news) this._news(mm.stock.zh + ' 的做市商因连续未达标被暂停做市资格 5 个交易日。', 'Market maker for ' + mm.stock.en + ' suspended for 5 sessions.', 'market', 2, mm.stock.id);
      }
      if (fine > 0 && mm.cash > fine) {
        mm.cash -= fine; this.pools.broker += fine;
        this.flows.fee = (this.flows.fee || 0) + fine;
      }
    }
    mm.qTicks = 0; mm.qCalls = 0; mm.spreadSum = 0; mm.volQty = 0;
  }
};

/* ---------- 做市商破产与接管 ---------- */
World.prototype._mmFailureCheck = function () {
  var i;
  for (i = 0; i < this.mms.length; i++) {
    var mm = this.mms[i];
    if (!mm || !mm.stock || mm.stock.removed) continue;
    var eq = mm.equity();
    if (eq >= 0) { mm.negDays = 0; continue; }
    mm.negDays = (mm.negDays || 0) + 1;
    if (mm.negDays < 3) continue;
    this._mmTakeover(mm);
  }
};

World.prototype._mmTakeover = function (mm) {
  var s = mm.stock, i;
  /* 老做市商：现金先还银行，剩下的算银行坏账（现金口径下 M 不变） */
  var cashLeft = Math.max(0, mm.cash);
  mm.loans.sort(function (a, b) { return a.amount - b.amount; });
  for (i = 0; i < mm.loans.length && cashLeft > 0; i++) {
    var d = mm.loans[i];
    var pay = Math.min(d.amount, cashLeft);
    d.bank.cash += pay; cashLeft -= pay; d.amount -= pay;
  }
  var inv = Math.max(0, mm.pos(s));
  mm.cash = 0; mm.loans = []; mm.positions = new Map();

  /* 新做市商从券商池出资接管库存 */
  var seed = Math.max(Math.round(s.price * Math.max(inv, 1) * 1.2), Math.round(mm.baseCash * 0.4));
  seed = Math.min(seed, Math.max(0, this.pools.broker));
  this.pools.broker -= seed;
  var fresh = new MarketMaker(s, seed, inv);
  fresh.baseCash = Math.max(seed, 1);
  fresh.creditLimit = Math.max(seed * 2, 1);
  fresh.volQty = 0;
  for (i = 0; i < this.mms.length; i++) if (this.mms[i] === mm) { this.mms[i] = fresh; break; }
  s.mm = fresh;
  s.book.removeAgent(mm);
  fresh.quote(this);
  this.stats.mmFailures = (this.stats.mmFailures || 0) + 1;
  if (this._news) this._news(s.zh + ' 的做市商资金链断裂，由交易所指定新做市商接管。', 'Market maker for ' + s.en + ' failed; a replacement took over.', 'market', 1, s.id);
};

/* 全市场融资负债（毛额展示用） */
World.prototype.totalDebt = function () {
  var s = 0, i;
  this._pruneDebtors();
  for (i = 0; i < this._debtors.length; i++) s += Math.max(0, -this._debtors[i].cash);
  for (i = 0; i < this.mms.length; i++) if (this.mms[i].cash < 0) s += -this.mms[i].cash;
  if (this.player && this.player.cash < 0) s += -this.player.cash;
  return s;
};


World.prototype._mmDaily = function () {
  var i;
  for (i = 0; i < this.mms.length; i++) {
    var mm = this.mms[i];
    if (!mm || !mm.stock || mm.stock.removed) continue;
    mm.mmNormalize(this);
    mm.mmSettle(this);
    mm.mmShortFee(this);
  }
  this._mmCompliance();
  this._mmFailureCheck();
  this.stats.mmDebt = 0;
  for (i = 0; i < this.mms.length; i++) this.stats.mmDebt += Math.max(0, -this.mms[i].cash);
  this.stats.debtTotal = this.totalDebt();
};


/* 做市商现金不允许长期为负：负头寸立刻转成银行借款；
   借不到的部分由券商池（交易所流动性支持）补足，单日上限 = 自有资本 × 0.5。 */
MarketMaker.prototype.mmNormalize = function (world) {
  if (this.cash >= 0) return 0;
  var need = -this.cash;
  var got = this.mmBorrow(world, need);
  var left = need - got;
  if (left > 0) {
    var support = Math.min(left, Math.round(this.baseCash * 0.5), Math.max(0, world.pools.broker));
    if (support > 0) {
      this.cash += support;
      world.pools.broker -= support;
      this.supportTotal = (this.supportTotal || 0) + support;
      world.flows.support = (world.flows.support || 0) + support;
    }
  }
  return got;
};


/* ---------- 负债名册：只有欠钱的账户才进集合，避免每次全量扫 3000 人 ---------- */
World.prototype._debtorsInit = function () {
  if (!this._debtors) this._debtors = [];
  if (!this._debtorTick) this._debtorTick = -1;
};
World.prototype._markDebtor = function (agent) {
  if (!agent || agent.dead) return;
  this._debtorsInit();
  if (agent._inDebt) return;
  agent._inDebt = true;
  this._debtors.push(agent);
};
World.prototype._pruneDebtors = function () {
  this._debtorsInit();
  if (this._debtorTick === this.day) return;
  this._debtorTick = this.day;
  var keep = [];
  for (var i = 0; i < this._debtors.length; i++) {
    var a = this._debtors[i];
    if (!a || a.dead || a.cash >= 0) { if (a) a._inDebt = false; continue; }
    keep.push(a);
  }
  this._debtors = keep;
};


  // ===== 财务层：盈余管理 / 半年报 / 审计 / 评级 =====
  World.prototype.coToggleMgmt = function (key) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    if (!mgmtByKey(key)) return { ok: false, why: 'tool' };
    co.mgmt[key] = !co.mgmt[key];
    return { ok: true, on: !!co.mgmt[key] };
  };

  // 每季记账：真实利润累积 + 报表利润（含手段注水）
  World.prototype._coBook = function (co, s, cp) {
    co.halfTrue = (co.halfTrue || 0) + (cp || 0);
    var infl = 0, k, tl, revInfl = 0;
    for (k in co.mgmt) {
      if (!co.mgmt[k]) continue;
      tl = mgmtByKey(k);
      if (!tl) continue;
      infl += Math.round(Math.max(0, cp) * tl.prof + Math.abs(Math.min(0, cp)) * tl.prof * 0.4);
      revInfl += Math.round((co.lastRev || 0) * tl.rev);
    }
    co.halfInflate = (co.halfInflate || 0) + infl;
    co.halfRevInflate = (co.halfRevInflate || 0) + revInfl;
    co.halfReported = (co.halfReported || 0) + (cp || 0) + infl;
    co._qInHalf = (co._qInHalf || 0) + 1;
    if (co._qInHalf >= 2) this._coHalfReport(co, s);
  };

  World.prototype._coHalfReport = function (co, s) {
    var inflate = Math.max(0, (co.halfReported || 0) - (co.halfTrue || 0));
    var base = Math.max(1, Math.abs(co.halfTrue || 0));
    var fine = 0, caught = false;
    if (inflate > 0) co.exposure = clamp((co.exposure || 0) + 0.03 + (inflate / base) * 0.05, 0, 0.35);
    else co.exposure = Math.max(0, (co.exposure || 0) - 0.02);
    if (co.exposure > 0 && this.rng() < co.exposure) {
      caught = true;
      fine = Math.round(inflate * 1.75);
      var payFrom = Math.min(fine, Math.max(0, s.cash));
      s.cash -= payFrom;
      this.pools.household += payFrom;
      co.fined = (co.fined || 0) + payFrom;
      co.noRaiseUntil = this.day + HALF_DAYS;
      s.sentiment = clamp(s.sentiment - 1.0, -1, 1);
      s.eventMul = clamp(s.eventMul * 0.78, 0.55, 1.8);
      co.exposure *= 0.35;
      this._news('「' + co.name + '」因财务信息披露违规被立案：虚增利润 ' + (inflate / 1e4).toFixed(0) +
        ' 万元，罚款 ' + (payFrom / 1e4).toFixed(0) + ' 万元，' + Math.round(HALF_DAYS / 21) + ' 个月内不得再融资。',
        '"' + co.name + '" is under investigation for inflating profit by ' + (inflate / 1e6).toFixed(2) +
        'M; fined and barred from refinancing for ' + Math.round(HALF_DAYS / 21) + ' months.', 'bad', 1, s.id);
    }
    this._coRate(co, s);
    co.reportHist.push({ day: this.day, reported: co.halfReported || 0, actual: co.halfTrue || 0,
      inflate: inflate, rating: co.rating, fine: fine });
    if (co.reportHist.length > 24) co.reportHist.shift();
    co.halfTrue = 0; co.halfReported = 0; co.halfInflate = 0; co.halfRevInflate = 0; co._qInHalf = 0;
    co.mgmt = {};
    var r = co.rating;
    this._news('「' + co.name + '」发布半年报：每股收益 ' + ((s.epsTTM || 0) / 100).toFixed(3) +
      ' 元，券商评级 ' + r + (co.target ? '，目标价 ' + (co.target / 100).toFixed(2) + ' 元' : '') + '。',
      '"' + co.name + '" released its interim report; analyst rating ' + r + '.', 'company', 2, s.id);
    return { caught: caught, fine: fine, rating: r };
  };

  World.prototype._coRate = function (co, s) {
    var rev = Math.max(1, co.lastRev || 0);
    var profit = co.lastProfit || 0;
    var eq = Math.max(1, (co.capital || 0) + Math.max(0, s.cash));
    var net = profit / rev;                      // 净利率
    var costR = (co.lastCost || 0) / rev;        // 费用率
    var roe = (profit * 4) / eq;                 // 年化 ROE
    var lev = (co.debt || 0) / Math.max(1, eq + (co.debt || 0));
    var prev = co.prevRev || rev;
    var growth = (rev - prev) / Math.max(1, prev);
    co.prevRev = rev;
    var bm = BASE_MARGIN[s.sector] || 0.12;
    var score = clamp(0.5 + (net - bm) / Math.max(0.05, bm) * 0.35 + (roe - 0.08) * 1.2 - lev * 0.5 + growth * 0.6, 0, 1);
    var grades = ['CCC', 'B', 'BB', 'BBB', 'A', 'AA', 'AAA'];
    var gi = Math.min(grades.length - 1, Math.floor(score * grades.length));
    co.rating = grades[gi];
    co.ratingBias = (score - 0.5) * 0.30;
    co.target = Math.max(1, Math.round((s.epsTTM || 1) * (s.sectorDef ? s.sectorDef.pe : 20) * (0.75 + 0.5 * score)));
    co.metrics = { net: net, costR: costR, roe: roe, lev: lev, growth: growth, score: score, exposure: co.exposure || 0 };
    // 评级变化 → 一级新闻（券商研报口径）
    if (co._lastRating && co._lastRating !== co.rating) {
      var up = grades.indexOf(co.rating) > grades.indexOf(co._lastRating);
      this._news('券商研报：将「' + co.name + '」评级由 ' + co._lastRating + ' ' + (up ? '上调' : '下调') + '至 ' + co.rating +
        '，目标价 ' + (co.target / 100).toFixed(2) + ' 元。',
        'Broker note: ' + (up ? 'upgrades' : 'downgrades') + ' "' + co.name + '" from ' + co._lastRating + ' to ' + co.rating +
        ', target price ' + (co.target / 100).toFixed(2) + '.', up ? 'good' : 'bad', 1, s.id);
    }
    co._lastRating = co.rating;
    this.stats = this.stats || {};
    return co.metrics;
  };

﻿  /* ===================== 治理：董事会、议案、席位、举牌 ===================== */
  var GOV = {
    SEATS: 5,
    ORD: 0.50,
    SPECIAL: 0.6667,
    FILE: 0.05,
    SEAT_REQ: 0.20,
    TENDER: 0.30,
    BILL_ZH: {
      raise: '增发新股', acquire: '对外并购', dividend: '提高分红', buyback: '回购股份',
      fireceo: '罢免 CEO', charter: '修改章程', seat: '任命董事', pill: '毒丸增发'
    },
    BILL_EN: {
      raise: 'Equity raise', acquire: 'Acquisition', dividend: 'Raise dividend', buyback: 'Share buyback',
      fireceo: 'Remove CEO', charter: 'Amend charter', seat: 'Appoint director', pill: 'Poison pill'
    },
    BILL_NEED: { raise: 0.6667, acquire: 0.6667, dividend: 0.5, buyback: 0.5, fireceo: 0.5, charter: 0.6667, seat: 0.5, pill: 0.6667 }
  };
  api.GOV = GOV;

  World.prototype._govInit = function () {
    this._govSeq = this._govSeq || 0;
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (s.govBoard) continue;
      s.govBoard = {
        g: Math.round(48 + this.rng() * 34),
        indep: 0.2 + this.rng() * 0.3,
        related: 0.01 + this.rng() * 0.08,
        ceo: null, ceoName: null,
        seats: [null, null, null, null, null],
        electDay: 0
      };
      s.gov = { proposals: [], cool: 0, pillUntil: 0, char: { specialUp: 0 }, raider: null };
    }
  };

  World.prototype._govEnsure = function (s) {
    if (!s.govBoard) this._govInit();
    if (!s.gov) s.gov = { proposals: [], cool: 0, pillUntil: 0, char: { specialUp: 0 }, raider: null };
    return s.gov;
  };

  function govAgentName(a) {
    if (a === 'YOU') return '你';
    if (!a) return '—';
    if (typeof a === 'object') {
      if (a.isFund) return a.name || '基金';
      return a.name || ('投资者 #' + a.id);
    }
    if (typeof a === 'number') return '投资者 #' + a;
    return String(a);
  }

  World.prototype.govHolders = function (stockId) {
    var s = this.byId.get(stockId);
    if (!s) return [];
    var out = [], j, k;
    var me = this.player.positions.get(s.id);
    if (me && me.qty > 0) out.push({ agent: 'YOU', qty: me.qty, pct: me.qty / s.shares });
    for (j = 0; j < this.npcs.length; j++) {
      var n = this.npcs[j];
      if (n.dead) continue;
      var p = n.positions.get(s.id);
      if (p && p.qty > 0) out.push({ agent: n, qty: p.qty, pct: p.qty / s.shares });
    }
    for (k = 0; k < this.funds.length; k++) {
      var f = this.funds[k];
      var fp = f.positions.get(s.id);
      if (fp && fp.qty > 0) out.push({ agent: f, qty: fp.qty, pct: fp.qty / s.shares });
    }
    out.sort(function (a, b) { return b.qty - a.qty; });
    return out;
  };

  World.prototype.govState = function (stockId) {
    var s = this.byId.get(stockId);
    if (!s) return null;
    var gv = this._govEnsure(s);
    var hs = this.govHolders(stockId);
    if (!s.govBoard.seats || !s.govBoard.seats.filter(Boolean).length) this.govElect(s);
    var me = null, i;
    for (i = 0; i < hs.length; i++) if (hs[i].agent === 'YOU') me = hs[i];
    return {
      id: s.id, name: s.zh, nameEn: s.en, price: s.price, shares: s.shares,
      g: s.govBoard.g, indep: s.govBoard.indep, related: s.govBoard.related,
      ceo: s.govBoard.ceo === 'YOU' ? '你' : (s.govBoard.ceoName || '职业经理人'),
      ceoIsMine: s.govBoard.ceo === 'YOU',
      seats: s.govBoard.seats.map(function (x) { return x ? govAgentName(x === 'YOU' ? 'YOU' : x) : null; }),
      mySeats: s.govBoard.seats.filter(function (x) { return x === 'YOU'; }).length,
      holders: hs.slice(0, 12).map(function (h) {
        var isYou = (h.agent === 'YOU');
        return {
          name: govAgentName(h.agent), qty: h.qty, pct: h.pct,
          npcId: (!isYou && h.agent && !h.agent.isFund && h.agent.id !== undefined) ? h.agent.id : null,
          fundId: (!isYou && h.agent && h.agent.isFund) ? h.agent.id : null
        };
      }),
      myPct: me ? me.pct : 0,
      proposals: gv.proposals.slice().map(function (p) {
        return {
          id: p.id, type: p.type, zh: GOV.BILL_ZH[p.type] || p.type, en: GOV.BILL_EN[p.type] || p.type,
          need: p.need, status: p.status, by: p.by, yesPct: p.yesPct || 0
        };
      }),
      pillUntil: gv.pillUntil, charSpecialUp: gv.char.specialUp, raider: gv.raider
    };
  };

  World.prototype.govPropose = function (stockId, type, opts) {
    opts = opts || {};
    var s = this.byId.get(stockId);
    if (!s) return { ok: false, why: 'nostock' };
    var gv = this._govEnsure(s);
    var mine = this.player.positions.get(s.id);
    var pct = mine ? mine.qty / s.shares : 0;
    var isCeo = s.govBoard.ceo === 'YOU';
    if (pct < GOV.FILE && !isCeo) return { ok: false, why: 'stake', need: GOV.FILE };
    if (this.tick < (gv.cool || 0)) return { ok: false, why: 'cool', days: Math.ceil((gv.cool - this.tick) / 24) };
    var need = GOV.BILL_NEED[type] != null ? GOV.BILL_NEED[type] : GOV.ORD;
    if (gv.char.specialUp) need = Math.min(0.9, need + 0.10);
    var p = {
      id: 'P' + (++this._govSeq), stockId: s.id, type: type, by: 'YOU',
      day: this.day, need: need, status: 'open', amount: opts.amount || 0, target: opts.target || null
    };
    gv.proposals.push(p);
    this._news('「' + s.zh + '」股东提出议案：' + (GOV.BILL_ZH[type] || type) + '。',
      '"' + s.en + '" shareholders tabled a resolution.', 'company', 2, s.id);
    return { ok: true, id: p.id, need: need };
  };

  World.prototype._govVoteOf = function (holder, s, p) {
    if (holder.agent === 'YOU') return 'yes';
    var a = holder.agent, pct = holder.pct, yes = 0.5;
    if (p.type === 'raise' || p.type === 'pill') yes -= pct > 0.1 ? 0.55 : 0.15;
    if (p.type === 'dividend' || p.type === 'buyback') yes += pct > 0.1 ? -0.10 : 0.35;
    if (p.type === 'fireceo') yes += (s.govBoard.g < 50 ? 0.25 : -0.10);
    if (p.type === 'charter') yes -= 0.05;
    if (p.type === 'acquire') yes += 0.05;
    if (a.archKey === 'value' || a.archKey === 'index') yes += 0.18;
    if (a.archKey === 'whale' || a.archKey === 'chase') yes -= 0.12;
    yes += (s.govBoard.g - 55) / 200;
    return (this.rng() < yes) ? 'yes' : 'no';
  };

  World.prototype.govVoteNow = function (pid) {
    for (var i = 0; i < this.stocks.length; i++) {
      var gv = this.stocks[i].gov;
      if (!gv) continue;
      for (var j = 0; j < gv.proposals.length; j++) {
        if (gv.proposals[j].id === pid) return this._govResolve(this.stocks[i], gv.proposals[j]);
      }
    }
    return { ok: false, why: 'nop' };
  };

  World.prototype._govResolve = function (s, p) {
    var hs = this.govHolders(s.id), yes = 0, no = 0, total = 0, i;
    for (i = 0; i < hs.length; i++) {
      total += hs[i].qty;
      if (this._govVoteOf(hs[i], s, p) === 'yes') yes += hs[i].qty; else no += hs[i].qty;
    }
    var ratio = total > 0 ? yes / total : 0;
    p.status = ratio >= p.need ? 'passed' : 'rejected';
    p.yesPct = ratio;
    var gv = this._govEnsure(s);
    gv.cool = this.tick + 24 * 10;
    if (p.status === 'passed') this._govApply(s, p);
    else this._news('「' + s.zh + '」议案未获通过（赞成 ' + Math.round(ratio * 100) + '%）。',
      'The resolution at "' + s.en + '" was rejected (' + Math.round(ratio * 100) + '% yes).', 'company', 2, s.id);
    return { ok: true, passed: p.status === 'passed', ratio: ratio, need: p.need };
  };

  World.prototype._govApply = function (s, p) {
    var gv = this._govEnsure(s), co = s.co, i;
    if (p.type === 'dividend' && co) co.divPayout = Math.min(0.85, (co.divPayout || 0.3) + 0.1);
    if (p.type === 'buyback' && this.coBuyback) this.coBuyback(Math.round(s.price * s.shares * 0.02));
    if (p.type === 'fireceo') { s.govBoard.ceo = 'YOU'; s.govBoard.ceoName = '你'; if (co) co.people.ceo = null; }
    if (p.type === 'charter') gv.char.specialUp = 1;
    if (p.type === 'seat') this.govElect(s);
    if (p.type === 'raise' && co && this.coRaise) this.coRaise(p.amount || 0);
    if (p.type === 'acquire' && co && this.coAcquire && p.target) this.coAcquire(p.target);
    if (p.type === 'pill') {
      var raider = gv.raider, hs = this.govHolders(s.id), add = 0;
      for (i = 0; i < hs.length; i++) {
        var h = hs[i];
        var key = h.agent === 'YOU' ? 'YOU' : h.agent.id;
        if (raider && String(key) === String(raider)) continue;
        var q = Math.floor(h.qty * 0.5 / LOT) * LOT;
        if (q <= 0) continue;
        var px = Math.round(s.price * 0.7), cost = q * px;
        if (cost > Math.max(0, s.cash)) continue;
        s.cash -= cost; this.pools.household += cost;
        if (h.agent === 'YOU') this._addPos(this.player, s, q, px);
        else this._addPos(h.agent, s, q, px);
        s.shares += q; s.floatShares = (s.floatShares || s.shares) + q;
        add += q;
      }
      gv.pillUntil = this.day + 250;
      s.govBoard.g = Math.max(0, s.govBoard.g - 6);
      gv.raider = null;
      this._news('「' + s.zh + '」启动毒丸，折价增发 ' + Math.round(add / 10000) + ' 万股稀释收购方。',
        '"' + s.en + '" triggered a poison pill.', 'company', 1, s.id);
    }
    this._news('「' + s.zh + '」议案通过（赞成 ' + Math.round((p.yesPct || 0) * 100) + '%）。',
      'Resolution passed at "' + s.en + '".', 'company', 1, s.id);
  };

  World.prototype.govElect = function (s, alloc) {
    this._govEnsure(s);
    var hs = this.govHolders(s.id), votes = {}, i, j;
    for (i = 0; i < hs.length; i++) {
      var key = hs[i].agent === 'YOU' ? 'YOU' : hs[i].agent.id;
      var budget = hs[i].qty * GOV.SEATS;
      if (key === 'YOU' && alloc && alloc.length) {
        for (j = 0; j < alloc.length; j++) votes[alloc[j].id] = (votes[alloc[j].id] || 0) + Math.round(budget * alloc[j].pct);
      } else votes[key] = (votes[key] || 0) + budget;
    }
    var list = Object.keys(votes).map(function (k) { return { id: k, v: votes[k] }; });
    list.sort(function (a, b) { return b.v - a.v; });
    // 先按持股比例保底分配（避免"全投一人"导致大股东只拿 1 席的反直觉结果）
    var seats = [], used = 0, pctOf = {}, h2;
    for (h2 = 0; h2 < hs.length; h2++) {
      var kk = hs[h2].agent === 'YOU' ? 'YOU' : hs[h2].agent.id;
      pctOf[kk] = (pctOf[kk] || 0) + hs[h2].pct;
    }
    var byPct = Object.keys(pctOf).sort(function (x, y) { return pctOf[y] - pctOf[x]; });
    for (h2 = 0; h2 < byPct.length && seats.length < GOV.SEATS; h2++) {
      var want = Math.max(0, Math.floor(pctOf[byPct[h2]] * GOV.SEATS + 0.34));
      for (var w2 = 0; w2 < want && seats.length < GOV.SEATS; w2++) seats.push(byPct[h2] === 'YOU' ? 'YOU' : (isNaN(+byPct[h2]) ? byPct[h2] : +byPct[h2]));
    }
    for (h2 = 0; h2 < list.length && seats.length < GOV.SEATS; h2++) {
      var idv = list[h2].id === 'YOU' ? 'YOU' : (isNaN(+list[h2].id) ? list[h2].id : +list[h2].id);
      seats.push(idv);
    }
    while (seats.length < GOV.SEATS) seats.push(null);
    s.govBoard.seats = seats.slice(0, GOV.SEATS);
    s.govBoard.electDay = this.day;
    return s.govBoard.seats;
  };

  World.prototype.govTender = function (stockId, premiumPct) {
    var s = this.byId.get(stockId);
    if (!s) return { ok: false, why: 'nostock' };
    var prem = clamp(premiumPct || 0.2, 0.1, 0.4);
    var px = Math.round(s.price * (1 + prem));
    var fair = s.fairValue ? Math.round(s.fairValue()) : s.price;
    var hs = this.govHolders(s.id), i;
    var mine = this.player.positions.get(s.id);
    var me = mine ? mine.qty : 0;
    var got = 0, need = 0;
    for (i = 0; i < hs.length; i++) {
      if (hs[i].agent === 'YOU') continue;
      var a = hs[i].agent;
      var edge = 0.02 + (hs[i].pct > 0.2 ? 0.12 : 0) + (a.archKey === 'founder' ? 0.15 : 0);
      var sellPx = Math.max(fair, s.price) * (1 + edge);
      if (px < sellPx) continue;
      var q = Math.floor(hs[i].qty * (px > sellPx * 1.05 ? 1 : 0.5) / LOT) * LOT;
      if (q <= 0) continue;
      var c = q * px;
      if (c > this.player.cash - need) break;
      need += c; got += q;
      a.cash += c;
      this._addPos(a, s, -q, px);
      this._addPos(this.player, s, q, px);
    }
    if (got <= 0) return { ok: false, why: 'nofill', px: px, fair: fair };
    this.player.cash -= need;
    if (me + got > s.shares) { got = Math.max(0, s.shares - me); }
    var pct = s.shares > 0 ? Math.min(1, (me + got) / s.shares) : 0;
    var gv = this._govEnsure(s);
    if (pct >= 0.3) {
      gv.raider = 'YOU';
      this._news('「' + s.zh + '」被要约收购，收购方持股达 ' + Math.round(pct * 100) + '%。',
        'Tender offer at "' + s.en + '" lifted the bidder stake to ' + Math.round(pct * 100) + '%.', 'company', 1, s.id);
    }
    if (pct >= 0.51) this.govElect(s);
    return { ok: true, filled: got, cost: need, px: px, pct: pct };
  };

  World.prototype._govQuarterly = function () {
    this._govInit();
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (!s || s.removed) continue;
      var bd = s.govBoard, gv = this._govEnsure(s);
      bd.g = clamp(bd.g + (this.rng() - 0.5) * 4 + (s.co ? 1.2 : 0), 5, 95);
      bd.related = clamp(bd.related + (this.rng() - 0.5) * 0.01, 0, 0.25);
      var mine = this.player.positions.get(s.id);
      var pct = mine ? mine.qty / s.shares : 0;
      if (pct >= GOV.FILE || s.co) {
        if (!gv.proposals.length && this.day >= (gv.cool || 0)) {
          var pool = s.co ? ['dividend', 'buyback', 'charter'] : ['dividend', 'buyback', 'raise'];
          var ty = pool[Math.floor(this.rng() * pool.length)];
          gv.proposals.push({
            id: 'P' + (++this._govSeq), stockId: s.id, type: ty, by: 'BOARD',
            day: this.day, need: GOV.BILL_NEED[ty] || 0.5, status: 'open', amount: 0
          });
        }
        for (var j = gv.proposals.length - 1; j >= 0; j--) {
          var p = gv.proposals[j];
          if (p.status === 'open' && this.day - p.day >= 10) this._govResolve(s, p);
        }
      }
      if (this.rng() < 0.02 && !s.co) {
        var hs = this.govHolders(s.id);
        if (hs.length && hs[0].pct > 0.25) {
          bd.g = clamp(bd.g - 3, 5, 95);
          this._news('「' + s.zh + '」第一大股东持股升至 ' + Math.round(hs[0].pct * 100) + '%，传其寻求改组董事会。',
            'The largest holder of "' + s.en + '" now owns ' + Math.round(hs[0].pct * 100) + '%.', 'company', 2, s.id);
        }
      }
    }
  };

﻿  /* ================= v57：子公司董事会 + 代理权争夺 ================= */
  var SUB_SEATS = 3;
  var PROXY_DAYS = 10;
  var PROXY_MIN_PCT = 0.10;
  var PROXY_MIN_BUDGET = 200000000;

  World.prototype._subGovInit = function (sub) {
    if (!sub.gov) {
      sub.gov = {
        mode: 'follow', g: 55 + Math.round(this.rng() * 20),
        ceo: (sub.person && sub.person.name) || '职业经理人',
        board: ['母公司', null, null], drawn: 0
      };
    }
    return sub.gov;
  };

  World.prototype._subOf = function (subId) {
    var co = this.co, i;
    if (!co) return null;
    for (i = 0; i < co.subs.length; i++) if (co.subs[i].id === subId) return co.subs[i];
    return null;
  };

  World.prototype.coSubGov = function (subId) {
    var sub = this._subOf(subId);
    if (!sub) return null;
    var gv = this._subGovInit(sub);
    var pq = sub.profitQ;
    if (gv.mode === 'indep') pq = Math.round(pq * 1.12);
    else if (this.co && this.co.quality) pq = Math.round(pq * (1 + Math.max(0, this.co.quality() - 1) * 0.25));
    return {
      id: sub.id, name: sub.name, kind: sub.kind, mode: gv.mode, g: gv.g, ceo: gv.ceo,
      board: (gv.board || []).slice(), drawn: gv.drawn || 0, profitQ: pq,
      free: Math.max(0, Math.round(sub.invested * 0.5) - (gv.drawn || 0))
    };
  };

  World.prototype.coSubList = function () {
    var out = [], i, co = this.co;
    if (!co) return out;
    for (i = 0; i < co.subs.length; i++) out.push(this.coSubGov(co.subs[i].id));
    return out;
  };

  World.prototype.coSetSubMode = function (subId, mode) {
    var co = this.co, sub = this._subOf(subId);
    if (!co) return { ok: false, why: 'none' };
    if (!sub) return { ok: false, why: 'nosub' };
    var gv = this._subGovInit(sub);
    mode = mode === 'indep' ? 'indep' : 'follow';
    if (gv.mode === mode) return { ok: true, mode: mode, same: true };
    var s = this.byId.get(co.stockId);
    if (mode === 'indep') {
      var pool = this.coPoolFor('ceo', 1) || [];
      gv.ceo = pool.length ? pool[0].name : (gv.ceo || '职业经理人');
      gv.g = Math.max(40, Math.round(gv.g - 4));
      gv.board = ['母公司', '外部董事', '外部董事'];
      if (s) this._news('「' + co.name + '」将' + sub.name + '改为独立董事会治理，' + gv.ceo + '出任董事长。',
        co.name + ' gave ' + sub.name + ' an independent board.', 'company', 2, s.id);
    } else {
      var fee = Math.round(co.capital * 0.005);
      if (s && s.cash < fee) return { ok: false, why: 'cash', need: fee };
      if (s) { s.cash -= fee; this.pools.household += fee; }
      gv.g = Math.min(95, gv.g + 3);
      gv.board = ['母公司', null, null];
      if (s) this._news('「' + co.name + '」收回了' + sub.name + '的经营权。',
        co.name + ' took back control of ' + sub.name + '.', 'company', 2, s.id);
    }
    gv.mode = mode;
    return { ok: true, mode: mode, ceo: gv.ceo, g: gv.g };
  };

  World.prototype.coSubDraw = function (subId, amount) {
    var co = this.co, sub = this._subOf(subId);
    if (!co) return { ok: false, why: 'none' };
    if (!sub) return { ok: false, why: 'nosub' };
    var s = this.byId.get(co.stockId), gv = this._subGovInit(sub);
    amount = Math.max(0, Math.round(amount || 0));
    if (amount < 10000) return { ok: false, why: 'small' };
    var free = Math.max(0, Math.round(sub.invested * 0.5) - (gv.drawn || 0));
    if (amount > free) return { ok: false, why: 'over', cap: free };
    if (gv.mode === 'indep') {
      var p = Math.min(0.95, Math.max(0.1, 0.42 + (gv.g - 50) / 200));
      if (this.rng() > p) { gv.g = Math.max(30, gv.g - 2); return { ok: false, why: 'board' }; }
    }
    if (this.pools.household < amount) this._poolTopUp(amount - this.pools.household);
    var got = Math.min(amount, Math.max(0, this.pools.household));
    if (got <= 0) return { ok: false, why: 'pool' };
    this.pools.household -= got;
    if (s) s.cash += got;
    gv.drawn = (gv.drawn || 0) + got;
    var before = sub.invested;
    sub.invested = Math.max(0, sub.invested - got);
    sub.profitQ = Math.max(0, Math.round(sub.profitQ * (sub.invested / Math.max(1, before))));
    return { ok: true, amount: got, left: Math.max(0, free - got) };
  };

  World.prototype.govProxyState = function (stockId) {
    var s = this.byId.get(stockId);
    if (!s || !s.gov || !s.gov.proxy) return null;
    var p = s.gov.proxy;
    return { start: p.start, end: p.end, left: Math.max(0, p.end - this.day),
      budget: p.budget, supportPct: p.supportPct, target: p.target };
  };

  World.prototype.govProxyStart = function (stockId, budget) {
    var s = this.byId.get(stockId), pl = this.player;
    if (!s) return { ok: false, why: 'nostock' };
    this._govEnsure(s);
    if (s.gov.proxy) return { ok: false, why: 'busy' };
    var pct = (pl.pos(s) || 0) / Math.max(1, s.shares);
    if (pct < PROXY_MIN_PCT) return { ok: false, why: 'stake', need: PROXY_MIN_PCT };
    budget = Math.max(0, Math.round(budget || 0));
    if (budget < PROXY_MIN_BUDGET) return { ok: false, why: 'budget', need: PROXY_MIN_BUDGET };
    if (pl.cash < budget) return { ok: false, why: 'cash' };
    pl.cash -= budget;
    this.pools.broker += budget;
    this.flows.fee = (this.flows.fee || 0) + budget;
    var target = Math.min(0.9, 0.45 + Math.min(0.35, budget / 40000000000));
    s.gov.proxy = { start: this.day, end: this.day + PROXY_DAYS, budget: budget, supportPct: pct * 0.35, target: target };
    this._news('「' + (pl.name || '你') + '」发起代理权争夺，争取改组' + (s.co ? s.co.name : s.zh) + '董事会，投入' + Math.round(budget / 1000000) + ' 万元。',
      'A proxy fight was launched to reshuffle the board of ' + (s.co ? (s.co.nameEn || s.co.name) : s.en) + '.', 'company', 1, s.id);
    return { ok: true, end: s.gov.proxy.end, target: target };
  };

  World.prototype.govProxyAbort = function (stockId) {
    var s = this.byId.get(stockId);
    if (!s || !s.gov || !s.gov.proxy) return { ok: false, why: 'none' };
    delete s.gov.proxy;
    return { ok: true };
  };

  World.prototype._proxyTick = function () {
    var i, s, p;
    for (i = 0; i < this.stocks.length; i++) {
      s = this.stocks[i];
      if (!s.gov || !s.gov.proxy) continue;
      p = s.gov.proxy;
      if (this.day >= p.end) {
        var win = p.supportPct >= 0.5;
        this._govEnsure(s);
        if (win) {
          var seats = [], k;
          for (k = 0; k < GOV.SEATS; k++) seats.push('YOU');
          s.govBoard.seats = seats;
          s.govBoard.ceo = 'YOU';
          s.govBoard.g = Math.min(95, (s.govBoard.g || 55) + 4);
          this._news('代理权争夺成功：「' + (this.player.name || '你') + '」取得' + s.zh + '董事会控制权，CEO 易主。',
            'Proxy fight won at ' + s.en + '.', 'company', 1, s.id);
        } else {
          s.govBoard.g = Math.max(25, (s.govBoard.g || 55) - 2);
          this._news('代理权争夺失败：' + s.zh + ' 股东未支持改组，董事会维持不变。',
            'Proxy fight failed at ' + s.en + '.', 'company', 2, s.id);
        }
        this.stats.proxyWins = (this.stats.proxyWins || 0) + (win ? 1 : 0);
        this.stats.proxyTries = (this.stats.proxyTries || 0) + 1;
        delete s.gov.proxy;
        continue;
      }
      var drift = (p.target - p.supportPct) * 0.22 + (this.rng() - 0.5) * 0.06;
      p.supportPct = Math.max(0, Math.min(0.98, p.supportPct + drift));
    }
  };

  api.SUB_SEATS = SUB_SEATS;
  api.PROXY_DAYS = PROXY_DAYS;
  api.PROXY_MIN_BUDGET = PROXY_MIN_BUDGET;

  // ---------------------------------------------------------------- v63 追加投资 / 无限责任 / 破产
  // 追加投资：玩家再往公司投钱，按每股净资产折新股，持股比例随之上升
  World.prototype.coInjectCapital = function (amount) {
    var co = this.co;
    if (!co) return { ok: false, why: 'noco' };
    var s = this.byId.get(co.stockId);
    if (!s) return { ok: false, why: 'gone' };
    amount = Math.round(amount || 0);
    if (amount < 1000000) return { ok: false, why: 'small', need: 1000000 };
    if (amount > this.player.cash) return { ok: false, why: 'cash' };
    var par = Math.max(1, Math.round(co.capital / Math.max(1, s.shares)));
    this.player.cash -= amount;
    s.cash += amount;
    var add = Math.floor(amount / par / LOT) * LOT;
    if (add > 0) {
      s.shares += add;
      this._addPos(this.player, s, add, par);   // 不计入 floatShares，避免把指数吹起来
    }
    co.capital += amount;
    this._checkUnlimited(co, s);
    this._news('你向「' + co.name + '」追加投资 ' + (amount / 1e6).toFixed(0) + ' 万元，注册资本增至 ' +
      (co.capital / 1e6).toFixed(0) + ' 万元。',
      'You injected ' + (amount / 1e6).toFixed(0) + ' wan into "' + (co.nameEn || co.name) + '".',
      'company', 2, s.id);
    return { ok: true, capital: co.capital, shares: s.shares, add: add };
  };

  // 100% 控股彩蛋：改名成「（无限责任）」，其它机制不变
  World.prototype._checkUnlimited = function (co, s) {
    if (!co) return;
    s = s || this.byId.get(co.stockId);
    if (!s) return;
    var pct = (this.player.pos(s) || 0) / Math.max(1, s.shares);
    var full = pct >= 0.999;
    if (full && !co.unlimited) {
      co.unlimited = true;
      co._baseName = co._baseName || co.name;
      co._baseNameEn = co._baseNameEn || co.nameEn || co.name;
      co.name = co._baseName + '（无限责任）';
      co.nameEn = co._baseNameEn + ' (Unlimited)';
      s.zh = co.name; s.en = co.nameEn;
      this._news('你已 100% 控股「' + co._baseName + '」，公司性质变更为『无限责任公司』——' +
        '公司欠的每一分钱，都由你的全部身家兜底。',
        'You now own 100% of "' + co._baseNameEn + '" — it becomes an unlimited-liability company.',
        'company', 1, s.id);
    } else if (!full && co.unlimited) {
      co.unlimited = false;
      if (co._baseName) { co.name = co._baseName; co.nameEn = co._baseNameEn; s.zh = co.name; s.en = co.nameEn; }
    }
  };

  // 连续亏损 6 个月（两个季度）→ 破产清算
  World.prototype._checkCompanyBankrupt = function () {
    var co = this.co;
    if (!co || !(co.lossMonths >= 6)) return;
    this._companyBankrupt(co);
  };

  World.prototype._companyBankrupt = function (co) {
    co = co || this.co;
    if (!co) return;
    var s = this.byId.get(co.stockId);
    var name = co.name, nameEn = co.nameEn || co.name;
    var idx = s ? this.stocks.indexOf(s) : -1;
    if (s && idx >= 0) this._delist(s, idx);
    // 清算后公司账上剩下的钱回到居民部门（股票已被移除，钱不能凭空消失）
    if (s && s.cash > 0) { this.pools.household += s.cash; s.cash = 0; }
    this.logEvent({ kind: 'player', zh: '你创立的「' + name + '」连续亏损 6 个月，资不抵债，宣告破产退市。', en: 'Your company ' + name + ' went bankrupt.', stockId: s ? s.id : null, day: this.day });
    this._news('「' + name + '」连续亏损 6 个月，资不抵债，宣告破产清算并退市。你可以重新创立一家公司。',
      '"' + nameEn + '" has been liquidated after six consecutive months of losses. You may found a new company.',
      'delist', 1);
    this.co = null;
    if (s) s.co = null;
    co.bankrupt = true;
    this.stats.coBankruptcies = (this.stats.coBankruptcies || 0) + 1;
    return { ok: true, name: name };
  };

  // ---------------------------------------------------------------- v68 部门大型项目
  var DIV_PROJECTS = {
    rd:    { key: 'patent',  zh: '工艺专利攻关', en: 'Patent program',   quarters: 3, costW: 0.45, effect: 'patents' },
    sales: { key: 'channel', zh: '渠道网络建设', en: 'Channel build-out', quarters: 2, costW: 0.40, effect: 'market' },
    prod:  { key: 'line',    zh: '产线改造',     en: 'Line upgrade',      quarters: 3, costW: 0.50, effect: 'capacity' },
    it:    { key: 'auto',    zh: '流程自动化',   en: 'Process automation',quarters: 2, costW: 0.35, effect: 'eff' },
    hr:    { key: 'train',   zh: '人才梯队',     en: 'Talent pipeline',   quarters: 2, costW: 0.30, effect: 'morale' }
  };
  api.DIV_PROJECTS = DIV_PROJECTS;

  Company.prototype._techInit = function () {
    if (!this.tech) this.tech = { patents: 0, market: 0, capacity: 0, eff: 0, morale: 0, done: [] };
  };
  // 部门自己挑项目：只挑本部门对应的那一种（只算"要多少钱"，够不够由调用方判断）
  Company.prototype._divPlan = function (dv) {
    var p = DIV_PROJECTS[dv.key];
    if (!p) return null;
    var cost = Math.max(20000000, Math.round(Math.max(dv.budget || 0, 40000000) * p.costW));
    dv.projectCost = cost;
    return { key: p.key, quarters: p.quarters, cost: cost };
  };
  Company.prototype._divFinishProject = function (dv, stk) {
    this._techInit();
    var p = DIV_PROJECTS[dv.key];
    if (!p) return;
    var t = this.tech;
    if (p.effect === 'patents') t.patents += 1;
    else if (p.effect === 'market') t.market += 1;
    else if (p.effect === 'capacity') t.capacity += 1;
    else if (p.effect === 'eff') t.eff += 1;
    else if (p.effect === 'morale') t.morale += 1;
    t.done.push({ key: p.key, day: this.world.day });
    if (t.done.length > 40) t.done.shift();
    dv.last = dv.last || {};
    dv.morale = Math.min(100, (dv.morale || 62) + 6);
    try {
      this.world._news('「' + this.name + '」的' + dv.name + '完成' + p.zh + '（第 ' + t.done.length + ' 项），公司技术积累提升。',
        this.nameEn + ': ' + p.en + ' completed.', 'company', 2, this.stockId);
    } catch (e) {}
  };
  // 专利/渠道/产能/效率 → 参与质量、报价、竞标、订单冷却
  // 项目产出是"一季的小 buff"，不永久叠加：只统计最近 62 天内完成的项目
  Company.prototype._freshDone = function () {
    this._techInit();
    var t = this.tech, d = this.world ? this.world.day : 0, out = {};
    for (var i = 0; i < t.done.length; i++) {
      var x = t.done[i];
      if (d - x.day <= 62) out[x.key] = (out[x.key] || 0) + 1;
    }
    return out;
  };
  Company.prototype.techBonus = function () {
    var f = this._freshDone();
    var pat = f.patent || 0, ch = f.channel || 0, ln = f.line || 0, au = f.auto || 0;
    return {
      quality: 1 + pat * 0.05 + ln * 0.08 + au * 0.03,
      bid: 1 + pat * 0.04 + ch * 0.28,
      cooldown: Math.max(0.62, 1 - au * 0.10 - pat * 0.03),
      margin: 1 + ch * 0.04 + ln * 0.05
    };
  };

  // ---- v76 半年报快照：三表 + 指标，全部由已有数据推导（不新造状态）
  Stock.prototype.snapHalf = function (world) {
    var co = this.co;
    var R = world.rng;
    var shares = Math.max(1, this.shares);

    // ---- 主锚：净利润由 EPS×股本 决定（与市盈率口径一致）
    var netH = Math.max(1, Math.round(this.epsTTM * shares * 0.5));   // 半年报 = 年净利的一半
    if (co && co.lastProfit > 0) netH = Math.max(netH, Math.round(co.lastProfit / 2));

    // ---- 结构：毛利率、费用率按当期状态抽样，净利率由它们推出来
    var gmBase = co ? (co.lastProfit > 0 ? 0.42 : 0.31) : 0.38;
    var gm = Math.max(0.10, Math.min(0.70, gmBase + (R() - 0.5) * 0.12 + (this.sentiment || 0) * 0.01));
    var rSell = 0.030 + R() * 0.025;
    var rAdm = 0.050 + R() * 0.030;
    var rRd = 0.030 + R() * 0.060;
    var rFin = co && co.debt ? Math.min(0.05, co.debt / Math.max(1, this.price * shares) * 0.04) : 0.004 + R() * 0.006;
    var taxRate = 0.23 + R() * 0.04;
    var opexRatio = rSell + rAdm + rRd + rFin;
    var netMargin = Math.max(0.008, (gm - opexRatio) * (1 - taxRate));

    // ---- 营收反解，保证 营收×净利率 == 净利润
    var revH = Math.round(netH / netMargin);
    var grossH = Math.round(revH * gm);
    var costH = revH - grossH;
    var sellH = Math.round(revH * rSell);
    var admH = Math.round(revH * rAdm);
    var rdH = Math.round(revH * rRd);
    var finH = Math.round(revH * rFin);
    var opH = grossH - sellH - admH - rdH - finH;
    var taxH = Math.max(0, Math.round(opH * taxRate));
    // 以行内项目回算的净利润为准（三表恒等优先），再用它反推 EPS 与净利率
    var netH2 = opH - taxH;
    netH = netH2;

    // ---- 资产负债表：权益由 BVPS×股本 决定，资产=负债+权益
    // 先定资产科目，再由"资产=负债+权益"倒推负债，保证两处恒等
    var cash = Math.max(0, Math.round(this.cash || 0));
    var inv = Math.round(revH * (0.14 + R() * 0.10));
    var rec = Math.round(revH * (0.10 + R() * 0.10));
    var equity0 = Math.round(shares * Math.max(0.05, this.bookValue));
    var fix = Math.max(Math.round(equity0 * 0.35), Math.round(assets0fix()));
    function assets0fix() { return Math.max(0, equity0 * (0.55 + R() * 0.55)); }
    var assets = cash + inv + rec + fix;
    var equity = equity0;
    var debt = assets - equity;
    if (debt < 0) { equity = assets; debt = 0; }

    // ---- 现金流：期末现金 == 期初 + 净增（恒等），经营净额贴近净利
    var dep = Math.round(fix * 0.045);                         // 折旧
    var opCF = netH + dep;
    var invCF = -Math.round(fix * 0.05);
    var finCF = Math.round(-netH * 0.15 + debt * 0.02);
    var netCF = opCF + invCF + finCF;
    var cashEnd = cash;
    var cashBegin = cashEnd - netCF;   // 不夹 0，保证 期初+净增==期末

    var capAvg = Math.round(this.price * shares * (0.97 + R() * 0.06));
    var marginShown = revH > 0 ? (netH / revH) : 0;
    var snap = {
      day: world.day, date: world.dateStr ? world.dateStr(world.date) : '',
      cap: capAvg, shares: shares,
      pl: { rev: revH, cost: costH, gross: grossH, sell: sellH, adm: admH, rd: rdH, fin: finH, tax: taxH, op: opH, net: netH,
        eps: +(netH / shares).toFixed(3), gm: gm, nm: marginShown },
      bs: { cash: cashEnd, inv: inv, rec: rec, fix: fix, debt: debt, equity: equity,
        ta: assets, tl: debt, te: equity,
        bps: +(equity / shares).toFixed(3) },
      cf: { op: opCF, inv: invCF, fin: finCF, net: netCF, netCash: netCF, begin: cashBegin, end: cashEnd },
      ind: { grossMargin: +(gm * 100).toFixed(1), netMargin: +(marginShown * 100).toFixed(1),
        roe: +(equity > 0 ? netH * 2 / equity * 100 : 0).toFixed(1),
        roa: +(assets > 0 ? netH * 2 / assets * 100 : 0).toFixed(1),
        debtRatio: +(assets > 0 ? debt / assets * 100 : 0).toFixed(1),
        current: 0, quick: 0, bvps: +(equity / shares).toFixed(3), pe: 0 }
    };
    snap.ind.pe = netH > 0 ? +(capAvg / (netH * 2)).toFixed(1) : 0;
    var ca = cashEnd + inv + rec, cl = Math.max(1, Math.round(debt * 0.55));
    snap.ind.current = +(ca / cl).toFixed(2);
    snap.ind.quick = +((ca - inv) / cl).toFixed(2);
    if (!this.halfs) this.halfs = [];
    this.halfs.unshift(snap);
    if (this.halfs.length > 12) this.halfs.length = 12;
    return snap;
  };;

  // ---- v77 重要事件（特殊新闻/历史记录）
  World.prototype.logEvent = function (o) {
    this.events = this.events || [];
    o.id = 'EV' + ((this.evSeq = (this.evSeq || 0) + 1));
    this.events.unshift(o);
    if (this.events.length > 40) this.events.length = 40;
    return o;
  };

  World.prototype._startRun = function (stockId, dir, days, mag, meta) {
    var st = this.byId.get(stockId);
    if (!st) return null;
    st._run = { dir: dir, left: days, mag: mag, streak: 0, total: 0 };
    st.sentiment = Math.max(-2.5, Math.min(2.5, (st.sentiment || 0) + dir * mag * 2.2));
    st.eventMul = Math.max(0.55, Math.min(1.8, st.eventMul * (1 + dir * mag * 0.25)));
    return this.logEvent(Object.assign({
      day: this.day, phase: this.phase, stockId: stockId, dir: dir, days: days,
      left: days, streak: 0, moveSum: 0, done: false
    }, meta || {}));
  };

  World.prototype._tickRuns = function () {
    this.events = this.events || [];
    for (var i = 0; i < this.events.length; i++) {
      var ev = this.events[i];
      if (ev.done || ev.left <= 0) continue;
      var st = this.byId.get(ev.stockId);
      if (!st) { ev.done = true; continue; }
      if (st._run) {
        var lim = (st.limitPct || 0.1);
        if (ev.dir > 0 && st.chg >= lim * 0.92) ev.streak++;
        else if (ev.dir < 0 && st.chg <= -lim * 0.92) ev.streak++;
        ev.moveSum = +(ev.moveSum + (ev.dir > 0 ? st.chg : -st.chg) * 100).toFixed(2);
      }
      ev.left--;
      if (ev.left <= 0) {
        ev.done = true; ev.endDay = this.day; if (st._run) st._run = null;
        var mv = ev.moveSum || 0;
        var how = (ev.dir > 0 ? (mv > 25 ? '一路高歌，成了这轮最大的话题股' : mv > 8 ? '稳步走高，热度维持了一阵' : '冲高后迅速回落，热度散得很快')
                             : (mv < -25 ? '一泻千里，很久没能缓过来' : mv < -8 ? '持续阴跌，人气明显受损' : '跌幅有限，市场很快淡忘'));
        ev.verdict = '最终' + how + '（' + (mv >= 0 ? '+' : '') + mv.toFixed(1) + '%）';
        ev.verdictEn = 'Net ' + (mv >= 0 ? '+' : '') + mv.toFixed(1) + '% over the run.';
      }
    }
  };

  // 周期性特殊事件（每 20 交易日掷一次）
  World.prototype._specialEvents = function () {
    if (this.day % 20 !== 0) return;
    if (this.rng() > 0.35) return;
    var pool = this.stocks.filter(function (x) { return !x.removed; });
    if (!pool.length) return;
    var pick = pool[Math.floor(this.rng() * pool.length)];
    var roll = this.rng();
    var days = 3 + Math.floor(this.rng() * 6);
    var mag = 0.10 + this.rng() * 0.18;
    if (roll < 0.34) {
      // 外资做空
      var amt = Math.round(pick.price * pick.shares * (0.01 + this.rng() * 0.03));
      this._startRun(pick.id, -1, days, mag, {
        kind: 'shark', zh: '境外资金集中做空「' + pick.zh + '」，累计抛压约 ' + fmtC(amt),
        en: 'Foreign funds shorted "' + pick.en + '" with about ' + (amt / 1e8).toFixed(2) + 'B yuan of sell pressure',
        amount: amt
      });
      this._news('境外资金集中做空「' + pick.zh + '」', 'Foreign funds short "' + pick.en + '"', 'bad', 1, pick.id);
    } else if (roll < 0.68) {
      // 名人意外 → 行业暴跌
      this._startRun(pick.id, -1, days, mag * 1.2, {
        kind: 'celebrity', zh: '某知名人物乘坐「' + pick.zh + '」所在领域的直升机失事，市场恐慌抛售',
        en: 'A celebrity crash involving a "' + pick.en + '" sector company triggered panic selling',
        amount: 0
      });
      this._news('突发：知名人物事故引发「' + (pick.sectorDef ? pick.sectorDef.zh : '') + '」板块恐慌',
        'Breaking: celebrity crash sparks panic in sector', 'bad', 1, pick.id);
    } else {
      // 流量明星流量暴涨 → 传媒暴涨
      this._startRun(pick.id, 1, days, mag, {
        kind: 'hype', zh: '某流量明星向黑粉发律师函，粉丝数创近一年新高，「' + pick.zh + '」被疯狂买入',
        en: 'A star’s legal notice sent fan numbers to a one-year high; "' + pick.en + '" saw frantic buying',
        amount: 0
      });
      this._news('流量明星律师函引爆粉丝经济，「' + pick.zh + '」放量上涨', 'Star lawsuit sparks buying frenzy', 'good', 1, pick.id);
    }
  };


  // ============================================================ v97 指数 ETF（投资池 + 独立盘口）
  // 设计要点：
  //  · 每个指数（大盘 '__index' + 每个板块 key）一个有单位的投资池，池子按成分权重买股票
  //  · 申购/赎回按 T 日收盘净值（NAV）结算：申购 T 日登记、T+1 确认份额；赎回 T+1 确认、T+1 到账
  //  · 指数单位本身在独立盘口里交易（NPC 做市商双边报价），成交价可以偏离 NAV → 溢价/折价
  //  · 池子的钱和持仓都计入 M；但池子不登记为股东、不进榜单、不算买入统计
  var ETF_FEE_BUY = 0.001;      // 申购费 0.1%
  var ETF_FEE_SELL = 0.001;     // 赎回费 0.1%
  var ETF_MIN = 1000000;        // 最小申赎 1 万元
  var ETF_SEED = 0;             // 初始份额由首次申购产生

  World.prototype.etfKeys = function () {
    var ks = ['__index'];
    var seen = {}, i;
    for (i = 0; i < this.stocks.length; i++) {
      var k = this.stocks[i].sector;
      if (k && !seen[k]) { seen[k] = 1; ks.push(k); }
    }
    return ks;
  };

  World.prototype.etfOf = function (key) {
    if (!this.etfs) this.etfs = {};
    var e = this.etfs[key];
    if (!e) {
      e = this.etfs[key] = {
        key: key, units: 0,
        agent: {
          id: 'ETF_' + key, isETF: true, name: 'ETF', cash: 0,
          positions: new Map(), realized: 0, orders: [],
          pos: function (st) { var p = this.positions.get(st.id); return p ? p.qty : 0; },
          posValue: function () { return 0; },
          equity: function () { return this.cash; },
          buyingPower: function () { return Math.max(0, this.cash); }
        },
        pos: {}, cost: {},
        prevNav: 100, nav: 100, navHistory: [],
        book: { bids: [], asks: [] },
        pendingBuy: [], pendingSell: [], slice: [], orders: [],
        mm: { inv: 0, cash: 0, qTicks: 0 },
        volumeQty: 0, trades: [], day: -1, openNav: 1
      };
    }
    return e;
  };

  World.prototype._etfName = function (key) {
    if (key === '__index') return this.lang === 'en' ? 'Total Market' : '大盘指数';
    var d = SECTORS[key];
    return d ? (this.lang === 'en' ? d.en : d.zh) : key;
  };

  // 成分股与权重（流通市值加权，和指数点位口径一致）
  World.prototype.etfMembers = function (key) {
    var arr = [], total = 0, i;
    for (i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (s.removed) continue;
      if (key !== '__index' && s.sector !== key) continue;
      var cap = s.price * (s.floatShares || s.shares);
      arr.push({ s: s, cap: cap });
      total += cap;
    }
    for (i = 0; i < arr.length; i++) arr[i].w = total > 0 ? arr[i].cap / total : 0;
    return arr;
  };

  World.prototype.etfNav = function (key) {
    var e = this.etfOf(key);
    return e.units > 0 ? (e.agent.cash + this._etfHoldValue(e)) / e.units : 0;
  };

  World.prototype._etfHoldValue = function (e) {
    var v = 0, self = this;
    e.agent.positions.forEach(function (p, id) {
      var st = self.byId.get(id);
      if (st && p.qty > 0) v += st.price * p.qty;
    });
    return v;
  };

  // 申购：T 日扣钱登记，T+1 结算份额（按登记日收盘 NAV）
  World.prototype.etfCreate = function (agent, key, amount) {
    var e = this.etfOf(key);
    amount = Math.round(amount || 0);
    if (amount < ETF_MIN) return { ok: false, why: 'small', need: ETF_MIN };
    if (!(agent && agent.cash >= amount)) return { ok: false, why: 'cash' };
    var fee = Math.round(amount * ETF_FEE_BUY);
    var net = amount - fee;
    agent.cash -= amount;
    e.agent.cash += net;
    if (fee) this.pools.broker += fee;
    if (e.units <= 0) { e.nav = 100; e.prevNav = 100; }
    e.pendingBuy.push({ agent: agent, amount: net, day: this.day, quoteNav: e.nav });
    this._etfQueueBuy(key, net);
    return { ok: true, pending: true, settleDay: this.day + 1, fee: fee };
  };

  // 赎回：T 日登记，T+1 确认份额，T+1 到账（先卖出成分股再给钱）
  World.prototype.etfRedeem = function (agent, key, units) {
    var e = this.etfOf(key);
    var mine = this.etfUnitsOf(agent, key);
    units = Math.min(units, mine);
    if (!(units > 0)) return { ok: false, why: 'nounits' };
    e.pendingSell.push({ agent: agent, units: units, day: this.day });
    this._etfTakeUnits(agent, key, units, true);   // 先冻结
    return { ok: true, pending: true, settleDay: this.day + 2 };
  };

  World.prototype.etfUnitsOf = function (agent, key) {
    if (!agent || !agent.etf) return 0;
    return agent.etf[key] || 0;
  };

  World.prototype._etfAddUnits = function (agent, key, units) {
    if (!agent.etf) agent.etf = {};
    agent.etf[key] = (agent.etf[key] || 0) + units;
  };

  World.prototype._etfTakeUnits = function (agent, key, units, freeze) {
    if (!agent.etf) agent.etf = {};
    agent.etf[key] = Math.max(0, (agent.etf[key] || 0) - units);
    if (freeze) {
      if (!agent.etfFrozen) agent.etfFrozen = {};
      agent.etfFrozen[key] = (agent.etfFrozen[key] || 0) + units;
    }
  };

  // 申购资金拆成 24 格，按成分股权重 + 当日成交额占比下单
  World.prototype._etfQueueBuy = function (key, amount) {
    var e = this.etfOf(key);
    var slot = Math.max(1, Math.round(amount / 24));
    for (var n = 0; n < 24; n++) {
      e.slice.push({ key: key, amount: n === 23 ? (amount - slot * 23) : slot, fired: false });
    }
  };

  // 每格执行：按当日成交量占比分配，成交量缺失时退回权重
  World.prototype._etfRunSlice = function () {
    var self = this;
    var keys = this.etfKeys();
    keys.forEach(function (key) {
      var e = self.etfOf(key);
      if (!e.slice.length) return;
      var item = e.slice[0];
      if (item.fired) return;
      item.fired = true;
      e.slice.shift();
      var mem = self.etfMembers(key);
      if (!mem.length || !(item.amount > 0)) return;
      var totVol = 0, i;
      for (i = 0; i < mem.length; i++) totVol += (mem[i].s.dayTurnover || 0);
      var spendLeft = Math.min(item.amount, e.agent.cash);
      if (!(spendLeft > 0)) return;
      var carry = 0;
      for (i = 0; i < mem.length && spendLeft > 0; i++) {
        var m = mem[i];
        var share = totVol > 0 ? ((m.s.dayTurnover || 0) / totVol) : m.w;
        var budget = Math.floor(spendLeft * share) + carry;
        carry = 0;
        if (budget < 10000) budget = Math.min(spendLeft, 10000);
        if (budget <= 0) continue;
        var ask = m.s.book && m.s.book.bestAsk ? m.s.book.bestAsk() : null;
        var px = ask && ask.price ? ask.price : m.s.price;
        var qty = Math.floor(budget / Math.max(1, px) / 100) * 100;
        if (qty <= 0) { carry = Math.min(budget, spendLeft); continue; }   // 买不起一手就顺延给下一只
        var order = {
          agent: e.agent, side: 'buy', type: 'limit', price: Math.min(px * 1.02, m.s.limitUp ? m.s.limitUp() : px * 1.1),
          qty: qty, remaining: qty, id: 'ETF' + (++self.orderSeq), stock: m.s, tick: self.tick, etfKey: key
        };
        self.submitOrder(order);
        var spent = (qty - order.remaining) * px;
        if (spent > 0) { spendLeft -= spent; }   /* 现金由 _execute 扣，避免双重扣款 */
      }
    });
  };

  // 收盘结算：申购确认份额、赎回卖出成分股并给钱
  World.prototype._etfSettle = function () {
    var self = this;
    this.etfKeys().forEach(function (key) {
      var e = self.etfOf(key);
      if (!e) return;
      // 1) 先算出今天的 NAV（结算价）
      var nav = e.units > 0 ? (e.agent.cash + self._etfHoldValue(e)) / e.units : 100;
      if (!isFinite(nav) || !(nav > 0)) {
        if (!self.__etfNaN) self.__etfNaN = { day: self.day, key: key, cash: e.agent.cash, units: e.units };
        nav = e.prevNav || 100;
        if (!isFinite(e.agent.cash)) e.agent.cash = 0;
      }
      if (!(nav > 0)) nav = e.prevNav || 1;
      e.nav = nav;
      // 2) 申购确认：按登记日的 NAV 折份额（登记日可能是昨天，这里用当时记录）
      while (e.pendingBuy.length) {
        var pb = e.pendingBuy.shift();
        var q = pb.quoteNav > 0 ? pb.amount / pb.quoteNav : 0;
        if (!(q > 0)) { pb.agent.cash += pb.amount; continue; }
        e.units += q;
        self._etfAddUnits(pb.agent, key, q);
      }
      // 3) 赎回确认：按当前 NAV 折现金，卖出成分股补现金
      while (e.pendingSell.length) {
        var ps = e.pendingSell.shift();
        var cash = ps.units * nav * (1 - ETF_FEE_SELL);
        e.units = Math.max(0, e.units - ps.units);
        var need = cash;
        if (e.agent.cash < need) self._etfLiquidate(e, need - e.agent.cash);
        var pay = Math.min(cash, e.agent.cash);
        e.agent.cash -= pay;
        ps.agent.cash += pay;
        if (ps.agent.etfFrozen) ps.agent.etfFrozen[key] = Math.max(0, (ps.agent.etfFrozen[key] || 0) - ps.units);
      }
      e.navHistory.push({ day: self.day, nav: e.nav, units: e.units });
      if (e.navHistory.length > 400) e.navHistory.shift();
      e.prevNav = e.nav;
      e.slice = [];
      if (!e.pendingBuy.length && e.agent.cash > Math.max(ETF_MIN, e.units * 0.02)) {
        self._etfQueueBuy(key, e.agent.cash);      // 余款扫尾（先清空再排，否则刚排的会被清掉）
      }
    });
  };

  // 赎回时按权重卖成分股换现金，返回实际换到的现金
  World.prototype._etfLiquidate = function (e, need) {
    var self = this, got = 0;
    var ids = [];
    e.agent.positions.forEach(function (p, id) { if (p.qty > 0) ids.push(id); });
    var total = 0, i;
    for (i = 0; i < ids.length; i++) {
      var st0 = self.byId.get(ids[i]);
      if (st0) total += e.agent.positions.get(ids[i]).qty * st0.price;
    }
    if (!(total > 0)) return 0;
    for (i = 0; i < ids.length && got < need; i++) {
      var s = self.byId.get(ids[i]);
      if (!s) continue;
      var held = e.agent.positions.get(ids[i]).qty;
      var qShare = Math.floor(held * Math.min(1, (need - got) / Math.max(1, total)) / 100) * 100;
      if (qShare <= 0) continue;
      var px = s.book && s.book.bestBid ? ((s.book.bestBid() || {}).price || s.price) : s.price;
      var order = { agent: e.agent, side: 'sell', type: 'limit', price: Math.max(1, Math.round(px * 0.98)),
        qty: qShare, remaining: qShare, id: 'ETFX' + (++self.orderSeq), stock: s, tick: self.tick, etfKey: e.key };
      self.submitOrder(order);
      var sold = qShare - order.remaining;
      if (sold > 0) got += sold * px;
    }
    return got;
  };

  // 独立盘口：做市商围绕 NAV 报价（用池子自己的现金/库存，双向）
  World.prototype._etfQuote = function (key) {
    var e = this.etfOf(key);
    var nav = e.units > 0 ? (e.agent.cash + this._etfHoldValue(e)) / e.units : (e.prevNav || 100);
    if (!(nav > 0)) nav = 100;
    var spread = Math.max(nav * 0.004, 0.0002);
    var qty = 20000;
    e.book.bids = [{ price: nav - spread / 2, qty: qty }];
    e.book.asks = [{ price: nav + spread / 2, qty: qty }];
    e.mm.qTicks++;
  };

  World.prototype._etfQuoteAll = function () {
    var self = this;
    this.etfKeys().forEach(function (k) { self._etfQuote(k); });
  };

  World.prototype.etfState = function (key) {
    var e = this.etfOf(key);
    var nav = e.units > 0 ? (e.agent.cash + this._etfHoldValue(e)) / e.units : (e.prevNav || 100);
    var bid = e.book.bids.length ? e.book.bids[0].price : 0;
    var ask = e.book.asks.length ? e.book.asks[0].price : 0;
    // 盘中即时净值：持仓按现价重估；盘口中间价对它算溢价
    var navNow = this._etfNavNow(e);
    var mid = (bid > 0 && ask > 0) ? (bid + ask) / 2 : (bid || ask || 0);
    return {
      key: key, name: this._etfName(key), units: e.units, cash: e.agent.cash,
      holdValue: this._etfHoldValue(e), nav: nav, navNow: navNow, bid: bid, ask: ask,
      premium: (navNow > 0 && mid > 0) ? (mid / navNow - 1) : 0,
      members: this.etfMembers(key).length,
      pendingBuy: e.pendingBuy.length, pendingSell: e.pendingSell.length,
      navHistory: e.navHistory
    };
  };

  // T+0 二级市场：直接吃 ETF 盘口（单位：份）
  World.prototype.etfTrade = function (agent, key, side, units) {
    var e = this.etfOf(key);
    var q = e.book;
    units = Math.floor(units || 0);
    if (units <= 0) return { ok: false, why: 'units' };
    var nav = e.units > 0 ? (e.agent.cash + this._etfHoldValue(e)) / e.units : 100;
    if (side === 'buy') {
      var ask = q.asks.length ? q.asks[0] : null;
      if (!ask) return { ok: false, why: 'nobook' };
      var cost = Math.round(units * ask.price * (1 + ETF_FEE_SELL) / 100) * 0; // 占位避免误用
      cost = Math.round(units * ask.price * (1 + ETF_FEE_BUY));
      if (cost > agent.cash) return { ok: false, why: 'cash', need: cost };
      if (ask.qty < units) return { ok: false, why: 'depth', max: ask.qty };
      var feeB = Math.round(units * ask.price * ETF_FEE_BUY);
      agent.cash -= cost;
      e.agent.cash += (cost - feeB);      // 手续费从池子里扣给券商，避免凭空多钱
      this.pools.broker += feeB;
      this._etfAddUnits(agent, key, units);
      return { ok: true, price: ask.price, units: units, cost: cost };
    }
    var mine = this.etfUnitsOf(agent, key);
    units = Math.min(units, mine);
    if (units <= 0) return { ok: false, why: 'nounits' };
    if (!e.book.bids.length) this._etfQuote(key);
    var bid = e.book.bids.length ? e.book.bids[0] : null;
    if (!bid) return { ok: false, why: 'nobook' };
    if (bid.qty < units) return { ok: false, why: 'depth', max: bid.qty };
    var pay = Math.round(units * bid.price * (1 - ETF_FEE_SELL));
    if (e.agent.cash < pay) {                    // 池子现金不够就先卖成分股变现
      this._etfLiquidate(e, pay - e.agent.cash);
      if (e.agent.cash < pay) return { ok: false, why: 'poolcash' };
    }
    this._etfTakeUnits(agent, key, units, false);
    var feeS = Math.round(units * bid.price * ETF_FEE_SELL);
    e.agent.cash -= pay;
    agent.cash += (pay - feeS);
    this.pools.broker += feeS;
    return { ok: true, price: bid.price, units: units, pay: pay };
  };

  api.etfKeys = function (w) { return w.etfKeys(); };

  // ---------------------------------------------------------------- v98 NPC 配置 ETF
  // 只在"折价"（盘口低于净值）时买，越折越买；金额小、分批，避免一次把池子买爆
  World.prototype._npcEtfBuy = function () {
    if (!this.etfs) return 0;
    var i, n = 0, pool = this.npcs;
    if (!pool || !pool.length) return 0;
    var keys = this.etfKeys();
    for (i = 0; i < 24; i++) {
      var a = pool[(this.rng() * pool.length) | 0];
      if (!a || a.dead || a.isPlayer || a.isMM || a.isETF) continue;
      var cash = a.cash || 0;
      if (cash < ETF_MIN * 2) continue;
      // 配置型（index / value / compound 类）更愿意买指数；游资基本不来
      var w = (a.archKey === 'index') ? 0.9 : (a.archKey === 'value' ? 0.5 :
              (a.archKey === 'growth' ? 0.35 : (a.archKey === 'momentum' ? 0.12 :
              (a.archKey === 'noise' ? 0.05 : 0.10))));
      if (this.rng() > w * 0.25) continue;
      var key = keys[(this.rng() * keys.length) | 0];
      var st = this.etfState(key);
      if (!st) continue;
      if (st.premium > -0.0015) continue;                  // 只在折价时进
      var amt = Math.min(cash * 0.06, ETF_MIN * (2 + (this.rng() * 8 | 0)));
      amt = Math.round(amt / 100) * 100;
      if (amt < ETF_MIN) continue;
      var r = this.etfCreate(a, key, amt);
      if (r && r.ok) n++;
    }
    return n;
  };


  // ================================================================ v99 新原型
  ARCH.arb = { wVal: 0.30, wMom: 0.10, wSent: 0.00, wDiv: 0.20, cad: 0.30, size: 0.10, noise: 0.05, chase: 0.00, rv: 0.95, sh: 0.60, dca: 0.00, compound: 0.10, zh: '套利', en: 'Arbitrage' };
  ARCH.quant = { wVal: 0.25, wMom: 0.60, wSent: 0.00, wDiv: 0.00, cad: 0.12, size: 0.14, noise: 0.05, chase: 0.20, rv: 0.55, sh: 1.00, dca: 0.00, compound: 0.50, zh: '量化', en: 'Quant' };
  ARCH.dca = { wVal: 0.70, wMom: 0.05, wSent: 0.00, wDiv: 0.50, cad: 0.010, size: 0.06, noise: 0.02, chase: -0.20, rv: 0.80, sh: 0.40, dca: 1.00, compound: 0.60, zh: '定投', en: 'DCA' };
  ARCH.panic = { wVal: 0.00, wMom: -0.40, wSent: 0.90, wDiv: 0.00, cad: 0.08, size: 0.22, noise: 0.40, chase: -0.70, rv: 1.20, sh: 0.00, dca: 0.00, compound: 0.00, zh: '恐慌', en: 'Panic' };

  // 套利者：折价买、溢价赎，顺手把 ETF 盘口拉回净值
  // 现实里 ETF 的折溢价由申赎套利削平；这里让它们只占一小撮人，阈值设 0.8% 起步

  // 盘中即时净值（iNAV）：把持仓按当前价重估，避免用昨收 NAV 算溢价
  World.prototype._etfNavNow = function (e) {
    if (!e) return 0;
    var v = e.agent ? e.agent.cash : 0;
    if (e.agent && e.agent.positions) {
      var self = this;
      e.agent.positions.forEach(function (pp, id) {
        var st = self.byId.get(id);
        if (st && pp.qty > 0) v += st.price * pp.qty;
      });
    }
    return e.units > 0 ? v / e.units : (e.prevNav || 100);
  };

  World.prototype._npcArb = function () {
    if (!this.etfs || !this.etfKeys) return;
    var keys = this.etfKeys();
    var acts = 0;
    for (var i = 0; i < this.npcs.length && acts < 6; i++) {
      var a = this.npcs[i];
      if (a.dead || a.archKey !== 'arb') continue;
      if (this.rng() > 0.35) continue;
      var key = keys[Math.floor(this.rng() * keys.length)];
      var st;
      try { st = this.etfState(key); } catch (e) { continue; }
      if (!st || !(st.nav > 0)) continue;
      // 折价买入（同时吃盘口，把买价抬上去）
      if (st.premium < -0.008 && a.cash > ETF_MIN * 3 && this.rng() < 0.45) {
        var amt = Math.min(Math.round(a.cash * 0.12), ETF_MIN * 8);
        var r1 = this.etfCreate(a, key, amt);
        if (r1 && r1.ok) acts++;
        continue;
      }
      // 溢价赎回（把自己手上的份额换回股票，压掉溢价）
      var mine = this.etfUnitsOf(a, key);
      if (st.premium > 0.008 && mine > 0 && this.rng() < 0.5) {
        var r2 = this.etfRedeem(a, key, Math.floor(mine * 0.5));
        if (r2 && r2.ok) acts++;
      }
    }
    return acts;
  };

  // ================================================================ v99 事件库
  // 统一入口：把「专业消息」按 tier 写进新闻，并启动一段行情
  World.prototype._eventPlay = function (o) {
    var pick = o.stock;
    var days = o.days || (3 + Math.floor(this.rng() * 6));
    var mag = o.mag || (0.08 + this.rng() * 0.16);
    this._startRun(pick.id, o.dir, days, mag, {
      kind: o.kind,
      zh: o.zh, en: o.en, amount: o.amount || 0
    });
    if (o.news !== false) {
      this._news(o.zh, o.en, o.tone || (o.dir > 0 ? 'good' : 'bad'), o.tier || 1, pick.id);
    }
    // 行业外溢：政策类会带动整个板块
    if (o.spill && pick.sectorDef) {
      var self = this;
      this.stocks.forEach(function (x) {
        if (x === pick || x.removed || x.sector !== pick.sector) return;
        x.sentiment = Math.max(-2.5, Math.min(2.5, (x.sentiment || 0) + o.dir * mag * 0.45));
        x.eventMul = Math.max(0.55, Math.min(1.8, (x.eventMul || 1) * (1 + o.dir * mag * 0.25)));
      });
    }
  };

  // 十类「重要事件」：每类都有自己的作用面与文本口径
  World.prototype._richEvents = function () {
    if (this.day % 20 !== 0) return;
    if (this.rng() > 0.55) return;
    var pool = this.stocks.filter(function (x) { return !x.removed; });
    if (!pool.length) return;
    var pick = pool[Math.floor(this.rng() * pool.length)];
    var r = this.rng();
    var self = this;
    var name = pick.zh, cname = pick.en;

    if (r < 0.10) {
      // 产业政策：整个板块受益，个股弹性更大
      this._eventPlay({
        stock: pick, dir: 1, mag: 0.12 + this.rng() * 0.12, kind: 'policy', spill: true,
        zh: '国家发改委将「' + (pick.sectorDef ? pick.sectorDef.zh : name) + '」列入产业升级专项，首批资金规模约 ' +
            (30 + Math.round(this.rng() * 90)) + ' 亿元',
        en: 'NDRC added the "' + (pick.sectorDef ? pick.sectorDef.en : cname) + '" sector to an upgrade programme, first tranche about ' +
            (30 + Math.round(this.rng() * 90)) + 'B yuan',
        tone: 'good'
      });
    } else if (r < 0.18) {
      // 监管处罚：个体爆雷
      this._eventPlay({
        stock: pick, dir: -1, mag: 0.14 + this.rng() * 0.14, kind: 'probe',
        zh: '「' + name + '」因信息披露违规被立案调查，公司公告称将积极配合，审计机构同步更换',
        en: '"' + cname + '" disclosed a regulatory investigation over information disclosure; auditor replaced',
        tone: 'bad'
      });
    } else if (r < 0.28) {
      // 大宗交易折价抛售
      var qty = Math.round(pick.shares * (0.004 + this.rng() * 0.012) / 100) * 100;
      this._eventPlay({
        stock: pick, dir: -1, mag: 0.10 + this.rng() * 0.10, kind: 'block',
        zh: '「' + name + '」盘后出现 ' + (qty / 1e4).toFixed(0) + ' 万股大宗交易，成交价较收盘折让 ' +
            (5 + Math.round(this.rng() * 6)) + '%，买方营业部未披露',
        en: 'A ' + (qty / 1e4).toFixed(0) + '0k-share block trade in "' + cname + '" cleared at a ' +
            (5 + Math.round(this.rng() * 6)) + '% discount',
        tone: 'bad'
      });
    } else if (r < 0.38) {
      // 举牌
      this._eventPlay({
        stock: pick, dir: 1, mag: 0.12 + this.rng() * 0.14, kind: 'stake',
        zh: '某产业资本通过二级市场增持「' + name + '」至 ' + (5 + Math.round(this.rng() * 4)) + '%，称看好长期价值',
        en: 'An industrial investor raised its stake in "' + cname + '" past 5%, citing long-term value',
        tone: 'good'
      });
    } else if (r < 0.46) {
      // 财报爆雷（提前泄题）
      this._eventPlay({
        stock: pick, dir: -1, mag: 0.10 + this.rng() * 0.10, kind: 'warn',
        zh: '「' + name + '」发布业绩预告修正：预计本期净利润同比下降 ' + (45 + Math.round(this.rng() * 45)) +
            '%，主因下游需求走弱与存货减值',
        en: '"' + cname + '" cut its profit forecast, guiding a ' + (45 + Math.round(this.rng() * 45)) + '% yoy drop on weak demand',
        tone: 'bad'
      });
    } else if (r < 0.56) {
      // 回购
      this._eventPlay({
        stock: pick, dir: 1, mag: 0.08 + this.rng() * 0.10, kind: 'buyback',
        zh: '「' + name + '」董事会通过回购方案，拟动用 ' + (0.5 + this.rng() * 4).toFixed(1) +
            ' 亿元自有资金，回购价上限较现价溢价 20%',
        en: '"' + cname + '" approved a buyback of up to ' + (0.5 + this.rng() * 4).toFixed(1) + 'B yuan at a 20% premium cap',
        tone: 'good'
      });
    } else if (r < 0.66) {
      // 并购传闻
      this._eventPlay({
        stock: pick, dir: 1, mag: 0.10 + this.rng() * 0.16, kind: 'ma',
        zh: '市场传闻「' + name + '」正与头部企业洽谈控股权转让，双方均未置评，公司股票午后异动',
        en: 'Market talk: "' + cname + '" in control-stake talks with a larger peer; both declined to comment',
        tone: 'good'
      });
    } else if (r < 0.74) {
      // 指数调整
      this._eventPlay({
        stock: pick, dir: 1, mag: 0.06 + this.rng() * 0.08, kind: 'index',
        zh: '「' + name + '」将被纳入主要宽基指数成分股，调整于下月首个交易日生效，被动资金需被动买入',
        en: '"' + cname + '" will join a major broad-market index next month, forcing passive inflows',
        tone: 'good'
      });
    } else if (r < 0.84) {
      // 解禁
      this._eventPlay({
        stock: pick, dir: -1, mag: 0.07 + this.rng() * 0.10, kind: 'unlock', days: 4 + Math.floor(this.rng() * 4),
        zh: '「' + name + '」下周解禁 ' + (pick.shares * (0.02 + this.rng() * 0.04) / 1e4).toFixed(1) +
            ' 万股定增股份，成本价低于现价三成',
        en: '"' + cname + '" faces a lock-up expiry of ' + (pick.shares * (0.02 + this.rng() * 0.04) / 1e4).toFixed(1) +
            '0k shares, cost basis 30% below market',
        tone: 'bad'
      });
    } else if (r < 0.92) {
      // 原材料/供应链冲击（成本端）
      this._eventPlay({
        stock: pick, dir: -1, mag: 0.08 + this.rng() * 0.10, kind: 'cost', spill: true,
        zh: '「' + (pick.sectorDef ? pick.sectorDef.zh : name) + '」主要原材料价格月内上涨 ' +
            (12 + Math.round(this.rng() * 25)) + '%，厂商暂未向下游传导，毛利承压',
        en: 'Key input prices for the "' + (pick.sectorDef ? pick.sectorDef.en : cname) + '" chain rose ' +
            (12 + Math.round(this.rng() * 25)) + '% this month, squeezing margins',
        tone: 'bad'
      });
    } else {
      // 技术突破
      this._eventPlay({
        stock: pick, dir: 1, mag: 0.14 + this.rng() * 0.18, kind: 'tech',
        zh: '「' + name + '」公告其核心技术通过客户验证并获批量订单，预计明年相关收入占比升至 ' +
            (15 + Math.round(this.rng() * 25)) + '%',
        en: '"' + cname + '" said its core technology passed customer qualification with volume orders',
        tone: 'good'
      });
    }
    if (self.__evErr) { /* 保留最近一次错误供调试 */ }
  };

  // 把新事件库挂进每日流程（在原有 _specialEvents 之后跑，互不干扰）
  var _origSpecial = World.prototype._specialEvents;
  World.prototype._specialEvents = function () {
    _origSpecial.apply(this, arguments);
    try { this._richEvents(); } catch (e) { this.__evErr = (e && e.message) || String(e); }
  };

  // 套利者行为挂进每格循环
  var _origSlice = World.prototype._etfRunSlice;
  World.prototype._etfRunSlice = function () {
    _origSlice.apply(this, arguments);
    try { this._npcArb(); } catch (e) { this.__arbErr = (e && e.message) || String(e); }
  };

  // ---------------------------------------------------------------- v100 新板块诞生
  var SECTOR_THEMES = [
    { key: 'space',    zh: '商业航天', en: 'Commercial Space',      pe: 55, growth: 0.18, up: 'metal',    down: 'ce',
      names: [['星际火箭', 'StarRocket'], ['轨道卫星', 'OrbitSat'], ['深空推进', 'DeepSpace']] },
    { key: 'lowalt',   zh: '低空经济', en: 'Low-Altitude Economy',  pe: 60, growth: 0.22, up: 'ce',       down: 'transport',
      names: [['云翼出行', 'CloudWing'], ['天路通航', 'SkyRoad Air'], ['蜂巢物流', 'HiveLogi']] },
    { key: 'compute',  zh: '算力',     en: 'Computing Power',       pe: 50, growth: 0.25, up: 'tech',     down: 'internet',
      names: [['融算科技', 'FusionCompute'], ['智算中心', 'AICenter'], ['剑匣芯片', 'BladeChip']] },
    { key: 'humanoid', zh: '人形机器人', en: 'Humanoid Robots',     pe: 65, growth: 0.28, up: 'metal',    down: 'ce',
      names: [['钢铁伙伴', 'SteelMate'], ['灵巧关节', 'DexJoint'], ['星瞳视觉', 'StarEye']] },
    { key: 'solidb',   zh: '固态电池', en: 'Solid-State Battery',  pe: 48, growth: 0.20, up: 'metal',    down: 'auto',
      names: [['砺能新材', 'LiNeng'], ['恒储电源', 'HengChu Power'], ['锐行电芯', 'RuiXing Cell']] },
    { key: 'gene',     zh: '基因治疗', en: 'Gene Therapy',         pe: 70, growth: 0.19, up: 'pharma',   down: 'pharma',
      names: [['瑞元基因', 'RuiYuan Gene'], ['赫兹生物', 'Hertz Bio'], ['澄明医疗', 'ClearMed']] },
    { key: 'fusion',   zh: '可控核聚变', en: 'Fusion Energy',      pe: 80, growth: 0.16, up: 'metal',    down: 'energy',
      names: [['聚变一号', 'Fusion One'], ['磁约束科技', 'MagConf'], ['小太阳能源', 'Sunlet']] },
    { key: 'quantum',  zh: '量子计算', en: 'Quantum Computing',    pe: 75, growth: 0.24, up: 'tech',     down: 'internet',
      names: [['纠缠科技', 'Entangle'], ['量子跃迁', 'QJump'], ['拓扑实验室', 'TopoLab']] },
    { key: 'deepsea',  zh: '深海经济', en: 'Deep-Sea Economy',     pe: 30, growth: 0.12, up: 'transport', down: 'energy',
      names: [['蓝鲸重工', 'BlueWhale'], ['深海一号', 'DeepSea One'], ['海沟装备', 'Trench Gear']] },
    { key: 'agtech',   zh: '农业科技', en: 'AgriTech',             pe: 28, growth: 0.10, up: 'food',     down: 'food',
      names: [['沃野智能', 'Woye AI'], ['谷穗科技', 'GrainSpike'], ['田野无人机', 'FieldDrone']] }
  ];

  World.prototype._birthSector = function () {
    if ((this._sectorBirths || 0) >= 2) return null;
    var pool = [], i;
    for (i = 0; i < SECTOR_THEMES.length; i++) if (!SECTORS[SECTOR_THEMES[i].key]) pool.push(SECTOR_THEMES[i]);
    if (!pool.length) return null;
    var th = pool[(this.rng() * pool.length) | 0];
    var k = th.key;
    SECTORS[k] = { zh: th.zh, en: th.en, pe: th.pe, phase: this.rng() * 6.28, growth: th.growth, key: k };
    SECTOR_KEYS.push(k);
    BASE_MARGIN[k] = 0.16;
    BASE_PAYOUT[k] = 0.20;
    if (!this.indPool) this.indPool = {};
    if (!this.indCap) this.indCap = {};
    this.indPool[k] = 0;
    this.indCap[k] = 0;
    var capBudget = Math.max(this._marketCap(), 5e9) * (0.02 + this.rng() * 0.02);
    var per = capBudget / th.names.length;
    var made = [];
    for (i = 0; i < th.names.length; i++) {
      var nm = th.names[i];
      var eps = Math.round((0.06 + this.rng() * 0.35) * 100);
      var pe = th.pe * (0.85 + this.rng() * 0.4);
      var price = Math.max(200, Math.round(eps * pe));
      var sh = Math.floor(Math.floor(per / price) / LOT) * LOT;
      if (sh < 1000000) sh = 1000000;
      var code = String(605000 + (this.companySeq++));
      var def = [code, nm[0], nm[1], k, sh, price, th.pe];
      var s = new Stock(def, this.stocks.length);
      s.world = this; s.dyn = true;
      s.epsTTM = eps; s.epsQ = [eps, eps, eps, eps];
      s.bookValue = Math.round(price * (1.0 + this.rng() * 1.2));
      s.cash = 0; s.margin = 0.16; s.payout = 0.20;
      this.stocks.push(s); this.byId.set(s.id, s);
      var mm = new MarketMaker(s, Math.round(price * sh * 0.08), Math.floor(sh * 0.012));
      s.mm = mm; this.mms.push(mm);
      var fl = Math.floor(sh * 0.40 / LOT) * LOT;
      s.floatShares = Math.max(LOT, fl);
      var prof0 = Math.max(1, eps * s.floatShares / 4);
      s.rev0 = prof0 / 0.16;
      s.capUnits = s.rev0;
      s.quality = 1;
      this.indPool[k] += prof0;
      this.indCap[k] += s.price * s.shares;
      made.push(s);
      this._watchNewStock(s);
    }
    CHAIN.push([th.up, k, 0.35]);
    CHAIN.push([k, th.down, 0.30]);
    this._sectorBirths = (this._sectorBirths || 0) + 1;
    this.stats.sectorBirths = this._sectorBirths;
    var nmStr = made.map(function (x) { return x.zh; }).join('、');
    this._news('重大政策：' + th.zh + '被列为重点发展方向，' + made.length + ' 家企业集中上市（' + nmStr + '）。',
      'New sector ' + th.en + ' born with ' + made.length + ' listings.', 'policy', 1, made[0].id);
    return { key: k, zh: th.zh, stocks: made };
  };

  World.prototype._maybeBirthSector = function () {
    if ((this._sectorBirths || 0) >= 2) return null;
    if (this.day < 250 || this.day % 90 !== 0) return null;
    if (this.rng() > 0.45) return null;
    return this._birthSector();
  };

  // ---------------------------------------------------------------- v101 三类事件 + 双轨频率
  var ONCE_POOL = [
    { k: 'ipo',      mech: 1, zh: '证监会宣布全面推行注册制，IPO 节奏与定价规则同步调整。', en: 'China rolls out full registration-based IPO system.' },
    { k: 'national', mech: 1, zh: '汇金公司宣布增持宽基指数成分股，首批规模 500 亿元。', en: 'State fund announces 50bn yuan purchase of index constituents.' },
    { k: 'msci',     mech: 1, zh: 'MSCI 宣布将 A 股纳入因子提升至 25%，被动资金将在两个月内分批流入。', en: 'MSCI raises A-share inclusion factor to 25%.' },
    { k: 'circuit',  mech: 1, zh: '交易所宣布恢复熔断机制：指数单日跌幅达 5% 即暂停交易 15 分钟。', en: 'Circuit breaker reinstated: 15-minute halt at -5%%.' },
    { k: 'tplus0',   mech: 0, zh: '监管研究单次 T+0 交易可行性，券商板块短线异动。', en: 'Regulator studies T+0 trading.' },
    { k: 'pension',  mech: 0, zh: '养老金入市比例上限提高至 30%，长线资金预期改善。', en: 'Pension equity cap raised to 30%.' },
    { k: 'stamp',    mech: 0, zh: '证券交易印花税下调 50%，市场情绪明显回暖。', en: 'Stamp duty on stock trades halved.' },
    { k: 'shortsell',mech: 0, zh: '转融通试点扩容，券源成本下降，做空力量增强。', en: 'Securities lending pilot expanded.' },
    { k: 'delist',   mech: 0, zh: '退市新规落地：连续 20 个交易日低于 1 元强制退市。', en: 'New delisting rule: sub-1-yuan for 20 days triggers exit.' },
    { k: 'dividend', mech: 0, zh: '监管要求分红不达标公司限制大股东减持。', en: 'Dividend shortfalls now restrict major shareholder sales.' },
    { k: 'merger',   mech: 0, zh: '并购重组审核提速，壳资源估值重估。', en: 'M&A approvals accelerated.' },
    { k: 'aiwave',   mech: 0, zh: '国家级人工智能算力网络立项，科技板块重估。', en: 'National AI compute network approved.' },
    { k: 'realestate', mech: 0, zh: '多城放松限购，地产链集体反弹。', en: 'Cities ease home-purchase limits.' },
    { k: 'ratecut',  mech: 0, zh: '央行意外降息 25bp，成长股估值抬升。', en: 'PBOC surprises with 25bp cut.' },
    { k: 'ratehike', mech: 0, zh: '美联储超预期加息，外资短线流出。', en: 'Fed hikes more than expected.' },
    { k: 'sanction', mech: 0, zh: '海外对半导体设备出口加码管制。', en: 'New export controls on chip equipment.' },
    { k: 'oilspike', mech: 0, zh: '原油单日暴涨 12%，化工链成本抬升。', en: 'Crude spikes 12% in a day.' },
    { k: 'harvest',  mech: 0, zh: '主产区遭遇极端天气，农产品价格跳涨。', en: 'Extreme weather hits harvests.' },
    { k: 'bankrun',  mech: 0, zh: '某区域银行出现挤兑传闻，监管紧急辟谣。', en: 'Rumors of a regional bank run.' },
    { k: 'cyber',    mech: 0, zh: '多家券商交易系统遭攻击，部分委托延迟。', en: 'Broker systems hit by cyberattack.' },
    { k: 'tourist',  mech: 0, zh: '免签范围扩大，出行链与消费板块回暖。', en: 'Visa-free list expanded.' },
    { k: 'pandemic', mech: 0, zh: '新型流感局部流行，医药板块异动。', en: 'Local flu outbreak lifts pharma.' }
  ];

  World.prototype._onceUsed = function (k) { if (!this.__onceMap) this.__onceMap = {}; return !!this.__onceMap[k]; };

  World.prototype._onceEvent = function () {
    var pool = [], i;
    for (i = 0; i < ONCE_POOL.length; i++) if (!this._onceUsed(ONCE_POOL[i].k)) pool.push(ONCE_POOL[i]);
    if (!pool.length) return null;
    var ev = pool[(this.rng() * pool.length) | 0];
    this.__onceMap[ev.k] = true;
    var dir = /hike|sanction|run|cyber|pandemic|shortsell|delist/.test(ev.k) ? -1 : 1;
    if (ev.mech) {
      if (ev.k === "ipo") { this.ipoProb = Math.min(0.95, (this.ipoProb || 0.3) + 0.3); this.ipoScale = "high"; }
      if (ev.k === "national") { var bud = Math.round(this._marketCap() * 0.012); var mem = this.stocks.filter(function (x) { return !x.removed; }); for (var j = 0; j < mem.length; j++) { mem[j].sentiment = Math.min(2.5, mem[j].sentiment + 0.9); this._startRun(mem[j].id, 1, 12, 0.5, { kind: "once" }); } this.pools.household += 0; }
      if (ev.k === "msci") { this._foreignInflow = (this._foreignInflow || 0) + Math.round(this._marketCap() * 0.02); }
      if (ev.k === "circuit") { this.circuitOn = true; }
    }
    this._news(ev.zh, ev.en, "policy", 1, null);
    this.logEvent({ kind: "once", zh: ev.zh, en: ev.en, dir: dir, mech: !!ev.mech });
    return ev;
  };

  World.prototype._cycleStart = function () {
    var ks = SECTOR_KEYS.slice(), k = ks[(this.rng() * ks.length) | 0];
    var good = this.rng() < 0.5, days = 20 + ((this.rng() * 40) | 0);
    if (!this.evCycles) this.evCycles = {};
    this.evCycles[k] = { left: days, dir: good ? 1 : -1, mag: 0.10 + this.rng() * 0.18 };
    var d = SECTORS[k];
    this._news((good ? "行业景气回升：" : "行业景气走弱：") + d.zh + (good ? "订单与开工率同步改善，机构上调全年盈利预测。" : "订单能见度下降，同业开始降价抢单。"),
      (good ? "Sector recovery: " : "Sector slowdown: ") + d.en, "sector", 1, null);
    return k;
  };

  World.prototype._cycleTick = function () {
    if (!this.evCycles) return;
    var self = this;
    Object.keys(this.evCycles).forEach(function (k) {
      var c = self.evCycles[k];
      if (!c || c.left <= 0) { delete self.evCycles[k]; return; }
      c.left--;
      var drift = c.dir * c.mag * 0.06;
      for (var i = 0; i < self.stocks.length; i++) {
        var s = self.stocks[i];
        if (s.removed || s.sector !== k) continue;
        s.sentiment = Math.max(-2.5, Math.min(2.5, s.sentiment + drift));
      }
    });
  };

  World.prototype._maybeEvents = function () {
    var out = null;
    if (this.day % 30 === 0 && this.rng() < 0.30) {
      if (this.rng() < 0.6) { try { this._richEvents(); out = "spike"; } catch (e) { this.__evErr = e && e.message; } }
      else { this._cycleStart(); out = "cycle"; }
    }
    if (this.day % 90 === 0 && this.rng() < 0.30) {
      try { this._onceEvent(); out = (out || "") + "+once"; } catch (e) { this.__evErr = e && e.message; }
    }
    return out;
  };

  World.prototype._npcReadNews = function () {
    if (!this.news || !this.news.length) return;
    var picks = [], i, n;
    for (i = this.news.length - 1; i >= 0 && picks.length < 6; i--) {
      var it = this.news[i];
      if (it && it.tier === 1 && (it.tick || 0) > this.tick - 24 * 3) picks.push(it);
    }
    if (!picks.length) return;
    for (n = 0; n < 40; n++) {
      var npc = this.npcs[(this.rng() * this.npcs.length) | 0];
      if (!npc || npc.dead) continue;
      var w = npc.archKey === "value" ? 0.6 : npc.archKey === "growth" ? 0.5 : npc.archKey === "momentum" ? 0.3 :
              npc.archKey === "panic" ? 1.1 : npc.archKey === "quant" ? 0.3 : npc.archKey === "arb" ? 0.05 : 0.2;
      if (this.rng() > w) continue;
      var nx = picks[(this.rng() * picks.length) | 0];
      if (!nx || !nx.stockId) continue;
      var st = this.byId.get(nx.stockId);
      if (!st || st.removed) continue;
      var sgn = nx.kind === "bad" ? -1 : 1;
      if (npc.archKey === "panic") sgn *= 1.4;
      npc.beliefs[st.id] = Math.max(0.2, Math.min(3.2, (npc.beliefs[st.id] || 1) * (1 + sgn * 0.03 * w)));
    }
  };

  // ------------------------------------------------------------------ v102 玩家事件
  World.prototype._playerDayRoll = function () {
    var pe = this.playerExt; if (!pe) return;
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      if (!s._pflowDay) continue;
      var arr = pe.flow[s.id] || (pe.flow[s.id] = []);
      arr.push(s._pflowDay);
      while (arr.length > 5) arr.shift();
      s._pflowDay = 0;
    }
  };

  World.prototype._playerManipCheck = function () {
    var pe = this.playerExt; if (!pe) return null;
    if (this.day - pe.lastManipDay < 120) return null;          // 全局冷却：120 个交易日最多 1 次
    var best = null;
    for (var id in pe.flow) {
      var s = this.byId.get(id) || this.byId.get(+id); if (!s || s.removed) continue;
      var arr = pe.flow[id]; if (!arr || arr.length < 3) continue;
      var posDays = 0, net = 0;
      for (var i = 0; i < arr.length; i++) { net += arr[i]; if (arr[i] > 0) posDays++; }
      if (posDays < 3 || net <= 0) continue;
      var cap = s.price * (s.floatShares || s.shares);
      if (cap <= 0) continue;
      var ratio = net / cap;
      if (ratio < 0.08) continue;
      var h = s.history || [];
      if (h.length < 6) continue;
      var px5 = h[h.length - 6].c || 0;
      if (px5 <= 0) continue;
      var chg5 = s.price / px5 - 1;
      if (chg5 < 0.25) continue;
      if (!best || ratio > best.ratio) best = { s: s, ratio: ratio, chg5: chg5, net: net };
    }
    if (!best) return null;

    var s = best.s, p = this.player;
    var qty = p.pos(s);
    var px5b = s.history[s.history.length - 6].c || s.price;
    // 还持仓按浮盈算；已经跑掉（拉高出货）按买入额的一小部分估算获利，避免"拉完就跑"免罚
    var profit = qty > 0 ? Math.round(qty * (s.price - px5b)) : Math.round(best.net * 0.15);
    // 罚款刻意温和：浮盈一半、封顶净资产 10%、单次不超过 5000 万元
    var fine = Math.min(Math.round(profit * 0.5), Math.round(p.equity() * 0.1), 5000000000);
    if (fine < 0) fine = 0;
    var paid = Math.min(fine, Math.max(0, p.cash));
    p.cash -= paid;
    this.pools.broker += paid;
    if (this.flows) this.flows.fine = (this.flows.fine || 0) + paid;

    s.sentiment = clamp((s.sentiment || 0) - 0.5, -2.5, 2.5);
    s.eventMul = clamp((s.eventMul || 1) * 0.92, 0.55, 1.8);
    this._startRun(s.id, -1, 5, 0.35, { kind: 'manip' });

    pe.lastManipDay = this.day;
    pe.manipCd = this.day + 30;
    var nm = p.name || '你';
    this._news('监管关注：' + s.zh + '近期涨势异常，市场传闻有资金集中拉抬（占流通盘 ' +
      (best.ratio * 100).toFixed(1) + '%，5 日涨幅 ' + (best.chg5 * 100).toFixed(0) + '%）。相关账户被要求说明交易情况，罚没 ' +
      I2Y_(paid) + '。',
      'Regulator flags unusual rally in ' + s.en + ' (' + (best.ratio * 100).toFixed(1) +
      '% of float in 5 days, +' + (best.chg5 * 100).toFixed(0) + '%); account fined.', 'policy', 1, s.id);
    this.logEvent({ kind: 'manip', zh: '你被认定为拉抬 ' + s.zh + '，罚没 ' + I2Y_(paid), en: 'Manipulation fine on ' + s.en, dir: -1, stockId: s.id, mine: true });
    return { stockId: s.id, fine: paid, ratio: best.ratio, chg5: best.chg5 };
  };

  function I2Y_(cents) {
    var y = Math.round(cents / 1e6);
    return y >= 10000 ? (y / 10000).toFixed(2) + ' 亿元' : y + ' 万元';
  }

  World.prototype._playerMilestones = function () {
    var pe = this.playerExt, p = this.player;
    if (!pe || !p) return null;
    var eq = p.equity();
    if (eq > (pe.peak || 0)) pe.peak = eq;
    var list = [
      ['first1', '起步：净值突破 1,000 万', eq >= 1000000000],
      ['y1', '第一个亿：净值突破 1 亿', eq >= 10000000000],
      ['y10', '十亿俱乐部', eq >= 100000000000],
      ['y100', '百亿身家', eq >= 1000000000000],
      ['co100', '你的公司市值破百亿', !!(this.co && (this.byId.get(this.co.stockId) || {}).price && this.byId.get(this.co.stockId).price * this.byId.get(this.co.stockId).shares >= 100000000000)],
      ['staff1w', '公司员工破万人', !!(this.co && this.co.staff >= 10000)],
      ['streak8', '连续 8 个季度盈利', !!(this.co && this.co._winStreak >= 8)],
      ['ctrl3', '同一行业控股 3 家', !!(this.co && (function (c) {
        var m = {}; (c.acq || []).forEach(function (a) {
          var t = c.world ? c.world.byId.get(a.stockId) : null;
          if (t) m[t.sector] = (m[t.sector] || 0) + 1;
        });
        for (var k in m) if (m[k] >= 3) return true; return false;
      })(this.co))],
      ['bank3', '你的银行进入存款前三', !!(this.bank && this.bank.ownerType === 'player' && (function (bs, me) {
        var arr = bs.slice().sort(function (x, y) { return (y.totalDeposits || 0) - (x.totalDeposits || 0); });
        return arr.indexOf(me) >= 0 && arr.indexOf(me) < 3;
      })(this.banks || [], this.bank))],
      ['fund2x', '你的基金净值翻倍', !!(this.fund && this.fund.nav >= 2)],
      ['top10', '全市场排名进入前 10', this.playerRank > 0 && this.playerRank <= 10]
    ];
    var fired = null;
    for (var i = 0; i < list.length; i++) {
      var k = list[i][0];
      if (pe.msDone[k] || !list[i][2]) continue;
      pe.msDone[k] = this.day;
      fired = fired || [];
      fired.push(k);
      this._news('里程碑：' + list[i][1] + '。', 'Milestone: ' + list[i][1] + '.', 'company', 2, null);
      this.logEvent({ kind: 'milestone', zh: list[i][1], en: list[i][1], dir: 1, mine: true });
    }
    return fired;
  };


  // ---------------------------------------------------------------- v103 名人判定 / 负面里程碑 / 二次违规升级
  World.prototype._playerIsFamous = function () {
    var p = this.player; if (!p) return false;
    if (this.co) return true;                                   // 有自己的上市公司
    if (this.fund && this.fund.state && this.fund.state !== 'closed') return true;   // 基金经理
    if (this.banks) {
      for (var i = 0; i < this.banks.length; i++) if (this.banks[i].ownerType === 'player') return true;  // 开银行的
    }
    var arr = (this.boards && this.boards.wealth) || [];
    var cut = Math.max(1, Math.ceil(this.npcs.length * 0.01));
    for (var j = 0; j < Math.min(arr.length, cut); j++) {
      if (arr[j] && arr[j].agent && arr[j].agent === p) return true;            // 财富榜前 1%
    }
    return false;
  };

  World.prototype._playerNegMilestones = function () {
    var pe = this.playerExt, p = this.player, self = this;
    if (!pe || !p) return;
    pe.negDone = pe.negDone || {};
    var eq = p.equity();
    if (!(pe.peak > 0) || eq > pe.peak) pe.peak = eq;
    var drop = pe.peak > 0 ? 1 - eq / pe.peak : 0;
    var famous = this._playerIsFamous();
    function fire(key, tier, zh, en) {
      if (pe.negDone[key]) return;
      pe.negDone[key] = self.day;
      if (!famous) return;                                        // 默默无名：什么都不发
      self._news(zh, en, 'company', tier, null);
      self.logEvent({ kind: 'milestone', zh: zh, en: en, day: self.day, mine: true, neg: true });
    }
    if (p.marginCalls >= 1) fire('bk1', 2,
      '知名投资者「' + (p.name || '你') + '」账户被强制平仓，杠杆头寸清零。',
      'Margin call: ' + (p.name || 'You') + '\'s leveraged book was liquidated.');
    if (drop >= 0.5) fire('drop50', 2,
      '「' + (p.name || '你') + '」净值自高点回撤逾 50%，市场关注其后续动作。',
      (p.name || 'You') + ' is down more than 50% from peak.');
    if (drop >= 0.9) fire('drop90', 1,
      '「' + (p.name || '你') + '」净值蒸发九成，已成市场话题。',
      (p.name || 'You') + ' has lost 90% from peak.');
  };

  // 同一账户二次违规：升级为立案调查
  World.prototype._playerManipEscalate = function (res) {
    var pe = this.playerExt, p = this.player, s = res && res.stock;
    if (!pe || !s) return null;
    pe.manipCount = (pe.manipCount || 0) + 1;
    if (pe.manipCount < 2) return null;
    var extra = Math.min(Math.round(res.fine * 0.5), Math.max(0, p.cash));
    if (extra > 0) { p.cash -= extra; this.pools.broker += extra; if (this.flows) this.flows.fine += extra; }
    s.sentiment = Math.max(-2.5, (s.sentiment || 0) - 0.8);
    s.eventMul = Math.max(0.55, (s.eventMul || 1) * 0.85);
    this._startRun(s.id, -1, 10, 0.4, { kind: 'manip' });
    this._news('监管升级：对「' + s.zh + '」股价异动正式立案，涉嫌操纵市场，相关账户被限制交易并追加罚没 ' +
      (extra / 1e6).toFixed(1) + ' 万元。',
      'Formal market-manipulation probe opened on "' + s.en + '"; additional penalty imposed.',
      'policy', 1, s.id);
    this.logEvent({ kind: 'manip', zh: '对「' + s.zh + '」正式立案，认定涉嫌操纵市场。', en: 'Formal manipulation probe on ' + s.en + '.', day: this.day, mine: true });
    return { ok: true, extra: extra, count: pe.manipCount };
  };

  root.StockSim = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);





