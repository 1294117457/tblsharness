import type { CodeUnit, Link, Role, RoleSource } from '../../model/index.js';
import { roleSourcePriority } from '../../model/index.js';

export interface ClassificationEvidence {
  kind: 'annotation' | 'io' | 'structure' | 'graph' | 'inheritance' | 'topology' | 'method' | 'override';
  value: string;
  file?: string;
  line?: number;
}

export interface ClassificationTarget {
  unitId: string;
  method?: string;
}

export interface ClassificationDecision {
  target: ClassificationTarget;
  role: Role;
  source: RoleSource;
  step: string;
  reason?: string;
  evidence: ClassificationEvidence[];
  confidence: number;
  fingerprint?: string;
  decidedAt?: string;
  decidedBy?: string;
}

export interface ClassificationTrace {
  unitId: string;
  finalRole: Role;
  fingerprint: string;
  decisions: ClassificationDecision[];
  staleOverride: boolean;
}

export interface ClassificationQueueItem {
  unitId: string;
  projectId: string;
  stack: string;
  file: string;
  fqn: string;
  currentRole: Role;
  reasonTag: 'unclassified' | 'low-confidence' | 'conflicted-methods' | 'stale-override';
  fingerprint: string;
  annotations: string[];
  superTypes: string[];
  ioImports: string[];
  routes: string[];
  methods: string[];
  strongCallers: string[];
  strongCallees: string[];
}

export interface OverridesFile {
  version: 1;
  updatedAt?: string;
  decisions: ClassificationDecision[];
}

