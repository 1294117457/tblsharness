import fs from 'node:fs/promises';
import path from 'node:path';
import type { ConnectionProfile } from './profile.js';
import { parseStoredConnection, serializeConnection } from './profile.js';

/**
 * 连接凭据存储 —— 与工作区配置分离。
 *
 * workspace.json 只存 driver / schema / 过滤条件；
 * 密码和自定义 DSN 只存在这里（`codial/connections/<id>.json`）。
 *
 * 之所以不放进 workspace.json：工作区经常被提交到 git 或整体拷走，
 * 凭据必须能被排除在外。内核是本地进程，所以这里用文件 + 权限位兜底；
 * 换成系统钥匙串只需替换这一层。
 */

export interface StoredConnection {
  /** 连接 id（与 workspace.json 里的 databases[].id 对应） */
  id: string;
  profile: ConnectionProfile;
  updatedAt: string;
}

export class ConnectionStore {
  private readonly dir: string;

  constructor(workspaceRoot: string) {
    this.dir = path.join(path.resolve(workspaceRoot), 'codial', 'connections');
  }

  private file(id: string): string {
    return path.join(this.dir, `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
  }

  async save(id: string, profile: ConnectionProfile): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const payload: StoredConnection = { id, profile, updatedAt: new Date().toISOString() };
    await fs.writeFile(this.file(id), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    // 尽力收紧权限（Windows 上会被忽略）
    await fs.chmod(this.file(id), 0o600).catch(() => undefined);
  }

  async read(id: string): Promise<ConnectionProfile | null> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file(id), 'utf8')) as StoredConnection;
      return raw.profile ? parseStoredConnection(serializeConnection(raw.profile)) : null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async remove(id: string): Promise<void> {
    await fs.rm(this.file(id), { force: true });
  }

  /** 列出已存连接的 id（不含任何凭据内容）。 */
  async listIds(): Promise<string[]> {
    try {
      const files = await fs.readdir(this.dir);
      return files.filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }
}
