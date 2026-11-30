/* ============================================================
 * 鱼丸策略跟踪 · FISHBALL STRATEGY TRACKER
 * 主逻辑层：沿用原有主题切换 / DeepSeek 配置 / 行情引擎 / 数据结构
 * ============================================================ */
'use strict';

/* ---------- 常量（原有 key 保持不变，确保历史数据不丢） ---------- */
const K = {
  signals: 'st_signals_v1',
  theme: 'st_theme_v1',
  key: 'st_deepseek_key_v1',
  prices: 'st_price_overrides_v1',
  worker: 'fishball_worker_url_v1',
  migrated: 'fishball_migrated_v2'
};
// 0923 的 SHA-256 摘要：本地降级模式下不以明文写入公开源码
const LOCAL_PWD_HASH = '5df4de09309fadc804326572361795c3357927c51af508219e362ea727524661';
const CLOSED = FINAL_STATUSES;

const State = {
  signals: [],
  filter: '全部',
  admin: false,
  backend: '',
  backendInfo: null,
  pendingAction: null,
  theme: lsGet(K.theme, 'dark') === 'light' ? 'light' : 'dark',
  prices: {},
  overrides: lsGet(K.prices, {}) || {},
  expanded: new Set(),
  lastParsed: null,
  uploadContext: null,
  detailId: null,
  trackId: null,
  trackType: '',
  polling: false,
  reviewOpts: { group: 'ALL', direction: 'ALL', period: 'ALL', source: '' },
  filters: { symbol: '', direction: '', status: '', source: '', publisher: '', period: '' }
};

/* ---------- 基础工具 ---------- */
function lsGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); }
  catch (e) { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 隐私模式忽略 */ }
}
function esc(v) { return Core.esc(v); }
function fmtPrice(p) { return Core.fmtPrice(p); }
function fmtPct(p) { return Core.fmtPct(p); }
function fmtTime(iso) { return Core.fmtTime(iso); }
function fmtDateTime(iso) { return Core.fmtDateTime(iso); }
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 3000);
}
function showMask(id) { document.getElementById(id).hidden = false; }
function hideMask(id) { document.getElementById(id).hidden = true; }
function setMsg(id, text, isError) {
  const el = document.getElementById(id);
  el.textContent = text || '';
  el.className = 'text-[11px] mb-2 ' + (text ? (isError ? 't-down' : 't-up') : 'hidden');
}
function persistSignals() { lsSet(K.signals, State.signals); }
function getApiKey() {
  const saved = lsGet(K.key, '');
  if (saved) return String(saved).trim();
  return window.__LOCAL_DEV_DEEPSEEK_KEY__ ? String(window.__LOCAL_DEV_DEEPSEEK_KEY__).trim() : '';
}
function statusClass(s) {
  if (s === STATUS.WAITING || s === STATUS.PENDING_REVIEW || s === STATUS.TRIGGERED) return 'st-wait';
  if (s === STATUS.POSITION || s === STATUS.PARTIAL_TP) return 'st-open';
  if (s === STATUS.TP) return 'st-tp';
  if (s === STATUS.SL) return 'st-sl';
  return 'st-closed';
}
function typeClass(sig) {
  if (sig.asset_type === 'us_stock_token') return 'tag-stock';
  if (sig.asset_type === 'other') return 'tag-alt';
  return MAINSTREAM.indexOf(sig.symbol) >= 0 ? 'tag-crypto' : 'tag-alt';
}
function currentPrice(sig) {
  if (!sig) return null;
  const ov = State.overrides[sig.symbol];
  if (ov !== undefined && ov !== '' && !isNaN(Number(ov))) return Number(ov);
  return State.prices[sig.symbol] ? State.prices[sig.symbol].price : null;
}
function findSig(id) { return State.signals.find(s => s.id === id); }
function logEvent(sig, type, note, data) {
  if (!sig) return;
  if (!Array.isArray(sig.events)) sig.events = [];
  sig.events.push({ type: type, at: new Date().toISOString(), note: note || '', data: data || null });
  sig.updated_at = new Date().toISOString();
}

/* ============================================================
 * 主题切换：完整保留原有逻辑与持久化
 * ============================================================ */
function applyTheme() {
  document.documentElement.setAttribute('data-theme', State.theme);
  document.querySelector('meta[name="theme-color"]').setAttribute('content', State.theme === 'dark' ? '#0b0e14' : '#f3f5f9');
  const icon = document.getElementById('theme-icon');
  icon.innerHTML = State.theme === 'dark'
    ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'
    : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
}

/* ============================================================
 * 服务端代理（可选）：Cloudflare Worker
 * ============================================================ */
function apiBase() { return State.backend.replace(/\/$/, ''); }
function apiFetch(path, options) {
  const opt = Object.assign({ credentials: 'include' }, options || {});
  return fetch(apiBase() + path, opt);
}
async function apiJson(path, body) {
  const res = await apiFetch(path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error('服务端返回异常：' + text.slice(0, 160)); }
  if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
  return json;
}
async function detectBackend() {
  const url = String(lsGet(K.worker, '') || '').trim().replace(/\/$/, '');
  if (!url) return;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(url + '/api/health', { signal: ctrl.signal });
    clearTimeout(timer);
    const j = await res.json();
    if (res.ok && j && j.mode === 'server') {
      State.backend = url;
      State.backendInfo = j;
      try {
        const s = await apiJson('/api/session');
        State.admin = !!s.authenticated;
      } catch (e) { State.admin = false; }
    }
  } catch (e) {
    State.backendInfo = { error: '代理不可达：' + (e && e.message ? e.message : String(e)) };
  }
  const badge = document.getElementById('backend-badge');
  if (badge) badge.textContent = State.backend ? '服务端验证' : '本地模式';
}

/* ============================================================
 * 权限：Worker 服务端会话 或 本地摘要门槛
 * ============================================================ */
