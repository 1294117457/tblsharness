import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { pythonAdapter } from '../src/kernel/scan/python.js';
import { applyRoleRefinement } from '../src/kernel/taxonomy/roles.js';
import { buildCodeLinks } from '../src/kernel/scan/links.js';
import { buildEntries } from '../src/kernel/taxonomy/entries.js';
import { buildChains } from '../src/kernel/taxonomy/chains.js';
import { role, supportRole, unknownRole, type CodeUnit } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';

/**
 * ★★★ 依赖注入解析测试 —— Spring 字段注入 vs FastAPI Depends。
 *
 * ══════════════════════════════════════════════════════════════
 * 核心命题
 * ══════════════════════════════════════════════════════════════
 *
 *   两种技术栈表达依赖的语法完全不同：
 *
 *     Spring  : private final XxxService svc;              ← 字段声明
 *     FastAPI : svc: XxxService = Depends(get_xxx_service) ← 参数默认值
 *               await cancel_task(task_id)                  ← 函数调用
 *
 *   但**语义完全等价** —— 都是「这个接口依赖谁」。
 *   adapter 负责把各自的语法翻译成统一的 refs，
 *   核心的链路展开就与技术栈无关了。
 *
 * ══════════════════════════════════════════════════════════════
 */

// ── Spring ──

const SPRING_CONTROLLER = [
  'package com.x.agent.controller;',
  '',
  'import com.x.agent.service.AgentConversationService;',
  'import com.x.agent.dto.AgentChatRequest;',
  '',
  '@RestController',
  '@RequestMapping("/api/agent")',
  'public class AgentChatController {',
  '',
  '  private final AgentConversationService conversationService;',
  '',
  '  @PostMapping("/chat")',
  '  public void chat(@RequestBody AgentChatRequest request) {}',
  '',
  '}',
  '',
].join('\n');

const SPRING_SERVICE = [
  'package com.x.agent.service;',
  '',
  'import com.x.agent.mapper.AgentConversationMapper;',
  '',
  '@Service',
  'public class AgentConversationServiceImpl implements AgentConversationService {',
  '',
  '  private final AgentConversationMapper mapper;',
  '',
  '  public void chat(AgentChatRequest request) {}',
  '',
  '}',
  '',
].join('\n');

const SPRING_MAPPER = [
  'package com.x.agent.mapper;',
  '',
  'import com.x.agent.entity.AgentConversationPO;',
  'import org.apache.ibatis.annotations.Mapper;',
  '',
  '@Mapper',
  'public interface AgentConversationMapper {',
  '  AgentConversationPO selectById(String id);',
  '}',
  '',
].join('\n');

const SPRING_PO = [
  'package com.x.agent.entity;',
  '',
  'import com.baomidou.mybatisplus.annotation.TableName;',
  '',
  '@TableName("agent_conversations")',
  'public class AgentConversationPO {',
  '  private String id;',
  '}',
  '',
].join('\n');

const SPRING_DTO = [
  'package com.x.agent.dto;',
  '',
  'public class AgentChatRequest {',
  '  private String message;',
  '}',
  '',
].join('\n');

function scanJava(file: string, source: string): CodeUnit[] {
  return javaAdapter.scan(file, source, {
    projectId: 'backend',
    root: '/x',
    file,
    modulePaths: [],
  });
}

// ── FastAPI ──

const FASTAPI_ROUTER = [
  'from fastapi import APIRouter, Depends',
  '',
  'from context.collector.task.service import cancel_task, create_task',
  'from context.collector.api.dto import TaskBody',
  '',
  'router = APIRouter(prefix="/api/collect/tasks")',
  '',
  '',
  '@router.post("/{task_id}/cancel")',
  'async def cancel_collect_task(task_id: str = Depends(valid_task_id)):',
  '    ok = await cancel_task(task_id)',
  '    return {"ok": ok}',
  '',
  '',
  '@router.post("/{facet}/{name}")',
  'async def create_collect_task(facet: str, name: str, body: TaskBody):',
  '    return await create_task(facet, name, body)',
  '',
].join('\n');

const FASTAPI_SERVICE = [
  'from context.collector.core.registry import BY_NAME',
  'from common.redis_client import get_redis',
  '',
  '',
  'async def cancel_task(task_id: str) -> bool:',
  '    redis = get_redis()',
  '    return True',
  '',
  '',
  'async def create_task(facet: str, name: str, body) -> str:',
  '    return "task-1"',
  '',
].join('\n');

