import type { CodeUnit, FoundationKind, Role } from '../ir/index.js';
import {
  canReplaceRole,
  foundationRole,
  isUnresolved,
  role,
  supportRole,
} from '../ir/index.js';
import type { ProfileContext } from './profiles/types.js';

/**
 * ★★★ Step 2：代码结构与框架注解分类引擎（无命名猜测）。
 *
 * 严格按照 `docs/dev/静态分类模块开发文档.md` 的优先级执行：
 *   1. 尊重人工 (`human`) 与 Agent (`agent`) 既有标注
 *   2. 出站客户端契约（`ctx.isOutboundContract`）→ `foundation/remote`（fact）
 *   3. 隐式入口与已确认路由（`ctx.isImplicitEntry` / `routes` / `methodAnnotations`）→ `entry`（fact）
 *   4. 框架强事实注解与存储继承契约（`ctx.annotationRule` strength='fact' / `ctx.storageContract`）
 *   5. 客观代码结构事实（`roleSource: 'structure'`）：
 *      - 进程入口（`hasProcessEntry`）→ `entry`
 *      - 异常 / 纯常量 / 枚举（`isException` / `isConstantOrEnum`）→ `support/util`
 *      - 事务控制边界（`ctx.hasTransactionMarker` / `hasLocalTransaction`）→ `function`
 *      - 数据模型契约或纯字段+访问器（`ctx.isDataMarker` / `hasOnlyFieldsAndAccessors`）→ `data`
 *      - 无状态纯工具（`isStatelessUtility` 且无直接外部 IO）→ `support/util`
 *   6. 框架弱提示（`strength === 'hint'`，如 `@Service` / `@Component`）→ `'framework-hint'`
 *
 * 注：本模块零框架字面量，全部框架契约均通过 `ProfileContext` 查询。
 */

/**
 * 推导单个单元在 Step 2（结构与注解）下应得的语义角色；无法判定返回 undefined。
 */
export function classifyUnitStructure(
  unit: CodeUnit,
  ctx: ProfileContext,
): Role | undefined {
  // 0. 人工与 Agent 覆盖绝对保留
  if (unit.role.roleSource === 'human' || unit.role.roleSource === 'agent') {
    return undefined;
  }

  // 1. 出站客户端契约优先于路由映射（防止 Feign 接口上的 @GetMapping 被误判为入口）
  if (ctx.isOutboundContract(unit)) {
    return foundationRole('remote', 'fact');
  }

  // 2. 隐式框架入口 / 明确入站路由声明 / 方法级入口注解
  if (ctx.isImplicitEntry(unit)) {
    return role('entry', 'fact');
  }
  if (
    unit.signals?.modifiers?.includes('route-entry') ||
    ((unit.routes?.length ?? 0) > 0 &&
      unit.kind !== 'api' &&
      unit.resourceUse?.direct !== 'remote')
  ) {
    return role('entry', 'fact');
  }
  if (hasEntryMethodAnnotation(unit, ctx)) {
    return role('entry', 'fact');
  }

  const signals = unit.signals;
  const annotations = signals?.annotations ?? [];

  // 3. 框架强事实注解 + 存储继承契约
  const factRole = resolveFactAnnotationRole(annotations, ctx, ctx.hasTransactionMarker(unit));
  if (factRole) return factRole;

  if (signals?.superTypes?.length && ctx.storageContract(signals.superTypes)) {
    return foundationRole('storage', 'fact');
  }

  // 检查是否仅有框架弱提示（如 @Service / @Component）
  const hintRule = resolveHintAnnotationRule(annotations, ctx);
  const hasFunctionHint = hintRule?.role.layer === 'function';

  // 4. 客观代码结构事实（roleSource: 'structure'）
  if (signals?.hasProcessEntry) {
    return role('entry', 'structure');
  }

  if (signals?.isException || signals?.isConstantOrEnum) {
    return supportRole('util', 'structure');
  }

  if (hasExplicitTransactionBoundary(unit, ctx)) {
    return role('function', 'structure');
  }

  if (ctx.isDataMarker(unit) && !unit.resourceUse?.direct && !hasFunctionHint) {
    return role('data', 'fact');
  }

  // 纯字段 + 纯读写访问器的数据载体（与类名无关）
  if (
    signals?.hasOnlyFieldsAndAccessors &&
    !unit.resourceUse?.direct &&
    !hasFunctionHint
  ) {
    return role('data', 'structure');
  }

  // 无状态纯工具（仅 static 成员 / 纯函数，且未直接操纵外部 IO）
  if (
    signals?.isStatelessUtility &&
    !unit.resourceUse?.direct &&
    !unit.resourceUse?.held &&
    !hasFunctionHint
  ) {
    return supportRole('util', 'structure');
  }

  // 前端界面/状态单元与显式配置形态（由语言适配器从语法组件/配置提取，不含命名猜层）
  if (unit.kind === 'config') {
    return supportRole('config', 'fact');
  }
  if (
    unit.kind === 'view' ||
    unit.kind === 'component' ||
    unit.kind === 'store' ||
    unit.kind === 'composable'
  ) {
    return role('function', 'graph');
  }

  // 5. 框架弱提示（@Service / @Component 等）—— 供后续 IO/图步骤在矛盾时推翻
  if (hintRule) {
    return {
      ...hintRule.role,
      roleSource: 'framework-hint',
    };
  }

  return undefined;
}

