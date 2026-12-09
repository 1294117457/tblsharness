import { describe, expect, it } from 'vitest';
import { buildMethodMounts } from '../src/kernel/views/relations/mounts.js';
import type { CodeUnit } from '../src/model/index.js';

describe('buildMethodMounts 泛型与联合类型拆包', () => {
  const sectorVo: CodeUnit = {
    id: 'be:java:com.demo.vo.SectorIndexVO',
    projectId: 'be',
    stack: 'java',
    file: 'src/main/java/com/demo/vo/SectorIndexVO.java',
    kind: 'vo',
    fqn: 'com.demo.vo.SectorIndexVO',
    role: { category: 'data', roleSource: 'fact' },
  };

  const controller: CodeUnit = {
    id: 'be:java:com.demo.controller.AgentToolController',
    projectId: 'be',
    stack: 'java',
    file: 'src/main/java/com/demo/controller/AgentToolController.java',
    kind: 'controller',
    fqn: 'com.demo.controller.AgentToolController',
    role: { category: 'component', layer: 'entry', roleSource: 'fact' },
    methods: [
      {
        name: 'listSectors',
        params: [{ name: 'ids', type: 'List<SectorIndexVO>' }],
        returns: 'Result<List<SectorIndexVO>>',
      },
      {
        name: 'optionalSector',
        params: [],
        returns: 'list[SectorIndexVO] | None',
      },
    ],
  };

  it('unwraps nested generics and Python unions to mount data units', () => {
    const units = [controller, sectorVo];
    const unitById = new Map(units.map((u) => [u.id, u]));
    const m1 = `${controller.id}#listSectors`;
    const m2 = `${controller.id}#optionalSector`;
    const unitOf = new Map([
      [m1, controller.id],
      [m2, controller.id],
    ]);

    const mounts = buildMethodMounts({
      methodIds: [m1, m2],
      unitOf,
      units,
      unitById,
    });

    expect(mounts.some((m) => m.unitId === sectorVo.id && m.fromMethod === m1)).toBe(true);
    expect(mounts.some((m) => m.unitId === sectorVo.id && m.toMethod === m1)).toBe(true);
    expect(mounts.some((m) => m.unitId === sectorVo.id && m.toMethod === m2)).toBe(true);
  });
});