function scanPython(file: string, source: string): CodeUnit[] {
  return pythonAdapter.scan(file, source, {
    projectId: 'collector',
    root: '/x',
    file,
    modulePaths: [],
  });
}

// ════════════════════════════════════════════════════════════
// Spring —— 字段注入
// ════════════════════════════════════════════════════════════

describe('Spring —— 字段注入', () => {
  const units = [
    ...scanJava(
      'src/main/java/com/x/agent/controller/AgentChatController.java',
      SPRING_CONTROLLER,
    ),
    ...scanJava(
      'src/main/java/com/x/agent/service/AgentConversationServiceImpl.java',
      SPRING_SERVICE,
    ),
    ...scanJava(
      'src/main/java/com/x/agent/mapper/AgentConversationMapper.java',
      SPRING_MAPPER,
    ),
    ...scanJava(
      'src/main/java/com/x/agent/entity/AgentConversationPO.java',
      SPRING_PO,
    ),
    ...scanJava(
      'src/main/java/com/x/agent/dto/AgentChatRequest.java',
      SPRING_DTO,
    ),
  ];

  it('★ Controller 的字段注入被抽成引用', () => {
    const controller = units.find((u) => u.fqn.endsWith('AgentChatController'))!;
    const refs = controller.refs ?? [];
    expect(refs.some((r) => r.target.includes('AgentConversationService'))).toBe(true);
    // ★ 注入方式要写进 note —— 链路展开靠它区分强弱边
    expect(refs.some((r) => r.note === '字段注入')).toBe(true);
  });

  it('★ 角色分层正确', () => {
    const byName = (n: string) => units.find((u) => u.fqn.endsWith(n))!;
    expect(byName('AgentChatController').role.layer).toBe('entry');
    expect(byName('AgentConversationServiceImpl').role.layer).toBe('function');
    expect(byName('AgentConversationMapper').role.layer).toBe('foundation');
    // ★ v3：PO / DTO 是**数据结构** —— 不占层，只有 category
    expect(byName('AgentConversationPO').role.category).toBe('data');
    expect(byName('AgentConversationPO').role.layer).toBeUndefined();
    // ★ 契约类也不是 support —— 是数据结构（不占层）
    expect(byName('AgentChatRequest').role.category).toBe('data');
    expect(byName('AgentChatRequest').role.layer).toBeUndefined();
  });

  it('★ PO 的表名被抽出来', () => {
    const po = units.find((u) => u.fqn.endsWith('AgentConversationPO'))!;
    expect(po.tables?.[0]?.key).toBe('agent_conversations');
  });

  it('★ 链路：接口 → 业务 → 持久 → PO', () => {
    const links = buildCodeLinks(units, new Map(units.map((u) => [u.id, u])));
    const entries = buildEntries(units, { links });
    const chains = buildChains({ links, entries, units });

    const chat = chains.find((c) => c.path === '/api/agent/chat');
    expect(chat).toBeDefined();

    const layersOf = (layer: string) =>
      chat!.layers.filter((l) => l.layer === layer).map((l) => l.label);

    expect(layersOf('entry')).toContain('AgentChatController');
    expect(layersOf('function').join()).toContain('AgentConversationService');
    expect(layersOf('foundation').join()).toContain('AgentConversationMapper');

    // ★ v3：PO / DTO 都是「数据结构」—— 不占层，统一在 data 下
    expect(chat!.data?.map((e) => e.label)).toContain('AgentConversationPO');
    expect(chat!.data?.map((e) => e.label)).toContain('AgentChatRequest');
    // ★ 它们不出现在任何一层里
    expect(layersOf('data')).toHaveLength(0);
  });
});

// ════════════════════════════════════════════════════════════
// FastAPI —— Depends / 函数调用
// ════════════════════════════════════════════════════════════

