/**
 * ★★★ 架构约束检测 —— 「core 层零 IO」这类**铁律**的静态验证。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 * 很多项目都有明确的架构铁律，写在注释里、靠 code review 维持：
 *
 *   quantor:  「core/ 层**不 import sqlalchemy** —— 零 DB」
 *   clean arch: 「domain 层不依赖 infrastructure」
 *
 * ★ 这些铁律**比任何启发式分类都可靠** ——
 *   它们不是「猜」，而是项目自己声明的约束。
 *
 * ★ 所以本模块把铁律变成**一等公民**：
 *   1. 扫描时记录每个单元碰了哪些 IO 库
 *   2. 检测时找出「违反铁律」的单元
 *   3. 违反 → 报出来（架构漂移）
 *
 * ★ 顺带的好处：它给「纯逻辑 → 功能层」的判定提供了**硬依据** ——
 *   一个不碰任何 IO 的单元，就是纯计算单元。
 */

import type { CodeUnit } from '../ir/index.js';

/**
 * ★ IO 库清单 —— 「碰了它就算有 IO」。
 *
 * ★ 只列**真正做 IO** 的库，不含纯计算库（numpy / pandas 之类）。
 */
export const IO_LIBRARIES: Record<string, string> = {
  // ── Python ──
  sqlalchemy: 'ORM / SQL',
  redis: 'Redis',
  aioredis: 'Redis',
  psycopg: 'PostgreSQL',
  psycopg2: 'PostgreSQL',
  asyncpg: 'PostgreSQL',
  pymysql: 'MySQL',
  mysql: 'MySQL',
  sqlite3: 'SQLite',
  motor: 'MongoDB',
  pymongo: 'MongoDB',
  boto3: 'S3 / AWS',
  httpx: 'HTTP',
  requests: 'HTTP',
  aiohttp: 'HTTP',
  urllib: 'HTTP',
  kafka: 'Kafka',
  aiokafka: 'Kafka',
  confluent_kafka: 'Kafka',
  pika: 'RabbitMQ',
  kombu: 'Celery',
  celery: 'Celery',
  elasticsearch: 'Elasticsearch',
  clickhouse_driver: 'ClickHouse',
  pyarrow: '列式 IO',
  parquet: 'Parquet',

  // ── Java ──
  'java.sql': 'JDBC',
  'javax.sql': 'JDBC',
  'org.springframework.jdbc': 'JDBC',
  'org.springframework.data.redis': 'Redis',
  'io.lettuce.core': 'Redis',
  'redis.clients.jedis': 'Redis',
  'org.apache.kafka': 'Kafka',
  'com.rabbitmq': 'RabbitMQ',
  'org.springframework.web.client': 'HTTP',
  'okhttp3': 'HTTP',
  'org.apache.http': 'HTTP',
  'feign': 'RPC',
  'io.grpc': 'gRPC',
  'org.mybatis': 'MyBatis',

  // ── 前端 / Node ──
  'node:fs': '文件 IO',
  'node:http': 'HTTP',
  'node:net': 'Socket',
  'node:child_process': '进程',
  fs: '文件 IO',
  pg: 'PostgreSQL',
  mysql2: 'MySQL',
  ioredis: 'Redis',
  mongoose: 'MongoDB',
  'socket.io': 'WebSocket',
};

/**
 * ★ 架构规则 —— 「哪些单元不许碰 IO」。
 */
export interface ArchRule {
  /** 规则 id */
  id: string;
  /** 规则名（给用户看） */
  name: string;
  /** 描述 */
  description: string;
  /** 该规则适用的技术栈（空 = 全部） */
  stacks?: string[];
  /**
   * ★ 判定「这个单元受本规则约束」——
   *   单元的 file 匹配才适用。
   */
  appliesTo(file: string): boolean;
}

/**
 * ★★★ 内置规则 —— 「core 层零 IO」。
 */
export const CORE_ZERO_IO_RULES: ArchRule[] = [
  {
    id: 'core-zero-io',
    name: 'core 层零 IO',
    description:
      'core / 领域层必须是纯计算：不 import 任何 IO 库、不直接发出资源命令。' +
      '一旦违反，指标口径就可能被 IO 污染，无法脱库单测。',
    // ★ 匹配常见的「纯计算层」目录命名
    appliesTo: (file) =>
      /(^|\/)(core|domain|model|models|pure|algorithm|algorithms|calc|calcs|math|utils?\/pure)\//.test(
        file,
      ),
  },
  {
    id: 'shared-no-domain',
    name: 'common/shared 不反向依赖业务域',
    description:
      'common / shared 是公共底座，不应 import 上层的业务域，否则会形成依赖环。',
    appliesTo: (file) => /(^|\/)(common|shared|lib|libs|kernel)\//.test(file),
  },
];

