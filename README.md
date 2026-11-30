# 鱼丸策略跟踪 · FISHBALL STRATEGY TRACKER

AI 驱动的交易策略上传、智能解析、执行跟踪与历史复盘系统。

- **线上地址**：https://chya0923-cmyk.github.io/signal-terminal/
- **技术栈**：原生 HTML + Tailwind CDN + 原生 JavaScript，零构建，GitHub Pages 静态部署
- **AI 引擎**：DeepSeek（`deepseek-chat`），沿用原有配置机制
- **可选后端**：Cloudflare Worker（服务端密码验证 + AI 代理 + KV 持久化）

> 本项目是对原「SIGNAL TERMINAL」的升级改造，不是新建项目。原有主题切换、DeepSeek 配置读取、行情兜底、localStorage 数据结构均已保留并完成迁移。

---

## 一、功能

### 已实现

| 模块 | 说明 |
| --- | --- |
| 品牌 | 全站统一为「鱼丸策略跟踪 / FISHBALL STRATEGY TRACKER」，含网页标题、Logo、导航、页脚、图标、本文件 |
| 主题 | 深色 / 浅色切换完整保留，使用 `st_theme_v1` 持久化，刷新后保持上次选择，两种主题下所有卡片、表格、输入框、弹窗均适配 |
| 首页 | 6 项真实统计（总策略、等待入场、当前持仓、已完成、历史胜率、累计收益率），无数据显示 `0` / `--`；紧凑型上传入口 |
| 上传 | 粘贴文字 / TXT / MD 文件，填写来源、发布者、原始发布时间、备注；PDF、Word、图片识别**尚未实现**，不做伪装 |
| 权限 | 上传、编辑、删除、归档、状态更新、导入、重载公开数据全部经过权限验证 |
| AI 解析 | 14 类字段：品种、方向、周期、计划入场、区间、触发条件、入场方式、止损、止盈、仓位、杠杆、交易逻辑、失效条件、来源、原始发布时间；未知字段显式列出，不编造 |
| 解析确认 | 可编辑结构化表单，【确认保存】【重新解析】【取消】；原始策略文字完整保留；保存 AI 原始 JSON 快照与人工修改记录 |
| 状态 | 10 种：待审核 / 等待入场 / 已触发入场 / 持仓中 / 部分止盈 / 已止盈 / 已止损 / 手动平仓 / 已失效 / 已取消 |
| 筛选 | 交易品种、方向、状态、发布时间、发布者、来源（策略管理页） |
| 跟踪 | 手动更新现价、确认实际入场与成交价、部分止盈、全部止盈、止损、手动平仓、状态修改、备注；操作记录时间线 |
| 复盘 | 仅统计**已登记实际成交价且正常结束**的交易；胜率、平均盈亏、盈亏比、累计收益、最大回撤、平均持仓时间；按 BTC / ETH / 其他、多空、时间段、来源分组 |
| 行情 | OKX → Binance → Yahoo 逐级兜底，以及手动报价覆盖；接口不可用时显示「暂无自动报价」，不假装实时监控 |
| 数据 | localStorage 持久化、JSON 备份导出、备份导入恢复、旧数据结构自动迁移 |

### 关键设计原则

- **理论触发价 ≠ 实际成交价**。AI 解析出的 `entry_price` 仅作为计划参考；`actual_entry_price` 为 `0` 时，系统不计算任何浮动盈亏，也不计入胜率。必须由人工确认实际成交。
- **未结束的策略不计入最终收益**，**未实际入场的策略不计入交易胜率**。
- **不使用虚构数据**。仓库中的 `signals.json` 为空数组，首次访问时统计全部为 0 / `--`。

---

## 二、文件结构

| 文件 | 作用 |
| --- | --- |
| `index.html` | 页面结构、主题 CSS 变量、导航、6 个统计卡、紧凑上传入口、所有弹窗 |
| `core.js` | 纯逻辑层：状态迁移、收益/统计计算、AI 结果规范化、格式化；浏览器与 Node 测试共用 |
| `app.js` | 交互层：主题切换、权限、路由、渲染、DeepSeek 调用、上传与跟踪流程 |
| `signals.json` | 公开种子数据，当前为空数组（避免虚构数据） |
| `worker.js` | **可选** Cloudflare Worker：服务端密码验证、会话、DeepSeek 代理、KV 存储 |
| `wrangler.toml.example` | Worker 部署配置模板 |
| `database/schema.sql` | **可选** Supabase / PostgreSQL 数据表结构 |
| `tests/logic.test.mjs` | 统计与迁移逻辑测试 |
| `tests/static-check.mjs` | DOM id、Core 导出、品牌、主题、安全一致性检查 |

---

## 三、本地运行与测试

```bash
# 在仓库目录启动静态服务器（不要用 file://，fetch 会被 CORS 拦截）
python -m http.server 8080
# 打开 http://localhost:8080

# 逻辑测试
node --test tests/logic.test.mjs

# 静态一致性检查
node tests/static-check.mjs
```

---

## 四、GitHub Pages 部署

仓库名与路径保持不变：`chya0923-cmyk/signal-terminal`，部署到 `main` 分支根目录。

1. 将本仓库改动提交并推送到 `main`。
2. GitHub 仓库 → Settings → Pages → Source 选择 `Deploy from a branch`，Branch 选择 `main` / `/ (root)`。
3. 等待部署完成，访问 https://chya0923-cmyk.github.io/signal-terminal/