describe('FastAPI —— Depends 依赖注入', () => {
  const units = [
    ...scanPython('src/context/collector/api/tasks.py', FASTAPI_ROUTER),
    ...scanPython('src/context/collector/task/service.py', FASTAPI_SERVICE),
  ];

  it('★ Depends(...) 的依赖被抽出来', () => {
    const router = units.find((u) => u.file.endsWith('tasks.py'))!;
    const refs = router.refs ?? [];
    expect(refs.some((r) => r.note === 'Depends注入')).toBe(true);
  });

  it('★ import 具体函数 + 实际调用 → 强依赖边', () => {
    const router = units.find((u) => u.file.endsWith('tasks.py'))!;
    const refs = router.refs ?? [];
    // service 模块因为 `cancel_task()` 被调用，note 应是「调用」而不是「import」
    const serviceRef = refs.find((r) => r.target.includes('task.service'));
    expect(serviceRef).toBeDefined();
    expect(serviceRef!.note).toBe('调用');
  });

  it('★ 多行 import 也能认出来', () => {
    const router = units.find((u) => u.file.endsWith('tasks.py'))!;
    const refs = router.refs ?? [];
    expect(refs.some((r) => r.target.includes('task.service'))).toBe(true);
    expect(refs.some((r) => r.target.includes('api.dto'))).toBe(true);
  });

  it('★ router 是接口层', () => {
    const router = units.find((u) => u.file.endsWith('tasks.py'))!;
    expect(router.role.layer).toBe('entry');
    expect(router.routes?.length).toBeGreaterThan(0);
  });

  it('★★ 角色分层 —— service 自己什么都不说，靠「零 IO / 编排者」定层', () => {
    // service.py 没有 Depends、没有 __tablename__、目录也不叫 services/
    const service = units.find((u) => u.file.endsWith('service.py'))!;

    // ★★★ v4：扫描阶段就能定层了 —— 不再依赖 graph 修正
    //
    //   它调了 `get_redis()` → **持有**缓存资源，但**不直接操作**它
    //   （没有 redis.set/get 这类命令）→ 判定为「编排者」→ 功能层
    //
    //   ★ 旧实现要等 applyRoleRefinement 才判出来（因为它只认 Depends）。
    //   新实现用资源判据，扫描阶段就有结论 —— 更快也更准。
    expect(service.role.layer).toBe('function');

    // ★ 资源画像要记录「持有什么」—— 供 UI 展示证据
    expect(service.resourceUse?.held).toBe('cache');
    expect(service.resourceUse?.direct).toBeUndefined();

    // ★ 即使没有 graph 修正，链路依然成立
    const links = buildCodeLinks(units, new Map(units.map((u) => [u.id, u])));
    applyRoleRefinement(units, links);
    expect(service.role.layer).toBe('function');
  });

  it('★ 链路：接口 → 业务层', () => {
    const links = buildCodeLinks(units, new Map(units.map((u) => [u.id, u])));
    applyRoleRefinement(units, links);
    const entries = buildEntries(units, { links });
    const chains = buildChains({ links, entries, units });

    const cancel = chains.find((c) => c.path?.includes('cancel'));
    expect(cancel).toBeDefined();
    const fn = cancel!.layers
      .filter((l) => l.layer === 'function')
      .map((l) => l.label);
    expect(fn.join()).toContain('service');
  });
});

// ════════════════════════════════════════════════════════════
// 弱边 —— import 装配点不该污染链路
// ════════════════════════════════════════════════════════════

describe('弱边 —— import 装配点', () => {
  it('★ import 装配点不会把所有 service 拉进每条链路', () => {
    // 装配点：import 了一堆 service
    const assembly = [
      'from context.collector.service.a import a_service',
      'from context.collector.service.b import b_service',
      'from context.collector.service.c import c_service',
      '',
      '',
      'def get_dep():',
      '    return a_service',
      '',
    ].join('\n');

    // router：只调用其中一个
    const router = [
      'from context.collector.api.dependencies import get_dep',
      'from context.collector.service.a import a_service',
      '',
      'router = APIRouter()',
      '',
      '',
      '@router.get("/x")',
      'async def handler():',
      '    return a_service()',
      '',
    ].join('\n');

    const units = [
      ...scanPython('src/api/router.py', router),
      ...scanPython('src/api/dependencies.py', assembly),
      ...scanPython('src/service/a.py', 'def a_service():\n    return 1\n'),
      ...scanPython('src/service/b.py', 'def b_service():\n    return 2\n'),
      ...scanPython('src/service/c.py', 'def c_service():\n    return 3\n'),
    ];

    const links = buildCodeLinks(units, new Map(units.map((u) => [u.id, u])));
    applyRoleRefinement(units, links);
    const entries = buildEntries(units, { links });
    const chains = buildChains({ links, entries, units });

    const chain = chains.find((c) => c.path === '/x');
    expect(chain).toBeDefined();
    const fn = chain!.layers
      .filter((l) => l.layer === 'function')
      .map((l) => l.label);
    // ★ 只应该有被真正调用的那个
    expect(fn.join()).toContain('a');
    expect(fn.join()).not.toContain('b_service');
    expect(fn.join()).not.toContain('c_service');
  });
});

