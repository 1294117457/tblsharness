import type {
  CodeUnit,
  HttpMethod,
  MethodCall,
  ResourceUse,
  Role,
  Route,
} from '../ir/index.js';
import { foundationRole, role, unknownRole } from '../ir/index.js';
import {
  detectDirectResourceUsage,
  detectHeldResource,
} from '../taxonomy/resources.js';
import { extractProviders } from '../taxonomy/providers.js';
import { detectIoImports } from '../taxonomy/architecture.js';
import {
  inferModuleCandidates,
  unitId,
  type RawEntry,
  type StackAdapter,
} from './adapter.js';
import { indexOfTopLevel, splitTopLevel } from './split.js';

/**
 * Python FastAPI 适配器（Phase 0：正则版）。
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

/**
 * 拆参数列表 —— 逗号分隔，但要避开嵌套的 `[...]` / `(...)`。
 */
function splitParams(params: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of params) {
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/**
 * 抽表引用。
 *
 * 支持三种写法：
 *   1. `__tablename__ = "user"`              ← SQLAlchemy 声明式
 *   2. `__tablename__ = "public.user"`        ← 带 schema
 *   3. `Table("user", metadata, ...)`          ← SQLAlchemy 核心式
 *   4. `__table__ = Table("user", ...)`        ← 核心式赋值
 *
 * ★ 原始 SQL（`SELECT ... FROM x`）暂不抽 —— 噪声太大，
 *   误报一张表比漏一张表的代价更大。
 */
function extractTables(source: string): NonNullable<CodeUnit['tables']> {
  const tables: NonNullable<CodeUnit['tables']> = [];
  const seen = new Set<string>();

  const add = (raw: string, via: 'orm' | 'sqlalchemy') => {
    const [schema, key] = raw.includes('.') ? raw.split('.', 2) : [undefined, raw];
    const t = key ?? raw;
    if (!t || seen.has(t)) return;
    seen.add(t);
    tables.push({ key: t, schema, belong: 'primary', via });
  };

  // __tablename__ = "xxx"
  for (const m of source.matchAll(/__tablename__\s*(?::[^=]+)?=\s*["']([^"']+)["']/g)) {
    if (m[1]) add(m[1], 'orm');
  }
  // Table("xxx", ...) —— 核心式
  for (const m of source.matchAll(/\bTable\s*\(\s*["']([^"']+)["']/g)) {
    if (m[1]) add(m[1], 'sqlalchemy');
  }

  return tables;
}

/**
 * ★★★ v23：这个源文件**是不是声明了 `__tablename__`**。
 *
 * ★ 判据（三个条件都要满足）：
 *
 *   ① `__tablename__` 出现在**赋值左侧** —— `__tablename__ = "stock"`
 *      —— 而不是 `model.__tablename__`（读取别人的）
 *
 *   ② 那行**不在注释里** —— `# __tablename__ = "x"`
 *
 *   ③ 那行**不在字符串里** —— `"__tablename__ = 'x'"`
 *
 * ★ 为什么必须这么严（用户原话：「数据体中，我看到很多的 service 和 mapper」）：
 *
 *   实证（用户工程）：
 *     · `collector/src/common/health_spec.py`
 *       —— 注释里写「`model.__tablename__` 应该与 collect/model/*.py 保持一致」
 *       —— 老判据把它判成数据体 ❌（它其实是一份**规格文档**）
 *
 *     · `quantor/tools/check_sources.py`
 *       —— `tname = model.__tablename__` 只是**读别人的表名**
 *       —— 老判据也把它判成数据体 ❌（它其实是一个**检查脚本**）
 *
 *   ★ 这两个都判错的话，「数据体层」里就混进了一堆 Service / 工具 ——
 *     正是用户抱怨的「数据体里怎么有这么多 service 和 mapper」。
 */
function declaresTablename(source: string): boolean {
  // ── 先把注释和字符串里的内容**抹掉**（保留换行，好定位行）──
  const stripped = stripPythonCommentsAndStrings(source);

  // ── 再找「赋值左侧」的 __tablename__ ──
  //   `__tablename__ = "x"` / `__tablename__: str = "x"`
  //   ★ 前面不能有 `.` —— `model.__tablename__ = ...` 是改别人的属性，不是声明
  return /(?<![\w.])__tablename__\s*(?::[^=\n]+)?=/.test(stripped);
}

/**
 * ★ 把 Python 源码里的**注释**和**字符串字面量**抹掉。
 *
 * ★ 目的：让「关键词是否出现在代码里」的判定不被注释/文档字符串干扰。
 *
 * ★ 做法（逐字符扫描）：
 *   · `#` 到行尾 → 注释
 *   · `"""` / `'''` → 文档字符串（多行）
 *   · `"` / `'` → 普通字符串
 *   · 其它字符原样保留（用空格替换，保持长度/行号）
 */
function stripPythonCommentsAndStrings(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i]!;
    const next = source[i + 1];

    // ── 行注释 ──
    if (ch === '#') {
      while (i < n && source[i] !== '\n') {
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    // ── 三引号（文档字符串）──
    if ((ch === '"' || ch === "'") && next === ch && source[i + 2] === ch) {
      const quote = ch.repeat(3);
      out += '   ';
      i += 3;
      while (i < n) {
        if (source.startsWith(quote, i)) {
          out += '   ';
          i += 3;
          break;
        }
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    // ── 单行字符串 ──
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ' ';
      i++;
      while (i < n) {
        if (source[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          out += ' ';
          i++;
          break;
        }
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

/** 推 kind。 */
/**
 * ★ 抽模块里定义的**主要类名**。
 *
 * ★ Python 的单元身份是**模块路径**，但代码里互相引用时用的是**类名**：
 *
 *     # src/context/bar/service/bar_config_service.py
 *     class BarConfigService: ...
 *
 *     # src/context/bar/api/router/config.py
 *     from ...bar_config_service import BarConfigService
 *     _service = BarConfigService()
 *
 * ★ 所以要把类名单独记下来，方法级边才能把 `_service.list_bars`
 *   接回 `bar_config_service` 那个单元。
 *
 * ★ 取值优先级：
 *   ① `class XxxService` —— 服务类最可能是「主要类」
 *   ② `class XxxRepository` / `XxxRepo`
 *   ③ 第一个 class
 *   ④ 都没有 → 用模块名末段（兜底）
 */
function extractPythonSymbol(source: string): string | undefined {
  const classes = [...source.matchAll(/^class\s+(\w+)\s*[(:]/gm)].map((m) => m[1]!);
  if (!classes.length) return undefined;
  return (
    classes.find((c) => /Service$/.test(c)) ??
    classes.find((c) => /(Repository|Repo|Mapper|Client)$/.test(c)) ??
    classes[0]
  );
}

function inferKind(source: string, file: string): CodeUnit['kind'] {
  if (/class\s+\w+\s*\(\s*BaseModel\s*\)/.test(source)) return 'request';
  // ★★★ 「ORM 基类」判定 —— 只认**真正**的 SQLAlchemy DeclarativeBase
  //
  //   原来的正则 `/class\s+\w+\s*\([^)]*Base[^)]*\)/` 太宽：
  //   只要基类名里带 "Base" 就判成 po。
  //
  //   实证（collector）：`class FinBalancesheetService(FinStatementServiceBase)`
  //     → 基类名含 "Base" → 误判成 po（数据结构）→ 判成 data 层 ❌
  //     但它明明是采集服务（功能层）。
  //
  //   ★ 真实的 ORM 基类（实测）：
  //     RawBase / AttribBase / QuantBase / CapBase      ← 以 Base 结尾
  //     class AttribBase(DeclarativeBase):               ← 继承 DeclarativeBase
  //
  //   ★ 业务基类（要排除）：
  //     FinStatementServiceBase / ServiceBase / TaskBase
  //     → 它们以 "ServiceBase" / "TaskBase" 结尾，不是 ORM 基类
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
 * ★★★ FastAPI 的语义角色 —— **资源操作优先，目录兜底**。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么 Spring 用注解就能判层，FastAPI 不行
 * ══════════════════════════════════════════════════════════════
 *
 *   Spring  : @RestController / @Service / @Mapper → 注解直接给出层
 *   FastAPI : 没有分层注解 —— 层信息藏在**资源操作结构**里：
 *
 *     api/catalog.py
 *       └─ router.get("/services")            ← 入口层（装饰器）
 *            └─ Depends(get_catalog_service)  ← 功能层（编排）
 *                 └─ select(Model.x)         ← 基础层（直接操作资源）
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v4 判定规则（按优先级）
 * ══════════════════════════════════════════════════════════════
 *
 *   1. **有路由装饰器** → 入口层
 *   2. **直接操作资源**（select / redis 命令 / produce）→ 基础层
 *      ★★★ 这是**最硬的判据** —— 它不依赖任何命名 ★★★
 *   3. **契约类**（BaseModel）/ 实体（__tablename__）→ 数据结构
 *   4. **纯逻辑**（core 层，零 IO）→ 功能层
 *      ★ 用户决策：纯逻辑归功能层
 *   5. **有依赖注入 / provider** → 功能层
 *   6. 目录约定兜底
 *   7. 兜底 → 待定（等 refineRoles 用「谁调用我」定层）
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ 为什么「有 Depends」不能定层
 * ══════════════════════════════════════════════════════════════
 *
 * **`Depends` 只说明「谁提供这个依赖」，不说明「这个依赖是什么层」。**
 *
 *   Depends(get_redis_dep)         → 返回 aioredis.Redis → 基础层·缓存
 *   Depends(get_ref_query_service)  → 返回 RefQueryService  → 功能层
 *
 * 两者都是 Depends，但层完全不同 —— 所以 Depends 只能作为**弱信号**。
 *
 * ★ 真正的判据是「**它自己直接对资源下了什么命令**」：
 *   generic_repo.select(...)       → 直接操作存储 → 基础层 ✅
 *   materialize_lock.redis.set()   → 直接操作缓存 → 基础层 ✅
 *   data_source_impl（只调 repo）  → 不直接操作 → 功能层   ✅
 */
function roleOfPython(
  source: string,
  file: string,
  kind: CodeUnit['kind'],
  resourceUse: ResourceUse,
): Role {
  // 1) 路由 → 入口层（★★ 语法级事实 —— 装饰器）
  if (kind === 'router') return role('entry', 'fact');

  // 1.5) ★ 契约类 —— Pydantic 模型（BaseModel）是接口的入参/出参契约
  //      数据结构不占层（★ 语法级事实 —— 继承 BaseModel）
  if (kind === 'request' || kind === 'dto' || kind === 'response') return role('data', 'fact');

  // 1.8) ★★★ 架构契约 —— 仓储类永远是基础层
  //
  //   ★ 为什么这条必须排在规则 2 / 4 之前：
  //
  //     Python 的仓储层有个特点 —— **自己不写 SQL**。
  //     repo 层铁律（见 capital_repo.py 头部注释）：
  //       ① 第一个参数是 session: AsyncSession（由 service 传入）
  //       ② 不 commit（事务边界在 service 层）
  //       ③ 不开 session（本层不碰连接）
  //
  //     于是仓储方法通常**委托**给 base 里的公共函数：
  //       return await replace_rows_for_date(session, CapBlockTradeDB, rows, ...)
  //
  //     → 全文没有 select() → `resourceUse.direct` 为空
  //     → 也没有 IO import → `isPureLogic` 判真 → **规则 4 判成功能层** ❌
  //
  //   实证：capital_repo / news_repo / sector_repo / fundamental_repo
  //        以及所有 repo 包的 __init__.py 全部落到功能层。
  //
  //   ★ 判据（路径 + 类名，任一命中）：
  //     /repo/ 或 /repository/ 目录，或文件名 _repo.py
  //     类名以 Repository 结尾
  //
  //   ★ 标记为 'fact' —— 架构契约是**约定**，不该被调用者层级改写。
  if (isPythonRepositoryContract(source, file)) {
    return foundationRole('storage', 'fact');
  }

  // 2) ★★★ 直接操作资源 → 基础层（最硬的判据，不依赖命名）
  //     ★ 语法级事实 —— select() / redis.set() 这类命令不可能误判
  //
  //   ★★★ v5 修正：**「使用资源」≠「就是基础层」 ★★★
  //
  //   `resourceUse.direct` 的语义是「本单元出现了资源命令」，
  //   它**不等于**「资源就是本单元的职责」。
  //
  //     RedisScheduleLock.redis.set(...)     → 封装 → 基础层·缓存 ✅
  //     task/service.py 里的 redis.set(...)   → 使用 → 功能层 ✅
  //
  //   实证（collector）：task/service.py 是「任务对外 API」——
  //     建任务 / 查任务 / 中断任务 / 对账，纯编排。
  //     但它用 Redis 当状态存储（redis.hgetall / set / pipeline），
  //     于是被判成基础层·缓存 ❌
  //
  //   ★ 正确区分：
  //     封装资源 → 基础层    RedisClient / RedisLock / GenericRepo
  //     使用资源 → 保持原判  TaskService（拿 Redis 当状态存储）
  if (resourceUse.direct && isResourceEncapsulator(source, file)) {
    return foundationRole(resourceUse.direct, 'fact');
  }

  // 2.5) ★★★ 「用了资源但不是资源封装者」→ 功能层 ★★★
  //
  //   ★ 这是 v5 补上的**缺口**：
  //     有 resourceUse.direct（文件里出现了资源命令），
  //     但它**不是**资源封装者（只是在拿资源当状态存储/后端用）。
  //
  //   实证（collector/task/service.py）：
  //     async def cancel_task(task_id):
  //         redis = await get_redis()
  //         ...
  //         await redis.set(CANCEL_KEY_PREFIX + task_id, "1", ex=CANCEL_TTL_SECONDS)
  //         log_repo.audit(task_id, "cancel_requested")
  //
  //     ★ 它有 direct=cache，但：
  //       · 资源命令不占方法体主导（只是状态存储的一步）
  //       · 它的职责是「任务编排」——建/查/中断/对账
  //     → 功能层 ✅
  //
  //   ★ 之前为什么落到「待定」：
  //     规则 2 不成立（不是封装者）→ 规则 4 也不成立
  //     （isPureLogic 看到 direct 就说「不是纯逻辑」）
  //     → 一路掉到兜底 unknownRole() → 等 refineRoles 定层
  //     而 refineRoles 只在「有调用者」时才定层，没调用者就一直待定。
  if (resourceUse.direct) {
    return role('function', 'graph');
  }

  // 3) 数据结构（实体）★ 语法级事实 —— __tablename__
  //
  // ★★★ v23：**必须是「声明」**，不能只是「提到」 ★★★
  //
  //   ★ 问题（用户原话）：
  //     `__tablename__` 这个词出现在两种完全不同的位置：
  //
  //       ① **声明** —— `__tablename__ = "stock"`     → 它是数据体 ✅
  //       ② **读取** —— `tname = model.__tablename__` → 它只是在读别人的表名 ❌
  //       ③ **注释** —— 「`model.__tablename__` 应与 … 保持一致」 → 更不是 ❌
  //
  //   ★ 老判据 `/__tablename__/.test(source)` 把三种都算上了 ——
  //     于是 `tools/check_sources.py`（一个检查脚本）
  //     和 `common/health_spec.py`（一个文档模块）都被判成数据体 ❌
  //
  //   ★ 正确判据：**赋值形态** ——
  //     `__tablename__` 出现在**赋值左侧**，且**不在注释/字符串里**。
  if (kind === 'po') return role('data', 'fact');
  if (declaresTablename(source)) return role('data', 'fact');

  // 4) ★★★ 纯逻辑 / core 层 → 功能层
  //    「零 IO」是纯计算单元的**定义特征** —— 判据是「不碰任何资源」。
  //    ★ 这是「事实型否定」—— 可靠度接近 fact，但保留 graph 标记
  //      （万一它其实是个工具类，后面还能纠正）
  if (isPureLogic(source)) return role('function', 'graph');

  // 4.5) ★★★ 只持有资源、自己不直接操作 → 功能层（编排者）
  //
  //     ★★★ 这是「直接 vs 持有」的关键分叉 ★★★
  //
  //       class DataSourceImpl:
  //           def __init__(self, raw: AsyncSession):   ← 持有存储
  //               ...
  //           def get(self, key):
  //               return self.repo.load(key)           ← 不自己 select
  //
  //     它**不是**基础层（它不实现资源访问），它是**编排者** → 功能层。
  //
  //     ★ 判据：`resourceUse.held` 存在但 `resourceUse.direct` 不存在
  //       —— 语义上就是「拿着资源用，但不碰资源本身」。
  if (resourceUse.held && !resourceUse.direct) {
    return role('function', 'graph');
  }

  // 5) ★ 有依赖注入 → 功能层
  //    这是 FastAPI 的核心信号：它被别人 Depends 着。
  //    ★ 但 Depends 只能定位到「provider 函数」，不能定位到层 ——
  //      所以标记为 graph（可被 provider 的返回类型纠正）。
  if (/=\s*Depends\s*\(|:\s*\w+\s*=\s*Depends\s*\(/m.test(source)) {
    return role('function', 'graph');
  }

  // 6) 目录约定兜底（★ 最后手段 —— 命名不可靠，只在这里用）
  //    ★ 标记为 guess → refineRoles 可以纠正它
  if (/\/repo[s]?\//.test(file) || /_repo\.py$/.test(file)) {
    return foundationRole('storage', 'guess');
  }
  if (/\/persistence\//.test(file)) return foundationRole('storage', 'guess');
  if (/\/service[s]?\//.test(file) || /_service\.py$/.test(file)) return role('function', 'guess');
  if (/\/client[s]?\//.test(file) || /_client\.py$/.test(file)) {
    return foundationRole('remote', 'guess');
  }
  if (/\/model[s]?\//.test(file) || /\/schema[s]?\//.test(file)) return role('data', 'guess');

  // 7) ★ provider 函数（`def get_xxx() -> XxxService`）—— 依赖的中转站
  //    ★ 标记为 graph —— provider 的返回类型可以纠正它
  if (/^def\s+get_\w+\s*\(/m.test(source)) return role('function', 'graph');

  // ★ 兜底 —— 判不出，等 refineRoles 用「谁调用我」定层
  return unknownRole();
}

/**
 * ★★★ 判定「纯逻辑单元」—— **零 IO**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么这是可靠判据
 * ══════════════════════════════════════════════════════════════
 *
 * 很多项目都有明确的架构铁律：
 *
 *   Python  quantor:  `core/` 层**不 import sqlalchemy**（注释里反复强调）
 *   Java    常见的 clean architecture: domain 层不依赖 infra
 *
 * ★ 「零 IO」是**可静态验证的事实** ——
 *   只需要检查「有没有 import IO 库 / 有没有资源命令」，
 *   而不是「这个文件叫不叫 core」。
 *
 * ★ 零 IO 的单元 = 纯计算 / 纯数据变换 → 按用户决策归**功能层**。
 */
function isPureLogic(source: string): boolean {
  // 有任何资源命令 → 不是纯逻辑
  if (detectDirectResourceUsage(source)) return false;

  // import 了 IO 库 → 不是纯逻辑
  // ★ 用统一的 IO 库清单（taxonomy/architecture.ts）——
  //   避免这里和架构检测各写一套，导致判定不一致。
  if (detectIoImports(source, 'python').length) return false;

  // ★ 注：「持有资源类型注解」不在这里排除 ——
  //   「持有但不操作」= 编排者 = 功能层，由 roleOfPython 的 4.5 规则单独处理。
  //   如果这里排除，纯逻辑判定就会把编排者误判成「待定」。

  return true;
}

/**
 * ★★★ 这个 Python 单元是不是「仓储契约」—— 它的职责就是访问存储。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 *   Python 的 repo 层遵守「**自己不写 SQL**」的铁律：
 *     ① session 由 service 层传入
 *     ② 不 commit（事务边界在 service）
 *     ③ 不开 session（本层不碰连接）
 *
 *   所以仓储方法通常**委托**给 base 里的公共函数：
 *
 *     async def replace_block_trade(session, trade_date, rows):
 *         return await replace_rows_for_date(
 *             session, CapBlockTradeDB, rows, "trade_date", trade_date, ...
 *         )
 *
 *   → 全文**没有** select() / execute() → `resourceUse.direct` 为空
 *   → 也没有 IO import → `isPureLogic` 判真
 *   → 于是被「纯逻辑 → 功能层」规则判成**功能层** ❌
 *
 *   但它明明是仓储 —— 路径写着 /repo/，类名写着 CapitalRepository，
 *   文件头还写着「★ 资金面仓储」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（路径 + 类名，任一命中）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 路径在仓储目录：/repo/ /repos/ /repository/ /persistence/
 *      或文件名以 _repo.py 结尾
 *   ② 这个文件**自己**就是仓储类（主符号是 *Repository）
 *
 *   ★ __init__.py 也要算 —— 它在 /repo/ 目录下，
 *     是仓储包的入口，同样属于基础层。
 *
 *   ★★ ② 必须看「**主符号**」，不能只看「文件里有没有 Repository 类」 ★★
 *
 *     实证（collector）：adj_factor_service.py 里
 *       class AdjFactorService(...):
 *           class AdjFactorRepository:      ← 内嵌了一个仓储类
 *               ...
 *
 *     它是**采集服务**（功能层），只是内部定义了个仓储类。
 *     若用「文件里有 Repository 类」判 → 整个 service 被误判成基础层 ❌
 *
 *     ★ 正确做法：看这个文件的**主符号**是不是仓储 ——
 *       extractPythonSymbol() 的优先级是：*Service > *Repository > 第一个 class
 *       → adj_factor_service.py 的主符号是 AdjFactorService → 不是仓储 ✅
 */
function isPythonRepositoryContract(source: string, file: string): boolean {
  // ── ① 路径判据 ──
  const norm = file.replace(/\\/g, '/');
  const inRepoDir =
    /\/repos?\//.test(norm) ||
    /\/repositories\//.test(norm) ||
    /\/persistence\//.test(norm) ||
    /_repo\.py$/.test(norm);
  if (inRepoDir) return true;

  // ── ② 主符号判据 ──
  //   ★ 看这个文件的**主符号**是不是仓储，而不是「文件里有没有仓储类」。
  //   extractPythonSymbol 的优先级：*Service > *Repository > 第一个 class
  //   → adj_factor_service.py 的主符号是 AdjFactorService → 不是仓储 ✅
  const symbol = extractPythonSymbol(source);
  if (symbol && /(Repository|Repo)$/.test(symbol)) return true;

  return false;
}

/**
 * ★★★ 这个 Python 单元是不是「资源封装者」—— 资源**就是**它的职责。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 关键区分
 * ══════════════════════════════════════════════════════════════
 *
 *   `resourceUse.direct` 只说明「本单元出现了资源命令」，
 *   **不等于**「资源是本单元的职责」。
 *
 *     common/redis_client.py            → 封装 → 基础层·缓存 ✅
 *       def _build_client() -> aioredis.Redis:
 *           return aioredis.from_url(...)
 *
 *     collector/task/service.py         → 使用 → 功能层 ✅
 *       await redis.hgetall(TASK_KEY_PREFIX + task_id)   ← 拿 Redis 当状态存储
 *
 *   后者本质是**任务编排**，Redis 只是它的存储后端。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（三条，任一命中）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 路径/文件名像资源封装器
 *        /client/ /clients/ 目录，redis_client.py / db_client.py
 *        *_lock.py / *_repo.py / base.py（仓储基础设施）
 *
 *   ② 类名像资源封装器
 *        MaterializeLock / RedisClient / CacheClient / DbLock ...
 *        —— 「这个类存在的意义就是管这个资源」
 *
 *   ③ 方法在**资源接收者**上下命令
 *        def lock(self, redis): redis.set(...)      ← redis 是资源
 *        def list(self, session): session.execute(select(...))  ← session 是资源
 *        —— 方法名叫什么不重要，**它对资源下了命令**才重要
 *
 *   ★ ③ 是最可靠的判据 —— 它看的是「资源命令的接收者是谁」，
 *     而不是「方法名像不像资源命令」。
 *
 *   实证：
 *     MaterializeLock.lock(self, redis)      → redis.set(...)     → ③ 命中 → 基础层 ✅
 *     task/service.py.cancel_task(...)       → redis.set(...)     → ③ 不命中（redis 是局部变量）
 *                                                      → 功能层 ✅
 */
function isResourceEncapsulator(source: string, file: string): boolean {
  const norm = file.replace(/\\/g, '/');
  const name = norm.split('/').pop() ?? norm;

  // ── ① 路径 / 文件名判据 ──
  if (
    /\/clients?\//.test(norm) ||
    /_client\.py$/.test(name) ||
    /_lock\.py$/.test(name) ||
    /_repo\.py$/.test(name) ||
    /\/repo\/base\.py$/.test(norm) ||
    /redis_client\.py$/.test(name)
  ) {
    return true;
  }

  // ── ② 类名判据 ──
  //   ★ 用「主符号」而不是「文件里随便哪个类」——
  //     否则 service 里内嵌一个 Lock 类就会被误判。
  const symbol = extractPythonSymbol(source);
  if (symbol && /(Lock|Client|Gateway|Adapter)$/.test(symbol)) {
    return true;
  }

  // ── ④ 主符号是仓储类 ──
  if (symbol && /(Repo|Repository)$/.test(symbol)) {
    return true;
  }

  // ── ③ 资源接收者判据 ──
  //   ★★ 核心判据：命令的**接收者**是不是资源对象 ★★
  //
  //   形如 `<资源变量>.<命令>(` —— 资源变量来自：
  //     · 方法参数（self.redis / redis / session / conn）
  //     · 局部变量（redis = await get_redis()）
  //
  //   ★ 关键：必须是**资源类型**的接收者，
  //     任意对象的 `.get()` / `.set()` 不算。
  //   ★★ 并且：**资源操作要在本单元里占主导** ★★
  //     —— 不是「这个文件碰过资源」，而是「这个文件的**主要工作**就是操作资源」。
  return hasResourceReceiverCommand(source);
}

/**
 * ★ 这个单元里有没有「对资源接收者下命令」，**且资源操作占主导**。
 *
 *   形如：`<recv>.<cmd>(`  其中 `<recv>` 是资源类型的变量。
 *
 * ★ 资源接收者的名字特征：
 *   redis / cache / client / conn / session / db / kafka / producer / consumer
 *   / rds / s3 / bucket / store / repo / sql / raw / engine / pool
 *
 * ★ 资源命令：
 *   get / set / delete / hget / hset / execute / send / publish ...
 *
 * ★★★ 为什么不能只看「方法名」 ★★★
 *
 *   `MaterializeLock.lock(self, redis): redis.set(...)`
 *     → 方法名 `lock` 不像资源命令，但**它就是在操作 Redis** ✅
 *
 *   `OrderService.list(self, session): session.execute(select(...))`
 *     → 方法名 `list` 不像资源命令，但它**直接在查库** ✅
 *     （这个是真正的存储封装 —— 它自己下 SQL，不是委托给 repo）
 *
 * ★★★ 「占主导」怎么算 ★★★
 *
 *   把源码按「函数」切开，看**每个函数体里**资源命令占多少。
 *   只有「资源命令主导」的函数，才算这个单元在操作资源。
 *
 *   MaterializeLock:
 *     def lock(self, redis): redis.set(...)      ← 100% 资源 → 主导 ✅
 *
 *   task/service.py:
 *     def get_task_state(...): redis = await get_redis(); ...
 *                                            ← 1 个资源命令，但函数体还有别的逻辑
 *     def cancel_task(...):  ... 很多编排逻辑 ...  redis.set(...)
 *                                            ← 资源命令只占一小部分
 *     → 整体不主导 → 功能层 ✅
 */
function hasResourceReceiverCommand(source: string): boolean {
  const RESOURCE_RECV =
    /\b(redis|cache|client|conn|connection|session|db|database|kafka|producer|consumer|rds|bucket|store|repo|sql|raw|engine|pool)\b/i;
  // ★★★ 命令名要**不带点**地匹配 ★★★
  //   countResourceCommands 传进来的是命令名本身（'set' / 'execute'），
  //   如果正则里要求前面有 '.'，就永远匹配不上。
  const RESOURCE_CMD =
    /^(get|set|setnx|setex|delete|del|exists|expire|ttl|mget|hget|hset|hgetall|sadd|srem|zadd|zrange|incr|decr|pipeline|eval|execute|executemany|select|insert|update|send|send_async|publish|produce|ack|nack|consume|subscribe|commit_async|commit|rollback|begin|query|fetch|save|put)$/i;

  // ── 按函数切开 ──
  //   顶层 def / async def 之间的内容 = 一个函数体
  const fnRe = /(?:^|\n)[ \t]*(?:async\s+)?def\s+(\w+)\s*\([^)]*\)[^:\n]*:\n/g;
  const starts: { name: string; at: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(source))) starts.push({ name: m[1]!, at: m.index + m[0].length });

  if (!starts.length) {
    //   没有函数 —— 退化成「全文至少有 1 处」
    return countResourceCommands(source, RESOURCE_RECV, RESOURCE_CMD) >= 1;
  }

  // ── 逐个函数判断 ──
  let dominant = 0;
  let withResource = 0;
  for (let i = 0; i < starts.length; i++) {
    const bodyStart = starts[i]!.at;
    const bodyEnd = i + 1 < starts.length ? starts[i + 1]!.at : source.length;
    const body = source.slice(bodyStart, bodyEnd);

    const cmds = countResourceCommands(body, RESOURCE_RECV, RESOURCE_CMD);
    if (!cmds) continue;

    //   函数体的「语句数」≈ 行数（非空非注释非文档串）
    const lines = body
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('#'))
      .length;
    if (!lines) continue;

    withResource++;
    //   ★ 资源命令占这个函数体的一半以上 → 这个函数就是在操作资源
    if (cmds / lines >= 0.34) dominant++;
  }

  if (!withResource) return false;
  //   ★ 门槛：含资源命令的函数里，过半是资源主导 → 整个单元主导
  return dominant / withResource >= 0.5;
}

/** 数一个片段里有几处「对资源接收者下命令」。 */
function countResourceCommands(fragment: string, recvRe: RegExp, cmdRe: RegExp): number {
  const re = /(\w+)\s*\.\s*([A-Za-z_]\w*)\s*\(/g;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(fragment))) {
    if (!recvRe.test(m[1]!)) continue;
    if (!cmdRe.test(m[2]!)) continue;
    n++;
  }
  return n;
}

/** 抽 FastAPI 路由。 */
function extractRoutes(source: string, owner: string): Route[] {
  const routes: Route[] = [];
  const prefix = /APIRouter\s*\([^)]*prefix\s*=\s*["']([^"']+)["']/.exec(source)?.[1] ?? '';
  const re = /@(?:app|router)\.(get|post|put|delete|patch)\s*\(\s*["']([^"']+)["']([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const method = m[1]!.toUpperCase() as HttpMethod;
    const path = normalizePath(`${prefix}${m[2]}`);
    const rest = m[3] ?? '';
    const responseModel = /response_model\s*=\s*(\w+)/.exec(rest)?.[1];
    routes.push({
      method,
      path,
      rawPath: `${prefix}${m[2]}`,
      handler: findNextDef(source, re.lastIndex),
      returns: responseModel,
      stack: 'python',
      owner,
    });
  }
  return routes;
}

/** 找装饰器下面的函数名。 */
function findNextDef(source: string, from: number): string {
  const m = /^\s*(?:async\s+)?def\s+(\w+)/m.exec(source.slice(from));
  return m?.[1] ?? 'anonymous';
}

/** 归一化路径。 */
function normalizePath(path: string): string {
  const normalized = path.replace(/\{[^}]+\}/g, '{param}').replace(/\/{2,}/g, '/');
  return normalized.startsWith('/') ? normalized : `/${normalized}`;
}

/** 抽方法签名。 */
function extractMethods(source: string): {
  name: string;
  params: { name: string; type: string }[];
  returns?: string;
  async?: boolean;
  /** ★ 方法体（缩进块）—— 用于抽方法级调用 */
  body: string;
  calls?: MethodCall[];
}[] {
  const methods: {
    name: string;
    params: { name: string; type: string }[];
    returns?: string;
    async?: boolean;
    body: string;
    calls?: MethodCall[];
  }[] = [];
  const re = /^\s*(async\s+)?def\s+(\w+)\s*\(([^)]*)\)\s*(?:->\s*([^:\s]+))?\s*:/gm;
  // ★★★ v5：接收者类型表 —— 全文件共享（类属性 + 局部变量）
  const receiverTypes = extractPythonReceiverTypes(source, []);
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const isAsync = Boolean(m[1]);
    const name = m[2] ?? '';
    const rawParams = splitTopLevel(m[3] ?? '').filter(
      (p) => p && !p.startsWith('self') && !p.startsWith('cls'),
    );
    const params = rawParams
      .map((p) => {
        // ★ v12：按顶层 `=` 切 —— 默认值里可能有逗号（`x=(1, 2)`）
        const eqIdx = indexOfTopLevel(p, '=');
        const left = eqIdx === -1 ? p : p.slice(0, eqIdx);
        const parts = left.replace(/^\*/, '').split(':');
        return { name: parts[0]?.trim() ?? '', type: parts[1]?.trim() ?? 'any' };
      })
      .filter((p) => p.name);
    // ★ 方法体 = 缩进块
    const body = extractBody(source, m.index + m[0].length);
    // ★ 参数的类型也进接收者表 —— `def f(svc: PoolService)` → svc
    const perMethodTypes = new Map(receiverTypes);
    for (const [pName, pType] of extractPythonReceiverTypes(source, rawParams)) {
      if (!perMethodTypes.has(pName)) perMethodTypes.set(pName, pType);
    }
    const calls = extractPythonCalls(body, perMethodTypes);
    methods.push({
      name,
      params,
      returns: m[4],
      async: isAsync,
      body,
      calls: calls.length ? calls : undefined,
    });
  }
  return methods;
}

/**
 * ★ 抽取 Python 方法体（缩进块）。
 *
 *   从 `def` 行末开始，取后续所有缩进更深的行。
 */
function extractBody(source: string, from: number): string {
  const rest = source.slice(from);
  const lines = rest.split('\n');
  const body: string[] = [];
  let baseIndent: number | undefined;

  for (const line of lines) {
    if (!line.trim()) {
      if (body.length) body.push('');
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (baseIndent === undefined) {
      // 第一行非空 —— 它决定缩进基准
      baseIndent = indent;
      if (indent === 0) break; // 没有缩进 → 不是函数体
      body.push(line);
      continue;
    }
    if (indent === 0) break; // 回到顶层 → 函数结束
    body.push(line);
  }
  return body.join('\n');
}

/**
 * ★★ Python 方法级调用抽取。
 *
 *   形态：
 *     `self.service.list_pools()`  → owner=service
 *     `await service.fetch(q)`      → owner=service
 *     `svc.get(x)`                 → owner=svc
 *     `helper()`                   → 裸调用 → 跳过（多半是本模块函数）
 *
 * ★ 和 Java 一样：只记带接收者的调用。
 *
 * ★★★ v5：接收者类型解析 —— `receiverTypes` 提供「变量名 → 类型名」。
 *   Python 的类型线索来自：
 *     ① `self.<attr>` 的类型注解（`self.service: PoolService = Depends(...)`）
 *     ② 函数参数的类型注解（`def f(svc: PoolService)`）
 *     ③ 局部变量的类型注解（`mapper: PoolMapper = ...`）
 */
function extractPythonCalls(body: string, receiverTypes?: Map<string, string>): MethodCall[] {
  const out: MethodCall[] = [];
  const seen = new Set<string>();
  // ★★★ v5 修复：**嵌套调用被吃掉**（与 Java 同一个坑）
  //
  //   老写法的前缀 `(?:^|[^\w.])` 是**消费式**的 ——
  //   `foo(bar.baz())` 里 `foo(` 吃掉 '(' 后，`bar.baz` 就接不上了。
  //   而 Python 里 `return self.service.run(x)` 恰恰是这个形状，
  //   于是「路由 → service」这一跳正好丢掉。
  //
  //   改用 lookbehind（零宽）—— 看前一个字符但不吃掉它。
  const re = /(?<![\w.])(?:self\.)?(\w+)\s*\.\s*(\w+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const owner = m[1]!;
    const target = m[2]!;
    // 噪音过滤
    if (['print', 'len', 'str', 'int', 'float', 'bool', 'list', 'dict', 'set', 'range', 'isinstance', 'getattr', 'setattr', 'hasattr', 'super'].includes(target)) {
      continue;
    }
    if (['append', 'extend', 'get', 'keys', 'values', 'items', 'join', 'strip', 'split', 'format', 'replace', 'lower', 'upper', 'startswith', 'endswith'].includes(target)) {
      continue;
    }
    if (owner === 'self') continue;
    const raw = `${owner}.${target}`;
    if (seen.has(raw)) continue;
    seen.add(raw);
    // ★ 接收者类型 —— 有线索就带上，方法级边才能解析出来
    const receiver = receiverTypes?.get(owner);
    out.push({ target, owner, receiver, raw });
  }

  // ────────────────────────────────────────────────────────────
  // ★★★ v5：方法**引用**（不是调用）
  // ────────────────────────────────────────────────────────────
  //
  //   FastAPI 项目里极常见的一种写法 —— 把方法**当值传**：
  //
  //     await _handle(_service.list_bars)
  //                   ^^^^^^^^^^^^^^ 没有括号！
  //
  //   上面那个正则要求方法名后面跟 '('，这种就抓不到 ——
  //   结果「路由 → service」这一跳又断了。
  //
  //   ★ 怎么区分「方法引用」和「属性访问」？
  //     · 后跟 '('            → 调用（上面已经处理过）
  //     · 后跟 ',' / ')' / 空白 + 换行 → 引用
  //     · 后跟 '='            → 赋值（不是调用）
  //   ★ 只取**紧跟在 `(` 或 `,` 之后**的那种 —— 那是参数位置。
  const refRe = /(?<![\w.])(?:self\.)?(\w+)\s*\.\s*(\w+)(?![\w(])/g;
  let rm: RegExpExecArray | null;
  while ((rm = refRe.exec(body))) {
    const owner = rm[1]!;
    const target = rm[2]!;
    if (owner === 'self') continue;
    // ★ 排除明显的属性访问（`obj.attr` 后面跟 `=` 是赋值）
    const after = body[rm.index + rm[0].length] ?? '';
    if (after === '=' || after === '.') continue;
    // ★ 必须在「参数位置」—— 前面是 '(' 或 ','
    const before = body[rm.index - 1] ?? '';
    if (before !== '(' && before !== ',') continue;
    const raw = `${owner}.${target}`;
    if (seen.has(raw)) continue;
    seen.add(raw);
    const receiver = receiverTypes?.get(owner);
    out.push({ target, owner, receiver, raw });
  }

  return out;
}

/**
 * ★★★ Python 接收者类型表 —— 变量名 → 类型名。
 *
 * ★ 三个来源（优先级从高到低）：
 *   ① `self.<attr>: Type = ...`   —— 类属性（FastAPI 的 Depends 注入）
 *   ② 函数参数 `name: Type`        —— 依赖注入的参数
 *   ③ 局部变量 `name: Type = ...`  —— 方法内新建
 *
 * ★ 只认**带类型注解**的 —— Python 没有 Java 那样的字段声明，
 *   没有注解就是真猜不出来，宁可留空。
 */
function extractPythonReceiverTypes(source: string, params: string[]): Map<string, string> {
  const map = new Map<string, string>();

  // ① 类属性：`self.xxx: Type = ...`
  const attrRe = /self\.(\w+)\s*:\s*([A-Z]\w*)/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(source))) {
    map.set(m[1]!, m[2]!);
  }

  // ② 函数参数：`def f(svc: PoolService)`
  for (const p of params) {
    const pm = /(\w+)\s*:\s*([A-Z]\w*)/.exec(p);
    if (pm) map.set(pm[1]!, pm[2]!);
  }

  // ③ 局部变量：`mapper: PoolMapper = ...`
  const localRe = /(?:^|[;(\n])\s*(\w+)\s*:\s*([A-Z]\w*)\s*(?:=|\))/gm;
  while ((m = localRe.exec(source))) {
    const name = m[1]!;
    const type = m[2]!;
    if (!map.has(name)) map.set(name, type);
  }

  // ④ ★★★ 模块级单例：`_service = BarConfigService()`
  //
  //   ★ FastAPI 项目里极常见 —— 路由文件在模块层建一个 service 单例：
  //
  //     _service = BarConfigService()
  //     async def list_bars():
  //         return await _handle(_service.list_bars)
  //                        ^^^^^^^^ 这个接收者的类型只能从这句拿到
  //
  //   ★ 没有这一条，「路由 → service」这一跳就断了 ——
  //     因为 `_service` 只是个变量名，光看名字猜不出类型。
  const singletonRe = /^\s*(\w+)\s*(?::\s*([A-Z]\w*)\s*)?=\s*([A-Z]\w*)\s*\(/gm;
  while ((m = singletonRe.exec(source))) {
    const name = m[1]!;
    // ★ 优先用显式注解，否则用构造调用的类名
    const type = m[2] ?? m[3]!;
    if (type && !map.has(name)) map.set(name, type);
  }

  return map;
}

/** 抽 Pydantic / SQLAlchemy 字段。 */
function extractFields(source: string): { name: string; type: string; required: boolean }[] {
  const fields: { name: string; type: string; required: boolean }[] = [];
  const re = /^\s{4}(\w+)\s*:\s*([\w\[\],\s.|]+?)(?:\s*=\s*([^\n]+))?$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const name = m[1] ?? '';
    if (name.startsWith('_') || ['Field', 'Config', 'class', 'def'].includes(name)) continue;
    const type = (m[2] ?? '').trim();
    const hasDefault = Boolean(m[3]);
    const required = !hasDefault && !/\|.*None|Optional\[/.test(type);
    fields.push({ name, type, required });
  }
  return fields;
}

/**
 * ★ 跨文件引用抽取 —— Python 链路的骨架。
 *
 *   1. `from app.services import foo`      → 模块路径
 *   2. `import app.services.foo`            → 模块路径
 *   3. `foo()` / `Foo()` 调用                → 函数/类名（弱证据）
 *
 *   目标用**模块路径**（`app.services.foo`），因为 Python 单元的
 *   fqn 就是文件路径转的点分形式 —— 能直接对上。
 *
 * ★★ FastAPI 的依赖注入（Depends）——
 *
 *   FastAPI 没有 Spring 那种「字段声明」，依赖是通过**参数默认值**
 *   表达的：
 *
 *     async def create(req: CreateReq, svc: TaskService = Depends(get_task_service)):
 *                                              ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
 *
 *   `Depends(get_task_service)` 里的 `get_task_service` 是**当前模块里的
 *   一个函数**（或 import 进来的），它内部再去拿真正的 service。
 *
 *   ★ 静态扫描能做的：
 *     1. 抽出参数的类型注解（`req: CreateReq` → 契约类）
 *     2. 抽出 `Depends(x)` 里的 x —— 如果 x 是本模块定义的函数，
 *        那这个模块就是被依赖的一方；如果是 import 进来的，
 *        那 import 的模块就是被依赖的一方。
 *     3. 顺着 provider 函数（`def get_task_service()`）的函数体，
 *        找到它内部真正构造/返回的对象类型 —— 那才是业务层。
 *
 *   这三步合起来 ≈ Spring 的「字段声明」在 FastAPI 里的等价物。
 */
function extractPythonRefs(source: string): { target: string; kind: 'code'; note: string }[] {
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
  const importRe = /^\s*from\s+([\w.]+)\s+import\s+(\(([^)]*)\)|([^\n]+))/gm;
  for (const m of source.matchAll(importRe)) {
    const module = m[1]!;
    if (isStdlibOrThirdParty(module)) continue;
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

  const evidence: string[] = [];
  if (direct) evidence.push(`直接操作资源：${direct}`);
  if (held) evidence.push(`持有资源：${held}`);
  if (ioImports.length) evidence.push(`IO 依赖：${ioImports.join(', ')}`);
  if (evidence.length) out.evidence = evidence;

  return out;
}

/**
 * ★ 弱引用标记 —— 只是 import，不算真依赖。
 *
 *   与 chains.ts 的 isWeakEdge 保持一致。
 */
function isWeakNote(note: string): boolean {
  return note === 'import';
}

/** 正则转义。 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 标准库 / 第三方 —— 没有对应单元，跳过。 */
function isStdlibOrThirdParty(module: string): boolean {
  const root = module.split('.')[0] ?? module;
  return [
    'os',
    'sys',
    're',
    'json',
    'typing',
    'datetime',
    'pathlib',
    'logging',
    'asyncio',
    'abc',
    'enum',
    'dataclasses',
    'collections',
    'functools',
    'itertools',
    'math',
    'time',
    'uuid',
    'hashlib',
    'random',
    'subprocess',
    'threading',
    'unittest',
    'pydantic',
    'fastapi',
    'sqlalchemy',
    'httpx',
    'requests',
    'aiohttp',
    'numpy',
    'pandas',
    'pytest',
    'uvicorn',
  ].includes(root);
}
