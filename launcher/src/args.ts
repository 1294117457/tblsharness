/**
 * 命令行参数解析 —— 纯函数，无副作用（可单测）。
 *
 * ★ 为什么单独抽出来：
 *   「`start` 能不能省略」这件事看起来是小事，
 *   但它直接决定 `npm start web` 能不能用 ——
 *   npm 转发参数时会吃掉一层 `--`，
 *   于是第一个参数可能直接就是客户端名。
 *
 *   规则：
 *     codial start web        → { command:'start', client:'web' }
 *     codial web              → { command:'start', client:'web' }   ★ 省略 start
 *     codial list             → { command:'list' }
 *     codial --help           → { command:'help' }
 *     codial                  → { command:'start' }                 （只起内核）
 */

/** 解析出来的启动指令。 */
export interface ParsedCommand {
  /** 子命令：start / list / help */
  command: 'start' | 'list' | 'help';
  /** 客户端标识（list/help 时为 undefined） */
  client?: string;
  /** 开发模式 */
  dev: boolean;
  /** 内核端口 */
  port?: number;
  /** 工作区目录 */
  root?: string;
  /** 内核 host */
  host: string;
  /** 工作区白名单 */
  allowedRoots?: string[];
}

/** 已知的客户端标识 —— 用来判断「省略 start」是否成立。 */
export type KnownClients = string[];

/**
 * 取 `--flag value` 的值。
 */
export function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index >= 0 && args[index + 1] && !args[index + 1]!.startsWith('--')) {
    return args[index + 1];
  }
  return undefined;
}

/**
 * 哪些 flag 会「吃掉」下一个参数。
 *
 * ★ 必须显式列出 —— 否则 `--root demo-workspace` 里的
 *   `demo-workspace` 会被当成位置参数（客户端名），
 *   于是 `codial start --root ./ws` 报「找不到客户端：./ws」。
 */
const VALUE_FLAGS = new Set(['--port', '--root', '--host', '--allow-root']);

/** 取出位置参数（客户端名）—— 跳过 flag 本身和它吃掉的值。 */
function positionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith('--')) {
      // ★ flag 后面跟的值不是位置参数。
      if (VALUE_FLAGS.has(arg)) i++;
      continue;
    }
    out.push(arg);
  }
  return out;
}

/**
 * 解析命令行参数。
 *
 * @param argv 原始参数（不含 node / 脚本路径）
 * @param knownClients 已知客户端标识 —— 用来判定「省略 start」
 */
export function parseCommand(argv: string[], knownClients: KnownClients = []): ParsedCommand {
  const [raw = 'start', ...rest] = argv;

  if (raw === '--help' || raw === '-h' || raw === 'help') {
    return { command: 'help', dev: false, host: '127.0.0.1' };
  }

  if (raw === 'list' || raw === 'ls') {
    return { command: 'list', dev: false, host: '127.0.0.1' };
  }

  // ★ 「start」可以省略 —— `codial web` ≡ `codial start web`。
  //   第一个参数既不是子命令、又是已知客户端 → 当成客户端处理。
  let args: string[];
  if (raw === 'start') {
    args = rest;
  } else if (knownClients.includes(raw)) {
    args = [raw, ...rest];
  } else {
    // 未知命令 —— 交给调用方报错（这里保留原始形状）
    return { command: 'help', dev: false, host: '127.0.0.1', client: undefined };
  }

  const positional = positionals(args);
  const client = positional[0];
  const dev = args.includes('--dev');
  const port = flagValue(args, '--port');
  const root = flagValue(args, '--root');
  const host = flagValue(args, '--host') ?? '127.0.0.1';
  const allowedRoots = args
    .map((a, i) => (args[i - 1] === '--allow-root' ? a : undefined))
    .filter((a): a is string => Boolean(a));

  return {
    command: 'start',
    client,
    dev,
    port: port ? Number(port) : undefined,
    root,
    host,
    allowedRoots: allowedRoots.length ? allowedRoots : undefined,
  };
}
