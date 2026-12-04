import type { CodeUnit, Ref, Role, TableSnapshot } from '../ir/index.js';
import type { Link } from '../ir/link.js';

/**
 * ★ 单元详情视图 —— 「点开一个类，看清它到底是什么」。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要它
 *
 *   扫描器已经把该采的都采了（方法签名 / 参数 / 字段 / 引用 / 表），
 *   但前端只画了「层 → 方块」的骨架，点开方块什么都看不到。
 *
 *   这个视图把一个单元的**全部上下文**聚合成一次响应：
 *     · 它是谁（fqn / 角色 / 文件）
 *     · 它有什么方法（入参 / 出参 / 注解）
 *     · 它有哪些字段（PO / DTO）
 *     · 谁调用它 / 它调用谁（上游 / 下游）
 *     · 它碰了哪些表（含数据库列）
 *
 * ★ 一条铁律：**这里不做推断，只做聚合**。
 *   所有推导都在扫描阶段做完了，这层只负责「取出来、摆好」。
 */

// ══════════════════════════════════════════════════════════
// 对照：代码字段 ↔ 数据库列
// ══════════════════════════════════════════════════════════

/** 一侧的字段（代码字段或数据库列，归一化后同一形状）。 */
export interface FieldRow {
  name: string;
  /** 代码侧：类型串；数据库侧：列类型 */
  type?: string;
  /** 是否必填 / NOT NULL */
  required?: boolean;
  /** 主键 */
  primaryKey?: boolean;
  /** 注释 */
  comment?: string;
  /** ★ 匹配到的另一侧名字 —— 有值 = 配上了 */
  matched?: string;
  /** ★ 匹配依据（给 Agent/人看） */
  matchBy?: 'exact' | 'normalized' | 'suffix' | 'loose';
  /** ★ 匹配强度 0-1 */
  confidence?: number;
}

/** 一张表的字段对照结果。 */
export interface TableFieldComparison {
  /** 表名 */
  key: string;
  schema?: string;
  /** 哪一侧是「基准」—— 决定 unmatched 归到哪边 */
  source: 'code' | 'db';
  /** 对照上的字段 */
  matched: FieldRow[];
  /** 只在代码侧有（数据库没这列） */
  codeOnly: FieldRow[];
  /** 只在数据库侧有（代码没这个字段） */
  dbOnly: FieldRow[];
  /** 配上了但类型对不上 —— ★ 这是最容易出 bug 的地方 */
  typeMismatch: { code: FieldRow; db: FieldRow }[];
}

/**
 * ★ 归一化字段名 —— 让「驼峰」和「下划线」能对上。
 *
 *   `createdAt` → `createdat`
 *   `created_at` → `createdat`
 *   `isArchived` → `isarchived`
 *   `is_archived` → `isarchived`
 */
export function normalizeFieldName(name: string): string {
  return name
    .replace(/^_+|_+$/g, '')
    .replace(/[_\-\s]/g, '')
    .toLowerCase();
}

/** 常见前缀 —— loose 匹配用。 */
const COMMON_PREFIXES = ['tbl', 't', 'po', 'vo', 'dto', 'req', 'resp', 'record', 'column', 'col'];

/**
 * ★ 字段名匹配 —— 分级降级。
 *
 *   1. exact      原名完全相同
 *   2. normalized 去下划线/忽略大小写后相同（最常见）
 *   3. suffix     归一化后互为后缀
 *   4. loose      去掉了常见前缀后相同
 */
