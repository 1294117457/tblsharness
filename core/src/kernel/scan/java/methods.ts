import type { MethodCall, MethodSig, MethodSignals, MethodVisibility } from '../../ir/index.js';
import { parseParams } from './params.js';
import {
  CONTROL_KEYWORDS,
  INTERFACE_METHOD_RE,
  METHOD_RE,
  isInterfaceSource,
  normalizeAnnotation,
  type RawJavaMethod,
} from './types.js';

/**
 * ★★★ Java 方法抽取。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 它负责三件事
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 切出方法（签名 + 方法体 + 注解）
 *   ② 抽方法级调用边（`calls`）
 *   ③ 反推接收者类型（字段 / 参数 / 局部变量三来源合并）
 *
 * ★ 方法级调用边是**链路能往下走**的关键 ——
 *   没有它，`Controller.method → Service.method` 这一跳只能停在文件级。
 */

// ════════════════════════════════════════════════════════════
// ① 方法切分
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 抽取全部方法。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 三个难点
 * ══════════════════════════════════════════════════════════════
 *
 *   1. **raw 窗口要拿到方法体**
 *      方法级调用边（`calls`）全靠方法体。
 *
 *   2. **raw 窗口不能太大**
 *      窗口太大会把**上一个方法的注解**捞进来，导致路由挂错方法。
 *      保持 180 字符。
 *
 *   3. **类声明要排除**
 *      正则会把 `class Foo extends Bar` 误当成方法。
 *      判据：没有访问修饰符 / 返回类型是 class|interface|enum|record。
 */
export function extractMethods(source: string): RawJavaMethod[] {
  const results: RawJavaMethod[] = [];
  METHOD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = METHOD_RE.exec(source))) {
    const modifier = m[1]!;
    const returnType = m[2]!;
    const name = m[3]!;
    const params = m[4] ?? '';

    // ── raw 窗口：方法前的注解 + 签名 ──
    const before = source.slice(Math.max(0, m.index - 180), m.index);
    const raw = before + m[0];

    // ── 方法体：从 '{' 开始按花括号配平 ──
    const body = extractJavaBody(source, m.index + m[0].length);

    // ── 注解：只看紧挨着方法签名的那一段 ──
    const annotations = extractTrailingAnnotations(before);

    // ★ 判定「是不是真方法」——
    //   1. 返回类型是 class/interface/enum/record → 类声明
    //   2. 没有访问修饰符 → 不是方法（Java 方法至少有 public/protected/private）
    const isDeclaration =
      returnType === 'class' ||
      returnType === 'interface' ||
      returnType === 'enum' ||
      returnType === 'record' ||
      !modifier;

    const sigPrefix = m[0]!.slice(0, Math.max(0, m[0]!.indexOf('(')));
    const isStatic = /\bstatic\b/.test(sigPrefix);

    results.push({
      raw,
      returnType,
      name,
      params,
      modifier,
      isStatic,
      annotations,
      body,
      isDeclaration,
    });
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v23：**接口方法** —— 没有访问修饰符的那些
  // ══════════════════════════════════════════════════════════
  //
  //   ★ `METHOD_RE` 只认带 `public|protected|private` 的方法。
  //     Java 的接口方法**默认就是 public**，源码里通常不写修饰符：
  //
  //       public interface PoolMemberMapper {
  //         List<PoolMembershipRow> selectMemberCounts(List<Long> poolIds);
  //       }
  //
  //   ★ 所以 MyBatis Mapper 接口被扫成**零方法**的空壳 ——
  //     方法级边找不到目标方法，链路在 Mapper 那一跳断掉。
  if (isInterfaceSource(source)) {
    INTERFACE_METHOD_RE.lastIndex = 0;
    let im: RegExpExecArray | null;
    while ((im = INTERFACE_METHOD_RE.exec(source))) {
      const returnType = im[1]!;
      const name = im[2]!;
      const params = im[3] ?? '';

      // ── 跳过控制流 / 关键字 ──
      if (CONTROL_KEYWORDS.has(name)) continue;
      // ── 跳过类/接口声明 ──
      if (returnType === 'class' || returnType === 'interface') continue;

      // ── 已经由 METHOD_RE 抓到的不重复加 ──
      if (results.some((r) => r.name === name && r.isDeclaration !== true)) continue;

      const before = source.slice(Math.max(0, im.index - 180), im.index);
      const raw = before + im[0];
      const body = extractJavaBody(source, im.index + im[0].length);
      const annotations = extractTrailingAnnotations(before);

      results.push({
        raw,
        returnType,
        name,
        params,
        // ★ 接口方法没有访问修饰符 —— 标记成 'public'（Java 默认）
        modifier: 'public',
        annotations,
        body,
        isDeclaration: false,
      });
    }
  }

  return results;
}

