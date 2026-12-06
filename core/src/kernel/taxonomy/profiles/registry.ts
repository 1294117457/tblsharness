import type { FoundationKind, Role, Stack } from '../../ir/index.js';
import { foundationRole, role, supportRole } from '../../ir/index.js';
import { genericJavaProfile } from './builtin/generic-java.js';
import { mybatisPlusProfile } from './builtin/mybatis-plus.js';
import { springProfile } from './builtin/spring.js';
import type {
  AnnotationRule,
  FrameworkProfile,
  MethodAnnotationRule,
  NamingRule,
  ProfileContext,
  StorageContractRule,
} from './types.js';

/**
 * ★★★ v16：**规则包注册表** —— 把框架知识装配成 `ProfileContext`。
 *
 * ★ 通用引擎（`roles.ts` / `methodEdges.ts` / `touches.ts` / `chains.ts`）
 *   **只**通过 `ProfileContext` 拿规则，不 import 任何具体规则包。
 *   → 这样它们源码里不会出现 `BaseMapper` / `@Service` 字面量。
 */

/**
 * ★ 全部内置规则包。
 *
 * ★ 顺序不重要 —— 激活时会按 `priority` 降序排序。
 */
export const BUILTIN_PROFILES: FrameworkProfile[] = [
  genericJavaProfile,
  springProfile,
  mybatisPlusProfile,
];

/**
 * ★★★ v17：**跨语言通用的兜底命名约定** —— 只保留**结构型**规则。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么意图型命名被移除
 * ══════════════════════════════════════════════════════════════
 *
 *   之前这里有：
 *
 *     service:  'Service$|ServiceImpl$|UseCase$|Handler$'  → 功能层
 *     remote:   'Client$|Provider$|Gateway$|Feign$'      → 基础层·远程
 *
 *   ★ 这些是**意图型命名** —— 名字表达业务意图，不表达结构。
 *
 *   ★ 问题（用户原话：「不要出现按照名称这种不准确模糊的分类，
 *     倒置分类越来越乱」）：
 *
 *     `LoginRateLimiter`  @Service + 只碰 Redis  → 实际是基础层·缓存
 *     `PoolService`       只做转发              → 可能是支撑层
 *     `NewsService`       碰存储 + 碰领域        → 功能层 ✅
 *
 *     名字猜的话，三个都是 Service —— 分不出来。
 *
 *   ★ 而且更糟：名字判出来的层 `roleSource: 'name'`，
 *     虽然「可纠正」，但**在旧流程里**它先于结构证据生效，
 *     导致「叫 OrderService 的工具类」被永久误判成功能层。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v17 之后：命名规则只剩**结构型**
 * ══════════════════════════════════════════════════════════════
 *
 *   结构型 = 名字直接对应一个**语法结构**：
 *
 *     `*Repository` / `*Mapper` / `*Dao` → 继承自框架契约（架构契约）
 *     `*DTO` / `*PO` / `*VO` / `*Request` → 纯数据载体
 *     `*Config` / `*Configuration` → 配置类
 *
 *   ★ 这些可信度高 —— 它们的正确性来自**代码结构**，
 *     而不只是「开发者习惯」。
 *
 *   ★ ★★ 移除意图型命名后的效果：
 *     功能层的判定**只**来自 ① 框架注解 ② 方法级结构证据。
 *     验收指标：`roleSource === 'name'` 的功能层单元应当为 0。
 */
const GENERIC_NAMING: NamingRule = {
  // ★ 结构型 —— 保留（架构契约，可信度高）
  repository: [
    { pattern: 'Repository$|Mapper$|Dao$|DAO$', role: foundationRole('storage', 'name') },
  ],
  // ★ 结构型 —— 保留（纯数据载体）
  data: [
    {
      pattern: 'PO$|DO$|Entity$|DTO$|Request$|Response$|VO$|BO$|Query$|Param$',
      role: role('data', 'name'),
    },
  ],
  // ★ 结构型 —— 保留（配置类）
  support: [
    { pattern: 'Config$|Configuration$', role: supportRole('config', 'name') },
  ],

  // ★★★ 意图型命名 —— **已移除** ★★★
  //
  //   service: []   ← `*Service$|ServiceImpl$|UseCase$|Handler$`
  //   remote:  []   ← `*Client$|Provider$|Gateway$|Feign$`
  //
  //   ★ 这两个类别现在**没有通用命名规则** ——
  //     功能层靠注解 + 结构证据；
  //     远程客户端靠 `@FeignClient` 注解 + 「只碰 remote」的结构证据。
};

/**
 * ★ 激活规则包 —— 按技术栈挑出适用的规则包。
 *
 * @param stacks 本次扫描涉及的技术栈
 * @param extra  额外指定的规则包 id（如未来从工作区配置读）
 */
