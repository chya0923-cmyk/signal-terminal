/* ============================================================
 * 鱼丸策略跟踪 · FISHBALL STRATEGY TRACKER
 * 纯逻辑层：无 DOM 依赖，浏览器与 Node 测试共用同一份实现
 * ============================================================ */
(function (root) {
  'use strict';

  /* ---------- 状态体系 ---------- */
  var STATUS = {
    PENDING_REVIEW: '待审核',
    WAITING: '等待入场',
    TRIGGERED: '已触发入场',
    POSITION: '持仓中',
    PARTIAL_TP: '部分止盈',
    TP: '已止盈',
    SL: '已止损',
    MANUAL_CLOSE: '手动平仓',
    EXPIRED: '已失效',
    CANCELLED: '已取消'
  };
  var ALL_STATUS = [
    STATUS.PENDING_REVIEW, STATUS.WAITING, STATUS.TRIGGERED, STATUS.POSITION,
    STATUS.PARTIAL_TP, STATUS.TP, STATUS.SL, STATUS.MANUAL_CLOSE,
    STATUS.EXPIRED, STATUS.CANCELLED
  ];
  // 结束态：进入历史记录
  var FINAL_STATUSES = [STATUS.TP, STATUS.SL, STATUS.MANUAL_CLOSE, STATUS.EXPIRED, STATUS.CANCELLED];
  // 有实际成交且正常结束：只有这些才计入胜率与最终收益
  var TRADED_FINAL = [STATUS.TP, STATUS.SL, STATUS.MANUAL_CLOSE];
  var ACTIVE_STATUSES = [STATUS.PENDING_REVIEW, STATUS.WAITING, STATUS.TRIGGERED, STATUS.POSITION, STATUS.PARTIAL_TP];

  var STATUS_MAP = {
    '挂单中': STATUS.WAITING,
    '等待入场': STATUS.WAITING,
    '持仓中': STATUS.POSITION,
    '已触发入场': STATUS.TRIGGERED,
    '部分止盈': STATUS.PARTIAL_TP,
    '已止盈': STATUS.TP,
    '已止损': STATUS.SL,
    '已平仓': STATUS.MANUAL_CLOSE,
    '手动平仓': STATUS.MANUAL_CLOSE,
    '已失效': STATUS.EXPIRED,
    '已取消': STATUS.CANCELLED,
    '待审核': STATUS.PENDING_REVIEW
  };

  var MAINSTREAM = ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'ADA', 'DOGE', 'AVAX', 'LINK', 'TON', 'TRX', 'DOT', 'LTC', 'BCH', 'UNI', 'ATOM'];

  /* ---------- 基础工具 ---------- */
  function safeNum(v) {
    var n = Number(String(v === null || v === undefined ? '' : v).replace(/[$,，\s]/g, ''));
    return isFinite(n) ? n : 0;
  }
  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtPrice(p) {
    if (p === null || p === undefined || p === '' || isNaN(Number(p))) return '--';
    var abs = Math.abs(Number(p));
    var d = abs >= 1000 ? 2 : (abs >= 1 ? 2 : 4);
    return Number(p).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtPct(p, digits) {
    if (p === null || p === undefined || isNaN(Number(p))) return '--';
    var v = Number(p);
    return (v > 0 ? '+' : '') + v.toFixed(digits === undefined ? 2 : digits) + '%';
  }
  function fmtTime(iso) {
    if (!iso) return '--';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fmtDateTime(iso) {
    if (!iso) return '--';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function uid(prefix) {
    return (prefix || 'sig') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function typeLabel(sig) {
    if (!sig) return '';
    if (sig.asset_type === 'us_stock_token') return '美股代币';
    if (sig.asset_type === 'other') return '其他';
    return MAINSTREAM.indexOf(sig.symbol) >= 0 ? '主流币' : '山寨币';
  }
  function unknown(value) {
    if (value === null || value === undefined || value === '') return true;
    if (typeof value === 'number') return value === 0;
    if (Array.isArray(value)) return value.length === 0;
    return false;
  }

  /* ---------- 数据迁移：旧状态/旧字段 → 新结构，不删除任何记录 ---------- */
  function migrateSignal(raw, migratedAt) {
    var s = raw || {};
    var oldStatus = String(s.status || '');
    var mapped = STATUS_MAP[oldStatus] || oldStatus || STATUS.PENDING_REVIEW;
    var changed = mapped !== oldStatus;
    var events = Array.isArray(s.events) ? s.events.slice() : [];
    if (changed && !events.some(function (e) { return e.type === 'migrated'; })) {
      events.push({ type: 'migrated', at: migratedAt || new Date().toISOString(), note: '状态由「' + oldStatus + '」迁移为「' + mapped + '」' });
    }
    return {
      id: String(s.id || uid()),
      symbol: String(s.symbol || '').toUpperCase(),
      asset_type: s.asset_type || 'crypto',
      direction: s.direction === 'SHORT' ? 'SHORT' : (s.direction === 'LONG' ? 'LONG' : 'UNKNOWN'),
      status: mapped,
      legacy_status: changed ? oldStatus : (s.legacy_status || ''),
      timeframe: s.timeframe || '',
      entry_price: safeNum(s.entry_price),          // 计划/理论入场价，不等于成交价
      entry_zone: s.entry_zone || '',
      entry_trigger: s.entry_trigger || '',          // 触发条件（如"先跌破再收回并收盘站上"）
      entry_mode: s.entry_mode || '',                // 入场方式（右侧确认/不提前挂单）
      actual_entry_price: safeNum(s.actual_entry_price), // 实际成交价：0 = 未记录，绝不从理论价推断
      actual_entry_at: s.actual_entry_at || '',
      sl: safeNum(s.sl),
      tp: Array.isArray(s.tp) ? s.tp.map(safeNum).filter(function (x) { return x > 0; }) : [],
      position_size: s.position_size || '',
      leverage: safeNum(s.leverage) || 1,
      trade_logic: s.trade_logic || s.summary || '',
      summary: s.summary || s.trade_logic || '',
      invalidation: s.invalidation || '',
      source: s.source || '',
      publisher: s.publisher || '',
      note: s.note || '',
      raw_text: s.raw_text || '',
      ai_raw: s.ai_raw || null,
      ai_unknown_fields: Array.isArray(s.ai_unknown_fields) ? s.ai_unknown_fields : [],
      edit_history: Array.isArray(s.edit_history) ? s.edit_history.slice() : [],
      events: events,
      created_at: s.created_at || new Date().toISOString(),
      published_at: s.published_at || '',
      updated_at: s.updated_at || s.created_at || new Date().toISOString(),
      closed_at: s.closed_at || '',
      closed_price: s.closed_price === null || s.closed_price === undefined || s.closed_price === '' ? null : safeNum(s.closed_price),
      realized_pnl: (s.realized_pnl === null || s.realized_pnl === undefined || s.realized_pnl === '' || !isFinite(Number(s.realized_pnl))) ? null : Number(s.realized_pnl),
      archived: !!s.archived
    };
  }
  function migrateSignals(list) {
    var at = new Date().toISOString();
    return (Array.isArray(list) ? list : []).map(function (s) { return migrateSignal(s, at); });
  }

  /* ---------- 收益与成交判定 ---------- */
  function effectiveEntry(sig) {
    if (!sig) return null;
    var p = safeNum(sig.actual_entry_price);
    return p > 0 ? p : null;   // 理论入场价绝不当作成交价
  }
  function calcPnl(sig, price) {
    var entry = effectiveEntry(sig);
    if (!sig || entry === null || price === null || price === undefined || isNaN(Number(price))) return null;
    var p = Number(price);
    if (p <= 0) return null;
    var raw = ((p - entry) / entry) * 100 * (safeNum(sig.leverage) || 1);
    return sig.direction === 'SHORT' ? -raw : raw;
  }
  function realized(sig) {
    if (!sig) return null;
    if (sig.realized_pnl !== null && sig.realized_pnl !== undefined && isFinite(Number(sig.realized_pnl))) return Number(sig.realized_pnl);
    return calcPnl(sig, sig.closed_price);
  }
  function isTraded(sig) { return effectiveEntry(sig) !== null; }
  function isFinished(sig) { return !!sig && FINAL_STATUSES.indexOf(sig.status) >= 0; }
  function isCountedTrade(sig) {
    return !!sig && !sig.archived && isTraded(sig) && TRADED_FINAL.indexOf(sig.status) >= 0 && realized(sig) !== null;
  }

  /* ---------- 首页概览 ---------- */
  function computeOverview(signals) {
    var all = (Array.isArray(signals) ? signals : []).filter(function (s) { return !s.archived; });
    var counted = all.filter(isCountedTrade);
    var wins = counted.filter(function (s) { return realized(s) > 0; }).length;
    var roi = counted.reduce(function (sum, s) { return sum + realized(s); }, 0);
    return {
      total: all.length,
      waiting: all.filter(function (s) { return s.status === STATUS.WAITING || s.status === STATUS.TRIGGERED; }).length,
      positions: all.filter(function (s) { return s.status === STATUS.POSITION || s.status === STATUS.PARTIAL_TP; }).length,
      finished: all.filter(isFinished).length,
      counted: counted.length,
      winRate: counted.length ? (wins / counted.length * 100) : null,
      cumulativeRoi: counted.length ? roi : null
    };
  }

  /* ---------- 复盘 / 统计 ---------- */
  function applyFilters(signals, opts) {
    var o = opts || {};
    var list = (Array.isArray(signals) ? signals : []).filter(function (s) { return !s.archived; });
    if (o.group === 'BTC') list = list.filter(function (s) { return s.symbol === 'BTC'; });
    else if (o.group === 'ETH') list = list.filter(function (s) { return s.symbol === 'ETH'; });
    else if (o.group === 'OTHER') list = list.filter(function (s) { return s.symbol !== 'BTC' && s.symbol !== 'ETH'; });
    if (o.direction && o.direction !== 'ALL') list = list.filter(function (s) { return s.direction === o.direction; });
    if (o.source) list = list.filter(function (s) { return (s.source || '') === o.source; });
    if (o.period && o.period !== 'ALL') {
      var days = o.period === '7D' ? 7 : (o.period === '30D' ? 30 : 90);
      var cutoff = Date.now() - days * 86400000;
      list = list.filter(function (s) {
        var t = new Date(s.created_at).getTime();
        return isFinite(t) && t >= cutoff;
      });
    }
    return list;
  }

  function computeStats(signals, opts) {
    var list = applyFilters(signals, opts);
    var finishedAll = list.filter(isFinished);
    var counted = list.filter(isCountedTrade);
    var wins = counted.filter(function (s) { return realized(s) > 0; });
    var losses = counted.filter(function (s) { return realized(s) <= 0; });
    var sumWin = wins.reduce(function (a, s) { return a + realized(s); }, 0);
    var sumLoss = losses.reduce(function (a, s) { return a + Math.abs(realized(s)); }, 0);
    var avgWin = wins.length ? sumWin / wins.length : null;
    var avgLoss = losses.length ? sumLoss / losses.length : null;

    // 最大回撤：按结束时间排序，逐笔累计收益，记录峰值回落幅度
    var ordered = counted.slice().sort(function (a, b) {
      return new Date(a.closed_at || a.updated_at).getTime() - new Date(b.closed_at || b.updated_at).getTime();
    });
    var equity = 0, peak = 0, maxDD = 0;
    ordered.forEach(function (s) {
      equity += realized(s);
      if (equity > peak) peak = equity;
      var dd = peak - equity;
      if (dd > maxDD) maxDD = dd;
    });

    // 平均持仓时间（实际入场 → 结束）
    var holds = counted.map(function (s) {
      var a = new Date(s.actual_entry_at).getTime();
      var b = new Date(s.closed_at || s.updated_at).getTime();
      return (isFinite(a) && isFinite(b) && b >= a) ? (b - a) / 3600000 : null;
    }).filter(function (h) { return h !== null; });

    return {
      total: list.length,
      finished: finishedAll.length,
      counted: counted.length,
      unentered: list.filter(function (s) { return !isTraded(s); }).length,
      wins: wins.length,
      losses: losses.length,
      winRate: counted.length ? (wins.length / counted.length * 100) : null,
      avgWin: avgWin,
      avgLoss: avgLoss,
      profitFactor: (avgWin !== null && avgLoss !== null && avgLoss > 0) ? (avgWin / avgLoss) : null,
      cumulative: counted.length ? counted.reduce(function (a, s) { return a + realized(s); }, 0) : null,
      maxDrawdown: counted.length ? maxDD : null,
      avgHoldHours: holds.length ? (holds.reduce(function (a, b) { return a + b; }, 0) / holds.length) : null
    };
  }

  function groupBreakdown(signals, groupFn, opts) {
    var list = applyFilters(signals, opts);
    var map = {};
    list.forEach(function (s) {
      var key = String(groupFn(s) || '未知');
      if (!map[key]) map[key] = [];
      map[key].push(s);
    });
    return Object.keys(map).map(function (k) {
      var st = computeStats(map[k], {});
      return { key: k, stats: st };
    }).sort(function (a, b) { return b.stats.total - a.stats.total; });
  }

  /* ---------- DeepSeek 系统提示词（沿用原有配置，扩展字段） ---------- */
  var SYSTEM_PROMPT = [
    '你是一个专业的交易策略结构化解析器。唯一任务：从用户粘贴的中文/英文交易分析文字中抽取结构化字段。',
    '',
    '【最高优先级规则】',
    '- 只输出一个 JSON 对象，不要输出 Markdown 代码块、解释文字或注释。',
    '- 绝不编造原文没有的信息。无法确定的字符串字段填 ""，数字字段填 0，数组填 []。',
    '- 触发条件、计划入场价都不等于已经成交。新策略的 status 一律视为「等待入场」，系统不会自动认定为已入场。',
    '- 实际成交价必须由用户在后续人工确认，AI 不得推断或填写。',
    '',
    '【输出字段】',
    '{',
    '  "should_enter": boolean,',
    '  "reason_if_not": string,',
    '  "symbol": string,',
    '  "asset_type": "crypto" | "us_stock_token" | "other",',
    '  "direction": "LONG" | "SHORT" | "UNKNOWN",',
    '  "timeframe": string,',
    '  "entry_price": number,',
    '  "entry_zone": string,',
    '  "entry_trigger": string,',
    '  "entry_mode": string,',
    '  "sl": number,',
    '  "tp": number[],',
    '  "position_size": string,',
    '  "leverage": number,',
    '  "trade_logic": string,',
    '  "invalidation": string,',
    '  "source": string,',
    '  "published_at": string,',
    '  "unknown_fields": string[],',
    '  "raw_text": string',
    '}',
    '',
    '【字段规则】',
    '- should_enter: 是否给出明确交易策略（至少具备方向 + 入场价/区间 + 止盈或止损之一）。纯行情闲聊、观点评论填 false。',
    '- reason_if_not: should_enter=false 时的原因，否则为空字符串。',
    '- symbol: 标的代码大写。简称映射：大饼/老大→BTC，二饼/老二/以太→ETH，索拉纳→SOL，币安币→BNB，狗狗→DOGE；英伟达→NVDA，特斯拉→TSLA，苹果→AAPL，纳指→QQQ，微软→MSFT，谷歌→GOOGL，亚马逊→AMZN，Meta→META。',
    '- asset_type: 加密币用 crypto；美股及代币化股票用 us_stock_token；其余用 other。',
    '- direction: 做多/多单/买入→LONG；做空/空单/卖出→SHORT；无法判断→UNKNOWN。',
    '- timeframe: 交易周期原文，如 "15分钟"、"4小时"、"日线"。未提及填 ""。',
    '- entry_price: 计划入场价（纯数字）。区间取中值。仅为计划价，不是成交价。',
    '- entry_zone: 原始入场区间文本，如 "62000-64000"。无则填 ""。',
    '- entry_trigger: 入场触发条件，完整保留条件逻辑的先后顺序，如 "先跌破75000，再重新收回75000，且出现收盘价站上75000的K线"。无则填 ""。',
    '- entry_mode: 入场方式，如 "右侧确认入场，不提前挂单"、"限价挂单"。无则填 ""。',
    '- sl: 止损价（纯数字）。"止损1500点"需结合入场价换算为具体价格；无法换算填 0 并在 unknown_fields 标注 sl。',
    '- tp: 止盈目标数字数组，识别"止盈/目标/目标位/TP/第一目标/第二目标"。',
    '- position_size: 仓位建议原文，如 "总资金5%"、"分批建仓"。无则填 ""。',
    '- leverage: 杠杆倍数，如 3x、5倍。未提及填 0 并在 unknown_fields 标注 leverage。',
    '- trade_logic: 一句话提炼交易逻辑，不超过 60 字，中文。',
    '- invalidation: 策略失效条件原文，如 "跌破60000"、"周线收破趋势线"。无则填 ""。',
    '- source: 策略来源（微信群/Telegram/社区/自己分析等），原文未提及填 ""。',
    '- published_at: 原始发布时间（ISO 8601 或原文时间描述）。未提及填 ""。',
    '- unknown_fields: 所有无法确定、被填为空或 0 的字段名数组，如 ["sl","published_at"]。',
    '- raw_text: 原样返回用户输入的文字，不得改写。',
    '',
    '【解析示例】',
    '用户输入：BTC 15分钟级别，等待跌破75000后重新收回，K线收在75000上方才能做多，不提前挂单，止损1500点，目标77200、78700、79600。',
    '正确输出：',
    '{"should_enter":true,"reason_if_not":"","symbol":"BTC","asset_type":"crypto","direction":"LONG","timeframe":"15分钟","entry_price":75000,"entry_zone":"","entry_trigger":"先跌破75000，再重新收回75000，且出现收盘价站在75000上方的K线","entry_mode":"右侧确认入场，不提前挂单","sl":73500,"tp":[77200,78700,79600],"position_size":"","leverage":0,"trade_logic":"15分钟级别假跌破75000后收回，收盘站稳确认支撑再做多","invalidation":"","source":"","published_at":"","unknown_fields":["position_size","leverage","invalidation","source","published_at"],"raw_text":"BTC 15分钟级别，等待跌破75000后重新收回，K线收在75000上方才能做多，不提前挂单，止损1500点，目标77200、78700、79600。"}',
    '',
    '注意：上例中 75000 是触发条件，代表计划入场参考位，绝不代表已经成交。'
  ].join('\n');

  /* ---------- AI 结果规范化 ---------- */
  function normalizeParsed(data, fallbackText) {
    var d = data || {};
    var tp = [];
    if (Array.isArray(d.tp)) tp = d.tp.map(safeNum).filter(function (x) { return x > 0; });
    else if (d.tp !== undefined && d.tp !== null && d.tp !== '') tp = [safeNum(d.tp)].filter(function (x) { return x > 0; });
    var symbol = String(d.symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    var dir = String(d.direction || '').toUpperCase();
    var direction = dir.indexOf('SHORT') >= 0 ? 'SHORT' : (dir.indexOf('LONG') >= 0 ? 'LONG' : 'UNKNOWN');
    var assetType = ['crypto', 'us_stock_token', 'other'].indexOf(d.asset_type) >= 0 ? d.asset_type : 'crypto';
    var unknownFields = Array.isArray(d.unknown_fields) ? d.unknown_fields.map(String) : [];
    return {
      should_enter: d.should_enter === true || d.should_enter === 'true',
      reason_if_not: String(d.reason_if_not || ''),
      symbol: symbol,
      asset_type: assetType,
      direction: direction,
      timeframe: String(d.timeframe || ''),
      entry_price: safeNum(d.entry_price),
      entry_zone: String(d.entry_zone || ''),
      entry_trigger: String(d.entry_trigger || ''),
      entry_mode: String(d.entry_mode || ''),
      sl: safeNum(d.sl),
      tp: tp,
      position_size: String(d.position_size || ''),
      leverage: safeNum(d.leverage),
      trade_logic: String(d.trade_logic || ''),
      invalidation: String(d.invalidation || ''),
      source: String(d.source || ''),
      published_at: String(d.published_at || ''),
      unknown_fields: unknownFields,
      raw_text: String(d.raw_text || fallbackText || '')
    };
  }

  var API = {
    STATUS: STATUS, ALL_STATUS: ALL_STATUS, FINAL_STATUSES: FINAL_STATUSES,
    TRADED_FINAL: TRADED_FINAL, ACTIVE_STATUSES: ACTIVE_STATUSES, STATUS_MAP: STATUS_MAP,
    MAINSTREAM: MAINSTREAM, SYSTEM_PROMPT: SYSTEM_PROMPT,
    safeNum: safeNum, esc: esc, fmtPrice: fmtPrice, fmtPct: fmtPct, fmtTime: fmtTime,
    fmtDateTime: fmtDateTime, uid: uid, typeLabel: typeLabel, unknown: unknown,
    migrateSignal: migrateSignal, migrateSignals: migrateSignals,
    effectiveEntry: effectiveEntry, calcPnl: calcPnl, realized: realized,
    isTraded: isTraded, isFinished: isFinished, isCountedTrade: isCountedTrade,
    computeOverview: computeOverview, computeStats: computeStats,
    applyFilters: applyFilters, groupBreakdown: groupBreakdown,
    normalizeParsed: normalizeParsed
  };

  if (typeof module !== 'undefined' && module.exports) { module.exports = API; root.Core = API; }
  else { Object.assign(root, API); root.Core = API; }
})(typeof globalThis !== 'undefined' ? globalThis : this);
