import type {
  CodeUnit,
  HttpMethod,
  MethodCall,
  MethodSignals,
  MethodVisibility,
  Route,
  StructuralSignals,
} from '../../ir/index.js';
import { indexOfTopLevel, splitTopLevel } from '../split.js';
import { stripPythonCommentsAndStrings } from './utils.js';

/**
 * ★★★ Python 结构抽取。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 它负责四件事
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 表引用（__tablename__ / Table(...)）
 *   ② 路由（@app.get(...) / @router.post(...)）
 *   ③ 方法（签名 + 方法体 + 调用边）
 *   ④ 字段 / 接收者类型
 *
 * ★ 全部都作用在**剥掉注释与字符串**的骨架上 ——
 *   否则三引号文档字符串里的 def 会变成假方法。
 */

export function splitParams(params: string): string[] {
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
export function extractTables(source: string): NonNullable<CodeUnit['tables']> {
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
export function declaresTablename(source: string): boolean {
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

export function extractRoutes(source: string, owner: string): Route[] {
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
export function findNextDef(source: string, from: number): string {
  const m = /^\s*(?:async\s+)?def\s+(\w+)/m.exec(source.slice(from));
  return m?.[1] ?? 'anonymous';
}

/** 归一化路径。 */
export function normalizePath(path: string): string {
  const normalized = path.replace(/\{[^}]+\}/g, '{param}').replace(/\/{2,}/g, '/');
  return normalized.startsWith('/') ? normalized : `/${normalized}`;
}

/** 抽方法签名（含装饰器注解与方法级结构信号）。 */
export function extractMethods(source: string): {
  name: string;
  params: { name: string; type: string }[];
  returns?: string;
  async?: boolean;
  annotations?: string[];
  /** ★★★ v26：可见性 —— `_` 前缀 = 私有 */
  visibility?: MethodVisibility;
  /** ★ 方法体（缩进块）—— 用于抽方法级调用 */
  body: string;
  calls?: MethodCall[];
  signals?: MethodSignals;
}[] {
  const methods: {
    name: string;
    params: { name: string; type: string }[];
    returns?: string;
    async?: boolean;
    annotations?: string[];
    visibility?: MethodVisibility;
    body: string;
    calls?: MethodCall[];
    signals?: MethodSignals;
  }[] = [];
  const re = /^\s*(async\s+)?def\s+(\w+)\s*\(([^)]*)\)\s*(?:->\s*([^:\s]+))?\s*:/gm;
  // ★★★ v5：接收者类型表 —— 全文件共享（类属性 + 局部变量）
  const receiverTypes = extractPythonReceiverTypes(source, []);
  const importedSymbols = extractPythonImportedSymbols(source);
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const isAsync = Boolean(m[1]);
    const name = m[2] ?? '';
    const annotations = extractPythonLeadingDecorators(source, m.index);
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
    const calls = extractPythonCalls(body, perMethodTypes, importedSymbols);
    const signals = computePythonMethodSignals(body, calls, annotations);
    methods.push({
      name,
      params,
      returns: m[4],
      async: isAsync,
      annotations: annotations.length ? annotations : undefined,
      // ★★★ v26：**可见性** —— Python 的私有约定是 `_` 前缀
      //
      //   `def _helper()`      → 私有（模块内可见）
      //   `def __helper()`     → 私有（名字改写）
      //   `def helper()`       → 公开
      //
      //   ★ 这是 Python 的**语言级约定**（PEP 8），
      //     等价于 Java 的 `private` —— 用来分「辅助方法 vs 核心方法」。
      visibility: name.startsWith('_') ? 'private' : 'public',
      body,
      calls: calls.length ? calls : undefined,
      signals,
    });
  }
  return methods;
}

/** 抽取紧贴函数/类定义上方的 Python 装饰器列表（去参数）。 */
function extractPythonLeadingDecorators(source: string, defStart: number): string[] {
  const before = source.slice(0, defStart);
  const lines = before.split('\n');
  const decorators: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) {
      if (i === lines.length - 1) continue;
      break;
    }
    if (trimmed.startsWith('#')) continue;
    const dm = /^@([\w.]+)/.exec(trimmed);
    if (!dm) break;
    decorators.unshift(dm[1]!);
  }
  return decorators;
}

