import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html');
const app = read('app.js');
const worker = read('worker.js');
const C = require(path.join(root, 'core.js'));

let checks = 0;
const ok = (cond, label) => { assert.ok(cond, label); checks++; };

/* 1. 资源引用 */
const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
ok(scripts.length >= 2, 'index.html 应加载 core.js 与 app.js');
scripts.filter(s => !/^https?:\/\//.test(s)).forEach(s => ok(fs.existsSync(path.join(root, s)), '缺少脚本文件 ' + s));

/* 2. DOM id 一致性 */
const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
const usedIds = [...app.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map(m => m[1]);
// 弹窗表单由 JS 动态注入，这些 id 也会出现在 app.js 的字符串模板中
const dynamicIds = new Set([...app.matchAll(/id="([A-Za-z0-9_-]+)"/g)].map(m => m[1]));
const knownIds = new Set([...htmlIds, ...dynamicIds]);
const missingIds = [...new Set(usedIds)].filter(id => !knownIds.has(id));
ok(missingIds.length === 0, 'HTML 中缺少这些 id：' + missingIds.join(', '));

// 动态注入的元素不能在初始化阶段直接绑定事件，否则 bindEvents 会中断
const directBind = [...app.matchAll(/getElementById\(['"]([^'"]+)['"]\)\.addEventListener/g)].map(m => m[1]);
const badBind = [...new Set(directBind)].filter(id => !htmlIds.has(id));
ok(badBind.length === 0, '动态元素不应在初始化时直接绑定事件：' + badBind.join(', '));

/* 3. Core 命名空间一致性 */
const exported = new Set(Object.keys(C));
const usedCore = [...app.matchAll(/Core\.([A-Za-z_][A-Za-z0-9_]*)/g)].map(m => m[1]);
const missingCore = [...new Set(usedCore)].filter(k => !exported.has(k));
ok(missingCore.length === 0, 'core.js 未导出：' + missingCore.join(', '));

/* 4. 品牌统一 */
ok(html.includes('鱼丸策略跟踪'), 'HTML 应包含中文品牌名');
ok(html.includes('FISHBALL STRATEGY TRACKER'), 'HTML 应包含英文副标题');
ok(!html.includes('SIGNAL TERMINAL'), 'HTML 不应残留旧品牌名');
ok(!app.includes('SIGNAL TERMINAL'), 'app.js 不应残留旧品牌名');
ok(html.includes('© 2026 鱼丸策略跟踪'), '页脚版权信息应统一');

/* 5. 主题切换必须保留 */
ok(app.includes("lsSet(K.theme, State.theme)"), '主题切换应写回 localStorage');
ok(app.includes("'st_theme_v1'"), '应沿用原有主题存储 key');
ok(html.includes('data-theme="dark"'), '应保留 data-theme 属性');
ok(html.includes('[data-theme="light"]'), '应保留浅色主题变量');
ok(html.includes('id="theme-btn"'), '应保留主题切换按钮');

/* 6. DeepSeek 配置沿用 */
ok(app.includes('api.deepseek.com/chat/completions'), '应沿用原有 DeepSeek 接口');
ok(app.includes("'st_deepseek_key_v1'"), '应沿用原有 Key 存储 key');
ok(!/const\s+ADMIN_PASSWORD\s*=\s*['"]0923['"]/.test(app), '前端不得硬编码明文管理员密码');
ok(app.includes('LOCAL_PWD_HASH'), '本地降级模式应使用摘要而非明文');

/* 7. 服务端方案 */
ok(worker.includes('ADMIN_PASSWORD'), 'Worker 应从环境变量读取密码');
ok(worker.includes('DEEPSEEK_API_KEY'), 'Worker 应从环境变量读取 API Key');
ok(worker.includes('HttpOnly'), 'Worker 会话应使用 HttpOnly Cookie');
ok(!/ADMIN_PASSWORD\s*=\s*['"]0923['"]/.test(worker), 'Worker 不得写入明文密码');

/* 8. 真实数据要求 */
ok(read('signals.json').trim() === '[]', 'signals.json 不应包含虚构演示数据');
ok(!app.includes('BUILTIN_SIGNALS'), '不应保留内置虚构数据兜底');

console.log('静态一致性检查通过：' + checks + ' 项（DOM id / Core 导出 / 品牌 / 主题 / 安全 / 数据源）');
