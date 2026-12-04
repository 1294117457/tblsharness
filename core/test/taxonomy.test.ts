import { describe, expect, it } from 'vitest';
import {
  classifyResourceCall,
  classifyResourceType,
  detectDirectResourceUsage,
  detectHeldResource,
} from '../src/kernel/taxonomy/resources.js';
import { detectIoImports } from '../src/kernel/taxonomy/architecture.js';
import { extractProviders, resolveDependsChains } from '../src/kernel/taxonomy/providers.js';
import { pythonAdapter } from '../src/kernel/scan/python.js';
import { vueAdapter } from '../src/kernel/scan/vue.js';
import { reactAdapter } from '../src/kernel/scan/react.js';
import { isCorrectable, role, foundationRole, type CodeUnit } from '../src/kernel/ir/index.js';
import type { ScanContext } from '../src/kernel/scan/adapter.js';

/**
 * ★★★ 分层判据测试 —— 「不靠命名，靠事实」。
 *
 * ══════════════════════════════════════════════════════════════
 * 本文件验证三条核心改动：
 *
 *   1. **纯逻辑归功能层** —— core 层零 IO → role('function')
 *   2. **资源操作定层**   —— 直接操作资源 → 基础层（不靠名字）
 *   3. **Depends 跨文件解析** —— provider 返回类型决定层
 *
 * ★ 每个用例都刻意用「反直觉命名」的文件/类，
 *   证明判定**与命名无关**。
 */

const ctx: ScanContext = {
  projectId: 'p',
  root: '/root',
  file: 'x.py',
  modulePaths: [],
};

/** 用 Python 适配器扫一个文件，返回唯一的单元。 */
function scanPython(file: string, source: string): CodeUnit {
  const units = pythonAdapter.scan(file, source, ctx);
  expect(units.length).toBe(1);
  return units[0]!;
}

// ════════════════════════════════════════════════════════════
// ① 资源类型库
// ════════════════════════════════════════════════════════════

describe('资源类型库 —— IO 类型 → 基础层细分', () => {
  it('外部框架类型应命中对应的细分', () => {
    expect(classifyResourceType('AsyncSession')).toBe('storage');
    expect(classifyResourceType('sqlalchemy.ext.asyncio.AsyncSession')).toBe('storage');
    expect(classifyResourceType('DataSource')).toBe('storage');
    expect(classifyResourceType('aioredis.Redis')).toBe('cache');
    expect(classifyResourceType('StringRedisTemplate')).toBe('cache');
    expect(classifyResourceType('KafkaProducer')).toBe('mq');
    expect(classifyResourceType('RestTemplate')).toBe('remote');
    expect(classifyResourceType('httpx.AsyncClient')).toBe('remote');
  });

  it('项目自己的类型不应命中任何细分', () => {
    expect(classifyResourceType('RefQueryService')).toBeUndefined();
    expect(classifyResourceType('AgentService')).toBeUndefined();
    expect(classifyResourceType('OrderDTO')).toBeUndefined();
  });

  it('工厂调用应命中对应的细分', () => {
    expect(classifyResourceCall('create_async_engine')).toBe('storage');
    expect(classifyResourceCall('aioredis.from_url')).toBe('cache');
    expect(classifyResourceCall('session_scope')).toBe('storage');
    expect(classifyResourceCall('requests.get')).toBe('remote');
  });
});

// ════════════════════════════════════════════════════════════
// ② 纯逻辑 → 功能层（用户决策 1）
// ════════════════════════════════════════════════════════════

describe('纯逻辑归功能层', () => {
  it('core 层的纯计算文件 → 功能层', () => {
    const unit = scanPython(
      'core/transform.py',
      `
import pandas as pd
from core.util import scale

def normalize(series, factor):
    """纯计算 —— 不碰任何 IO。"""
    return series * factor + scale
`,
    );
    expect(unit.role.layer).toBe('function');
  });

  it('core 层一旦 import 了 IO 库 → 不再是纯逻辑', () => {
    const unit = scanPython(
      'core/loader.py',
      `
from sqlalchemy import select
from context.collector.model import DailyBar

def load(session):
    return session.execute(select(DailyBar))
`,
    );
    // ★ 直接操作存储 → 基础层
    expect(unit.role.layer).toBe('foundation');
    expect(unit.role.foundationKind).toBe('storage');
  });

  it('指标计算模块（零 IO）→ 功能层，而不是数据体', () => {
    const unit = scanPython(
      'core/indicators/ma.py',
      `
import numpy as np

def ma(closes, window):
    return np.convolve(closes, np.ones(window) / window, mode='valid')
`,
    );
    expect(unit.role.category).not.toBe('data');
    expect(unit.role.layer).toBe('function');
  });
});

