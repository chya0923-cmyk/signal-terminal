-- ============================================================
-- 鱼丸策略跟踪 · 可选数据库结构（Supabase / PostgreSQL）
-- 当前应用默认使用 localStorage + 可选 Worker KV，本文件仅作为
-- 接入 Supabase 时的建表参考，不代表数据库已经配置完成。
-- ============================================================

-- 策略主表
create table if not exists public.strategies (
  id text primary key,
  symbol text not null,
  asset_type text not null default 'crypto',
  direction text not null check (direction in ('LONG', 'SHORT', 'UNKNOWN')),
  status text not null default '等待入场',
  legacy_status text default '',
  timeframe text default '',
  entry_price numeric default 0,          -- 计划入场价，不是成交价
  entry_zone text default '',
  entry_trigger text default '',
  entry_mode text default '',
  actual_entry_price numeric default 0,   -- 实际成交价，0 表示未记录
  actual_entry_at timestamptz,
  sl numeric default 0,
  tp numeric[] default '{}',
  position_size text default '',
  leverage numeric default 1,
  trade_logic text default '',
  invalidation text default '',
  source text default '',
  publisher text default '',
  note text default '',
  raw_text text not null,                 -- 原始策略文字，永久保留
  ai_raw jsonb,                           -- AI 原始解析结果快照
  ai_unknown_fields text[] default '{}',
  edit_history jsonb default '[]'::jsonb, -- 人工修改记录
  created_at timestamptz not null default now(),
  published_at text default '',
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_price numeric,
  realized_pnl numeric,
  archived boolean not null default false
);

create index if not exists idx_strategies_status on public.strategies (status);
create index if not exists idx_strategies_symbol on public.strategies (symbol);
create index if not exists idx_strategies_created on public.strategies (created_at desc);

-- 策略状态记录
create table if not exists public.strategy_events (
  id bigserial primary key,
  strategy_id text not null references public.strategies(id) on delete cascade,
  event_type text not null,
  note text default '',
  data jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_events_strategy on public.strategy_events (strategy_id, created_at);

-- 交易成交记录：只有实际成交才写入
create table if not exists public.trade_executions (
  id bigserial primary key,
  strategy_id text not null references public.strategies(id) on delete cascade,
  side text not null check (side in ('ENTRY', 'PARTIAL_TP', 'TP', 'SL', 'MANUAL_CLOSE')),
  price numeric not null,
  amount numeric,
  executed_at timestamptz not null default now(),
  note text default ''
);
create index if not exists idx_trades_strategy on public.trade_executions (strategy_id, executed_at);

-- 价格快照（第二阶段行情 API 接入后使用）
create table if not exists public.price_snapshots (
  id bigserial primary key,
  symbol text not null,
  price numeric not null,
  source text default '',
  captured_at timestamptz not null default now()
);
create index if not exists idx_price_symbol_time on public.price_snapshots (symbol, captured_at desc);

-- 系统配置（敏感值只存服务端，不存前端可读字段）
create table if not exists public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- 行级安全：默认拒绝匿名访问，由服务端角色写入
alter table public.strategies enable row level security;
alter table public.strategy_events enable row level security;
alter table public.trade_executions enable row level security;
alter table public.price_snapshots enable row level security;
alter table public.settings enable row level security;

-- 公开只读策略数据（可选；如不需要公开，删除下面两条策略）
create policy "public read strategies" on public.strategies
  for select using (archived = false);

-- 写入仅服务角色（service_role）执行，不对 anon / authenticated 开放
-- 在 Supabase 中 service_role 默认绕过 RLS，无需额外策略。
