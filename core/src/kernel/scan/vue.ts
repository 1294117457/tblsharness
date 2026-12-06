import type { CodeUnit, MethodCall, MethodSig, Role } from '../ir/index.js';
import { foundationRole, role, supportRole, unknownRole } from '../ir/index.js';
import { detectIoImports } from '../taxonomy/architecture.js';
import {
  inferModuleCandidates,
  unitId,
  type RawEntry,
  type StackAdapter,
} from './adapter.js';
import { indexOfTopLevel, splitTopLevel } from './split.js';
import {
  extractLocalImports,
  extractTemplateComponents,
  flattenRoutes,
  hasExternalSdkImport,
  hasHttpCall,
  isTypeOnlyModule,
  normalizeFrontendPath,
  outboundRoutes,
  parseVueRoutes,
} from './frontend.js';

/**
 * Vue 适配器（Phase 0：正则版）。
 *
 * ★★ 与 v1 的根本区别：
 *   v1 —— 只扫**出站** API 调用（api.ts 里 http.get('/x')），
 *        把 router 文件当 'config'，前端**根本没有「路由」这个概念**。
 *   v2 —— ★ 抽**入站路由**（router 文件里的 route 定义），
 *        路由成为分类的主抓手；出站调用退化为「链路末端的出边」。
 *
 * ★ 入口抽象 —— 本技术栈的「入口」= 一个前端路由（path + 组件）。
 */

