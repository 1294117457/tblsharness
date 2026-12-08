import { describe, expect, it } from 'vitest';
import { extractDeps } from '../src/kernel/scan/java/refs.js';

/**
 * ★★★ v32：**类级依赖抽取** —— 测试。
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 测什么
 * ══════════════════════════════════════════════════════════════
 *
 *   ① `via` 的三态 —— 字段注入 / 构造注入 / 持有
 *   ② `final` 的捕获 —— **组合 vs 聚合**的唯一依据
 *
 * ★ 为什么 `final` 必须在抽取时记
 * ══════════════════════════════════════════════════════════════
 *
 *   事实层**只给数据载体（PO/VO/DTO）存字段** ——
 *   Controller / Service 的 `private final XxxService x;`
 *   在 `unit.fields` 里**根本不存在** ❌
 *
 *   而 UML 的组合 / 聚合判定恰恰要看这些字段 ——
 *   所以只能在**抽取 dep 的那一刻**把 `final` 记下来。
 */
describe('v32 Java 类级依赖 —— extractDeps', () => {
  it('★ final 字段 + 无注入注解 → `持有` + `final: true`', () => {
    const src = `
      @RestController
      @RequiredArgsConstructor
      public class AgentToolController {
        private final StockInfoService stockInfoService;
        private final KlineService klineService;
      }
    `;
    const deps = extractDeps(src, 'AgentToolController');

    const stock = deps.find((d) => d.typeName === 'StockInfoService');
    expect(stock).toBeDefined();
    expect(stock!.via).toBe('持有');
    expect(stock!.name).toBe('stockInfoService');
    // ★★★ 关键断言：final 被记住了 ★★★
    expect(stock!.final).toBe(true);
  });

  it('★ 非 final 字段 → `持有` + 不带 `final`', () => {
    const src = `
      public class PoolService {
        private StockInfoService stockInfoService;
      }
    `;
    const deps = extractDeps(src, 'PoolService');
    const stock = deps.find((d) => d.typeName === 'StockInfoService');
    expect(stock).toBeDefined();
    expect(stock!.via).toBe('持有');
    expect(stock!.final).toBeUndefined();
  });

  it('★ `static final` 常量不是 collaborator（被类型后缀排除）', () => {
    const src = `
      public class PoolService {
        private static final int DEFAULT_DAYS = 30;
      }
    `;
    const deps = extractDeps(src, 'PoolService');
    expect(deps.find((d) => d.typeName === 'int')).toBeUndefined();
  });

  it('★ 有注入注解的字段 → `字段注入`（不是持有）', () => {
    const src = `
      public class PoolService {
        @Autowired
        private StockInfoService stockInfoService;
      }
    `;
    const deps = extractDeps(src, 'PoolService');
    const stock = deps.find((d) => d.typeName === 'StockInfoService');
    expect(stock).toBeDefined();
    expect(stock!.via).toBe('字段注入');
  });

  it('★ 构造参数 → `构造注入`', () => {
    const src = `
      public class PoolService {
        public PoolService(StockInfoService stockInfoService) {}
      }
    `;
    const deps = extractDeps(src, 'PoolService');
    const stock = deps.find((d) => d.typeName === 'StockInfoService');
    expect(stock).toBeDefined();
    expect(stock!.via).toBe('构造注入');
  });

  it('★ 数据载体类型（PO/VO/DTO）不是 collaborator', () => {
    const src = `
      public class PoolService {
        private PoolDetailVO detailVO;
        private AgentChatRequest agentChatRequest;
      }
    `;
    const deps = extractDeps(src, 'PoolService');
    expect(deps.find((d) => d.typeName === 'PoolDetailVO')).toBeUndefined();
    expect(deps.find((d) => d.typeName === 'AgentChatRequest')).toBeUndefined();
  });
});
