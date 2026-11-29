/* ============================================================
 * 策略终端 · SIGNAL TERMINAL
 * 零构建纯前端：原生 HTML + Tailwind CDN + 原生 JavaScript
 * ============================================================ */
'use strict';

/* ---------- 内置模拟数据：file:// 预览时 signals.json 可能被浏览器 CORS 拦截，用作兜底 ---------- */
const BUILTIN_SIGNALS = [
  {
    "id": "demo_btc_long_001",
    "symbol": "BTC",
    "asset_type": "crypto",
    "direction": "LONG",
    "status": "持仓中",
    "entry_price": 63200,
    "entry_zone": "62000-64000",
    "tp": [66000, 68500],
    "sl": 61000,
    "leverage": 3,
    "summary": "回踩周线支撑后放量站上 63000，短线顺势做多，跌破 61000 离场。",
    "raw_text": "【BTC 多单】大饼 62000-64000 区间分批接多，均价按 63200 算。止损 61000，第一目标 66000，第二目标 68500，3 倍杠杆。周线级别回踩确认支撑，4 小时放量站上短期均线，短线顺势为主，破位严格止损。",
    "created_at": "2026-11-29T20:30:00+08:00",
    "closed_price": null,
    "realized_pnl": null
  },
  {
    "id": "demo_nvda_short_001",
    "symbol": "NVDA",
    "asset_type": "us_stock_token",
    "direction": "SHORT",
    "status": "挂单中",
    "entry_price": 138.5,
    "entry_zone": "137-140",
    "tp": [132, 128],
    "sl": 142,
    "leverage": 2,
    "summary": "美股代币 NVDA 反弹至前高阻力区，逢高布局空单，防守 142。",
    "raw_text": "【NVDA 空单】美股代币英伟达 137-140 区间挂空，基准 138.5，止损 142，目标 132 / 128，2 倍杠杆。日线连续上攻后量能背离，前高阻力明显，反弹到位后逢高做空。",
    "created_at": "2026-11-30T00:15:00+08:00",
    "closed_price": null,
    "realized_pnl": null
  }
];

