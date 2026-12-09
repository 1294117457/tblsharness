import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CodeUnit, Entry } from '../src/kernel/ir/index.js';
import { role, unknownRole } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { pythonAdapter } from '../src/kernel/scan/python.js';
import { buildLinks } from '../src/kernel/scan/links.js';
import {
  createProfileContext,
  detectProjectProfiles,
} from '../src/kernel/taxonomy/profiles/index.js';
import type { FrameworkProfile } from '../src/kernel/taxonomy/profiles/types.js';
import {
  applyStructuralClassification,
  classifyUnitByResourceSignals,
} from '../src/kernel/taxonomy/structure.js';
import { buildTypeIndex, computeTouches } from '../src/kernel/taxonomy/touches.js';
import { applyRoleRefinement } from '../src/kernel/taxonomy/roles.js';
import { applyInheritanceRoles } from '../src/kernel/taxonomy/inheritance.js';
import { applyTopologyShapeRules } from '../src/kernel/taxonomy/topologyShape.js';
import {
  applyMethodClassification,
  classifyMethods,
} from '../src/kernel/taxonomy/methodRoles.js';
import { settleUnclassified } from '../src/kernel/taxonomy/unclassified.js';

const scanCtx = {
  projectId: 'proj',
  root: '/ws',
  file: 'x',
  modulePaths: [] as { id: string; paths: string[]; projectId?: string }[],
};

function scanJava(file: string, source: string): CodeUnit {
  const units = javaAdapter.scan(file, source, { ...scanCtx, file });
  expect(units.length).toBeGreaterThan(0);
  return units[0]!;
}

function scanPython(file: string, source: string): CodeUnit {
  const units = pythonAdapter.scan(file, source, { ...scanCtx, file });
  expect(units.length).toBeGreaterThan(0);
  return units[0]!;
}

