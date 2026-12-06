import type { CodeUnit, Role, RoleSource } from '../../ir/index.js';
import { foundationRole, isUnresolved, role, supportRole, unknownRole } from '../../ir/index.js';
import { roleFromName } from '../adapter.js';
import type { ProfileContext } from '../../taxonomy/profiles/types.js';
import { ruleFromAnnotations, type JavaAnnotation } from './annotations.js';

/**
 * ★★★ Java 单元的**角色判定**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v25：判定链变了
 * ══════════════════════════════════════════════════════════════
 *
 *   旧链（名字主导）：
 *     kindFromAnnotations（硬编码）→ roleOf(kind) → roleFromName 兜底
 *
 *   新链（规则包主导）：
 *     ① 规则包注解规则  → 框架增强，优先级最高
 *     ② kind 兜底        → 结构型（@Entity / @Table）
 *     ③ 名字兜底         → 仅当 ①② 都没命中（**可纠正**）
 *
 * ★ 关键：`@FeignClient` 现在能被识别了 ——
 *   之前 `kindFromAnnotations` 里没有它，
 *   `CollectorClient` 判不出 kind → 落到名字规则 →
 *   再被方法级 `@GetMapping` 拉成入口层 ❌
 */

/**
 * ★★★ 类级角色判定 —— **规则包优先**。
 *
 * @param kind        已判定的 kind（可能是名字兜底来的）
 * @param className   类名
 * @param annotations 类级注解
 * @param ctx         规则上下文
 * @param source      kind 的来源
 */
export function roleOfClass(
  kind: CodeUnit['kind'],
  className: string,
  annotations: JavaAnnotation[],
  ctx: ProfileContext,
  source: RoleSource,
): Role {
  // ── ① 规则包（框架增强）──
  const rule = ruleFromAnnotations(annotations, ctx);
  if (rule) return rule.role;

  // ── ② kind 兜底 ──
  const byKind = roleOf(kind, className, source);
  if (!isUnresolved(byKind)) return byKind;

  // ── ③ 名字兜底（可纠正）──
  return roleFromName(className) ?? byKind;
}

/**
 * ★★★ 接口声明的语义角色 —— **规则包优先**。
 *
 * ★ v25 的关键改动：
 *   旧版按名字猜（`Service$` → function、`Client$` → remote），
 *   于是 `@FeignClient` 接口拿不到「远程」这个**架构事实**，
 *   只能靠名字 —— 而名字恰好也是 Client，碰巧对了，但不可靠。
 *
 *   新版：先查规则包 → `@FeignClient` → `foundation/remote`（fact）✅
 *
 * @param className   接口名
 * @param annotations 类级注解
 * @param ctx         规则上下文
 * @param source      kind 的来源
 */
export function roleOfInterface(
  className: string,
  annotations: JavaAnnotation[],
  ctx: ProfileContext,
  source: RoleSource = 'name',
): Role {
  // ── ① 规则包（框架增强）──
  const rule = ruleFromAnnotations(annotations, ctx);
  if (rule) return rule.role;

  // ── ② 架构契约 —— kind 已是 repository（来自 @Mapper / @Repository）──
  if (source === 'fact' && /(Repository|Mapper|Dao)$/.test(className)) {
    return foundationRole('storage', 'fact');
  }

  // ── ③ 名字兜底（可纠正）──
  if (/(Repository|Mapper|Dao)$/.test(className)) return foundationRole('storage', 'name');
  if (/Service$/.test(className)) return role('function', 'name');
  if (/(Client|Provider|Gateway)$/.test(className)) {
    return foundationRole('remote', 'name');
  }
  return roleFromName(className) ?? unknownRole();
}

/**
 * ★★★ kind → 角色。
 *
 * ★ kind 是**语法判定**（靠注解），角色由 kind 推导。
 * `source` 记录 kind 的来源：
 *   fact —— 注解判出来的（不可纠正）
 *   name —— 名字猜出来的（可纠正）
 */
export function roleOf(kind: CodeUnit['kind'], className: string, source: RoleSource): Role {
  switch (kind) {
    case 'controller':
    case 'router':
      // ★ 注解判定 —— 语法级事实
      return role('entry', source);
    case 'service':
      // ★ @Service 注解 —— 语法级事实
      return role('function', source);
    case 'repository':
      // ★ @Repository / @Mapper 注解 —— 语法级事实
      //
      // ★ 用 foundationRole 而不是 role ——
      //   `role('foundation')` 不带 foundationKind，
      //   而「访问存储」正是基础层存储细分的定义。
      return foundationRole('storage', source);
    // ★ PO / Entity —— 数据结构，不占层
    case 'po':
      return role('data', source);
    case 'config':
      return supportRole('config', source);
    // ★ 契约类 —— Request / Response / DTO / VO
    //   它们是层与层之间流动的数据载体，不是实现步骤，也不占层。
    case 'request':
    case 'response':
    case 'dto':
    case 'vo':
      return role('data', source);
    case 'support':
      // ★ 名字像工具类 → 判定的横切；否则 → 待定（等 refineRoles 定层）
      return /(Util|Helper|Utils|Converter|Assembler)$/.test(className)
        ? supportRole('util', 'name')
        : unknownRole();
    default:
      return unknownRole();
  }
}