/**
 * ★ 抽取紧挨在方法签名之前的注解。
 *
 *   从 `before` 的尾部往上扫，收集连续的 `@Xxx` 行。
 *   遇到非注解行就停（那是上一个方法的残留）。
 */
function extractTrailingAnnotations(before: string): string[] {
  const lines = before.split('\n');
  const out: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line) {
      // 空行 —— 如果已经收集到注解就停，否则继续往上找
      if (out.length) break;
      continue;
    }
    if (line.startsWith('@')) {
      for (const m of line.matchAll(/@([\w.]+)/g)) {
        out.unshift(normalizeAnnotation(m[1] ?? ''));
      }
      continue;
    }
    break; // 非注解行 → 停
  }
  return out;
}

/**
 * ★ 抽取 Java 方法体 —— 从 '{' 开始按花括号配平。
 *
 *   字符串字面量里的 '{' '}' 会干扰配平 —— 这里做一次处理。
 */
export function extractJavaBody(source: string, from: number): string {
  const start = source.indexOf('{', from);
  if (start === -1) return '';
  let depth = 0;
  let inString: string | null = null;
  let inChar = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    // 字符串/字符字面量
    if (inString) {
      if (ch === '\\') {
        i++; // 跳过转义
        continue;
      }
      if (ch === inString) inString = null;
      continue;
    }
    if (inChar) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === "'") inChar = false;
      continue;
    }
    if (ch === '"') {
      inString = '"';
      continue;
    }
    if (ch === "'") {
      inChar = true;
      continue;
    }
    // 行注释
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i);
      if (nl === -1) return source.slice(start + 1);
      i = nl;
      continue;
    }
    // 块注释
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i);
      if (end === -1) return source.slice(start + 1);
      i = end + 1;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start + 1, i);
    }
  }
  return source.slice(start + 1);
}

// ════════════════════════════════════════════════════════════
// ② 调用边
// ════════════════════════════════════════════════════════════

/**
 * ★★ 方法级调用抽取 —— 「这个方法体里调了谁」。
 *
 *   目标形态：
 *     this.poolService.listPools(q)   → owner=poolService, receiver=PoolService
 *     poolMapper.selectByCondition(x)  → owner=poolMapper, receiver=poolMapper
 *     helper.doIt()                   → owner=helper
 *
 * ★ 只记**带接收者**的调用 —— 裸方法名（`validate(x)`）多半是本类自己的方法，
 *   记进去噪音太大（而且自己调自己是死循环边的来源）。
 */
