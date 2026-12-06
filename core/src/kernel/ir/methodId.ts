/**
 * ════════════════════════════════════════════════════════════
 * ★★★ 方法 id —— 单一事实源
 * ════════════════════════════════════════════════════════════
 *
 * ★ 为什么单独一个文件
 *
 *   方法 id 是**跨模块共享的契约**：
 *     · 扫描器写 id
 *     · 方法级边引用 id
 *     · 画布用 id 做 React key
 *     · 树用 id 做定位锚点
 *
 *   之前这个契约散在 5 个地方各写一份（`methodEdges.ts` /
 *   `relations.ts` / `relations/common.ts` / `relations/methodPath.ts` /
 *   `relations/methodView.ts`）——
 *   改一处漏一处，就会出现「边指向不存在的方法」。
 *
 *   ★ 所以：id 的**生成**和**解析**都只在这里，
 *     其它模块一律 re-export。
 *
 * ════════════════════════════════════════════════════════════
 * ★ id 格式 —— `<unitId>#<methodName>`
 * ════════════════════════════════════════════════════════════
 *
 *   `p:java:com.x.AuthController#login`
 *
 *   · `#` 分隔单元与方法（`:` 已经是 unit id 的分隔符了）
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v17：最终决策 —— id 保持可读，**不编码 arity** ★★★
 * ══════════════════════════════════════════════════════════════
 *
 *   之前试过 `<unitId>#<methodName>@<arity>`（解决重载冲突），
 *   实测下来**代价大于收益**：
 *
 *   ① id 会出现在很多地方 ——
 *      UI 的 React key、树的锚点、边的 from/to、
 *      「双击画布方法 → 树里定位」的匹配键。
 *      每一处都要记得剥 arity，**漏一处就断链**。
 *
 *   ② 重载在真实工程里**罕见** ——
 *      而「id 不直观」的代价是天天付。
 *
 *   ★ 所以最终方案：
 *     id    = `<unitId>#<methodName>`    ← 可读，跨层通用
 *     arity = `MethodRef.arity`         ← 单独字段，需要时读它
 *
 *   ★ `parseMethodId` 仍然**兼容**带 `@arity` 的形式（会返回 arity），
 *     以防磁盘上还有实验期写下的 facts.json。
 */

/**
 * ★ 生成方法 id —— `<unitId>#<methodName>`。
 *
 * @param unitId 所属单元 id
 * @param name   方法名
 * @param arity  参数个数 —— **可选**。
 *
 *   给出时生成严格形式 `<unitId>#<name>@<arity>`；
 *   省略时生成可读形式 `<unitId>#<name>`。
 *
 *   ★ 默认**省略** —— 可读形式是绝大多数场景想要的。
 */
export function methodId(unitId: string, name: string, arity?: number): string {
  if (arity === undefined) return `${unitId}#${name}`;
  return `${unitId}#${name}@${arity}`;
}

/**
 * ★ 拆方法 id —— `<unitId>#<methodName>`（可带 `@<arity>`）。
 *
 * @returns 拆不出返回 null；无 `@` 时 `arity: -1`
 */
export function parseMethodId(
  id: string,
): { unitId: string; name: string; arity: number } | null {
  const hash = id.indexOf('#');
  if (hash === -1) return null;

  const unitId = id.slice(0, hash);
  const rest = id.slice(hash + 1);
  if (!unitId || !rest) return null;

  // ★ 兼容带 arity 的形式（实验期 / 外部导入的数据）
  const at = rest.lastIndexOf('@');
  if (at === -1) return { unitId, name: rest, arity: -1 };

  const name = rest.slice(0, at);
  const arity = Number(rest.slice(at + 1));
  if (!name || !Number.isFinite(arity)) return null;

  return { unitId, name, arity };
}

/**
 * ★ 方法 id 的**前缀**部分 —— `<unitId>#`。
 *
 * ★ 用途：从一组 id 里批量提取「哪些方法属于同一个单元」。
 */
export function methodUnitPrefix(unitId: string): string {
  return `${unitId}#`;
}