async function sha256(text) {
  if (!window.crypto || !crypto.subtle) throw new Error('密码验证需要 HTTPS 或 localhost 环境');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function verifyPassword(input) {
  if (State.backend) {
    const r = await apiJson('/api/auth', { password: input });
    return !!r.ok;
  }
  const hash = await sha256(input);
  return hash === LOCAL_PWD_HASH;
}
function requireAdmin(action) {
  if (State.admin) { if (typeof action === 'function') action(); return true; }
  State.pendingAction = typeof action === 'function' ? action : null;
  const el = document.getElementById('login-pwd');
  el.value = '';
  document.getElementById('login-err').textContent = '';
  document.getElementById('login-mode').textContent = State.backend
    ? '服务端验证模式：密码由 Worker 环境变量校验'
    : '本地门槛模式：仅作操作门槛，无法阻止技术人员绕过源码';
  showMask('login-mask');
  setTimeout(() => el.focus(), 50);
  return false;
}
async function doLogin() {
  const input = document.getElementById('login-pwd').value;
  try {
    const ok = await verifyPassword(input);
    if (!ok) { document.getElementById('login-err').textContent = '密码错误，请重新输入'; return; }
    State.admin = true;
    hideMask('login-mask');
    toast(State.backend ? '已通过服务端验证' : '已进入管理模式（本地门槛）');
    renderAll();
    const action = State.pendingAction;
    State.pendingAction = null;
    if (action) action();
  } catch (e) {
    document.getElementById('login-err').textContent = e && e.message ? e.message : String(e);
  }
}
async function doLogout() {
  if (State.backend) { try { await apiFetch('/api/logout', { method: 'POST' }); } catch (e) { /* ignore */ } }
  State.admin = false;
  renderAll();
  toast('已退出管理模式');
}

/* ============================================================
 * 数据加载与迁移（旧数据绝不删除）
 * ============================================================ */
async function loadSignalsFromJson() {
  try {
    const res = await fetch('./signals.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (Array.isArray(data)) return data;
  } catch (e) { /* file:// CORS 属正常 */ }
  return [];
}
async function loadData() {
  const cached = lsGet(K.signals, null);
  const raw = Array.isArray(cached) ? cached : await loadSignalsFromJson();
  const migrated = Core.migrateSignals(raw);
  const changed = JSON.stringify(migrated) !== JSON.stringify(raw);
  State.signals = migrated;
  if (changed || !Array.isArray(cached)) persistSignals();
}

/* ============================================================
 * 行情引擎（沿用原有 OKX / Binance / Yahoo 兜底）
 * ============================================================ */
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
    if (j && j.code === '0' && j.data && j.data[0] && j.data[0].last) return { price: Number(j.data[0].last), source: 'OKX' };
  } catch (e) { /* 降级 */ }
  try {
    const j = await getJson('https://api.binance.com/api/v3/ticker/price?symbol=' + encodeURIComponent(symbol + 'USDT'));
    if (j && j.price) return { price: Number(j.price), source: 'Binance' };
  } catch (e) { /* 降级 */ }
  return null;
}
async function fetchTokenPrice(symbol) {
  try {
    const j = await getJson('https://fapi.binance.com/fapi/v1/ticker/price?symbol=' + encodeURIComponent(symbol + 'USDT'));
    if (j && j.price) return { price: Number(j.price), source: 'Binance 期货' };
  } catch (e) { /* 降级 */ }
  try {
    const j = await getJson('https://www.okx.com/api/v5/market/ticker?instId=' + encodeURIComponent(symbol + '-USDT-SWAP'));
    if (j && j.code === '0' && j.data && j.data[0] && j.data[0].last) return { price: Number(j.data[0].last), source: 'OKX Swap' };
  } catch (e) { /* 降级 */ }
  try {
    const j = await getJson('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) + '?interval=1d&range=1d', 4000);
    const p = j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta && j.chart.result[0].meta.regularMarketPrice;
    if (p) return { price: Number(p), source: 'Yahoo' };
  } catch (e) { /* 降级 */ }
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
function priceLabel(sig) {
  const sym = sig.symbol;
  const ov = State.overrides[sym];
  if (ov !== undefined && ov !== '' && !isNaN(Number(ov))) return fmtPrice(ov) + ' ·手动';
  if (State.prices[sym]) return fmtPrice(State.prices[sym].price) + ' ·' + State.prices[sym].source;
  return '暂无自动报价';
}
function updatePriceDom() {
  document.querySelectorAll('[data-price]').forEach(el => {
    const sig = findSig(el.getAttribute('data-price'));
    if (!sig) return;
    const has = currentPrice(sig) !== null;
    el.textContent = priceLabel(sig);
    el.className = has ? 'text-[13px] font-semibold num t-main' : 'text-[11px] font-semibold t-faint';
  });
  document.querySelectorAll('[data-pnl]').forEach(el => {
    const sig = findSig(el.getAttribute('data-pnl'));
    if (!sig) return;
    if (!Core.isTraded(sig)) {
      el.textContent = '未入场';
      el.style.color = 'var(--text-faint)';
      return;
    }
    let p, suffix = '';
    if (Core.isFinished(sig)) { p = Core.realized(sig); suffix = ' 已锁定'; }
    else { p = Core.calcPnl(sig, currentPrice(sig)); }
    if (p === null) { el.textContent = '--'; el.style.color = 'var(--text-faint)'; }
    else { el.textContent = fmtPct(p) + suffix; el.style.color = p > 0 ? 'var(--up)' : (p < 0 ? 'var(--down)' : 'var(--text-dim)'); }
  });
}

/* ============================================================
 * 渲染：统计 / 卡片 / 列表
 * ============================================================ */
function renderStats() {
  const o = Core.computeOverview(State.signals);
  document.getElementById('stat-total').textContent = o.total;
  document.getElementById('stat-waiting').textContent = o.waiting;
  document.getElementById('stat-open').textContent = o.positions;
  document.getElementById('stat-finished').textContent = o.finished;
  document.getElementById('stat-win').textContent = o.winRate === null ? '--' : o.winRate.toFixed(0) + '%';
  const roi = document.getElementById('stat-roi');
  roi.textContent = o.cumulativeRoi === null ? '--' : fmtPct(o.cumulativeRoi);
  roi.style.color = o.cumulativeRoi === null ? 'var(--text)' : (o.cumulativeRoi > 0 ? 'var(--up)' : (o.cumulativeRoi < 0 ? 'var(--down)' : 'var(--text)'));
}
function renderFilter() {
  const items = ['全部', STATUS.WAITING, STATUS.POSITION, '已完结', STATUS.TP, STATUS.SL];
  document.getElementById('filterbar').innerHTML = items.map(x =>
    '<button class="pill ' + (State.filter === x ? 'active' : '') + '" data-filter="' + esc(x) + '">' + esc(x) + '</button>'
  ).join('');
}
function filteredHome() {
  if (State.filter === '全部') return State.signals.filter(s => !s.archived);
  if (State.filter === '已完结') return State.signals.filter(s => s.status === STATUS.TP || s.status === STATUS.SL || s.status === STATUS.MANUAL_CLOSE);
  return State.signals.filter(s => s.status === State.filter && !s.archived);
}
function cardHtml(s) {
  const isLong = s.direction === 'LONG';
  const tpText = s.tp && s.tp.length ? s.tp.map(fmtPrice).join(' / ') : '--';
  const trigger = s.entry_trigger ? esc(s.entry_trigger) : (s.timeframe ? esc(s.timeframe) + '级别' : '暂无触发条件');
  const actual = Core.isTraded(s) ? fmtPrice(Core.effectiveEntry(s)) : '未记录成交';
  const entry = s.entry_price ? fmtPrice(s.entry_price) : '--';
  const tf = s.timeframe ? '<span class="tag tag-alt">' + esc(s.timeframe) + '</span>' : '';
  return '<article class="card p-3.5" data-card="' + esc(s.id) + '">' +
    '<div class="flex items-start justify-between gap-2">' +
      '<div class="min-w-0">' +
        '<div class="flex items-center gap-1.5 flex-wrap">' +
          '<span class="text-[16px] font-bold tracking-wide">' + esc(s.symbol || '--') + (s.asset_type === 'crypto' ? '/USDT' : '') + '</span>' +
          '<span class="tag ' + typeClass(s) + '">' + Core.typeLabel(s) + '</span>' +
          '<span class="tag ' + (isLong ? 'tag-long' : 'tag-short') + '">' + (isLong ? '做多' : (s.direction === 'SHORT' ? '做空' : '未知')) + '</span>' + tf +
        '</div>' +
        '<div class="text-[10px] t-faint mt-1">' + (s.source ? esc(s.source) + ' · ' : '') + '发布 ' + esc(fmtTime(s.created_at)) + '</div>' +
      '</div>' +
      '<span class="st ' + statusClass(s.status) + '">' + esc(s.status) + '</span>' +
    '</div>' +
    '<div class="flex items-end justify-between mt-3 pb-3" style="border-bottom:1px dashed var(--border)">' +
      '<div class="min-w-0"><div class="text-[10px] t-dim mb-1">当前价格</div><div class="text-[13px] font-semibold t-faint" data-price="' + esc(s.id) + '">--</div></div>' +
      '<div class="text-right shrink-0"><div class="text-[10px] t-dim mb-1">' + (Core.isFinished(s) ? '最终收益' : '浮动收益') + '</div><div class="text-[19px] font-bold num" data-pnl="' + esc(s.id) + '">--</div></div>' +
    '</div>' +
    '<div class="grid grid-cols-2 md:grid-cols-4 gap-2 mt-3 text-center">' +
      '<div class="soft rounded-lg py-2 px-1"><div class="text-[9px] t-dim">计划入场</div><div class="text-[11px] font-bold num mt-0.5">' + entry + '</div></div>' +
      '<div class="soft rounded-lg py-2 px-1"><div class="text-[9px] t-dim">实际成交</div><div class="text-[11px] font-bold num mt-0.5 ' + (Core.isTraded(s) ? 't-accent' : 't-faint') + '">' + actual + '</div></div>' +
      '<div class="soft rounded-lg py-2 px-1"><div class="text-[9px] t-dim">止盈 TP</div><div class="text-[10px] font-bold num t-up mt-1">' + esc(tpText) + '</div></div>' +
      '<div class="soft rounded-lg py-2 px-1"><div class="text-[9px] t-dim">止损 SL</div><div class="text-[11px] font-bold num t-down mt-0.5">' + (s.sl ? fmtPrice(s.sl) : '--') + '</div></div>' +
    '</div>' +
    '<div class="mt-3 text-[11px] leading-relaxed t-dim"><span class="t-accent font-bold">触发条件 · </span>' + trigger + '</div>' +
    (s.trade_logic ? '<div class="mt-1.5 text-[11px] leading-relaxed t-dim"><span class="t-accent font-bold">核心逻辑 · </span>' + esc(s.trade_logic) + '</div>' : '') +
    '<div class="flex items-center gap-2 mt-2.5 flex-wrap">' +
      '<button class="text-[10px] t-accent" data-detail="' + esc(s.id) + '">查看详情 →</button>' +
      '<button class="text-[10px] t-faint" data-toggle="' + esc(s.id) + '">' + (State.expanded.has(s.id) ? '收起原文 ▲' : '展开原文 ▼') + '</button>' +
      (State.admin ? '<button class="text-[10px] t-faint" data-track="' + esc(s.id) + '">更新状态</button>' : '') +
    '</div>' +
    '<div class="raw text-[11px] leading-relaxed t-dim mt-2 soft rounded-lg p-2.5"' + (State.expanded.has(s.id) ? '' : ' hidden') + ' id="raw-' + esc(s.id) + '">' + esc(s.raw_text || '') + '</div>' +
  '</article>';
}
function renderCards(target, list) {
  const root = document.getElementById(target);
  if (!root) return;
  if (!list.length) { root.innerHTML = '<div class="card p-8 text-center t-faint text-xs col-span-full">暂无符合条件的策略</div>'; return; }
  root.innerHTML = list.map(cardHtml).join('');
  updatePriceDom();
}
function renderAll() {
  renderStats();
  renderFilter();
  renderCards('signal-list', filteredHome());
  renderManage();
  renderPending();
  renderPositions();
  renderReview();
  renderAnalytics();
  renderSettings();
  const badge = document.getElementById('admin-badge');
  badge.style.display = State.admin ? '' : 'none';
}

/* ============================================================
 * 路由与视图
 * ============================================================ */
function route() {
  const name = (location.hash || '#/home').replace(/^#\/?/, '') || 'home';
  const valid = ['home', 'strategies', 'pending', 'positions', 'review', 'analytics', 'settings'];
  const view = valid.indexOf(name) >= 0 ? name : 'home';
  document.querySelectorAll('.view').forEach(v => { v.hidden = true; });
  const el = document.getElementById('view-' + view);
  if (el) el.hidden = false;
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active', a.getAttribute('data-nav') === view));
  if (window.innerWidth < 768) document.getElementById('main-nav').style.display = 'none';
  window.scrollTo({ top: 0, behavior: 'instant' });
}

/* ============================================================
 * 策略管理 / 等待 / 持仓
 * ============================================================ */
function renderManageFilters() {
  const sel = (key, label, options) =>
    '<div><label class="field-label">' + label + '</label><select class="field" data-mfilter="' + key + '">' +
    '<option value="">全部</option>' + options.map(o => '<option value="' + esc(o) + '"' + (State.filters[key] === o ? ' selected' : '') + '>' + esc(o) + '</option>').join('') + '</select></div>';
  const syms = Array.from(new Set(State.signals.map(s => s.symbol).filter(Boolean))).sort();
  const sources = Array.from(new Set(State.signals.map(s => s.source).filter(Boolean))).sort();
  const pubs = Array.from(new Set(State.signals.map(s => s.publisher).filter(Boolean))).sort();
  document.getElementById('manage-filters').innerHTML =
    sel('symbol', '交易品种', syms) +
    sel('direction', '方向', ['LONG', 'SHORT']) +
    sel('status', '状态', ALL_STATUS) +
    sel('source', '来源', sources) +
    sel('publisher', '发布者', pubs) +
    sel('period', '发布时间', ['7D', '30D', '90D']);
}
function manageList() {
  return Core.applyFilters(State.signals, {
    group: 'ALL', direction: State.filters.direction, source: State.filters.source, period: State.filters.period
  }).filter(s => {
    if (State.filters.symbol && s.symbol !== State.filters.symbol) return false;
    if (State.filters.status && s.status !== State.filters.status) return false;
    if (State.filters.publisher && (s.publisher || '') !== State.filters.publisher) return false;
    return true;
  });
}
function renderManage() {
  renderManageFilters();
  const list = manageList();
  document.getElementById('manage-count').textContent = '共 ' + list.length + ' 条策略' + (State.admin ? ' · 管理模式' : ' · 只读模式');
  renderCards('manage-list', list);
}
function renderPending() {
  renderCards('pending-list', State.signals.filter(s => !s.archived && (s.status === STATUS.WAITING || s.status === STATUS.TRIGGERED)));
}
function renderPositions() {
  renderCards('positions-list', State.signals.filter(s => !s.archived && (s.status === STATUS.POSITION || s.status === STATUS.PARTIAL_TP)));
}

/* ============================================================
 * 历史复盘与数据分析
 * ============================================================ */
function renderReviewFilters() {
  const o = State.reviewOpts;
  const sel = (key, options, labels) =>
    '<select class="field" style="width:auto;min-width:96px;padding:6px 26px 6px 10px;font-size:11px" data-ropt="' + key + '">' +
    options.map((v, i) => '<option value="' + esc(v) + '"' + (o[key] === v ? ' selected' : '') + '>' + esc(labels[i]) + '</option>').join('') + '</select>';
  const sources = Array.from(new Set(State.signals.map(s => s.source).filter(Boolean)));
  document.getElementById('review-filters').innerHTML =
    sel('group', ['ALL', 'BTC', 'ETH', 'OTHER'], ['全部品种', 'BTC', 'ETH', '其他品种']) +
    sel('direction', ['ALL', 'LONG', 'SHORT'], ['全部方向', '做多', '做空']) +
    sel('period', ['ALL', '7D', '30D', '90D'], ['全部时间', '近7天', '近30天', '近90天']) +
    sel('source', [''].concat(sources), ['全部来源'].concat(sources));
}
function renderReview() {
  renderReviewFilters();
  const st = Core.computeStats(State.signals, State.reviewOpts);
  const items = [
    ['总策略数', st.total, ''], ['已完成', st.finished, ''],
    ['盈利 / 亏损', st.wins + ' / ' + st.losses, ''], ['历史胜率', st.winRate === null ? '--' : st.winRate.toFixed(1) + '%', st.winRate === null ? '' : (st.winRate >= 50 ? 't-up' : 't-down')],
    ['平均盈利', st.avgWin === null ? '--' : fmtPct(st.avgWin), st.avgWin === null ? '' : 't-up'],
    ['平均亏损', st.avgLoss === null ? '--' : '-' + fmtPct(st.avgLoss).replace('+', ''), st.avgLoss === null ? '' : 't-down'],
    ['盈亏比', st.profitFactor === null ? '--' : st.profitFactor.toFixed(2), ''],
    ['累计收益', st.cumulative === null ? '--' : fmtPct(st.cumulative), st.cumulative === null ? '' : (st.cumulative > 0 ? 't-up' : 't-down')],
    ['最大回撤', st.maxDrawdown === null ? '--' : '-' + st.maxDrawdown.toFixed(2) + '%', st.maxDrawdown ? 't-down' : ''],
    ['平均持仓时间', st.avgHoldHours === null ? '--' : (st.avgHoldHours < 24 ? st.avgHoldHours.toFixed(1) + ' 小时' : (st.avgHoldHours / 24).toFixed(1) + ' 天'), ''],
    ['未入场策略', st.unentered, 't-faint'], ['计入统计', st.counted, 't-faint']
  ];
  document.getElementById('review-stats').innerHTML = items.map(x =>
    '<div class="card px-3.5 py-3"><div class="text-[10px] t-dim mb-1">' + esc(x[0]) + '</div><div class="text-lg font-bold num ' + x[2] + '">' + esc(x[1]) + '</div></div>'
  ).join('');
  const list = Core.applyFilters(State.signals, State.reviewOpts).filter(Core.isFinished);
  renderCards('review-list', list);
}
function renderAnalytics() {
  const groups = [
    { title: '按品种', rows: Core.groupBreakdown(State.signals, s => s.symbol === 'BTC' ? 'BTC' : (s.symbol === 'ETH' ? 'ETH' : '其他'), {}) },
    { title: '按交易方向', rows: Core.groupBreakdown(State.signals, s => s.direction === 'LONG' ? '做多' : (s.direction === 'SHORT' ? '做空' : '未知'), {}) },
    { title: '按策略来源', rows: Core.groupBreakdown(State.signals, s => s.source || '未标注', {}) },
    { title: '按发布时间段', rows: [
      { key: '近7天', stats: Core.computeStats(State.signals, { period: '7D' }) },
      { key: '近30天', stats: Core.computeStats(State.signals, { period: '30D' }) },
      { key: '近90天', stats: Core.computeStats(State.signals, { period: '90D' }) },
      { key: '全部', stats: Core.computeStats(State.signals, {}) }
    ] }
  ];
  document.getElementById('analytics-groups').innerHTML = groups.map(g =>
    '<div class="card p-3.5"><div class="text-[12px] font-bold mb-2">' + esc(g.title) + '</div>' +
    (g.rows.length ? '<div class="overflow-x-auto"><table class="w-full text-[11px]"><thead><tr class="t-dim text-left">' +
      '<th class="py-1.5">分组</th><th>策略</th><th>已成交</th><th>胜率</th><th>累计收益</th><th>盈亏比</th></tr></thead><tbody>' +
      g.rows.map(r => '<tr class="bd" style="border-top:1px solid var(--border)"><td class="py-1.5 font-bold">' + esc(r.key) + '</td><td>' + r.stats.total + '</td><td>' + r.stats.counted + '</td><td>' + (r.stats.winRate === null ? '--' : r.stats.winRate.toFixed(0) + '%') + '</td><td class="' + (r.stats.cumulative === null ? '' : (r.stats.cumulative > 0 ? 't-up' : 't-down')) + '">' + (r.stats.cumulative === null ? '--' : fmtPct(r.stats.cumulative)) + '</td><td>' + (r.stats.profitFactor === null ? '--' : r.stats.profitFactor.toFixed(2)) + '</td></tr>').join('') +
      '</tbody></table></div>' : '<div class="text-[11px] t-faint">暂无数据</div>') + '</div>'
  ).join('');
}
function renderSettings() {
  const saved = lsGet(K.key, '');
  const worker = lsGet(K.worker, '');
  document.getElementById('key-source').textContent = saved ? '已保存（本地浏览器）' : (window.__LOCAL_DEV_DEEPSEEK_KEY__ ? '已加载本地联调 Key' : '未设置');
  document.getElementById('api-key-input').value = saved || '';
  document.getElementById('worker-url-input').value = worker || '';
  document.getElementById('ai-mode').textContent = State.backend ? '服务端代理（Key 不进浏览器）' : '浏览器直连 DeepSeek';
  const notice = document.getElementById('security-notice');
  if (State.backend) {
    notice.innerHTML = '<div class="text-[12px] font-bold t-up mb-1">服务端验证已启用</div><div class="text-[10px] t-dim leading-relaxed">密码由 Cloudflare Worker 环境变量校验，会话通过 HttpOnly Cookie 维持；DeepSeek Key 保留在服务端，公开前端不含管理员密码与 API Key。</div>' +
      (State.backendInfo && State.backendInfo.error ? '<div class="text-[10px] t-down mt-1">' + esc(State.backendInfo.error) + '</div>' : '') +
      (State.admin ? '<button class="btn btn-sm mt-2" data-action="exit-admin">退出管理模式</button>' : '');
  } else {
    notice.innerHTML = '<div class="text-[12px] font-bold t-down mb-1">当前为本地门槛模式</div><div class="text-[10px] t-dim leading-relaxed">纯前端部署没有服务端，密码无法安全保存：源码中只存放 0923 的摘要，且校验在浏览器完成。技术熟练者可以绕过，这只能作为操作门槛，不能作为真实安全边界。DeepSeek Key 保存在你的浏览器 localStorage，不会进入公开代码。需要真正的服务端验证，请部署仓库内的 worker.js 并在上方填入代理地址。</div>';
  }
  document.getElementById('data-summary').textContent = '当前共 ' + State.signals.length + ' 条策略，其中 ' + State.signals.filter(Core.isCountedTrade).length + ' 条计入交易统计。';
  refreshPricePanel();
}
function refreshPricePanel() {
  const syms = Array.from(new Set(State.signals.map(s => s.symbol).filter(Boolean))).sort();
  const sel = document.getElementById('price-symbol');
  const old = sel.value;
  sel.innerHTML = syms.map(s => '<option value="' + esc(s) + '">' + esc(s) + '</option>').join('');
  if (syms.indexOf(old) >= 0) sel.value = old;
  const entries = Object.entries(State.overrides).filter(([k, v]) => v !== '' && v !== null && v !== undefined);
  document.getElementById('price-list').textContent = entries.length
    ? '手动报价：' + entries.map(([k, v]) => k + ' ' + fmtPrice(v)).join(' · ')
    : '暂无手动报价';
}

/* ============================================================
 * DeepSeek 解析（沿用原有 API 配置）
 * ============================================================ */
async function callDeepSeek(text) {
  let obj;
  if (State.backend) {
    const r = await apiJson('/api/parse', { text: text });
    obj = r.data;
  } else {
    const key = getApiKey();
    if (!key) throw new Error('请先在系统设置中填写 DeepSeek API Key，或配置服务端代理');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    let res;
    try {
      res = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [{ role: 'system', content: Core.SYSTEM_PROMPT }, { role: 'user', content: text }],
          response_format: { type: 'json_object' }, temperature: 0.1, stream: false
        }),
        signal: ctrl.signal
      });
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('请求超时（60 秒），请稍后重试');
      throw new Error('网络请求失败：' + (e && e.message ? e.message : String(e)));
    } finally { clearTimeout(timer); }
    const raw = await res.text();
    if (!res.ok) throw new Error('API ' + res.status + '：' + raw.slice(0, 200));
    let json;
    try { json = JSON.parse(raw); } catch (e) { throw new Error('API 返回不是合法 JSON'); }
    const content = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    if (!content) throw new Error('API 返回内容为空');
    const cleaned = String(content).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    try { obj = JSON.parse(cleaned); } catch (e) { throw new Error('AI 输出不是合法 JSON：' + cleaned.slice(0, 200)); }
  }
  const normalized = Core.normalizeParsed(obj, text);
  normalized.__ai_raw = obj;
  return normalized;
}
function parseField(f) { return document.querySelector('#parse-form [data-f="' + f + '"]'); }
function renderParseForm(d) {
  const warn = document.getElementById('parse-warn');
  warn.className = d.should_enter ? 'hidden' : 'text-[11px] t-down card p-3 mb-3';
  warn.textContent = d.should_enter ? '' : ('未识别到明确交易策略：' + (d.reason_if_not || '缺少方向、入场价或止损止盈信息。') + ' 禁止保存。');
  const opt = (vals, cur) => vals.map(v => '<option value="' + v[0] + '"' + (cur === v[0] ? ' selected' : '') + '>' + v[1] + '</option>').join('');
  const f = (label, key, type, value, extra) =>
    '<div><label class="field-label">' + label + '</label><input class="field ' + (extra || '') + '" ' + (type ? 'type="' + type + '" ' : '') + 'data-f="' + key + '" value="' + esc(value) + '" /></div>';
  document.getElementById('parse-form').innerHTML =
    '<div class="grid grid-cols-2 gap-2.5">' +
      f('交易品种', 'symbol', '', d.symbol, 'num') +
      '<div><label class="field-label">资产类型</label><select class="field" data-f="asset_type">' + opt([['crypto', '加密币'], ['us_stock_token', '美股代币'], ['other', '其他']], d.asset_type) + '</select></div>' +
      '<div><label class="field-label">方向</label><select class="field" data-f="direction">' + opt([['LONG', '做多 LONG'], ['SHORT', '做空 SHORT'], ['UNKNOWN', '未知']], d.direction) + '</select></div>' +
      f('交易周期', 'timeframe', '', d.timeframe) +
      f('计划入场价（非成交价）', 'entry_price', 'number', d.entry_price, 'num') +
      f('入场价格区间', 'entry_zone', '', d.entry_zone, 'num') +
    '</div>' +
    '<div class="mt-2.5"><label class="field-label">入场触发条件</label><input class="field" data-f="entry_trigger" value="' + esc(d.entry_trigger) + '" placeholder="如：先跌破再收回，收盘站上确认" /></div>' +
    '<div class="mt-2.5"><label class="field-label">入场方式</label><input class="field" data-f="entry_mode" value="' + esc(d.entry_mode) + '" placeholder="如：右侧确认入场，不提前挂单" /></div>' +
    '<div class="grid grid-cols-2 gap-2.5 mt-2.5">' +
      f('止损价格', 'sl', 'number', d.sl, 'num') +
      '<div><label class="field-label">止盈目标（逗号分隔）</label><input class="field num" data-f="tp" value="' + esc((d.tp || []).join(', ')) + '" /></div>' +
      f('杠杆倍数（0=未知）', 'leverage', 'number', d.leverage, 'num') +
      f('仓位建议', 'position_size', '', d.position_size) +
    '</div>' +
    '<div class="mt-2.5"><label class="field-label">交易逻辑</label><textarea class="field" rows="2" data-f="trade_logic">' + esc(d.trade_logic) + '</textarea></div>' +
    '<div class="mt-2.5"><label class="field-label">策略失效条件</label><input class="field" data-f="invalidation" value="' + esc(d.invalidation) + '" /></div>' +
    '<div class="grid grid-cols-2 gap-2.5 mt-2.5">' +
      f('策略来源', 'source', '', d.source || (State.uploadContext ? State.uploadContext.source : '')) +
      f('发布者', 'publisher', '', State.uploadContext ? State.uploadContext.publisher : '') +
      f('原始发布时间', 'published_at', '', d.published_at || (State.uploadContext ? State.uploadContext.published_at : '')) +
      '<div><label class="field-label">备注</label><input class="field" data-f="note" value="' + esc(State.uploadContext ? State.uploadContext.note : '') + '" /></div>' +
    '</div>' +
    (d.unknown_fields && d.unknown_fields.length ? '<div class="text-[10px] t-faint mt-2">AI 标记为未知的字段：' + esc(d.unknown_fields.join('、')) + '</div>' : '') +
    '<div class="mt-2.5"><label class="field-label">原始策略文字（只读，完整保留）</label><textarea class="field" rows="4" readonly>' + esc(d.raw_text) + '</textarea></div>';
  document.getElementById('parse-confirm').disabled = !d.should_enter;
}
function readParseForm() {
  const get = f => { const el = parseField(f); return el ? el.value : ''; };
  const tp = String(get('tp')).split(/[,，\s]+/).map(Number).filter(x => isFinite(x) && x > 0);
  return {
    symbol: String(get('symbol')).trim().toUpperCase(),
    asset_type: get('asset_type'),
    direction: get('direction'),
    timeframe: String(get('timeframe')).trim(),
    entry_price: Number(get('entry_price')) || 0,
    entry_zone: String(get('entry_zone')).trim(),
    entry_trigger: String(get('entry_trigger')).trim(),
    entry_mode: String(get('entry_mode')).trim(),
    sl: Number(get('sl')) || 0,
    tp: tp,
    leverage: Number(get('leverage')) || 1,
    position_size: String(get('position_size')).trim(),
    trade_logic: String(get('trade_logic')).trim(),
    invalidation: String(get('invalidation')).trim(),
    source: String(get('source')).trim(),
    publisher: String(get('publisher')).trim(),
    published_at: String(get('published_at')).trim(),
    note: String(get('note')).trim()
  };
}
function diffEdits(ai, final) {
  const fields = ['symbol', 'asset_type', 'direction', 'timeframe', 'entry_price', 'entry_zone', 'entry_trigger', 'entry_mode', 'sl', 'tp', 'leverage', 'position_size', 'trade_logic', 'invalidation', 'source', 'published_at'];
  const at = new Date().toISOString();
  return fields.filter(f => JSON.stringify(ai[f]) !== JSON.stringify(final[f])).map(f => ({ field: f, from: ai[f], to: final[f], at: at }));
}
function saveStrategy() {
  if (!State.admin) { requireAdmin(saveStrategy); return; }
  const d = readParseForm();
  if (!d.symbol || !d.entry_price) { toast('交易品种和计划入场价不能为空'); return; }
  const ai = State.lastParsed || {};
  const edits = diffEdits(ai, d);
  const sig = Core.migrateSignal({
    id: Core.uid(),
    symbol: d.symbol, asset_type: d.asset_type, direction: d.direction,
    status: STATUS.WAITING,
    timeframe: d.timeframe, entry_price: d.entry_price, entry_zone: d.entry_zone,
    entry_trigger: d.entry_trigger, entry_mode: d.entry_mode,
    actual_entry_price: 0, actual_entry_at: '',
    sl: d.sl, tp: d.tp, leverage: d.leverage, position_size: d.position_size,
    trade_logic: d.trade_logic, summary: d.trade_logic, invalidation: d.invalidation,
    source: d.source, publisher: d.publisher, note: d.note,
    raw_text: ai.raw_text || (State.uploadContext ? State.uploadContext.text : ''),
    ai_raw: ai.__ai_raw || null, ai_unknown_fields: ai.unknown_fields || [],
    edit_history: edits, events: [{ type: 'created', at: new Date().toISOString(), note: 'AI 解析后人工确认保存' }],
    created_at: d.published_at || new Date().toISOString(), published_at: d.published_at,
    closed_price: null, realized_pnl: null
  });
  State.signals.unshift(sig);
  persistSignals();
  hideMask('parse-mask');
  hideMask('upload-mask');
  State.filter = '全部';
  renderAll();
  toast('已保存：' + sig.symbol + ' · 状态为等待入场');
}