/** Vue 适配器。 */
export const vueAdapter: StackAdapter = {
  stack: 'vue',
  label: 'Vue',
  /**
   * ★★★ Vue 认哪些文件 —— **排除 Next.js / React 专属形态** ★★★
   *
   * 踩过的坑：Vue 的 `matches` 原本覆盖**所有** `.ts`，
   * 于是混合工程（Vue + React/Next）里的 React 文件被 Vue 抢走：
   *
   *   examples/d1/app/api/notes/route.ts  →  被判成 Vue 的 api 层
   *   （实际它是 Next.js 的路由处理器 → 入口层）
   *
   * ★ 判据：**Next.js App Router 的文件约定** ——
   *   app 目录下的 route.ts   → 路由处理器（React 专属）
   *   app 目录下的 page.tsx   → 页面（React 专属）
   *
   * ★ 只排除这些**明确的 React 约定**，其余 `.ts` 仍归 Vue ——
   *   因为 Vue 项目的 `.ts` 才是主流情况。
   */
  matches: (file) => {
    if (file.endsWith('.vue')) return true;
    if (!file.endsWith('.ts')) return false;
    // ★ Next.js App Router —— 排除
    if (/(^|\/)app\/.*\/(route|page)\.(tsx?|jsx?)$/.test(file)) return false;
    if (/(^|\/)app\/(route|page)\.(tsx?|jsx?)$/.test(file)) return false;
    return true;
  },
  scan(file, source, ctx): CodeUnit[] {
    const fqn = file.replace(/\.(vue|ts)$/, '');
    const kind = kindFromPath(file);
    if (!kind) return [];

    const domain = /@domain\s+([\w-]+)/.exec(source.slice(0, 400))?.[1];

    // ★★★ 真的解析出了 route 定义？—— 这才是「入口」的可靠判据
    //   ★ 旧版靠文件名（`/router/` 目录）猜 → 误判/漏判都很多
    const parsedRoutes = parseVueRoutes(source);
    const hasRoutes = parsedRoutes.length > 0;

    const role = roleOf(kind, source, hasRoutes, file.endsWith('.vue'));
    const unit: CodeUnit = {
      id: unitId(ctx.projectId, 'vue', fqn),
      projectId: ctx.projectId,
      stack: 'vue',
      role,
      fqn,
      file,
      kind,
      belong: 'primary',
      moduleCandidates: inferModuleCandidates(file, ctx),
      domain,
    };

    // ★ 出站调用（api.ts）—— 现在只作为「链路的出边」，不再当路由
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

    // ★★ 方法级调用（TS / Vue 的 setup 函数）
    //   `export function listPools() { return api.getPools() }`
    //   前端链路要能精确到「哪个函数调的」，不然跨栈对齐只能停在文件级。
    const tsMethods = extractTsMethods(source);
    if (tsMethods.length) unit.methods = tsMethods;

    if (kind === 'view' || file.includes('/router/')) {
      const permissions = [...source.matchAll(/permissions\s*:\s*\[([^\]]*)\]/g)].flatMap((m) =>
        [...(m[1] ?? '').matchAll(/'([^']+)'|"([^"]+)"/g)].map((p) => p[1] ?? p[2] ?? ''),
      );
      if (permissions.length) {
        unit.refs = permissions.map((p) => ({
          target: p,
          kind: 'config',
          note: 'required permission',
        }));
      }
    }

    // ★ 组件引用 —— 组件树的第一层
    const componentRefs = extractComponentRefs(file, source);
    if (componentRefs.length) {
      unit.refs = [...(unit.refs ?? []), ...componentRefs];
    }

    // ★★★ 资源使用画像 —— 「这个前端单元往哪发请求」
    //   ★ 直接发 HTTP 调用 → 基础设施·远程（已在 roleOf 里判过）
    const ioImports = detectIoImports(source, 'vue');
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
    //   `{ path: '/stock-panel', component: () => import('@/features/.../List.vue') }`
    //   不建这条边，前端每条路由的链路都只剩「路由器文件 + 布局」，
    //   看不到这个路由真正对应哪个页面。
    if (isRouterPath(file)) {
      const routeRefs = extractRouteComponentRefs(source);
      if (routeRefs.length) {
        unit.refs = [...(unit.refs ?? []), ...routeRefs];
      }
    }

    return [unit];
  },

  /**
   * ★ 抽入口 —— 路由文件里的每条路由定义。
   *
   *   `{ path: '/agent', component: () => import('@/views/Agent.vue') }`
   *   → Entry { role: 'route', label: '/agent', path: '/agent' }
   */
  findEntries(file, source, ctx): RawEntry[] {
    if (!isRouterFile(file)) return [];
    const parsed = parseVueRoutes(source);
    const flat = flattenRoutes(parsed);
    if (!flat.length) return [];

    const fqn = file.replace(/\.(vue|ts)$/, '');
    const ownerUnitId = unitId(ctx.projectId, 'vue', fqn);

    const entries: RawEntry[] = [];
    for (const route of flat) {
      const path = normalizeFrontendPath(route.path);
      entries.push({
        kind: 'frontend-route',
        label: path,
        path,
        method: 'GET',
        ownerUnitId,
        meta: route.meta,
        // ★ 页面组件 —— 让链路能从「路由」走到「界面层」
        component: route.component,
      });
    }
    return entries;
  },

  /**
   * ★ 旁挂识别 —— Vue 里少有，但 Pinia store / axios 实例算旁挂。
   */
  classifySatellite(file, source): 'cache' | 'util' | 'config' | 'mq' | 'other' | undefined {
    if (/\/stores?\//.test(file)) return undefined; // store 是链路的一环，不算旁挂
    if (/axios\.create/.test(source) && /client/.test(file)) return 'other';
    return undefined;
  },
};

/**
 * ★ 组件引用 —— 前端组件树的基础。
 *
 *   1. 模板里的组件标签  `<AgentTable />` → 找对应的 import
 *   2. import 的本地组件  `import X from '@/components/X.vue'`
 */
function extractComponentRefs(
  file: string,
  source: string,
): { target: string; kind: 'code'; note: string }[] {
  const imports = extractLocalImports(source);
  const refs: { target: string; kind: 'code'; note: string }[] = [];

  // 1) 模板标签 → import 名 → 路径
  if (file.endsWith('.vue')) {
    for (const tag of extractTemplateComponents(source)) {
      const spec = imports[tag];
      if (spec) {
        refs.push({
          target: spec,
          kind: 'code',
          note: `模板使用 <${tag}>`,
        });
      }
    }
  }

  // 2) 直接 import 的 .vue 组件
  for (const [name, spec] of Object.entries(imports)) {
    if (!/\.vue$/.test(spec)) continue;
    if (refs.some((r) => r.target === spec)) continue;
    refs.push({ target: spec, kind: 'code', note: `import ${name}` });
  }

  return refs;
}