/* ---------- 常量 ---------- */
const K = {
  signals: 'st_signals_v1',
  theme: 'st_theme_v1',
  key: 'st_deepseek_key_v1',
  prices: 'st_price_overrides_v1'
};
const CLOSED = ['已止盈', '已止损', '已平仓'];
const ALL_STATUS = ['挂单中', '持仓中', '已止盈', '已止损', '已平仓'];
const MAINSTREAM = new Set(['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'ADA', 'DOGE', 'AVAX', 'LINK', 'TON', 'TRX', 'DOT', 'LTC', 'BCH', 'UNI', 'ATOM']);
const ADMIN_PASSWORD = '0923';

const SYSTEM_PROMPT = `你是一个加密货币与美股代币交易策略解析器。唯一任务：从用户粘贴的中文/英文交易分析文字中抽取结构化字段。

【输出要求】
- 只输出一个 JSON 对象，不要输出 Markdown 代码块、解释文字或注释。
- 字段名全部使用英文，值为 JSON 原生类型。

【字段定义】
{
  "should_enter": boolean,
  "reason_if_not": string,
  "symbol": string,
  "asset_type": "crypto" | "us_stock_token",
  "direction": "LONG" | "SHORT",
  "entry_price": number,
  "entry_zone": string,
  "tp": number[],
  "sl": number,
  "leverage": number,
  "summary": string,
  "raw_text": string
}

【字段规则】
- should_enter: 文字中是否给出明确的入场/挂单交易策略（需同时具备方向 + 入场价或区间 + 止盈或止损中的至少一项）。纯行情闲聊、观点评论、无具体操作建议则为 false。
- reason_if_not: should_enter=false 时说明拒绝原因；否则为空字符串。
- symbol: 标的代码，大写。识别简称：大饼/老大/BTC→BTC；二饼/老二/以太/ETH→ETH；SOL/索拉纳→SOL；BNB/币安币→BNB；DOGE/狗狗→DOGE；美股代币：英伟达/NVDA→NVDA，特斯拉/TSLA→TSLA，苹果/AAPL→AAPL，纳指/QQQ→QQQ，微软/MSFT→MSFT，谷歌/GOOGL→GOOGL，亚马逊/AMZN→AMZN，Meta/META→META。
- asset_type: 加密主流币/山寨币用 crypto；美股及其代币化股票用 us_stock_token。
- direction: 做多/多单/买入/做多机会→LONG；做空/空单/卖出→SHORT。
- entry_price: 入场均价，纯数字。若为区间（如 62000-64000），取中间值 63000。
- entry_zone: 原始入场区间文本（如 "62000-64000"），无区间则为空字符串。
- tp: 止盈价数字数组。识别“止盈/zy/目标/目标位/TP”。
- sl: 止损价数字。识别“止损/zs/防守/失效/SL”。未提及填 0。
- leverage: 杠杆倍数，如 3x、5 倍。未提及填 1。
- summary: 一句话提炼交易逻辑，不超过 40 字，中文。
- raw_text: 原样返回用户输入的文字。

【注意】
- 价格必须是纯数字，不要带 $、USDT、逗号等单位符号。
- 出现多个入场位时取主要区间中值。
- 无法确定：字符串填 ""，数字填 0，tp 填 []。
- 绝不输出 JSON 以外的任何内容。`;

/* ---------- 状态 ---------- */
const State = {
  signals: [],
  filter: '全部',
  admin: false,
  theme: lsGet(K.theme, 'dark') === 'light' ? 'light' : 'dark',
  prices: {},
  overrides: lsGet(K.prices, {}) || {},
  expanded: new Set(),
  pendingCloseId: null,
  lastParsed: null,
  polling: false
};

/* ---------- 工具 ---------- */
function lsGet(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : JSON.parse(v);
  } catch (e) { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 隐私模式忽略 */ }
}
function esc(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function fmtPrice(p) {
  if (p === null || p === undefined || isNaN(Number(p))) return '--';
  const abs = Math.abs(Number(p));
  const digits = abs >= 1000 ? 2 : (abs >= 1 ? 2 : 4);
  return Number(p).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function fmtPct(p) {
  if (p === null || p === undefined || isNaN(Number(p))) return '--';
  const v = Number(p);
  return (v > 0 ? '+' : '') + v.toFixed(2) + '%';
}
function fmtTime(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso || '');
  const p = n => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function calcPnl(sig, price) {
  if (!sig || price === null || price === undefined || isNaN(Number(price)) || !Number(sig.entry_price)) return null;
  const p = Number(price);
  const raw = ((p - Number(sig.entry_price)) / Number(sig.entry_price)) * 100 * (Number(sig.leverage) || 1);
  return sig.direction === 'SHORT' ? -raw : raw;
}
function realized(sig) {
  if (sig.realized_pnl !== null && sig.realized_pnl !== undefined && !isNaN(Number(sig.realized_pnl))) return Number(sig.realized_pnl);
  return calcPnl(sig, sig.closed_price);
}
function currentPrice(sig) {
  if (!sig) return null;
  const ov = State.overrides[sig.symbol];
  if (ov !== undefined && ov !== '' && !isNaN(Number(ov))) return Number(ov);
  return State.prices[sig.symbol] ? State.prices[sig.symbol].price : null;
}
function typeLabel(sig) {
  if (sig.asset_type === 'us_stock_token') return '美股代币';
  return MAINSTREAM.has(sig.symbol) ? '主流币' : '山寨币';
}
function typeClass(sig) {
  if (sig.asset_type === 'us_stock_token') return 'tag-stock';
  return MAINSTREAM.has(sig.symbol) ? 'tag-crypto' : 'tag-alt';
}
function statusClass(status) {
  if (status === '挂单中') return 'st-pending';
  if (status === '持仓中') return 'st-open';
  if (status === '已止盈') return 'st-tp';
  if (status === '已止损') return 'st-sl';
  return 'st-closed';
}
function getApiKey() {
  const saved = lsGet(K.key, '');
  if (saved) return String(saved).trim();
  const localDev = window.__LOCAL_DEV_DEEPSEEK_KEY__;
  return localDev ? String(localDev).trim() : '';
}
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2800);
}
function showMask(id) { document.getElementById(id).hidden = false; }
function hideMask(id) { document.getElementById(id).hidden = true; }
function openAdminMsg(text, isError) {
  const el = document.getElementById('admin-msg');
  el.textContent = text;
  el.className = 'text-[11px] mb-3 card p-3 ' + (isError ? 't-down' : 't-up');
}
function persistSignals() { lsSet(K.signals, State.signals); }

/* ---------- 行情引擎 ---------- */
async function getJson(url, timeout) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout || 4500);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function fetchCryptoPrice(symbol) {
  try {
    const j = await getJson('https://www.okx.com/api/v5/market/ticker?instId=' + encodeURIComponent(symbol + '-USDT'));
    if (j && j.code === '0' && j.data && j.data[0] && j.data[0].last) {
      return { price: Number(j.data[0].last), source: 'OKX' };
    }
  } catch (e) { /* 降级到 Binance */ }
  try {
    const j = await getJson('https://api.binance.com/api/v3/ticker/price?symbol=' + encodeURIComponent(symbol + 'USDT'));
    if (j && j.price) return { price: Number(j.price), source: 'Binance' };
  } catch (e) { /* 优雅降级 */ }
  return null;
}

