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

  World.prototype._setBoard = function (s, board, rename, keepId) {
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
  Stock.prototype.tradeGate = function (agent) {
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
    this.marginMax = 50;    // 做市商有授信额度，现金被买光也还能挂买单
    this.baseCash = cash;
    this.maxLong = 0.04;    // 做多库存上限（4% 股本），吃满了就不再挂买单
  }
  MarketMaker.prototype.quote = function (world) {
    var s = this.stock;
    this.world = world;
    s.book.removeAgent(this);
    this.orders = [];
    var fair = s.fairValue();
    if (fair <= 0) return;
    var px = s.price || fair;

    // 参考价向公允价值缓慢收敛：每天最多走 3.5%
    var ref = px + (fair - px) * 0.06;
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
    var pe = this.sectorDef.pe;
    var val = this.world ? this.world.valuation : 1;
    var v = this.epsTTM * pe * val * this.eventMul * (1 + this.sentiment * 0.25);
    return Math.max(1, Math.round(v));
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
      b = stock.fairValue() * Math.exp(randn(this.world.rng) * this.arch.noise);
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
        this.beliefs[x.id] = x.fairValue() * Math.exp(randn(world.rng) * this.arch.noise);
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
      var avail = have;
      if (this.canShort) avail = have + Math.floor(s.shares * this.maxShort / LOT) * LOT;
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
    this.canShort = false;
  }
  Player.prototype.equity = NPC.prototype.equity;
  Player.prototype.pos = NPC.prototype.pos;
  MarketMaker.prototype.pos = NPC.prototype.pos;
  MarketMaker.prototype.equity = NPC.prototype.equity;

  // ---------------------------------------------------------------- world
  function World(opts) {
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
    this.moneySupply = 0;
    this.targetM = 0;
    this.flows = { inflow: 0, dividend: 0, fee: 0 };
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

    // 做市商
    for (i = 0; i < this.stocks.length; i++) {
      s = this.stocks[i];
      var cap = s.price * s.shares;
      var mm = new MarketMaker(s, Math.round(cap * 0.08), Math.floor(s.shares * 0.012));
      s.mm = mm;
      this.mms.push(mm);
    }

    // 玩家
    this.player = new Player(this, opts.playerCash || 500000000); // 500万元

    // NPC 人群
    var archPlan = [];
    function pushMany(key, n) { for (var j = 0; j < n; j++) archPlan.push(key); }
    pushMany('value', Math.round(this.population * 0.20));
    pushMany('growth', Math.round(this.population * 0.14));
    pushMany('momentum', Math.round(this.population * 0.12));
    pushMany('contrarian', Math.round(this.population * 0.10));
    pushMany('noise', Math.round(this.population * 0.26));
    pushMany('day', Math.round(this.population * 0.10));
    pushMany('index', Math.round(this.population * 0.04));
    pushMany('founder', Math.round(this.population * 0.02));
    pushMany('whale', Math.round(this.population * 0.02));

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

    // 28 定律：少数人握有大部分资金（20% 的人占约 80% 的散户资金）。
    // 做法是给每个人一个帕累托权重（α≈1.16 正好让前 20% 占到 80%），
    // 再乘上原型加成（大股东/游资/指数基金天然更有钱），最后整体归一化，
    // 保持"散户资金总额"不变——否则开盘定标 k0 会跟着漂。
    (function (w) {
      var ALPHA = 1.16, i, total = 0, idx = [], ws = [];
      var ARCH_MULT = { founder: 5.0, whale: 6.0, index: 3.0, momentum: 1.6, day: 1.2 };
      for (i = 0; i < w.npcs.length; i++) {
        var u = Math.max(1e-6, Math.min(1 - 1e-6, w.rng()));
        var pw = Math.pow(1 - u, -1 / ALPHA);
        pw = Math.min(pw, 60);
        pw *= (ARCH_MULT[w.npcs[i].archKey] || 1);
        ws.push(pw);
        idx.push(i);
        total += w.npcs[i].cash;
      }
      idx.sort(function (a, b) { return ws[b] - ws[a]; });   // 权重从大到小
      var topN = Math.max(1, Math.round(w.npcs.length * 0.2));
      var sumTop = 0, sumRest = 0;
      for (i = 0; i < idx.length; i++) {
        if (i < topN) sumTop += ws[idx[i]]; else sumRest += ws[idx[i]];
      }
      if (total > 0 && sumTop > 0 && sumRest > 0) {
        for (i = 0; i < idx.length; i++) {
          var n = w.npcs[idx[i]];
          var share = i < topN ? (ws[idx[i]] / sumTop) * 0.8 : (ws[idx[i]] / sumRest) * 0.2;
          n.cash = Math.max(200000, Math.round(total * share));
          n.baseCash = n.cash;
          delete n._w28;
        }
      }
    })(this);

    // 开盘定标：让"总市值 / 货币总量"从第一天就落在均衡区间（约 0.25），
    // 否则初始持仓分布与目标仓位差得太远，预热期会先来一波 -40% 的无理由崩盘。
    var capSum0 = 0, cash0 = 0;
    for (i = 0; i < this.stocks.length; i++) capSum0 += this.stocks[i].price * this.stocks[i].shares;
    for (i = 0; i < this.npcs.length; i++) cash0 += this.npcs[i].cash;
    var k0 = capSum0 > 0 ? (0.34 * cash0) / capSum0 : 1;
    if (k0 > 0 && isFinite(k0)) {
      for (i = 0; i < this.stocks.length; i++) {
        var st = this.stocks[i];
        st.price = Math.max(1, Math.round(st.price * k0));
        st.prevClose = st.price;
        st.epsTTM *= k0;
        st.bookValue *= k0;
        st.cash *= k0;
        for (var q = 0; q < st.epsQ.length; q++) st.epsQ[q] *= k0;
      }
    }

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
    this.pools.household = Math.round(capSum * 1.25);
    this.pools.gov = Math.round(capSum * 0.10);
    this.pools.foreign = Math.round(capSum * 0.08);
    this.pools.broker = Math.round(capSum * 0.04);

    this.indexBase = this._floatCap();
    this.moneySupply = this._totalMoney();
    this.targetM = this.moneySupply;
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
    // 预热期间价格会漂，把指数基点重新锚到 3000，玩家从"3000 点"开始看
    this.indexBase = Math.max(1, this._floatCap());
    this.indexHistory = [3000];
    this.stats.index = 3000;
    this.stats.indexPrev = 3000;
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
  };

  World.prototype._distributeShares = function () {
    var rng = this.rng;
    var founders = [], indexers = [];
    for (var f = 0; f < this.npcs.length; f++) {
      if (this.npcs[f].archKey === 'founder') founders.push(this.npcs[f]);
      else if (this.npcs[f].archKey === 'index') indexers.push(this.npcs[f]);
    }
    var fi = 0;

    for (var k = 0; k < this.stocks.length; k++) {
      var s = this.stocks[k];
      var left = s.shares;

      // 大股东：每只股票 1~2 名创始人合计持有 10%~25%
      var nF = 1 + (rng() < 0.45 ? 1 : 0);
      var stake = 0.10 + rng() * 0.15;
      for (var a = 0; a < nF; a++) {
        if (!founders.length) break;
        var fo = founders[(fi++) % founders.length];
        var qf = Math.floor(s.shares * stake / nF);
        if (qf <= 0) continue;
        this._give(fo, s, qf);
        left -= qf;
      }

      // 指数基金：15 家各持 0.2%
      for (var b = 0; b < 15 && indexers.length; b++) {
        var ix = indexers[Math.floor(rng() * indexers.length)];
        var qi = Math.floor(s.shares * 0.002);
        if (qi <= 0) continue;
        this._give(ix, s, qi);
        left -= qi;
      }

      // 其余散给 150~350 个随机持有人，权重幂律
      var holders = [];
      var seen = new Set();
      var n = 150 + Math.floor(rng() * 200);
      for (var i = 0; i < n && holders.length < n; i++) {
        var npc = this.npcs[Math.floor(rng() * this.npcs.length)];
        if (seen.has(npc.id)) continue;
        seen.add(npc.id);
        holders.push(npc);
      }
      var w = [], sum = 0;
      for (i = 0; i < holders.length; i++) {
        var x = Math.pow(rng(), 2.4) + 0.002;
        w.push(x); sum += x;
      }
      for (i = 0; i < holders.length && left > 0; i++) {
        var q = i === holders.length - 1 ? left : Math.floor((w[i] / sum) * left);
        if (q <= 0) continue;
        this._give(holders[i], s, q);
        left -= q;
      }
      if (left > 0) this._give(holders[0], s, left);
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
    m += this.pools.household + this.pools.gov + this.pools.foreign + this.pools.broker;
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
    var ratio = (M / this.moneyBase) / (E / this.epsBase);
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
    if (o.stock.minEquity > 0 && o.agent && o.agent.equity) {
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
    var takerAgent = taker.agent;
    var makerAgent = maker ? maker.agent : null;
    if (!takerAgent || !makerAgent) return 0;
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
        var usedToday = stock.shortDay || 0;
        var room = Math.max(0, Math.min(perAgent, totalCap - usedToday));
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
    this.pools.gov += stamp;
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
    stock.volume = stock.dayVolume;
    stock.turnover = stock.dayTurnover;
    // 方向性流入的衰减累计：做市商据此偏移报价，这是价格"被别人买上去"的通道
    stock.flow = stock.flow * 0.88 + (taker.side === 'buy' ? qty : -qty) / stock.shares * 0.12;

    stock.trades.push({ t: this.tick, price: price, qty: qty, side: taker.side });
    if (stock.trades.length > 60) stock.trades.shift();

    if (takerAgent.isPlayer) this.player.trades.push({ t: this.tick, stock: stock, side: taker.side, price: price, qty: qty });
    if (makerAgent.isPlayer) this.player.trades.push({ t: this.tick, stock: stock, side: maker.side, price: price, qty: qty });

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

  World.prototype.step = function () {
    var i, n;
    if (this.phase === 0) this._openDay();
    this.tick++;

    // 做市商每 40 分钟按盘中最新价重挂一次盘口
    if (this.phase > 0 && this.phase % 4 === 0) {
      for (i = 0; i < this.mms.length; i++) this.mms[i].quote(this);
      // 券源额度每 4 格恢复一次（相当于每小时补充一次可卖额度）。
      // 如果整天只给一次额度，上午用完下午就完全没有卖盘，买单全部失败。
      for (i = 0; i < this.stocks.length; i++) this.stocks[i].shortDay = 0;
    }

    // NPC 行动：开盘时已经抽签决定"今天谁进场"，并按仓位均分到 24 格。
    // 每格只处理自己这一批，单帧成本被摊平，不会所有人在同一刻一起算。
    var bucket = (this.actorBuckets && this.actorBuckets[this.phase]) || null;
    if (bucket) {
      for (i = 0; i < bucket.length; i++) {
        n = bucket[i];
        if (n.dead) continue;
        if (n.archKey === 'index' || n.archKey === 'founder') n.actPassive(this);
        else n.act(this, true);          // true = 已在开盘时抽到签，不再掷骰子
      }
    }

    // 基金（AI 经理）在盘中也会下单
    for (i = 0; i < this.funds.length; i++) {
      var ff = this.funds[i];
      if (ff.ai) ff.aiAct(this);
    }

    // 分时：每格记一个最新价，用来画当日走势
    for (i = 0; i < this.stocks.length; i++) {
      var si = this.stocks[i];
      if (!si.removed) si.intraday.push(si.price);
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

  World.prototype._openDay = function () {
    var i, n0, n1, i0;
    this.day++;
    this.date = nextBizDay(this.date);
    this.flows = { inflow: 0, dividend: 0, fee: 0, salary: 0 };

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

    // 1) 货币增速 4.5%：把 M 拉回这条目标曲线上——少了就补（居民新增储蓄），
    //    多了就抽（企业缴税/分红回流）。只补不抽的话，企业留存利润会让 M
    //    越滚越大，钱变松、股价单边上涨。新增的钱大部分直接进投资者手里
    //    （他们会拿去买股票），小部分进储蓄池用于新人入市、分红垫付和发工资。
    this.targetM = Math.round(this.targetM * DAILY_GROWTH);
    var M = this._totalMoney();
    if (this.targetM > M) {
      var add = Math.round(this.targetM - M);
      var toPool = Math.round(add * 0.15);
      this.pools.household += toPool;
      var rest = add - toPool, totW = 0;
      for (i0 = 0; i0 < this.npcs.length; i0++) {
        n0 = this.npcs[i0];
        if (n0.dead) continue;
        totW += Math.max(0, n0.cash) + 1000;
      }
      if (totW > 0) {
        for (i0 = 0; i0 < this.npcs.length; i0++) {
          n1 = this.npcs[i0];
          if (n1.dead) continue;
          n1.cash += Math.round((rest * (Math.max(0, n1.cash) + 1000)) / totW);
        }
      } else {
        this.pools.household += rest;
      }
      this.flows.inflow += add;
    } else if (M > this.targetM) {
      // 抽水：先抽公司账上的留存现金（相当于分红/缴税），不够再从居民储蓄池抽
      var over = Math.round(M - this.targetM);
      var take = 0;
      for (i = 0; i < this.stocks.length && take < over; i++) {
        var sc = this.stocks[i];
        if (!sc || sc.removed) continue;
        var room2 = Math.floor(sc.cash * 0.08);
        if (room2 <= 0) continue;
        var d2 = Math.min(room2, over - take);
        sc.cash -= d2;
        take += d2;
      }
      if (take < over) {
        var d3 = Math.min(this.pools.household, over - take);
        this.pools.household -= d3;
        take += d3;
      }
      if (take > 0) this.flows.fee += take;
    }

    // 2) 宏观 + 个股事件
    this._macroStep();
    this._stockEvents();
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
      this._paySalaries();
      this._monthlyDca();
      this._monthlyCorporate();
      this._companyMonthly();
      if (this.day % 250 === 0) this._companyAnnual();
    }
  };

  // ------------------------------------------------------------------
  // 每月一次的资本市场动作：新股上市（IPO）与不符合条件的公司退市
  // ------------------------------------------------------------------
  World.prototype._monthlyCorporate = function () {
    if (this.ipoOn && this.rng() < this.ipoProb) {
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
      var up = rankOrder[want] > rankOrder[s.board];
      var edge = up ? BOARD_CAP[s.board] : BOARD_CAP[want];
      // 升板要求超过门槛 10%，降板要求跌破门槛 10%
      if (up ? cap < edge * 1.10 : cap > edge * 0.90) continue;
      var fromZh = s.boardDef ? s.boardDef.zh : '', fromEn = s.boardDef ? s.boardDef.en : '';
      this._setBoard(s, want, true, true);
      this._news('「' + s.zh + '」市值 ' + (cap / 1e6).toFixed(0) + ' 万元，从' + fromZh + '转入' + s.boardDef.zh + '（代码 ' + s.code + '）。',
        '"' + s.en + '" moved from ' + fromEn + ' to ' + s.boardDef.en + ' (' + s.code + ').', 'board', 2, s.id);
    }
  };

  // 新股：用行业模板生成一只新票，公开发行一部分股份，钱进公司、股份进投资者手里
  // 新上市的票要让一部分 NPC 真正"看到"它，否则没人交易、价格永远不动
  World.prototype._watchNewStock = function (s) {
    var n = this.npcs.length;
    var count = Math.max(30, Math.floor(n * 0.22));
    for (var k = 0; k < count; k++) {
      var npc = this.npcs[Math.floor(this.rng() * n)];
      if (!npc || npc.dead || npc.archKey === 'founder') continue;
      if (npc.watch.indexOf(s) >= 0) continue;
      if (npc.watch.length >= 26) npc.watch[Math.floor(this.rng() * npc.watch.length)] = s;
      else npc.watch.push(s);
    }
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
    var def = [code, baseName.zh, baseName.en, sd.key, shares, price, sd.pe];
    var s = new Stock(def, this.stocks.length);
    s.world = this;
    s.dyn = true;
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
    for (var i = this.stocks.length - 1; i >= 0; i--) {
      var s = this.stocks[i];
      if (!s || s.removed || s.co) continue;    // 玩家控股的公司不摘牌
      if (this.stocks.length <= 30) break;      // 市场太薄就一律不摘
      var cap = s.price * s.shares;
      var bad = s.board === 'main' && (cap < 500000000 || s.price < 20);
      if (!bad) { s._badDays = 0; continue; }
      s._badDays = (s._badDays || 0) + 1;
      if (s._badDays < 60) continue;
      this._delist(s, i);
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
    if (mi >= 0) this.mms.splice(mi, 1);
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

  World.prototype._paySalaries = function () {
    var i, total = 0, want = [];
    for (i = 0; i < this.npcs.length; i++) {
      var n = this.npcs[i];
      if (n.dead) { want.push(0); continue; }
      var amt = Math.round((SALARY_MIN + this.rng() * (SALARY_MAX - SALARY_MIN)) / 100) * 100;
      want.push(amt);
      total += amt;
    }
    if (total <= 0) return;
    var pool = this.pools.household;
    var scale = pool >= total ? 1 : Math.max(0, pool / total);
    if (scale <= 0) return;
    var paid = 0;
    for (i = 0; i < this.npcs.length; i++) {
      if (!want[i]) continue;
      var give = Math.round(want[i] * scale);
      if (give <= 0) continue;
      this.npcs[i].cash += give;
      paid += give;
    }
    this.pools.household -= paid;
    this.flows.salary += paid;
    this._news(
      '本月工资到账，投资者合计获得 ' + (paid / 1000000).toFixed(0) + ' 万元现金。',
      'Monthly salaries paid out: ' + (paid / 100 / 1e6).toFixed(1) + 'M yuan to investors.',
      'salary', 3
    );
  };

  World.prototype._closeDay = function () {
    if (this.day % 62 === 0) this._quarterly();
    this._acqStep();
    this._coOrdersStep();
    this._settleDay();
    this._checkSolvency();
    this._checkDelist();
    this._fundStepAll();
    this._sharkTick();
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
      var tier = roll < 0.07 ? 1 : (roll < 0.47 ? 2 : 3);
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
  World.prototype._quarterly = function () {
    var q = Math.floor(this.day / 62);
    for (var i = 0; i < this.stocks.length; i++) {
      var s = this.stocks[i];
      var sd = s.sectorDef;
      var cycle = 1 + 0.18 * Math.sin(2 * Math.PI * (q / 8 + sd.phase));
      var qGrowth = Math.pow(1 + sd.growth, 0.25);
      var pay = 0;
      if (s.co) {
        // 玩家控股的公司：利润由经营系统算出（研发/员工/部门/订单/子公司）
        var cp = s.co.quarter(this.rng);
        if (cp > 0) {
          pay = Math.min(cp, Math.max(0, this.pools.household));
          this.pools.household -= pay;
          s.cash += pay;
        } else if (cp < 0) {
          var loss = Math.min(-cp, Math.max(0, s.cash));
          s.cash -= loss;
          this.pools.household += loss;
        }
      } else {
        var prof0 = s.epsTTM * s.shares;
        var profit = prof0 / 4 * qGrowth * cycle * s.eventMul * (0.9 + this.rng() * 0.2);
        if (profit < 0) profit = profit * 0.3;

        // 利润来自居民消费支出（闭环）
        pay = Math.min(profit, Math.max(0, this.pools.household));
        this.pools.household -= pay;
        s.cash += pay;
      }

      // 分红：普通公司 60%，玩家公司 30%（留更多钱做经营）
      var div = Math.round(pay * (s.co ? (s.co.divPayout || 0.3) : (this.divBase || 0.6)));
      var perShare = s.shares > 0 ? div / s.shares : 0;
      s.divPerShare = perShare;
      if (div > 0 && s.cash >= div) {
        s.cash -= div;
        this._payDividend(s, perShare, div);
        this.flows.dividend += div;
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
      if (!this.finReports) this.finReports = [];
      this.finReports.push({
        stockId: s.id, day: this.day, period: isYear ? 'Y' : 'Q',
        profit: Math.round(profit), eps: epsQ, yoy: yoy,
        zh: s.zh, en: s.en
      });
      if (this.finReports.length > 900) this.finReports.shift();
      if (isYear) { s.profitY = profit; }

      if (this.rng() < 0.10) {
        var up = this.rng() < 0.5;
        this._news(
          s.zh + '发布' + (isYear ? '年报' : '季报') + '，净利润' + (up ? '超预期' : '不及预期') + '。',
          s.en + ' reports ' + (isYear ? 'annual' : 'quarterly') + ' results, ' + (up ? 'beating' : 'missing') + ' estimates.',
          up ? 'good' : 'bad', up ? 1 : 1, s.id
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

  World.prototype._settleDay = function () {
    var i, s;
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
    var keys = ['value', 'growth', 'momentum', 'contrarian', 'noise', 'day', 'index'];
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
      if (s && !s.removed && pos.qty >= s.shares * 0.51) c++;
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
      if (n.nameCulture === 'zh') {
        var s = ZH_SURNAME[Math.floor(this.rng() * ZH_SURNAME.length)];
        var g = ZH_GIVEN[Math.floor(this.rng() * ZH_GIVEN.length)];
        name = s + g;
      } else {
        var f = EN_FIRST[Math.floor(this.rng() * EN_FIRST.length)];
        var l = EN_LAST[Math.floor(this.rng() * EN_LAST.length)];
        name = f + ' ' + l;
      }
      guard++;
    } while (this.nameSet.has(name) && guard < 200);
    this.nameSet.add(name);
    n.name = name;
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
      // 开盘时记下本板块当日基准市值
      if (idx.day !== this.day) { idx.day = this.day; idx.openCap = caps[k]; }
      idx.value = total > 0 ? this.stats.index * caps[k] / total : 0;
      idx.share = total > 0 ? caps[k] / total : 0;
      idx.chg = idx.openCap > 0 ? caps[k] / idx.openCap - 1 : 0;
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
    if (!lite) this.stats.moneySupply = this._totalMoney();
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

  // ------ player orders
  World.prototype.playerOrder = function (stockId, side, priceCents, qty, type) {
    var s = this.byId.get(stockId);
    if (!s || qty <= 0) return null;
    var p = this.player;
    if (s.tradeGate(p)) return { gated: true, why: 'gate', need: s.minEquity };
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
      if (have <= 0) return null;
      if (qty >= have) qty = have;          // 全仓卖出：允许零股
      else {
        qty = Math.floor(qty / LOT) * LOT;
        if (qty < LOT) return null;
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
      if (pct >= 0.51) out.push({ stock: s, qty: p.qty, pct: pct, value: p.qty * s.price });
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
        this._news('「' + f.name + '」净值跌破 100 万元清盘线，开始强制平仓。',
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
      f.units = units;
      f.nav = 1;
      if (mgr) mgr.fundOf = f;
      this.funds.push(f);
      this._news('机构「' + f.name + '」成立，募集 ' + (raised / 1e6).toFixed(0) + ' 万元。',
        'Institutional fund "' + f.name + '" launched with ' + (raised / 1e8).toFixed(1) + 'M yuan.', 'fund');
    }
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
        this._news('「' + f.name + '」净值跌破 100 万元清盘线，开始强制平仓。',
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
    return (base + eng + this.depts.rd * 0.10 + this.depts.sales * 0.04) * this.deptBoost('rd');
  };
  Company.prototype.quality = function () { return this.productPower(); };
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
    for (var i = 0; i < this.subs.length; i++) v += this.subs[i].profitQ;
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
    var base = this.capital * 0.26;                       // 每季度基础营收 ≈ 资本的 26%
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
    cost += this.divisions.length * 40000000;             // 每个部门运转 40 万/季
    cost += this.subUpkeepQ();
    cost += this.capital * 0.005;                         // 固定成本
    cost += this.interestQ();                             // 贷款利息

    // 部门预算：每季把预算额度记进部门账上（结余），实际花掉的部分才真的从公司现金流出
    var stk = this.world.byId.get(this.stockId);
    for (var di = 0; di < this.divisions.length; di++) {
      var dv = this.divisions[di];
      dv.cash = (dv.cash || 0) + Math.max(0, dv.budget || 0);
      var spend = stk ? Math.min(dv.cash, Math.max(0, stk.cash), Math.round(dv.cash * 0.7)) : 0;
      if (spend > 0) {
        dv.cash -= spend;
        stk.cash -= spend;
        this.world.pools.household += spend;   // 花给外部供应商与员工，M 守恒
        cost += spend;
      }
      var t = DEPT_TYPES[dv.key];
      if (t && t.quality) this.rnd += Math.round(spend * 0.5 * t.quality);
      if (t && t.sales) rev *= 1 + (dv.cash + spend) / Math.max(1, this.capital) * (t.sales * 6);
      if (t && t.prod) rev *= 1 + (dv.cash + spend) / Math.max(1, this.capital) * (t.prod * 4);
    }

    rev *= this.deptBoost('corp');                        // CEO 决定整体经营效率

    var gross = Math.round(rev * 0.15 - cost);            // 税前利润

    // 所得税
    var rate = TAX_RATE;
    if (this.taxPlan) rate = 0.15;                        // 合法筹划：15%
    if (this.taxEvade) rate = 0.05;                       // 逃税：只交 5%
    var tax = gross > 0 ? Math.round(gross * rate) : 0;
    var planFee = this.taxPlan ? Math.round(rev * 0.004) : 0;
    var profit = gross - tax - planFee;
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

  World.prototype.foundCompany = function (opts) {
    opts = opts || {};
    if (this.co) return { ok: false, why: 'exists' };
    if (this.player.equity() < COMPANY_MIN_EQUITY) return { ok: false, why: 'capital' };
    var capital = Math.round(opts.capital || 0);
    if (capital < COMPANY_MIN_EQUITY || capital > this.player.cash) return { ok: false, why: 'cash' };
    var sectors = (opts.sectors || []).filter(function (k) { return !!SECTORS[k]; }).slice(0, 3);
    if (!sectors.length) return { ok: false, why: 'sector' };

    var floatPct = Math.min(0.6, Math.max(0.2, opts.float || 0.4));
    var shares = COMPANY_SHARES;
    var mine = Math.floor(shares * (1 - floatPct) / LOT) * LOT;
    var price = Math.max(150, Math.round(capital / Math.max(1, mine)));
    var code = '900' + String(100 + (this.companySeq = (this.companySeq || 0) + 1));
    var name = (opts.name || '我的公司').slice(0, 12);
    var def = [code, name, opts.nameEn || name, sectors[0], shares, price, SECTORS[sectors[0]].pe];
    var s = new Stock(def, this.stocks.length);
    s.world = this;
    s.dyn = true;
    s.epsTTM = Math.max(1, Math.round(capital * 0.06 / shares));
    s.epsQ = [s.epsTTM / 4, s.epsTTM / 4, s.epsTTM / 4, s.epsTTM / 4];
    s.bookValue = Math.max(1, Math.round(capital / shares));
    s.cash = 0;
    this.stocks.push(s);
    this.byId.set(s.id, s);
    var mm = new MarketMaker(s, Math.round(price * shares * 0.05), Math.floor(shares * 0.01));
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
        level: 1, budget: 0, staff: 0, cash: 0, day: this.day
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

    // 玩家出资：钱从玩家口袋进公司
    this.player.cash -= capital;
    s.cash += capital;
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
      if (co.divisions[i].id === id) {
        co.divisions[i].budget = Math.max(0, Math.round(amount));
        return { ok: true };
      }
    }
    return { ok: false, why: 'gone' };
  };

  World.prototype.coSetDivStaff = function (id, n) {
    var co = this.co; if (!co) return { ok: false, why: 'noco' };
    for (var i = 0; i < co.divisions.length; i++) {
      if (co.divisions[i].id === id) {
        co.divisions[i].staff = Math.max(0, n | 0);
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
      co.contracts.push({ title: { zh: '年度框架协议', en: 'Annual framework deal' }, perQ: Math.round(co.capital * 0.05), quarters: 4, left: 4 });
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
      var cut = Math.min(co.headTotal(), Math.ceil((wage - s.cash) / perWage));
      var left = cut, order = ['basic', 'tech', 'engineer'];
      for (var oi = 0; oi < order.length && left > 0; oi++) {
        var take = Math.min(co.head[order[oi]], left);
        co.head[order[oi]] -= take;
        left -= take;
      }
      co.syncStaff();
      var paidPart = Math.min(wage, s.cash);
      s.cash = Math.max(0, s.cash - wage);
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
    { key: 'sample', zh: '送样', en: 'Sample', days: 18, cost: 0.020, rev: 0.000, pass: 0.78,
      note: '免费送样，先亏一笔' },
    { key: 'trial', zh: '试制', en: 'Trial run', days: 26, cost: 0.028, rev: 0.050, pass: 0.74,
      note: '小试产线开始跑' },
    { key: 'small', zh: '小批量', en: 'Small batch', days: 32, cost: 0.040, rev: 0.130, pass: 0.76,
      note: '开始有回款' },
    { key: 'mass', zh: '大批量', en: 'Mass production', days: 44, cost: 0.065, rev: 0.330, pass: 0.78,
      note: '真正赚钱的一段' },
    { key: 'strategic', zh: '长期战略合作', en: 'Strategic partnership', days: 0, cost: 0, rev: 0, pass: 1,
      note: '签成后按季持续供货' }
  ];
  var STAGE_PENALTY = [0, 0.04, 0.09, 0.15, 0.22];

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
        reqStaff: Math.round(ot.staff[0] + rng() * (ot.staff[1] - ot.staff[0])),
        reqQuality: ot.q[0] + rng() * (ot.q[1] - ot.q[0]),
        type: ot.key,
        maxStage: ot.maxStage,
        clientId: cl ? cl.id : null,
        clientZh: cl ? cl.zh : '外部客户',
        clientEn: cl ? cl.en : 'an outside client',
        title: { zh: sp[0], en: sp[1] }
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
    var staffOk = co.staffTotal() >= offer.reqStaff ? 1 : (co.staffTotal() + 8) / (offer.reqStaff + 8);
    return (w.product * co.productPower() +
      w.productivity * co.productivity() +
      w.rd * co.rdPower() +
      w.happy * (co.happiness() / 50)) * staffOk * (1 + (co.groupBoost('sales') - 1) * 0.8);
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
      o.status = 'fail';
      o.log.push({ stage: o.stage, day: this.day, ok: false });
      if (s) s.sentiment = clamp(s.sentiment - 0.15, -1, 1);
      this._news('「' + o.clientZh + '」的' + stg.zh + '没通过，' + (o.title.zh) + '项目终止。前面投入的 ' +
        (o.paid / 1e4).toFixed(1) + ' 万元打了水漂。',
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
      o.status = 'done';
      if (o.stage === 4) {
        var perQ = Math.round(o.base * 0.06);
        co.contracts.push({
          title: { zh: '为「' + o.clientZh + '」供货', en: 'Supplying ' + o.clientEn },
          value: o.base, quarters: 8, left: 8, perQ: perQ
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
      pools: { household: this.pools.household, gov: this.pools.gov, foreign: this.pools.foreign, broker: this.pools.broker },
      targetM: this.targetM, moneySupply: this.moneySupply, moneyBase: this.moneyBase,
      epsBase: this.epsBase, valuation: this.valuation,
      indexBase: this.indexBase, indexValue: this.indexValue, indexHistory: this.indexHistory.slice(-400),
      orderSeq: this.orderSeq, bankruptcies: this.bankruptcies, retirements: this.retirements,
      spawnQueue: this.spawnQueue.slice(), namedCount: this.namedCount,
      nameSet: Array.from(this.nameSet),
      news: this.news.slice(-80),
      ipoOn: this.ipoOn, delistOn: this.delistOn, maxFunds: this.maxFunds,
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
        dyn: !!s.dyn,
        price: s.price, prevClose: s.prevClose, epsTTM: s.epsTTM, epsQ: s.epsQ.slice(),
        bookValue: s.bookValue, cash: s.cash, sentiment: s.sentiment, eventMul: s.eventMul,
        divPerShare: s.divPerShare, shortQty: s.shortQty, flow: s.flow,
        shortDay: s.shortDay || 0, badDays: s._badDays || 0,
        board: s.board, limitPct: s.limitPct, minEquity: s.minEquity,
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
            profitQ: x.profitQ, upkeep: x.upkeep, buff: x.buff || null
          };
        }),
        contracts: c.contracts.map(function (x) { return { title: x.title, value: x.value, quarters: x.quarters, left: x.left, perQ: x.perQ }; }),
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
    w.pools = o.pools;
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
      st.price = d.price; st.prevClose = d.prevClose;
      st.epsTTM = d.epsTTM; st.epsQ = d.epsQ.slice();
      st.bookValue = d.bookValue; st.cash = d.cash;
      st.sentiment = d.sentiment; st.eventMul = d.eventMul;
      st.divPerShare = d.divPerShare; st.shortQty = d.shortQty;
      st.shortDay = d.shortDay || 0; st._badDays = d.badDays || 0;
      if (d.board) { st.board = d.board; st.limitPct = d.limitPct; st.minEquity = d.minEquity; }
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
    RAISE_MAX_PCT: RAISE_MAX_PCT,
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
  root.StockSim = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);