/**
 * ★ 路由 → 页面组件的引用。
 *
 *   `{ path: '/x', component: () => import('@/features/x/X.vue') }`
 *   → ref { target: '@/features/x/X.vue' }
 *
 *   这是前端链路从「入口」走到「界面层」的那一跳。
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

  // 1) 动态 import —— `component: () => import('...')`
  const lazy =
    /component\s*:\s*(?:\(\s*\)\s*=>\s*)?import\s*\(\s*[`'"]([^`'"]+)[`'"]/g;
  let m: RegExpExecArray | null;
  while ((m = lazy.exec(source))) {
    push(m[1]!, '路由组件');
  }

  // 2) 直接组件标识 —— `component: FooView`
  //    需要配合 import 表还原成路径
  const imports = extractLocalImports(source);
  const direct = /component\s*:\s*([A-Z][A-Za-z0-9_]*)/g;
  while ((m = direct.exec(source))) {
    const spec = imports[m[1]!];
    if (spec) push(spec, '路由组件');
  }

  return refs;
}

/**
 * ★★★ 语义角色判定 —— **路由定义优先，资源调用其次**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v4 判定规则
 * ══════════════════════════════════════════════════════════════
 *
 *   1. **解析出了真实的 route 定义** → 入口层（★★ 语法级事实）
 *   2. **直接发出 HTTP 调用**        → 基础设施·远程（★★ 语法级事实）
 *   3. **纯类型文件**（只有 interface/type）→ 数据体
 *   4. **view / component / store / composable** → 功能层
 *   5. 目录约定兜底
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ 为什么「解析出 route」比「文件名像 router」可靠
 * ══════════════════════════════════════════════════════════════
 *
 * 旧判据：`/\/router\//.test(file)` —— **纯文件名猜测**。
 *   · 一个叫 `routes.ts` 的普通常量文件 → 误判成入口
 *   · 一个叫 `navigation.ts` 的真路由文件 → 漏判
 *
 * 新判据：**这个文件里真的解析出了 route 定义**（path + component）。
 *   → 这是语法级事实，与文件名无关 ✅
 *
 * ★ 同理，「api 层」也不再靠 `/api.ts$` 猜文件名，
 *   而是靠「**真的调了 http.get/post**」这个语法事实。
 */