async function fetchTokenPrice(symbol) {
  try {
    const j = await getJson('https://fapi.binance.com/fapi/v1/ticker/price?symbol=' + encodeURIComponent(symbol + 'USDT'));
    if (j && j.price) return { price: Number(j.price), source: 'Binance 期货' };
  } catch (e) { /* 继续尝试 */ }
  try {
    const j = await getJson('https://www.okx.com/api/v5/market/ticker?instId=' + encodeURIComponent(symbol + '-USDT-SWAP'));
    if (j && j.code === '0' && j.data && j.data[0] && j.data[0].last) {
      return { price: Number(j.data[0].last), source: 'OKX Swap' };
    }
  } catch (e) { /* 继续尝试 */ }
  try {
    const j = await getJson('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) + '?interval=1d&range=1d', 4000);
    const p = j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta && j.chart.result[0].meta.regularMarketPrice;
    if (p) return { price: Number(p), source: 'Yahoo' };
  } catch (e) { /* 优雅降级：暂无自动报价 */ }
  return null;
}

async function updateAllPrices() {
  if (State.polling) return;
  State.polling = true;
  try {
    const map = new Map();
    State.signals.forEach(s => { if (s.symbol) map.set(s.symbol, s.asset_type); });
    await Promise.all(Array.from(map.entries()).map(async ([sym, type]) => {
      const p = type === 'us_stock_token' ? await fetchTokenPrice(sym) : await fetchCryptoPrice(sym);
      if (p) State.prices[sym] = p;
    }));
    updatePriceDom();
  } finally { State.polling = false; }
}

function updatePriceDom() {
  document.querySelectorAll('[data-price]').forEach(el => {
    const sym = el.getAttribute('data-price');
    const ov = State.overrides[sym];
    if (ov !== undefined && ov !== '' && !isNaN(Number(ov))) {
      el.textContent = fmtPrice(ov) + '  ·手动';
      el.className = 'text-[19px] font-bold num t-main';
    } else if (State.prices[sym]) {
      const info = State.prices[sym];
      el.textContent = fmtPrice(info.price) + '  ·' + info.source;
      el.className = 'text-[19px] font-bold num t-main';
    } else {
      el.textContent = '暂无自动报价';
      el.className = 'text-[13px] font-semibold t-faint';
    }
  });
  document.querySelectorAll('[data-pnl]').forEach(el => {
    const sig = State.signals.find(s => s.id === el.getAttribute('data-pnl'));
    if (!sig) return;
    let p;
    let suffix = '';
    if (CLOSED.includes(sig.status)) {
      p = realized(sig);
      suffix = ' 已锁定';
    } else {
      p = calcPnl(sig, currentPrice(sig));
    }
    if (p === null) {
      el.textContent = '--';
      el.style.color = 'var(--text-faint)';
    } else {
      el.textContent = fmtPct(p) + suffix;
      el.style.color = p > 0 ? 'var(--up)' : (p < 0 ? 'var(--down)' : 'var(--text-dim)');
    }
  });
}

/* ---------- 渲染 ---------- */
function renderStats() {
  const total = State.signals.length;
  const open = State.signals.filter(s => s.status === '持仓中').length;
  const closed = State.signals.filter(s => CLOSED.includes(s.status));
  const wins = closed.filter(s => (realized(s) || 0) > 0).length;
  const roi = closed.reduce((sum, s) => sum + (realized(s) || 0), 0);
  document.getElementById('stat-total').textContent = total;
  document.getElementById('stat-open').textContent = open;
  document.getElementById('stat-win').textContent = closed.length ? (wins / closed.length * 100).toFixed(0) + '%' : '--';
  const roiEl = document.getElementById('stat-roi');
  roiEl.textContent = fmtPct(roi);
  roiEl.style.color = roi > 0 ? 'var(--up)' : (roi < 0 ? 'var(--down)' : 'var(--text)');
}

function renderFilter() {
  const items = ['全部', '持仓中', '挂单中', '已完结'];
  document.getElementById('filterbar').innerHTML = items.map(x =>
    '<button class="pill ' + (State.filter === x ? 'active' : '') + '" data-filter="' + x + '">' + x + '</button>'
  ).join('');
}

function filteredSignals() {
  if (State.filter === '全部') return State.signals;
  if (State.filter === '持仓中') return State.signals.filter(s => s.status === '持仓中');
  if (State.filter === '挂单中') return State.signals.filter(s => s.status === '挂单中');
  return State.signals.filter(s => CLOSED.includes(s.status));
}

function adminControls(s) {
  if (!State.admin) return '';
  const options = ALL_STATUS.map(x => '<option value="' + x + '"' + (s.status === x ? ' selected' : '') + '>' + x + '</option>').join('');
  return '<div class="divider mt-3 pt-3 flex flex-wrap items-center gap-2">' +
    '<select class="field" style="width:auto;flex:1;min-width:104px" data-status="' + esc(s.id) + '">' + options + '</select>' +
    '<button class="btn btn-sm" data-close="' + esc(s.id) + '">手动平仓</button>' +
    '<button class="btn btn-sm btn-danger" data-del="' + esc(s.id) + '">删除</button>' +
    '</div>';
}

function renderList() {
  const list = filteredSignals();
  const root = document.getElementById('signal-list');
  if (!list.length) {
    root.innerHTML = '<div class="card p-8 text-center t-faint text-xs">该状态下暂无策略</div>';
    return;
  }
  root.innerHTML = list.map(s => {
    const isLong = s.direction === 'LONG';
    const expanded = State.expanded.has(s.id);
    const tpText = Array.isArray(s.tp) && s.tp.length ? s.tp.map(x => fmtPrice(x)).join(' / ') : '--';
    const zone = s.entry_zone ? '<div class="text-[10px] t-faint mt-0.5">' + esc(s.entry_zone) + '</div>' : '';
    return '' +
      '<article class="card p-3.5">' +
        '<div class="flex items-start justify-between gap-2">' +
          '<div class="min-w-0">' +
            '<div class="flex items-center gap-1.5 flex-wrap">' +
              '<span class="text-[16px] font-bold tracking-wide">' + esc(s.symbol) + (s.asset_type === 'crypto' ? '/USDT' : ' ·美股代币') + '</span>' +
              '<span class="tag ' + typeClass(s) + '">' + typeLabel(s) + '</span>' +
              '<span class="tag ' + (isLong ? 'tag-long' : 'tag-short') + '">' + (isLong ? '做多 LONG' : '做空 SHORT') + '</span>' +
            '</div>' +
            '<div class="text-[10px] t-faint mt-1">发布 ' + esc(fmtTime(s.created_at)) + '</div>' +
          '</div>' +
          '<span class="st ' + statusClass(s.status) + '">' + esc(s.status) + '</span>' +
        '</div>' +

        '<div class="flex items-end justify-between mt-3 pb-3" style="border-bottom:1px dashed var(--border)">' +
          '<div class="min-w-0">' +
            '<div class="text-[10px] t-dim mb-1">实时价格</div>' +
            '<div class="text-[13px] font-semibold t-faint" data-price="' + esc(s.symbol) + '">--</div>' +
          '</div>' +
          '<div class="text-right shrink-0">' +
            '<div class="text-[10px] t-dim mb-1">' + (CLOSED.includes(s.status) ? '最终收益率' : '实时浮盈浮亏') + '</div>' +
            '<div class="text-[19px] font-bold num" data-pnl="' + esc(s.id) + '">--</div>' +
          '</div>' +
        '</div>' +

        '<div class="grid grid-cols-4 gap-2 mt-3 text-center">' +
          '<div class="soft rounded-lg py-2 px-1">' +
            '<div class="text-[9px] t-dim">入场价</div>' +
            '<div class="text-[11px] font-bold num mt-0.5">' + fmtPrice(s.entry_price) + '</div>' + zone +
          '</div>' +
          '<div class="soft rounded-lg py-2 px-1">' +
            '<div class="text-[9px] t-dim">止盈 TP</div>' +
            '<div class="text-[10px] font-bold num t-up mt-1">' + esc(tpText) + '</div>' +
          '</div>' +
          '<div class="soft rounded-lg py-2 px-1">' +
            '<div class="text-[9px] t-dim">止损 SL</div>' +
            '<div class="text-[11px] font-bold num t-down mt-0.5">' + (Number(s.sl) ? fmtPrice(s.sl) : '--') + '</div>' +
          '</div>' +
          '<div class="soft rounded-lg py-2 px-1">' +
            '<div class="text-[9px] t-dim">杠杆</div>' +
            '<div class="text-[11px] font-bold num t-accent mt-0.5">' + esc(s.leverage || 1) + 'x</div>' +
          '</div>' +
        '</div>' +

        '<div class="mt-3 text-[11px] leading-relaxed t-dim">' +
          '<span class="t-accent font-bold">核心逻辑 · </span>' + esc(s.summary || '暂无提炼') +
        '</div>' +

        '<button class="text-[10px] t-faint mt-2.5" data-toggle="' + esc(s.id) + '">' + (expanded ? '收起原文 ▲' : '展开策略原文 ▼') + '</button>' +
        '<div class="raw text-[11px] leading-relaxed t-dim mt-2 soft rounded-lg p-2.5"' + (expanded ? '' : ' hidden') + ' id="raw-' + esc(s.id) + '">' + esc(s.raw_text || '') + '</div>' +

        adminControls(s) +
      '</article>';
  }).join('');
  updatePriceDom();
}

function renderAll() {
  renderStats();
  renderFilter();
  renderList();
  const badge = document.getElementById('admin-badge');
  badge.style.display = State.admin ? '' : 'none';
  document.getElementById('exit-admin').style.display = State.admin ? '' : 'none';
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', State.theme);
  document.querySelector('meta[name="theme-color"]').setAttribute('content', State.theme === 'dark' ? '#0b0e14' : '#f3f5f9');
  const icon = document.getElementById('theme-icon');
  icon.innerHTML = State.theme === 'dark'
    ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'
    : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
}

/* ---------- 数据加载 ---------- */
async function loadSignalsFromJson() {
  try {
    const res = await fetch('./signals.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (Array.isArray(data) && data.length) return data;
  } catch (e) { /* file:// 下 CORS 拦截属正常，使用内置数据 */ }
  return JSON.parse(JSON.stringify(BUILTIN_SIGNALS));
}

/* ---------- DeepSeek 解析 ---------- */
function normalizeParsed(data) {
  const d = data || {};
  const num = v => {
    const n = Number(String(v === null || v === undefined ? '' : v).replace(/[$,]/g, ''));
    return isFinite(n) ? n : 0;
  };
  let tp = [];
  if (Array.isArray(d.tp)) tp = d.tp.map(num).filter(x => x > 0);
  else if (d.tp !== undefined && d.tp !== null && d.tp !== '') tp = [num(d.tp)].filter(x => x > 0);
  const symbol = String(d.symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const direction = String(d.direction || '').toUpperCase().includes('SHORT') ? 'SHORT' : 'LONG';
  let assetType = d.asset_type === 'us_stock_token' ? 'us_stock_token' : 'crypto';
  if (!d.asset_type && symbol && !MAINSTREAM.has(symbol)) assetType = 'crypto';
  return {
    should_enter: d.should_enter === true || d.should_enter === 'true',
    reason_if_not: String(d.reason_if_not || ''),
    symbol: symbol,
    asset_type: assetType,
    direction: direction,
    entry_price: num(d.entry_price),
    entry_zone: String(d.entry_zone || ''),
    tp: tp,
    sl: num(d.sl),
    leverage: num(d.leverage) || 1,
    summary: String(d.summary || ''),
    raw_text: String(d.raw_text || '')
  };
}

async function callDeepSeek(text) {
  const key = getApiKey();
  if (!key) throw new Error('请先在管理设置中填写 DeepSeek API Key');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  let res;
  try {
    res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: text }],
        response_format: { type: 'json_object' },
        temperature: 0.1,
        stream: false
      }),
      signal: ctrl.signal
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('请求超时（60 秒），请稍后重试');
    throw new Error('网络请求失败：可能是浏览器 CORS 限制或网络不通。' + e.message);
  } finally { clearTimeout(timer); }

  const raw = await res.text();
  if (!res.ok) throw new Error('API ' + res.status + '：' + raw.slice(0, 240));
  let json;
  try { json = JSON.parse(raw); } catch (e) { throw new Error('API 返回不是合法 JSON：' + raw.slice(0, 240)); }
  let content = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
  if (!content) throw new Error('API 返回内容为空：' + raw.slice(0, 240));
  content = String(content).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  let parsed;
  try { parsed = JSON.parse(content); } catch (e) { throw new Error('AI 输出不是合法 JSON：' + content.slice(0, 240)); }
  if (!parsed.raw_text) parsed.raw_text = text;
  return normalizeParsed(parsed);
}

