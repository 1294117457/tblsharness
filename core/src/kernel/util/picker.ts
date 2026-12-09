import { execFile } from 'node:child_process';
import type { PickAnchor, PickResult } from '../../expose/http/contract.js';

export type { PickAnchor, PickResult };

/**
 * 原生目录 / 文件选择器 —— 通过系统对话框实现。
 *
 * ★ 为什么放在内核而不是浏览器端：
 *   浏览器的 `<input type="file">` 拿不到真实路径（出于安全），
 *   `showDirectoryPicker()` 也不支持 Electron 之外的普通浏览器，
 *   而且拿到的路径是虚拟句柄。所以「选一个工程目录」必须走系统对话框。
 *
 * 实现：Windows 用 PowerShell 的 FolderBrowserDialog / OpenFileDialog；
 * macOS 用 osascript；Linux 退回 zenity / kdialog。
 */

export interface PickOptions {
  /** 起始目录 */
  startDir?: string;
  /** 对话框标题 */
  title?: string;
  /** 文件筛选（仅文件模式），如 `*.db;*.sqlite` */
  filter?: string;
  /** 弹窗期望对齐的屏幕坐标（按钮旁，仅 Windows 生效） */
  anchor?: PickAnchor;
}

/** 打开原生「选择文件夹」对话框。 */
export async function pickDirectory(options: PickOptions = {}): Promise<PickResult> {
  if (process.platform === 'win32') return pickWindowsDialog('folder', options);
  if (process.platform === 'darwin') return pickMacFolder(options);
  return pickLinuxFolder(options);
}

/** 打开原生「选择文件」对话框。 */
export async function pickFile(options: PickOptions = {}): Promise<PickResult> {
  if (process.platform === 'win32') return pickWindowsDialog('file', options);
  if (process.platform === 'darwin') return pickMacFile(options);
  return pickLinuxFile(options);
}

// ── Windows ──