export function activateProfiles(
  stacks: readonly Stack[],
  extra: readonly string[] = [],
): FrameworkProfile[] {
  const wanted = new Set(extra);
  const picked = BUILTIN_PROFILES.filter(
    (p) =>
      wanted.has(p.id) ||
      // ★ 通用规则包永远激活（它是兜底）
      p.generic === true ||
      p.stacks.some((s) => stacks.includes(s)),
  );

  // ★ 按优先级降序 —— 高优先级的先命中。
  //   `mybatis-plus`(10) 在 `spring`(5) 之前，
  //   所以 `@Mapper` 的语义比泛泛的 `@Component` 更具体。
  return picked.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}

/**
 * ★★★ 构建规则上下文 —— 通用引擎的唯一入口。
 */
export function createProfileContext(
  stacks: readonly Stack[],
  extra: readonly string[] = [],
): ProfileContext {
  const profiles = activateProfiles(stacks, extra);

  // ── 注解规则索引 ──
  // ★ 后加入的（优先级低）不覆盖先加入的（优先级高）。
  const annotationIndex = new Map<string, AnnotationRule>();
  for (const p of profiles) {
    for (const a of p.annotations ?? []) {
      if (!annotationIndex.has(a.name)) annotationIndex.set(a.name, a);
    }
  }

  // ── ★★★ v17：方法级注解规则索引 ──
  const methodAnnotationIndex = new Map<string, MethodAnnotationRule>();
  for (const p of profiles) {
    for (const a of p.methodAnnotations ?? []) {
      if (!methodAnnotationIndex.has(a.name)) methodAnnotationIndex.set(a.name, a);
    }
  }

  // ── 存储契约索引 ──
  const contractIndex = new Map<string, StorageContractRule>();
  for (const p of profiles) {
    for (const c of p.storageContracts ?? []) {
      if (!contractIndex.has(c.superType)) contractIndex.set(c.superType, c);
    }
  }

  // ── 继承方法集（跨规则包合并） ──
  const inheritedIndex = new Map<string, string[]>();
  for (const p of profiles) {
    for (const c of p.storageContracts ?? []) {
      for (const [superType, methods] of Object.entries(c.inheritedMethods ?? {})) {
        if (!inheritedIndex.has(superType)) inheritedIndex.set(superType, methods);
      }
    }
  }

  // ── 命名约定索引 ──
  type NamingItem = { pattern: string; role: Role };
  const namingIndex = new Map<keyof NamingRule, NamingItem[]>();
  const pushNaming = (
    kind: keyof NamingRule,
    items: { pattern: string; role: Role }[] | undefined,
  ): void => {
    if (!items?.length) return;
    const cur = namingIndex.get(kind) ?? [];
    cur.push(...items);
    namingIndex.set(kind, cur);
  };
  for (const p of profiles) {
    pushNaming('service', p.naming?.service);
    pushNaming('repository', p.naming?.repository);
    pushNaming('remote', p.naming?.remote);
    pushNaming('data', p.naming?.data);
    pushNaming('support', p.naming?.support);
  }

  // ── 资源类型索引 ──
  const resourceIndex = new Map<string, FoundationKind>();
  for (const p of profiles) {
    const r = p.resources;
    if (!r) continue;
    for (const t of r.cache ?? []) resourceIndex.set(t, 'cache');
    for (const t of r.mq ?? []) resourceIndex.set(t, 'mq');
    for (const t of r.remote ?? []) resourceIndex.set(t, 'remote');
    for (const t of r.sdk ?? []) resourceIndex.set(t, 'sdk');
  }

  return {
    profiles,
    stacks,

    annotationRule(name) {
      return annotationIndex.get(name);
    },

    methodAnnotationRule(name) {
      return methodAnnotationIndex.get(name);
    },

    storageContract(superTypes) {
      for (const s of superTypes) {
        const c = contractIndex.get(s);
        if (c) return c;
      }
      return undefined;
    },

    inheritedMethods(superType) {
      return inheritedIndex.get(superType);
    },

    namingRules(kind) {
      const fromProfiles = namingIndex.get(kind) ?? [];
      const generic = GENERIC_NAMING[kind] ?? [];
      // ★ 规则包的约定排在前面（更具体），通用的兜底。
      return [...fromProfiles, ...generic];
    },

    resourceKind(typeName) {
      return resourceIndex.get(typeName);
    },

    genericNaming: GENERIC_NAMING,
  };
}

/**
 * ★ 默认规则上下文 —— 无框架的纯通用上下文。
 *
 * ★ 用于单元测试和不依赖具体框架的场景。
 */
export const DEFAULT_PROFILE_CONTEXT: ProfileContext = createProfileContext(['java']);
