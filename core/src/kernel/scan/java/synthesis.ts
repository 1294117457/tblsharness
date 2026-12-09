import type { CodeUnit, MethodSig } from '../../ir/index.js';

/**
 * ★★★ **合成方法** —— 源码里没有、但运行时确实存在的方法。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要
 * ══════════════════════════════════════════════════════════════
 *
 *   MyBatis-Plus 的 Mapper 是空接口：
 *
 *     @Mapper
 *     public interface AgentConversationMapper extends BaseMapper<AgentConversationPO> {}
 *
 *   ★ 源码里**一个方法都没有** —— 但 `selectList` / `selectById` / `updateById`
 *     这些方法在运行时**确实存在**（由 BaseMapper 提供）。
 *
 *   不合成的话：
 *     · 树里点开这个 Mapper —— 只有文件名，看不到任何方法
 *     · 画布上这个框 —— 永远是 `method=-`
 *     · 方法级链路在 Mapper 那一跳**断掉**
 *
 * ★ Lombok 同理：`@Data` 类源码里没有 getter/setter，但运行时有。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 置信度怎么表达
 * ══════════════════════════════════════════════════════════════
 *
 *   这些方法是**合成的**，不是源码里读到的 ——
 *   所以打一个标记 `annotations: ['inherited']`，
 *   让下游知道「这是推断出来的」，UI 可以显示成虚线/灰显。
 */

/**
 * ★ Lombok 数据类注解 —— 「这个类是纯数据载体」。
 */
export const LOMBOK_DATA_ANNOTATIONS = ['Data', 'Value', 'Builder', 'Getter', 'Setter'];

/**
 * ★★★ Lombok 访问器合成 —— `@Data` 对每个字段生成一对 getter/setter。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 命名约定（Lombok 的公开规范）
 *
 *   `getConfigId()` / `setConfigId(Long)`
 *   `getName()`     / `setName(String)`
 *
 * ★ 布尔字段用 `isXxx()` —— Lombok 对 `boolean`（原始类型）用 `is`，
 *   对 `Boolean`（包装类型）用 `get`。这里**两种都生成**，
 *   因为静态分析分不清调用方写的是哪个 ——
 *   多一个方法不影响正确性，少一个会断链。
 */
export function synthesizeLombokAccessors(
  fields: { name: string; type: string }[],
): MethodSig[] {
  const out: MethodSig[] = [];
  const seen = new Set<string>();

  const push = (
    name: string,
    params: { name: string; type: string }[],
    returns?: string,
  ): void => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push({ name, params, returns, annotations: ['inherited'] });
  };

  for (const f of fields) {
    const cap = f.name.charAt(0).toUpperCase() + f.name.slice(1);
    const isBool = /^(?:boolean|Boolean)$/.test(f.type.trim());
    // ★ getter
    push(isBool ? `is${cap}` : `get${cap}`, [], f.type.trim());
    if (isBool) {
      // ★ Boolean 包装类型 —— Lombok 用 get
      push(`get${cap}`, [], f.type.trim());
    }
    // ★ setter
    push(`set${cap}`, [{ name: f.name, type: f.type.trim() }], 'void');
  }

  return out;
}

/**
 * ★★★ v11：**MyBatis-Plus 空 Mapper** —— 补上继承来的方法。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（三条全中才补）—— **宁缺毋滥**
 *
 *   ① 是 Mapper —— `@Mapper` / `@Repository` 注解，或 `*Mapper` / `*Dao` 名字
 *   ② 源码里**自己没声明**方法（真的是空接口）
 *   ③ 继承链上有 `BaseMapper` / `BaseMapperPlus`
 *
 * ★★ v25：**方法集从规则包取**
 *
 *   之前这里硬编码了一份 `BASE_MAPPER_METHODS` ——
 *   而 `mybatis-plus.ts` 规则包里**也有一份**。
 *   同一个知识有两个事实源，各改各的必然漂移。
 *
 *   现在统一走 `ctx.inheritedMethods('BaseMapper')`。
 */
export function synthesizeMapperMethods(args: {
  kind: CodeUnit['kind'];
  className: string;
  source: string;
  methods: MethodSig[];
  /** ★ v25：继承方法集 —— 来自规则包（`ctx.inheritedMethods`） */
  inheritedMethods?: string[];
}): MethodSig[] {
  const { kind, source, methods, inheritedMethods } = args;

  // ① 是 Mapper 吗？（仅依据注解与存储契约继承，不靠类名后缀）
  const isMapper =
    kind === 'repository' ||
    /@(?:Mapper|Repository)\b/.test(source) ||
    /extends\s+[\w.]*\b(BaseMapper|BaseMapperPlus)\b/.test(source);
  if (!isMapper) return [];

  // ② 自己声明了方法吗？—— 有就别合成（源码里的更准确）
  if (methods.length) return [];

  // ③ 继承链上有 BaseMapper 吗？
  const extendsBaseMapper = /extends\s+[\w.]*\b(BaseMapper|BaseMapperPlus)\b/.test(source);
  if (!extendsBaseMapper) return [];

  // ★ 方法集 —— 优先用规则包给的，没有就**不合成**（宁缺毋滥）
  if (!inheritedMethods?.length) return [];

  // ★ 合成 —— 全部标准 CRUD 方法
  return inheritedMethods.map((name) => ({
    name,
    params: [],
    // ★ 标记为「继承来的」—— UI 可以据此显示成虚线/灰显
    annotations: ['inherited'],
  }));
}

/**
 * ★★★ v11：源码里**有没有手写的方法声明**。
 *
 * ★ 判据（语法级）：
 *   `public` / `protected` / `private` 修饰的、有参数列表和 `(` 的成员。
 *
 * ★ 要排除：
 *   · 构造器 —— `public AgentModelRuntime() {`（也是生成的构造）
 *   · 控制流关键字 —— `if (` / `for (` / `while (` / `switch (`
 *   · catch —— `catch (`
 *
 * ★ 用的是 `extractMethods` 同款的正则思路 ——
 *   宁可漏判（把行为类当数据类，错了但安全），不要误判。
 */
export function hasMethodDeclaration(source: string): boolean {
  const re = /\b(public|protected|private)\s+(?!class\b|interface\b|enum\b)[\w<>,.\[\]?\s]*?\s(\w+)\s*\([^)]*\)\s*(?:throws\s+[\w.,\s]+)?\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    // 构造器：修饰符后面直接是类名 + `(`，没有返回类型
    const name = m[2]!;
    if (name === 'if' || name === 'for' || name === 'while' || name === 'switch' || name === 'catch') {
      continue;
    }
    // 构造器 —— `public Foo() {` —— 名字以大写开头且等于类名（宽松：首字母大写即可）
    if (/^[A-Z]/.test(name)) continue;
    return true;
  }
  return false;
}

/**
 * ★★★ v11：源码里**有没有字段声明**。
 */
export function hasFieldDeclaration(source: string): boolean {
  const re = /^\s*(?:private|public|protected)\s+(?:static\s+|final\s+|volatile\s+)*[\w<>,.?\[\]]+\s+\w+\s*(?:=|;)/gm;
  return re.test(source);
}