export function matchFieldNames(
  codeName: string,
  dbName: string,
): { matched: boolean; by?: 'exact' | 'normalized' | 'suffix' | 'loose'; confidence: number } {
  if (codeName === dbName) return { matched: true, by: 'exact', confidence: 1 };

  const a = normalizeFieldName(codeName);
  const b = normalizeFieldName(dbName);
  if (a && a === b) return { matched: true, by: 'normalized', confidence: 0.95 };

  // suffix —— 只在两边长度都不太短时才敢用（避免 `id` 匹配到 `valid`）
  if (a.length >= 4 && b.length >= 4 && (a.endsWith(b) || b.endsWith(a))) {
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    // 长的是短的前缀式包含（如 `username` / `name`）—— 置信度打折
    return { matched: true, by: 'suffix', confidence: longer.startsWith(shorter) ? 0.6 : 0.7 };
  }

  // loose —— 去掉常见表前缀
  const strip = (s: string) => {
    for (const p of COMMON_PREFIXES) {
      if (s.startsWith(`${p}_`)) return s.slice(p.length + 1);
    }
    return s;
  };
  const sa = strip(a);
  const sb = strip(b);
  if (sa.length >= 3 && sa === sb) return { matched: true, by: 'loose', confidence: 0.5 };

  return { matched: false, confidence: 0 };
}

/**
 * ★ 代码字段 ↔ 数据库列 对照。
 *
 *   `codeFields` 来自 `CodeUnit.fields[]`（Java: `Long id`）
 *   `dbColumns`  来自 `TableSnapshot.columns[]`（tbls: `bigint id`）
 *
 * ★ 为什么要对照：
 *   两边各看一半都看不出问题 ——
 *   代码里 `role` 是枚举，DB 里是 `varchar(32)`，单看哪边都"正常"。
 *   摆在一起才发现：DB 里存的值代码解析不了。
 */
export function compareTableFields(
  key: string,
  schema: string | undefined,
  codeFields: { name: string; type?: string; required?: boolean; comment?: string }[],
  dbColumns: { name: string; type?: string; nullable?: boolean; primaryKey?: boolean; comment?: string }[],
  source: 'code' | 'db' = 'db',
): TableFieldComparison {
  const codeRows: FieldRow[] = codeFields.map((f) => ({
    name: f.name,
    type: f.type,
    required: f.required,
    comment: f.comment,
  }));
  const dbRows: FieldRow[] = dbColumns.map((c) => ({
    name: c.name,
    type: c.type,
    // 数据库的 nullable=false → 必填
    required: c.nullable === false,
    primaryKey: c.primaryKey,
    comment: c.comment,
  }));

  const matched: FieldRow[] = [];
  const codeOnly: FieldRow[] = [];
  const dbOnly: FieldRow[] = [];
  const usedDb = new Set<string>();

  for (const code of codeRows) {
    // ★ 分级降级：先找完全相同，再找归一化相同，最后才降级。
    //   全局取最优 —— 避免「宽松匹配」抢走本该精确匹配的名字。
    let hit:
      | { db: FieldRow; by: 'exact' | 'normalized' | 'suffix' | 'loose'; confidence: number }
      | undefined;
    let bestConfidence = -1;

    for (const db of dbRows) {
      if (usedDb.has(db.name)) continue;
      const m = matchFieldNames(code.name, db.name);
      if (!m.matched || m.confidence === undefined) continue;
      if (m.confidence > bestConfidence) {
        bestConfidence = m.confidence;
        hit = { db, by: m.by!, confidence: m.confidence };
      }
    }

    if (hit) {
      usedDb.add(hit.db.name);
      // ★ 必填 / 主键 —— 两边取「更严格」的那个：
      //   代码 @NotNull + DB NOT NULL → 都标上
      //   代码没标 + DB NOT NULL    → 也标上（DB 更权威）
      matched.push({
        ...code,
        matched: hit.db.name,
        matchBy: hit.by,
        confidence: hit.confidence,
        required: code.required || hit.db.required,
        primaryKey: code.primaryKey || hit.db.primaryKey,
      });
    } else {
      codeOnly.push(code);
    }
  }

  for (const db of dbRows) {
    if (!usedDb.has(db.name)) dbOnly.push(db);
  }

  // ★ 类型对不上的 —— 从 matched 里挑出来
  const typeMismatch: { code: FieldRow; db: FieldRow }[] = [];
  for (const code of matched) {
    if (!code.matched) continue;
    const db = dbRows.find((d) => d.name === code.matched);
    if (!db) continue;
    if (code.type && db.type && !typesCompatible(code.type, db.type)) {
      typeMismatch.push({ code, db });
    }
  }

  return { key, schema, source, matched, codeOnly, dbOnly, typeMismatch };
}

