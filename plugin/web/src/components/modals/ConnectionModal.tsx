import { useMemo, useState } from 'react';
import type React from 'react';
import { api } from '../../api/client';
import { useAppActions, useAppState } from '../../state/context';
import type { ConnectionProfile, DriverInfo } from '../../api/types';

/**
 * 数据库连接表单 —— 参考 harness-cursor 的 ConnectionProfile 模型。
 *
 * ★ 关键设计：
 *   - 驱动切换 → 字段动态变化（Postgres 要 host/port，SQLite 只要 file）
 *   - DSN 实时预览（跟内核 buildDsn 同一套规则）
 *   - **密码不落盘**：只走环境变量名（dsnEnv），跟内核一致
 *   - 测连接（走 tbls 真连一次）+ 保存 + 生成快照
 */
export function ConnectionModal({ id }: { id?: string }): React.ReactElement {
  const state = useAppState();
  const actions = useAppActions();
  const drivers = state.drivers;

  const existing = id ? state.databases.find((d) => d.id === id) : undefined;

  const [driver, setDriver] = useState<DriverInfo['id']>(
    (existing?.driver as DriverInfo['id']) ?? 'postgres',
  );
  const [name, setName] = useState(existing?.name ?? '');
  const [host, setHost] = useState('localhost');
  const [port, setPort] = useState<string>('');
  const [database, setDatabase] = useState('');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [file, setFile] = useState('');
  const [dsn, setDsn] = useState('');
  const [schema, setSchema] = useState(existing?.defaultSchema ?? 'public');
  const [dsnEnv, setDsnEnv] = useState('');
  const [security, setSecurity] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const info = useMemo(() => drivers.find((d) => d.id === driver), [drivers, driver]);

  /** 构造 profile。 */
  const profile = (): ConnectionProfile => {
    const p: ConnectionProfile = { version: 1, driver };
    if (host) p.host = host;
    if (port) p.port = Number(port);
    if (database) p.database = database;
    if (user) p.user = user;
    if (password) p.password = password;
    if (file) p.file = file;
    if (dsn) p.dsn = dsn;
    if (security) p.security = security;
    return p;
  };

  /** DSN 预览（跟内核 buildDsn 规则一致）。 */
  const dsnPreview = useMemo(
    () => buildDsnPreview(profile()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [driver, host, port, database, user, password, file, dsn],
  );

  /** 切换驱动 → 重置端口默认值。 */
  const changeDriver = (next: DriverInfo['id']) => {
    setDriver(next);
    const d = drivers.find((x) => x.id === next);
    setPort(d?.defaultPort ? String(d.defaultPort) : '');
    setTestResult(null);
  };

  /** 测连接。 */
  const test = async () => {
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const res = await api.testConnection({ profile: profile(), defaultSchema: schema });
      setTestResult(
        res.ok
          ? `连接成功${res.tableCount ? `，发现 ${res.tableCount} 张表` : ''}`
          : (res.message ?? '连接失败'),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  /** 保存。 */
  const save = async () => {
    setError(null);
    try {
      await api.saveConnection({
        id,
        profile: profile(),
        defaultSchema: schema,
      });
      // 连接保存成数据库条目（带 dsnEnv / 快照信息）
      await actions.saveDatabase({
        id,
        name: name || undefined,
        driver,
        dsnEnv: dsnEnv || undefined,
        defaultSchema: schema || undefined,
      });
      actions.closeModal();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const fields = info?.fields ?? (['host', 'port', 'database', 'user', 'password'] as const);

  return (
    <div className="modal">
      <div className="modal-box connection">
        <header>
          <h3>{id ? '编辑数据库连接' : '添加数据库连接'}</h3>
          <button className="btn-icon" onClick={() => actions.closeModal()}>
            ×
          </button>
        </header>

        {error && <div className="error-box">{error}</div>}

        <div className="form-grid">
          <label className="field">
            <span>显示名</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="归因分析库" />
          </label>

          <label className="field">
            <span>驱动</span>
            <select value={driver} onChange={(e) => changeDriver(e.target.value as DriverInfo['id'])}>
              {drivers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>

          {fields.includes('host') && (
            <label className="field">
              <span>主机</span>
              <input value={host} onChange={(e) => setHost(e.target.value)} />
            </label>
          )}

          {fields.includes('port') && (
            <label className="field">
              <span>端口</span>
              <input
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder={info?.defaultPort ? String(info.defaultPort) : ''}
              />
            </label>
          )}

          {fields.includes('database') && (
            <label className="field">
              <span>数据库</span>
              <input value={database} onChange={(e) => setDatabase(e.target.value)} />
            </label>
          )}

          {fields.includes('user') && (
            <label className="field">
              <span>用户</span>
              <input value={user} onChange={(e) => setUser(e.target.value)} />
            </label>
          )}

          {fields.includes('password') && (
            <label className="field">
              <span>密码</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="不保存到磁盘"
              />
            </label>
          )}

          {fields.includes('file') && (
            <label className="field">
              <span>数据库文件</span>
              <input value={file} onChange={(e) => setFile(e.target.value)} placeholder="/path/to.db" />
            </label>
          )}

          {fields.includes('dsn') && (
            <label className="field span2">
              <span>DSN</span>
              <input value={dsn} onChange={(e) => setDsn(e.target.value)} placeholder="自定义连接串" />
            </label>
          )}

          <label className="field">
            <span>默认 schema</span>
            <input value={schema} onChange={(e) => setSchema(e.target.value)} />
          </label>

          <label className="field">
            <span>DSN 环境变量名</span>
            <input
              value={dsnEnv}
              onChange={(e) => setDsnEnv(e.target.value)}
              placeholder="TBLS_DSN"
            />
          </label>

          {info?.security?.options?.length ? (
            <label className="field">
              <span>{info.security.label}</span>
              <select value={security} onChange={(e) => setSecurity(e.target.value)}>
                <option value="">默认</option>
                {info.security.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>

        <div className="dsn-preview">
          <span className="meta">DSN 预览</span>
          <code>{dsnPreview || '(需要更多信息)'}</code>
        </div>

        {info?.note && <p className="driver-note">{info.note}</p>}

        {testResult && <div className="ok-box">{testResult}</div>}

        <footer>
          <button className="btn" onClick={() => void test()} disabled={testing}>
            {testing ? '测试中…' : '测试连接'}
          </button>
          <div className="modal-actions">
            <button className="btn" onClick={() => actions.closeModal()}>
              取消
            </button>
            <button className="btn primary" onClick={() => void save()}>
              保存
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

/** DSN 预览 —— 与内核 buildDsn 保持一致的规则。 */
function buildDsnPreview(p: ConnectionProfile): string {
  if (p.dsn) return p.dsn;
  const scheme =
    p.driver === 'mysql'
      ? 'mysql'
      : p.driver === 'mariadb'
        ? 'mariadb'
        : p.driver === 'sqlserver'
          ? 'sqlserver'
          : p.driver === 'clickhouse'
            ? 'clickhouse'
            : p.driver === 'redshift'
              ? 'redshift'
              : 'postgres';

  if (p.driver === 'sqlite') {
    return p.file ? `sqlite://${p.file}` : '';
  }
  if (!p.host && !p.database) return '';

  const user = p.user
    ? `${encodeURIComponent(p.user)}${p.password ? `:${encodeURIComponent(p.password)}` : ''}@`
    : '';
  const host = p.host ?? 'localhost';
  const port = p.port ? `:${p.port}` : '';
  const db = p.database ? `/${p.database}` : '';
  return `${scheme}://${user}${host}${port}${db}`;
}
