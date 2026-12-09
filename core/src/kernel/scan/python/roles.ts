import type { Role } from '../../ir/index.js';
import { foundationRole, role, unknownRole } from '../../ir/index.js';
import { detectDirectResourceUsage } from '../../taxonomy/resources.js';
import { detectIoImports } from '../../taxonomy/architecture.js';

/**
 * ★★★ Python 单元的结构辅助判别（零命名/目录猜测版）。
 *
 * 所有跨单元分层与规则包匹配均统一委托给 `taxonomy/`；
 * 本文件仅保留 Python 语法与资源接收者判定辅助。
 */

/**
 * ★ 保留兼容导出：基于纯结构事实判别（不再使用 `/repo/` 或 `_repo.py` 等命名/目录规则）。
 */
export function roleOfPython(
  source: string,
  _file: string,
  kind: 'router' | 'service' | 'repository' | 'po' | 'request' | 'support',
  resourceUse: {
    direct?: 'storage' | 'cache' | 'mq' | 'remote' | 'sdk';
    held?: 'storage' | 'cache' | 'mq' | 'remote' | 'sdk';
  },
): Role {
  if (kind === 'router') return role('entry', 'fact');
  if (kind === 'po' || kind === 'request') return role('data', 'fact');
  if (kind === 'repository') return foundationRole('storage', 'fact');
  if (resourceUse.direct && hasResourceReceiverCommand(source)) {
    return foundationRole(resourceUse.direct, 'structure');
  }
  if (resourceUse.held && !resourceUse.direct) {
    return role('function', 'graph');
  }
  if (/=\s*Depends\s*\(|:\s*\w+\s*=\s*Depends\s*\(/m.test(source)) {
    return role('function', 'graph');
  }
  return unknownRole();
}

/**
 * ★ 判定「纯逻辑单元」—— 零 IO 命令、零 IO 库导入。
 */
export function isPureLogic(source: string): boolean {
  if (detectDirectResourceUsage(source)) return false;
  if (detectIoImports(source, 'python').length) return false;
  return true;
}

/**
 * ★ 检查源码是否对资源接收者下达主导性操作命令（如 redis.set / session.execute）。
 */
export function hasResourceReceiverCommand(source: string): boolean {
  const RESOURCE_RECV =
    /\b(redis|cache|client|conn|connection|session|db|database|kafka|producer|consumer|rds|bucket|store|repo|sql|raw|engine|pool)\b/i;
  const RESOURCE_CMD =
    /^(get|set|setnx|setex|delete|del|exists|expire|ttl|mget|hget|hset|hgetall|sadd|srem|zadd|zrange|incr|decr|pipeline|eval|execute|executemany|select|insert|update|send|send_async|publish|produce|ack|nack|consume|subscribe|commit_async|commit|rollback|begin|query|fetch|save|put)$/i;

  const fnRe = /(?:^|\n)[ \t]*(?:async\s+)?def\s+(\w+)\s*\([^)]*\)[^:\n]*:\n/g;
  const starts: { name: string; at: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(source))) starts.push({ name: m[1]!, at: m.index + m[0].length });

  if (!starts.length) {
    return countResourceCommands(source, RESOURCE_RECV, RESOURCE_CMD) >= 1;
  }

  let dominant = 0;
  let withResource = 0;
  for (let i = 0; i < starts.length; i++) {
    const bodyStart = starts[i]!.at;
    const bodyEnd = i + 1 < starts.length ? starts[i + 1]!.at : source.length;
    const body = source.slice(bodyStart, bodyEnd);

    const cmds = countResourceCommands(body, RESOURCE_RECV, RESOURCE_CMD);
    if (!cmds) continue;

    const lines = body
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('#'))
      .length;
    if (!lines) continue;

    withResource++;
    if (cmds / lines >= 0.34) dominant++;
  }

  if (!withResource) return false;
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

/**
 * 抽取 Python 单元代表符号类名（仅按代码结构，不按 *Service/*Repository 命名）。
 */
export function extractPythonSymbol(source: string): string | undefined {
  const m = /^\s*class\s+(\w+)\b/m.exec(source);
  return m?.[1];
}