function renderParseForm(d) {
  document.getElementById('parse-warn').className = d.should_enter ? 'hidden' : 'text-[11px] t-down card p-3 mb-3';
  document.getElementById('parse-warn').textContent = d.should_enter ? '' : ('未识别到明确交易策略：' + (d.reason_if_not || '文字中缺少方向、入场价或止损止盈信息。') + ' 已禁止发布。');
  const opt = (vals, cur) => vals.map(v => '<option value="' + v[0] + '"' + (cur === v[0] ? ' selected' : '') + '>' + v[1] + '</option>').join('');
  document.getElementById('parse-form').innerHTML = '' +
    '<div class="grid grid-cols-2 gap-2.5">' +
      '<div><label class="field-label">标的代码</label><input class="field num" data-f="symbol" value="' + esc(d.symbol) + '" /></div>' +
      '<div><label class="field-label">资产类型</label><select class="field" data-f="asset_type">' + opt([['crypto', '加密币'], ['us_stock_token', '美股代币']], d.asset_type) + '</select></div>' +
      '<div><label class="field-label">方向</label><select class="field" data-f="direction">' + opt([['LONG', '做多 LONG'], ['SHORT', '做空 SHORT']], d.direction) + '</select></div>' +
      '<div><label class="field-label">杠杆倍数</label><input class="field num" type="number" step="any" data-f="leverage" value="' + esc(d.leverage) + '" /></div>' +
      '<div><label class="field-label">入场均价</label><input class="field num" type="number" step="any" data-f="entry_price" value="' + esc(d.entry_price) + '" /></div>' +
      '<div><label class="field-label">入场区间</label><input class="field num" data-f="entry_zone" value="' + esc(d.entry_zone) + '" /></div>' +
    '</div>' +
    '<div class="grid grid-cols-2 gap-2.5 mt-2.5">' +
      '<div><label class="field-label">止盈位（逗号分隔）</label><input class="field num" data-f="tp" value="' + esc(d.tp.join(', ')) + '" /></div>' +
      '<div><label class="field-label">止损位</label><input class="field num" type="number" step="any" data-f="sl" value="' + esc(d.sl) + '" /></div>' +
    '</div>' +
    '<div class="mt-2.5"><label class="field-label">一句话核心逻辑</label><textarea class="field" rows="2" data-f="summary">' + esc(d.summary) + '</textarea></div>' +
    '<div class="mt-2.5"><label class="field-label">原文（只读）</label><textarea class="field" rows="4" readonly>' + esc(d.raw_text) + '</textarea></div>';
  document.getElementById('confirm-publish').disabled = !d.should_enter;
}