/* ============================================================
 * 上传流程
 * ============================================================ */
function openUpload() {
  requireAdmin(() => {
    document.getElementById('upload-text').value = '';
    document.getElementById('upload-source').value = '';
    document.getElementById('upload-publisher').value = '';
    document.getElementById('upload-published').value = '';
    document.getElementById('upload-note').value = '';
    document.getElementById('upload-file-name').textContent = '';
    setMsg('upload-msg', '');
    showMask('upload-mask');
    setTimeout(() => document.getElementById('upload-text').focus(), 50);
  });
}
async function startParse() {
  const text = document.getElementById('upload-text').value.trim();
  if (!text) { setMsg('upload-msg', '请先粘贴策略文字或选择 TXT / MD 文件', true); return; }
  State.uploadContext = {
    text: text,
    source: document.getElementById('upload-source').value.trim(),
    publisher: document.getElementById('upload-publisher').value.trim(),
    published_at: document.getElementById('upload-published').value.trim(),
    note: document.getElementById('upload-note').value.trim()
  };
  const btn = document.getElementById('upload-parse');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'AI 解析中…';
  setMsg('upload-msg', '正在调用 DeepSeek 解析策略参数，请稍候…', false);
  try {
    const parsed = await callDeepSeek(text);
    State.lastParsed = parsed;
    renderParseForm(parsed);
    hideMask('upload-mask');
    showMask('parse-mask');
    setMsg('upload-msg', '');
  } catch (e) {
    setMsg('upload-msg', '解析失败：' + (e && e.message ? e.message : String(e)), true);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

/* ============================================================
 * 详情与跟踪
 * ============================================================ */
function field(label, value, cls) {
  return '<div><div class="text-[9px] t-dim">' + esc(label) + '</div><div class="text-[11px] font-semibold mt-0.5 ' + (cls || '') + '">' + esc(value === null || value === undefined || value === '' || value === 0 ? '未知' : value) + '</div></div>';
}
function openDetail(id) {
  const s = findSig(id);
  if (!s) return;
  State.detailId = id;
  document.getElementById('detail-title').textContent = s.symbol + ' · ' + s.direction + ' · ' + s.status;
  document.getElementById('detail-sub').textContent = 'ID ' + s.id + ' · 更新于 ' + fmtDateTime(s.updated_at);
  const pnl = Core.isTraded(s) ? (Core.isFinished(s) ? Core.realized(s) : Core.calcPnl(s, currentPrice(s))) : null;
  document.getElementById('detail-body').innerHTML =
    '<div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-3">' +
      field('计划入场', s.entry_price ? fmtPrice(s.entry_price) : '未知') +
      field('实际成交', Core.effectiveEntry(s) ? fmtPrice(Core.effectiveEntry(s)) : '未入场', Core.effectiveEntry(s) ? 't-accent' : 't-faint') +
      field('止损', s.sl ? fmtPrice(s.sl) : '未知', 't-down') +
      field('当前 / 平仓价', s.closed_price ? fmtPrice(s.closed_price) : (currentPrice(s) !== null ? priceLabel(s) : '未知')) +
    '</div>' +
    '<div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-3">' +
      field('止盈目标', s.tp && s.tp.length ? s.tp.map(fmtPrice).join(' / ') : '未知', 't-up') +
      field('杠杆', s.leverage ? s.leverage + 'x' : '未知') +
      field('交易周期', s.timeframe) +
      field('收益率', pnl === null ? '未入场' : fmtPct(pnl), pnl === null ? 't-faint' : (pnl > 0 ? 't-up' : 't-down')) +
    '</div>' +
    '<div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mb-3">' +
      field('入场触发条件', s.entry_trigger) + field('入场方式', s.entry_mode) + field('仓位建议', s.position_size) +
      field('交易逻辑', s.trade_logic) + field('失效条件', s.invalidation) + field('策略来源', s.source) +
      field('发布者', s.publisher) + field('原始发布时间', s.published_at || fmtDateTime(s.created_at)) + field('备注', s.note) +
    '</div>' +
    '<div class="divider pt-3 mt-3"><div class="text-[11px] font-bold mb-1.5">原始策略文字</div><div class="raw text-[11px] t-dim soft rounded-lg p-3">' + esc(s.raw_text || '') + '</div></div>' +
    (s.edit_history && s.edit_history.length ? '<div class="divider pt-3 mt-3"><div class="text-[11px] font-bold mb-1.5">人工修改记录（' + s.edit_history.length + '）</div>' + s.edit_history.map(e => '<div class="text-[10px] t-dim mb-1">' + fmtDateTime(e.at) + ' · ' + esc(e.field) + '：' + esc(JSON.stringify(e.from)) + ' → ' + esc(JSON.stringify(e.to)) + '</div>').join('') + '</div>' : '') +
    (s.ai_raw ? '<details class="divider pt-3 mt-3"><summary class="text-[11px] font-bold cursor-pointer">AI 原始解析结果</summary><pre class="raw text-[10px] t-dim soft rounded-lg p-3 mt-2">' + esc(JSON.stringify(s.ai_raw, null, 2)) + '</pre></details>' : '') +
    '<div class="divider pt-3 mt-3"><div class="text-[11px] font-bold mb-2">操作记录</div>' +
      ((s.events && s.events.length) ? s.events.slice().reverse().map(e => '<div class="tl-item"><div class="text-[10px] t-main font-semibold">' + esc(e.type) + ' · ' + fmtDateTime(e.at) + '</div>' + (e.note ? '<div class="text-[10px] t-dim">' + esc(e.note) + '</div>' : '') + '</div>').join('') : '<div class="text-[10px] t-faint">暂无操作记录</div>') +
    '</div>' +
    (State.admin ? '<div class="divider pt-3 mt-3 flex flex-wrap gap-2">' +
      '<button class="btn btn-sm" data-track="' + esc(s.id) + '" data-type="price">更新现价</button>' +
      '<button class="btn btn-sm" data-track="' + esc(s.id) + '" data-type="enter">确认实际入场</button>' +
      '<button class="btn btn-sm" data-track="' + esc(s.id) + '" data-type="partial">部分止盈</button>' +
      '<button class="btn btn-sm" data-track="' + esc(s.id) + '" data-type="tp">全部止盈</button>' +
      '<button class="btn btn-sm" data-track="' + esc(s.id) + '" data-type="sl">确认止损</button>' +
      '<button class="btn btn-sm" data-track="' + esc(s.id) + '" data-type="close">手动平仓</button>' +
      '<button class="btn btn-sm" data-track="' + esc(s.id) + '" data-type="status">修改状态</button>' +
      '<button class="btn btn-sm" data-track="' + esc(s.id) + '" data-type="note">填写备注</button>' +
      '<button class="btn btn-sm" data-track="' + esc(s.id) + '" data-type="edit">编辑策略</button>' +
      '<button class="btn btn-sm" data-archive="' + esc(s.id) + '">' + (s.archived ? '取消归档' : '归档') + '</button>' +
      '<button class="btn btn-sm btn-danger" data-delete="' + esc(s.id) + '">删除</button>' +
    '</div>' : '<div class="text-[10px] t-faint mt-3">管理操作需通过权限验证</div>');
  showMask('detail-mask');
}
function openTrack(id, type) {
  requireAdmin(() => {
    const s = findSig(id);
    if (!s) return;
    State.trackId = id; State.trackType = type;
    const titles = { price: '更新当前价格', enter: '确认实际入场', partial: '记录部分止盈', tp: '确认全部止盈', sl: '确认止损', close: '手动平仓', status: '修改策略状态', note: '填写交易备注', edit: '编辑策略字段' };
    document.getElementById('track-title').textContent = titles[type] || '更新状态';
    document.getElementById('track-sub').textContent = s.symbol + ' · ' + s.status + (Core.isTraded(s) ? ' · 成交 ' + fmtPrice(Core.effectiveEntry(s)) : ' · 尚未记录成交');
    const priceDefault = currentPrice(s) !== null ? String(currentPrice(s)) : (s.entry_price ? String(s.entry_price) : '');
    let html = '';
    if (type === 'price') html = '<label class="field-label">当前价格</label><input id="track-value" type="number" step="any" class="field num" value="' + esc(priceDefault) + '" />';
    else if (type === 'enter') html = '<div class="text-[10px] t-down mb-3 card p-3">理论触发价不是实际成交价。请填写你真实成交的价格，系统将据此计算收益。</div><label class="field-label">实际成交价格</label><input id="track-value" type="number" step="any" class="field num" value="' + esc(priceDefault) + '" /><div class="mt-2"><label class="field-label">成交时间（选填）</label><input id="track-time" class="field" placeholder="留空则使用当前时间" /></div>';
    else if (['partial', 'tp', 'sl', 'close'].indexOf(type) >= 0) html = '<label class="field-label">成交价格</label><input id="track-value" type="number" step="any" class="field num" value="' + esc(priceDefault) + '" />';
    else if (type === 'status') html = '<label class="field-label">新状态</label><select id="track-value" class="field">' + ALL_STATUS.map(x => '<option value="' + esc(x) + '"' + (s.status === x ? ' selected' : '') + '>' + esc(x) + '</option>').join('') + '</select>';
    else if (type === 'note') html = '<label class="field-label">交易备注</label><textarea id="track-value" class="field" rows="5">' + esc(s.note || '') + '</textarea>';
    else if (type === 'edit') html = '<div class="grid grid-cols-2 gap-2">' +
      [['交易品种', 'symbol'], ['计划入场', 'entry_price'], ['止损', 'sl'], ['杠杆', 'leverage'], ['交易周期', 'timeframe'], ['入场触发条件', 'entry_trigger'], ['策略来源', 'source'], ['失效条件', 'invalidation']].map(([label, key]) =>
        '<div><label class="field-label">' + label + '</label><input class="field" data-edit="' + key + '" value="' + esc(s[key]) + '" /></div>').join('') +
      '</div><div class="mt-2"><label class="field-label">交易逻辑</label><textarea class="field" rows="3" data-edit="trade_logic">' + esc(s.trade_logic || '') + '</textarea></div>';
    document.getElementById('track-form').innerHTML = html +
      '<div class="flex gap-2 mt-4"><button class="btn flex-1" data-close-mask="track-mask">取消</button><button id="track-confirm" class="btn btn-primary flex-1">确认</button></div>';
    showMask('track-mask');
  });
}
function confirmTrack() {
  if (!State.admin) { requireAdmin(() => confirmTrack()); return; }
  const s = findSig(State.trackId);
  if (!s) return;
  const type = State.trackType;
  const v = document.getElementById('track-value') ? document.getElementById('track-value').value : '';
  const num = Number(v);
  if (['price', 'enter', 'partial', 'tp', 'sl', 'close'].indexOf(type) >= 0 && (!isFinite(num) || num <= 0)) { toast('请输入有效价格'); return; }
  if (type === 'price') {
    State.overrides[s.symbol] = num;
    lsSet(K.prices, State.overrides);
    toast(s.symbol + ' 现价已设为 ' + fmtPrice(num));
  } else if (type === 'enter') {
    if (Core.isTraded(s)) { toast('该策略已登记实际成交价，请勿重复确认'); return; }
    s.actual_entry_price = num;
    const t = document.getElementById('track-time').value.trim();
    s.actual_entry_at = t ? new Date(t).toISOString() : new Date().toISOString();
    s.status = STATUS.POSITION;
    logEvent(s, 'actual_entry', '实际成交价 ' + fmtPrice(num));
  } else if (type === 'partial') {
    if (!Core.isTraded(s)) { toast('请先确认实际入场'); return; }
    s.status = STATUS.PARTIAL_TP;
    logEvent(s, 'partial_tp', '部分止盈成交价 ' + fmtPrice(num));
  } else if (type === 'tp') {
    if (!Core.isTraded(s)) { toast('请先确认实际入场'); return; }
    s.status = STATUS.TP;
    s.closed_price = num;
    s.closed_at = new Date().toISOString();
    s.realized_pnl = Core.calcPnl(s, num);
    logEvent(s, 'take_profit', '全部止盈 ' + fmtPrice(num) + '，收益 ' + fmtPct(s.realized_pnl));
  } else if (type === 'sl') {
    if (!Core.isTraded(s)) { toast('请先确认实际入场'); return; }
    s.status = STATUS.SL;
    s.closed_price = num;
    s.closed_at = new Date().toISOString();
    s.realized_pnl = Core.calcPnl(s, num);
    logEvent(s, 'stop_loss', '止损成交 ' + fmtPrice(num) + '，收益 ' + fmtPct(s.realized_pnl));
  } else if (type === 'close') {
    if (!Core.isTraded(s)) { toast('请先确认实际入场'); return; }
    s.status = STATUS.MANUAL_CLOSE;
    s.closed_price = num;
    s.closed_at = new Date().toISOString();
    s.realized_pnl = Core.calcPnl(s, num);
    logEvent(s, 'manual_close', '手动平仓 ' + fmtPrice(num) + '，收益 ' + fmtPct(s.realized_pnl));
  } else if (type === 'status') {
    const old = s.status;
    s.status = v;
    if (Core.FINAL_STATUSES.indexOf(v) >= 0 && !s.closed_price) s.closed_price = currentPrice(s);
    if (Core.ACTIVE_STATUSES.indexOf(v) >= 0) { s.closed_price = null; s.closed_at = ''; s.realized_pnl = null; }
    logEvent(s, 'status_change', old + ' → ' + v);
  } else if (type === 'note') {
    const old = s.note || '';
    s.note = String(v);
    logEvent(s, 'note', '备注已更新');
    if (old !== s.note) s.edit_history.push({ field: 'note', from: old, to: s.note, at: new Date().toISOString() });
  } else if (type === 'edit') {
    const changes = [];
    document.querySelectorAll('#track-form [data-edit]').forEach(el => {
      const key = el.getAttribute('data-edit');
      const old = s[key];
      const val = ['entry_price', 'sl', 'leverage'].indexOf(key) >= 0 ? Number(el.value) || 0 : el.value.trim();
      if (JSON.stringify(old) !== JSON.stringify(val)) {
        changes.push({ field: key, from: old, to: val, at: new Date().toISOString() });
        s[key] = val;
      }
    });
    if (!changes.length) { toast('没有修改任何字段'); return; }
    s.edit_history = (s.edit_history || []).concat(changes);
    logEvent(s, 'edit', '编辑了 ' + changes.map(c => c.field).join('、'));
  }
  persistSignals();
  hideMask('track-mask');
  renderAll();
  openDetail(s.id);
  toast('已更新：' + (type === 'price' ? '现价' : s.status));
}

/* ============================================================
 * 事件绑定
 * ============================================================ */
function bindEvents() {
  document.getElementById('theme-btn').addEventListener('click', () => {
    State.theme = State.theme === 'dark' ? 'light' : 'dark';
    lsSet(K.theme, State.theme);
    applyTheme();
  });
  document.getElementById('menu-btn').addEventListener('click', () => {
    const nav = document.getElementById('main-nav');
    nav.style.display = nav.style.display === 'none' ? 'flex' : 'none';
  });
  window.addEventListener('hashchange', route);
  window.addEventListener('resize', () => {
    const nav = document.getElementById('main-nav');
    nav.style.display = window.innerWidth < 768 ? 'none' : '';
  });

  document.getElementById('filterbar').addEventListener('click', e => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    State.filter = btn.getAttribute('data-filter');
    renderFilter();
    renderCards('signal-list', filteredHome());
  });

  document.addEventListener('click', e => {
    const t = e.target;
    const detail = t.closest('[data-detail]');
    if (detail) { openDetail(detail.getAttribute('data-detail')); return; }
    const track = t.closest('[data-track]');
    if (track) { openTrack(track.getAttribute('data-track'), track.getAttribute('data-type') || 'status'); return; }
    const toggle = t.closest('[data-toggle]');
    if (toggle) {
      const id = toggle.getAttribute('data-toggle');
      const raw = document.getElementById('raw-' + id);
      if (State.expanded.has(id)) { State.expanded.delete(id); raw.hidden = true; toggle.textContent = '展开原文 ▼'; }
      else { State.expanded.add(id); raw.hidden = false; toggle.textContent = '收起原文 ▲'; }
      return;
    }
    const del = t.closest('[data-delete]');
    if (del) {
      const s = findSig(del.getAttribute('data-delete'));
      if (!s || !confirm('确定删除 ' + s.symbol + ' 这条策略？此操作不可撤销，建议先导出备份。')) return;
      State.signals = State.signals.filter(x => x.id !== s.id);
      persistSignals(); hideMask('detail-mask'); renderAll(); toast('策略已删除');
      return;
    }
    const arch = t.closest('[data-archive]');
    if (arch) {
      const s = findSig(arch.getAttribute('data-archive'));
      if (!s) return;
      s.archived = !s.archived;
      logEvent(s, 'archive', s.archived ? '已归档' : '取消归档');
      persistSignals(); renderAll(); openDetail(s.id); toast(s.archived ? '已归档' : '已取消归档');
      return;
    }
    const closeBtn = t.closest('[data-close-mask]');
    if (closeBtn) { hideMask(closeBtn.getAttribute('data-close-mask')); return; }
    if (t.closest('#upload-entry') || t.closest('[data-action="open-upload"]')) { openUpload(); return; }
    if (t.closest('[data-action="exit-admin"]')) { doLogout(); return; }
    if (t.closest('#track-confirm')) { confirmTrack(); return; }
  });

  document.getElementById('login-cancel').addEventListener('click', () => { hideMask('login-mask'); State.pendingAction = null; });
  document.getElementById('login-ok').addEventListener('click', doLogin);
  document.getElementById('login-pwd').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
  document.getElementById('upload-parse').addEventListener('click', startParse);
  document.getElementById('upload-file').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast('文件不能超过 2MB'); return; }
    document.getElementById('upload-file-name').textContent = file.name;
    document.getElementById('upload-text').value = await file.text();
  });
  document.getElementById('parse-confirm').addEventListener('click', saveStrategy);
  document.getElementById('parse-retry').addEventListener('click', async () => {
    if (!State.uploadContext) return;
    const btn = document.getElementById('parse-retry');
    btn.disabled = true; btn.textContent = '解析中…';
    try {
      const parsed = await callDeepSeek(State.uploadContext.text);
      State.lastParsed = parsed;
      renderParseForm(parsed);
      toast('已重新解析，请确认结果');
    } catch (err) { toast('重新解析失败：' + (err && err.message ? err.message : String(err))); }
    finally { btn.disabled = false; btn.textContent = '重新解析'; }
  });
  // track-confirm 由 openTrack 动态注入，使用事件委托而非初始化时直接绑定

  document.getElementById('save-key').addEventListener('click', () => {
    const v = document.getElementById('api-key-input').value.trim();
    lsSet(K.key, v);
    toast(v ? 'Key 已保存到当前浏览器' : '已清除已保存的 Key');
    renderSettings();
  });
  document.getElementById('save-worker').addEventListener('click', async () => {
    const v = document.getElementById('worker-url-input').value.trim().replace(/\/$/, '');
    lsSet(K.worker, v);
    toast(v ? '代理地址已保存，正在检测…' : '已清除代理地址');
    State.backend = ''; State.admin = false; State.backendInfo = null;
    await detectBackend();
    renderAll();
    toast(State.backend ? '服务端验证已连接' : (v ? '代理不可达，已回退本地模式' : '已回退本地模式'));
  });

  document.getElementById('manage-filters').addEventListener('change', e => {
    const sel = e.target.closest('[data-mfilter]');
    if (!sel) return;
    State.filters[sel.getAttribute('data-mfilter')] = sel.value;
    renderManage();
  });
  document.getElementById('review-filters').addEventListener('change', e => {
    const sel = e.target.closest('[data-ropt]');
    if (!sel) return;
    State.reviewOpts[sel.getAttribute('data-ropt')] = sel.value;
    renderReview();
  });
  document.getElementById('save-price').addEventListener('click', () => {
    const sym = document.getElementById('price-symbol').value;
    const val = Number(document.getElementById('price-value').value);
    if (!sym) return;
    if (!isFinite(val) || val <= 0) { toast('请输入有效价格'); return; }
    State.overrides[sym] = val; lsSet(K.prices, State.overrides);
    refreshPricePanel(); updatePriceDom(); toast(sym + ' 现价已设为 ' + fmtPrice(val));
  });
  document.getElementById('clear-price').addEventListener('click', () => {
    State.overrides = {}; lsSet(K.prices, State.overrides);
    refreshPricePanel(); updatePriceDom(); toast('已清除全部手动报价');
  });
  document.getElementById('export-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(State.signals, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'fishball-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast('备份已导出');
  });
  document.getElementById('import-json-btn').addEventListener('click', () => document.getElementById('import-json-file').click());
  document.getElementById('import-json-file').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    requireAdmin(async () => {
      try {
        const data = JSON.parse(await file.text());
        if (!Array.isArray(data)) throw new Error('备份文件应为数组');
        const backup = JSON.parse(JSON.stringify(State.signals));
        lsSet('fishball_last_backup_v1', backup);
        State.signals = Core.migrateSignals(data);
        persistSignals(); renderAll();
        toast('已导入 ' + State.signals.length + ' 条策略，原数据已本地备份');
      } catch (err) { toast('导入失败：' + (err && err.message ? err.message : String(err))); }
    });
    e.target.value = '';
  });
  document.getElementById('reload-public').addEventListener('click', () => {
    requireAdmin(async () => {
      if (!confirm('将用 signals.json 覆盖本地数据，确定继续？建议先导出备份。')) return;
      const data = await loadSignalsFromJson();
      State.signals = Core.migrateSignals(data);
      persistSignals(); renderAll(); toast('已重新载入公开数据');
    });
  });

  document.querySelectorAll('.mask').forEach(mask => {
    mask.addEventListener('click', e => { if (e.target === mask) mask.hidden = true; });
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') document.querySelectorAll('.mask').forEach(m => { m.hidden = true; });
  });
}

/* ============================================================
 * 启动
 * ============================================================ */
async function init() {
  applyTheme();
  bindEvents();
  route();
  await loadData();
  await detectBackend();
  renderAll();
  updateAllPrices();
  setInterval(updateAllPrices, 15000);
  setInterval(() => {
    const el = document.getElementById('clock');
    if (el) el.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  }, 1000);
}
init();
