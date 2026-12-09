/**
 * ★★★ 资源类型库 —— 「IO 类型 → 基础层细分」的映射。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要这个模块
 * ══════════════════════════════════════════════════════════════
 *
 * 分层的核心判据是「**这个单元直接操作了什么资源**」。
 * 而「操作了什么资源」在代码里有三种可观察形态：
 *
 *   ① **类型注解**   `def __init__(self, raw: AsyncSession)` / `r: aioredis.Redis`
 *   ② **工厂调用**   `create_async_engine(...)` / `aioredis.from_url(...)`
 *   ③ **资源命令**   `select(Model.x)` / `session.execute(...)` / `redis.set(...)`
 *
 * ★ 三者都是**语法级事实** —— 不依赖任何命名约定，
 *   所以「叫什么都行」，可靠度远高于 `*Service` / `*Mapper` 这类后缀猜测。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么类型映射放在这里，而不是散在各扫描器里
 * ══════════════════════════════════════════════════════════════
 *
 * 因为「`AsyncSession` 是存储」这个知识是**跨技术栈共享**的：
 *   Python  → sqlalchemy.ext.asyncio.AsyncSession
 *   Java    → javax.sql.DataSource / org.springframework.jdbc.core.JdbcTemplate
 *   MyBatis → Mapper 接口
 *   Node    → pg.Client / mysql2 Pool
 *
 * 放在一处 → 加一种语言只改一处；散在扫描器里 → 必然漂移。
 */

import type { FoundationKind } from '../ir/index.js';

/**
 * ★★★ 资源类型规则 —— 按可靠度排序。
 *
 *   `pattern` —— 类型名 / 工厂名 / 命令名的匹配模式
 *   `kind`    —— 命中的基础层细分
 *   `scope`   —— 匹配哪一类形态
 */
interface ResourceRule {
  pattern: RegExp;
  kind: FoundationKind;
  /** 匹配范围 —— 避免把 `select` 这种通用词乱命中 */
  scope: 'type' | 'factory' | 'command';
  /** 说明（给 Agent / 人看） */
  note: string;
}

// ════════════════════════════════════════════════════════════
// ① 类型注解 —— 「这个参数/字段是什么类型的资源」
// ════════════════════════════════════════════════════════════

/**
 * ★ 类型注解规则。
 *
 * ★ 全部锚定在**框架的类型名**上，不是项目自己的类名 ——
 *   所以项目怎么命名都不影响判定。
 */
const TYPE_RULES: ResourceRule[] = [
  // ══════════════════════════════════════════════════════════
  // ★★★ v10：远程服务 —— 必须排在存储**前面**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 为什么必须前置：
  //     `HttpURLConnection` 同时命中两条规则：
  //       · 存储的 `Connection$`   → storage ❌
  //       · 远程的 `URLConnection$` → remote  ✅
  //
  //     规则表是**顺序匹配，先中先算** ——
  //     存储规则在前 → `HttpURLConnection` 被判成数据库连接 ❌
  //
  //   ★ 实证：`AgentServiceClient` 用 `HttpURLConnection` 手写 SSE，
  //     之前被判成「访问存储」→ 基础层·存储 ❌
  //     实际它是 HTTP 客户端 → 基础层·远程 ✅
  {
    pattern: /(RestTemplate|WebClient|FeignClient|OpenFeign|OkHttpClient|HttpClient|URLConnection|Socket)$/,
    kind: 'remote',
    scope: 'type',
    note: 'HTTP / RPC 客户端',
  },
  // ★ Feign 的父接口 / 工厂 —— `Feign.Builder` / `FeignClientFactory`
  {
    pattern: /^Feign(\.Builder|\.Client|\.ClientFactory)?$/,
    kind: 'remote',
    scope: 'type',
    note: 'Feign 客户端构造',
  },
  {
    pattern: /^(Client|ClientSession|AsyncClient|RequestsSession|Session)$/,
    kind: 'remote',
    scope: 'type',
    note: 'HTTP 客户端（Python / Node）',
  },

  // ── 存储 ──
  {
    pattern: /^(AsyncSession|Session|async_sessionmaker|sessionmaker|Connection|Pool|Engine|async_sessionmaker)$/,
    kind: 'storage',
    scope: 'type',
    note: 'SQLAlchemy / DB-API 会话或连接',
  },
  {
    pattern: /(DataSource|JdbcTemplate|NamedParameterJdbcTemplate|SqlSession|Connection|EntityManager)$/,
    kind: 'storage',
    scope: 'type',
    note: 'JDBC / MyBatis 会话',
  },
  {
    pattern: /^(Pool|PoolClient|Client|Connection)$/,
    kind: 'storage',
    scope: 'type',
    note: '数据库连接池',
  },

    // ── 缓存 ──
  {
    pattern: /(Redis|RedisCluster|StrictRedis|RedisClient|Memcached|StringRedisTemplate|RedisTemplate|CacheManager)$/,
    kind: 'cache',
    scope: 'type',
    note: 'Redis / Memcached 客户端',
  },

  // ── 消息队列 ──
  {
    pattern: /(KafkaProducer|KafkaConsumer|KafkaTemplate|AIOKafkaProducer|RocketMQProducer|RabbitTemplate|RabbitMQ|AmqpTemplate|Producer|Consumer)$/,
    kind: 'mq',
    scope: 'type',
    note: '消息队列生产者 / 消费者',
  },
];