/** 构造 Windows 原生对话窗 PowerShell 脚本（供目录与文件选择复用）。 */
export function buildWindowsDialogScript(
  kind: 'folder' | 'file',
  options: PickOptions = {},
): string {
  const defaultTitle = kind === 'folder' ? '选择目录' : '选择文件';
  const titleText = options.title ?? defaultTitle;
  const startDir = options.startDir?.trim() ?? '';
  const start = startDir ? psLiteral(startDir) : '';
  const title = psLiteral(titleText);
  const filter = psLiteral(normalizeWinFilter(options.filter));
  const validAnchor =
    options.anchor &&
    Number.isFinite(options.anchor.x) &&
    Number.isFinite(options.anchor.y);
  const hasAnchor = validAnchor ? '$true' : '$false';
  const anchorX = validAnchor ? Math.round(options.anchor!.x) : 0;
  const anchorY = validAnchor ? Math.round(options.anchor!.y) : 0;

  const startGuard = start
    ? `$startPath = ${start}; if (-not [string]::IsNullOrWhiteSpace($startPath) -and (Test-Path -LiteralPath $startPath -PathType Container))`
    : '';

  const dialogSetup =
    kind === 'folder'
      ? `
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = ${title}
${startGuard ? `${startGuard} { $dialog.SelectedPath = [System.IO.Path]::GetFullPath($startPath) }` : ''}
$dialog.ShowNewFolderButton = $true`
      : `
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = ${title}
$dialog.Filter = ${filter}
${startGuard ? `${startGuard} { $dialog.InitialDirectory = [System.IO.Path]::GetFullPath($startPath) }` : ''}`;

  const resultExpr = kind === 'folder' ? '$dialog.SelectedPath' : '$dialog.FileName';

  return `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms | Out-Null
Add-Type -AssemblyName System.Drawing | Out-Null
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing @'
using System;
using System.Text;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class CodialDialogHelper {
  private delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool EnumThreadWindows(uint tid, EnumProc cb, IntPtr lParam);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int maxCount);
  [DllImport("user32.dll")] private static extern IntPtr GetProcessWindowStation();
  [DllImport("user32.dll")] private static extern IntPtr GetThreadDesktop(uint tid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int needed);

  private struct RECT { public int Left, Top, Right, Bottom; }

  private static string GetObjectName(IntPtr hObj) {
    if (hObj == IntPtr.Zero) return "";
    var sb = new StringBuilder(256);
    int needed;
    return GetUserObjectInformation(hObj, 2, sb, 256, out needed) ? sb.ToString() : "";
  }

  // 返回 1=确定，0=取消，2=非交互或隔离桌面（无法显示在用户桌面）
  public static int Show(CommonDialog dialog, string title, bool hasAnchor, int anchorX, int anchorY) {
    uint tid = GetCurrentThreadId();
    string winsta = GetObjectName(GetProcessWindowStation());
    string desktop = GetObjectName(GetThreadDesktop(tid));
    if (!Environment.UserInteractive ||
        (!string.IsNullOrEmpty(winsta) && !string.Equals(winsta, "WinSta0", StringComparison.OrdinalIgnoreCase)) ||
        (!string.IsNullOrEmpty(desktop) && !string.Equals(desktop, "Default", StringComparison.OrdinalIgnoreCase))) {
      Console.Error.WriteLine(
        "无法在当前桌面显示系统选择框：服务端进程运行在隔离或无界面桌面会话（" +
        winsta + "\\\\" + desktop +
        "）。请在本地系统终端（如 PowerShell / CMD / Windows Terminal）重启服务，或直接输入目录路径。"
      );
      return 2;
    }

    Application.EnableVisualStyles();
    using (var owner = new Form())
    using (var timer = new System.Windows.Forms.Timer()) {
      owner.FormBorderStyle = FormBorderStyle.None;
      owner.Size = new Size(1, 1);
      owner.ShowInTaskbar = true;
      owner.Text = title;
      owner.Opacity = 0.01;
      owner.TopMost = true;
      if (hasAnchor) {
        Rectangle initWa = Screen.FromPoint(new Point(anchorX, anchorY)).WorkingArea;
        int ox = Math.Max(initWa.Left, Math.Min(anchorX, initWa.Right - 1));
        int oy = Math.Max(initWa.Top, Math.Min(anchorY, initWa.Bottom - 1));
        owner.StartPosition = FormStartPosition.Manual;
        owner.Location = new Point(ox, oy);
      } else {
        owner.StartPosition = FormStartPosition.CenterScreen;
      }

      int ticks = 0;
      timer.Interval = 30;
      timer.Tick += (s, e) => {
        ticks++;
        IntPtr dlg = IntPtr.Zero;
        EnumThreadWindows(tid, (h, l) => {
          var cls = new StringBuilder(64);
          GetClassName(h, cls, 64);
          if (cls.ToString() == "#32770" && IsWindowVisible(h)) {
            dlg = h;
            return false;
          }
          return true;
        }, IntPtr.Zero);

        if (dlg != IntPtr.Zero) {
          timer.Stop();
          RECT r;
          GetWindowRect(dlg, out r);
          int w = Math.Max(200, r.Right - r.Left);
          int h = Math.Max(200, r.Bottom - r.Top);
          Rectangle wa = hasAnchor
            ? Screen.FromPoint(new Point(anchorX, anchorY)).WorkingArea
            : Screen.FromHandle(dlg).WorkingArea;
          int x = Math.Max(wa.Left, Math.Min(anchorX, Math.Max(wa.Left, wa.Right - w)));
          int y = Math.Max(wa.Top, Math.Min(anchorY, Math.Max(wa.Top, wa.Bottom - h)));
          uint flags = hasAnchor ? 0x0041u : 0x0043u;
          SetWindowPos(dlg, new IntPtr(-1), x, y, 0, 0, flags);

          IntPtr fg = GetForegroundWindow();
          uint dummy;
          uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
          bool attached = false;
          try {
            if (fgTid != 0 && fgTid != tid) attached = AttachThreadInput(tid, fgTid, true);
            BringWindowToTop(dlg);
            SetForegroundWindow(dlg);
          } finally {
            if (attached) AttachThreadInput(tid, fgTid, false);
          }

          if (GetForegroundWindow() == dlg) {
            owner.TopMost = false;
            SetWindowPos(dlg, new IntPtr(-2), 0, 0, 0, 0, 0x0013u);
          }
        } else if (ticks >= 300) {
          timer.Stop();
        }
      };

      timer.Start();
      owner.Show();
      owner.Activate();
      return dialog.ShowDialog(owner) == DialogResult.OK ? 1 : 0;
    }
  }
}
'@
${dialogSetup}
try {
  $pickStatus = [CodialDialogHelper]::Show($dialog, ${title}, ${hasAnchor}, ${anchorX}, ${anchorY})
  if ($pickStatus -eq 1) {
    Write-Output ${resultExpr}
  } elseif ($pickStatus -eq 2) {
    exit 2
  } else {
    Write-Output ''
  }
} finally {
  $dialog.Dispose()
}`;
}