function readParseForm() {
  const get = f => document.querySelector('#parse-form [data-f="' + f + '"]').value;
  const tp = String(get('tp')).split(/[,，\s]+/).map(x => Number(x)).filter(x => isFinite(x) && x > 0);
  return {
    should_enter: true,
    symbol: String(get('symbol')).trim().toUpperCase(),
    asset_type: get('asset_type'),
    direction: get('direction'),
    entry_price: Number(get('entry_price')),
    entry_zone: String(get('entry_zone')).trim(),
    tp: tp,
    sl: Number(get('sl')),
    leverage: Number(get('leverage')) || 1,
    summary: String(get('summary')).trim(),
    raw_text: State.lastParsed ? State.lastParsed.raw_text : ''
  };
}

function publishSignal(d) {
  if (!d.symbol || !d.entry_price) { toast('标的代码和入场价不能为空'); return; }
  const sig = {
    id: 'sig_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    symbol: d.symbol,
    asset_type: d.asset_type,
    direction: d.direction,
    status: '挂单中',
    entry_price: d.entry_price,
    entry_zone: d.entry_zone || '',
    tp: Array.isArray(d.tp) ? d.tp : [],
    sl: d.sl || 0,
    leverage: d.leverage || 1,
    summary: d.summary || '暂无提炼',
    raw_text: d.raw_text || '',
    created_at: new Date().toISOString(),
    closed_price: null,
    realized_pnl: null
  };
  State.signals.unshift(sig);
  persistSignals();
  State.filter = '全部';
  renderAll();
  updatePriceDom();
  hideMask('parse-mask');
  toast('已发布：' + sig.symbol + ' ' + (sig.direction === 'LONG' ? '多单' : '空单'));
}