/**
 * 单单元直接外部 IO 初判（供适配器单测与管线 Step 3 前置锚点对齐，严格禁止看类名/目录）。
 *
 * 判定规则：
 *   - 显式声明事务边界时不做基础层覆盖
 *   - `direct` 命中且所有显式导入/协作依赖都不指向别的资源类或领域类 → 单一资源封装者 → 基础层 (`structure`)
 *   - 仅持有 `held` 且无 `direct` 与领域冲突 → 功能层编排者 (`graph`)
 */
export function classifyUnitByResourceSignals(
  unit: CodeUnit,
  ctx: ProfileContext,
): Role | undefined {
  if (unit.role.roleSource === 'human' || unit.role.roleSource === 'agent') {
    return undefined;
  }
  if (unit.role.roleSource === 'fact' || unit.role.roleSource === 'structure') {
    return undefined;
  }
  if (ctx.hasTransactionMarker(unit)) {
    return undefined;
  }

  const ru = unit.resourceUse;
  if (!ru) return undefined;

  if (ru.direct) {
    const directKind = ru.direct;
    // 前端界面 / 状态组件仅在使用 SDK 时保持在功能层，不降格为 sdk 基础层
    if (
      directKind === 'sdk' &&
      (unit.kind === 'view' ||
        unit.kind === 'component' ||
        unit.kind === 'store' ||
        unit.kind === 'composable')
    ) {
      return undefined;
    }
    // 若同时还引入了另一类外部 IO 库（例如既连库又用缓存）→ 多资源编排，保持功能层
    const importKinds = collectImportResourceKinds(unit, ctx);
    const hasOtherIoKind = [...importKinds].some((k) => k !== directKind);

    // 若构造/字段注入了除 directKind 资源以外的其它协作对象（例如 OrderMapper + StringRedisTemplate）→ 不是单纯封装者
    const hasNonResourceDep = (unit.deps ?? []).some((d) => {
      const depKind = ctx.resourceKind(d.typeName);
      return depKind === undefined || depKind !== directKind;
    });

    // 若 held 记录了不同类别的资源（如 held='storage', direct='cache'）→ 编排者
    const hasDifferentHeld = Boolean(ru.held && ru.held !== directKind);

    // 若非 directCalls 全是同一类资源或自调用
    if (!hasOtherIoKind && !hasNonResourceDep && !hasDifferentHeld) {
      // 单一资源封装：即便是 @Service 弱提示也可被结构封装事实推翻
      const nextSource = unit.role.roleSource === 'framework-hint' || isUnresolved(unit.role)
        ? 'structure'
        : 'structure';
      if (canReplaceRole(unit.role, nextSource)) {
        return foundationRole(directKind, nextSource);
      }
    }
  }

  // 持有资源但未直接发出资源命令（且当前尚未定层）→ 功能层编排候选
  if (ru.held && !ru.direct && isUnresolved(unit.role)) {
    return role('function', 'graph');
  }

  return undefined;
}

/**
 * 批量对代码单元执行 Step 2 结构与框架注解分类（按来源优先级安全更新）。
 *
 * @returns 被更新或定层的单元数
 */
export function applyStructuralClassification(
  units: CodeUnit[],
  ctx: ProfileContext,
): number {
  let count = 0;
  for (const unit of units) {
    const next = classifyUnitStructure(unit, ctx);
    if (!next) continue;
    const nextSource = next.roleSource ?? 'structure';
    if (canReplaceRole(unit.role, nextSource)) {
      unit.role = next;
      count++;
    }
  }
  return count;
}

function hasEntryMethodAnnotation(unit: CodeUnit, ctx: ProfileContext): boolean {
  for (const m of unit.methods ?? []) {
    for (const ann of m.annotations ?? []) {
      const r = ctx.methodAnnotationRule(ann);
      if (r?.layer === 'entry') return true;
    }
  }
  return false;
}

function hasExplicitTransactionBoundary(unit: CodeUnit, ctx: ProfileContext): boolean {
  if (ctx.hasTransactionMarker(unit)) return true;
  return (unit.methods ?? []).some((m) => m.signals?.hasLocalTransaction === true);
}

function resolveFactAnnotationRole(
  annotations: readonly string[],
  ctx: ProfileContext,
  hasTx: boolean,
): Role | undefined {
  const matched: Role[] = [];
  for (const ann of annotations) {
    const rule = ctx.annotationRule(ann);
    if (!rule) continue;
    if (rule.strength === 'hint' || rule.role.roleSource === 'framework-hint') continue;
    matched.push({ ...rule.role, roleSource: 'fact' });
  }
  if (!matched.length) return undefined;

  const entry = matched.find((r) => r.layer === 'entry');
  if (entry) return entry;

  const foundation = matched.find((r) => r.layer === 'foundation');
  if (foundation) return foundation;

  const support = matched.find((r) => r.category === 'support');
  if (support) return support;

  const data = matched.find((r) => r.category === 'data');
  if (data && !hasTx) return data;

  return matched[0];
}

function resolveHintAnnotationRule(annotations: readonly string[], ctx: ProfileContext) {
  for (const ann of annotations) {
    const rule = ctx.annotationRule(ann);
    if (!rule) continue;
    if (rule.strength === 'hint' || rule.role.roleSource === 'framework-hint') {
      return rule;
    }
  }
  return undefined;
}

function collectImportResourceKinds(unit: CodeUnit, ctx: ProfileContext): Set<FoundationKind> {
  const kinds = new Set<FoundationKind>();
  for (const imp of unit.signals?.imports ?? []) {
    const k = ctx.ioLibraryKind(imp);
    if (k) kinds.add(k);
  }
  for (const imp of unit.resourceUse?.ioImports ?? []) {
    const k = ctx.ioLibraryKind(imp);
    if (k) kinds.add(k);
  }
  return kinds;
}
