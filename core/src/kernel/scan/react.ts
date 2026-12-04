import type { CodeUnit, Role, Route } from '../ir/index.js';
import { foundationRole, role, supportRole, unknownRole } from '../ir/index.js';
import { detectIoImports } from '../taxonomy/architecture.js';
import {
  inferModuleCandidates,
  unitId,
  type RawEntry,
  type StackAdapter,
} from './adapter.js';
import {
  extractLocalImports,
  flattenRoutes,
  hasExternalSdkImport,
  hasHttpCall,
  isNextRouteHandler,
  isTypeOnlyModule,
  nextRouteHandlerMethods,
  normalizeFrontendPath,
  outboundRoutes,
  parseReactRoutes,
} from './frontend.js';

/**
 * React 适配器（Phase 0：正则版）。
 *
 * ★ 与 Vue 适配器同构，只是路由语法不同：
 *   `createBrowserRouter([{ path: '/agent', element: <Agent/> }])`
 *   `<Route path="/agent" element={<Agent/>} />`
 *
 * ★ 体现「加一个技术栈 = 写一个 adapter」——
 *   核心（Entry / Role / Chain）完全不用动。
 */

/** React 适配器。 */
export const reactAdapter: StackAdapter = {
  stack: 'react',
  label: 'React',
  matches: (file) =>
    file.endsWith('.tsx') ||
    file.endsWith('.jsx') ||
    (file.endsWith('.ts') && isReactSource(file)),
  scan(file, source, ctx): CodeUnit[] {
    const fqn = file.replace(/\.(tsx|jsx|ts)$/, '');
    const kind = kindFromPath(file);
    if (!kind) return [];

    // ★★★ 真的解析出了 route 定义？—— 这才是「入口」的可靠判据
    //   ★ 旧版靠文件名（`/router/` 目录）猜 → 误判/漏判都很多
    //
    //   ★ 两种形态都要认：
    //     ① 路由表 —— `createBrowserRouter([{ path, element }])` / `<Route path=…>`
    //     ② Next.js App Router —— `export async function GET()`（文件即路由）
    const parsedRoutes = parseReactRoutes(source);
    const nextHandler = isNextRouteHandler(source);
    const hasRoutes = parsedRoutes.length > 0 || nextHandler;

    const unit: CodeUnit = {
      id: unitId(ctx.projectId, 'react', fqn),
      projectId: ctx.projectId,
      stack: 'react',
      role: roleOf(kind, source, hasRoutes),
      fqn,
      file,
      kind,
      belong: 'primary',
      moduleCandidates: inferModuleCandidates(file, ctx),
    };

    // ★ Next.js 路由处理器 → 它本身就是 HTTP 接口
    if (nextHandler) {
      const methods = nextRouteHandlerMethods(source);
      const p = nextRoutePath(file);
      unit.routes = methods.map((method) => ({
        method: method as Route['method'],
        path: p,
        rawPath: p,
        handler: method,
        stack: 'react' as const,
        owner: unit.id,
      }));
    }

    // ★ 出站调用
    if (kind === 'api') {
      const baseUrl = ctx.symbolTable?.baseUrl ?? resolveBaseUrl(source);
      const calls = outboundRoutes(source);
      if (calls.length) {
        unit.routes = calls.map((r) => ({
          ...r,
          path: joinBaseUrl(baseUrl, r.path),
          rawPath: joinBaseUrl(baseUrl, r.rawPath ?? r.path),
        }));
      }
    }

    // ★ 组件引用
    const componentRefs = extractComponentRefs(file, source);
    if (componentRefs.length) {
      unit.refs = componentRefs;
    }

    // ★★★ 资源使用画像 —— 「这个前端单元往哪发请求」
    //   ★ 直接发 HTTP 调用 → 基础设施·远程（已在 roleOf 里判过）
    const ioImports = detectIoImports(source, 'react');
    if (ioImports.length || hasHttpCall(source)) {
      unit.resourceUse = {
        direct: hasHttpCall(source) ? 'remote' : undefined,
        ioImports: ioImports.length ? ioImports : undefined,
        evidence: [
          hasHttpCall(source) ? '直接发出 HTTP 调用' : undefined,
          ioImports.length ? `外部依赖：${ioImports.join(', ')}` : undefined,
        ].filter((e): e is string => Boolean(e)),
      };
    }

    // ★ 路由 → 页面组件 —— 前端链路的第二跳
    if (isRouterPath(file)) {
      const routeRefs = extractRouteComponentRefs(source);
      if (routeRefs.length) {
        unit.refs = [...(unit.refs ?? []), ...routeRefs];
      }
    }

    return [unit];
  },

  /**
   * ★ 抽入口 —— 路由表里的每条路由。
   */
  findEntries(file, source, ctx): RawEntry[] {
    if (!isRouterFile(file)) return [];
    const parsed = parseReactRoutes(source);
    const flat = flattenRoutes(parsed);
    if (!flat.length) return [];

    const fqn = file.replace(/\.(tsx|jsx|ts)$/, '');
    const ownerUnitId = unitId(ctx.projectId, 'react', fqn);

    return flat.map((route) => {
      const path = normalizeFrontendPath(route.path);
      return {
        kind: 'frontend-route' as const,
        label: path,
        path,
        method: 'GET',
        ownerUnitId,
        meta: route.meta,
      };
    });
  },
};