/* ---------- 管理面板 ---------- */
function refreshKeySource() {
  const saved = lsGet(K.key, '');
  const dev = window.__LOCAL_DEV_DEEPSEEK_KEY__;
  const el = document.getElementById('key-source');
  el.textContent = saved ? '已保存（本地浏览器）' : (dev ? '已加载本地联调 Key' : '未设置');
  document.getElementById('api-key-input').value = saved || '';
}

function refreshPricePanel() {
  const syms = Array.from(new Set(State.signals.map(s => s.symbol)));
  const sel = document.getElementById('price-symbol');
  const old = sel.value;
  sel.innerHTML = syms.map(s => '<option value="' + esc(s) + '">' + esc(s) + '</option>').join('');
  if (syms.includes(old)) sel.value = old;
  const entries = Object.entries(State.overrides).filter(([k, v]) => v !== '' && v !== null && v !== undefined);
  document.getElementById('price-list').textContent = entries.length
    ? '手动报价：' + entries.map(([k, v]) => k + ' ' + fmtPrice(v)).join(' · ')
    : '暂无手动报价';
}

/* ---------- 事件绑定 ---------- */
function bindEvents() {
  document.getElementById('theme-btn').addEventListener('click', () => {
    State.theme = State.theme === 'dark' ? 'light' : 'dark';
    lsSet(K.theme, State.theme);
    applyTheme();
  });

  document.getElementById('filterbar').addEventListener('click', e => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    State.filter = btn.getAttribute('data-filter');
    renderFilter();
    renderList();
  });

  const list = document.getElementById('signal-list');
  list.addEventListener('click', e => {
    const toggle = e.target.closest('[data-toggle]');
    if (toggle) {
      const id = toggle.getAttribute('data-toggle');
      const raw = document.getElementById('raw-' + id);
      if (State.expanded.has(id)) { State.expanded.delete(id); raw.hidden = true; toggle.textContent = '展开策略原文 ▼'; }
      else { State.expanded.add(id); raw.hidden = false; toggle.textContent = '收起原文 ▲'; }
      return;
    }
    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) {
      const id = closeBtn.getAttribute('data-close');
      const sig = State.signals.find(s => s.id === id);
      if (!sig) return;
      State.pendingCloseId = id;
      document.getElementById('close-target').textContent = sig.symbol + ' ' + (sig.direction === 'LONG' ? '做多' : '做空') + ' · 入场 ' + fmtPrice(sig.entry_price);
      document.getElementById('close-price').value = currentPrice(sig) !== null ? String(currentPrice(sig)) : String(sig.entry_price);
      showMask('close-mask');
      return;
    }
    const delBtn = e.target.closest('[data-del]');
    if (delBtn) {
      const id = delBtn.getAttribute('data-del');
      const sig = State.signals.find(s => s.id === id);
      if (!sig || !confirm('确定删除 ' + sig.symbol + ' 这条策略？此操作不可撤销。')) return;
      State.signals = State.signals.filter(s => s.id !== id);
      persistSignals();
      renderAll();
      toast('策略已删除');
    }
  });

  list.addEventListener('change', e => {
    const sel = e.target.closest('[data-status]');
    if (!sel) return;
    const sig = State.signals.find(s => s.id === sel.getAttribute('data-status'));
    if (!sig) return;
    sig.status = sel.value;
    if (CLOSED.includes(sig.status)) {
      const p = currentPrice(sig);
      sig.closed_price = p !== null ? p : Number(sig.entry_price);
      sig.realized_pnl = calcPnl(sig, sig.closed_price);
    } else {
      sig.closed_price = null;
      sig.realized_pnl = null;
    }
    persistSignals();
    renderAll();
    toast('状态已更新为「' + sig.status + '」');
  });

  /* 管理员入口 */
  document.getElementById('admin-entry').addEventListener('click', () => {
    document.getElementById('login-pwd').value = '';
    document.getElementById('login-err').textContent = '';
    showMask('login-mask');
    setTimeout(() => document.getElementById('login-pwd').focus(), 50);
  });
  document.getElementById('login-cancel').addEventListener('click', () => hideMask('login-mask'));
  document.getElementById('login-ok').addEventListener('click', () => {
    if (document.getElementById('login-pwd').value === ADMIN_PASSWORD) {
      State.admin = true;
      hideMask('login-mask');
      renderAll();
      refreshKeySource();
      refreshPricePanel();
      showMask('admin-mask');
      toast('已进入管理模式');
    } else {
      document.getElementById('login-err').textContent = '密码错误，请重试';
    }
  });
  document.getElementById('login-pwd').addEventListener('keydown', e => {
    if (e.key === 'Enter') document.getElementById('login-ok').click();
  });

  document.querySelectorAll('[data-close-mask]').forEach(btn => {
    btn.addEventListener('click', () => hideMask(btn.getAttribute('data-close-mask')));
  });
  document.querySelectorAll('.mask').forEach(mask => {
    mask.addEventListener('click', e => { if (e.target === mask) mask.hidden = true; });
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') document.querySelectorAll('.mask').forEach(m => { m.hidden = true; });
  });

  document.getElementById('exit-admin').addEventListener('click', () => {
    State.admin = false;
    hideMask('admin-mask');
    renderAll();
    toast('已退出管理模式');
  });

  /* Key */
  document.getElementById('save-key').addEventListener('click', () => {
    const v = document.getElementById('api-key-input').value.trim();
    if (!v) { lsSet(K.key, ''); toast('已清除已保存的 Key'); }
    else { lsSet(K.key, v); toast('Key 已保存到当前浏览器'); }
    refreshKeySource();
  });

  /* AI 发布 */
  document.getElementById('ai-parse-btn').addEventListener('click', async () => {
    const text = document.getElementById('post-text').value.trim();
    if (!text) { openAdminMsg('请先粘贴策略文字', true); return; }
    const btn = document.getElementById('ai-parse-btn');
    const label = document.getElementById('ai-parse-label');
    btn.disabled = true;
    label.textContent = 'AI 解析中…';
    openAdminMsg('正在调用 DeepSeek 解析点位，请稍候…', false);
    try {
      const parsed = await callDeepSeek(text);
      State.lastParsed = parsed;
      renderParseForm(parsed);
      showMask('parse-mask');
      openAdminMsg('解析完成，请在弹窗中确认或微调。', false);
    } catch (err) {
      openAdminMsg('解析失败：' + (err && err.message ? err.message : String(err)), true);
    } finally {
      btn.disabled = false;
      label.textContent = 'AI 智能解析并发布';
    }
  });

  document.getElementById('confirm-publish').addEventListener('click', () => {
    publishSignal(readParseForm());
  });

  /* 手动平仓 */
  document.getElementById('confirm-close').addEventListener('click', () => {
    const sig = State.signals.find(s => s.id === State.pendingCloseId);
    const price = Number(document.getElementById('close-price').value);
    if (!sig) return;
    if (!isFinite(price) || price <= 0) { toast('请输入有效平仓价'); return; }
    sig.status = '已平仓';
    sig.closed_price = price;
    sig.realized_pnl = calcPnl(sig, price);
    persistSignals();
    hideMask('close-mask');
    renderAll();
    toast('已锁定收益：' + fmtPct(sig.realized_pnl));
  });

  /* 手动现价 */
  document.getElementById('save-price').addEventListener('click', () => {
    const sym = document.getElementById('price-symbol').value;
    const val = Number(document.getElementById('price-value').value);
    if (!sym) return;
    if (!isFinite(val) || val <= 0) { toast('请输入有效价格'); return; }
    State.overrides[sym] = val;
    lsSet(K.prices, State.overrides);
    refreshPricePanel();
    updatePriceDom();
    toast(sym + ' 现价已设为 ' + fmtPrice(val));
  });
  document.getElementById('clear-price').addEventListener('click', () => {
    State.overrides = {};
    lsSet(K.prices, State.overrides);
    refreshPricePanel();
    updatePriceDom();
    toast('已清除全部手动报价');
  });

  /* 数据 */
  document.getElementById('export-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(State.signals, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'signals.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast('已导出 signals.json');
  });
  document.getElementById('reload-public').addEventListener('click', async () => {
    if (!confirm('将丢弃本地新增和修改，重新读取 signals.json，确定继续？')) return;
    State.signals = await loadSignalsFromJson();
    persistSignals();
    renderAll();
    refreshPricePanel();
    updateAllPrices();
    toast('已重新载入公开数据');
  });
}

/* ---------- 启动 ---------- */
async function init() {
  applyTheme();
  bindEvents();
  const cached = lsGet(K.signals, null);
  if (Array.isArray(cached) && cached.length) {
    State.signals = cached;
  } else {
    State.signals = await loadSignalsFromJson();
    persistSignals();
  }
  renderAll();
  refreshPricePanel();
  refreshKeySource();
  updateAllPrices();
  setInterval(updateAllPrices, 5000);
  setInterval(() => {
    document.getElementById('clock').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  }, 1000);
}

init();