静态站点**不会**自动获得服务端能力。若要服务端验证与 Key 保护，必须部署下面的 Worker 并在网站「系统设置」中填入代理地址。

---

## 五、服务端验证部署（强烈建议）

### 为什么需要

纯前端 GitHub Pages 没有服务端：密码校验必然发生在浏览器，任何技术熟练者都能绕过。当前未配置后端时的「本地门槛模式」只在源码中保存 `0923` 的 SHA-256 摘要（非明文），仅作为操作门槛，**不构成真实安全边界**。DeepSeek Key 保存在你的浏览器 localStorage，不会进入公开代码，但也不受服务端保护。

部署 Worker 后：密码与 API Key 全部存于服务端环境变量，前端源码不含明文密码；会话由签名 HttpOnly Cookie 维持；AI 请求由服务端代理。

### 步骤

```bash
# 1. 安装 Wrangler 并登录
npm install -g wrangler
npx wrangler login

# 2. 复制配置模板
cp wrangler.toml.example wrangler.toml
# 按需修改 ALLOWED_ORIGIN（默认已填 GitHub Pages 域名）

# 3. 设置三项密钥（不会写入仓库）
npx wrangler secret put ADMIN_PASSWORD     # 输入 0923
npx wrangler secret put DEEPSEEK_API_KEY   # 输入 sk-... 
npx wrangler secret put SESSION_SECRET     # 输入一段随机长字符串，例如 openssl rand -hex 32

# 4.（可选）创建 KV namespace 以启用跨设备策略数据库
npx wrangler kv namespace create FISHBALL_KV
# 把返回的 id 填入 wrangler.toml 中 [[kv_namespaces]] 的 id

# 5. 部署
npx wrangler deploy
```

部署后，在网站「系统设置」→「服务端代理地址」填入 Worker 域名（如 `https://fishball-strategy-tracker.<你的账号>.workers.dev`）并点击保存。页面顶部会显示「服务端验证」，「系统设置」会显示「服务端验证已启用」。

> 不要把 `wrangler.toml`（含 KV id）和任何 `.env` 文件提交到公开仓库。本仓库 `.gitignore` 已忽略 `dev-config.local.js`，建议追加 `wrangler.toml`、`.env*`。

### Worker 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查，只返回配置状态（布尔值），不泄露密钥 |
| `GET /api/session` | 查询当前会话是否已验证 |
| `POST /api/auth` | 服务端校验密码，成功后下发签名 HttpOnly Cookie |
| `POST /api/logout` | 清除会话 |
| `POST /api/parse` | 需已验证；服务端调用 DeepSeek，Key 不出服务端 |
| `GET /api/strategies` | 需绑定 KV；读取策略数据 |
| `PUT /api/strategies` | 需验证 + KV；写入策略数据 |

---

## 六、可选数据库（Supabase / PostgreSQL）

`database/schema.sql` 提供 `strategies`、`strategy_events`、`trade_executions`、`price_snapshots`、`settings` 五张表及行级安全策略示例。它是**可选方案**：当前应用默认使用 localStorage + 可选 Worker KV，并未连接 Supabase，因此不会声称数据库已配置。需要接入时，按 schema 建表并将 Worker 的存储层替换为 Supabase REST / Edge Function 即可。

---

## 七、数据迁移、备份与恢复

### 迁移

首次加载时，旧数据会从 `st_signals_v1` 读取并自动迁移：

- `挂单中` → `等待入场`；`已平仓` → `手动平仓`；其余状态按映射表转换
- 原状态保存在 `legacy_status`，迁移动作写入操作记录
- 新增字段（触发条件、实际成交价、来源、AI 原始结果、修改记录等）缺省为空，**不会用理论价推断实际成交价**
- 迁移是幂等的，不删除任何历史记录

### 备份

「系统设置」→「数据管理」→「导出备份」，下载 `fishball-backup-YYYY-MM-DD.json`。建议每次批量操作前导出一次。

### 恢复

「系统设置」→「数据管理」→「导入恢复」，选择备份 JSON。导入前系统会把当前数据自动备份到浏览器 `fishball_last_backup_v1`。导入后执行迁移并覆盖本地数据。

### 跨设备

仅当部署了 Worker 并绑定 KV 时，策略数据才能在多设备间同步。未配置时数据属于当前浏览器，清除浏览器数据会丢失，请务必导出备份。

---

## 八、安全说明（如实告知）

| 模式 | 密码 | DeepSeek Key | 强度 |
| --- | --- | --- | --- |
| 本地门槛（未配置 Worker） | 源码中仅存 0923 的 SHA-256 摘要，浏览器内比对 | 浏览器 localStorage，不进公开代码 | 仅操作门槛，可被绕过 |
| 服务端（已配置 Worker） | 环境变量 `ADMIN_PASSWORD`，服务端比对 | 环境变量 `DEEPSEEK_API_KEY`，服务端代理 | 真实安全边界 |

AI 解析结果必须人工确认才保存；系统不会自动把策略标记为已成交，也不会自动执行交易。

---

## 九、尚未实现（明确列出）

- PDF / Word / 图片 OCR 识别上传
- 行情触发后的自动提醒（当前只有手动价格与状态管理）
- Supabase 数据库实际接入与多用户权限
- 服务端策略同步的前端自动双向同步（Worker 已提供接口，前端默认仍以 localStorage 为主）

以上功能未实现即如实标注，不会用模拟数据或静态文案伪装完成。
