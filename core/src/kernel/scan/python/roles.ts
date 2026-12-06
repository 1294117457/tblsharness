import type { CodeUnit, ResourceUse, Role } from '../../ir/index.js';
import { foundationRole, role, unknownRole } from '../../ir/index.js';
import { detectDirectResourceUsage } from '../../taxonomy/resources.js';
import { detectIoImports } from '../../taxonomy/architecture.js';
import { declaresTablename } from './extract.js';

/**
 * ★★★ Python 语义角色判定。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判定规则的**顺序就是优先级** —— 这是这个文件最重要的性质。
 *
 *   「架构契约（仓储）优先于「直接操作资源」优先于「纯逻辑」……
 *   每换一次顺序，误判面就变一次。
 *   所以它们**必须在一个文件里按顺序排开**，不能散落各处。
 */

export function extractPythonSymbol(source: string): string | undefined {
  const classes = [...source.matchAll(/^class\s+(\w+)\s*[(:]/gm)].map((m) => m[1]!);
  if (!classes.length) return undefined;
  return (
    classes.find((c) => /Service$/.test(c)) ??
    classes.find((c) => /(Repository|Repo|Mapper|Client)$/.test(c)) ??
    classes[0]
  );
}

export function roleOfPython(
  source: string,
  file: string,
  kind: CodeUnit['kind'],
  resourceUse: ResourceUse,
): Role {
  // 1) 路由 → 入口层（★★ 语法级事实 —— 装饰器）
  if (kind === 'router') return role('entry', 'fact');

  // 1.5) ★ 契约类 —— Pydantic 模型（BaseModel）是接口的入参/出参契约
  //      数据结构不占层（★ 语法级事实 —— 继承 BaseModel）
  if (kind === 'request' || kind === 'dto' || kind === 'response') return role('data', 'fact');

  // 1.8) ★★★ 架构契约 —— 仓储类永远是基础层
  //
  //   ★ 为什么这条必须排在规则 2 / 4 之前：
  //
  //     Python 的仓储层有个特点 —— **自己不写 SQL**。
  //     repo 层铁律（见 capital_repo.py 头部注释）：
  //       ① 第一个参数是 session: AsyncSession（由 service 传入）
  //       ② 不 commit（事务边界在 service 层）
  //       ③ 不开 session（本层不碰连接）
  //
  //     于是仓储方法通常**委托**给 base 里的公共函数：
  //       return await replace_rows_for_date(session, CapBlockTradeDB, rows, ...)
  //
  //     → 全文没有 select() → `resourceUse.direct` 为空
  //     → 也没有 IO import → `isPureLogic` 判真 → **规则 4 判成功能层** ❌
  //
  //   实证：capital_repo / news_repo / sector_repo / fundamental_repo
  //        以及所有 repo 包的 __init__.py 全部落到功能层。
  //
  //   ★ 判据（路径 + 类名，任一命中）：
  //     /repo/ 或 /repository/ 目录，或文件名 _repo.py
  //     类名以 Repository 结尾
  //
  //   ★ 标记为 'fact' —— 架构契约是**约定**，不该被调用者层级改写。
  if (isPythonRepositoryContract(source, file)) {
    return foundationRole('storage', 'fact');
  }

  // 2) ★★★ 直接操作资源 → 基础层（最硬的判据，不依赖命名）
  //     ★ 语法级事实 —— select() / redis.set() 这类命令不可能误判
  //
  //   ★★★ v5 修正：**「使用资源」≠「就是基础层」 ★★★
  //
  //   `resourceUse.direct` 的语义是「本单元出现了资源命令」，
  //   它**不等于**「资源就是本单元的职责」。
  //
  //     RedisScheduleLock.redis.set(...)     → 封装 → 基础层·缓存 ✅
  //     task/service.py 里的 redis.set(...)   → 使用 → 功能层 ✅
  //
  //   实证（collector）：task/service.py 是「任务对外 API」——
  //     建任务 / 查任务 / 中断任务 / 对账，纯编排。
  //     但它用 Redis 当状态存储（redis.hgetall / set / pipeline），
  //     于是被判成基础层·缓存 ❌
  //
  //   ★ 正确区分：
  //     封装资源 → 基础层    RedisClient / RedisLock / GenericRepo
  //     使用资源 → 保持原判  TaskService（拿 Redis 当状态存储）
  if (resourceUse.direct && isResourceEncapsulator(source, file)) {
    return foundationRole(resourceUse.direct, 'fact');
  }

  // 2.5) ★★★ 「用了资源但不是资源封装者」→ 功能层 ★★★
  //
  //   ★ 这是 v5 补上的**缺口**：
  //     有 resourceUse.direct（文件里出现了资源命令），
  //     但它**不是**资源封装者（只是在拿资源当状态存储/后端用）。
  //
  //   实证（collector/task/service.py）：
  //     async def cancel_task(task_id):
  //         redis = await get_redis()
  //         ...
  //         await redis.set(CANCEL_KEY_PREFIX + task_id, "1", ex=CANCEL_TTL_SECONDS)
  //         log_repo.audit(task_id, "cancel_requested")
  //
  //     ★ 它有 direct=cache，但：
  //       · 资源命令不占方法体主导（只是状态存储的一步）
  //       · 它的职责是「任务编排」——建/查/中断/对账
  //     → 功能层 ✅
  //
  //   ★ 之前为什么落到「待定」：
  //     规则 2 不成立（不是封装者）→ 规则 4 也不成立
  //     （isPureLogic 看到 direct 就说「不是纯逻辑」）
  //     → 一路掉到兜底 unknownRole() → 等 refineRoles 定层
  //     而 refineRoles 只在「有调用者」时才定层，没调用者就一直待定。
  if (resourceUse.direct) {
    return role('function', 'graph');
  }

  // 3) 数据结构（实体）★ 语法级事实 —— __tablename__
  //
  // ★★★ v23：**必须是「声明」**，不能只是「提到」 ★★★
  //
  //   ★ 问题（用户原话）：
  //     `__tablename__` 这个词出现在两种完全不同的位置：
  //
  //       ① **声明** —— `__tablename__ = "stock"`     → 它是数据体 ✅
  //       ② **读取** —— `tname = model.__tablename__` → 它只是在读别人的表名 ❌
  //       ③ **注释** —— 「`model.__tablename__` 应与 … 保持一致」 → 更不是 ❌
  //
  //   ★ 老判据 `/__tablename__/.test(source)` 把三种都算上了 ——
  //     于是 `tools/check_sources.py`（一个检查脚本）
  //     和 `common/health_spec.py`（一个文档模块）都被判成数据体 ❌
  //
  //   ★ 正确判据：**赋值形态** ——
  //     `__tablename__` 出现在**赋值左侧**，且**不在注释/字符串里**。
  if (kind === 'po') return role('data', 'fact');
  if (declaresTablename(source)) return role('data', 'fact');

  // 4) ★★★ 纯逻辑 / core 层 → 功能层
  //    「零 IO」是纯计算单元的**定义特征** —— 判据是「不碰任何资源」。
  //    ★ 这是「事实型否定」—— 可靠度接近 fact，但保留 graph 标记
  //      （万一它其实是个工具类，后面还能纠正）
  if (isPureLogic(source)) return role('function', 'graph');

  // 4.5) ★★★ 只持有资源、自己不直接操作 → 功能层（编排者）
  //
  //     ★★★ 这是「直接 vs 持有」的关键分叉 ★★★
  //
  //       class DataSourceImpl:
  //           def __init__(self, raw: AsyncSession):   ← 持有存储
  //               ...
  //           def get(self, key):
  //               return self.repo.load(key)           ← 不自己 select
  //
  //     它**不是**基础层（它不实现资源访问），它是**编排者** → 功能层。
  //
  //     ★ 判据：`resourceUse.held` 存在但 `resourceUse.direct` 不存在
  //       —— 语义上就是「拿着资源用，但不碰资源本身」。
  if (resourceUse.held && !resourceUse.direct) {
    return role('function', 'graph');
  }

  // 5) ★ 有依赖注入 → 功能层
  //    这是 FastAPI 的核心信号：它被别人 Depends 着。
  //    ★ 但 Depends 只能定位到「provider 函数」，不能定位到层 ——
  //      所以标记为 graph（可被 provider 的返回类型纠正）。
  if (/=\s*Depends\s*\(|:\s*\w+\s*=\s*Depends\s*\(/m.test(source)) {
    return role('function', 'graph');
  }

  // 6) 目录约定兜底（★ 最后手段 —— 命名不可靠，只在这里用）
  //    ★ 标记为 guess → refineRoles 可以纠正它
  if (/\/repo[s]?\//.test(file) || /_repo\.py$/.test(file)) {
    return foundationRole('storage', 'guess');
  }
  if (/\/persistence\//.test(file)) return foundationRole('storage', 'guess');
  if (/\/service[s]?\//.test(file) || /_service\.py$/.test(file)) return role('function', 'guess');
  if (/\/client[s]?\//.test(file) || /_client\.py$/.test(file)) {
    return foundationRole('remote', 'guess');
  }
  if (/\/model[s]?\//.test(file) || /\/schema[s]?\//.test(file)) return role('data', 'guess');

  // 7) ★ provider 函数（`def get_xxx() -> XxxService`）—— 依赖的中转站
  //    ★ 标记为 graph —— provider 的返回类型可以纠正它
  if (/^def\s+get_\w+\s*\(/m.test(source)) return role('function', 'graph');

  // ★ 兜底 —— 判不出，等 refineRoles 用「谁调用我」定层
  return unknownRole();
}

/**
 * ★★★ 判定「纯逻辑单元」—— **零 IO**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么这是可靠判据
 * ══════════════════════════════════════════════════════════════
 *
 * 很多项目都有明确的架构铁律：
 *
 *   Python  quantor:  `core/` 层**不 import sqlalchemy**（注释里反复强调）
 *   Java    常见的 clean architecture: domain 层不依赖 infra
 *
 * ★ 「零 IO」是**可静态验证的事实** ——
 *   只需要检查「有没有 import IO 库 / 有没有资源命令」，
 *   而不是「这个文件叫不叫 core」。
 *
 * ★ 零 IO 的单元 = 纯计算 / 纯数据变换 → 按用户决策归**功能层**。
 */
export function isPureLogic(source: string): boolean {
  // 有任何资源命令 → 不是纯逻辑
  if (detectDirectResourceUsage(source)) return false;

  // import 了 IO 库 → 不是纯逻辑
  // ★ 用统一的 IO 库清单（taxonomy/architecture.ts）——
  //   避免这里和架构检测各写一套，导致判定不一致。
  if (detectIoImports(source, 'python').length) return false;

  // ★ 注：「持有资源类型注解」不在这里排除 ——
  //   「持有但不操作」= 编排者 = 功能层，由 roleOfPython 的 4.5 规则单独处理。
  //   如果这里排除，纯逻辑判定就会把编排者误判成「待定」。

  return true;
}

/**
 * ★★★ 这个 Python 单元是不是「仓储契约」—— 它的职责就是访问存储。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 *   Python 的 repo 层遵守「**自己不写 SQL**」的铁律：
 *     ① session 由 service 层传入
 *     ② 不 commit（事务边界在 service）
 *     ③ 不开 session（本层不碰连接）
 *
 *   所以仓储方法通常**委托**给 base 里的公共函数：
 *
 *     async def replace_block_trade(session, trade_date, rows):
 *         return await replace_rows_for_date(
 *             session, CapBlockTradeDB, rows, "trade_date", trade_date, ...
 *         )
 *
 *   → 全文**没有** select() / execute() → `resourceUse.direct` 为空
 *   → 也没有 IO import → `isPureLogic` 判真
 *   → 于是被「纯逻辑 → 功能层」规则判成**功能层** ❌
 *
 *   但它明明是仓储 —— 路径写着 /repo/，类名写着 CapitalRepository，
 *   文件头还写着「★ 资金面仓储」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（路径 + 类名，任一命中）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 路径在仓储目录：/repo/ /repos/ /repository/ /persistence/
 *      或文件名以 _repo.py 结尾
 *   ② 这个文件**自己**就是仓储类（主符号是 *Repository）
 *
 *   ★ __init__.py 也要算 —— 它在 /repo/ 目录下，
 *     是仓储包的入口，同样属于基础层。
 *
 *   ★★ ② 必须看「**主符号**」，不能只看「文件里有没有 Repository 类」 ★★
 *
 *     实证（collector）：adj_factor_service.py 里
 *       class AdjFactorService(...):
 *           class AdjFactorRepository:      ← 内嵌了一个仓储类
 *               ...
 *
 *     它是**采集服务**（功能层），只是内部定义了个仓储类。
 *     若用「文件里有 Repository 类」判 → 整个 service 被误判成基础层 ❌
 *
 *     ★ 正确做法：看这个文件的**主符号**是不是仓储 ——
 *       extractPythonSymbol() 的优先级是：*Service > *Repository > 第一个 class
 *       → adj_factor_service.py 的主符号是 AdjFactorService → 不是仓储 ✅
 */
export function isPythonRepositoryContract(source: string, file: string): boolean {
  // ── ① 路径判据 ──
  const norm = file.replace(/\\/g, '/');
  const inRepoDir =
    /\/repos?\//.test(norm) ||
    /\/repositories\//.test(norm) ||
    /\/persistence\//.test(norm) ||
    /_repo\.py$/.test(norm);
  if (inRepoDir) return true;

  // ── ② 主符号判据 ──
  //   ★ 看这个文件的**主符号**是不是仓储，而不是「文件里有没有仓储类」。
  //   extractPythonSymbol 的优先级：*Service > *Repository > 第一个 class
  //   → adj_factor_service.py 的主符号是 AdjFactorService → 不是仓储 ✅
  const symbol = extractPythonSymbol(source);
  if (symbol && /(Repository|Repo)$/.test(symbol)) return true;

  return false;
}

/**
 * ★★★ 这个 Python 单元是不是「资源封装者」—— 资源**就是**它的职责。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 关键区分
 * ══════════════════════════════════════════════════════════════
 *
 *   `resourceUse.direct` 只说明「本单元出现了资源命令」，
 *   **不等于**「资源是本单元的职责」。
 *
 *     common/redis_client.py            → 封装 → 基础层·缓存 ✅
 *       def _build_client() -> aioredis.Redis:
 *           return aioredis.from_url(...)
 *
 *     collector/task/service.py         → 使用 → 功能层 ✅
 *       await redis.hgetall(TASK_KEY_PREFIX + task_id)   ← 拿 Redis 当状态存储
 *
 *   后者本质是**任务编排**，Redis 只是它的存储后端。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（三条，任一命中）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 路径/文件名像资源封装器
 *        /client/ /clients/ 目录，redis_client.py / db_client.py
 *        *_lock.py / *_repo.py / base.py（仓储基础设施）
 *
 *   ② 类名像资源封装器
 *        MaterializeLock / RedisClient / CacheClient / DbLock ...
 *        —— 「这个类存在的意义就是管这个资源」
 *
 *   ③ 方法在**资源接收者**上下命令
 *        def lock(self, redis): redis.set(...)      ← redis 是资源
 *        def list(self, session): session.execute(select(...))  ← session 是资源
 *        —— 方法名叫什么不重要，**它对资源下了命令**才重要
 *
 *   ★ ③ 是最可靠的判据 —— 它看的是「资源命令的接收者是谁」，
 *     而不是「方法名像不像资源命令」。
 *
 *   实证：
 *     MaterializeLock.lock(self, redis)      → redis.set(...)     → ③ 命中 → 基础层 ✅
 *     task/service.py.cancel_task(...)       → redis.set(...)     → ③ 不命中（redis 是局部变量）
 *                                                      → 功能层 ✅
 */

export function isResourceEncapsulator(source: string, file: string): boolean {
  const norm = file.replace(/\\/g, '/');
  const name = norm.split('/').pop() ?? norm;

  // ── ① 路径 / 文件名判据 ──
  if (
    /\/clients?\//.test(norm) ||
    /_client\.py$/.test(name) ||
    /_lock\.py$/.test(name) ||
    /_repo\.py$/.test(name) ||
    /\/repo\/base\.py$/.test(norm) ||
    /redis_client\.py$/.test(name)
  ) {
    return true;
  }

  // ── ② 类名判据 ──
  //   ★ 用「主符号」而不是「文件里随便哪个类」——
  //     否则 service 里内嵌一个 Lock 类就会被误判。
  const symbol = extractPythonSymbol(source);
  if (symbol && /(Lock|Client|Gateway|Adapter)$/.test(symbol)) {
    return true;
  }

  // ── ④ 主符号是仓储类 ──
  if (symbol && /(Repo|Repository)$/.test(symbol)) {
    return true;
  }

  // ── ③ 资源接收者判据 ──
  //   ★★ 核心判据：命令的**接收者**是不是资源对象 ★★
  //
  //   形如 `<资源变量>.<命令>(` —— 资源变量来自：
  //     · 方法参数（self.redis / redis / session / conn）
  //     · 局部变量（redis = await get_redis()）
  //
  //   ★ 关键：必须是**资源类型**的接收者，
  //     任意对象的 `.get()` / `.set()` 不算。
  //   ★★ 并且：**资源操作要在本单元里占主导** ★★
  //     —— 不是「这个文件碰过资源」，而是「这个文件的**主要工作**就是操作资源」。
  return hasResourceReceiverCommand(source);
}

/**
 * ★ 这个单元里有没有「对资源接收者下命令」，**且资源操作占主导**。
 *
 *   形如：`<recv>.<cmd>(`  其中 `<recv>` 是资源类型的变量。
 *
 * ★ 资源接收者的名字特征：
 *   redis / cache / client / conn / session / db / kafka / producer / consumer
 *   / rds / s3 / bucket / store / repo / sql / raw / engine / pool
 *
 * ★ 资源命令：
 *   get / set / delete / hget / hset / execute / send / publish ...
 *
 * ★★★ 为什么不能只看「方法名」 ★★★
 *
 *   `MaterializeLock.lock(self, redis): redis.set(...)`
 *     → 方法名 `lock` 不像资源命令，但**它就是在操作 Redis** ✅
 *
 *   `OrderService.list(self, session): session.execute(select(...))`
 *     → 方法名 `list` 不像资源命令，但它**直接在查库** ✅
 *     （这个是真正的存储封装 —— 它自己下 SQL，不是委托给 repo）
 *
 * ★★★ 「占主导」怎么算 ★★★
 *
 *   把源码按「函数」切开，看**每个函数体里**资源命令占多少。
 *   只有「资源命令主导」的函数，才算这个单元在操作资源。
 *
 *   MaterializeLock:
 *     def lock(self, redis): redis.set(...)      ← 100% 资源 → 主导 ✅
 *
 *   task/service.py:
 *     def get_task_state(...): redis = await get_redis(); ...
 *                                            ← 1 个资源命令，但函数体还有别的逻辑
 *     def cancel_task(...):  ... 很多编排逻辑 ...  redis.set(...)
 *                                            ← 资源命令只占一小部分
 *     → 整体不主导 → 功能层 ✅
 */
export function hasResourceReceiverCommand(source: string): boolean {
  const RESOURCE_RECV =
    /\b(redis|cache|client|conn|connection|session|db|database|kafka|producer|consumer|rds|bucket|store|repo|sql|raw|engine|pool)\b/i;
  // ★★★ 命令名要**不带点**地匹配 ★★★
  //   countResourceCommands 传进来的是命令名本身（'set' / 'execute'），
  //   如果正则里要求前面有 '.'，就永远匹配不上。
  const RESOURCE_CMD =
    /^(get|set|setnx|setex|delete|del|exists|expire|ttl|mget|hget|hset|hgetall|sadd|srem|zadd|zrange|incr|decr|pipeline|eval|execute|executemany|select|insert|update|send|send_async|publish|produce|ack|nack|consume|subscribe|commit_async|commit|rollback|begin|query|fetch|save|put)$/i;

  // ── 按函数切开 ──
  //   顶层 def / async def 之间的内容 = 一个函数体
  const fnRe = /(?:^|\n)[ \t]*(?:async\s+)?def\s+(\w+)\s*\([^)]*\)[^:\n]*:\n/g;
  const starts: { name: string; at: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(source))) starts.push({ name: m[1]!, at: m.index + m[0].length });

  if (!starts.length) {
    //   没有函数 —— 退化成「全文至少有 1 处」
    return countResourceCommands(source, RESOURCE_RECV, RESOURCE_CMD) >= 1;
  }

  // ── 逐个函数判断 ──
  let dominant = 0;
  let withResource = 0;
  for (let i = 0; i < starts.length; i++) {
    const bodyStart = starts[i]!.at;
    const bodyEnd = i + 1 < starts.length ? starts[i + 1]!.at : source.length;
    const body = source.slice(bodyStart, bodyEnd);

    const cmds = countResourceCommands(body, RESOURCE_RECV, RESOURCE_CMD);
    if (!cmds) continue;

    //   函数体的「语句数」≈ 行数（非空非注释非文档串）
    const lines = body
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('#'))
      .length;
    if (!lines) continue;

    withResource++;
    //   ★ 资源命令占这个函数体的一半以上 → 这个函数就是在操作资源
    if (cmds / lines >= 0.34) dominant++;
  }

  if (!withResource) return false;
  //   ★ 门槛：含资源命令的函数里，过半是资源主导 → 整个单元主导
  return dominant / withResource >= 0.5;
}

/** 数一个片段里有几处「对资源接收者下命令」。 */
export function countResourceCommands(fragment: string, recvRe: RegExp, cmdRe: RegExp): number {
  const re = /(\w+)\s*\.\s*([A-Za-z_]\w*)\s*\(/g;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(fragment))) {
    if (!recvRe.test(m[1]!)) continue;
    if (!cmdRe.test(m[2]!)) continue;
    n++;
  }
  return n;
}

/** 抽 FastAPI 路由。 */