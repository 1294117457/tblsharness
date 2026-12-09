import type { UnitDep } from '../../ir/index.js';
import {
  EXTENDS_RE,
  FIELD_DECL_RE,
  IMPORT_RE,
  PARAM_TYPE_RE,
} from './types.js';
import { splitTopLevel } from './params.js';

/**
 * ★★★ Java 跨文件引用与类级依赖抽取。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 这是「链路能往下走」的骨架
 * ══════════════════════════════════════════════════════════════
 *
 *   没有 refs，链路就停在 Controller 一层，后端永远是「1 层链路」。
 *
 * ★ 两类关系：
 *   refs —— 「我引用了谁」（跨文件，驱动链路）
 *   deps —— 「我持有哪些 collaborator」（UML 类图的字段区）
 */

// ════════════════════════════════════════════════════════════
// ① 跨文件引用
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 跨文件引用抽取 —— Java 链路的骨架。
 *
 *   四类来源：
 *   1. `import com.x.FooService;`     → 显式导入
 *   2. `private final FooService foo;` → 字段注入（Spring 常用）
 *   3. 方法参数里的类型
 *   4. `extends BaseMapper<FooPO>` / `implements Bar`
 *
 *   只保留**项目内部类型**（java.* / com.* 之类），
 *   框架类型（org.springframework.*）跳过 —— 它们没有对应单元。
 */
export function extractJavaRefs(
  source: string,
  selfClass: string,
): { target: string; kind: 'code'; note: string }[] {
  const refs: { target: string; kind: 'code'; note: string }[] = [];
  const seen = new Set<string>();

  const push = (target: string, note: string): void => {
    if (!target || target === selfClass) return;
    // 全限定名与自身比较时取简单名
    const simple = target.split('.').pop() ?? target;
    if (simple === selfClass) return;
    if (seen.has(target)) return;
    // 跳过框架 / JDK / 第三方包 —— 它们没有对应单元
    if (!isProjectType(target)) return;
    seen.add(target);
    refs.push({ target, kind: 'code', note });
  };

  // 1) import 语句
  IMPORT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMPORT_RE.exec(source))) {
    const fqn = m[1]!;
    if (fqn.endsWith('.*')) continue; // 通配符 import 无法定位
    push(fqn, 'import');
  }

  // 2) 字段声明（Spring 依赖注入的主要形式）
  FIELD_DECL_RE.lastIndex = 0;
  while ((m = FIELD_DECL_RE.exec(source))) {
    // ★ v32：捕获组顺序 —— ① 修饰符 ② 类型 ③ 字段名
    const type = m[2]!;
    if (type.includes('<')) continue; // 泛型跳过
    push(type, '字段注入');
  }

  // 3) 方法参数里的类型
  PARAM_TYPE_RE.lastIndex = 0;
  while ((m = PARAM_TYPE_RE.exec(source))) {
    push(m[1]!, '参数注入');
  }

  // 4) ★ 继承 / 实现 —— `extends BaseMapper<FooPO>` / `implements Bar`
  //    泛型实参也要抽 —— `BaseMapper<FooPO>` 里的 FooPO 正是实体层。
  EXTENDS_RE.lastIndex = 0;
  while ((m = EXTENDS_RE.exec(source))) {
    const raw = m[1]!;
    // 先抽裸类型
    const bare = raw.replace(/<.*$/, '');
    push(bare, '继承');
    // 再抽泛型实参 —— `BaseMapper<FooPO>` → FooPO
    const args = /<([^>]+)>/.exec(raw)?.[1];
    if (args) {
      for (const arg of args.split(',')) {
        const t = arg.trim().replace(/[?]/g, '');
        push(t, '泛型实参');
      }
    }
  }

  return refs;
}

/**
 * 抽取类/接口头部声明的直接父类与实现接口（简单类名，去泛型）。
 */