function computePythonMethodSignals(
  body: string,
  calls: MethodCall[],
  annotations: string[],
): MethodSignals | undefined {
  const stripped = stripPythonCommentsAndStrings(body);
  const branchMatches = stripped.match(/\b(?:if|elif|for|while|except)\b/g);
  const branchCount = 1 + (branchMatches?.length ?? 0);
  const hasLocalTransaction =
    /\b(?:transaction\.atomic|begin_nested)\s*\(|\basync\s+with\s+\w+\.begin\s*\(/.test(stripped);
  const isTrivialAccessor =
    annotations.includes('property') &&
    calls.length === 0 &&
    /^\s*return\s+self\.\w+\s*$/m.test(stripped.trim());

  const out: MethodSignals = {};
  if (isTrivialAccessor) out.isTrivialAccessor = true;
  if (hasLocalTransaction) out.hasLocalTransaction = true;
  if (branchCount > 1) out.branchCount = branchCount;
  return Object.keys(out).length ? out : undefined;
}

/**
 * 抽取 Python 单元级客观结构信号（零命名/目录猜测）。
 */
export function extractPythonSignals(source: string): StructuralSignals {
  const stripped = stripPythonCommentsAndStrings(source);
  const annotations: string[] = [];
  const annSeen = new Set<string>();
  const pushAnn = (a: string) => {
    if (!a || annSeen.has(a)) return;
    annSeen.add(a);
    annotations.push(a);
  };

  for (const m of stripped.matchAll(/^\s*@([\w.]+)/gm)) {
    const raw = m[1]!;
    pushAnn(raw);
    const tail = raw.split('.').pop();
    if (tail && tail !== raw) pushAnn(tail);
  }

  const superTypes: string[] = [];
  const supSeen = new Set<string>();
  for (const cm of stripped.matchAll(/^\s*class\s+\w+\s*\(([^)]*)\)\s*:/gm)) {
    for (const part of splitTopLevel(cm[1] ?? '')) {
      const bare = part.replace(/\[[^\]]*\]/g, '').trim();
      const simple = bare.split('.').pop()?.trim() ?? '';
      if (!simple || simple.includes('=') || supSeen.has(simple)) continue;
      supSeen.add(simple);
      superTypes.push(simple);
    }
  }

  const imports: string[] = [];
  const impSeen = new Set<string>();
  const pushImp = (mod: string) => {
    const clean = mod.trim();
    if (!clean || impSeen.has(clean)) return;
    impSeen.add(clean);
    imports.push(clean);
  };
  for (const m of stripped.matchAll(/^\s*from\s+([\w.]+)\s+import\b/gm)) {
    pushImp(m[1]!);
  }
  for (const m of stripped.matchAll(/^\s*import\s+([\w.]+)/gm)) {
    pushImp(m[1]!);
  }

  const isConstantOrEnum = superTypes.some((t) => /^(?:Enum|IntEnum|StrEnum|Flag|IntFlag)$/.test(t));
  const isException = superTypes.some((t) => /(?:Exception|BaseException|Error|Warning)$/.test(t));
  const hasProcessEntry = /if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(source);

  const fields = extractFields(source);
  const hasClasses = /^\s*class\s+\w+/m.test(stripped);
  const hasDefs = /^\s*(?:async\s+)?def\s+\w+/m.test(stripped);
  const hasOnlyFieldsAndAccessors =
    hasClasses &&
    !isConstantOrEnum &&
    !isException &&
    (fields.length > 0 || superTypes.includes('BaseModel') || superTypes.includes('TypedDict') || annotations.includes('dataclass')) &&
    !hasDefs;

  const isStatelessUtility =
    hasClasses &&
    !isConstantOrEnum &&
    !isException &&
    !hasProcessEntry &&
    annotations.includes('staticmethod') &&
    !/self\.\w+\s*=/.test(stripped);

  const modifiers: string[] = [];
  if (annotations.includes('dataclass')) modifiers.push('dataclass');

  return {
    annotations: annotations.length ? annotations : undefined,
    superTypes: superTypes.length ? superTypes : undefined,
    imports: imports.length ? imports : undefined,
    modifiers: modifiers.length ? modifiers : undefined,
    isConstantOrEnum: isConstantOrEnum || undefined,
    isException: isException || undefined,
    hasOnlyFieldsAndAccessors: hasOnlyFieldsAndAccessors || undefined,
    isStatelessUtility: isStatelessUtility || undefined,
    hasProcessEntry: hasProcessEntry || undefined,
  };
}

/**
 * ★ 抽取 Python 方法体（缩进块）。
 *
 *   从 `def` 行末开始，取后续所有缩进更深的行。
 */
export function extractBody(source: string, from: number): string {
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
export function extractPythonCalls(
  body: string,
  receiverTypes?: Map<string, string>,
  importedSymbols?: Map<string, string>,
): MethodCall[] {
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

  // ── 裸函数调用：识别从项目模块导入的函数直调（如 `await create_task(db, req)`）──
  if (importedSymbols?.size) {
    const bareRe = /(?<![\w.])([A-Za-z_]\w*)\s*\(/g;
    let bm: RegExpExecArray | null;
    while ((bm = bareRe.exec(body))) {
      const fnName = bm[1]!;
      const mod = importedSymbols.get(fnName);
      if (!mod || seen.has(fnName)) continue;
      seen.add(fnName);
      out.push({ target: fnName, receiver: mod, raw: fnName });
    }
  }

  return out;
}

/** 提取 `from <module> import <symbol> [as alias]` 的本地符号 → 模块映射。 */
export function extractPythonImportedSymbols(source: string): Map<string, string> {
  const map = new Map<string, string>();
  const importRe = /^\s*from\s+(\.{1,3}[\w.]*|[\w.]+)\s+import\s+(\(([^)]*)\)|([^\n]+))/gm;
  for (const m of source.matchAll(importRe)) {
    const mod = m[1]!;
    if (/^(typing|collections|datetime|pathlib|os|sys|re|json|asyncio|functools|itertools|enum|abc|dataclasses|pydantic|fastapi|starlette|sqlalchemy|sqlmodel|celery|pytest|unittest)\b/.test(mod)) {
      continue;
    }
    const list = m[3] ?? m[4] ?? '';
    for (const item of list.split(',')) {
      const trimmed = item.trim();
      if (!trimmed || trimmed === '*') continue;
      const parts = trimmed.split(/\s+as\s+/);
      const localName = (parts[1] ?? parts[0])?.trim();
      if (localName && /^\w+$/.test(localName)) {
        map.set(localName, mod);
      }
    }
  }
  return map;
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
export function extractPythonReceiverTypes(source: string, params: string[]): Map<string, string> {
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
export function extractFields(source: string): { name: string; type: string; required: boolean }[] {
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