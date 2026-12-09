import { escapeRegExp, isStdlibOrThirdParty, isWeakNote } from './utils.js';
import { splitParams } from './extract.js';

/**
 * ★★★ Python 跨文件引用抽取。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ Python 的依赖注入形态比 Spring 多得多 ——
 *   一共有**八种**通道，每一种都要单独认：
 *
 *     ① rom x import y            → import（弱）
 *     ② import x                  → import（弱）
 *     ③ 函数体内调用了导入的函数     → 调用（强）★ FastAPI 业务层的入口方式
 *     ④ Depends(get_xxx)          → Depends注入（强）
 *     ⑤ provider 函数返回的对象      → 依赖提供（强）★ 业务层的真身
 *     ⑥ __init__(self, x: X)      → 构造注入（强）★ 最关键的层间边
 *     ⑦ sync with session_scope() → 会话作用域（强）
 *     ⑧ wait get_redis() 等      → 资源获取（强）
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 强边 vs 弱边
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ import 是**弱边** —— 只说明「文件里提过这个名字」，
 *     不说明「这个模块跟它协作」。
 *
 *   ★ 同一个目标既有弱边又有强边 → **强边覆盖弱边**。
 *     否则链路会被当成弱边掐断。
 */

export function extractPythonRefs(source: string): { target: string; kind: 'code'; note: string }[] {
  const refs: { target: string; kind: 'code'; note: string }[] = [];
  // ★ 记录每个目标已用的 note —— 强边可以覆盖弱边
  const noteByTarget = new Map<string, string>();

  const push = (target: string, note: string) => {
    if (!target) return;
    const prev = noteByTarget.get(target);
    // ★ 强边覆盖弱边 —— 同一个目标既有 import 又有实际调用时，
    //   保留「调用」，否则链路会被当成弱边掐断。
    if (prev && !isWeakNote(prev) && !isWeakNote(note)) return;
    if (prev && isWeakNote(prev) && !isWeakNote(note)) {
      // 替换已有的弱边
      const idx = refs.findIndex((r) => r.target === target);
      if (idx >= 0) refs[idx] = { target, kind: 'code', note };
      noteByTarget.set(target, note);
      return;
    }
    if (prev) return;
    noteByTarget.set(target, note);
    refs.push({ target, kind: 'code', note });
  };

  // 1) from ... import ...
  //    ★★★ 关键：区分「导入了模块」和「导入了具体函数/类」
  //
  //    from context.collector.task.service import cancel_task, create_task
  //                        └──── 模块 ────┘   └──── 函数 ────┘
  //
  //    导入**具体函数** = 这个函数在 handler 里被直接调用了 → **强依赖**。
  //    这正是 FastAPI 业务层的入口方式（Spring 是字段注入，Python 是函数调用）。
  //
  //    导入**整个模块** = 可能只是拿个常量用 → 弱依赖。
  const importedNames = new Map<string, Set<string>>();
  // ★ 两种形式都要认：
  //   单行： from x import a, b
  //   多行： from x import (\n    a,\n    b,\n)
  const importRe = /^\s*from\s+(\.{1,3}[\w.]*|[\w.]+)\s+import\s+(\(([^)]*)\)|([^\n]+))/gm;
  for (const m of source.matchAll(importRe)) {
    const module = m[1]!;
    if (!module.startsWith('.') && isStdlibOrThirdParty(module)) continue;
    const list = (m[3] ?? m[4] ?? '');
    const names = new Set<string>();
    for (const name of list.split(',')) {
      const clean = name.trim().split(/\s+as\s+/)[0]?.trim();
      if (!clean || clean === '*') continue;
      names.add(clean);
      // ★ 只取模块本身 —— 具体函数在同一个模块里
      push(module, 'import');
    }
    if (names.size) importedNames.set(module, names);
  }

  // 2) import a.b.c
  for (const m of source.matchAll(/^\s*import\s+([\w.]+)(?:\s+as\s+\w+)?\s*$/gm)) {
    const module = m[1]!;
    if (isStdlibOrThirdParty(module)) continue;
    push(module, 'import');
  }

  // 3) ★★★ 函数体内的调用 —— 定位「这个 handler 实际用了谁」
  //
  //    `await cancel_task(task_id)` → cancel_task 来自 context.collector.task.service
  //    这条边是**强依赖** —— 它就是 FastAPI 的业务层链路。
  for (const [module, names] of importedNames) {
    for (const name of names) {
      // 只认「被调用了」的 —— `await cancel_task(` / `cancel_task(`
      const called = new RegExp(`(^|[^\\w.])${escapeRegExp(name)}\\s*\\(`).test(source);
      if (!called) continue;
      push(module, '调用');
    }
  }

  // 3) ★★ 参数里的 Depends(...) —— FastAPI 的依赖注入
  //    `svc: TaskService = Depends(get_task_service)`
  //    `svc = Depends(get_task_service)`  （无注解，靠默认值）
  for (const m of source.matchAll(/=\s*Depends\(\s*([\w.]+)/g)) {
    push(m[1]!, 'Depends注入');
  }

  // 4) ★★ provider 函数体内真正构造的对象 —— 业务层的真身
  //    `def get_task_service() -> TaskService: return TaskService(...)`
  //    `def get_task_service(): return _service`
  for (const m of source.matchAll(
    /def\s+(\w+)\s*\([^)]*\)\s*(?:->\s*[\w.]+\s*)?:\s*\n?([^\n]*)/g,
  )) {
    const fnName = m[1]!;
    const body = m[2] ?? '';
    // 只看返回语句里的构造/引用
    for (const r of body.matchAll(/return\s+(?:await\s+)?([\w.]+)\s*\(/g)) {
      push(r[1]!, '依赖提供');
    }
    // 返回类型注解 `-> TaskService:`
    const retType = /->\s*([\w.]+)\s*:/.exec(
      source.slice(source.indexOf(`def ${fnName}`)),
    )?.[1];
    if (retType) push(retType, '依赖提供');
  }

  // 5) ★★★ 构造函数参数 —— **手写装配**（composition root）
  //
  //    ★★★ 这是 FastAPI 最常见的业务层依赖形态 ★★★
  //
  //    FastAPI 的 `Depends` 只覆盖了「HTTP 请求链路」上的依赖；
  //    但真实项目里，**业务层之间靠构造函数参数传递**：
  //
  //      class DataSourceImpl:
  //          def __init__(self, *, raw: AsyncSession, quant: AsyncSession, ...):
  //
  //    这个关系 `Depends` 完全看不见 —— 但它恰恰是**最关键的层间边**：
  //      入口 →（Depends）→ 业务层 →（构造参数）→ 业务层/基础层
  //
  //    ★ 只抽**类型注解**，因为那才是「它依赖什么」的证据。
  for (const m of source.matchAll(
    /def\s+__init__\s*\(([\s\S]*?)\)\s*(?:->[^:]*)?:/g,
  )) {
    const params = m[1] ?? '';
    for (const raw of splitParams(params)) {
      const p = raw.trim();
      if (!p || p.startsWith('*') || p.startsWith('self') || p.startsWith('cls')) continue;
      // `raw: AsyncSession` / `raw: AsyncSession = None` / `raw: "DataSourceImpl | None"`
      const tm = /^(\w+)\s*:\s*["']?([\w.\[\], |]+?)["']?\s*(?:=|$)/.exec(p);
      if (!tm) continue;
      const typeName = (tm[2] ?? '').trim();
      if (!typeName) continue;
      // ★ 排除基本类型 —— 只有「类」才可能是项目内的依赖
      if (/^(str|int|float|bool|bytes|list|dict|set|tuple|None|Any|Optional)$/i.test(typeName)) {
        continue;
      }
      // 取类型名的最后一段（`"DataSourceImpl | None"` → `DataSourceImpl`）
      const simple = typeName.split(/[|\s]/)[0]?.split(/[.\[]/).filter(Boolean).pop();
      if (!simple) continue;
      push(simple, '构造注入');
    }
  }

  // 6) ★★★ `async with session_scope(...)` —— 后台任务 / 自取 session
  //
  //    ★ 这是**绕过 Depends 的第二条通道** —— 用户明确问到的场景：
  //
  //      async with session_scope("raw") as session:
  //          ...
  //
  //    这时没有任何注入痕迹，只有「显式开 session」的语法事实。
  for (const m of source.matchAll(/async\s+with\s+([\w.]+)\s*\(/g)) {
    push(m[1]!, '会话作用域');
  }

  // 7) ★★★ `await get_redis()` / `create_async_engine(...)` —— 直接取资源
  //
  //    ★ 资源获取点 —— 不经过任何注入容器。
  //      这些是「基础层」的判定依据（持有资源的单元）。
  for (const m of source.matchAll(
    /(?:^|[^\w.])(?:await\s+)?([\w.]*(?:get_redis|get_cache|session_scope|create_async_engine|create_engine|get_session|get_db|from_url)[\w.]*)\s*\(/g,
  )) {
    const name = m[1] ?? '';
    if (!name) continue;
    push(name.split('.').pop() ?? name, '资源获取');
  }

  return refs;
}



/**
 * ★ 弱引用标记 —— 只是 import，不算真依赖。
 *
 *   与 chains.ts 的 isWeakEdge 保持一致。
 */