export function extractSuperTypes(source: string): string[] {
  const headerEnd = source.indexOf('{');
  const header = headerEnd >= 0 ? source.slice(0, headerEnd) : source;
  const out: string[] = [];
  const seen = new Set<string>();
  const clauseRe = /\b(?:extends|implements)\s+([^{]+)/g;
  // 注意 extends X implements Y 可能连续出现：先逐段切出 extends 与 implements 后的列表
  const cleanHeader = header.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  let m: RegExpExecArray | null;
  while ((m = clauseRe.exec(cleanHeader))) {
    const rest = m[1] ?? '';
    // 截断到下一个关键字 implements / extends（如果有）
    const parts = rest.split(/\b(?:extends|implements)\b/);
    for (const part of parts) {
      for (const item of splitTopLevel(part)) {
        const bare = item.replace(/<[\s\S]*>/g, '').trim();
        const simple = bare.split('.').pop()?.trim() ?? '';
        if (!simple || seen.has(simple)) continue;
        seen.add(simple);
        out.push(simple);
      }
    }
  }
  return out;
}

/**
 * 抽取文件级 import 全限定名列表（保留 JDK 与框架包名，供 IO 探测与框架探测消费）。
 */
export function extractAllImports(source: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  IMPORT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMPORT_RE.exec(source))) {
    const fqn = m[1]?.trim();
    if (!fqn || seen.has(fqn)) continue;
    seen.add(fqn);
    out.push(fqn);
  }
  return out;
}

// ════════════════════════════════════════════════════════════
// ② 类级依赖
// ════════════════════════════════════════════════════════════

/**
 * ★★★ 抽取类级依赖 —— 「这个类持有哪些 collaborator」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么要它（UML 类图）
 * ══════════════════════════════════════════════════════════════
 *
 *   refs 只说「我提到过它」，deps 说「我**持有**它」。
 *   后者才是真正的「协作关系」——
 *   一个类 import 了某个类型不代表它跟它协作。
 *
 * ★ 两类来源：
 *   ① 字段声明 —— `private final FooService fooService;`
 *   ② 构造注入 —— `public RoleServiceImpl(RoleMapper mapper)`
 */
