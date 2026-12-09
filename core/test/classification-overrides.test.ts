import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCodial } from '../src/kernel/codial.js';
import {
  buildClassificationQueue,
  buildUnitTrace,
  resolveDecisions,
  unitFingerprint,
  type ClassificationDecision,
} from '../src/engine/classify/index.js';
import type { CodeUnit } from '../src/model/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

function sampleUnit(overrides: Partial<CodeUnit> = {}): CodeUnit {
  return {
    id: 'backend:com.example.MysteryHelper',
    projectId: 'backend',
    stack: 'java',
    file: 'src/main/java/com/example/MysteryHelper.java',
    kind: 'class',
    fqn: 'com.example.MysteryHelper',
    role: { category: 'unclassified', roleSource: 'guess' },
    methods: [{ name: 'run', params: [], returns: 'void' }],
    ...overrides,
  };
}

describe('P4 classification decisions, trace, queue & overrides.json', () => {
  it('resolves decisions by RoleSource priority and confidence', () => {
    const staticGuess: ClassificationDecision = {
      target: { unitId: 'u1' },
      role: { category: 'unclassified' },
      source: 'guess',
      step: 'static:guess',
      evidence: [],
      confidence: 0.2,
    };
    const agentDecision: ClassificationDecision = {
      target: { unitId: 'u1' },
      role: { category: 'component', layer: 'function' },
      source: 'agent',
      step: 'agent:classify',
      evidence: [{ kind: 'override', value: 'agent verified' }],
      confidence: 0.9,
    };
    const humanDecision: ClassificationDecision = {
      target: { unitId: 'u1' },
      role: { category: 'component', layer: 'foundation', foundationKind: 'remote' },
      source: 'human',
      step: 'human:ui',
      evidence: [{ kind: 'override', value: 'human override' }],
      confidence: 1,
    };

    expect(resolveDecisions([staticGuess, agentDecision])?.layer).toBe('function');
    expect(resolveDecisions([staticGuess, agentDecision, humanDecision])?.layer).toBe('foundation');
  });

  it('builds unit trace and flags stale overrides when fingerprint changes', () => {
    const u = sampleUnit();
    const fp = unitFingerprint(u);
    const traceFresh = buildUnitTrace(u, [
      {
        target: { unitId: u.id },
        role: { category: 'component', layer: 'function' },
        source: 'agent',
        step: 'agent:classify',
        evidence: [],
        confidence: 0.9,
        fingerprint: fp,
      },
    ]);
    expect(traceFresh.staleOverride).toBe(false);
    expect(traceFresh.finalRole.category).toBe('component');
    expect(traceFresh.finalRole.layer).toBe('function');

    const traceStale = buildUnitTrace(u, [
      {
        target: { unitId: u.id },
        role: { category: 'component', layer: 'function' },
        source: 'agent',
        step: 'agent:classify',
        evidence: [],
        confidence: 0.9,
        fingerprint: 'fp_00000000',
      },
    ]);
    expect(traceStale.staleOverride).toBe(true);
  });

  it('builds classification queue for unclassified, low-confidence, and stale-override units', () => {
    const uUnclassified = sampleUnit({ id: 'u-unclassified' });
    const uLow = sampleUnit({
      id: 'u-low',
      role: { category: 'support', supportKind: 'utility', roleSource: 'framework-hint' },
    });
    const uStrong = sampleUnit({
      id: 'u-strong',
      role: { category: 'component', layer: 'entry', roleSource: 'fact' },
    });
    const uStale = sampleUnit({
      id: 'u-stale',
      role: { category: 'component', layer: 'function', roleSource: 'agent' },
    });

    const queue = buildClassificationQueue([uUnclassified, uLow, uStrong, uStale], [], [
      {
        target: { unitId: 'u-stale' },
        role: { category: 'component', layer: 'function' },
        source: 'agent',
        step: 'agent:classify',
        evidence: [],
        confidence: 0.9,
        fingerprint: 'fp_old_hash',
      },
    ]);

    expect(queue.map((q) => [q.unitId, q.reasonTag])).toEqual([
      ['u-unclassified', 'unclassified'],
      ['u-low', 'low-confidence'],
      ['u-stale', 'stale-override'],
    ]);
  });

  it('persists overrides.json and replays them across full workspace re-scans', async () => {
    const ws = await makeTempDir('codial-p4-ws-');
    const proj = path.join(ws, 'app');
    await fs.mkdir(path.join(proj, 'src', 'main', 'java', 'com', 'demo'), { recursive: true });
    await fs.writeFile(
      path.join(proj, 'src', 'main', 'java', 'com', 'demo', 'AmbiguousWorker.java'),
      'package com.demo;\npublic class AmbiguousWorker {\n  public void execute() {}\n}\n',
    );

    const codial = createCodial(ws);
    await codial.addProject({ id: 'app', path: proj, stack: 'java' });
    const firstScan = await codial.scan();
    const target = firstScan.units?.find((u) => u.fqn === 'com.demo.AmbiguousWorker');
    expect(target).toBeDefined();

    // Queue should include AmbiguousWorker (unclassified/low-confidence)
    const queueBefore = await codial.classifyQueue();
    expect(queueBefore.some((q) => q.unitId === target!.id)).toBe(true);

    // Apply agent override
    const applied = await codial.applyClassificationDecisions([
      {
        target: { unitId: target!.id },
        role: { category: 'component', layer: 'foundation', foundationKind: 'remote' },
        source: 'agent',
        step: 'agent:classify',
        reason: 'Acts as external worker client',
        evidence: [{ kind: 'override', value: 'verified by test' }],
        confidence: 0.95,
      },
    ]);
    expect(applied.updated).toBe(1);
    expect(applied.totalOverrides).toBe(1);

    // Explain shows agent decision + finalRole = foundation
    const trace = await codial.explainClassification(target!.id);
    expect(trace?.finalRole.category).toBe('component');
    expect(trace?.finalRole.layer).toBe('foundation');
    expect(trace?.finalRole.roleSource).toBe('agent');

    // Re-scan must preserve agent override
    const secondScan = await codial.scan();
    const rescanned = secondScan.units?.find((u) => u.id === target!.id);
    expect(rescanned?.role.category).toBe('component');
    expect(rescanned?.role.layer).toBe('foundation');
    expect(rescanned?.role.roleSource).toBe('agent');

    // Revert override
    const reverted = await codial.revertClassificationDecisions([{ unitId: target!.id }]);
    expect(reverted.remaining).toBe(0);
  });
});
