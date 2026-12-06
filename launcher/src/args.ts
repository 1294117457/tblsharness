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
 *     harness start web        → { command:'start', client:'web' }
 *     harness web              → { command:'start', client:'web' }   ★ 省略 start
 *     harness list             → { command:'list' }
 *     harness --help           → { command:'help' }
 *     harness                  → { command:'start' }                 （只起内核）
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

/** 取 `--flag value` 的值。 */
export function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index >= 0 && args[index + 1] && !args[index + 1]!.startsWith('--')) {
    return args[index + 1];
  }
  return undefined;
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

  // ★ 「start」可以省略 —— `harness web` ≡ `harness start web`。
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

  const positional = args.filter((a) => !a.startsWith('--'));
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
