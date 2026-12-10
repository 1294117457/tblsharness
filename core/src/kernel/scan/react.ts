import type { CodeUnit, Route, StructuralSignals } from '../ir/index.js';
import { unknownRole } from '../ir/index.js';
import { createProfileContext } from '../taxonomy/profiles/index.js';
import {
  classifyUnitByResourceSignals,
  classifyUnitStructure,
} from '../taxonomy/structure.js';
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
    const parsedRoutes = parseReactRoutes(source);
    const nextHandler = isNextRouteHandler(source);
    const hasRoutes = parsedRoutes.length > 0 || nextHandler;
    const httpCall = hasHttpCall(source);
    const sdkImport = hasExternalSdkImport(source);
    const typeOnly = isTypeOnlyModule(source);

    const kind = kindFromPath(file, source, { hasRoutes, httpCall, typeOnly });
    if (!kind) return [];

    const ioImports = detectIoImports(source, 'react');
    const modifiers: string[] = [];
    if (hasRoutes) modifiers.push('route-entry');
    if (typeOnly) modifiers.push('type-only');
    const imports = [
      ...new Set([
        ...ioImports,
        ...[...source.matchAll(/^\s*import\s+(?:[\w*{}\s,]+\s+from\s+)?['"]([^'"]+)['"]/gm)].map(
          (m) => m[1]!,
        ),
      ]),
    ];

    const signals: StructuralSignals = {
      imports: imports.length ? imports : undefined,
      modifiers: modifiers.length ? modifiers : undefined,
      hasOnlyFieldsAndAccessors: typeOnly || undefined,
      hasProcessEntry: nextHandler || undefined,
    };

    const unit: CodeUnit = {
      id: unitId(ctx.projectId, 'react', fqn),
      projectId: ctx.projectId,
      stack: 'react',
      role: unknownRole(),
      fqn,
      file,
      kind,
      belong: 'primary',
      moduleCandidates: inferModuleCandidates(file, ctx),
      signals,
    };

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

    const componentRefs = extractComponentRefs(file, source);
    if (componentRefs.length) {
      unit.refs = componentRefs;
    }

    if (ioImports.length || httpCall || (sdkImport && kind === 'support')) {
      unit.resourceUse = {
        direct: httpCall ? 'remote' : sdkImport && kind === 'support' ? 'sdk' : undefined,
        ioImports: ioImports.length ? ioImports : undefined,
        evidence: [
          httpCall ? '直接发出 HTTP 调用' : undefined,
          sdkImport && kind === 'support' ? '直接导入外部 SDK' : undefined,
          ioImports.length ? `外部依赖：${ioImports.join(', ')}` : undefined,
        ].filter((e): e is string => Boolean(e)),
      };
    }

    if (isRouterPath(file) || hasRoutes) {
      const routeRefs = extractRouteComponentRefs(source);
      if (routeRefs.length) {
        unit.refs = [...(unit.refs ?? []), ...routeRefs];
      }
    }

    const profileCtx = createProfileContext(['react'], ctx.profiles, [unit]);
    const sRole = classifyUnitStructure(unit, profileCtx);
    if (sRole) unit.role = sRole;
    const rRole = classifyUnitByResourceSignals(unit, profileCtx);
    if (rRole) unit.role = rRole;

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
 * ★ 基于语法与特征推 kind（分层交由 taxonomy/）。
 */
function kindFromPath(
  file: string,
  source: string,
  hints: { hasRoutes: boolean; httpCall: boolean; typeOnly: boolean },
): CodeUnit['kind'] | undefined {
  if (/\/route\.(tsx?|jsx?)$/.test(file) || hints.hasRoutes) return 'router';
  if (hints.httpCall) return 'api';
  if (hints.typeOnly) return 'dto';
  if (/\/page\.(tsx?|jsx?)$/.test(file)) return 'view';
  if (/\/routes?\//.test(file) || /routes?\.(tsx?|jsx?)$/.test(file)) return 'config';
  if (/\/pages?\//.test(file)) return 'view';
  if (/\/components?\//.test(file) || /\.(tsx|jsx)$/.test(file)) return 'component';
  if (/\bexport\s+(?:async\s+)?(?:function|const)\s+use[A-Z]\w*/.test(source) || /\/hooks?\//.test(file)) {
    return 'composable';
  }
  if (/\/stores?\//.test(file)) return 'store';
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