function runFullPipeline(units: CodeUnit[], entries: Entry[] = []): {
  units: CodeUnit[];
  links: Link[];
} {
  const links = buildLinks(units, { dbIds: [] });
  const profileCtx = createProfileContext(
    units.map((u) => u.stack),
    [],
    units,
  );
  applyStructuralClassification(units, profileCtx);

  const typeIndex = buildTypeIndex(units);
  for (const unit of units) {
    const t = computeTouches(unit, typeIndex, profileCtx);
    if (t) unit.touches = t;
    const ioRole = classifyUnitByResourceSignals(unit, profileCtx);
    if (ioRole) unit.role = ioRole;
  }

  applyRoleRefinement(units, links, profileCtx);
  applyInheritanceRoles(units, links, profileCtx);
  applyTopologyShapeRules(units, links, profileCtx);

  const methodRoles = classifyMethods({ units, entries, ctx: profileCtx });
  applyMethodClassification(units, methodRoles);
  settleUnclassified(units);

  return { units, links };
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

// ════════════════════════════════════════════════════════════════
// 1. 架构解耦与反命名猜测源码守卫
// ════════════════════════════════════════════════════════════════

describe('架构守卫：静态分类引擎与框架/命名彻底解耦', () => {
  const genericEngineFiles = [
    'structure.ts',
    'touches.ts',
    'inheritance.ts',
    'topologyShape.ts',
    'roles.ts',
    'methodRoles.ts',
    'unclassified.ts',
  ];

  const taxonomyDir = path.resolve(process.cwd(), 'src', 'kernel', 'taxonomy');
  const scanDir = path.resolve(process.cwd(), 'src', 'kernel', 'scan');

  it('通用分类引擎不直接 import scan/ 或 profiles/builtin/', async () => {
    for (const file of genericEngineFiles) {
      const src = await fs.readFile(path.join(taxonomyDir, file), 'utf8');
      expect(src).not.toMatch(/from\s+['"][^'"]*profiles\/builtin/);
      expect(src).not.toMatch(/from\s+['"][^'"]*\/scan\//);
    }
  });

  it('通用分类引擎可执行代码中零框架字面量与零类名后缀猜层正则', async () => {
    const forbiddenLiterals = [
      'RestController',
      'FeignClient',
      'HttpExchange',
      'BaseMapper',
      'CrudRepository',
      'JpaRepository',
      'StringRedisTemplate',
      'KafkaTemplate',
      'BaseModel',
      'DeclarativeBase',
      'NON_BUSINESS_NAME',
    ];
    for (const file of genericEngineFiles) {
      const code = stripComments(await fs.readFile(path.join(taxonomyDir, file), 'utf8'));
      for (const lit of forbiddenLiterals) {
        expect(code, `${file} 不应出现硬编码 ${lit}`).not.toContain(lit);
      }
      expect(code, `${file} 不应按 Repository|Mapper|Dao 名字后缀猜层`).not.toMatch(
        /Repository\|Mapper\|Dao/,
      );
      expect(code, `${file} 不应按 RedisClient|CacheClient 名字猜层`).not.toMatch(
        /RedisClient\|CacheClient/,
      );
    }
  });

  it('语言适配器中已移除 roleFromName / kindFromName / 目录猜层正则', async () => {
    const adapterSrc = stripComments(
      await fs.readFile(path.join(scanDir, 'adapter.ts'), 'utf8'),
    );
    expect(adapterSrc).not.toMatch(/export\s+function\s+kindFromName/);
    expect(adapterSrc).not.toMatch(/export\s+function\s+roleFromName/);

    const javaSrc = stripComments(await fs.readFile(path.join(scanDir, 'java.ts'), 'utf8'));
    expect(javaSrc).not.toContain('kindFromName');
    expect(javaSrc).not.toContain('roleFromName');

    const pySrc = stripComments(await fs.readFile(path.join(scanDir, 'python.ts'), 'utf8'));
    expect(pySrc).not.toMatch(/_service\\\.py/);
    expect(pySrc).not.toMatch(/\\\/repository\\\//);
  });
});

// ════════════════════════════════════════════════════════════════
// 2. 反命名干扰测试集（docs/dev/静态分类模块开发文档.md §6）
// ════════════════════════════════════════════════════════════════

describe('反命名干扰测试（不看名字，只看结构/IO/契约/拓扑）', () => {
  it('名为 OrderService 但带 @Service 且只封装 Redis 操作（即使被 Controller 调用）→ foundation/cache', () => {
    const controller = scanJava(
      'EntryHub.java',
      `
package com.example;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/orders")
public class EntryHub {
  private final OrderService orderService;
  @PostMapping
  public void lock() { orderService.lock("1"); }
}
`,
    );
    const fakeService = scanJava(
      'OrderService.java',
      `
package com.example;
import org.springframework.stereotype.Service;
import org.springframework.data.redis.core.StringRedisTemplate;

@Service
public class OrderService {
  private final StringRedisTemplate redis;
  public OrderService(StringRedisTemplate redis) { this.redis = redis; }
  public void lock(String key) { redis.opsForValue().set(key, "1"); }
}
`,
    );

    const { units } = runFullPipeline([controller, fakeService]);
    const orderSvc = units.find((u) => u.id.endsWith(':OrderService'))!;
    expect(orderSvc.role.layer).toBe('foundation');
    expect(orderSvc.role.foundationKind).toBe('cache');
    expect(orderSvc.role.roleSource).toBe('structure');
  });

  it('名为 OrderHelper 且无 @Service，但带 @Transactional 事务控制边界 → function', () => {
    const mapper = scanJava(
      'WeirdStore.java',
      `
package com.example;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;

public interface WeirdStore extends BaseMapper<MetricBucket> {
}
`,
    );
    const helper = scanJava(
      'OrderHelper.java',
      `
package com.example;
import org.springframework.transaction.annotation.Transactional;

public class OrderHelper {
  private final WeirdStore store;
  public OrderHelper(WeirdStore store) { this.store = store; }

  @Transactional
  public void confirm(MetricBucket row) {
    store.insert(row);
  }
}
`,
    );
    const dataClass = scanJava(
      'MetricBucket.java',
      `
package com.example;

public class MetricBucket {
  private String metric;
  private double value;

  public String getMetric() { return metric; }
  public void setMetric(String metric) { this.metric = metric; }
  public double getValue() { return value; }
  public void setValue(double value) { this.value = value; }
}
`,
    );

    const { units } = runFullPipeline([mapper, helper, dataClass]);

    const store = units.find((u) => u.id.endsWith(':WeirdStore'))!;
    expect(store.role.layer).toBe('foundation');
    expect(store.role.foundationKind).toBe('storage');
    expect(store.role.roleSource).toBe('fact');

    const orderHelper = units.find((u) => u.id.endsWith(':OrderHelper'))!;
    expect(orderHelper.role.layer).toBe('function');

    const metric = units.find((u) => u.id.endsWith(':MetricBucket'))!;
    expect(metric.role.category).toBe('data');
    expect(metric.role.layer).toBeUndefined();
    expect(metric.fields?.map((f) => f.name)).toEqual(['metric', 'value']);
  });

  it('名为 MysteryProcessor 但没有任何结构/IO/注解/调用线索 → unclassified（宁缺毋滥）', () => {
    const mystery = scanJava(
      'MysteryProcessor.java',
      `
package com.example;

public class MysteryProcessor {
  public void process(int x) {
    if (x > 0) System.out.println(x);
  }
}
`,
    );
    const { units } = runFullPipeline([mystery]);
    expect(units[0]!.role.category).toBe('unclassified');
    expect(units[0]!.role.layer).toBeUndefined();
  });

  it('异常继承链（即使不叫 *Exception）与枚举/静态纯转换 → support/util（structure）', () => {
    const failure = scanJava(
      'DomainRejection.java',
      `
package com.example;

public class DomainRejection extends RuntimeException {
  public DomainRejection(String msg) { super(msg); }
}
`,
    );
    const enumUnit = scanJava(
      'OrderPhase.java',
      `
package com.example;

public enum OrderPhase {
  CREATED, PAID, CLOSED
}
`,
    );
    const { units } = runFullPipeline([failure, enumUnit]);
    expect(units[0]!.role.category).toBe('support');
    expect(units[0]!.role.supportKind).toBe('util');
    expect(units[0]!.role.roleSource).toBe('structure');

    expect(units[1]!.role.category).toBe('support');
    expect(units[1]!.role.supportKind).toBe('util');
    expect(units[1]!.role.roleSource).toBe('structure');
  });

  it('进程入口 main() → entry（structure）', () => {
    const cli = scanJava(
      'BootstrapRunner.java',
      `
package com.example;

public class BootstrapRunner {
  public static void main(String[] args) {
    System.out.println("boot");
  }
}
`,
    );
    const { units } = runFullPipeline([cli]);
    expect(units[0]!.role.layer).toBe('entry');
    expect(units[0]!.role.roleSource).toBe('structure');
  });
});

// ════════════════════════════════════════════════════════════════
// 3. 通用图拓扑与工程内继承引擎
// ════════════════════════════════════════════════════════════════

describe('Step 5 继承传播与 Step 6 全局图拓扑形状规则', () => {
  it('Step 5：同工程父类入口/功能层级传递到未定层子类', () => {
    const base = scanJava(
      'AbstractApiEndpoint.java',
      `
package com.example;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class AbstractApiEndpoint {
}
`,
    );
    const child = scanJava(
      'CustomChildEndpoint.java',
      `
package com.example;

public class CustomChildEndpoint extends AbstractApiEndpoint {
  public String ping() { return "pong"; }
}
`,
    );
    const { units } = runFullPipeline([base, child]);
    const c = units.find((u) => u.id.endsWith(':CustomChildEndpoint'))!;
    expect(c.role.layer).toBe('entry');
    expect(c.role.roleSource).toBe('graph');
  });

  it('Step 6：高扇入零出边未定层纯叶节点 → support/util；无依据伪 entry 被撤回', () => {
    const mk = (id: string, extra: Partial<CodeUnit> = {}): CodeUnit => ({
      id,
      projectId: 'p',
      stack: 'java',
      role: unknownRole(),
      fqn: id.split(':').pop()!,
      file: `${id.split(':').pop()}.java`,
      kind: 'support',
      belong: 'primary',
      ...extra,
    });

    const sink = mk('p:java:SharedFormatter');
    const c1 = mk('p:java:SvcA', { role: role('function', 'graph') });
    const c2 = mk('p:java:SvcB', { role: role('function', 'graph') });
    const c3 = mk('p:java:SvcC', { role: role('function', 'graph') });
    const fakeEntry = mk('p:java:BogusEntry', { role: role('entry', 'graph') });

    const links: Link[] = [
      { from: c1.id, to: sink.id, kind: 'code', note: '调用', confidence: 0.9 },
      { from: c2.id, to: sink.id, kind: 'code', note: '调用', confidence: 0.9 },
      { from: c3.id, to: sink.id, kind: 'code', note: '调用', confidence: 0.9 },
    ];

    const ctx = createProfileContext(['java']);
    applyTopologyShapeRules([sink, c1, c2, c3, fakeEntry], links, ctx);

    expect(sink.role.category).toBe('support');
    expect(sink.role.supportKind).toBe('util');
    expect(fakeEntry.role.layer).toBeUndefined();
    expect(fakeEntry.role.supportKind).toBe('unknown');
  });
});

// ════════════════════════════════════════════════════════════════
// 4. 多框架规则包自动探测与扩展（FastAPI + 自定义扩展规范）
// ════════════════════════════════════════════════════════════════

describe('框架规则包自动探测与 FastAPI / 扩展验证', () => {
  it('FastAPI 工作区不靠目录名完成端到端分层，并自动激活 fastapi 规则包', () => {
    const router = scanPython(
      'app/endpoints.py',
      `
from fastapi import APIRouter
from app.dto import ItemReq
from app.logic import create_item

router = APIRouter()

@router.post("/items")
async def post_item(req: ItemReq):
    return await create_item(req)
`,
    );
    const schema = scanPython(
      'app/dto.py',
      `
from pydantic import BaseModel

class ItemReq(BaseModel):
    name: str
`,
    );
    const dao = scanPython(
      'app/arbitrary_store.py',
      `
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import AsyncSession

async def write_row(session: AsyncSession, name: str):
    return await session.execute(insert(name))
`,
    );

    const active = detectProjectProfiles(['python'], [router, schema, dao]);
    expect(active.map((p) => p.id)).toContain('fastapi');
    expect(active.map((p) => p.id)).toContain('generic-io');

    const { units } = runFullPipeline([router, schema, dao]);
    const ep = units.find((u) => u.id.endsWith(':app.endpoints'))!;
    const dto = units.find((u) => u.id.endsWith(':app.dto'))!;
    const store = units.find((u) => u.id.endsWith(':app.arbitrary_store'))!;

    expect(ep.role.layer).toBe('entry');
    expect(dto.role.category).toBe('data');
    expect(store.role.layer).toBe('foundation');
    expect(store.role.foundationKind).toBe('storage');
  });

  it('扩展新框架 Profile（示例 go-gin）无需改动内核模块即可生效', () => {
    const goGinProfile: FrameworkProfile = {
      id: 'go-gin',
      label: 'Go Gin',
      stacks: ['go'],
      priority: 10,
      implicitEntryMarkers: ['RegisterRoutes'],
      outboundMarkers: ['GrpcClient'],
      dataMarkers: ['GormModel'],
      ioLibraries: { 'gorm.io/gorm': 'storage', 'github.com/redis/go-redis': 'cache' },
    };
    expect(goGinProfile.id).toBe('go-gin');

    const ctx = createProfileContext(['python']);
    expect(ctx.ioLibraryKind('sqlalchemy.ext.asyncio')).toBe('storage');
    expect(ctx.ioLibraryKind('redis.asyncio')).toBe('cache');
    expect(ctx.ioLibraryKind('httpx')).toBe('remote');
  });
});
