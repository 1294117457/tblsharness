import type { CodeUnit, HttpMethod, ResourceUse, UnitDep } from '../ir/index.js';
import { role, unknownRole } from '../ir/index.js';
import { createProfileContext } from '../taxonomy/profiles/index.js';
import {
  classifyUnitByResourceSignals,
  classifyUnitStructure,
} from '../taxonomy/structure.js';
import {
  inferModuleCandidates,
  unitId,
  type RawEntry,
  type StackAdapter,
} from './adapter.js';
import { extractProviders } from '../taxonomy/providers.js';
import { detectDirectResourceUsage, detectHeldResource } from '../taxonomy/resources.js';
import { detectIoImports } from '../taxonomy/architecture.js';
import {
  declaresTablename,
  extractFields,
  extractMethods,
  extractPythonSignals,
  extractRoutes,
  extractTables,
  findNextDef,
  normalizePath,
  splitParams,
} from './python/extract.js';
import { extractPythonSymbol, hasResourceReceiverCommand } from './python/roles.js';
import { extractPythonRefs } from './python/refs.js';

/** 将 Python 强依赖引用转为结构化的 UnitDep[]，对齐 Java 的 deps 视图与链路构建。 */
function buildPythonDeps(
  refs: readonly { target: string; kind: 'code'; note: string }[],
): UnitDep[] {
  const deps: UnitDep[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    let via: UnitDep['via'] | undefined;
    if (ref.note === '构造注入') via = '构造注入';
    else if (ref.note === 'Depends注入' || ref.note === '参数注入') via = '参数注入';
    if (!via) continue;
    const key = `${via}:${ref.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deps.push({ typeName: ref.target, via });
  }
  return deps;
}

/**
 * ★★★ Python 适配器 —— **编排层**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v25：**工程化拆分**
 * ══════════════════════════════════════════════════════════════
 *
 *   这个文件曾经有 1501 行，里面混着五件事：
 *
 *     ① 词法处理（剥注释/字符串）   → `python/utils.ts`
 *     ② 结构抽取（表/路由/方法/字段）→ `python/extract.ts`
 *     ③ 角色判定（7 条规则）         → `python/roles.ts`
 *     ④ 引用抽取（8 种注入通道）     → `python/refs.ts`
 *
 *   ★ 现在**本文件只做编排** —— 把上面四个模块串起来。
 *     它不再包含任何正则、任何判定逻辑。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ Python FastAPI 适配器（Phase 0：正则版）。
 *
 * ★ 提取点（设计文档 §7.3）：
 *   - @router.get/post/… → Route
 *   - class X(BaseModel) → request/response
 *   - class X(Base)（SQLAlchemy）→ po + __tablename__
 *   - async def → MethodSig(async: true)
 *   - @domain / @secondary_domain 装饰器
 *
 * ★ 入口抽象 —— 本技术栈的「入口」= 每个 @router.get 装饰的函数。
 *   一个 router 文件有 8 个接口 → 8 个 Entry。
 *
 * Phase 1 会换成 tree-sitter-python 或标准库 ast。
 */

/**
 * ★ 客观语法形态推导 kind（零目录/命名猜层）。
 */
function inferKind(source: string, hasRoutes: boolean): CodeUnit['kind'] {
  if (hasRoutes || /@(?:app|router)\.(?:get|post|put|delete|patch|websocket|api_route)/.test(source) || /\bAPIRouter\s*\(/.test(source)) {
    return 'router';
  }
  if (/class\s+\w+\s*\(\s*(?:[\w.]*\.)?(?:BaseModel|TypedDict)\b/.test(source) || /^\s*@dataclass\b/m.test(source)) {
    return 'request';
  }
  if (
    declaresTablename(source) ||
    (/class\s+\w+\s*\([^)]*\b(?:DeclarativeBase|\w+Base)\b[^)]*\)/.test(source) &&
      !/class\s+\w+\s*\([^)]*(?:Service|Task|Collector|Manager|Handler)Base\b/.test(source))
  ) {
    return 'po';
  }
  return 'support';
}

/**
 * ★★★ 资源使用画像 —— 分层的核心判据。
 *
 *   direct —— 直接对资源下了命令（select / redis.set / produce）
 *   held   —— 持有资源（类型注解 / 工厂调用）
 */
function detectResourceUse(source: string): ResourceUse {
  const direct = detectDirectResourceUsage(source);
  const held = detectHeldResource(source);
  const ioImports = detectIoImports(source, 'python');

  const out: ResourceUse = {};
  if (direct) out.direct = direct;
  if (held) out.held = held;
  if (ioImports.length) out.ioImports = ioImports;

  // ★★★ 证据链 —— 「为什么判成这一层」要能被人复核 ★★★
  //
  //   用户原话：「希望这个是可以追溯的」
  //   —— 分层结论必须带证据，否则用户只能凭感觉信任它。
  const evidence: string[] = [];
  if (direct) evidence.push(`直接操作资源：${direct}`);
  if (held) evidence.push(`持有资源：${held}`);
  if (ioImports.length) evidence.push(`IO 依赖：${ioImports.join(', ')}`);
  if (evidence.length) out.evidence = evidence;

  return out;
}

/** Python 适配器。 */
export const pythonAdapter: StackAdapter = {
  stack: 'python',
  label: 'Python / FastAPI',
  matches: (file) => file.endsWith('.py'),
  scan(file, source, ctx): CodeUnit[] {
    const fqn = file.replace(/\.py$/, '').replace(/\//g, '.');
    const domain = /@domain\s*\(\s*["']([\w-]+)["']\s*\)/.exec(source)?.[1];
    const secondary = [...source.matchAll(/@secondary_domain\s*\(([^)]*)\)/g)].flatMap((m) =>
      [...(m[1] ?? '').matchAll(/["']([\w-]+)["']/g)].map((x) => x[1] ?? ''),
    );

    const routes = extractRoutes(source, unitId(ctx.projectId, 'python', fqn));
    const kind = inferKind(source, routes.length > 0);
    const symbol = extractPythonSymbol(source);
    const resourceUse = detectResourceUse(source);
    const signals = extractPythonSignals(source);
    const tables = extractTables(source);
    const methods = extractMethods(source);
    const refs = extractPythonRefs(source);
    const providers = extractProviders(source, unitId(ctx.projectId, 'python', fqn));

    const unit: CodeUnit = {
      id: unitId(ctx.projectId, 'python', fqn),
      projectId: ctx.projectId,
      stack: 'python',
      role: unknownRole(),
      fqn,
      symbol,
      file,
      kind,
      belong: 'primary',
      moduleCandidates: inferModuleCandidates(file, ctx),
      domain,
      domains: secondary.length ? secondary : undefined,
      signals,
    };
    if (resourceUse.direct || resourceUse.held || resourceUse.ioImports?.length) {
      unit.resourceUse = resourceUse;
    }

    if (routes.length) unit.routes = routes;
    if (tables.length) unit.tables = tables;
    if (methods.length) {
      unit.methods = methods.map(({ body, ...rest }) => rest);
    }
    if (refs.length) {
      unit.refs = refs;
      const deps = buildPythonDeps(refs);
      if (deps.length) unit.deps = deps;
    }
    if (providers.length) {
      unit.providers = providers.map(({ unitId: _unitId, ...rest }) => rest);
    }

    // 委托 taxonomy/ 进行无命名初判
    const profileCtx = createProfileContext(['python'], ctx.profiles, [unit]);
    const sRole = classifyUnitStructure(unit, profileCtx);
    if (sRole) unit.role = sRole;

    // Python 直接资源命令需确认对资源接收者主导，避免把协调调用误当底层资源封装
    if (unit.resourceUse?.direct) {
      if (hasResourceReceiverCommand(source)) {
        const rRole = classifyUnitByResourceSignals(unit, profileCtx);
        if (rRole) unit.role = rRole;
      } else if (unit.role.supportKind === 'unknown') {
        unit.role = role('function', 'graph');
      }
    } else if (unit.resourceUse?.held && !unit.resourceUse?.direct && unit.role.supportKind === 'unknown') {
      unit.role = role('function', 'graph');
    } else if (refs.some((r) => r.note === 'Depends注入') && unit.role.supportKind === 'unknown') {
      unit.role = role('function', 'graph');
    }

    if (
      unit.kind === 'request' ||
      unit.kind === 'response' ||
      unit.kind === 'dto' ||
      unit.kind === 'po' ||
      unit.role.category === 'data'
    ) {
      const fields = extractFields(source);
      if (fields.length) unit.fields = fields;
      if (unit.kind === 'support' && unit.role.category === 'data') {
        unit.kind = tables.length ? 'po' : 'dto';
      }
    }

    return [unit];
  },

  /**
   * ★ 抽入口 —— 每个 @router.get 装饰的函数一个 endpoint。
   */
  findEntries(file, source, ctx): RawEntry[] {
    if (!file.endsWith('.py')) return [];
    const fqn = file.replace(/\.py$/, '').replace(/\//g, '.');
    const ownerUnitId = unitId(ctx.projectId, 'python', fqn);
    const prefix = /APIRouter\s*\([^)]*prefix\s*=\s*["']([^"']+)["']/.exec(source)?.[1] ?? '';
    const re = /@(?:app|router)\.(get|post|put|delete|patch)\s*\(\s*["']([^"']+)["']([^)]*)\)/g;

    const entries: RawEntry[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(source))) {
      const method = m[1]!.toUpperCase() as HttpMethod;
      const path = normalizePath(`${prefix}${m[2]}`);
      entries.push({
        kind: 'http',
        label: `${method} ${path}`,
        path,
        method,
        ownerUnitId,
        // ★★★ v6：方法名 —— 装饰器下面那个函数名。
        //   ★ 这是方法级链路的锚点：`@router.get("/config/bars")` → `list_bars`
        //   ★ 没有它，链路只能停在文件级（看不出是哪个端点函数）。
        handler: findNextDef(source, re.lastIndex),
      });
    }
    return entries;
  },

  /**
   * ★ 旁挂识别 —— 依据结构特征（不再靠目录/命名后缀猜）。
   */
  classifySatellite(_file, source): 'cache' | 'util' | 'config' | 'mq' | 'other' | undefined {
    const imports = extractPythonSignals(source).imports ?? [];
    if (imports.some((i) => /^(?:redis|aioredis)$/.test(i))) return 'cache';
    if (imports.some((i) => /^(?:kafka|aiokafka|confluent_kafka|pika|aio_pika)$/.test(i))) {
      return 'mq';
    }
    return undefined;
  },

  /**
   * ★★★ 引用抽取 —— FastAPI 版的「字段声明」。
   *
   *   Spring 的依赖在字段里，FastAPI 的依赖在参数默认值里。
   *   这里把两种语法统一翻译成 refs。
   */
  extractRefs(source) {
    return extractPythonRefs(source);
  },

  /**
   * ★ 参数类型 —— 契约类（Request / Response）的来源。
   *
   *   `async def create(req: CreateReq, ...)` → CreateReq 是契约
   *   `async def create(svc: Svc = Depends(...))` → 依赖注入
   */
  extractParamTypes(source) {
    const out: { name: string; type: string; via: 'annotation' | 'depends' | 'injection' }[] = [];
    // 只看函数签名 —— `def name(params) -> ret:`
    const re = /^\s*(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)\s*(?:->\s*([\w.\[\], |]+))?\s*:/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source))) {
      const params = m[2] ?? '';
      for (const raw of splitParams(params)) {
        const p = raw.trim();
        if (!p || p === '*' || p.startsWith('self') || p.startsWith('cls')) continue;
        // 拆出默认值
        const eq = p.indexOf('=');
        const decl = (eq >= 0 ? p.slice(0, eq) : p).trim();
        const def = eq >= 0 ? p.slice(eq + 1).trim() : '';
        const colon = decl.indexOf(':');
        const name = (colon >= 0 ? decl.slice(0, colon) : decl).trim().replace(/^\*/, '');
        const type = colon >= 0 ? decl.slice(colon + 1).trim() : '';
        if (!name) continue;
        if (/^Depends\s*\(/i.test(def) || /^fastapi\.Depends/i.test(def)) {
          // 依赖注入 —— 类型注解就是依赖的类
          if (type) out.push({ name, type, via: 'depends' });
          continue;
        }
        if (type) out.push({ name, type, via: 'annotation' });
      }
      // 返回类型注解 —— 也是契约
      const ret = m[3]?.trim();
      if (ret) out.push({ name: 'return', type: ret, via: 'annotation' });
    }
    return out;
  },
};

// ════════════════════════════════════════════════════════════
// 兼容导出 —— 旧的调用方从这里拿。
// ════════════════════════════════════════════════════════════

export {
  extractFields,
  extractMethods,
  extractRoutes,
  extractTables,
  findNextDef,
  normalizePath,
  splitParams,
} from './python/extract.js';
export { extractPythonSymbol, roleOfPython } from './python/roles.js';
export { extractPythonRefs } from './python/refs.js';
export {
  escapeRegExp,
  isStdlibOrThirdParty,
  stripPythonCommentsAndStrings,
} from './python/utils.js';
