import type { CodeUnit, Role, RoleSource } from '../../ir/index.js';
import { foundationRole, isUnresolved, role, supportRole, unknownRole } from '../../ir/index.js';
import type { ProfileContext } from '../../taxonomy/profiles/types.js';
import { ruleFromAnnotations, type JavaAnnotation } from './annotations.js';

/**
 * ★★★ Java 单元的角色判定（无命名猜测版）。
 *
 * 优先级：
 *   ① 规则包注解 / 契约判定（来自 ProfileContext）
 *   ② 客观语法 / 结构 kind 映射
 *   ③ 未知 → unknownRole()，交由 taxonomy/ 通用分类管线裁决
 */

export function roleOfClass(
  kind: CodeUnit['kind'],
  _className: string,
  annotations: JavaAnnotation[],
  ctx: ProfileContext,
  source: RoleSource,
): Role {
  const rule = ruleFromAnnotations(annotations, ctx);
  if (rule) return rule.role;

  const byKind = roleOf(kind, source);
  if (!isUnresolved(byKind)) return byKind;

  return unknownRole();
}

export function roleOfInterface(
  _className: string,
  annotations: JavaAnnotation[],
  ctx: ProfileContext,
  source: RoleSource = 'fact',
): Role {
  const rule = ruleFromAnnotations(annotations, ctx);
  if (rule) return rule.role;

  if (source === 'fact' && annotations.some((a) => a.name === 'Mapper' || a.name === 'Repository')) {
    return foundationRole('storage', 'fact');
  }

  return unknownRole();
}

export function roleOf(kind: CodeUnit['kind'], source: RoleSource): Role {
  switch (kind) {
    case 'controller':
    case 'router':
      return role('entry', source);
    case 'service':
      return role('function', source);
    case 'repository':
      return foundationRole('storage', source);
    case 'po':
    case 'request':
    case 'response':
    case 'dto':
    case 'vo':
    case 'bo':
      return role('data', source);
    case 'config':
      return supportRole('config', source);
    default:
      return unknownRole();
  }
}
