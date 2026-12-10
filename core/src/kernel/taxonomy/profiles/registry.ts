import type { CodeUnit, FoundationKind, Role, Stack } from '../../ir/index.js';
import { genericIoProfile } from './builtin/generic-io.js';
import { fastapiProfile } from './builtin/fastapi.js';
import { mybatisPlusProfile } from './builtin/mybatis-plus.js';
import { springProfile } from './builtin/spring.js';
import { vueReactProfile } from './builtin/vue-react.js';
import type {
  AnnotationRule,
  FrameworkProfile,
  MethodAnnotationRule,
  NamingRule,
  ProfileContext,
  ProfileMeta,
  ProfileSelection,
  StorageContractRule,
} from './types.js';

/**
 * ★★★ 规则包注册表 —— 把跨语言通用 IO 与框架增强规则装配成 `ProfileContext`。
 *
 * 通用分类引擎（`structure.ts` / `touches.ts` / `inheritance.ts` / `topologyShape.ts` / `roles.ts`）
 * 只通过 `ProfileContext` 读取规则，不 import 任何具体规则包。
 */

/**
 * ★ 全部内置规则包。
 */
export const BUILTIN_PROFILES: FrameworkProfile[] = [
  genericIoProfile,
  springProfile,
  mybatisPlusProfile,
  fastapiProfile,
  vueReactProfile,
];

const EMPTY_NAMING: NamingRule = {};

/** 列出所有内置规则包元信息（供 CLI/HTTP/UI 展示开关）。 */
export function listProfiles(): ProfileMeta[] {
  return BUILTIN_PROFILES.map((p) => ({
    id: p.id,
    label: p.label,
    stacks: [...p.stacks],
    generic: Boolean(p.generic),
    priority: p.priority ?? 0,
  }));
}

function normalizeSelection(
  input: readonly string[] | ProfileSelection = [],
): ProfileSelection {
  if (Array.isArray(input)) {
    return { extra: input };
  }
  return input as ProfileSelection;
}

/**
 * ★ 按工作区单元信号与技术栈自动探测适用的框架规则包。
 *
 * - `generic: true` 的规则包始终激活；
 * - 支持 `ProfileSelection`（`genericOnly` / `enabled[id]`）精准控制框架增强开关；
 * - 若传入 `units` 且非空，通过 `detector`（importPrefixes / annotations / stacks）联合匹配；
 * - 未传 `units` 时按 `stacks` 匹配（兼容单文件/单测入口）。
 */
export function detectProjectProfiles(
  stacks: readonly Stack[],
  units: readonly CodeUnit[] = [],
  selectionOrExtra: readonly string[] | ProfileSelection = [],
): FrameworkProfile[] {
  const selection = normalizeSelection(selectionOrExtra);
  const wanted = new Set(selection.extra ?? []);
  const enabledMap = selection.enabled ?? {};
  const genericOnly = Boolean(selection.genericOnly);

  // 预先收集工作区级的导入、注解、技术栈信号
  const observedStacks = new Set<Stack>(stacks);
  const observedAnnotations = new Set<string>();
  const observedImports: string[] = [];

  for (const u of units) {
    observedStacks.add(u.stack);
    for (const ann of u.signals?.annotations ?? []) observedAnnotations.add(ann);
    for (const m of u.methods ?? []) {
      for (const ann of m.annotations ?? []) observedAnnotations.add(ann);
    }
    for (const imp of u.signals?.imports ?? []) observedImports.push(imp);
    for (const imp of u.resourceUse?.ioImports ?? []) observedImports.push(imp);
  }

  const matchesDetector = (p: FrameworkProfile): boolean => {
    const d = p.detector;
    if (!d) {
      return p.stacks.length === 0 || p.stacks.some((s) => observedStacks.has(s));
    }
    // 没有任何 unit 时（单测默认上下文）按 stack 激活
    if (units.length === 0) {
      return p.stacks.some((s) => observedStacks.has(s));
    }
    const stackOk =
      p.stacks.length === 0 || p.stacks.some((s) => observedStacks.has(s));
    if (!stackOk) return false;

    const hasSignalFilter = Boolean(d.importPrefixes?.length || d.annotations?.length);
    if (!hasSignalFilter) {
      return d.stacks?.some((s) => observedStacks.has(s)) ?? stackOk;
    }

    const annHit = d.annotations?.some((a) => observedAnnotations.has(a)) ?? false;
    const impHit =
      d.importPrefixes?.some((prefix) =>
        observedImports.some((imp) => imp === prefix || imp.startsWith(`${prefix}.`) || imp.startsWith(`${prefix}/`)),
      ) ?? false;
    const explicitStackHit = d.stacks?.some((s) => observedStacks.has(s)) ?? false;

    // 只要存在具体框架信号或声明堆栈命中即激活（保证只有扫描少量零散单测类时也不漏激活）
    return annHit || impHit || explicitStackHit || observedImports.length === 0;
  };

  const picked = BUILTIN_PROFILES.filter((p) => {
    if (p.generic === true) return true;
    const explicit = enabledMap[p.id];
    if (explicit === false) return false;
    if (explicit === true) return true;
    if (genericOnly) return false;
    return wanted.has(p.id) || matchesDetector(p);
  });

  return picked.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}

/**
 * ★ 激活规则包 —— 按技术栈（与可选单元信号/开关）挑出适用的规则包。
 */
export function activateProfiles(
  stacks: readonly Stack[],
  selectionOrExtra: readonly string[] | ProfileSelection = [],
  units: readonly CodeUnit[] = [],
): FrameworkProfile[] {
  return detectProjectProfiles(stacks, units, selectionOrExtra);
}

/**
 * ★★★ 构建规则上下文 —— 通用引擎的唯一入口。
 */