// ════════════════════════════════════════════════════════════
// ③ 资源操作定层 —— 不依赖命名（用户决策 2）
// ════════════════════════════════════════════════════════════

describe('资源操作定层 —— 与命名无关', () => {
  it('叫 Service 的文件，只要直接操作存储 → 基础层', () => {
    const unit = scanPython(
      'app/whatever.py',
      `
from sqlalchemy import select

class OrderService:
    def list(self, session):
        return session.execute(select(Order))
`,
    );
    expect(unit.role.layer).toBe('foundation');
    expect(unit.role.foundationKind).toBe('storage');
  });

  it('叫 Helper 的文件，只要直接操作缓存 → 基础层·缓存', () => {
    const unit = scanPython(
      'app/thing_helper.py',
      `
class MaterializeLock:
    def lock(self, redis):
        redis.set("lock", "1", ex=60)
`,
    );
    expect(unit.role.layer).toBe('foundation');
    expect(unit.role.foundationKind).toBe('cache');
  });

  it('只持有资源、自己不直接操作的编排者 → 功能层', () => {
    const unit = scanPython(
      'app/aggregator.py',
      `
class DataSourceImpl:
    def __init__(self, raw: AsyncSession):
        self.raw = raw

    def get(self, key):
        return self.repo.load(key)
`,
    );
    expect(unit.role.layer).toBe('function');
  });

  it('直接操作 MQ → 基础层·消息队列', () => {
    const unit = scanPython(
      'app/publisher.py',
      `
class EventPublisher:
    def publish(self, producer):
        producer.send("topic", b"payload")
`,
    );
    expect(unit.role.layer).toBe('foundation');
    expect(unit.role.foundationKind).toBe('mq');
  });
});

// ════════════════════════════════════════════════════════════
// ④ Provider 跨文件解析（用户决策 3）
// ════════════════════════════════════════════════════════════

