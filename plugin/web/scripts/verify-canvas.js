/**
 * ★ 浏览器实测脚本 —— 在控制台里粘贴执行。
 * 作用：展开树 → 选中 AuthService → 校验「线色 vs 目标层」「箭头方向」。
 *
 * ★ v34：新增 —— ① 路径不能含 null/NaN ② 落点必须在目标**边界**上
 *   ③ 箭头方向必须**指向框内** ④ 落点所在的边要和方向匹配
 */
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const click = (pred) => {
    const b = [...document.querySelectorAll('button')].find(pred);
    if (b) { b.click(); return true; }
    return false;
  };

  const run = () => {
    const stage = document.querySelector('.rc-stage');
    if (!stage) return { error: 'no stage' };
    const sr = stage.getBoundingClientRect();

    const nodes = [...document.querySelectorAll('.rc-node')].map((n) => {
      const r = n.getBoundingClientRect();
      return {
        id: n.getAttribute('data-node-id'),
        layer: (n.className.match(/rc-layer-(\S+)/) || [])[1] || '?',
        x: r.left - sr.left,
        y: r.top - sr.top,
        w: r.width,
        h: r.height,
      };
    });

    const paths = [...document.querySelectorAll('.rc-edge')];
    const colorBad = [];
    const nullBad = [];
    const dirBad = [];
    const edgeBad = [];
    let checked = 0;

    for (const p of paths) {
      const sem = (p.getAttribute('class').match(/rc-edge-(data|support|uml|plain)/) || [])[1];
      const d = p.getAttribute('d') || '';
      if (/null|NaN|undefined/.test(d)) {
        nullBad.push(d.slice(0, 140));
        continue;
      }
      const nums = (d.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
      const pts = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        pts.push({ x: nums[i], y: nums[i + 1] });
      }
      if (pts.length < 2) continue;

      // ★ 最后一段的**有效**方向
      let dir = null;
      for (let i = pts.length - 1; i > 0; i--) {
        const dx = Math.sign(pts[i].x - pts[i - 1].x);
        const dy = Math.sign(pts[i].y - pts[i - 1].y);
        if (dx || dy) { dir = { dx, dy }; break; }
      }
      const tip = pts[pts.length - 1];
      if (!dir) continue;

      // ★ 找**真正的目标** —— 落点必须**贴在**某条边上
      //   （不能只取「框内包含落点」的节点 —— 节点可能互相重叠）
      let hit = null;
      let hitEdgeDist = Infinity;
      let hitEdge = null;
      for (const n of nodes) {
        const dTop = Math.abs(tip.y - n.y);
        const dBottom = Math.abs(tip.y - (n.y + n.h));
        const dLeft = Math.abs(tip.x - n.x);
        const dRight = Math.abs(tip.x - (n.x + n.w));
        // ★ 只有当落点**在边的延长线上**（另一个维度落在框内）才算贴边
        const cands = [];
        if (tip.x >= n.x - 3 && tip.x <= n.x + n.w + 3) {
          cands.push([dTop, 'top'], [dBottom, 'bottom']);
        }
        if (tip.y >= n.y - 3 && tip.y <= n.y + n.h + 3) {
          cands.push([dLeft, 'left'], [dRight, 'right']);
        }
        for (const [dist, edge] of cands) {
          if (dist < hitEdgeDist) { hitEdgeDist = dist; hit = n; hitEdge = edge; }
        }
      }
      if (!hit || hitEdgeDist > 3) continue;
      checked++;

      // ★ ① 颜色语义：绿线 ⇒ 终点是数据体；紫线 ⇒ 终点是支撑层
      if (sem === 'data' && hit.layer !== 'data') {
        colorBad.push({ sem, target: hit.id, layer: hit.layer });
      }
      if (sem === 'support' && hit.layer !== 'support') {
        colorBad.push({ sem, target: hit.id, layer: hit.layer });
      }

      // ★ ② 箭头方向必须**指向框内**
      if (dir.dx !== 0) {
        const cx = hit.x + hit.w / 2;
        const inward = dir.dx > 0 ? tip.x < cx : tip.x > cx;
        if (!inward) dirBad.push({ target: hit.id, dir, tip, edge: hitEdge });
      } else if (dir.dy !== 0) {
        const cy = hit.y + hit.h / 2;
        const inward = dir.dy > 0 ? tip.y < cy : tip.y > cy;
        if (!inward) dirBad.push({ target: hit.id, dir, tip, edge: hitEdge });
      }

      // ★ ③ 落点所在的边必须和方向匹配
      if (dir.dy === 1 && hitEdge !== 'top') edgeBad.push({ target: hit.id, dir, tip, edge: hitEdge, want: 'top' });
      if (dir.dy === -1 && hitEdge !== 'bottom') edgeBad.push({ target: hit.id, dir, tip, edge: hitEdge, want: 'bottom' });
      if (dir.dx === 1 && hitEdge !== 'left') edgeBad.push({ target: hit.id, dir, tip, edge: hitEdge, want: 'left' });
      if (dir.dx === -1 && hitEdge !== 'right') edgeBad.push({ target: hit.id, dir, tip, edge: hitEdge, want: 'right' });
    }

    return {
      nodes: nodes.length,
      edges: paths.length,
      checkedEnds: checked,
      colorMismatches: colorBad.length,
      colorBadSample: colorBad.slice(0, 6),
      nullCoords: nullBad.length,
      nullSample: nullBad.slice(0, 3),
      arrowNotInward: dirBad.length,
      dirBadSample: dirBad.slice(0, 6),
      edgeMismatch: edgeBad.length,
      edgeBadSample: edgeBad.slice(0, 6),
    };
  };

  // ① 选「工程」标签
  click((x) => x.textContent.trim() === '工程');
  await sleep(400);
  // ② 展开 backend → 功能
  click((x) => x.textContent.includes('backend'));
  await sleep(300);
  click((x) => x.textContent.includes('功能'));
  await sleep(300);
  // ③ 展开 AuthService 组
  click((x) => x.className.includes('cb-group-head') && x.textContent.includes('AuthService'));
  await sleep(300);
  // ④ 点 AuthService 类项
  const item = [...document.querySelectorAll('button.cb-item')].find(
    (x) => x.getAttribute('data-node-id') === 'backend:java:AuthService',
  );
  if (!item) return '❌ 找不到 AuthService 类项';
  item.click();
  await sleep(2500);

  const horizontal = run();

  // ⑤ 切到纵向布局再测一遍
  const vBtn = [...document.querySelectorAll('button.rc-dir')].find((b) => b.textContent.trim() === '↕');
  if (vBtn) {
    vBtn.click();
    await sleep(2000);
  }
  const vertical = run();

  // ⑥ 切回横向
  const hBtn = [...document.querySelectorAll('button.rc-dir')].find((b) => b.textContent.trim() === '←→');
  if (hBtn) {
    hBtn.click();
    await sleep(1500);
  }

  return JSON.stringify({ horizontal, vertical }, null, 1);
})();
