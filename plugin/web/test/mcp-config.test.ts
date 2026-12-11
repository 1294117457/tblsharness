import { describe, expect, it } from 'vitest';
import { buildMcpConfigJson, normalizeMcpServerKey } from '../src/components/mcpConfig';

describe('MCP 配置生成', () => {
  it('规范化工作区名作为 server key', () => {
    expect(normalizeMcpServerKey('My Workspace')).toBe('codial-my-workspace');
    expect(normalizeMcpServerKey('   ')).toBe('codial');
  });

  it('默认生成不绑定工作区的全局通用 MCP JSON', () => {
    const npxJson = JSON.parse(buildMcpConfigJson('D:\\codes\\demo-ws', 'Demo App', 'npx'));
    expect(npxJson.mcpServers.codial).toEqual({
      command: 'npx',
      args: ['-y', '@dustporridge/codial', 'mcp'],
    });

    const globalJson = JSON.parse(buildMcpConfigJson(undefined, undefined, 'global'));
    expect(globalJson.mcpServers.codial).toEqual({
      command: 'codial',
      args: ['mcp'],
    });
  });

  it('指定 scope=workspace 时生成锁定当前工作区的 MCP JSON', () => {
    const npxJson = JSON.parse(buildMcpConfigJson('D:\\codes\\demo-ws', 'Demo App', 'npx', 'workspace'));
    expect(npxJson.mcpServers['codial-demo-app']).toEqual({
      command: 'npx',
      args: ['-y', '@dustporridge/codial', 'mcp', '--root', 'D:/codes/demo-ws'],
    });

    const winJson = JSON.parse(buildMcpConfigJson('D:\\codes\\demo-ws', 'Demo App', 'npx-win', 'workspace'));
    expect(winJson.mcpServers['codial-demo-app'].command).toBe('npx.cmd');

    const globalJson = JSON.parse(buildMcpConfigJson('/Users/me/ws', 'Demo', 'global', 'workspace'));
    expect(globalJson.mcpServers['codial-demo']).toEqual({
      command: 'codial',
      args: ['mcp', '--root', '/Users/me/ws'],
    });
  });
});
