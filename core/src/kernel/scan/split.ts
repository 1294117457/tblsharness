/**
 * ★★★ v12：**按顶层逗号切分** —— 不认括号和尖括号。
 *
 * ══════════════════════════════════════════════════════════════
 * 为什么不能用裸 `split(',')`
 * ══════════════════════════════════════════════════════════════
 *
 *   参数列表里的逗号不都是分隔符 —— 括号和尖括号里的都是内容：
 *
 *     Java:
 *       @RequestParam(name = "page_size", defaultValue = "30") int pageSize
 *                                        ↑ 这里是注解的参数
 *
 *     TypeScript:
 *       function f(cb: (token: string | null) => void, n: number)
 *                        ↑ 这里是函数类型的参数
 *
 *   裸切会把它们切成两半：
 *
 *     { name: '"page_size"', type: '(name =' }
 *     { name: 'pageSize',    type: 'defaultValue = "30") int' }
 *
 *   画布上就会显示成 `pageSize(defaultValue = "30") int` —— 完全是垃圾。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 切分规则
 * ══════════════════════════════════════════════════════════════
 *
 *   · 圆括号 `()` / 方括号 `[]` / 花括号 `{}` 内的逗号不算分隔符
 *   · 尖括号 `<>` 内的逗号不算分隔符（泛型 `Map<String, Object>`）
 *   · 字符串字面量里的逗号不算分隔符
 *
 * ★ 实证影响面（修复前）：
 *   · Java —— 7449 个方法里 22 个中招
 *     （全是 `@RequestParam` / `@RequestHeader` 这类带参注解）
 *   · TypeScript —— 10 个中招（函数类型参数）
 */

/**
 * 按顶层逗号切分一段参数列表。
 *
 * @param text 参数列表原文（不含外层括号）
 * @returns 切好的参数片段（已 trim，过掉空段）
 */
export function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let angle = 0;
  let inString: string | null = null;
  let start = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;

    // ★ 字符串字面量 —— 里面的所有字符都不算分隔符
    if (inString) {
      if (ch === '\\') {
        i++; // 跳过转义字符
        continue;
      }
      if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
      continue;
    }

    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === '<') angle++;
    else if (ch === '>') angle--;

    // ★ 只有「顶层」的逗号才是分隔符
    if (ch === ',' && depth <= 0 && angle <= 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }

  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * 找顶层出现的某个字符（跳过括号和字符串）。
 *
 *   ★ 用途：切默认值 —— `x: number = (1, 2)` 里的 `=` 才是分隔符，
 *     `x = a == b` 里的 `==` 不是。
 *
 *   ★★ `=>` 特殊处理 ——
 *     TypeScript 的箭头函数 `cb: (t: string) => void` 里，
 *     `=>` 的那个 `=` **不是**默认值分隔符。
 *     误判的话类型会被截断成 `(t: string)`，`> void` 变成默认值。
 *
 * @param text 待查文本
 * @param ch 要找的字符
 * @returns 顶层首次出现的下标；找不到返回 -1
 */
export function indexOfTopLevel(text: string, ch: string): number {
  let depth = 0;
  let inString: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === inString) inString = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      inString = c;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ch && depth === 0) {
      // ★★ 跳过箭头函数 `=>` —— 它不是默认值分隔符
      if (ch === '=' && text[i + 1] === '>') {
        i++;
        continue;
      }
      // ★★ 跳过 `==` / `>=` / `<=` / `!=` —— 它们是运算符不是分隔符
      if (ch === '=' && (text[i - 1] === '=' || text[i - 1] === '!' || text[i - 1] === '>' || text[i - 1] === '<')) {
        continue;
      }
      return i;
    }
  }
  return -1;
}