function roleOf(
  kind: CodeUnit['kind'],
  source: string,
  hasRoutes: boolean,
  isSfc: boolean = false,
): Role {
  // 1) ★★★ 真的解析出了 route 定义 → 入口层（语法级事实）
  if (hasRoutes) return role('entry', 'fact');

  // 2) ★★★ 直接发出 HTTP 调用 → 基础设施·远程（语法级事实）
  //    ★ 这一条覆盖了所有 api 形态：
  //      api.ts / agentApi.ts / httpClient.ts / endpoints/pool.ts
  if (hasHttpCall(source)) return foundationRole('remote', 'fact');

  // 3) ★ 纯类型文件 → 数据体（不占层）
  //
  //   ★★★ v23：**组件 / 页面优先于类型判定** ★★★
  //
  //   ★ 问题（用户原话）：
  //     Vue SFC（`<script setup>`）里经常只有 interface 和编译宏：
  //
  //       <script setup lang="ts">
  //         export interface ScheduleFilters { q: string }
  //         const filters = defineModel<ScheduleFilters>('filters', { required: true })
  //         defineProps<{ showAdvanced: boolean }>()
  //         defineEmits<{ 'search-input': [] }>()
  //       </script>
  //
  //   ★ `isTypeOnlyModule` 只看「有没有 interface/type」，
  //     于是这个**组件**被判成数据体 ❌ ——
  //     而它其实是功能层（界面），不是数据载体。
  //
  //   ★ 判据（更硬的语法事实）：
  //     · 文件是 `.vue` → 它**一定是个组件**，不是数据体
  //     · 编译宏（defineProps / defineEmits / defineModel / defineExpose）
  //       → 它一定是个组件
  //
  //   ★ 真正的数据体是**独立的 .ts 模块**（`types.ts` / `interfaces.ts`）。
  if (isVueComponentSource(source, isSfc)) {
    // ★ 组件 → 落到下面的 kind 分支（view / component → 功能层）
  } else if (isTypeOnlyModule(source)) {
    return role('data', 'fact');
  }

  // 4) ★ 页面 / 组件 / store / composable → 功能层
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

/**
 * ★★★ v23：这个源文件**是不是一个 Vue 组件**（而不是数据体）。
 *
 * ★ 判据（两条，任一即可）：
 *
 *   ① 文件是 `.vue` —— SFC **永远**是组件
 *   ② 用了 Vue 编译宏 —— `defineProps` / `defineEmits` /
 *      `defineModel` / `defineExpose` / `defineOptions` / `defineSlots`
 *
 * ★ 为什么要有这条
 *
 *   组件里常只有 interface 和编译宏：
 *
 *     <script setup lang="ts">
 *       export interface ScheduleFilters { q: string }
 *       const filters = defineModel<ScheduleFilters>('filters', { required: true })
 *       defineProps<{ showAdvanced: boolean }>()
 *       defineEmits<{ 'search-input': [] }>()
 *     </script>
 *
 *   只看「有没有 interface」的话，它会被判成**数据体** ——
 *   但它其实是功能层（界面），不是数据载体。
 *
 *   ★ 真正的数据体是**独立的 .ts 模块**（`types.ts` / `interfaces.ts`）。
 */
function isVueComponentSource(source: string, isSfc: boolean): boolean {
  if (isSfc) return true;
  return /\bdefine(?:Props|Emits|Model|Expose|Options|Slots)\b/.test(source);
}

/** ★ 是否是路由文件 —— 前端链路的入口。 */
function isRouterPath(file: string): boolean {
  return /\/router\//.test(file) || /\/routes\.ts$/.test(file) || /\/router\.(ts|js)$/.test(file);
}

/**
 * ★★★ 从文件路径推 kind —— **只用于「缩小候选范围」**。
 *
 * ★★ 重要：这里的判断**不再决定层**，只决定 kind（供 UI 展示 / 分组用）。
 *   层由 `roleOf` 按**语法事实**判定。
 *
 * ★ v4 修复：旧版只认 `/api.ts$` → `agentApi.ts` / `endpoints/pool.ts` 全漏判。
 */
function kindFromPath(file: string): CodeUnit['kind'] | undefined {
  if (!file.includes('features/') && !file.includes('/app/') && !file.includes('/shared/')) {
    return undefined;
  }
  if (/\/router\//.test(file) || file.endsWith('/routes.ts')) return 'config';
  if (/\/stores?\//.test(file)) return 'store';
  if (/\/composables?\//.test(file)) return 'composable';
  // ★★★ api 判定放宽 —— 覆盖所有命名习惯
  //   /api.ts  /agentApi.ts  /endpoints/pool.ts  /api/client.ts
  if (/(^|\/)(api|apis)\.ts$/.test(file) || /\/api\/.*\.ts$/.test(file)) return 'api';
  if (/\/components?\//.test(file) || /\.vue$/.test(file)) {
    return /View\.vue$/.test(file) ? 'view' : 'component';
  }
  if (/\/shared\//.test(file)) return 'support';
  if (file.endsWith('.ts')) return 'support';
  return undefined;
}

/** ★ 判断是不是路由文件。 */
function isRouterFile(file: string): boolean {
  return (
    /\/router\//.test(file) ||
    /\/routes\.(ts|tsx|js|jsx)$/.test(file) ||
    /routes?\.(ts|tsx|js|jsx)$/.test(file)
  );
}

/**
 * 解析 axios 实例的 baseURL。
 *
 * ★ 为什么需要：
 *   前端 api.ts 写的是**相对 baseURL 的路径**：
 *     `http.get('/agent/models')` + `baseURL: '/api'` → 实际请求 `/api/agent/models`
 *   后端 Controller 标的是 `@RequestMapping("/api/agent")` → `/api/agent/models`
 *   不拼 baseURL，两边永远对不上，跨端关联就断了。
 *
 * ★ 解析来源（按可靠性排序）：
 *   1. `axios.create({ baseURL: '/api' })`     ← 同文件
 *   2. `import http from '@/shared/api/client'` → 该文件里的 baseURL
 *   3. `VITE_API_BASE_URL` 环境变量引用
 */
function resolveBaseUrl(source: string): string {
  // 1 & 3：同文件的 axios.create
  const create = /axios\.create\s*\(\s*\{([\s\S]{0,400}?)\}/.exec(source);
  if (create) {
    const base = /baseURL\s*:\s*[`'"]([^`'"]*)[`'"]/.exec(create[1] ?? '')?.[1];
    if (base !== undefined) return base;
  }
  // 3：VITE_API_BASE_URL
  const env = /VITE_API_BASE_URL\s*=\s*[`'"]([^`'"]*)[`'"]/.exec(source)?.[1];
  if (env !== undefined) return env;
  return '';
}

/** 拼 baseURL + 路径。 */
function joinBaseUrl(base: string, path: string): string {
  if (!base) return path;
  const b = base.replace(/\/$/, '');
  if (!b) return path;
  if (path.startsWith(b)) return path; // 已经带前缀了
  return `${b}${path.startsWith('/') ? '' : '/'}${path}`;
}

/**
 * ★★ TS / Vue 的方法签名 + 方法级调用。
 *
 *   形态：
 *     `export function listPools(q: Query): Promise<Pool[]> { ... }`
 *     `export const listPools = async (q: Query) => { ... }`
 *
 * ★ 只对「函数」做，不对组件的 `data()` / `computed` 做 ——
 *   前端真正有业务含义的是导出的函数。
 */
function extractTsMethods(source: string): MethodSig[] {
  const out: MethodSig[] = [];

  // 1) function 声明
  //
  // ★★★ v12：参数列表**不能用正则的 `([^)]*)`** ——
  //   函数类型参数里自带右括号：
  //
  //     function f(cb: (token: string | null) => void, n: number)
  //                                         ↑ 正则在这里就停了
  //
  //   `[^)]*` 会在这个 `)` 处截断 → 后面的参数全丢。
  //   所以改成：正则只匹配到左括号，参数内容用**括号配平**取。
  const fnRe = /(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(source))) {
    const name = m[1]!;
    const openIdx = m.index + m[0].length - 1;
    const paramsRaw = extractBalancedParams(source, openIdx);
    // ★ 返回类型 —— 从右括号往后找 `: Type`
    const after = source.slice(openIdx + 1 + paramsRaw.length);
    const retMatch = /^\s*:\s*([^={\n]+)/.exec(after);
    const body = extractTsBody(source, openIdx + 1 + paramsRaw.length);
    const calls = extractTsCalls(body);
    out.push({
      name,
      params: parseTsParams(paramsRaw),
      returns: retMatch?.[1]?.trim(),
      async: /async\s+function/.test(m[0]),
      calls: calls.length ? calls : undefined,
    });
  }

  // 2) const 箭头函数
  const arrowRe = /(?:^|\n)\s*(?:export\s+)?const\s+(\w+)\s*=\s*(async\s+)?\(/g;
  while ((m = arrowRe.exec(source))) {
    const name = m[1]!;
    const openIdx = m.index + m[0].length - 1;
    const paramsRaw = extractBalancedParams(source, openIdx);
    const after = source.slice(openIdx + 1 + paramsRaw.length);
    const retMatch = /^\s*:\s*([^={\n]+)?\s*=>/.exec(after);
    const body = extractTsBody(source, openIdx + 1 + paramsRaw.length);
    const calls = extractTsCalls(body);
    out.push({
      name,
      params: parseTsParams(paramsRaw),
      returns: retMatch?.[1]?.trim(),
      async: Boolean(m[2]),
      calls: calls.length ? calls : undefined,
    });
  }

  return out;
}

/**
 * ★★★ v12：从左括号开始，按**括号配平**取参数列表原文。
 *
 *   ★ 为什么不能用正则 `[^)]*`：
 *     函数类型参数里自带右括号 ——
 *     `f(cb: (token: string | null) => void, n: number)`
 *     正则会在内层 `)` 处截断，后面的参数全丢。
 *
 * @param source 源码
 * @param openIdx 左括号位置
 * @returns 括号内的内容（不含首尾括号）
 */
function extractBalancedParams(source: string, openIdx: number): string {
  let depth = 0;
  let inString: string | null = null;
  for (let i = openIdx; i < source.length; i++) {
    const c = source[i]!;
    if (inString) {
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === inString) inString = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      inString = c;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return source.slice(openIdx + 1, i);
    }
  }
  // ★ 没配平 —— 返回剩下的全部（宁可多也不要丢）
  return source.slice(openIdx + 1);
}

/**
 * TS 参数解析 —— `name: Type = default` → { name, type, default }。
 *
 * ★★★ v12：用 `splitTopLevel` —— 裸 `split(',')` 会把函数类型参数切坏：
 *
 *   `cb: (token: string | null) => void, n: number`
 *                     ↑ 这里面的逗号不是分隔符
 *
 *   裸切会得到 `{ name: 'cb', type: '(token: string | null) => void' }` 和
 *   `{ name: 'n', type: 'number' }` —— 第一个还算对，
 *   但 `cb: (a: string, b: number) => void` 这类就会被切碎。
 */
function parseTsParams(params: string): { name: string; type: string; default?: string }[] {
  if (!params.trim()) return [];
  return splitTopLevel(params)
    .map((p) => {
      // ★ 默认值也要按顶层 `=` 切 —— `x: number = (1, 2)` 的默认值里有逗号
      //
      // ★★ 但**不能**把 `=>` 当成默认值分隔符 ——
      //   `cb: (token: string | null) => void` 里的 `=>` 是箭头函数，
      //   误当成默认值会把类型截成 `(token: string | null)`，
      //   把 `> void` 塞进 default —— 完全是垃圾。
      const eqIdx = indexOfTopLevel(p, '=');
      const left = eqIdx === -1 ? p : p.slice(0, eqIdx);
      const def = eqIdx === -1 ? '' : p.slice(eqIdx + 1).trim();
      // ★ 冒号也要按顶层找 —— `cb: (a: string) => void` 的类型里有冒号
      const colonIdx = indexOfTopLevel(left, ':');
      if (colonIdx === -1) return { name: left.trim(), type: 'any', default: def || undefined };
      return {
        name: left.slice(0, colonIdx).trim(),
        type: left.slice(colonIdx + 1).trim(),
        default: def || undefined,
      };
    })
    .filter((p) => p.name);
}

/** TS 函数体 —— 从 `{` 开始，按花括号配平。 */
function extractTsBody(source: string, from: number): string {
  const start = source.indexOf('{', from);
  if (start === -1) return '';
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start + 1, i);
    }
  }
  return source.slice(start + 1);
}

/**
 * ★ TS 方法级调用 —— `api.listPools()` / `http.get('/x')`。
 *
 *   ★ 只记带接收者的 —— 裸函数调用多半是同文件函数。
 */
function extractTsCalls(body: string): MethodCall[] {
  const out: MethodCall[] = [];
  const seen = new Set<string>();
  // ★★★ v5 修复：**嵌套调用被吃掉**（与 Java / Python 同一个坑）
  //   消费式前缀会把 `foo(bar.baz())` 里的 `bar.baz` 吃掉。
  //   改用零宽 lookbehind。
  const re = /(?<![\w.$])([A-Za-z_$][\w$]*)\s*\.\s*(\w+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const owner = m[1]!;
    const target = m[2]!;
    // 噪音：控制台 / 断言 / 集合方法
    if (['log', 'warn', 'error', 'info', 'debug'].includes(target)) continue;
    if (['push', 'pop', 'shift', 'unshift', 'slice', 'splice', 'map', 'filter', 'forEach', 'find', 'includes', 'join', 'toString', 'hasOwnProperty'].includes(target)) {
      continue;
    }
    // 保留原始形态：`api.listPools`
    const raw = `${owner}.${target}`;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push({ target, owner, raw });
  }
  return out;
}