export function extractMethodCalls(
  methodBody: string,
  fieldTypes: Map<string, string>,
  selfClass?: string,
  /** ★ v14：本类已声明的方法名 —— 用来识别「同类裸调用」 */
  selfMethodNames?: ReadonlySet<string>,
): MethodCall[] {
  const out: MethodCall[] = [];
  const seen = new Set<string>();

  // `接收者.方法名(` —— 接收者允许 this / 变量名 / 链式调用
  //
  // ★★★ v5 修复：**嵌套调用被吃掉**
  //
  //   老写法：`/(?:^|[^\w.$])(...)\s*\.\s*(\w+)\s*\(/g`
  //   —— 前面的「分隔符」被**消费**掉了，于是同一个语句里的第二个调用接不上：
  //
  //     return ApiResponse.ok(authService.login(request));
  //            ^^^^^^^^^^^^^ 吃掉 '(' 之后，authService.login 匹配不上
  //
  //   → 结果：**嵌套在别人参数里的调用全都丢了**。
  //     而 `return ApiResponse.ok(...)` 恰恰是最典型的 Controller 写法 ——
  //     也就是说「接口 → Service」这一跳，最关键的那一条恰好丢了。
  //
  //   新写法：用 **lookbehind**（零宽断言）代替消费式前缀。
  //   看的是「前面那个字符是什么」，但不把它吃掉。
  const re = /(?<![\w.$])(this(?:\.\w+)*|\w+)\s*\.\s*(\w+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(methodBody))) {
    const owner = m[1]!;
    const target = m[2]!;

    // ★ 过滤噪音 ——
    //   · `this` 单独出现 → 调的是本类方法，交给 refs 处理
    //   · 链式调用 `a.b.c()` → owner 记 `a.b`
    //   · 常见的非方法调用（字符串 / 集合 / 系统类）
    if (owner === 'this') continue;
    if (target === 'toString' || target === 'equals' || target === 'hashCode') continue;
    if (
      target === 'log' ||
      target === 'info' ||
      target === 'warn' ||
      target === 'error' ||
      target === 'debug'
    ) {
      continue;
    }

    // 链式调用 → 取最后一段作为 owner
    const lastSeg = owner.split('.').pop() ?? owner;

    // ★ 构造器调用 `new FooService()` —— owner 就是类型名。
    //   这不是「调用某个对象的方法」，而是「创建了一个对象」——
    //   属于引用关系（refs），不属于方法调用边。
    if (selfClass && lastSeg === selfClass) continue;
    if (new RegExp(`\\bnew\\s+${escapeRegExpClass(lastSeg)}\\s*\\(`).test(methodBody)) continue;

    // ★ JDK / 框架类型 —— 没有对应的代码单元，记进来只会污染
    if (JDK_TYPES.has(lastSeg)) continue;

    const receiver = fieldTypes.get(lastSeg);

    const raw = `${owner}.${target}`;
    if (seen.has(raw)) continue;
    seen.add(raw);

    out.push({
      target,
      owner: lastSeg,
      receiver,
      raw,
      // ★★★ v9：调用实参 —— 「这次调用把谁传进去了」
      //
      //   ★ 为什么需要：
      //     Spring/MyBatis-Plus 的常见写法是**把 Mapper 当参数传给工具方法**：
      //
      //       List<NoticePO> rows = TopN.query(noticeMapper, wrapper, n);
      //
      //     这里 `noticeMapper` 是**实参**，不是接收者 ——
      //     所以调用边是 `TopN.query`，而 `NoticeMapper` 压根没出现在
      //     `receiver` 里。
      //
      //   ★ 有了 args，就能顺着实参找到「这个 Service 方法最终碰了哪个 Mapper」。
      args: extractCallArgs(methodBody, m.index + m[0].length),
    });
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v14：**同类裸调用** —— `memberCounts(rows)`
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（用户原话：「链路断在 Service 内部」）：
  //
  //     public List<PoolVO> list(PoolQuery q) {
  //       List<StockPoolPO> rows = stockPoolMapper.selectPage(q);
  //       Map<Long, Integer> counts = memberCounts(rows);   ← ★ 裸调用
  //       return toVO(rows, counts);
  //     }
  //
  //     private Map<Long, Integer> memberCounts(List<StockPoolPO> rows) {
  //       return poolMemberMapper.selectMemberCounts(rows);
  //     }
  //
  //   ★ Java 里同类的私有辅助方法**不需要接收者**。
  //     上面只记「带接收者」的调用（`x.y()`）——
  //     这条边整个丢了，方法级链子在「Service 内部」就断了，
  //     `PoolMemberMapper.selectMemberCounts` 完全看不见。
  //
  //   ★ 解法的**安全边界**（宁缺毋滥）：
  //     只有当调用名**恰好**是本类已声明的方法名时，才标成「同类调用」。
  //
  //       memberCounts(rows)  → 本类有 memberCounts → ✅ 同类调用
  //       Validate.check(...) → 本类没有 check      → ❌ 不是同类调用
  //
  //   ★ 还要排除**方法声明本身** ——
  //     `private Map<Long, Integer> memberCounts(...)` 里的 `memberCounts`
  //     是声明，不是调用 —— 否则会产生自环边。
  if (selfMethodNames && selfMethodNames.size) {
    // ── 先把「声明区」切掉 ──
    //   方法体是从 `{` 开始的 —— 只扫 `{` 之后的部分。
    const braceAt = methodBody.indexOf('{');
    const bodyOnly = braceAt >= 0 ? methodBody.slice(braceAt + 1) : methodBody;

    // ★ 裸调用 —— 一个标识符后面紧跟 `(`，且前面不是标识符/点
    const bareRe = /(?<![\w.$])([A-Za-z_]\w*)\s*\(/g;
    let bm: RegExpExecArray | null;
    while ((bm = bareRe.exec(bodyOnly))) {
      const name = bm[1]!;
      // ★ 关键字 / 控制流 —— 不是方法调用
      if (CONTROL_KEYWORDS.has(name)) continue;
      // ★ 必须是本类声明过的方法
      if (!selfMethodNames.has(name)) continue;

      const raw = name;
      if (seen.has(raw)) continue;
      seen.add(raw);

      out.push({
        target: name,
        // ★ 没有接收者 —— 「同类」的标记
        owner: undefined,
        receiver: undefined,
        raw,
        // ★★★ `self: true` —— 告诉下游「这是同类调用」
        //
        //   ★ 为什么用**独立的标志位**而不是靠 owner 缺失来判断：
        //     owner 缺失也可能是「调用了一个静态导入的方法」——
        //     那种情况本类并没有声明它，不该被当成同类调用。
        self: true,
      });
    }
  }

  return out;
}

/**
 * ★★★ v9：抽取一次调用的**实参** —— 「传了谁进去」。
 *
 * ★ 用途：
 *   `TopN.query(noticeMapper, wrapper, n)`
 *   → args = ['noticeMapper', 'wrapper', 'n']
 *
 *   有了它才能知道「这个 Service 方法最终操作了哪个 Mapper」——
 *   因为 Mapper 是**作为参数**传进去的，不是接收者。
 *
 * @param body 方法体
 * @param from 括号位置（`(` 的下标 + 1）
 */
export function extractCallArgs(body: string, from: number): string[] | undefined {
  const args: string[] = [];
  let depth = 0;
  let current = '';
  let inString: string | null = null;

  for (let i = from; i < body.length; i++) {
    const ch = body[i]!;

    // ── 字符串字面量 ──
    if (inString) {
      if (ch === '\\') {
        current += ch + (body[i + 1] ?? '');
        i++;
        continue;
      }
      if (ch === inString) {
        inString = null;
        current += ch;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      current += ch;
      continue;
    }

    // ── 括号配对 ──
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) {
        // ★ 调用结束 —— 收尾
        if (current.trim()) args.push(current.trim());
        break;
      }
      depth--;
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  if (!args.length) return undefined;
  // ★ 只保留「像标识符」的实参 —— `n`、`wrapper`、`noticeMapper`
  //   复杂的表达式（`a + b`、方法调用）对找接收者没用。
  const simple = args.filter((a) => /^[A-Za-z_$][\w$]*$/.test(a));
  return simple.length ? simple : undefined;
}

/**
 * ★ JDK / 框架里最常见的类型 —— 调用它们没有「对应单元」，记了是噪音。
 */
const JDK_TYPES = new Set([
  'Objects', 'Arrays', 'List', 'Map', 'Set', 'Collection', 'Optional', 'Stream',
  'String', 'StringBuilder', 'StringBuffer', 'Integer', 'Long', 'Double', 'Float',
  'Boolean', 'Character', 'Byte', 'Short', 'Math', 'System', 'Thread',
  'Collectors', 'LocalDate', 'LocalDateTime', 'LocalTime', 'Instant', 'Duration',
  'UUID', 'Pattern', 'Matcher', 'Base64', 'Files', 'Paths',
]);

/** 正则转义（用于构造动态正则）。 */
function escapeRegExpClass(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ════════════════════════════════════════════════════════════
// ③ 组装
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 把原始方法转成 `MethodSig` —— 带调用边。
 *
 * ★ 接收者类型的三个来源合并成一张表（按优先级）：
 *   ① 字段声明（`private final PoolService poolService`）—— 注入依赖
 *   ② 方法参数（`public void f(PoolMapper mapper)`）—— 临时注入
 *   ③ 局部变量（`PoolMapper mapper = ...`）—— 方法内新建
 *
 * @param rawMethods  已切出的原始方法
 * @param fieldTypes  字段名 → 类型名
 */
export function buildMethodSigs(
  rawMethods: RawJavaMethod[],
  fieldTypes: Map<string, string>,
  className: string,
  unwrapType: (t: string) => string,
): MethodSig[] {
  // ★★★ v14：**本类已声明的方法名** —— 用来识别「同类裸调用」。
  //   ★ 必须**先**把所有方法切出来才能知道这个集合 ——
  //     `memberCounts(rows)` 里的 `memberCounts` 要能和本类的声明对上，
  //     才知道它是「同类调用」而不是「调用了某个外部工具」。
  const selfMethodNames = new Set(rawMethods.map((m) => m.name));

  return rawMethods.map((m) => {
    const receiverTypes = new Map(fieldTypes);
    for (const [name, type] of extractParamTypes(m.params)) {
      if (!receiverTypes.has(name)) receiverTypes.set(name, type);
    }
    for (const [name, type] of extractLocalVarTypes(m.body)) {
      if (!receiverTypes.has(name)) receiverTypes.set(name, type);
    }
    const calls = extractMethodCalls(m.body, receiverTypes, className, selfMethodNames);
    const signals = computeMethodSignals(m, calls);
    return {
      name: m.name,
      params: parseParams(m.params),
      returns: unwrapType(m.returnType),
      annotations: m.annotations?.length ? m.annotations : undefined,
      // ★★★ v26：**可见性** —— 「它对外暴露吗」
      //
      //   ★ 为什么要留这一手：
      //     `private listRows(...)` 是**辅助方法**，
      //     `public listBars()` 是**核心方法**（对外契约）。
      //     两者在同一个类里，但语义完全相反。
      //
      //   ★ 之前 modifier 被抽到了却在组装时丢掉 ——
      //     下游根本分不出谁是核心、谁是辅助。
      visibility: visibilityOf(m.modifier),
      calls: calls.length ? calls : undefined,
      signals,
    };
  });
}

/**
 * ★ 计算单个 Java 方法的客观结构信号。
 */
function computeMethodSignals(
  m: RawJavaMethod,
  calls: MethodCall[],
): MethodSignals | undefined {
  const stripped = m.body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .trim();

  const branchMatches = stripped.match(/\b(?:if|for|while|case|catch)\b|\?\s*[^:]|\&\&|\|\|/g);
  const branchCount = 1 + (branchMatches?.length ?? 0);

  const hasLocalTransaction =
    /\.(?:setAutoCommit|commit|rollback|beginTransaction|getTransaction)\s*\(|\b(?:TransactionStatus|UserTransaction)\b/.test(
      stripped,
    );

  const paramList = parseParams(m.params);
  const isGetter =
    !m.isStatic &&
    paramList.length === 0 &&
    m.returnType.trim() !== 'void' &&
    /^return\s+(?:this\.)?[a-zA-Z_$][\w$]*\s*;?$/.test(stripped) &&
    calls.length === 0;

  const isSetter =
    !m.isStatic &&
    paramList.length === 1 &&
    /^(?:this\.)?[a-zA-Z_$][\w$]*\s*=\s*[a-zA-Z_$][\w$]*\s*;(?:\s*return\s+this\s*;)?$/.test(
      stripped,
    ) &&
    calls.length === 0;

  const isValueMethod =
    !m.isStatic &&
    (m.name === 'equals' || m.name === 'hashCode' || m.name === 'toString' || m.name === 'canEqual') &&
    calls.every((c) => c.self || c.receiver === 'Objects' || c.receiver === 'StringBuilder');

  const isTrivialAccessor = isGetter || isSetter || isValueMethod;

  const out: MethodSignals = {};
  if (isTrivialAccessor) out.isTrivialAccessor = true;
  if (hasLocalTransaction) out.hasLocalTransaction = true;
  if (branchCount > 1) out.branchCount = branchCount;
  return Object.keys(out).length ? out : undefined;
}

/**
 * ★★★ Java 访问修饰符 → 统一可见性。
 *
 * ★ 映射：
 *   `public`   → `'public'`
 *   `protected`→ `'protected'`
 *   `private`  → `'private'`
 *   其它/缺省  → `'public'`
 *
 * ★ 为什么缺省算 `public`：
 *   保守假设 —— 宁可把一个方法当核心方法（多显示），
 *   也别把一个真正的契约藏起来（少显示）。
 *
 * ★ 注意：接口方法没有访问修饰符（Java 默认 public）——
 *   `extractMethods` 已经把它们的 modifier 设成了 `'public'` ✅
 */
function visibilityOf(modifier: string | undefined): MethodVisibility {
  if (modifier === 'private') return 'private';
  if (modifier === 'protected') return 'protected';
  return 'public';
}

/**
 * ★ 字段名 → 类型名 —— 用于反推接收者的类型。
 *
 *   `private final PoolService poolService;` → `poolService` → `PoolService`
 */
export function extractFieldTypes(source: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /^\s*(?:private|public|protected)\s+(?:final\s+)?([\w<>,.?\[\]]+)\s+(\w+)\s*(?:=|;)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    map.set(m[2]!, m[1]!);
  }
  return map;
}

/** ★ 方法参数名 → 类型名 */
function extractParamTypes(params: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!params.trim()) return map;
  for (const part of params.split(',')) {
    const cleaned = part.replace(/@[\w.]+(\([^)]*\))?/g, '').replace(/\bfinal\s+/, '').trim();
    const bits = cleaned.split(/\s+/);
    if (bits.length < 2) continue;
    const name = bits.pop()!;
    map.set(name, bits.join(' '));
  }
  return map;
}

/** ★ 局部变量名 → 类型名 */
function extractLocalVarTypes(body: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /\b([A-Z][\w.]*)\s+(\w+)\s*=/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    map.set(m[2]!, m[1]!);
  }
  return map;
}
