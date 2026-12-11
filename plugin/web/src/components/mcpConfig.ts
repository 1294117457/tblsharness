export type McpLaunchMode = 'npx' | 'npx-win' | 'global';
export type McpScopeMode = 'global' | 'workspace';

export function normalizeMcpServerKey(workspaceName?: string): string {
  const raw = (workspaceName ?? '').trim().toLowerCase();
  const slug = raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? `codial-${slug}` : 'codial';
}

/**
 * 生成可直接粘贴到 Antigravity / Muse / Cursor / Claude 的 MCP 配置 JSON。
 * 默认生成不绑定工作区的全局通用配置（Agent 可在对话中通过 codial_workspaces / codial_workspace_use 切换工作区）；
 * 也可传入 scope='workspace' 锁定到指定工作区。
 */
export function buildMcpConfigJson(
  workspaceRoot?: string,
  workspaceName?: string,
  mode: McpLaunchMode = 'npx',
  scope: McpScopeMode = 'global',
): string {
  const lockWorkspace = scope === 'workspace' && Boolean(workspaceRoot);
  const key = lockWorkspace ? normalizeMcpServerKey(workspaceName) : 'codial';
  const rootArgs = lockWorkspace ? ['--root', workspaceRoot!.replace(/\\/g, '/')] : [];

  const entry =
    mode === 'global'
      ? {
          command: 'codial',
          args: ['mcp', ...rootArgs],
        }
      : {
          command: mode === 'npx-win' ? 'npx.cmd' : 'npx',
          args: ['-y', '@dustporridge/codial', 'mcp', ...rootArgs],
        };

  return `${JSON.stringify({ mcpServers: { [key]: entry } }, null, 2)}\n`;
}