/**
 * ★★★ 语义角色判定 —— **路由定义优先，资源调用其次**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v4 判定规则（与 Vue 适配器同构）
 * ══════════════════════════════════════════════════════════════
 *
 *   1. **解析出了真实的 route 定义** → 入口层（★★ 语法级事实）
 *   2. **直接发出 HTTP 调用**        → 基础设施·远程（★★ 语法级事实）
 *   3. **纯类型文件**（只有 interface/type）→ 数据体
 *   4. **page / component / hook / store** → 功能层
 *   5. 目录约定兜底
 *
 * ★ 与 Vue 的差别只在于 kind 的名字（page/component/hook/store）。
 */
function roleOf(
  kind: CodeUnit['kind'],
  source: string,
  hasRoutes: boolean,
): Role {
  // 1) ★★★ 真的解析出了 route 定义 → 入口层（语法级事实）
  if (hasRoutes) return role('entry', 'fact');

  // 2) ★★★ 直接发出 HTTP 调用 → 基础设施·远程（语法级事实）
  if (hasHttpCall(source)) return foundationRole('remote', 'fact');

  // 3) ★ 纯类型文件 → 数据体（不占层）
  if (isTypeOnlyModule(source)) return role('data', 'fact');

  // 4) ★ 页面 / 组件 / hook / store → 功能层
  //    ★ 用户决策：前端的「界面」与「状态」都归功能层，
  //      与后端的功能层（Service）语义对齐 —— 四分类才能横向对比。
  switch (kind) {
    case 'view':
    case 'component':
    case 'store':
    case 'composable':
      return role('function', 'graph');
    case 'config':
      return supportRole('config', 'fact');
    default:
      break;
  }

  // 5) ★ 兜底
  //    · 有第三方 SDK import → 基础设施·sdk
  //    · 否则 → 待定（等 refineRoles 用「谁引用我」定层）
  if (hasExternalSdkImport(source)) return foundationRole('sdk', 'graph');
  return unknownRole();
}

/** ★ 是否是路由文件 —— 前端链路的入口。 */
function isRouterPath(file: string): boolean {
  return (
    /\/router\//.test(file) ||
    /\/routes?\//.test(file) ||
    /\/routes?\.(tsx?|jsx?)$/.test(file) ||
    /\/router\.(tsx?|jsx?)$/.test(file)
  );
}

/**
 * ★★★ Next.js App Router 的路径推导 —— **文件路径就是路由**。
 *
 *   app/api/notes/route.ts       → /api/notes
 *   app/api/users/[id]/route.ts  → /api/users/[id]
 *   src/app/api/x/route.ts       → /api/x
 *
 * ★ 规则：
 *   1. 去掉 `route.ts` / `page.tsx` 文件名
 *   2. 找到 `app/` 目录的起点（`src/app/` 也算）
 *   3. 剩下的路径段拼成路由
 *   4. `[id]` → `:id`（动态段）
 */
function nextRoutePath(file: string): string {
  // ① 去掉文件名
  let p = file.replace(/\/(route|page)\.(tsx?|jsx?)$/, '');
  // ② 找到 app/ 起点
  const idx = p.indexOf('/app/');
  if (idx >= 0) {
    p = p.slice(idx + '/app'.length);
  } else {
    const m = /^(app)\//.exec(p);
    if (m) p = p.slice(m[1].length);
  }
  // ③ 动态段 → 路径参数
  p = p.replace(/\[\.\.\.(\w+)\]/g, ':$1*').replace(/\[(\w+)\]/g, ':$1');
  return p.startsWith('/') ? p : `/${p}`;
}

/**
 * ★★★ 从文件路径推 kind —— **只用于「缩小候选范围」**。
 *
 * ★★ 重要：这里的判断**不再决定层**，只决定 kind（供 UI 展示 / 分组用）。
 *   层由 `roleOf` 按**语法事实**判定。
 */