/**
 * ★ 从源码里找出**引用的 IO 库**。
 */
export function detectIoImports(source: string, stack: string): string[] {
  const found = new Set<string>();

  if (stack === 'python') {
    for (const m of source.matchAll(/^\s*from\s+([\w.]+)\s+import\b/gm)) {
      const mod = (m[1] ?? '').split('.')[0] ?? '';
      if (IO_LIBRARIES[mod]) found.add(mod);
    }
    for (const m of source.matchAll(/^\s*import\s+([\w.]+)/gm)) {
      const mod = (m[1] ?? '').split('.')[0] ?? '';
      if (IO_LIBRARIES[mod]) found.add(mod);
    }
  } else if (stack === 'java') {
    for (const m of source.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+)\s*;/gm)) {
      const spec = m[1] ?? '';
      // ★ Java 用完整包名 —— 逐段前缀匹配
      for (const lib of Object.keys(IO_LIBRARIES)) {
        if (!lib.includes('.')) continue;
        if (spec === lib || spec.startsWith(`${lib}.`)) {
          found.add(lib);
          break;
        }
      }
    }
  } else {
    // ★ 前端 / Node
    for (const m of source.matchAll(/^\s*import\s+(?:[\w*{}\s,]+\s+from\s+)?['"]([^'"]+)['"]/gm)) {
      const spec = m[1] ?? '';
      const root = spec.startsWith('@')
        ? spec.split('/').slice(0, 2).join('/')
        : (spec.split('/')[0] ?? '');
      if (IO_LIBRARIES[root]) found.add(root);
    }
  }

  return [...found];
}

/**
 * ★★★ 架构违规。
 */
export interface ArchViolation {
  /** 单元 id */
  unitId: string;
  /** 文件 */
  file: string;
  /** 违反了哪条规则 */
  ruleId: string;
  /** 规则名 */
  ruleName: string;
  /** 详细说明 */
  detail: string;
  /** 证据（哪些 IO 库） */
  evidence: string[];
}

/**
 * ★★★ 检测架构违规。
 *
 * ★ 判据是**语法事实**（import 了 IO 库），
 *   不是「这个文件在不在 core 目录」——
 *   目录只用来决定「**这条规则适不适用于它**」。
 */
export function detectArchViolations(
  units: CodeUnit[],
  rules: ArchRule[] = CORE_ZERO_IO_RULES,
): ArchViolation[] {
  const violations: ArchViolation[] = [];

  for (const unit of units) {
    // ★ IO 库清单在扫描阶段就记好了（unit.resourceUse.ioImports）
    //   —— 事实层不存源码，所以这里不能重新扫源码。
    const ioImports = unit.resourceUse?.ioImports ?? [];
    if (!ioImports.length) continue;

    for (const rule of rules) {
      if (rule.stacks?.length && !rule.stacks.includes(unit.stack)) continue;
      if (!rule.appliesTo(unit.file)) continue;

      // ★ 共享层「反向依赖业务域」是另一类判定 —— 需要源码，
      //   所以放到 `detectDomainViolations` 单独跑。
      if (rule.id === 'shared-no-domain') continue;

      violations.push({
        unitId: unit.id,
        file: unit.file,
        ruleId: rule.id,
        ruleName: rule.name,
        detail: `${rule.name}：检测到 IO 依赖 ${ioImports.join(', ')}`,
        evidence: ioImports,
      });
    }
  }

  return violations;
}

/**
 * ★ 判定是否 import 了业务域（context/xxx / features/xxx）。
 *
 * ★ 用于「共享层不得反向依赖业务域」的架构约束。
 *   ★ 这是**依赖方向**约束 —— 与 IO 约束是不同维度，所以分开判。
 */
export function detectDomainImports(source: string, stack: string): string[] {
  const out = new Set<string>();
  if (stack === 'python') {
    for (const m of source.matchAll(/^\s*from\s+([\w.]+)\s+import\b/gm)) {
      const mod = m[1] ?? '';
      if (/^context\./.test(mod) || /^(features|modules|domains)\./.test(mod)) out.add(mod);
    }
  } else if (stack === 'java') {
    for (const m of source.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+)\s*;/gm)) {
      const spec = m[1] ?? '';
      if (/^(com|org)\.[\w.]*\.(context|domain|feature|module)\./.test(spec)) out.add(spec);
    }
  } else {
    for (const m of source.matchAll(/^\s*import\s+(?:[\w*{}\s,]+\s+from\s+)?['"]([^'"]+)['"]/gm)) {
      const spec = m[1] ?? '';
      if (spec.startsWith('@/features/') || spec.startsWith('@/context/')) out.add(spec);
    }
  }
  return [...out];
}