async function pickWindowsDialog(kind: 'folder' | 'file', options: PickOptions): Promise<PickResult> {
  return runPowerShell(buildWindowsDialogScript(kind, options));
}

// ── macOS ──

async function pickMacFolder(options: PickOptions): Promise<PickResult> {
  const start = options.startDir ? `default location POSIX file "${options.startDir.replace(/"/g, '\\"')}"` : '';
  const prompt = (options.title ?? '选择目录').replace(/"/g, '\\"');
  const script = `POSIX path of (choose folder with prompt "${prompt}" ${start})`;
  const result = await run('osascript', ['-e', script]);
  if (result.error) {
    // 用户取消时 osascript 返回 -128，不是真错误
    if (/User cancell|-128/i.test(result.error)) return { cancelled: true };
    return { cancelled: false, error: result.error };
  }
  return result.output ? { path: result.output, cancelled: false } : { cancelled: true };
}

async function pickMacFile(options: PickOptions): Promise<PickResult> {
  const prompt = (options.title ?? '选择文件').replace(/"/g, '\\"');
  const script = `POSIX path of (choose file with prompt "${prompt}")`;
  const result = await run('osascript', ['-e', script]);
  if (result.error) {
    if (/User cancell|-128/i.test(result.error)) return { cancelled: true };
    return { cancelled: false, error: result.error };
  }
  return result.output ? { path: result.output, cancelled: false } : { cancelled: true };
}

// ── Linux ──

async function pickLinuxFolder(options: PickOptions): Promise<PickResult> {
  const args = ['--file-selection', '--directory'];
  if (options.title) args.push(`--title=${options.title}`);
  if (options.startDir) args.push(`--filename=${options.startDir}`);
  const result = await runFirstAvailable([['zenity', args], ['kdialog', ['--getexistingdirectory', options.startDir ?? '.']]], options.startDir);
  return result;
}

async function pickLinuxFile(options: PickOptions): Promise<PickResult> {
  const args = ['--file-selection'];
  if (options.title) args.push(`--title=${options.title}`);
  if (options.filter) args.push(`--file-filters=${options.filter}`);
  if (options.startDir) args.push(`--filename=${options.startDir}`);
  const result = await runFirstAvailable([['zenity', args], ['kdialog', ['--getopenfilename', options.startDir ?? '.']]], options.startDir);
  return result;
}

// ── 辅助 ──

async function runFirstAvailable(
  candidates: [string, string[]][],
  startDir?: string,
): Promise<PickResult> {
  let lastError = '没有可用的文件选择器（请安装 zenity 或 kdialog）';
  for (const [cmd, args] of candidates) {
    const result = await run(cmd, args);
    if (result.error && !/not found|command not found|enoent/i.test(result.error)) {
      return { cancelled: false, error: result.error };
    }
    if (result.error) {
      lastError = result.error;
      continue;
    }
    const output = result.output.trim();
    if (!output) return { cancelled: true };
    return { path: output, cancelled: false };
  }
  void startDir;
  return { cancelled: false, error: lastError };
}

function runPowerShell(script: string): Promise<PickResult> {
  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      { windowsHide: true, timeout: 180_000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const killed = (err as { killed?: boolean }).killed;
          const message = killed
            ? '系统选择框等待超时（超过 180 秒），请重试'
            : (stderr || err.message).trim();
          resolve({ cancelled: false, error: message || '系统选择框调用失败' });
          return;
        }
        const output = String(stdout ?? '').trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
        if (!output) {
          resolve({ cancelled: true });
          return;
        }
        resolve({ path: output, cancelled: false });
      },
    );
  });
}

function run(cmd: string, args: string[]): Promise<{ output: string; error?: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 180_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        resolve({ output: String(stdout ?? ''), error: (stderr || err.message).trim() });
        return;
      }
      resolve({ output: String(stdout ?? '').trim() });
    });
  });
}

/** 规范化 WinForms OpenFileDialog Filter 字符串，避免缺少 `|` 时报错。 */
function normalizeWinFilter(raw?: string): string {
  const trimmed = raw?.trim();
  if (!trimmed) return '所有文件 (*.*)|*.*';
  if (trimmed.includes('|')) return trimmed;
  return `${trimmed}|${trimmed}`;
}

/** PowerShell 单引号字符串字面量。 */
function psLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
