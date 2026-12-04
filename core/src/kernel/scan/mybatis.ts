import type { CodeUnit, MethodSig, TableRef } from '../ir/index.js';
import { role } from '../ir/index.js';
import type { StackAdapter } from './adapter.js';

/**
 * MyBatis XML 适配器。
 *
 * ★ 为什么需要单独一个适配器：
 *   `*Mapper.xml` 里通常**没有表名**，只有 `resultType="com.x.UserPO"`。
 *   表名在 PO 的 `@Table(name="user")` 上。
 *   所以 XML 扫描**依赖 Java 扫描的结果** —— 需要两阶段：
 *
 *     阶段 1：扫 Java → 建 `javaType → tableKey` 符号表
 *     阶段 2：扫 XML   → 用符号表把 resultType 翻译成表名
 *
 *   这也是 MyBatis 的实际写法决定的，不是实现偷懒。
 *
 * ★ 产出形态：
 *   一个 Mapper XML = 一个 CodeUnit（kind = repository，role = persistence），
 *   它挂载自己涉及的表，方法名来自 `<select id="...">`。
 *
 * ★ 不产生 Entry —— Mapper 不是「对外暴露的功能入口」。
 */

const NAMESPACE_RE = /<mapper[^>]*\snamespace\s*=\s*["']([^"']+)["']/i;
/**
 * ★★ 下面几个正则必须带 `g` 标志 ——
 *   `String.prototype.matchAll` 要求正则是**全局**的，否则抛
 *   `TypeError: String.prototype.matchAll called with a non-global RegExp argument`。
 *
 *   之前 `RESULT_TYPE_RE` / `RESULT_MAP_TYPE_RE` / `ID_ATTR_RE` 漏了 `g`，
 *   导致凡是含这些标签的 Mapper XML **整个文件扫描失败**（被记进「扫描问题」）。
 */
const RESULT_TYPE_RE = /resultType\s*=\s*["']([^"']+)["']/gi;
const STATEMENT_RE = /<(select|insert|update|delete|sql)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
const ID_ATTR_RE = /\bid\s*=\s*["']([^"']+)["']/gi;
/** `<result column="x" property="y" />` → 字段映射 */
const RESULT_MAP_RE = /<result\s+[^>]*?column\s*=\s*["']([^"']+)["'][^>]*?property\s*=\s*["']([^"']+)["']/gi;
/** `<resultMap ... type="com.x.UserPO">` */
const RESULT_MAP_TYPE_RE = /<resultMap[^>]*\stype\s*=\s*["']([^"']+)["']/gi;

/** Mapper XML 适配器（需要 Java 符号表）。 */
export const mybatisAdapter: StackAdapter = {
  stack: 'java',
  label: 'MyBatis Mapper XML',
  matches: (file) => file.endsWith('Mapper.xml') || file.endsWith('.mapper.xml'),
  needsSymbolTable: true,
  scan(file, source, ctx): CodeUnit[] {
    const ns = NAMESPACE_RE.exec(source)?.[1];
    if (!ns) return [];

    // 接口全限定名 → 简单类名（`com.x.UserMapper` → `UserMapper`）
    const interfaceName = ns.split('.').pop() ?? ns;

    // ── 收集表引用 ──
    // resultType 直接给类名；resultMap 要先看 type 属性
    const javaTypes = new Set<string>();
    for (const m of source.matchAll(RESULT_TYPE_RE)) {
      if (m[1]) javaTypes.add(m[1]);
    }
    for (const m of source.matchAll(RESULT_MAP_TYPE_RE)) {
      if (m[1]) javaTypes.add(m[1]);
    }

    // 用符号表把 javaType 翻译成表名
    const tables: TableRef[] = [];
    const unresolved: string[] = [];
    for (const javaType of javaTypes) {
      const simple = javaType.split('.').pop() ?? javaType;
      const tableKey =
        ctx.symbolTable?.tableOfJavaType(javaType) ?? ctx.symbolTable?.tableOfJavaType(simple);
      if (tableKey) {
        tables.push({ key: tableKey, belong: 'primary', via: 'mybatis' });
      } else {
        unresolved.push(javaType);
      }
    }

    // ── 收集方法（statement id）──
    const methods: MethodSig[] = [];
    for (const m of source.matchAll(STATEMENT_RE)) {
      const tag = m[1]!;
      const attrs = m[2] ?? '';
      const id = ID_ATTR_RE.exec(attrs)?.[1];
      if (!id) continue;
      const paramType = /parameterType\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
      const resultType = /resultType\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
      methods.push({
        name: id,
        params: paramType ? [{ name: 'arg', type: simpleName(paramType) }] : [],
        returns: resultType ? simpleName(resultType) : tag === 'select' ? 'java.util.List' : 'int',
      });
    }

    // ── 字段（column → property）──
    const fields: { name: string; type: string; required?: boolean }[] = [];
    const seenCols = new Set<string>();
    for (const m of source.matchAll(RESULT_MAP_RE)) {
      const property = m[2]!;
      if (seenCols.has(property)) continue;
      seenCols.add(property);
      fields.push({ name: property, type: 'unknown' });
    }

    const unit: CodeUnit = {
      id: `${ctx.projectId}:java:${interfaceName}`,
      projectId: ctx.projectId,
      stack: 'java',
      role: role('foundation'),
      // ★★★ fqn 存**完整的 namespace**（`com.x.pool.PoolMemberMapper`），
      //   而不是简单类名。
      //
      //   为什么：MyBatis XML 的物理路径和 Java 包**完全不对应**：
      //     XML : src/main/resources/mapper/pool/PoolMemberMapper.xml
      //     Java: src/main/java/com/attribution/analysis/mapper/PoolMemberMapper.java
      //   只有 namespace 能告诉前端「这个 XML 属于哪个包」——
      //   否则分组时它只能落进「(根)」组，和 Java 类分家。
      //
      //   ★ id 仍然用简单类名 —— 改 id 会让已有的 links 全部断链。
      fqn: ns,
      file,
      kind: 'repository',
      belong: 'primary',
      moduleCandidates: [],
      tables: tables.length ? tables : undefined,
      methods: methods.length ? methods : undefined,
      fields: fields.length ? fields : undefined,
    };

    // 附上未解析的类型（供人排查 / Agent 补线索）
    if (unresolved.length) {
      unit.note = `MyBatis 未解析到表名的 javaType：${unresolved.join(', ')}`;
    }
    return [unit];
  },

  /** Mapper 不是对外入口 —— 不产生 Entry。 */
  findEntries: () => [],
};

function simpleName(fqn: string): string {
  return fqn.split('.').pop() ?? fqn;
}