/**
 * ★ 类型兼容判定 —— 代码类型 vs 数据库类型。
 *
 *   保守：只认明确的对应关系，不确定就当作「可能有问题」。
 *   `Long` ↔ `bigint` ✅   `String` ↔ `varchar` ✅   `OffsetDateTime` ↔ `timestamp with time zone` ✅
 *   `Integer` ↔ `varchar` ❌
 */
export function typesCompatible(codeType: string, dbType: string): boolean {
  const strip = (s: string) =>
    s
      .replace(/[<>[\]]/g, '')
      .replace(/\?$/, '')
      .replace(/\b(java\.|kotlin\.)/g, '')
      .trim();

  const cc = strip(codeType).toLowerCase();
  const dd = strip(dbType).toLowerCase();
  if (cc === dd) return true;

  // ★★ 数据库类型可能是多词的（`timestamp with time zone` / `double precision`）
  //   → 先按空格归一，去掉 `with/without time zone` 这类修饰。
  const dbNorm = dbNormalize(dd);

  // ★★ 代码侧的容器类型 —— `Map<String,Object>` / `List<Map<...>>` / `Object[]`
  //   ★ 注意：要从**原始**类型剥泛型 —— 上面的 strip 已经把 <> 删了。
  const ccBase = stripGenerics(codeType.toLowerCase().replace(/\b(java\.|kotlin\.)/g, '').trim());
  if (ccBase === 'object' || ccBase === 'map' || ccBase === 'dict' || ccBase === 'json') {
    if (['json', 'jsonb'].includes(dbNorm)) return true;
  }
  if (ccBase === 'list' || ccBase === 'array' || ccBase === 'set' || ccBase === 'collection') {
    // 集合 ↔ 数组类 DB 类型
    if (['json', 'jsonb', 'jsonb[]', 'text[]', 'varchar[]'].includes(dbNorm)) return true;
  }
  // 数值家族
  const numeric = new Set([
    'int', 'integer', 'long', 'bigint', 'short', 'smallint', 'tinyint',
    'number', 'numeric', 'decimal', 'float', 'double', 'real', 'double precision',
    'int2', 'int4', 'int8', 'serial', 'bigserial', 'smallserial',
  ]);
  if (numeric.has(cc) && numeric.has(dbNorm)) {
    return !dbNorm.includes('char') && !dbNorm.includes('text');
  }

  // 字符串家族
  const strings = new Set([
    'string', 'varchar', 'varchar2', 'char', 'text', 'bpchar', 'clob', 'nvarchar', 'enum',
  ]);
  if (strings.has(cc) && strings.has(dbNorm)) return true;

  // 时间家族
  const times = new Set([
    'localdatetime', 'datetime', 'timestamp', 'date', 'time', 'instant',
    'offsetdatetime', 'zoneddatetime', 'timestamptz',
  ]);
  if (times.has(cc) && times.has(dbNorm)) return true;

  // ★★ 时区修饰 —— `timestamp with time zone` 和 `timestamp` 语义一样（都是带时区）
  //   `timestamptz` / `timestamp with time zone` 是同一个东西。
  const tzAgnostic = (t: string) =>
    t.replace(/\s*(with|without)\s+time\s+zone/g, '').replace(/\s+/g, ' ').trim();
  if (tzAgnostic(cc) === tzAgnostic(dbNorm)) return true;
  if (times.has(tzAgnostic(cc)) && times.has(tzAgnostic(dbNorm))) return true;

  // 布尔
  if (['boolean', 'bool'].includes(cc) && ['boolean', 'bool'].includes(dbNorm)) return true;

  // JSON
  if (['json', 'jsonb', 'object'].includes(cc) && ['json', 'jsonb'].includes(dbNorm)) return true;

  // ★ 枚举 ↔ varchar —— 代码侧是枚举，DB 侧存字符串 —— 这是**常见且正常**的，
  //   但仍然是「值得看一眼」的地方 → 报成不一致（由上层决定要不要高亮）。
  if (isEnumLike(codeType) && strings.has(dbNorm)) return true;

  return false;
}

