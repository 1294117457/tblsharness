import { normalizeAnnotation } from './types.js';

/**
 * ★★★ Java 类型 / 参数 / 字段抽取。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么单独成模块
 * ══════════════════════════════════════════════════════════════
 *
 *   这一层全是**「文本 → 结构」**的机械转换：
 *     泛型剥壳、参数切分、字段提取、必填判定。
 *
 *   它跟「分类」无关，跟「链路」也无关 ——
 *   但它被**方法抽取**和**数据体字段展示**两处共用，
 *   所以必须只有一份实现。
 */

/**
 * ★ 剥掉泛型 —— `List<Foo>` → `List`，`Map<String, List<Foo>>` → `Map`。
 *
 * ★ 返回类型要能吃下泛型通配：`ApiResponse<?>` / `Map<String, List<Foo>>` / `int[]`
 */
export function unwrapType(type: string): string {
  return type.replace(/<[^>]*>/g, '').replace(/\[\]/g, '').trim();
}

/**
 * ★ 按顶层逗号切分 —— 括号/尖括号里的逗号不切。
 *
 * ★ 为什么需要：
 *   `public void f(@RequestBody List<Foo, Bar> dto, int n)` ——
 *   裸 `split(',')` 会把 `List<Foo, Bar>` 切坏。
 */
export function splitTopLevel(input: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  let inString: string | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (inString) {
      current += ch;
      if (ch === '\\') {
        current += input[i + 1] ?? '';
        i++;
        continue;
      }
      if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}' || ch === '>') {
      depth--;
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current);
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * ★★★ 方法参数 → 变量名 : 类型名 —— 反推接收者的第二种来源。
 *
 *   `public void f(PoolMapper mapper, LoginReq req)` →
 *     mapper → PoolMapper
 *     req    → LoginReq
 *
 * ★ 为什么重要：Controller 的方法参数里常常直接带 Service
 *   （虽然更常见是字段注入，但方法注入也很多）。
 */
export function extractParamTypes(params: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!params?.trim()) return map;
  // ★ v12：用 `splitTopLevel` —— 裸 split(',') 会把注解参数里的逗号切坏
  for (const p of splitTopLevel(params)) {
    const cleaned = p.replace(/@[\w.]+(\([^)]*\))?/g, '').replace(/\bfinal\s+/, '').trim();
    if (!cleaned) continue;
    const parts = cleaned.split(/\s+/);
    if (parts.length < 2) continue;
    const name = parts.pop() ?? '';
    const type = (parts.join(' ') ?? '').replace(/<.*$/, '').trim();
    if (!name || !type) continue;
    map.set(name, type);
  }
  return map;
}

/**
 * ★★★ 局部变量 → 变量名 : 类型名 —— 反推接收者的第三种来源。
 *
 *   `PoolMapper mapper = new PoolMapperImpl();` → mapper → PoolMapper
 *   `var mapper = ...`                            → 跳过（Java 10+ 推断类型）
 *
 * ★ 只认**显式类型声明** —— 宁可漏，不可猜。
 */
export function extractLocalVarTypes(body: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!body) return map;
  const re = /(?:^|[;{(]|\bfor\s*\()\s*(?:final\s+)?([A-Z]\w*)\s+(\w+)\s*(?:=|;|,)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const type = m[1]!;
    const name = m[2]!;
    // ★ 类型名必须首字母大写 —— 类名的基本特征，
    //   避免把 `int count = 0` 这种基本类型当成类。
    if (!type || !name) continue;
    map.set(name, type);
  }
  return map;
}

/** 解析参数列表。 */
export function parseParams(params: string): { name: string; type: string; annotations?: string[] }[] {
  if (!params.trim()) return [];
  return splitTopLevel(params)
    .map((p) => {
      const annotations = [...p.matchAll(/@([\w.]+)/g)].map((m) => normalizeAnnotation(m[1] ?? ''));
      const cleaned = p.replace(/@[\w.]+(\([^)]*\))?/g, '').replace(/final\s+/, '').trim();
      const parts = cleaned.split(/\s+/);
      const name = parts.pop() ?? '';
      return {
        name,
        type: parts.join(' '),
        annotations: annotations.length ? annotations : undefined,
      };
    })
    .filter((p) => p.name && p.type);
}

/**
 * ★ 抽取字段（粗粒度）。
 *
 * ★★★ v32：**顺带记下修饰符** ★★★
 *
 *   ★ 为什么要记 `final`：
 *     UML 的「组合」vs「聚合」靠它区分 ——
 *       `private final FooRepo repo;` → 组合（部分依附整体生命周期）
 *       `private FooRepo repo;`         → 聚合（可替换的独立对象）
 *
 *   ★ 正则要改一下 —— 原来 `(?:final\s+)?` 把 final **吃掉了**，
 *     现在捕获出来。
 */
export function extractFields(
  source: string,
): { name: string; type: string; required: boolean; modifiers?: string }[] {
  const fields: { name: string; type: string; required: boolean; modifiers?: string }[] = [];
  const re =
    /^\s*(?:private|public|protected)\s+((?:static\s+|final\s+|transient\s+|volatile\s+)*)([\w<>,.?\[\]\s]+?)\s+(\w+)\s*(?:=|;)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const modifiers = (m[1] ?? '').trim();
    const type = (m[2] ?? '').trim();
    const name = m[3] ?? '';
    const lineContext = source.slice(Math.max(0, m.index - 120), m.index);
    const required = /@(?:NotNull|NotBlank|NotEmpty)/.test(lineContext);
    if (type && name) {
      fields.push({
        name,
        type,
        required,
        modifiers: modifiers || undefined,
      });
    }
  }
  return fields;
}
