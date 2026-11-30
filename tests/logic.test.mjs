import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../core.js');

const sig = (o) => C.migrateSignal(Object.assign({ id: 'x' + Math.random().toString(36).slice(2), symbol: 'BTC', direction: 'LONG', entry_price: 100, raw_text: '原文' }, o));

test('旧数据迁移：状态映射且不删除任何记录', () => {
  const old = [
    { id: 'a', symbol: 'BTC', direction: 'LONG', status: '挂单中', entry_price: 75000, raw_text: '原文A' },
    { id: 'b', symbol: 'ETH', direction: 'SHORT', status: '已平仓', entry_price: 3000, raw_text: '原文B' }
  ];
  const out = C.migrateSignals(old);
  assert.equal(out.length, 2);
  assert.equal(out[0].status, C.STATUS.WAITING);
  assert.equal(out[0].legacy_status, '挂单中');
  assert.equal(out[1].status, C.STATUS.MANUAL_CLOSE);
  assert.equal(out[0].raw_text, '原文A');
  assert.equal(out[0].id, 'a');
  assert.ok(out[0].events.some(e => e.type === 'migrated'));
});

test('理论触发价绝不当作实际成交价', () => {
  const s = sig({ entry_price: 75000, actual_entry_price: 0 });
  assert.equal(C.effectiveEntry(s), null);
  assert.equal(C.calcPnl(s, 78000), null);
  s.actual_entry_price = 74000;
  assert.ok(Math.abs(C.calcPnl(s, 78000) - (4000 / 74000 * 100)) < 1e-9);
  const short = sig({ direction: 'SHORT', actual_entry_price: 100, leverage: 2 });
  assert.equal(C.calcPnl(short, 90), 20);
});

test('未实际入场的策略不计入胜率与收益', () => {
  const list = [
    sig({ status: C.STATUS.WAITING, actual_entry_price: 0 }),
    sig({ status: C.STATUS.TP, actual_entry_price: 0, realized_pnl: 12 })
  ];
  const st = C.computeStats(list, {});
  assert.equal(st.counted, 0);
  assert.equal(st.winRate, null);
  assert.equal(st.cumulative, null);
  assert.equal(st.unentered, 2);
});

test('未结束的策略不计入最终收益', () => {
  const st = C.computeStats([sig({ status: C.STATUS.POSITION, actual_entry_price: 100 })], {});
  assert.equal(st.counted, 0);
  assert.equal(C.computeOverview([sig({ status: C.STATUS.POSITION, actual_entry_price: 100 })]).cumulativeRoi, null);
});

test('真实成交统计：胜率、平均盈亏、盈亏比、累计收益', () => {
  const list = [
    sig({ status: C.STATUS.TP, actual_entry_price: 100, closed_price: 110, closed_at: '2026-11-01T10:00:00Z' }),
    sig({ status: C.STATUS.TP, actual_entry_price: 100, closed_price: 120, closed_at: '2026-11-02T10:00:00Z' }),
    sig({ status: C.STATUS.SL, actual_entry_price: 100, closed_price: 95, closed_at: '2026-11-03T10:00:00Z' }),
    sig({ status: C.STATUS.MANUAL_CLOSE, actual_entry_price: 100, closed_price: 90, closed_at: '2026-11-04T10:00:00Z' }),
    sig({ status: C.STATUS.WAITING, actual_entry_price: 0 }),
    sig({ status: C.STATUS.POSITION, actual_entry_price: 100 })
  ];
  const st = C.computeStats(list, {});
  assert.equal(st.counted, 4);
  assert.equal(st.wins, 2);
  assert.equal(st.losses, 2);
  assert.equal(st.winRate, 50);
  assert.equal(st.avgWin, 15);
  assert.equal(st.avgLoss, 7.5);
  assert.equal(st.profitFactor, 2);
  assert.equal(st.cumulative, 15);
  const ov = C.computeOverview(list);
  assert.equal(ov.total, 6);
  assert.equal(ov.finished, 4);
  assert.equal(ov.winRate, 50);
});

