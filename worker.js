/* ============================================================
 * 鱼丸策略跟踪 · Cloudflare Worker 服务端（可选部署）
 *
 * 作用：
 *  1. 服务端校验管理密码（ADMIN_PASSWORD 环境变量，前端不含明文密码）
 *  2. 签名 HttpOnly Cookie 会话，浏览器源码无法伪造
 *  3. 代理 DeepSeek 请求，API Key 只存在于服务端环境变量
 *  4. 可选 KV 持久化策略数据，实现跨设备同步
 *
 * 部署：见 README.md「服务端验证部署」章节
 * ============================================================ */

const JSON_H = { 'Content-Type': 'application/json; charset=utf-8' };
const COOKIE = 'fishball_session';
const MAX_AGE = 7 * 24 * 3600;

/* 与 core.js 的 SYSTEM_PROMPT 保持一致；Worker 独立运行，必须自带 */
const SYSTEM_PROMPT = [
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
  '  "should_enter": boolean, "reason_if_not": string, "symbol": string,',
  '  "asset_type": "crypto" | "us_stock_token" | "other",',
  '  "direction": "LONG" | "SHORT" | "UNKNOWN", "timeframe": string,',
  '  "entry_price": number, "entry_zone": string, "entry_trigger": string, "entry_mode": string,',
  '  "sl": number, "tp": number[], "position_size": string, "leverage": number,',
  '  "trade_logic": string, "invalidation": string, "source": string, "published_at": string,',
  '  "unknown_fields": string[], "raw_text": string',
  '}',
  '',
  '【字段规则】',
  '- should_enter: 是否给出明确交易策略（方向 + 入场价/区间 + 止盈或止损之一）。纯闲聊填 false。',
  '- symbol: 大写代码。大饼/老大→BTC，二饼/以太→ETH，索拉纳→SOL，币安币→BNB，狗狗→DOGE，英伟达→NVDA，特斯拉→TSLA。',
  '- entry_price: 计划入场价，区间取中值，绝不是成交价。',
  '- entry_trigger: 完整保留触发条件的先后顺序。',
  '- entry_mode: 入场方式，如"右侧确认入场，不提前挂单"。',
  '- sl: 止损价。"止损1500点"需结合入场价换算；无法换算填 0 并列入 unknown_fields。',
  '- tp: 止盈目标数字数组。leverage 未提及填 0 并列入 unknown_fields。',
  '- unknown_fields: 所有无法确定、被填为空或 0 的字段名数组。',
  '- raw_text: 原样返回用户输入，不得改写。',
  '',
  '【解析示例】',
  '输入：BTC 15分钟级别，等待跌破75000后重新收回，K线收在75000上方才能做多，不提前挂单，止损1500点，目标77200、78700、79600。',
  '输出：{"should_enter":true,"reason_if_not":"","symbol":"BTC","asset_type":"crypto","direction":"LONG","timeframe":"15分钟","entry_price":75000,"entry_zone":"","entry_trigger":"先跌破75000，再重新收回75000，且出现收盘价站在75000上方的K线","entry_mode":"右侧确认入场，不提前挂单","sl":73500,"tp":[77200,78700,79600],"position_size":"","leverage":0,"trade_logic":"15分钟假跌破75000后收回，收盘站稳确认支撑再做多","invalidation":"","source":"","published_at":"","unknown_fields":["position_size","leverage","invalidation","source","published_at"],"raw_text":"BTC 15分钟级别，等待跌破75000后重新收回，K线收在75000上方才能做多，不提前挂单，止损1500点，目标77200、78700、79600。"}',
  '',
  '注意：上例 75000 是触发条件，代表计划入场参考位，绝不代表已经成交。'
].join('\n');

