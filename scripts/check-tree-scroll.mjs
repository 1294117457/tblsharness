/**
 * ★ 用 headless Chrome 在**宽视口**下验证 `.combined-tree` 能否滚动。
 *
 *   为什么不用浏览器 MCP：那个窗口只有 660px 宽，
 *   会命中 `@media (max-width: 1100px)` 的窄屏分支 ——
 *   而 bug 在宽屏分支（`grid-template-rows: minmax(0, 1fr)` 生效的那条）。
 *
 *   为什么不用 jsdom：jsdom 不做布局，clientHeight 恒为 0，测不出滚动。
 *
 *   用 Node 内置 WebSocket 直连 CDP，不引任何依赖。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const URL = process.argv[2] ?? 'http://127.0.0.1:3801/';
const WIDTH = 1600;
const HEIGHT = 900;

/** 启动 headless Chrome，返回 ws 端点。 */
async function launch() {
  const profile = mkdtempSync(join(tmpdir(), 'harness-chrome-'));
  const proc = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=9333',
      `--user-data-dir=${profile}`,
      `--window-size=${WIDTH},${HEIGHT}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  // 等 devtools 端点就绪
  let wsUrl = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const res = await fetch('http://127.0.0.1:9333/json/list');
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {
      /* 还没起来 */
    }
  }
  if (!wsUrl) {
    proc.kill();
    rmSync(profile, { recursive: true, force: true });
    throw new Error('Chrome devtools 端点没起来');
  }
  return { proc, wsUrl, profile };
}

/** 极简 CDP 客户端。 */
class Cdp {
  #ws;
  #id = 0;
  #pending = new Map();
  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      const p = this.#pending.get(msg.id);
      if (!p) return;
      this.#pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    });
  }
  send(method, params = {}) {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true });
    return r?.result?.value;
  }
}

const { proc, wsUrl, profile } = await launch();
const ws = new WebSocket(wsUrl);
await new Promise((r) => (ws.addEventListener('open', r), (ws.addEventListener('error', r))));

const cdp = new Cdp(ws);
try {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', { url: URL });
  await new Promise((r) => setTimeout(r, 3500));

  // ── 展开所有工程 + 所有分类，制造内容溢出 ──
  const before = await cdp.eval(`(() => {
    document.querySelectorAll('.cb-root').forEach(b => b.click());
    return 'roots=' + document.querySelectorAll('.cb-root').length;
  })()`);
  await new Promise((r) => setTimeout(r, 600));
  await cdp.eval(`document.querySelectorAll('.cb-branch-head').forEach(b => b.click())`);
  await new Promise((r) => setTimeout(r, 800));
  // ★ 分组也要展开 —— 里面才是真正的条目
  await cdp.eval(`document.querySelectorAll('.cb-group-head').forEach(b => b.click())`);
  await new Promise((r) => setTimeout(r, 1200));

  // ── 量测 ──
  const m = await cdp.eval(`(() => {
    const t = document.querySelector('.combined-tree');
    const c = document.querySelector('.combined');
    if (!t || !c) return JSON.stringify({ err: 'missing', tree: !!t, combined: !!c });
    const cs = getComputedStyle(t);
    // ★★★ 诊断：直接量每个子元素的盒子 ★★★
    const kids = Array.from(t.children).map((e, i) => {
      const r = e.getBoundingClientRect();
      const es = getComputedStyle(e);
      return i + ':' + e.className + ' h=' + Math.round(r.height) +
        ' scrollH=' + e.scrollHeight +
        ' offsetH=' + e.offsetHeight +
        ' overflow=' + es.overflow +
        ' minH=' + es.minHeight +
        ' maxH=' + es.maxHeight;
    });
    return JSON.stringify({
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      treeClientH: t.clientHeight,
      treeScrollH: t.scrollHeight,
      overflowY: cs.overflowY,
      treeHeight: cs.height,
      minHeight: cs.minHeight,
      gridRows: getComputedStyle(c).gridTemplateRows,
      combinedH: c.clientHeight,
      contentOverflowY: getComputedStyle(document.querySelector('.content')).overflowY,
      scrollable: t.scrollHeight > t.clientHeight,
      // 诊断
      openGroups: document.querySelectorAll('.cb-group-head[aria-expanded="true"]').length,
      itemCount: document.querySelectorAll('.cb-item').length,
      kids,
    });
  })()`);

  const r = JSON.parse(m);
  console.log('展开前:', before);
  console.log('量测:', JSON.stringify(r, null, 2));

  // ── 断言 ──
  const problems = [];
  if (r.err) problems.push('找不到 .combined-tree / .combined');
  if (r.innerW <= 1100) problems.push(`视口没进宽屏分支 (innerW=${r.innerW})`);
  if (!r.scrollable) problems.push('左树内容超出但不可滚动 ❌');
  if (r.overflowY !== 'auto') problems.push(`overflow-y 不是 auto: ${r.overflowY}`);

  // ── 实际滚动一下，验证 scrollTop 能变 ──
  const scrolled = await cdp.eval(`(() => {
    const t = document.querySelector('.combined-tree');
    t.scrollTop = 9999;
    const after = t.scrollTop;
    t.scrollTop = 0;
    return JSON.stringify({ scrolledTo: after, canScroll: after > 0 });
  })()`);
  console.log('滚动:', scrolled);

  const s = JSON.parse(scrolled);
  if (!s.canScroll) problems.push('scrollTop 设了但没动 ❌');

  // ── 截图 ──
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const { writeFileSync } = await import('node:fs');
  const out = join(process.cwd(), 'scroll-check.png');
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('截图:', out);

  console.log(problems.length ? `\n❌ 问题:\n  - ${problems.join('\n  - ')}` : '\n✅ 宽屏下左树滚动正常');
  process.exitCode = problems.length ? 1 : 0;
} finally {
  ws.close();
  proc.kill();
  await new Promise((r) => setTimeout(r, 500));
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    /* Chrome 可能还持有 profile 句柄 —— 留着 temp 无妨 */
  }
}