function kindFromPath(file: string): CodeUnit['kind'] | undefined {
  // ★★★ Next.js App Router —— 文件即路由
  //   `app/api/notes/route.ts` → 路由处理器（对外暴露 HTTP 接口）
  //   `app/about/page.tsx`     → 页面
  if (/\/route\.(tsx?|jsx?)$/.test(file)) return 'router';
  if (/\/page\.(tsx?|jsx?)$/.test(file)) return 'view';
  if (/\/routes?\//.test(file) || /routes?\.(tsx?|jsx?)$/.test(file)) return 'config';
  if (/\/pages?\//.test(file)) return 'view';
  if (/\/components?\//.test(file) || /\.tsx$/.test(file)) return 'component';
  if (/\/hooks?\//.test(file)) return 'composable';
  if (/\/stores?\//.test(file)) return 'store';
  // ★★★ api 判定放宽 —— 覆盖所有命名习惯
  //   /api.ts  /agentApi.ts  /endpoints/pool.ts  /api/client.ts
  if (/(^|\/)(api|apis)\.(tsx?|jsx?)$/.test(file) || /\/api\/.*\.(tsx?|jsx?)$/.test(file)) {
    return 'api';
  }
  if (/\/utils?\//.test(file) || /\/helpers?\//.test(file)) return 'support';
  if (file.endsWith('.ts')) return 'support';
  return undefined;
}

/** ★ 判断是不是路由文件。 */
function isRouterFile(file: string): boolean {
  return (
    /\/router\//.test(file) ||
    /\/routes?\//.test(file) ||
    /routes?\.(tsx?|jsx?)$/.test(file)
  );
}

/** ★ 判断是不是 React 源码（.ts 文件可能是任何东西）。 */
function isReactSource(file: string): boolean {
  return (
    /\/pages?\//.test(file) ||
    /\/components?\//.test(file) ||
    /\/hooks?\//.test(file) ||
    /\/stores?\//.test(file) ||
    /\/app\//.test(file)
  );
}

/** 抽组件引用。 */
function extractComponentRefs(
  _file: string,
  source: string,
): { target: string; kind: 'code'; note: string }[] {
  const imports = extractLocalImports(source);
  const refs: { target: string; kind: 'code'; note: string }[] = [];

  // JSX 里 <Foo /> 形式的组件使用
  for (const m of source.matchAll(/<([A-Z][A-Za-z0-9_]*)\b/g)) {
    const tag = m[1]!;
    const spec = imports[tag];
    if (spec) {
      refs.push({ target: spec, kind: 'code', note: `JSX 使用 <${tag}>` });
    }
  }

  // 直接 import 的组件文件
  for (const [name, spec] of Object.entries(imports)) {
    if (!/\.(tsx?|jsx?)$/.test(spec)) continue;
    if (refs.some((r) => r.target === spec)) continue;
    refs.push({ target: spec, kind: 'code', note: `import ${name}` });
  }

  return refs;
}

/**
 * ★ 路由 → 页面组件的引用（React）。
 *
 *   `{ path: '/x', element: <Foo /> }` 或 `lazy: () => import('./Foo')`
 */
function extractRouteComponentRefs(
  source: string,
): { target: string; kind: 'code'; note: string }[] {
  const refs: { target: string; kind: 'code'; note: string }[] = [];
  const seen = new Set<string>();

  const push = (target: string, note: string) => {
    if (!target || seen.has(target)) return;
    seen.add(target);
    refs.push({ target, kind: 'code', note });
  };

  const imports = extractLocalImports(source);

  // 1) 动态 import
  const lazy = /(?:element|component|lazy)\s*:\s*(?:\(\s*\)\s*=>\s*)?import\s*\(\s*[`'"]([^`'"]+)[`'"]/g;
  let m: RegExpExecArray | null;
  while ((m = lazy.exec(source))) {
    push(m[1]!, '路由组件');
  }

  // 2) JSX 组件 —— `element: <Foo />`
  const jsx = /(?:element|component)\s*:\s*<([A-Z][A-Za-z0-9_]*)/g;
  while ((m = jsx.exec(source))) {
    const spec = imports[m[1]!];
    if (spec) push(spec, '路由组件');
  }

  return refs;
}

/** 解析 baseURL。 */
function resolveBaseUrl(source: string): string {
  const create = /axios\.create\s*\(\s*\{([\s\S]{0,400}?)\}/.exec(source);
  if (create) {
    const base = /baseURL\s*:\s*[`'"]([^`'"]*)[`'"]/.exec(create[1] ?? '')?.[1];
    if (base !== undefined) return base;
  }
  const env = /(?:VITE|REACT_APP)_API_BASE_URL\s*=\s*[`'"]([^`'"]*)[`'"]/.exec(source)?.[1];
  if (env !== undefined) return env;
  return '';
}

/** 拼 baseURL + 路径。 */
function joinBaseUrl(base: string, path: string): string {
  if (!base) return path;
  const b = base.replace(/\/$/, '');
  if (!b) return path;
  if (path.startsWith(b)) return path;
  return `${b}${path.startsWith('/') ? '' : '/'}${path}`;
}
