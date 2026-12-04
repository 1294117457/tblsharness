import type { CodeUnit } from '../ir/index.js';
import type { SymbolTable } from './adapter.js';

/**
 * 符号表 —— 跨文件解析索引。
 *
 * ★ 存在的理由：MyBatis 的表关联是**跨文件**的。
 *   `UserMapper.xml` 里写 `resultType="com.attribution.agent.entity.AgentConversationPO"`，
 *   表名 `agent_conversation` 在那个 PO 的 `@Table(name="...")` 上。
 *   单文件扫描器看不到别的文件，所以必须先扫 Java 建表，再扫 XML 查表。
 *
 * ★ 同时收录其它跨文件引用：
 *   - Java import（类 A 引用类 B）
 *   - 简单类名 → 完整类名（MyBatis 的 resultType 常写简单名）
 */
export class SymbolTableImpl implements SymbolTable {
  /** 全限定类名 → 表名 */
  private readonly byFqn = new Map<string, string>();
  /** 简单类名 → 表名 */
  private readonly bySimpleName = new Map<string, string>();
  /** 简单类名 → 全限定类名 */
  private readonly fqnBySimple = new Map<string, string>();
  /** 类引用边：(引用方 fqn → 被引用 fqn) */
  private readonly refs: { from: string; to: string }[] = [];
  /** 前端 HTTP 客户端 baseURL */
  private httpBaseUrl?: string;

  /**
   * 吸收阶段 1 的产出。
   *
   * @param source 原始文件内容（可选）—— 用来抽 baseURL 这类跨文件信息
   */
  absorb(units: CodeUnit[], source?: string, file?: string): void {
    // ── 前端 baseURL（跨文件：client.ts → api.ts）──
    if (source && file) this.absorbBaseUrl(source, file);

    for (const unit of units) {
      // ── 表映射 ──
      const table = unit.tables?.[0];
      if (table?.key) {
        this.byFqn.set(unit.fqn, table.key);
        const simple = unit.fqn.split('.').pop() ?? unit.fqn;
        this.bySimpleName.set(simple, table.key);
        this.fqnBySimple.set(simple, unit.fqn);
      } else {
        // 没有表的类也要记住全名（可能被引用）
        const simple = unit.fqn.split('.').pop() ?? unit.fqn;
        if (!this.fqnBySimple.has(simple)) this.fqnBySimple.set(simple, unit.fqn);
      }

      // ── 引用边（来自 refs）──
      for (const ref of unit.refs ?? []) {
        if (ref.kind !== 'code') continue;
        this.refs.push({ from: unit.fqn, to: ref.target });
      }
    }
  }

  /**
   * 吸收前端 HTTP 客户端的 baseURL。
   *
   * ★ 只在「客户端文件」里抽：
   *   `shared/api/client.ts` → `axios.create({ baseURL: '/api' })`
   *   api.ts 里写的是相对路径，必须靠这个才能还原真实请求路径。
   */
  private absorbBaseUrl(source: string, file: string): void {
    if (this.httpBaseUrl) return; // 已有就不覆盖（第一个 client 优先）
    // 只从看起来像 http 客户端的文件里抽
    const looksLikeClient =
      file.includes('/api/client') ||
      file.includes('/utils/http') ||
      file.includes('/lib/request') ||
      /client\.ts$/.test(file) ||
      /request\.ts$/.test(file);
    if (!looksLikeClient) return;

    const create = /axios\.create\s*\(\s*\{([\s\S]{0,600}?)\}/.exec(source);
    if (create) {
      const base = /baseURL\s*:\s*[`'"]([^`'"]*)[`'"]/.exec(create[1] ?? '')?.[1];
      if (base !== undefined) {
        this.httpBaseUrl = base;
        return;
      }
    }
    const env = /VITE_API_BASE_URL\s*=\s*[`'"]([^`'"]*)[`'"]/.exec(source)?.[1];
    if (env !== undefined) this.httpBaseUrl = env;
  }

  /** 前端 baseURL（跨文件共享）。 */
  get baseUrl(): string | undefined {
    return this.httpBaseUrl;
  }

  /** 全限定或简单类名 → 表名。 */
  tableOfJavaType(javaType: string): string | undefined {
    const direct = this.byFqn.get(javaType);
    if (direct) return direct;
    const simple = javaType.split('.').pop() ?? javaType;
    return this.bySimpleName.get(simple);
  }

  /** 已知的全部类（简单名）。 */
  javaTypes(): string[] {
    return [...this.fqnBySimple.keys()];
  }

  /** 引用边（供 links 构建用）。 */
  codeRefs(): { from: string; to: string }[] {
    return [...this.refs];
  }

  /** 全限定类名列表（供 links 构建用）。 */
  allFqns(): string[] {
    return [...this.byFqn.keys(), ...this.fqnBySimple.values()];
  }
}
