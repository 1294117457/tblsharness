import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { TableSnapshot, WorkspaceDatabase } from '../ir/index.js';
import { buildDsn, type ConnectionProfile, secretsOf } from './profile.js';
import { resolveTblsPath } from './resolver.js';

/** tbls 快照转换结果。 */
export interface SnapshotResult {
  db: string;
  tables: TableSnapshot[];
  raw: unknown;
  generatedAt: string;
  /** 快照来源的连接描述（不含密码） */
  source?: string;
}

interface TblsRawTable {
  name?: string;
  table_name?: string;
  comment?: string;
  columns?: {
    name?: string;
    type?: string;
    nullable?: boolean;
    primary?: boolean;
    primaryKey?: boolean;
    unique?: boolean;
    comment?: string;
  }[];
  relations?: {
    table?: string;
    parent_table?: string;
    columns?: string[];
    parent_columns?: string[];
    def?: string;
  }[];
}

export class TblsError extends Error {
  constructor(
    message: string,
    readonly reason?: 'notFound' | 'timeout' | 'cancelled' | 'connection',
  ) {
    super(message);
  }
}

export interface TblsRunOptions {
  workspaceRoot: string;
  db: WorkspaceDatabase;
  profile: ConnectionProfile;
  snapshotFile: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

/**
 * 运行 `tbls out -t json --sort`，返回原始文本与归一化结构。
 *
 * DSN 通过 TBLS_DSN 环境变量传入 —— 命令行参数对同机器上所有进程可见。
 */
export async function runTbls(options: TblsRunOptions): Promise<{ raw: string; schema: TblsRawSchema }> {
  const { workspaceRoot, db, profile, snapshotFile } = options;
  const dsn = buildDsn(profile);
  const tblsPath = await resolveTblsPath(workspaceRoot, db.tblsPath);
  const args = ['out', '-t', 'json', '--sort'];
  for (const pattern of db.include ?? []) args.push('--include', pattern);
  for (const pattern of db.exclude ?? []) args.push('--exclude', pattern);

  const rawText = await new Promise<string>((resolve, reject) => {
    execFile(
      tblsPath,
      args,
      {
        cwd: workspaceRoot,
        windowsHide: true,
        maxBuffer: MAX_OUTPUT_BYTES,
        timeout: options.timeoutMs ?? 120_000,
        signal: options.signal,
        env: { ...process.env, TBLS_DSN: dsn },
      },
      (err, stdout, stderr) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean };
          if (e.code === 'ENOENT') {
            reject(new TblsError(`找不到 tbls 可执行文件：${tblsPath}`, 'notFound'));
          } else if (e.name === 'AbortError' || options.signal?.aborted) {
            reject(new TblsError('已取消', 'cancelled'));
          } else if (e.killed) {
            reject(new TblsError(`tbls 在 ${Math.round((options.timeoutMs ?? 120_000) / 1000)} 秒内没有完成`, 'timeout'));
          } else {
            reject(new TblsError(maskSecret(stderr.trim() || err.message, dsn, secretsOf(profile)), 'connection'));
          }
          return;
        }
        resolve(stdout);
      },
    );
  });

  const schema = parseTblsJson(rawText);
  const tables = normalizeTables(schema, db);
  const result: SnapshotResult = {
    db: db.id,
    tables,
    raw: schema,
    generatedAt: new Date().toISOString(),
    source: describeSource(profile),
  };
  await fs.mkdir(path.dirname(snapshotFile), { recursive: true });
  await fs.writeFile(snapshotFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return { raw: rawText, schema };
}

/** tbls 导出的 JSON 结构（只取内核需要的部分）。 */
export interface TblsRawSchema {
  name?: string;
  tables: TblsRawTable[];
  relations?: { table?: string; columns?: string[]; parent_table?: string; parent_columns?: string[]; def?: string }[];
  driver?: { name?: string; database_version?: string };
}

export function parseTblsJson(text: string): TblsRawSchema {
  let schema: TblsRawSchema;
  try {
    schema = JSON.parse(text) as TblsRawSchema;
  } catch (err) {
    throw new TblsError(`不是合法的 JSON：${(err as Error).message}`);
  }
  if (!schema || !Array.isArray(schema.tables)) {
    throw new TblsError('缺少 tables 数组，不是 tbls 导出的 JSON');
  }
  return schema;
}

/** 读取已保存快照。 */
export async function readSnapshot(file: string): Promise<SnapshotResult | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as SnapshotResult;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** tbls JSON → TableSnapshot[]。 */
export function normalizeTables(raw: unknown, db: WorkspaceDatabase): TableSnapshot[] {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(obj.tables) ? obj.tables as TblsRawTable[] : [];
  return list.map((t) => {
    const fullName = String(t.name ?? t.table_name ?? '');
    const schema = db.defaultSchema;
    const prefix = schema ? `${schema}.` : '';
    const key = prefix && fullName.startsWith(prefix) ? fullName.slice(prefix.length) : fullName;
    return {
      db: db.id,
      key,
      schema,
      comment: t.comment,
      columns: (t.columns ?? []).map((c) => ({
        name: String(c.name ?? ''),
        type: String(c.type ?? ''),
        nullable: c.nullable !== false,
        primaryKey: Boolean(c.primary ?? c.primaryKey),
        unique: Boolean(c.unique),
        comment: c.comment,
      })),
      relations: (t.relations ?? []).map((r) => ({
        from: r.columns ?? [],
        to: r.parent_columns ?? [],
        toTable: String(r.parent_table ?? ''),
      })),
    };
  }).filter((t) => t.key);
}

/** 快照来源的展示串（不含密码）。 */
export function describeSource(profile: ConnectionProfile): string {
  if (profile.driver === 'sqlite') return path.basename(profile.file ?? '');
  if (profile.driver === 'custom') return '自定义连接串';
  return `${profile.host ?? ''}${profile.port ? `:${profile.port}` : ''}/${profile.database ?? ''}`;
}

/** 错误信息脱敏。 */
export function maskSecret(text: string, dsn?: string, extra: string[] = []): string {
  let masked = text;
  if (dsn) {
    masked = masked.split(dsn).join('***');
    try {
      const password = new URL(dsn).password;
      if (password) masked = masked.split(password).join('****');
    } catch { /* custom DSN may not be URL-like */ }
  }
  for (const s of [...extra].sort((a, b) => b.length - a.length)) {
    if (s) masked = masked.split(s).join('****');
  }
  return masked;
}