/** 构造单元结构指纹（纯 JS FNV-1a，零 Node 依赖，用于检测源码变动导致的过期裁决）。 */
export function unitFingerprint(unit: CodeUnit): string {
  const parts = [
    unit.id,
    unit.kind,
    ...(unit.signals?.annotations ?? []).slice().sort(),
    ...(unit.signals?.superTypes ?? []).slice().sort(),
    ...(unit.resourceUse?.ioImports ?? []).slice().sort(),
    ...(unit.methods ?? []).map((m) => `${m.name}:${m.params?.length ?? 0}`).sort(),
  ].join('|');

  let h = 0x811c9dc5;
  for (let i = 0; i < parts.length; i++) {
    h ^= parts.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `fp_${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/** 按来源权威度与置信度合并一组判定，返回最高优先级角色。 */
export function resolveDecisions(decisions: readonly ClassificationDecision[]): Role | undefined {
  if (!decisions.length) return undefined;
  let best = decisions[0]!;
  for (let i = 1; i < decisions.length; i++) {
    const cur = decisions[i]!;
    const pCur = roleSourcePriority(cur.source);
    const pBest = roleSourcePriority(best.source);
    if (pCur > pBest || (pCur === pBest && cur.confidence > best.confidence)) {
      best = cur;
    }
  }
  return { ...best.role, roleSource: best.source };
}

/** 为指定单元构造结构化分类判定轨迹（静态证据 + 覆写裁决）。 */
export function buildUnitTrace(
  unit: CodeUnit,
  overrides: readonly ClassificationDecision[] = [],
): ClassificationTrace {
  const fp = unitFingerprint(unit);
  const decisions: ClassificationDecision[] = [];

  const staticEvidence: ClassificationEvidence[] = [];
  for (const ann of unit.signals?.annotations ?? []) {
    staticEvidence.push({ kind: 'annotation', value: ann, file: unit.file });
  }
  for (const r of unit.routes ?? []) {
    staticEvidence.push({ kind: 'structure', value: `${r.method} ${r.path}`, file: unit.file });
  }
  for (const io of unit.resourceUse?.ioImports ?? []) {
    staticEvidence.push({ kind: 'io', value: io, file: unit.file });
  }
  if (unit.touches) {
    for (const kind of ['storage', 'cache', 'mq', 'remote', 'domain'] as const) {
      if (unit.touches[kind]) {
        staticEvidence.push({ kind: 'io', value: `touches:${kind}`, file: unit.file });
      }
    }
  }

  decisions.push({
    target: { unitId: unit.id },
    role: unit.role,
    source: unit.role.roleSource ?? 'guess',
    step: `static:${unit.role.roleSource ?? 'guess'}`,
    evidence: staticEvidence,
    confidence: roleSourcePriority(unit.role.roleSource) / 60,
    fingerprint: fp,
  });

  const matchingOverrides = overrides.filter(
    (d) => d.target.unitId === unit.id && !d.target.method,
  );
  let staleOverride = false;
  for (const ov of matchingOverrides) {
    if (ov.fingerprint && ov.fingerprint !== fp) {
      staleOverride = true;
    }
    decisions.push(ov);
  }

  const finalRole = resolveDecisions(decisions) ?? unit.role;
  return {
    unitId: unit.id,
    finalRole,
    fingerprint: fp,
    decisions,
    staleOverride,
  };
}

const WEAK_LINK_NOTES = new Set(['import', 'weak', '']);

/** 构造紧凑的待裁决分类队列，供 Agent（MCP）或人工复核消费。 */
export function buildClassificationQueue(
  units: readonly CodeUnit[],
  links: readonly Link[],
  overrides: readonly ClassificationDecision[] = [],
): ClassificationQueueItem[] {
  const overrideByUnit = new Map<string, ClassificationDecision>();
  for (const d of overrides) {
    if (!d.target.method) overrideByUnit.set(d.target.unitId, d);
  }

  const callers = new Map<string, Set<string>>();
  const callees = new Map<string, Set<string>>();
  for (const l of links) {
    if (l.kind !== 'code' || WEAK_LINK_NOTES.has(l.note ?? '')) continue;
    const out = callees.get(l.from) ?? new Set<string>();
    out.add(l.to);
    callees.set(l.from, out);
    const inc = callers.get(l.to) ?? new Set<string>();
    inc.add(l.from);
    callers.set(l.to, inc);
  }

  const queue: ClassificationQueueItem[] = [];
  for (const unit of units) {
    const fp = unitFingerprint(unit);
    const ov = overrideByUnit.get(unit.id);
    const isStaleOverride = Boolean(ov?.fingerprint && ov.fingerprint !== fp);
    const hasConflictedMethod = Object.values(unit.methodRoles ?? {}).some(
      (mr) => mr.state === 'unresolved' || mr.state === 'provisional',
    );

    let reasonTag: ClassificationQueueItem['reasonTag'] | undefined;
    if (isStaleOverride) {
      reasonTag = 'stale-override';
    } else if (unit.role.category === 'unclassified') {
      reasonTag = 'unclassified';
    } else if (
      unit.role.roleSource !== 'human' &&
      unit.role.roleSource !== 'agent' &&
      (unit.role.roleSource === 'framework-hint' ||
        unit.role.roleSource === 'guess' ||
        unit.role.roleSource === 'name')
    ) {
      reasonTag = 'low-confidence';
    } else if (
      unit.role.roleSource !== 'human' &&
      unit.role.roleSource !== 'agent' &&
      hasConflictedMethod
    ) {
      reasonTag = 'conflicted-methods';
    }

    if (!reasonTag) continue;

    queue.push({
      unitId: unit.id,
      projectId: unit.projectId,
      stack: unit.stack,
      file: unit.file,
      fqn: unit.fqn,
      currentRole: unit.role,
      reasonTag,
      fingerprint: fp,
      annotations: [...(unit.signals?.annotations ?? [])],
      superTypes: [...(unit.signals?.superTypes ?? [])],
      ioImports: [...(unit.resourceUse?.ioImports ?? [])],
      routes: (unit.routes ?? []).map((r) => `${r.method} ${r.path}`),
      methods: (unit.methods ?? []).map((m) => m.name),
      strongCallers: [...(callers.get(unit.id) ?? [])].slice(0, 10),
      strongCallees: [...(callees.get(unit.id) ?? [])].slice(0, 10),
    });
  }

  return queue;
}
