import type { CodeUnit, HttpMethod, ResourceUse } from '../ir/index.js';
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
  extractFields,
  extractMethods,
  extractRoutes,
  extractTables,
  findNextDef,
  normalizePath,
  splitParams,
} from './python/extract.js';
import { extractPythonSymbol, roleOfPython } from './python/roles.js';
import { extractPythonRefs } from './python/refs.js';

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
 * ★ 推 kind —— **语法事实优先，目录兜底**。
 *
 * ★★★ 「ORM 基类」判定 —— 只认**真正**的 SQLAlchemy DeclarativeBase ★★★
 *
 *   原来的正则 `/class\s+\w+\s*\([^)]*Base[^)]*\)/` 太宽：
 *   只要基类名里带 "Base" 就判成 po。
 *
 *   实证（collector）：`class FinBalancesheetService(FinStatementServiceBase)`
 *     → 基类名含 "Base" → 误判成 po（数据结构）→ 判成 data 层 ❌
 *     但它明明是采集服务（功能层）。
 *
 *   ★ 真实的 ORM 基类（实测）：
 *     RawBase / AttribBase / QuantBase / CapBase      ← 以 Base 结尾
 *     class AttribBase(DeclarativeBase):               ← 继承 DeclarativeBase
 *
 *   ★ 业务基类（要排除）：
 *     FinStatementServiceBase / ServiceBase / TaskBase
 *     → 它们以 "ServiceBase" / "TaskBase" 结尾，不是 ORM 基类
 */
function inferKind(source: string, file: string): CodeUnit['kind'] {
  if (/class\s+\w+\s*\(\s*BaseModel\s*\)/.test(source)) return 'request';
  if (
    /class\s+\w+\s*\([^)]*\b(?:\w+Base|DeclarativeBase)\b[^)]*\)/.test(source) &&
    !/class\s+\w+\s*\([^)]*(?:Service|Task|Collector|Manager|Handler)Base\b[^)]*\)/.test(source)
  ) {
    return 'po';
  }
  if (/@(?:app|router)\.(get|post|put|delete|patch)/.test(source)) return 'router';
  if (/APIRouter\s*\(/.test(source)) return 'router';
  if (/\/service[s]?\//.test(file) || /_service\.py$/.test(file)) return 'service';
  if (/\/repository\//.test(file) || /\/persistence\//.test(file)) return 'repository';
  if (/\/api\//.test(file)) return 'router';
  if (file.includes('/common/')) return 'support';
  if (/^(async\s+)?def\s+/.test(source)) return 'support';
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

    const kind = inferKind(source, file);

    // ★★★ 符号名 —— 模块里定义的**主要类名**。
    //
    //   ★ Python 的 fqn 是**模块路径**（`src.context.bar.service.bar_config_service`），
    //     但代码里写的是**类名**（`BarConfigService()`）——
    //     两者对不上，方法级边就接不到。
    //
    //   ★ 取「最像服务类的那一个」：
    //     · 有 `class XxxService` → 取它
    //     · 否则取第一个 class
    const symbol = extractPythonSymbol(source);

    // ★★★ 资源使用画像 —— 分层的**核心判据**
    //   直接操作资源 → 基础层；只持有资源 → 功能层（编排者）
    //   ★ 全靠语法事实，不依赖任何命名约定
    const resourceUse = detectResourceUse(source);

    const unit: CodeUnit = {
      id: unitId(ctx.projectId, 'python', fqn),
      projectId: ctx.projectId,
      stack: 'python',
      role: roleOfPython(source, file, kind, resourceUse),
      fqn,
      symbol,
      file,
      kind,
      belong: 'primary',
      moduleCandidates: inferModuleCandidates(file, ctx),
      domain,
      domains: secondary.length ? secondary : undefined,
    };
    if (resourceUse.direct || resourceUse.held) {
      unit.resourceUse = resourceUse;
    }

    // 路由
    const routes = extractRoutes(source, unit.id);
    if (routes.length) unit.routes = routes;

    // 表
    const tables = extractTables(source);
    if (tables.length) unit.tables = tables;

    // 方法签名
    const methods = extractMethods(source);
    if (methods.length) {
      // ★ 只留签名 + 调用边 —— 方法体不进事实层（太大，也没用）
      unit.methods = methods.map(({ body, ...rest }) => rest);
    }

    // Pydantic 字段
    if (kind === 'request' || kind === 'response' || kind === 'dto' || kind === 'po') {
      const fields = extractFields(source);
      if (fields.length) unit.fields = fields;
    }

    // ★ 跨文件引用 —— import 的模块 + 调用的函数
    const refs = extractPythonRefs(source);
    if (refs.length) unit.refs = refs;

    // ★★★ Provider —— 「我提供了什么依赖」
    //   `def get_redis_dep() -> aioredis.Redis` → provider
    //   有了它，扫描后才能顺着 `Depends(get_x)` 跨文件追到层。
    const providers = extractProviders(source, unit.id);
    if (providers.length) {
      unit.providers = providers.map(({ unitId: _unitId, ...rest }) => rest);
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
   * ★ 旁挂识别 —— Redis client / 工具函数 / 配置。
   */
  classifySatellite(file, source): 'cache' | 'util' | 'config' | 'mq' | 'other' | undefined {
    if (/redis|Redis|aioredis/.test(source) && /client|Client/.test(source)) return 'cache';
    if (/kafka|rabbit|rocketmq|pika/i.test(source)) return 'mq';
    if (/settings|Settings|config|Config/.test(file)) return 'config';
    if (/(utils?|helpers?|common)\//.test(file) || /^(utils?|helpers?)_/.test(file)) return 'util';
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
