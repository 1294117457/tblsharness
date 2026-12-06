/**
 * ★ UI 验证：选一个入口，检查
 *   ① 画布上的节点数量（裁剪后）
 *   ② 「旁挂依赖」开关能切换
 *   ③ 被注入的节点画成虚线灰框
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const URL = process.argv[2] ?? 'http://127.0.0.1:3802/';

async function launch() {
  const profile = mkdtempSync(join(tmpdir(), 'harness-chrome-'));
  const proc = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=9337',
      `--user-data-dir=${profile}`,
      '--window-size=1600,900',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  let wsUrl = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const res = await fetch('http://127.0.0.1:9337/json/list');
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {
      /* 等 */
    }
  }
  if (!wsUrl) {
    proc.kill();
    throw new Error('devtools 没起来');
  }
  return { proc, wsUrl, profile };
}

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
    width: 1600,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', { url: URL });
  await new Promise((r) => setTimeout(r, 4000));

  // ── 1) 展开树，找到入口项并点击 ──
  const clicked = await cdp.eval(`(() => {
    // 先把工程和分组都展开
    document.querySelectorAll('.cb-root').forEach(b => b.click());
    return 'roots=' + document.querySelectorAll('.cb-root').length;
  })()`);
  console.log('展开工程:', clicked);
  await new Promise((r) => setTimeout(r, 800));
  await cdp.eval(`document.querySelectorAll('.cb-branch-head').forEach(b => b.click())`);
  await new Promise((r) => setTimeout(r, 800));
  await cdp.eval(`document.querySelectorAll('.cb-group-head').forEach(b => b.click())`);
  await new Promise((r) => setTimeout(r, 1500));

  const picked = await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll('.cb-item'));
    const target = items.find(el => /\\/api\\/agent\\/chat/.test(el.textContent || ''))
      || items.find(el => /api/.test(el.textContent || ''));
    if (!target) return 'no entry item; items=' + items.length
      + ' sample=' + items.slice(0, 5).map(i => i.textContent?.slice(0, 30)).join(' | ');
    target.click();
    return 'clicked: ' + (target.textContent || '').slice(0, 60);
  })()`);
  console.log('点击入口:', picked);
  await new Promise((r) => setTimeout(r, 3000));

  // ── 2) 不要切标签！
  //     RelationPanel 就在「工程」标签页（CombinedView）里 ——
  //     点「关系」反而会把整个面板卸载掉。
  await new Promise((r) => setTimeout(r, 1500));

  // ── 3) 量测画布 ──
  const measure = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll('.rc-node'));
    const injected = nodes.filter(n => n.classList.contains('rc-injected'));
    const toggle = Array.from(document.querySelectorAll('.rp-injected-toggle'))[0];
    const rp = document.querySelector('.rp-panel');
    return JSON.stringify({
      rpPanel: !!rp,
      rpHtml: rp ? rp.className + '|h=' + rp.clientHeight : null,
      canvasNodes: nodes.length,
      injectedNodes: injected.length,
      injectedLabels: injected.map(n => n.querySelector('.rc-node-label')?.textContent),
      hasToggle: !!toggle,
      toggleText: toggle?.textContent,
      togglePressed: toggle?.getAttribute('aria-pressed'),
      groups: Array.from(document.querySelectorAll('.rp-group-label')).map(g => g.textContent),
      bodySnippet: document.body.innerText.slice(0, 200),
    });
  })()`);
  console.log('\n裁剪后:', measure);

  const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(process.cwd(), 'rel-pruned.png'), Buffer.from(shot1.data, 'base64'));

  // ── 4) 打开「旁挂依赖」开关 ──
  const toggled = await cdp.eval(`(() => {
    const t = Array.from(document.querySelectorAll('.rp-injected-toggle'))[0];
    if (!t) return 'no toggle';
    t.click();
    return 'toggled';
  })()`);
  console.log('\n切换开关:', toggled);
  await new Promise((r) => setTimeout(r, 3000));

  const measure2 = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll('.rc-node'));
    const injected = nodes.filter(n => n.classList.contains('rc-injected'));
    const t = Array.from(document.querySelectorAll('.rp-injected-toggle'))[0];
    return JSON.stringify({
      canvasNodes: nodes.length,
      injectedNodes: injected.length,
      injectedLabels: injected.map(n => n.querySelector('.rc-node-label')?.textContent),
      togglePressed: t?.getAttribute('aria-pressed'),
    });
  })()`);
  console.log('展开后:', measure2);

  const shot2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(process.cwd(), 'rel-injected.png'), Buffer.from(shot2.data, 'base64'));

  console.log('\n截图: rel-pruned.png / rel-injected.png');
} finally {
  ws.close();
  proc.kill();
  await new Promise((r) => setTimeout(r, 400));
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    /* ignore */
  }
}