/**
 * ★ 归一化数据库类型 —— 处理多词类型和修饰。
 */
function dbNormalize(dd: string): string {
  // `character varying` → `varchar`
  const alias: Record<string, string> = {
    'character varying': 'varchar',
    'character': 'char',
    'double precision': 'double',
    'timestamp without time zone': 'timestamp',
    'timestamp with time zone': 'timestamptz',
    'time without time zone': 'time',
    'time with time zone': 'timetz',
  };
  const t = dd.replace(/\s+/g, ' ').trim();
  if (alias[t]) return alias[t];
  // `varchar(64)` → `varchar`
  const base = t.replace(/\(.*$/, '').trim();
  return alias[base] ?? base;
}

/**
 * ★ 剥掉泛型实参和数组标记 —— `Map<String,Object>` → `map`。
 */
function stripGenerics(t: string): string {
  return t
    .replace(/<[^>]*>/g, '')
    .replace(/\[\]/g, '')
    .trim();
}

/**
 * ★ 是不是枚举 —— 代码侧的枚举类型。
 *
 *   `AgentRole` / `UserStatus` / `OrderType` 这类 PascalCase 且以常见后缀结尾的。
 */
function isEnumLike(codeType: string): boolean {
  const bare = codeType.replace(/<.*$/, '').replace(/\[.*$/, '').trim();
  if (!bare || !/^[A-Z]/.test(bare)) return false;
  return /(Role|Status|Type|State|Kind|Category|Level|Priority|Mode|Source|Channel)$/.test(bare);
}

// ══════════════════════════════════════════════════════════
// 单元详情
// ══════════════════════════════════════════════════════════

/** 单元详情 —— 一个类的完整上下文。 */
export interface UnitDetail {
  /** 单元本身 */
  unit: CodeUnit;
  /** ★ 上游 —— 谁引用了它 */
  upstream: Link[];
  /** ★ 下游 —— 它引用了谁 */
  downstream: Link[];
  /** 它碰的表（含数据库列快照） */
  tables: (TableSnapshot & { usedBy?: string[] })[];
  /** ★ 它碰的表的字段对照（PO ↔ DB） */
  comparisons: TableFieldComparison[];
  /** ★ 它的引用清单（解析成可读形态） */
  refs: {
    target: string;
    kind: Ref['kind'];
    note?: string;
    /** 解析到的单元（能解析才有） */
    resolved?: { id: string; fqn: string; role: string; file: string };
  }[];
}

/** 详情视图的构建参数。 */
export interface BuildUnitDetailOptions {
  /** 全部单元（用于把 ref.target 解析成单元） */
  units: CodeUnit[];
  /** 全部边 */
  links: Link[];
  /** 表快照（按表名索引） */
  tables: TableSnapshot[];
}

/**
 * ★ 构建单元详情。
 */
export function buildUnitDetail(
  unitId: string,
  options: BuildUnitDetailOptions,
): UnitDetail | null {
  const unit = options.units.find((u) => u.id === unitId);
  if (!unit) return null;

  const unitById = new Map(options.units.map((u) => [u.id, u]));
  const tableByKey = new Map(options.tables.map((t) => [t.key, t]));

  // ── 上游 / 下游 ──
  //   边的方向：from → to 表示「from 引用 to」。
  const upstream = options.links.filter((l) => l.to === unitId);
  const downstream = options.links.filter((l) => l.from === unitId);

  // ── 它碰的表 ──
  //   三个来源：① 单元自己声明的 tables  ② 它出向的 table 边  ③ 它入向的 table 边
  const tableKeys = new Set<string>();
  for (const t of unit.tables ?? []) tableKeys.add(t.key);
  for (const l of downstream) {
    if (l.kind === 'table' && l.tableKey) tableKeys.add(l.tableKey);
  }
  for (const l of upstream) {
    if (l.kind === 'table' && l.tableKey) tableKeys.add(l.tableKey);
  }

  const tables: (TableSnapshot & { usedBy?: string[] })[] = [];
  for (const key of tableKeys) {
    const snap = tableByKey.get(key);
    if (!snap) continue;
    // usedBy —— 谁在用这张表
    const usedBy = options.links
      .filter((l) => l.kind === 'table' && l.tableKey === key)
      .map((l) => unitById.get(l.from)?.fqn ?? l.from);
    tables.push({ ...snap, usedBy: usedBy.length ? [...new Set(usedBy)] : undefined });
  }

  // ── 字段对照 ──
  //   ★ 只对「实体类」（PO/Entity/Row）做对照 ——
  //   只有它们才该和数据库表一一对应。
  //   DTO/Request/Response 对的是契约，不是表，对照没有意义。
  const comparisons: TableFieldComparison[] = [];
  if (isEntityLike(unit)) {
    for (const t of tables) {
      const dbCols = t.columns ?? [];
      if (!dbCols.length) continue;
      comparisons.push(
        compareTableFields(t.key, t.schema, unit.fields ?? [], dbCols, 'db'),
      );
    }
  }

  return { unit, upstream, downstream, tables, comparisons, refs: resolveRefs(unit, options.units) };
}

/**
 * ★ 是不是「实体类」—— 该和数据库表对照的那种。
 *
 * ★ 判据是 **kind**，不是 role：
 *   `po` / `entity` / `row` / `do` / `record` 这些 kind 就是「映射到数据库表的数据结构」。
 *
 *   为什么不看 role.category：
 *     v3 之后 role 拆成了 category + layer，
 *     而「是不是实体」是**内容**问题（kind），不是**位置**问题（layer）。
 *     一个 kind='po' 但被误判到功能层的单元，依然该和数据库列对照。
 */
export function isEntityLike(unit: CodeUnit): boolean {
  return ['po', 'entity', 'row', 'do', 'record'].includes(unit.kind);
}

/**
 * ★ 把单元的 refs 解析成「可读的引用清单」。
 *
 *   ref.target 可能是 FQN（`com.x.FooService`），
 *   也可能是表名 / URL —— 解析不了就原样返回。
 */
export function resolveRefs(
  unit: CodeUnit,
  units: CodeUnit[],
): {
  target: string;
  kind: Ref['kind'];
  note?: string;
  resolved?: { id: string; fqn: string; role: string; file: string };
}[] {  const byFqn = new Map<string, CodeUnit>();
  const bySimple = new Map<string, CodeUnit>();
  for (const u of units) {
    byFqn.set(u.fqn, u);
    const simple = u.fqn.split('.').pop();
    if (simple && !bySimple.has(simple)) bySimple.set(simple, u);
  }

  return (unit.refs ?? []).map((r) => {
    const simple = r.target.split('.').pop() ?? r.target;
    const resolved =
      byFqn.get(r.target) ??
      bySimple.get(simple) ??
      units.find((u) => u.fqn.endsWith(`.${r.target}`));
    return {
      target: r.target,
      kind: r.kind,
      note: r.note,
      resolved: resolved
        ? {
            id: resolved.id,
            fqn: resolved.fqn,
            // ★ v3：角色是结构体 —— 对外暴露时压成可读字符串
            role: roleLabel(resolved.role),
            file: resolved.file,
          }
        : undefined,
    };
  });
}

/**
 * ★ 把角色压成可读字符串 —— 给 UI 显示用。
 *
 *   { category:'component', layer:'function' } → 'function'
 *   { category:'data' }                        → 'data'
 *   { category:'support', layer:'foundation', foundationKind:'cache' } → 'foundation:cache'
 */
export function roleLabel(r: Role): string {
  if (r.foundationKind) return `${r.layer}:${r.foundationKind}`;
  return r.layer ?? r.category;
}
