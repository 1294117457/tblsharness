import type { Drift, Facts, WorkspaceConfig } from '../ir/index.js';

/** 漂移规则选项�?*/
export interface DriftRuleOptions {
  /** 只跑这些规则；不�?= 全跑 */
  rules?: string[];
  /** 是否包含 info 级；默认包含 */
  includeInfo?: boolean;
}

/**
 * 跑漂移规�?—�?纯函数，只看 facts�? *
 * �?�?Codial.check() 的分工：
 *   这里只做「规则判定」；
 *   门面 check() 负责读文件、跑规则、写报告（编排）�? */
export function runDriftRules(
  facts: Facts,
  _config: WorkspaceConfig,
  options: DriftRuleOptions = {},
): Drift[] {
  const drifts: Drift[] = [];
  const ruleFilter = options.rules ? new Set(options.rules) : undefined;
  const enabled = (rule: string) => !ruleFilter || ruleFilter.has(rule);

  const tableKeys = new Set((facts.tables ?? []).map((t) => t.key));
  const claimed = new Map<string, { module: string; primary: number }>();

  for (const module of facts.modules) {
    for (const table of module.tables ?? []) {
      const prev = claimed.get(table.key) ?? { module: module.id, primary: 0 };
      claimed.set(table.key, {
        module: prev.module,
        primary: prev.primary + (table.belong === 'primary' ? 1 : 0),
      });
      if (!tableKeys.has(table.key) && enabled('table.orphan')) {
        drifts.push({
          rule: 'table.orphan',
          severity: 'error',
          detail: `模块 ${module.id} 声明的表 ${table.key} 在数据库快照里找不到（可能已改名/删除）`,
          subject: table.key,
          hint: '重新指认表名，或更新 .codial.json 的模块表归属',
        });
      }
    }
    if (module.status === 'done' && !module.summary && enabled('module.no.summary')) {
      drifts.push({
        rule: 'module.no.summary',
        severity: 'info',
        detail: `模块 ${module.id} 已完成但没有摘要`,
        subject: module.id,
      });
    }
  }

  for (const [key, info] of claimed) {
    if (info.primary > 1 && enabled('table.duplicate.primary')) {
      drifts.push({
        rule: 'table.duplicate.primary',
        severity: 'error',
        detail: `�?${key} �?${info.primary} 个模块标�?primary`,
        subject: key,
      });
    }
  }

  if (enabled('table.unclaimed')) {
    for (const table of facts.tables ?? []) {
      if (!claimed.has(table.key)) {
        drifts.push({
          rule: 'table.unclaimed',
          severity: 'warn',
          detail: `�?${table.key} 没被任何模块认领`,
          subject: table.key,
        });
      }
    }
  }

  if (enabled('module.no.paths')) {
    for (const module of facts.modules) {
      if (!module.paths?.length && !module.codeUnits?.length) {
        drifts.push({
          rule: 'module.no.paths',
          severity: 'warn',
          detail: `模块 ${module.id} 没有路径、也没有代码单元`,
          subject: module.id,
        });
      }
    }
  }

  if (options.includeInfo === false) {
    return drifts.filter((d) => d.severity !== 'info');
  }
  return drifts;
}