function cors(req, env) {
  const origin = req.headers.get('Origin') || '';
  const list = String(env.ALLOWED_ORIGIN || '*').split(',').map(s => s.trim());
  const allow = list.indexOf('*') >= 0 ? '*' : (list.indexOf(origin) >= 0 ? origin : 'null');
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Vary': 'Origin'
  };
}
function json(data, status, headers) {
  return new Response(JSON.stringify(data), Object.assign({ status: status || 200, headers: JSON_H }, headers ? { headers: Object.assign({}, JSON_H, headers) } : {}));
}
function jsonC(data, req, env, status) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: Object.assign(JSON_H, cors(req, env)) });
}
async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}
function constantEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function makeToken(env) {
  const exp = Date.now() + MAX_AGE * 1000;
  const sig = await hmac(env.SESSION_SECRET, 'fishball:' + exp);
  return exp + '.' + sig;
}
async function validToken(req, env) {
  const raw = req.headers.get('Cookie') || '';
  const m = raw.match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  if (!m) return false;
  let token;
  try { token = decodeURIComponent(m[1]); } catch (e) { return false; }
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const exp = Number(parts[0]);
  if (!isFinite(exp) || exp < Date.now()) return false;
  const expect = await hmac(env.SESSION_SECRET, 'fishball:' + exp);
  return constantEqual(parts[1], expect);
}
function sessionCookie(token) {
  return COOKIE + '=' + encodeURIComponent(token) + '; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=' + MAX_AGE;
}
function clearCookie() {
  return COOKIE + '=; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=0';
}
async function readBody(req) {
  try { return await req.json(); } catch (e) { return {}; }
}
async function callDeepSeek(text, env) {
  if (!env.DEEPSEEK_API_KEY) throw new Error('服务端未配置 DEEPSEEK_API_KEY');
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env.DEEPSEEK_API_KEY },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: String(text || '') }],
      response_format: { type: 'json_object' }, temperature: 0.1, stream: false
    })
  });
  const raw = await res.text();
  if (!res.ok) throw new Error('DeepSeek API ' + res.status + '：' + raw.slice(0, 200));
  const j = JSON.parse(raw);
  const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (!content) throw new Error('DeepSeek 返回内容为空');
  const cleaned = String(content).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  return JSON.parse(cleaned);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(request, env) });

    /* 健康检查：只暴露配置状态，不暴露任何密钥值 */
    if (path === '/api/health') {
      return jsonC({
        ok: true, mode: 'server',
        authConfigured: !!env.ADMIN_PASSWORD,
        aiConfigured: !!env.DEEPSEEK_API_KEY,
        storage: !!env.FISHBALL_KV
      }, request, env);
    }

    /* 会话状态 */
    if (path === '/api/session' && request.method === 'GET') {
      return jsonC({ authenticated: await validToken(request, env) }, request, env);
    }

    /* 登录：密码只在服务端比对 */
    if (path === '/api/auth' && request.method === 'POST') {
      const body = await readBody(request);
      if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) return jsonC({ error: '服务端未配置 ADMIN_PASSWORD / SESSION_SECRET' }, request, env, 500);
      if (!constantEqual(String(body.password || ''), String(env.ADMIN_PASSWORD))) {
        return jsonC({ error: '密码错误，请重新输入' }, request, env, 401);
      }
      const token = await makeToken(env);
      const res = jsonC({ ok: true }, request, env);
      res.headers.set('Set-Cookie', sessionCookie(token));
      return res;
    }

    if (path === '/api/logout' && request.method === 'POST') {
      const res = jsonC({ ok: true }, request, env);
      res.headers.set('Set-Cookie', clearCookie());
      return res;
    }

    /* 数据分析：服务端代理，Key 不进浏览器 */
    if (path === '/api/parse' && request.method === 'POST') {
      if (!(await validToken(request, env))) return jsonC({ error: '未验证，禁止调用 AI 解析' }, request, env, 401);
      const body = await readBody(request);
      const text = String(body.text || '').trim();
      if (!text) return jsonC({ error: '策略文字为空' }, request, env, 400);
      if (text.length > 20000) return jsonC({ error: '策略文字不能超过 20000 字' }, request, env, 400);
      try {
        const data = await callDeepSeek(text, env);
        return jsonC({ data: data }, request, env);
      } catch (e) {
        return jsonC({ error: e && e.message ? e.message : String(e) }, request, env, 502);
      }
    }

    /* 可选 KV 持久化：跨设备策略数据库 */
    if (path === '/api/strategies') {
      if (!env.FISHBALL_KV) return jsonC({ error: '未绑定 FISHBALL_KV' }, request, env, 501);
      if (request.method === 'GET') {
        const list = await env.FISHBALL_KV.get('strategies', 'json');
        return jsonC({ strategies: Array.isArray(list) ? list : [] }, request, env);
      }
      if (request.method === 'PUT') {
        if (!(await validToken(request, env))) return jsonC({ error: '未验证，禁止写入数据' }, request, env, 401);
        const body = await readBody(request);
        if (!Array.isArray(body.strategies)) return jsonC({ error: 'strategies 必须为数组' }, request, env, 400);
        if (body.strategies.length > 5000) return jsonC({ error: '策略数量超出上限' }, request, env, 400);
        await env.FISHBALL_KV.put('strategies', JSON.stringify(body.strategies));
        return jsonC({ ok: true, count: body.strategies.length }, request, env);
      }
    }

    return jsonC({ error: 'Not Found', path: path }, request, env, 404);
  }
};
