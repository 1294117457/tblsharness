import { describe, expect, it } from 'vitest';
import { buildWindowsDialogScript } from '../src/kernel/util/picker.js';

describe('buildWindowsDialogScript —— Windows 原生弹窗脚本构造', () => {
  it('未传 startDir 时不生成空路径 Test-Path 检查，避免 PowerShell 参数绑定报错', () => {
    const script = buildWindowsDialogScript('folder', { title: '选择工程目录' });
    expect(script).not.toContain('Test-Path -LiteralPath');
    expect(script).toContain('ShowInTaskbar = true;');
    expect(script).toContain('GetThreadDesktop(tid)');
    expect(script).toContain('::Show($dialog, \'选择工程目录\', $false, 0, 0)');
  });

  it('传入 anchor 时取整并传给定位辅助类', () => {
    const script = buildWindowsDialogScript('folder', {
      title: '选择工程目录',
      startDir: 'D:/work/demo',
      anchor: { x: 312.6, y: 128.2 },
    });
    expect(script).toContain('$startPath = \'D:/work/demo\'');
    expect(script).toContain('::Show($dialog, \'选择工程目录\', $true, 313, 128)');
  });

  it('OpenFileDialog 缺省或无竖线的 filter 自动补全为有效 WinForms 筛选串', () => {
    const emptyFilter = buildWindowsDialogScript('file');
    expect(emptyFilter).toContain("$dialog.Filter = '所有文件 (*.*)|*.*'");

    const bareExt = buildWindowsDialogScript('file', { filter: '*.db;*.sqlite' });
    expect(bareExt).toContain("$dialog.Filter = '*.db;*.sqlite|*.db;*.sqlite'");

    const fullFilter = buildWindowsDialogScript('file', { filter: 'SQLite|*.db' });
    expect(fullFilter).toContain("$dialog.Filter = 'SQLite|*.db'");
  });
});
