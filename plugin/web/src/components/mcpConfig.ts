export type McpLaunchMode = 'npx' | 'npx-win' | 'global';

export function normalizeMcpServerKey(workspaceName?: string): string {
  const raw = (workspaceName ?? '').trim().toLowerCase();
  const slug = raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? `codial-${slug}` : 'codial';
}

/**
 * 为当前工作区生成可直接粘贴到 Antigravity / Muse / Cursor / Claude 的 MCP 配置 JSON。
 */
export function buildMcpConfigJson(
  workspaceRoot: string,
  workspaceName: string | undefined,
  mode: McpLaunchMode = 'npx',
): string {
  const key = normalizeMcpServerKey(workspaceName);
  const root = workspaceRoot.replace(/\\/g, '/');

  const entry =
    mode === 'global'
      ? {
          command: 'codial',
          args: ['mcp', '--root', root],
        }
      : {
          command: mode === 'npx-win' ? 'npx.cmd' : 'npx',
          args: ['-y', '@dustporridge/codial', 'mcp', '--root', root],
        };

  return `${JSON.stringify({ mcpServers: { [key]: entry } }, null, 2)}\n`;
}