// ════════════════════════════════════════════════════════════
// 角色修正规则
// ════════════════════════════════════════════════════════════

describe('角色修正 —— 看关系定层', () => {
  function unit(partial: Partial<CodeUnit> & Pick<CodeUnit, 'id' | 'file'>): CodeUnit {
    return {
      projectId: 'backend',
      stack: 'java',
      // ★ 默认「判不出」—— 等 refineRoles 用「谁调用我」定层
      role: unknownRole(),
      fqn: partial.id.split(':').pop() ?? partial.id,
      kind: 'support',
      belong: 'primary',
      ...partial,
    };
  }

  it('★ 被入口层调用 → 业务层', () => {
    const units = [
      unit({ id: 'b:java:Ctrl', file: 'Ctrl.java', role: role('entry') }),
      unit({ id: 'b:java:Svc', file: 'Svc.java' }),
    ];
    const links: Link[] = [
      { from: 'b:java:Ctrl', to: 'b:java:Svc', kind: 'code', note: '字段注入', confidence: 0.9 },
    ];
    applyRoleRefinement(units, links);
    expect(units[1]!.role.layer).toBe('function');
  });

  it('★ 被业务层调用且访问表 → 持久层', () => {
    const units = [
      unit({ id: 'b:java:Svc', file: 'Svc.java', role: role('function') }),
      unit({
        id: 'b:java:Repo',
        file: 'Repo.java',
        tables: [{ key: 't', belong: 'primary', via: 'orm' }],
      }),
    ];
    const links: Link[] = [
      { from: 'b:java:Svc', to: 'b:java:Repo', kind: 'code', note: '字段注入', confidence: 0.9 },
    ];
    applyRoleRefinement(units, links);
    expect(units[1]!.role.layer).toBe('foundation');
  });

  it('★ import 边不参与判定 —— 装配点不会把所有东西变成业务层', () => {
    const units = [
      unit({ id: 'b:java:Ctrl', file: 'Ctrl.java', role: role('entry') }),
      unit({ id: 'b:java:Thing', file: 'Thing.java' }),
    ];
    const links: Link[] = [
      { from: 'b:java:Ctrl', to: 'b:java:Thing', kind: 'code', note: 'import', confidence: 0.8 },
    ];
    applyRoleRefinement(units, links);
    expect(units[1]!.role.layer).toBe(undefined);
  });

  it('★ 形态已明确的单元不被修正', () => {
    const units = [
      unit({ id: 'b:java:Ctrl', file: 'Ctrl.java', role: role('entry') }),
      // ★ 工具类 —— 已判定的横切（supportKind='util'），不该被改判
      unit({ id: 'b:java:Util', file: 'Util.java', role: supportRole('util') }),
    ];
    const links: Link[] = [
      { from: 'b:java:Ctrl', to: 'b:java:Util', kind: 'code', note: '字段注入', confidence: 0.9 },
    ];
    applyRoleRefinement(units, links);
    // ★ 工具类被 Controller 引用，也还是 util —— 形态优先
    expect(units[1]!.role.supportKind).toBe('util');
    expect(units[1]!.role.layer).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════
// v5 回归 · 仓储层锁 + 「使用资源 ≠ 基础层」
// ═══════════════════════════════════════════════════════════════
//
// ★ 用户报告：「基础层有 service，功能层有 mapper」
//
// ★ 根因（两条规则都把「层」和「调用关系」绑死了）：
//
//   ① 规则 2「被功能层调用 + 自己没碰表 → 功能层」
//      ★ Java 的 Mapper 接口**没有 tables**
//        （表名在 PO 的 @Table 上，或在 Mapper XML 的 resultType 里）
//      → touchesTable 恒为 false → Mapper 被降级成功能层 ❌
//
//   ② 规则 0「直接操作了资源 → 基础层」
//      ★ `resourceUse.direct` 的语义是「文件里出现了资源命令」
//      → 一个 @Service 用 Redis 做缓存加速也会命中 → 被误判成基础层 ❌

describe('v5 回归 · Mapper 不该被降级成功能层', () => {
  function unit(partial: Partial<CodeUnit> & Pick<CodeUnit, 'id' | 'file'>): CodeUnit {
    return {
      projectId: 'backend',
      stack: 'java',
      role: unknownRole(),
      fqn: partial.id.split(':').pop() ?? partial.id,
      kind: 'support',
      belong: 'primary',
      ...partial,
    };
  }

  it('★ Mapper 被功能层调用（但自己没有 tables）→ 仍是基础层·存储', () => {
    const units = [
      unit({ id: 'b:java:OrderServiceImpl', file: 'OrderServiceImpl.java', role: role('function') }),
      // ★ Java Mapper 接口：没有 @Table → unit.tables 为空
      unit({ id: 'b:java:OrderMapper', file: 'OrderMapper.java', kind: 'repository' }),
    ];
    const links: Link[] = [
      {
        from: 'b:java:OrderServiceImpl',
        to: 'b:java:OrderMapper',
        kind: 'code',
        note: '字段注入',
        confidence: 0.9,
      },
    ];
    applyRoleRefinement(units, links);
    // ★ 之前是 function（被规则 2 降级），现在是 foundation
    expect(units[1]!.role.layer).toBe('foundation');
    expect(units[1]!.role.foundationKind).toBe('storage');
  });

  it('★ 禁止靠 *Dao 后缀猜存储层；需由存储契约/注解或存储命令事实决定', () => {
    const units = [
      unit({ id: 'b:java:OrderServiceImpl', file: 'OrderServiceImpl.java', role: role('function') }),
      unit({ id: 'b:java:StockDao', file: 'StockDao.java' }),
      unit({
        id: 'b:java:WeirdGateway',
        file: 'WeirdGateway.java',
        signals: { superTypes: ['BaseMapper'] },
      }),
    ];
    const links: Link[] = [
      {
        from: 'b:java:OrderServiceImpl',
        to: 'b:java:StockDao',
        kind: 'code',
        note: '字段注入',
        confidence: 0.9,
      },
      {
        from: 'b:java:OrderServiceImpl',
        to: 'b:java:WeirdGateway',
        kind: 'code',
        note: '字段注入',
        confidence: 0.9,
      },
    ];
    applyRoleRefinement(units, links);
    // 无契约无存储事实的空类即使叫 *Dao 也不凭名字归基础层
    expect(units[1]!.role.layer).not.toBe('foundation');
    // 继承 BaseMapper 存储契约即使不叫 Dao 也是基础层·存储
    expect(units[2]!.role.layer).toBe('foundation');
    expect(units[2]!.role.foundationKind).toBe('storage');
  });

  it('★ 用 Redis 做缓存加速的 Service → 仍是功能层', () => {
    const units = [
      unit({ id: 'b:java:Ctrl', file: 'Ctrl.java', role: role('entry') }),
      unit({
        id: 'b:java:AuthService',
        file: 'AuthService.java',
        // ★ 「文件里出现了 Redis 命令」—— 只是**使用**缓存，不是封装缓存
        resourceUse: { direct: 'cache', held: 'cache' },
      }),
    ];
    const links: Link[] = [
      { from: 'b:java:Ctrl', to: 'b:java:AuthService', kind: 'code', note: '字段注入', confidence: 0.9 },
    ];
    applyRoleRefinement(units, links);
    // ★ 之前是 foundation（规则 0 判 direct=cache），现在是 function
    expect(units[1]!.role.layer).toBe('function');
  });

  it('★ 专门封装 Redis 的客户端（依据操作命令结构而非类名）→ 基础层·缓存', () => {
    const units = [
      unit({ id: 'b:java:Ctrl', file: 'Ctrl.java', role: role('entry') }),
      unit({
        id: 'b:java:CacheHelper',
        file: 'CacheHelper.java',
        resourceUse: { direct: 'cache' },
        touches: { cache: true },
        methods: [
          { name: 'get', params: [] },
          { name: 'set', params: [] },
        ],
      }),
    ];
    const links: Link[] = [
      { from: 'b:java:Ctrl', to: 'b:java:CacheHelper', kind: 'code', note: '字段注入', confidence: 0.9 },
    ];
    applyRoleRefinement(units, links);
    expect(units[1]!.role.layer).toBe('foundation');
    expect(units[1]!.role.foundationKind).toBe('cache');
  });
});