export function createProfileContext(
  stacks: readonly Stack[],
  selectionOrExtra: readonly string[] | ProfileSelection = [],
  units: readonly CodeUnit[] = [],
): ProfileContext {
  const profiles = activateProfiles(stacks, selectionOrExtra, units);

  // ── 注解规则索引（高优先级先入）──
  const annotationIndex = new Map<string, AnnotationRule>();
  for (const p of profiles) {
    for (const a of p.annotations ?? []) {
      if (annotationIndex.has(a.name)) continue;
      const roleSource =
        a.strength === 'hint'
          ? 'framework-hint'
          : (a.role.roleSource ?? a.roleSource ?? 'fact');
      annotationIndex.set(a.name, {
        ...a,
        role: { ...a.role, roleSource },
      });
    }
  }

  // ── 方法级注解规则索引 ──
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

  // ── 继承方法集 ──
  const inheritedIndex = new Map<string, string[]>();
  for (const p of profiles) {
    for (const c of p.storageContracts ?? []) {
      for (const [superType, methods] of Object.entries(c.inheritedMethods ?? {})) {
        if (!inheritedIndex.has(superType)) inheritedIndex.set(superType, methods);
      }
    }
  }

  // ── 出站 / 隐式入口 / 事务 / 数据模型 标记集合 ──
  const outboundSet = new Set<string>();
  const implicitEntrySet = new Set<string>();
  const transactionSet = new Set<string>();
  const dataMarkerSet = new Set<string>();
  const ioLibraries: [string, FoundationKind][] = [];

  for (const p of profiles) {
    for (const m of p.outboundMarkers ?? []) outboundSet.add(m);
    for (const m of p.implicitEntryMarkers ?? []) implicitEntrySet.add(m);
    for (const m of p.transactionMarkers ?? []) transactionSet.add(m);
    for (const m of p.dataMarkers ?? []) dataMarkerSet.add(m);
    for (const [lib, kind] of Object.entries(p.ioLibraries ?? {})) {
      if (!ioLibraries.some(([k]) => k === lib)) {
        ioLibraries.push([lib, kind]);
      }
    }
  }
  // 长前缀优先匹配
  ioLibraries.sort((a, b) => b[0].length - a[0].length);

  // ── 资源类型索引 ──
  const resourceIndex = new Map<string, FoundationKind>();
  for (const p of profiles) {
    const r = p.resources;
    if (!r) continue;
    for (const t of r.storage ?? []) if (!resourceIndex.has(t)) resourceIndex.set(t, 'storage');
    for (const t of r.cache ?? []) if (!resourceIndex.has(t)) resourceIndex.set(t, 'cache');
    for (const t of r.mq ?? []) if (!resourceIndex.has(t)) resourceIndex.set(t, 'mq');
    for (const t of r.remote ?? []) if (!resourceIndex.has(t)) resourceIndex.set(t, 'remote');
    for (const t of r.sdk ?? []) if (!resourceIndex.has(t)) resourceIndex.set(t, 'sdk');
  }

  const collectAnnotations = (unit: CodeUnit): string[] => {
    const list: string[] = [...(unit.signals?.annotations ?? [])];
    for (const m of unit.methods ?? []) {
      for (const ann of m.annotations ?? []) list.push(ann);
    }
    return list;
  };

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

    isOutboundContract(unit) {
      for (const ann of collectAnnotations(unit)) {
        if (outboundSet.has(ann)) return true;
      }
      for (const sup of unit.signals?.superTypes ?? []) {
        if (outboundSet.has(sup)) return true;
      }
      return false;
    },

    isImplicitEntry(unit) {
      for (const ann of collectAnnotations(unit)) {
        if (implicitEntrySet.has(ann)) return true;
      }
      for (const sup of unit.signals?.superTypes ?? []) {
        if (implicitEntrySet.has(sup)) return true;
      }
      return false;
    },

    hasTransactionMarker(unit) {
      for (const ann of collectAnnotations(unit)) {
        if (transactionSet.has(ann)) return true;
      }
      for (const dep of unit.deps ?? []) {
        if (transactionSet.has(dep.typeName)) return true;
      }
      for (const imp of unit.signals?.imports ?? []) {
        const simple = imp.split('.').pop() ?? imp;
        if (transactionSet.has(simple) || transactionSet.has(imp)) return true;
      }
      for (const m of unit.methods ?? []) {
        if (m.signals?.hasLocalTransaction) return true;
      }
      return false;
    },

    isDataMarker(unit) {
      for (const ann of unit.signals?.annotations ?? []) {
        if (dataMarkerSet.has(ann)) return true;
      }
      for (const sup of unit.signals?.superTypes ?? []) {
        if (dataMarkerSet.has(sup)) return true;
      }
      return false;
    },

    ioLibraryKind(importTarget) {
      const normalized = importTarget.trim();
      if (!normalized) return undefined;
      for (const [lib, kind] of ioLibraries) {
        if (
          normalized === lib ||
          normalized.startsWith(`${lib}.`) ||
          normalized.startsWith(`${lib}/`)
        ) {
          return kind;
        }
      }
      return undefined;
    },

    activeProfiles() {
      return profiles;
    },

    namingRules(): { pattern: string; role: Role }[] {
      return [];
    },

    resourceKind(typeName) {
      return resourceIndex.get(typeName);
    },

    genericNaming: EMPTY_NAMING,
  };
}

/**
 * ★ 默认规则上下文 —— 纯通用基础上下文（兼容 Java / Python / 前端）。
 */
export const DEFAULT_PROFILE_CONTEXT: ProfileContext = createProfileContext([
  'java',
  'python',
  'vue',
  'react',
]);