export function extractDeps(source: string, selfClass: string): UnitDep[] {
  const deps: UnitDep[] = [];
  const seen = new Set<string>();

  const push = (
    typeName: string,
    name: string | undefined,
    via: UnitDep['via'],
    isFinal = false,
  ): void => {
    const bare = typeName.replace(/<.*$/, '').trim();
    if (!bare) return;
    if (bare === selfClass) return;
    // ★ JDK 内置类型不是 collaborator
    if (JDK_SIMPLE_TYPES.has(bare)) return;
    // ★ 只保留项目内部类型（框架/JDK 不是 collaborator）
    if (!isProjectType(bare)) return;
    // ★ 排除数据载体 —— 那是数据流，不是依赖
    if (/(PO|Entity|DO|Request|Response|VO|DTO|Dto|BO|Query|Command|Param)$/.test(bare)) return;
    const key = `${bare}:${name ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    deps.push({ typeName: bare, name, via, ...(isFinal ? { final: true } : {}) });
  };

  // ── ① 字段声明 ──
  FIELD_DECL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FIELD_DECL_RE.exec(source))) {
    // ★ v32：捕获组顺序 —— ① 修饰符 ② 类型 ③ 字段名
    const modifiers = m[1] ?? '';
    const type = m[2]!;
    const fieldName = m[3]!;
    if (type.includes('<')) continue; // 泛型跳过
    // ★★★ v32：**区分「注入」和「持有」** ★★★
    //
    //   ★ 为什么要分：
    //     UML 的「聚合 / 组合」是**结构关系** ——
    //     「这个类的对象里装着另一个类的对象」。
    //     而注入的依赖是「用」，不是「装着」——
    //     `private final FooService foo;`（构造注入）
    //     和 `private Foo bar;`（普通持有）语义完全不同。
    //
    //   ★ 判据：**字段声明处有没有注入注解**。
    //     `@Autowired` / `@Resource` / `@Inject` → 注入
    //     其余 → 持有
    //
    //   ★ 没有注解但**构造器里赋了值** —— 那也是注入，
    //     但 `extractDeps` 的第 ② 步会把它记成 `构造注入`，
    //     这里先不重复记。
    const declStart = Math.max(0, m.index! - 160);
    const declContext = source.slice(declStart, m.index!);
    const isInjected = /@(Autowired|Resource|Inject|Value)\b/.test(declContext);
    // ★ v32：`final` → 组合；非 final → 聚合
    const isFinal = /\bfinal\b/.test(modifiers);
    push(type, fieldName, isInjected ? '字段注入' : '持有', isFinal);
  }

  // ── ② 构造注入 ──
  //   `public RoleServiceImpl(RoleMapper mapper) {`
  const ctorRe = /\b(?:public|protected|private)\s+\w+\s*\(([^)]*)\)/g;
  while ((m = ctorRe.exec(source))) {
    for (const part of splitTopLevel(m[1]!)) {
      const cleaned = part.replace(/@[\w.]+(\([^)]*\))?/g, '').replace(/\bfinal\s+/, '').trim();
      const bits = cleaned.split(/\s+/);
      const name = bits.pop() ?? '';
      const type = bits.join(' ');
      if (!type || !name) continue;
      push(type, name, '构造注入');
    }
  }

  return deps;
}

// ════════════════════════════════════════════════════════════
// ③ 类型白名单
// ════════════════════════════════════════════════════════════

/**
 * ★ JDK / 语言内置类型 —— 不是 collaborator。
 *
 * ★ 为什么需要单独一张表：
 *   `isProjectType` 只看「大写开头」→ `String` / `Integer` / `List`
 *   都会被放行（它们确实是类名形状），但它们**不是协作对象**。
 */
const JDK_SIMPLE_TYPES = new Set([
  'String', 'CharSequence', 'StringBuilder', 'StringBuffer',
  'Object', 'Class', 'Integer', 'Long', 'Double', 'Float', 'Short', 'Byte',
  'Boolean', 'Character', 'Number', 'Math', 'System', 'Thread', 'Runnable',
  'Exception', 'RuntimeException', 'Error', 'Throwable', 'ClassCastException',
  'IllegalArgumentException', 'IllegalStateException', 'NullPointerException',
  'Optional', 'Arrays', 'Collections', 'Objects', 'UUID',
  'List', 'ArrayList', 'LinkedList', 'Map', 'HashMap', 'LinkedHashMap', 'TreeMap',
  'Set', 'HashSet', 'LinkedHashSet', 'TreeSet', 'Collection', 'Collections',
  'Iterator', 'Stream', 'Collectors', 'Comparator', 'Predicate', 'Function',
  'Supplier', 'Consumer', 'LocalDate', 'LocalDateTime', 'LocalTime', 'Instant',
  'Duration', 'Period', 'ZoneId', 'Date', 'Calendar', 'BigDecimal', 'BigInteger',
]);

/**
 * ★ 判断是不是「项目内部类型」。
 *
 *   项目内部：com.* / cn.* / org.* 里的业务包（没法精确判断，粗筛）
 *   框架类型：java.* / javax.* / jakarta.* / sun.* / kotlin.* → 排除
 */
export function isProjectType(fqn: string): boolean {
  // 明显是框架/JDK 的包 → 排除
  if (
    /^(java|javax|jakarta|sun|kotlin|scala|groovy)\./.test(fqn) ||
    /^(org\.springframework|org\.apache|com\.fasterxml|com\.google|io\.netty|com\.fasterxml)\./.test(fqn)
  ) {
    return false;
  }
  // 没有包名的简单名 —— 大写开头当作项目类型（保守：宁可多留）
  if (!fqn.includes('.')) return /^[A-Z]/.test(fqn);
  // 有包名 —— 排除已知的第三方前缀，其余认为可能是项目内部
  return true;
}
