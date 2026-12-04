import { execFile } from 'node:child_process';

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

export interface PickResult {
  /** 用户选中的路径；取消时为 undefined */
  path?: string;
  cancelled: boolean;
  error?: string;
}

export interface PickOptions {
  /** 起始目录 */
  startDir?: string;
  /** 对话框标题 */
  title?: string;
  /** 文件筛选（仅文件模式），如 `*.db;*.sqlite` */
  filter?: string;
}

/** 打开原生「选择文件夹」对话框。 */
export async function pickDirectory(options: PickOptions = {}): Promise<PickResult> {
  if (process.platform === 'win32') return pickWindowsFolder(options);
  if (process.platform === 'darwin') return pickMacFolder(options);
  return pickLinuxFolder(options);
}

/** 打开原生「选择文件」对话框。 */
export async function pickFile(options: PickOptions = {}): Promise<PickResult> {
  if (process.platform === 'win32') return pickWindowsFile(options);
  if (process.platform === 'darwin') return pickMacFile(options);
  return pickLinuxFile(options);
}

// ── Windows ──

async function pickWindowsFolder(options: PickOptions): Promise<PickResult> {
  const start = psLiteral(options.startDir ?? '');
  const title = psLiteral(options.title ?? '选择目录');
  const script = `
Add-Type -AssemblyName System.Windows.Forms | Out-Null
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = ${title}
${start ? `$dialog.SelectedPath = ${start}` : ''}
$dialog.ShowNewFolderButton = $true
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dialog.SelectedPath
} else {
  Write-Output ''
}`;
  return runPowerShell(script);
}

async function pickWindowsFile(options: PickOptions): Promise<PickResult> {
  const start = psLiteral(options.startDir ?? '');
  const title = psLiteral(options.title ?? '选择文件');
  const filter = psLiteral(options.filter ?? '*.*');
  const script = `
Add-Type -AssemblyName System.Windows.Forms | Out-Null
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = ${title}
$dialog.Filter = ${filter}
${start ? `$dialog.InitialDirectory = ${start}` : ''}
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dialog.FileName
} else {
  Write-Output ''
}`;
  return runPowerShell(script);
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
        if (err && !stdout) {
          resolve({ cancelled: false, error: (stderr || err.message).trim() });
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

/** PowerShell 单引号字符串字面量。 */
function psLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