test('已失效/已取消策略不进入交易胜率', () => {
  const st = C.computeStats([
    sig({ status: C.STATUS.EXPIRED, actual_entry_price: 100, closed_price: 200 }),
    sig({ status: C.STATUS.CANCELLED, actual_entry_price: 100, closed_price: 200 })
  ], {});
  assert.equal(st.counted, 0);
});

test('最大回撤与平均持仓时间来自成交记录', () => {
  const list = [
    sig({ status: C.STATUS.TP, actual_entry_price: 100, closed_price: 120, actual_entry_at: '2026-11-01T00:00:00Z', closed_at: '2026-11-01T12:00:00Z' }),
    sig({ status: C.STATUS.SL, actual_entry_price: 100, closed_price: 80, actual_entry_at: '2026-11-02T00:00:00Z', closed_at: '2026-11-02T06:00:00Z' })
  ];
  const st = C.computeStats(list, {});
  assert.equal(st.maxDrawdown, 20);
  assert.equal(st.avgHoldHours, 9);
});

test('AI 解析：触发条件保留且 75000 不被误判为已成交', () => {
  const text = 'BTC 15分钟级别，等待跌破75000后重新收回，K线收在75000上方才能做多，不提前挂单，止损1500点，目标77200、78700、79600。';
  const ai = {
    should_enter: true, symbol: 'BTC', asset_type: 'crypto', direction: 'LONG', timeframe: '15分钟',
    entry_price: 75000, entry_trigger: '先跌破75000，再重新收回75000，且出现收盘价站在75000上方的K线',
    entry_mode: '右侧确认入场，不提前挂单', sl: 73500, tp: [77200, 78700, 79600], leverage: 0,
    unknown_fields: ['position_size', 'leverage', 'source', 'published_at'], raw_text: text
  };
  const p = C.normalizeParsed(ai, text);
  assert.equal(p.symbol, 'BTC');
  assert.equal(p.direction, 'LONG');
  assert.equal(p.timeframe, '15分钟');
  assert.ok(p.entry_trigger.includes('收盘'));
  assert.deepEqual(p.tp, [77200, 78700, 79600]);
  assert.equal(p.leverage, 0);
  assert.ok(p.unknown_fields.includes('leverage'));
  assert.equal(p.raw_text, text);
});

test('AI 无法确定的字段不编造', () => {
  const p = C.normalizeParsed({ symbol: 'sol' }, '原文');
  assert.equal(p.symbol, 'SOL');
  assert.equal(p.sl, 0);
  assert.deepEqual(p.tp, []);
  assert.equal(p.published_at, '');
  assert.equal(p.direction, 'UNKNOWN');
  assert.equal(p.raw_text, '原文');
});

test('分组统计：BTC / ETH / 其他、多空、来源', () => {
  const list = [
    sig({ symbol: 'BTC', direction: 'LONG', status: C.STATUS.TP, actual_entry_price: 100, closed_price: 110, source: '微信群' }),
    sig({ symbol: 'ETH', direction: 'SHORT', status: C.STATUS.SL, actual_entry_price: 100, closed_price: 110, source: 'Telegram' }),
    sig({ symbol: 'SOL', direction: 'LONG', status: C.STATUS.TP, actual_entry_price: 100, closed_price: 105, source: '微信群' })
  ];
  const bySymbol = C.groupBreakdown(list, s => s.symbol === 'BTC' ? 'BTC' : (s.symbol === 'ETH' ? 'ETH' : '其他'), {});
  assert.deepEqual(bySymbol.map(x => x.key).sort(), ['BTC', 'ETH', '其他']);
  const byDir = C.groupBreakdown(list, s => s.direction, {});
  assert.equal(byDir.find(x => x.key === 'SHORT').stats.winRate, 0);
  const bySource = C.groupBreakdown(list, s => s.source, {});
  assert.equal(bySource.find(x => x.key === '微信群').stats.total, 2);
});

test('首页统计无数据时显示 0 / null，而不是虚构数字', () => {
  const ov = C.computeOverview([]);
  assert.deepEqual(ov, { total: 0, waiting: 0, positions: 0, finished: 0, counted: 0, winRate: null, cumulativeRoi: null });
});
