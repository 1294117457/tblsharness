import { foundationRole, role, supportRole } from '../../../ir/index.js';
import type { FrameworkProfile } from '../types.js';

/**
 * ★★★ v16：**通用 Java 规则包** —— 不含任何框架注解。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 它是什么
 * ══════════════════════════════════════════════════════════════
 *
 *   只有**命名约定**和**跨语言通用**的分类直觉：
 *     `*Service`        → 功能层
 *     `*Mapper`/`*Dao`  → 基础层·存储
 *     `*Repository`     → 基础层·存储
 *     `*Client`         → 基础层·远程
 *     `*PO`/`*DTO`/`*VO` → 数据体
 *     `*Util`/`*Helper` → 支撑层
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么它必须存在（而不是直接删掉这些约定）
 * ══════════════════════════════════════════════════════════════
 *
 *   用户的原话：
 *     「不强求基础分类的通用分类和框架增强可以百分百准确的分类」
 *     「但要能保证规则的标准化」
 *
 *   所以：
 *     · 有框架注解时 → 用框架规则（更准）
 *     · 没有框架注解时 → 用通用约定（够用）
 *   两者**分层共存**，不是二选一。
 *
 *   而且这些约定本来就**随生态而变** ——
 *   Go 生态叫 `*Store`，Python 叫 `*Repository`。
 *   放在规则包里，换生态时**改规则包，不改内核**。
 *
 * ★ 优先级设为 0（最低）—— 任何框架规则都能覆盖它。
 */
export const genericJavaProfile: FrameworkProfile = {
  id: 'generic-java',
  label: '通用 Java 约定',
  stacks: ['java'],
  generic: true,
  priority: 0,
  naming: {
    service: [
      { pattern: 'Service$|ServiceImpl$|UseCase$|Handler$', role: role('function', 'name') },
    ],
    repository: [
      { pattern: 'Repository$|Mapper$|Dao$|DAO$', role: foundationRole('storage', 'name') },
    ],
    remote: [
      { pattern: 'Client$|Provider$|Gateway$|Feign$', role: foundationRole('remote', 'name') },
    ],
    data: [
      { pattern: 'PO$|DO$|Entity$|DTO$|Request$|Response$|VO$|BO$|Query$|Param$',
        role: role('data', 'name') },
    ],
    support: [
      { pattern: 'Util$|Utils$|Helper$|Converter$|Factory$|Builder$|Config$|Configuration$',
        role: supportRole('util', 'name') },
    ],
  },
};