describe('Provider 返回类型跨文件解析', () => {
  it('provider 返回外部资源类型 → 该单元是基础层', () => {
    const providers = extractProviders(
      `
async def get_redis_dep() -> aioredis.Redis:
    return aioredis.from_url(REDIS_URL)
`,
      'p:python:common.dependencies',
    );
    expect(providers.length).toBe(1);
    expect(providers[0]!.name).toBe('get_redis_dep');
    expect(providers[0]!.resourceKind).toBe('cache');
    expect(providers[0]!.returnsProjectType).toBeFalsy();
  });

  it('provider 返回项目内类型 → 标记为需继续追', () => {
    const providers = extractProviders(
      `
def get_ref_query_service() -> RefQueryService:
    return RefQueryService()
`,
      'p:python:context.materialize.api.dependencies',
    );
    expect(providers[0]!.resourceKind).toBeUndefined();
    expect(providers[0]!.returnsProjectType).toBe(true);
  });

  it('Depends 链：把 provider 的返回类型回填成一条依赖边', () => {
    const units: CodeUnit[] = [
      {
        id: 'p:python:api.router',
        projectId: 'p',
        stack: 'python',
        role: role('entry'),
        fqn: 'api.router',
        file: 'api/router.py',
        kind: 'router',
        belong: 'primary',
        refs: [{ target: 'get_redis_dep', kind: 'code', note: 'Depends注入' }],
      },
      {
        id: 'p:python:common.dependencies',
        projectId: 'p',
        stack: 'python',
        role: role('function'),
        fqn: 'common.dependencies',
        file: 'common/dependencies.py',
        kind: 'support',
        belong: 'primary',
        providers: [{ name: 'get_redis_dep', returnType: 'Redis', resourceKind: 'cache' }],
      },
    ];

    const index = new Map(units[1]!.providers!.map((p) => [p.name, { ...p, unitId: units[1]!.id }]));
    const resolved = resolveDependsChains(units, index);

    expect(resolved).toBe(1);
    expect(units[0]!.refs!.some((r) => r.target === 'Redis')).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════
// ⑤ 构造函数 / 会话作用域 / 资源获取 的引用抽取
// ════════════════════════════════════════════════════════════

describe('构造注入 / 会话作用域 / 资源获取', () => {
  it('构造函数参数类型应被抽成引用', () => {
    const unit = scanPython(
      'app/data_source.py',
      `
class DataSourceImpl:
    def __init__(self, *, raw: AsyncSession, quant: AsyncSession, cache: RedisClient):
        self.raw = raw
`,
    );
    const targets = (unit.refs ?? []).map((r) => r.target);
    expect(targets).toContain('AsyncSession');
    expect(targets).toContain('RedisClient');
  });

  it('async with session_scope() 应被识别', () => {
    const unit = scanPython(
      'app/worker.py',
      `
async def run():
    async with session_scope("raw") as session:
        await session.commit()
`,
    );
    const targets = (unit.refs ?? []).map((r) => r.target);
    expect(targets).toContain('session_scope');
  });

  it('基本类型不应被当成依赖', () => {
    const unit = scanPython(
      'app/thing.py',
      `
class Thing:
    def __init__(self, name: str, count: int = 0):
        self.name = name
`,
    );
    const targets = (unit.refs ?? []).map((r) => r.target);
    expect(targets).not.toContain('str');
    expect(targets).not.toContain('int');
  });
});

// ════════════════════════════════════════════════════════════
// ⑥ 名称判定可被纠正
// ════════════════════════════════════════════════════════════

describe('角色来源 —— 名称判定可被纠正', () => {
  it('语法级事实不可纠正', () => {
    expect(isCorrectable(role('entry', 'fact'))).toBe(false);
    expect(isCorrectable(foundationRole('storage', 'fact'))).toBe(false);
  });

  it('命名约定 / 目录约定可被纠正', () => {
    expect(isCorrectable(role('function', 'name'))).toBe(true);
    expect(isCorrectable(role('function', 'guess'))).toBe(true);
    expect(isCorrectable(role('function', 'graph'))).toBe(true);
  });

  it('已判定的横切（util/config）不可纠正', () => {
    expect(
      isCorrectable({ category: 'support', supportKind: 'util', roleSource: 'name' }),
    ).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════
// ⑦ 前端：路由靠语法，api 靠资源调用
// ════════════════════════════════════════════════════════════

describe('前端分层 —— 靠语法而非文件名', () => {
  it('真的解析出 route 定义 → 入口层', () => {
    const units = vueAdapter.scan(
      'src/app/navigation.ts',
      `
export const routes = [
  { path: '/agent', component: () => import('@/features/agent/ListView.vue') },
];
`,
      ctx,
    );
    expect(units[0]!.role.layer).toBe('entry');
  });

  it('只发 HTTP 调用 → 基础层·远程（不要求文件名叫 api.ts）', () => {
    const units = vueAdapter.scan(
      'src/features/agent/endpoints/pool.ts',
      `
import http from '@/shared/api/client';

export const listPools = () => http.get('/agent/pools');
`,
      ctx,
    );
    expect(units[0]!.role.layer).toBe('foundation');
    expect(units[0]!.role.foundationKind).toBe('remote');
  });

  it('页面组件 → 功能层（与后端 Service 对齐）', () => {
    const units = vueAdapter.scan(
      'src/features/agent/ListView.vue',
      `
<template><div>list</div></template>
<script setup lang="ts">
import { listPools } from './endpoints/pool';
</script>
`,
      ctx,
    );
    expect(units[0]!.role.layer).toBe('function');
  });

  it('React 页面 → 功能层', () => {
    const units = reactAdapter.scan(
      'src/pages/Home.tsx',
      `
export default function Home() {
  return <div>home</div>;
}
`,
      ctx,
    );
    expect(units[0]!.role.layer).toBe('function');
  });

  it('★ Next.js 路由处理器（导出 GET/POST）→ 入口层', () => {
    const units = reactAdapter.scan(
      'app/api/notes/route.ts',
      `
import { desc } from "drizzle-orm";

export async function GET() {
  const db = getDb();
  return Response.json(await db.select().from(notes));
}

export const POST = async (req: Request) => {
  return Response.json({ ok: true });
};
`,
      ctx,
    );
    expect(units[0]!.role.layer).toBe('entry');
    expect(units[0]!.routes?.map((r) => r.method)).toEqual(['GET', 'POST']);
    expect(units[0]!.routes?.[0]?.path).toBe('/api/notes');
  });

  it('★ Next.js 动态路由段 → 路径参数', () => {
    const units = reactAdapter.scan(
      'app/api/users/[id]/route.ts',
      `
export async function GET() {
  return Response.json({});
}
`,
      ctx,
    );
    expect(units[0]!.routes?.[0]?.path).toBe('/api/users/:id');
  });

  it('★ Vue 适配器不应抢走 Next.js 的文件', () => {
    // ★ 踩过的坑：Vue 的 matches 覆盖所有 .ts → React 文件被 Vue 抢走
    expect(vueAdapter.matches('app/api/notes/route.ts')).toBe(false);
    expect(vueAdapter.matches('app/about/page.tsx')).toBe(false);
    // ★ 普通 Vue 的 .ts 仍归 Vue
    expect(vueAdapter.matches('src/shared/api/client.ts')).toBe(true);
    expect(vueAdapter.matches('src/App.vue')).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════
// ⑧ 架构约束：core 层零 IO
// ════════════════════════════════════════════════════════════

describe('架构约束 —— IO 依赖检测', () => {
  it('应检出 sqlalchemy / redis 等 IO 库', () => {
    const imports = detectIoImports(
      `
from sqlalchemy import select
from redis.asyncio import Redis
import pandas as pd
`,
      'python',
    );
    expect(imports).toContain('sqlalchemy');
    expect(imports).toContain('redis');
    // ★ pandas 是纯计算库 —— 不算 IO
    expect(imports).not.toContain('pandas');
  });

  it('纯计算模块不应检出任何 IO 库', () => {
    const imports = detectIoImports(
      `
import numpy as np
from core.util import scale
`,
      'python',
    );
    expect(imports).toHaveLength(0);
  });
});

// ════════════════════════════════════════════════════════════
// ⑨ 资源使用画像
// ════════════════════════════════════════════════════════════

describe('资源使用画像 —— 直接 vs 持有', () => {
  it('应区分「直接操作」与「只持有」', () => {
    const direct = detectDirectResourceUsage('session.execute(select(Foo))');
    expect(direct).toBe('storage');

    const held = detectHeldResource('def __init__(self, raw: AsyncSession): ...');
    expect(held).toBe('storage');
    // ★ 只持有不算直接操作
    expect(detectDirectResourceUsage('def __init__(self, raw: AsyncSession): ...')).toBeUndefined();
  });

  it('★ 通用方法名不应被误判成 Redis 命令', () => {
    // ★ 真实踩坑：logger.py 里的 scope.get() / headers.get() 被判成「持有缓存」
    const src = `
def get_request_id():
    return _request_id.get()

def handle(message):
    headers = message.get("headers")
    return scope.get("x")
`;
    expect(detectHeldResource(src)).toBeUndefined();
    expect(detectDirectResourceUsage(src)).toBeUndefined();
  });

  it('★ 创建资源客户端 = 直接操作（客户端工厂本身就是基础设施）', () => {
    const src = `
def _build_client() -> aioredis.Redis:
    return aioredis.from_url(settings.REDIS_URL)
`;
    expect(detectDirectResourceUsage(src)).toBe('cache');
  });

  it('★ 创建 DB 引擎 = 直接操作存储', () => {
    const src = `
engine = create_async_engine(DATABASE_URL)
`;
    expect(detectDirectResourceUsage(src)).toBe('storage');
  });

  it('★ HTTP 库与缓存库要靠模块前缀消歧', () => {
    expect(classifyResourceCall('requests.get')).toBe('remote');
    expect(classifyResourceCall('redis.get')).toBe('cache');
    expect(classifyResourceCall('httpx.AsyncClient')).toBe('remote');
  });
});

// ════════════════════════════════════════════════════════════
// ⑩ v5 回归：分层不能被「谁调用我」带偏
// ════════════════════════════════════════════════════════════
//
// ★ 真实踩坑（用户报告）：
//   「基础层有 service，功能层有 mapper」
//
//   根因是两条规则把「层」和「调用关系」绑死了：
//     · 规则 2「被功能层调用且自己没碰表 → 功能层」
//       → Java Mapper 接口没有 @Table，表名在 PO / XML 上 → 恒为 false
//       → Mapper 被降级成功能层
//     · 规则 0「直接操作了资源 → 基础层」
//       → `resourceUse.direct` 的语义是「文件里出现了资源命令」
//       → 一个 @Service 用 Redis 做缓存加速也会命中 → 被误判成基础层
//
// ★ 这组用例把这三条都钉死。

describe('v5 回归 · 仓储层锁（不再被调用者层级改写）', () => {
  it('★ 仓储包里的文件（自己不写 SQL）→ 基础层·存储', () => {
    // ★ 真实代码（collector/capital_repo.py 的形态）：
    //   repo 层铁律 —— session 由 service 传入、不 commit、不开 session
    //   → 全文没有 select() → 之前被「纯逻辑 → 功能层」判错
    const unit = scanPython(
      'src/context/collector/repo/repository/capital_repo.py',
      `
from sqlalchemy.ext.asyncio import AsyncSession
from context.collector.repo.base import replace_rows_for_date


class CapitalRepository:
    """★ 资金面仓储。"""

    @staticmethod
    async def replace_block_trade(session: AsyncSession, trade_date, rows: list[dict]) -> int:
        return await replace_rows_for_date(
            session, CapBlockTradeDB, rows, "trade_date", trade_date,
            conflict_cols=["trade_date", "symbol", "price", "volume"],
        )
`,
    );
    expect(unit.role.layer).toBe('foundation');
    expect(unit.role.foundationKind).toBe('storage');
  });

  it('★ 仓储包的 __init__.py → 基础层·存储', () => {
    const unit = scanPython(
      'src/context/collector/repo/repository/__init__.py',
      `
from context.collector.repo.repository.capital_repo import CapitalRepository

__all__ = ["CapitalRepository"]
`,
    );
    expect(unit.role.layer).toBe('foundation');
  });

  it('★ service 里内嵌的 Repository 类不该把整个 service 拖进基础层', () => {
    // ★ 真实踩坑（collector/adj_factor_service.py）：
    //   文件里 class AdjFactorService: 里面又 class AdjFactorRepository:
    //   → 「文件里有 Repository 类」判据太宽 → 整个 service 被误判
    const unit = scanPython(
      'src/context/collector/service/tech/adj_factor_service.py',
      `
from context.collector.repo.repository.tech_repo import TechRepository


class AdjFactorService:
    """★ 复权因子 service（增量采集）。"""

    class AdjFactorRepository:
        """★ 内嵌仓储。"""

        pass

    async def collect(self, trade_date):
        rows = await self.fetcher.fetch(trade_date)
        return await self._save(rows)
`,
    );
    // ★ 主符号是 Service → 功能层
    expect(unit.role.layer).toBe('function');
  });

  it('★ 业务基类名里的 "Base" 不该被当成 ORM 实体', () => {
    // ★ 真实踩坑：class FinBalancesheetService(FinStatementServiceBase)
    //   → 基类名含 "Base" → 误判成 po（数据结构）→ data 层
    const unit = scanPython(
      'src/context/collector/service/fundamental/fin_balancesheet_service.py',
      `
class FinBalancesheetService(FinStatementServiceBase):
    MODEL = FinBalancesheetDB

    async def collect(self, trade_date):
        rows = await self.fetcher.fetch(trade_date)
        return await self._save(rows)
`,
    );
    expect(unit.role.category).not.toBe('data');
    expect(unit.role.layer).toBe('function');
  });
});

describe('v5 回归 · 「使用资源」≠「就是基础层」', () => {
  it('★ 拿 Redis 当状态存储的编排服务 → 功能层', () => {
    // ★ 真实代码（collector/task/service.py 的形态）：
    //   「任务对外 API」—— 建任务 / 查任务 / 中断任务 / 对账
    //   用 Redis 当状态存储 → 之前被误判成基础层·缓存
    const unit = scanPython(
      'src/context/collector/task/service.py',
      `
from common.redis_client import get_redis


async def cancel_task(task_id: str) -> bool:
    """请求中断任务。"""
    redis = await get_redis()
    state = await get_task_state(task_id)
    if not state:
        return False
    cur_status = str(state.get("status") or "")
    if cur_status not in ("pending", "running"):
        return False
    await redis.set(CANCEL_KEY_PREFIX + task_id, "1", ex=CANCEL_TTL_SECONDS)
    log_repo.audit(task_id, "cancel_requested")
    return True
`,
    );
    expect(unit.role.layer).toBe('function');
  });

  it('★ 专门封装 Redis 的锁 → 基础层·缓存', () => {
    // ★ 与上一条对照：整个单元就是在操作 Redis → 基础层
    const unit = scanPython(
      'src/context/materialize/service/materialize_lock.py',
      `
class MaterializeLock:
    def lock(self, redis):
        redis.set("lock", "1", ex=60)

    def unlock(self, redis):
        redis.delete("lock")
`,
    );
    expect(unit.role.layer).toBe('foundation');
    expect(unit.role.foundationKind).toBe('cache');
  });
});