// ════════════════════════════════════════════════════════════
// ② 工厂调用 —— 「它创建了什么资源」
// ════════════════════════════════════════════════════════════

/**
 * ★ 工厂规则 —— 匹配**被调用的函数名**。
 *
 * ★ 这些是框架的**入口函数**，项目怎么封装都不影响：
 *   `create_async_engine()` → 无论包几层，都是在造 DB 连接池
 */
const FACTORY_RULES: ResourceRule[] = [
  {
    pattern: /^(create_async_engine|create_engine|create_pool|async_sessionmaker|sessionmaker|get_session_factory|get_db|session_scope|guarded_factory)$/,
    kind: 'storage',
    scope: 'factory',
    note: '数据库连接/会话工厂',
  },
  {
    pattern: /^(from_url|aioredis\.from_url|redis\.from_url|Redis\(|StrictRedis\(|new Redis|get_redis|get_redis_client|get_cache|get_cache_client)$/,
    kind: 'cache',
    scope: 'factory',
    note: 'Redis / 缓存客户端工厂',
  },
  {
    pattern: /^(KafkaProducer|KafkaConsumer|AIOKafkaProducer|Producer|ProducerSession|RabbitMQProducer|get_producer|get_consumer)$/,
    kind: 'mq',
    scope: 'factory',
    note: '消息队列生产者工厂',
  },
  {
    pattern: /^(requests\.(get|post|put|delete|patch)|httpx\.(get|post|put|delete|patch)|session\.(get|post|put|delete|patch)|aiohttp\.|RestTemplate|WebClient|HttpClient|OkHttpClient|requests\.Session|httpx\.(Async)?Client)$/,
    kind: 'remote',
    scope: 'factory',
    note: 'HTTP 客户端调用',
  },
];

// ════════════════════════════════════════════════════════════
// ③ 资源命令 —— 「它直接对资源下了命令」
// ════════════════════════════════════════════════════════════

/**
 * ★ 资源命令规则 —— 匹配**方法调用名**。
 *
 * ★★★ 这是**判定基础层最硬的判据 ★★★
 *
 * 因为「直接发出资源命令」= 「它就是资源访问的实现」，
 * 而「持有资源但不直接用」= 「它是编排者（功能层）」。
 *
 *   generic_repo.select(...)      → 基础层·存储 ✅
 *   data_source_impl.repo.load()  → 功能层（自己不 select）✅
 */
const COMMAND_RULES: ResourceRule[] = [
  // ── 存储 ──
  {
    pattern: /^(select|insert|update|delete|merge|select_one|select_list|scalar|execute|executemany|query|fetch_all|fetch_one|fetchrow|fetchval|commit|rollback|flush|refresh|begin)$/,
    kind: 'storage',
    scope: 'command',
    note: 'SQL / ORM 命令',
  },
  {
    pattern: /^(load_column_series|load_pit_column_series|load_cross_section|load_kline_window|load_ex_dates|load_adj_factor|load_trade|resolve_trade_seq|mark_polluted|qfq_ratios|latest_trade_date)$/,
    kind: 'storage',
    scope: 'command',
    note: '仓储取数原语',
  },

  // ── 缓存 ──
  {
    pattern: /^(get|set|delete|exists|expire|ttl|mget|mset|hget|hset|hgetall|sadd|srem|zadd|zrange|incr|decr|setnx|setex|pipeline|eval|scan)$/,
    kind: 'cache',
    scope: 'command',
    note: 'Redis 命令',
  },

  // ── 消息队列 ──
  {
    pattern: /^(send|send_async|publish|produce|ack|nack|consume|subscribe|unsubscribe|commit_async|flush)$/,
    kind: 'mq',
    scope: 'command',
    note: '消息队列命令',
  },
];

/** 全部规则。 */
const ALL_RULES: ResourceRule[] = [...TYPE_RULES, ...FACTORY_RULES, ...COMMAND_RULES];

/**
 * ★★★ 判定一个类型名命中哪种资源。
 *
 * @param typeName 类型名（可带模块前缀，如 `sqlalchemy.ext.asyncio.AsyncSession`）
 * @returns 命中的基础层细分；没命中返回 undefined
 */
export function classifyResourceType(typeName: string): FoundationKind | undefined {
  if (!typeName) return undefined;
  // 去掉模块前缀与泛型参数：只留最后一段类型名
  const simple = typeName
    .replace(/<.*$/, '')
    .split(/[.[]/)
    .filter(Boolean)
    .pop();
  if (!simple) return undefined;

  for (const rule of TYPE_RULES) {
    if (rule.pattern.test(simple)) return rule.kind;
  }
  return undefined;
}

/**
 * ★★★ 判定一个**工厂调用 / 命令调用**命中哪种资源。
 *
 * @param callee 被调用的名字（可带模块前缀，如 `aioredis.from_url`）
 */
export function classifyResourceCall(callee: string): FoundationKind | undefined {
  if (!callee) return undefined;

  // ★★★ 先按**带前缀的全名**判一次 ───
  //
  //   为什么必须先判全名？
  //     `requests.get(...)` 的简单名是 `get` —— 会被缓存规则命中
  //     （Redis 也有 `get` 命令）→ 误判成缓存。
  //
  //   带前缀就能区分开：
  //     requests.get  → HTTP 客户端 → remote
  //     redis.get     → Redis 命令  → cache
  //
  // ★ 这正是「带模块限定名的调用」比「裸方法名」更可靠的地方。
  const qualified = classifyQualifiedCall(callee);
  if (qualified) return qualified;

  const simple = callee.split('.').filter(Boolean).pop();
  if (!simple) return undefined;

  for (const rule of [...FACTORY_RULES, ...COMMAND_RULES]) {
    if (rule.pattern.test(simple)) return rule.kind;
  }
  return undefined;
}

/**
 * ★★★ 判定**带模块前缀**的调用 —— 消歧用。
 *
 * ★ 只有「前缀本身就能确定资源种类」时才命中，
 *   否则返回 undefined 交给简单名规则。
 */
function classifyQualifiedCall(callee: string): FoundationKind | undefined {
  const parts = callee.split('.').filter(Boolean);
  if (parts.length < 2) return undefined;
  const head = parts[0]!;

  // ── HTTP 客户端库 ──
  if (['requests', 'httpx', 'aiohttp', 'urllib'].includes(head)) return 'remote';
  // ── Redis 库 ──
  if (['redis', 'aioredis'].includes(head)) return 'cache';
  // ── MQ 库 ──
  if (['kafka', 'aiokafka', 'confluent_kafka', 'pika', 'kombu', 'celery'].includes(head)) {
    return 'mq';
  }
  // ── DB 库 ──
  if (['sqlalchemy', 'psycopg', 'psycopg2', 'asyncpg', 'pymysql', 'sqlite3', 'motor', 'pymongo'].includes(head)) {
    return 'storage';
  }
  return undefined;
}

/**
 * ★ 判定一个单元**直接操作**了哪类资源 —— 扫全文的结果。
 *
 * ★ 只看**直接操作**（命令 / 工厂），不看类型注解 ——
 *   因为「持有 AsyncSession」不代表「直接访问存储」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ 「创建资源」也算直接操作
 * ══════════════════════════════════════════════════════════════
 *
 *   `aioredis.from_url(...)`   → 这个单元**就是**缓存客户端的实现
 *   `create_async_engine(...)` → 这个单元**就是**存储访问的实现
 *
 *   如果只把「发命令」算直接操作，这些「客户端工厂」会被误判成
 *   「只是持有资源的编排者」→ 功能层 ❌
 *
 *   ★ 例子：`common/redis_client.py`
 *     def _build_client() -> aioredis.Redis:
 *         return aioredis.from_url(...)
 *     → 它就是缓存基础设施本身 → foundation·cache ✅
 */
export function detectDirectResourceUsage(source: string): FoundationKind | undefined {
  if (!source) return undefined;

  // ── 存储：SQLAlchemy 的 select / session.execute ──
  //   `select(Model.col)` / `session.execute(stmt)` / `await raw.execute(...)`
  if (/\bselect\s*\(/.test(source) || /\.(execute|executemany)\s*\(/.test(source)) {
    return 'storage';
  }
  // ── 存储：**创建**引擎 / 会话工厂 ──
  if (/\b(?:create_async_engine|create_engine|async_sessionmaker|sessionmaker)\s*\(/.test(source)) {
    return 'storage';
  }
  // ── 缓存：redis 命令（含 RedisTemplate 链式 opsForValue/opsForHash 等调用）──
  if (
    /\b(?:redis|cache|client|_redis)\w*(?:\s*\.\s*(?:opsFor(?:Value|Hash|List|Set|ZSet|Stream|Geo)|bound\w+Ops)\s*\([^)]*\))?\s*\.\s*(get|set|setIfAbsent|setIfPresent|setnx|setex|delete|hasKey|exists|expire|ttl|increment|decrement|mget|hget|hset|hgetall|sadd|srem|zadd|zrange|incr|decr|pipeline|eval)\s*\(/.test(
      source,
    )
  ) {
    return 'cache';
  }
  // ── 缓存：**创建**客户端 ──
  //   `aioredis.from_url(...)` / `Redis(...)` / `new Redis(...)`
  if (/\b(?:aioredis|redis)\s*\.\s*from_url\s*\(/.test(source)) {
    return 'cache';
  }
  if (/\b(?:new\s+)?(?:StrictRedis|Redis)\s*\(/.test(source)) {
    return 'cache';
  }
  // ── 消息队列：produce / send ──
  if (/\b(?:producer|consumer|kafka|rocketmq|rabbit|amqp)\w*\s*\.\s*(send|send_async|publish|produce|ack|nack|consume|subscribe|commit_async)\s*\(/.test(source)) {
    return 'mq';
  }
  // ── 消息队列：**创建**生产者 / 消费者 ──
  if (/\b(?:AIOKafkaProducer|KafkaProducer|KafkaConsumer|Producer|ProducerSession)\s*\(/.test(source)) {
    return 'mq';
  }
  // ── 远程服务：HTTP 客户端调用 ──
  if (/\b(?:requests|httpx|aiohttp|restTemplate|webClient|okHttp|http)\s*\.\s*(get|post|put|delete|patch|request)\s*\(/.test(source)) {
    return 'remote';
  }
  // ── 远程服务：**创建** HTTP 客户端 ──
  if (/\b(?:httpx|requests)\s*\.\s*(?:Async)?Client\s*\(/.test(source)) {
    return 'remote';
  }
  if (/\baxios\s*\.\s*create\s*\(/.test(source)) {
    return 'remote';
  }
  // ★★ v10：Java 的 JDK HTTP 客户端 —— `HttpURLConnection`
  //
  //   ★ 为什么需要：
  //     `AgentServiceClient` 用 JDK 自带的 `HttpURLConnection` 手写 SSE。
  //     它不 import 任何 HTTP 库（`java.net.*` 被 isProjectType 排除），
  //     所以 `ioImports` 抓不到；
  //     `held` 只能靠局部变量类型识别到 —— 但 `direct` 是空的。
  //
  //   ★ 后果：`direct` 为空 → 结构锁的 ③「方法体确实在操作它」不成立
  //     → 该类被判成功能层 ❌（实际是基础层·远程）
  //
  //   ★ 判据：`HttpURLConnection` 的**实例方法**调用 ——
  //     `conn.getResponseCode()` / `conn.getInputStream()`
  //     / `conn.setRequestProperty(...)` / `conn.connect()`
  if (/\b(?:conn|connection|httpConn|urlConn|httpsConn)\w*\s*\.\s*(getResponseCode|getInputStream|getErrorStream|getOutputStream|setRequestProperty|setDoOutput|setConnectTimeout|setReadTimeout|connect|disconnect)\s*\(/.test(source)) {
    return 'remote';
  }
  // ★ Java 的 `new URL(...).openConnection()` —— 同样是 HTTP 客户端
  if (/\bnew\s+URL\s*\(/.test(source) && /\.openConnection\s*\(/.test(source)) {
    return 'remote';
  }
  return undefined;
}

/**
 * ★ 判定一个单元**持有**了哪类资源（类型注解 / 工厂）。
 *
 * ★ 与 `detectDirectResourceUsage` 的区别：
 *   持有 = 「我把资源拿在手上」→ 可能只是编排者（功能层）
 *   直接 = 「我对资源下了命令」→ 一定是基础层
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ 只用「工厂规则」，不用「命令规则」—— 这是关键
 * ══════════════════════════════════════════════════════════════
 *
 * 踩过的坑：之前这里也匹配了**通用命令名**（get / set / delete …），
 * 于是任何 `.get()` 调用都被当成「持有 Redis」：
 *
 *     scope.get(...)          → 误判成缓存
 *     headers.get(...)        → 误判成缓存
 *     message.get(...)        → 误判成缓存
 *
 * ★ 正确做法：**只有「资源获取工厂」才算持有资源**：
 *     create_async_engine(...)  → 存储
 *     get_redis()               → 缓存
 *     aioredis.from_url(...)    → 缓存
 *
 *   这些名字是**框架级**的，不会与业务代码撞名。
 */
export function detectHeldResource(source: string): FoundationKind | undefined {
  if (!source) return undefined;
  const hits = new Set<FoundationKind>();

  // ① 类型注解 —— `raw: AsyncSession` / `r: aioredis.Redis`
  //    ★ 类型名是框架级的（AsyncSession / Redis / DataSource）→ 可靠
  const typeRe = /:\s*([A-Za-z_][\w.]*)/g;
  let m: RegExpExecArray | null;
  while ((m = typeRe.exec(source))) {
    const kind = classifyResourceType(m[1] ?? '');
    if (kind) hits.add(kind);
  }

  // ①-b ★★★ v10：Java 的**局部变量**声明 —— `HttpURLConnection conn = ...`
  //
  //   ★ 为什么需要：
  //     `AgentServiceClient` 的核心逻辑是：
  //       HttpURLConnection conn = open(path, "GET");
  //       conn.getResponseCode();
  //     这个类**没有字段**声明 HTTP 客户端（它是方法内新建的），
  //     所以 `deps` 里根本没有它 → 之前判成「零依赖纯计算」❌
  //
  //   ★ Java 的类型声明形态（不含 `:`，所以上面 ① 抓不到）：
  //     `Type var = ...`  /  `final Type var = ...`  /  `Type var;`
  const javaLocalRe = /\b(?:final\s+)?([A-Z][A-Za-z0-9_]*)\s+[a-z]\w*\s*[=;]/g;
  while ((m = javaLocalRe.exec(source))) {
    const kind = classifyResourceType(m[1] ?? '');
    if (kind) hits.add(kind);
  }

  // ② 工厂调用 —— `create_async_engine(...)` / `get_redis()` / `from_url(...)`
  //    ★ 只匹配 FACTORY_RULES —— 不含通用命令名
  const callRe = /\b([A-Za-z_][\w.]*)\s*\(/g;
  while ((m = callRe.exec(source))) {
    const callee = m[1] ?? '';
    // ★ 带模块前缀的先判（消歧：requests.get vs redis.get）
    const qualified = classifyQualifiedCall(callee);
    if (qualified) {
      hits.add(qualified);
      continue;
    }
    const simple = callee.split('.').filter(Boolean).pop() ?? '';
    for (const rule of FACTORY_RULES) {
      if (rule.pattern.test(simple)) {
        hits.add(rule.kind);
        break;
      }
    }
  }

  // ③ 优先级：存储 > 缓存 > MQ > 远程
  for (const k of ['storage', 'cache', 'mq', 'remote'] as FoundationKind[]) {
    if (hits.has(k)) return k;
  }
  return undefined;
}

/**
 * ★ 全部规则（调试 / 文档用）。
 */
export function resourceRules(): readonly ResourceRule[] {
  return ALL_RULES;
}
