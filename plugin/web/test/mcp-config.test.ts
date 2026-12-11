import { describe, expect, it } from 'vitest';
import { buildMcpConfigJson, normalizeMcpServerKey } from '../src/components/mcpConfig';

describe('MCP 配置生成', () => {
  it('规范化工作区名作为 server key', () => {
    expect(normalizeMcpServerKey('My Workspace')).toBe('codial-my-workspace');
    expect(normalizeMcpServerKey('   ')).toBe('codial');
  });

  it('为当前工作区生成 npx / npx-win / global 三种 MCP JSON', () => {
    const npxJson = JSON.parse(buildMcpConfigJson('D:\\codes\\demo-ws', 'Demo App', 'npx'));
    expect(npxJson.mcpServers['codial-demo-app']).toEqual({
      command: 'npx',
      args: ['-y', '@dustporridge/codial', 'mcp', '--root', 'D:/codes/demo-ws'],
    });

    const winJson = JSON.parse(buildMcpConfigJson('D:\\codes\\demo-ws', 'Demo App', 'npx-win'));
    expect(winJson.mcpServers['codial-demo-app'].command).toBe('npx.cmd');

    const globalJson = JSON.parse(buildMcpConfigJson('/Users/me/ws', 'Demo', 'global'));
    expect(globalJson.mcpServers['codial-demo']).toEqual({
      command: 'codial',
      args: ['mcp', '--root', '/Users/me/ws'],
    });
  });
});
