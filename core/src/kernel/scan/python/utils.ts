
/**
 * ★★★ Python 扫描器的**共享工具**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么单独抽这一层
 * ══════════════════════════════════════════════════════════════
 *
 *   python.ts 曾经是 1501 行的单文件，混着五件事：
 *
 *     ① 词法处理（剥注释/字符串）
 *     ② 结构抽取（方法/字段/表/路由）
 *     ③ 角色判定
 *     ④ 引用抽取
 *
 *   ★ stripPythonCommentsAndStrings 特别关键 ——
 *     Python 的三引号字符串能装代码，剥不干净会**抽出假的方法**。
 */

export function stripPythonCommentsAndStrings(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i]!;
    const next = source[i + 1];

    // ── 行注释 ──
    if (ch === '#') {
      while (i < n && source[i] !== '\n') {
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    // ── 三引号（文档字符串）──
    if ((ch === '"' || ch === "'") && next === ch && source[i + 2] === ch) {
      const quote = ch.repeat(3);
      out += '   ';
      i += 3;
      while (i < n) {
        if (source.startsWith(quote, i)) {
          out += '   ';
          i += 3;
          break;
        }
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    // ── 单行字符串 ──
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ' ';
      i++;
      while (i < n) {
        if (source[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          out += ' ';
          i++;
          break;
        }
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

/** 推 kind。 */
/**
 * ★ 抽模块里定义的**主要类名**。
 *
 * ★ Python 的单元身份是**模块路径**，但代码里互相引用时用的是**类名**：
 *
 *     # src/context/bar/service/bar_config_service.py
 *     class BarConfigService: ...
 *
 *     # src/context/bar/api/router/config.py
 *     from ...bar_config_service import BarConfigService
 *     _service = BarConfigService()
 *
 * ★ 所以要把类名单独记下来，方法级边才能把 `_service.list_bars`
 *   接回 `bar_config_service` 那个单元。
 *
 * ★ 取值优先级：
 *   ① `class XxxService` —— 服务类最可能是「主要类」
 *   ② `class XxxRepository` / `XxxRepo`
 *   ③ 第一个 class
 *   ④ 都没有 → 用模块名末段（兜底）
 */

/**
 * ★ 弱引用标记 —— 只是 import，不算真依赖。
 *
 *   与 chains.ts 的 isWeakEdge 保持一致。
 */
export function isWeakNote(note: string): boolean {
  return note === 'import';
}

/** 正则转义。 */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 标准库 / 第三方 —— 没有对应单元，跳过。 */
export function isStdlibOrThirdParty(module: string): boolean {
  const root = module.split('.')[0] ?? module;
  return [
    'os',
    'sys',
    're',
    'json',
    'typing',
    'datetime',
    'pathlib',
    'logging',
    'asyncio',
    'abc',
    'enum',
    'dataclasses',
    'collections',
    'functools',
    'itertools',
    'math',
    'time',
    'uuid',
    'hashlib',
    'random',
    'subprocess',
    'threading',
    'unittest',
    'pydantic',
    'fastapi',
    'sqlalchemy',
    'httpx',
    'requests',
    'aiohttp',
    'numpy',
    'pandas',
    'pytest',
    'uvicorn',
  ].includes(root);
}