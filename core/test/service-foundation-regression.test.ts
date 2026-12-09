import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { buildLinks } from '../src/kernel/scan/links.js';
import { mergeInterfaceImpls } from '../src/kernel/taxonomy/implMerge.js';
import { foldImplsIntoInterfaces } from '../src/kernel/taxonomy/implFold.js';
import { classifyMethods, applyMethodClassification } from '../src/kernel/taxonomy/methodRoles.js';
import { createProfileContext } from '../src/kernel/taxonomy/profiles/index.js';
import { buildChains } from '../src/kernel/taxonomy/chains.js';
import type { CodeUnit, Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v24：**「精简 Service」被判成基础层** —— 回归测试
 * ══════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 要回归的 bug（用户原话）
 * ══════════════════════════════════════════════════════════════
 *
 *   「这个 AttributionBoardServiceImpl.java 为什么被归纳为基础层，
 *     我选择对应的入口，就直接入口层然后到这个支撑层了」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 真实代码形状（简化自 Attribution_Analysis/backend）
 * ══════════════════════════════════════════════════════════════
 *
 *   // AttributionBoardService.java（接口 —— **没有注解**）
 *   public interface AttributionBoardService {
 *     PageResult<AttributionStockVO> stocks(...);
 *   }
 *
 *   // AttributionBoardServiceImpl.java（实现 —— **@Service 在这**）
 *   @Service
 *   public class AttributionBoardServiceImpl implements AttributionBoardService {
 *     private final StockInfoMapper stockInfoMapper;
 *     public PageResult<AttributionStockVO> stocks(...) {
 *       long total = stockInfoMapper.countAttributionStocks(...);   ← 只调 1 个 Mapper
 *       List<AttributionStockRow> rows = stockInfoMapper.selectAttributionStocks(...);
 *       List<AttributionStockVO> list = new ArrayList<>();
 *       for (AttributionStockRow row : rows) list.add(toVO(row));    ← 私有转换方法
 *       return PageResult.of(total, list, p, size);
 *     }
 *     private static AttributionStockVO toVO(AttributionStockRow row) { ... }  ← 私有工具
 *   }
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 病根（三处漏洞叠加）
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **implMerge 不继承 role / 注解**
 *      → `@Service`（fact）只留在 Impl 上，接口只有 `Service$` 命名判定（name）
 *      → fact 降级成 name → 后续允许被推翻
 *
 *   ② **methodTouches 把「调用 Mapper」当成 `direct: ['storage']`**
 *      → `direct` 的原意是「方法体自己对这个资源下命令」（`redis.set(...)`）
 *      → 「调用别人封装好的存储访问」是**使用**，不是**封装**
 *
 *   ③ **方法级汇总按加权多数派推翻类级 role**
 *      → `stocks` → foundation（权重 3）
 *      → `toVO` / `blankToNull` → support（各权重 1）
 *      → 3 : 2 → foundation 胜出 → 整个 Service 变成基础层
 *
 * ★ 后果：画布上「功能层」这一环整个消失，
 *   入口层 → 直接跳到支撑层（foundation 和 support 被归到一起）。
 */

// ══════════════════════════════════════════════════════════
// 测试用的源码 —— 复刻真实工程
// ══════════════════════════════════════════════════════════

const STOCK_INFO_MAPPER = `
package com.attribution.stock.mapper.stock;

import org.apache.ibatis.annotations.Mapper;

@Mapper
public interface StockInfoMapper {
  long countAttributionStocks(String kw, String ind, String ex);
  java.util.List<AttributionStockRow> selectAttributionStocks(
      String kw, String ind, String ex, String sort, boolean asc, int offset, int size);
}
`;

const ATTRIBUTION_STOCK_ROW = `
package com.attribution.stock.mapper.stock;

public class AttributionStockRow {
  private String symbol;
  private String name;
  private String industry;
  private String market;
  private String exchange;
  private String tradeDate;
  private Double close;
  private Double changePct;
  private Double peTtm;
  private Double pb;
  private Double totalMv;
  private Double turnoverRate;
  private Double volumeRatio;

  public String getSymbol() { return symbol; }
  public void setSymbol(String symbol) { this.symbol = symbol; }
  public String getName() { return name; }
  public void setName(String name) { this.name = name; }
  public String getIndustry() { return industry; }
  public void setIndustry(String industry) { this.industry = industry; }
  public String getMarket() { return market; }
  public void setMarket(String market) { this.market = market; }
  public String getExchange() { return exchange; }
  public void setExchange(String exchange) { this.exchange = exchange; }
  public String getTradeDate() { return tradeDate; }
  public void setTradeDate(String tradeDate) { this.tradeDate = tradeDate; }
  public Double getClose() { return close; }
  public void setClose(Double close) { this.close = close; }
  public Double getChangePct() { return changePct; }
  public void setChangePct(Double changePct) { this.changePct = changePct; }
  public Double getPeTtm() { return peTtm; }
  public void setPeTtm(Double peTtm) { this.peTtm = peTtm; }
  public Double getPb() { return pb; }
  public void setPb(Double pb) { this.pb = pb; }
  public Double getTotalMv() { return totalMv; }
  public void setTotalMv(Double totalMv) { this.totalMv = totalMv; }
  public Double getTurnoverRate() { return turnoverRate; }
  public void setTurnoverRate(Double turnoverRate) { this.turnoverRate = turnoverRate; }
  public Double getVolumeRatio() { return volumeRatio; }
  public void setVolumeRatio(Double volumeRatio) { this.volumeRatio = volumeRatio; }
}
`;

const ATTRIBUTION_STOCK_VO = `
package com.attribution.stock.vo.stock;

public class AttributionStockVO {
  private String symbol;
  private String name;
  private String industry;
  private String market;
  private String exchange;
  private String tradeDate;
  private Double close;
  private Double changePct;
  private Double peTtm;
  private Double pb;
  private Double totalMv;
  private Double turnoverRate;
  private Double volumeRatio;

  public String getSymbol() { return symbol; }
  public void setSymbol(String symbol) { this.symbol = symbol; }
  public String getName() { return name; }
  public void setName(String name) { this.name = name; }
  public String getIndustry() { return industry; }
  public void setIndustry(String industry) { this.industry = industry; }
  public String getMarket() { return market; }
  public void setMarket(String market) { this.market = market; }
  public String getExchange() { return exchange; }
  public void setExchange(String exchange) { this.exchange = exchange; }
  public String getTradeDate() { return tradeDate; }
  public void setTradeDate(String tradeDate) { this.tradeDate = tradeDate; }
  public Double getClose() { return close; }
  public void setClose(Double close) { this.close = close; }
  public Double getChangePct() { return changePct; }
  public void setChangePct(Double changePct) { this.changePct = changePct; }
  public Double getPeTtm() { return peTtm; }
  public void setPeTtm(Double peTtm) { this.peTtm = peTtm; }
  public Double getPb() { return pb; }
  public void setPb(Double pb) { this.pb = pb; }
  public Double getTotalMv() { return totalMv; }
  public void setTotalMv(Double totalMv) { this.totalMv = totalMv; }
  public Double getTurnoverRate() { return turnoverRate; }
  public void setTurnoverRate(Double turnoverRate) { this.turnoverRate = turnoverRate; }
  public Double getVolumeRatio() { return volumeRatio; }
  public void setVolumeRatio(Double volumeRatio) { this.volumeRatio = volumeRatio; }
}
`;

const PAGE_RESULT = `
package com.attribution.common.response;

public class PageResult<T> {
  private long total;
  private java.util.List<T> rows;
  private int page;
  private int size;

  public static <T> PageResult<T> of(long total, java.util.List<T> rows, int page, int size) {
    PageResult<T> r = new PageResult<>();
    r.total = total;
    r.rows = rows;
    r.page = page;
    r.size = size;
    return r;
  }
}
`;

/** ★ 接口 —— **没有任何注解**（这是 Spring 最常见的形态）。 */
const ATTRIBUTION_BOARD_SERVICE = `
package com.attribution.stock.service.stock;

import com.attribution.common.response.PageResult;
import com.attribution.stock.vo.stock.AttributionStockVO;

public interface AttributionBoardService {
  PageResult<AttributionStockVO> stocks(
      String keyword, String industry, String exchange,
      String sortBy, int page, int pageSize);
}
`;

/** ★ 实现 —— **`@Service` 在这里**。 */
const ATTRIBUTION_BOARD_SERVICE_IMPL = `
package com.attribution.stock.service.impl.stock;

import org.springframework.stereotype.Service;
import com.attribution.common.response.PageResult;
import com.attribution.stock.mapper.stock.AttributionStockRow;
import com.attribution.stock.mapper.stock.StockInfoMapper;
import com.attribution.stock.service.stock.AttributionBoardService;
import com.attribution.stock.vo.stock.AttributionStockVO;

@Service
public class AttributionBoardServiceImpl implements AttributionBoardService {

  private final StockInfoMapper stockInfoMapper;

  private static final int MAX_PAGE_SIZE = 500;

  @Override
  public PageResult<AttributionStockVO> stocks(
      String keyword, String industry, String exchange,
      String sortBy, int page, int pageSize) {
    int p = Math.max(page, 1);
    int size = Math.min(Math.max(pageSize, 1), MAX_PAGE_SIZE);
    String kw = blankToNull(keyword);
    String ind = blankToNull(industry);
    String ex = blankToNull(exchange);
    String sort = sortBy != null ? sortBy.trim() : "symbol";

    long total = stockInfoMapper.countAttributionStocks(kw, ind, ex);
    List<AttributionStockRow> rows =
        stockInfoMapper.selectAttributionStocks(kw, ind, ex, sort, true, 0, size);

    java.util.List<AttributionStockVO> list = new java.util.ArrayList<>(rows.size());
    for (AttributionStockRow row : rows) {
      list.add(toVO(row));
    }
    return PageResult.of(total, list, p, size);
  }

  private static AttributionStockVO toVO(AttributionStockRow row) {
    AttributionStockVO vo = new AttributionStockVO();
    vo.setSymbol(row.getSymbol());
    vo.setName(row.getName());
    vo.setIndustry(row.getIndustry());
    vo.setMarket(row.getMarket());
    vo.setExchange(row.getExchange());
    vo.setTradeDate(row.getTradeDate());
    vo.setClose(row.getClose());
    vo.setChangePct(row.getChangePct());
    vo.setPeTtm(row.getPeTtm());
    vo.setPb(row.getPb());
    vo.setTotalMv(row.getTotalMv());
    vo.setTurnoverRate(row.getTurnoverRate());
    vo.setVolumeRatio(row.getVolumeRatio());
    return vo;
  }

  private static String blankToNull(String s) {
    if (s == null) return null;
    String t = s.trim();
    return t.isEmpty() ? null : t;
  }
}
`;

const ATTRIBUTION_BOARD_CONTROLLER = `
package com.attribution.stock.controller.board;

import org.springframework.web.bind.annotation.*;
import com.attribution.stock.service.stock.AttributionBoardService;

@RestController
@RequestMapping("/api/board")
public class AttributionBoardController {
  private final AttributionBoardService attributionBoardService;

  @GetMapping("/stocks")
  public Object stocks(
      @RequestParam(required = false) String keyword,
      @RequestParam(required = false) String industry,
      @RequestParam(required = false) String exchange,
      @RequestParam(required = false) String sortBy,
      @RequestParam(defaultValue = "1") int page,
      @RequestParam(defaultValue = "20") int pageSize) {
    return attributionBoardService.stocks(keyword, industry, exchange, sortBy, page, pageSize);
  }
}
`;

// ══════════════════════════════════════════════════════════
// 工具
// ══════════════════════════════════════════════════════════

const ctx = {
  projectId: 'backend',
  root: '/x',
  file: 'x.java',
  modulePaths: [] as { id: string; paths: string[]; projectId?: string }[],
};

function scan(file: string, source: string): CodeUnit {
  const units = javaAdapter.scan(file, source, { ...ctx, file });
  expect(units.length).toBeGreaterThan(0);
  return units[0]!;
}

function scanAll(): CodeUnit[] {
  return [
    scan('StockInfoMapper.java', STOCK_INFO_MAPPER),
    scan('AttributionStockRow.java', ATTRIBUTION_STOCK_ROW),
    scan('AttributionStockVO.java', ATTRIBUTION_STOCK_VO),
    scan('PageResult.java', PAGE_RESULT),
    scan('AttributionBoardService.java', ATTRIBUTION_BOARD_SERVICE),
    scan('AttributionBoardServiceImpl.java', ATTRIBUTION_BOARD_SERVICE_IMPL),
    scan('AttributionBoardController.java', ATTRIBUTION_BOARD_CONTROLLER),
  ];
}

/**
 * ★ 完整流水线 —— 和 `scan/index.ts` 的顺序一致：
 *   扫描 → 建边 → 合并接口实现 → 方法级分类 → 折叠
 */
function fullPipeline(): {
  units: CodeUnit[];
  links: Link[];
  ifaceByImpl: Map<string, string>;
} {
  const units = scanAll();
  const links = buildLinks(units, { dbIds: [] });
  const merged = mergeInterfaceImpls(units, links);

  // ★ 方法级分类（要用合并后的 units —— 接口已拿到实现的方法）
  const entries: Entry[] = [];
  const ctxProfile = createProfileContext(['java']);
  const methodRoles = classifyMethods({
    units,
    entries,
    ctx: ctxProfile,
  });
  applyMethodClassification(units, methodRoles);

  const chains = buildChains({
    links,
    entries,
    units,
    ifaceByImpl: merged.ifaceByImpl,
  });
  const fold = foldImplsIntoInterfaces(units, links, chains, merged.ifaceByImpl);

  return { units: fold.units, links, ifaceByImpl: merged.ifaceByImpl };
}

const findBy = (units: CodeUnit[], suffix: string): CodeUnit =>
  units.find((u) => u.id.endsWith(suffix))!;

// ══════════════════════════════════════════════════════════
// ① 修法 A：implMerge 继承实现的 role —— fact 不能丢
// ══════════════════════════════════════════════════════════

describe('★ v24 修法 A：implMerge 继承实现的 role（@Service 弱提示传递）', () => {
  it('合并后接口继承实现的 @Service roleSource', () => {
    const units = scanAll();
    const links = buildLinks(units, { dbIds: [] });

    const impl = findBy(units, ':AttributionBoardServiceImpl');
    const iface = findBy(units, ':AttributionBoardService');

    // ★ 合并前：实现类来自 @Service（framework-hint），接口不再凭 *Service 后缀猜层
    expect(impl.role.roleSource).toBe('framework-hint');
    expect(impl.role.layer).toBe('function');
    expect(iface.role.supportKind).toBe('unknown');

    mergeInterfaceImpls(units, links);

    // ★★★ 合并后：未决接口继承实现的 @Service 判定 ★★★
    expect(iface.role.layer).toBe('function');
    expect(iface.role.roleSource).toBe('framework-hint');
  });

  it('接口本身有更强注解时 —— 不被实现覆盖', () => {
    // ★ 边界：接口是 @Repository，实现是 @Service（理论上不该发生）
    //   接口的注解更权威 —— 不该被实现覆盖。
    const units = scanAll();
    const links = buildLinks(units, { dbIds: [] });
    const iface = findBy(units, ':AttributionBoardService');

    // ★ 手动把接口设成 fact（模拟它自己有 @Service 之类）
    iface.role = { category: 'component', layer: 'function', roleSource: 'fact' };

    mergeInterfaceImpls(units, links);

    // ★ 接口本来就是 fact → 保持 fact
    expect(iface.role.roleSource).toBe('fact');
  });

  it('实现类没有 fact 角色时 —— 接口保持自己的判定', () => {
    const units = scanAll();
    const links = buildLinks(units, { dbIds: [] });
    const impl = findBy(units, ':AttributionBoardServiceImpl');
    const iface = findBy(units, ':AttributionBoardService');

    // ★ 实现类的 role 降级成 name（模拟没有 @Service）
    impl.role = { category: 'component', layer: 'function', roleSource: 'name' };
    const before = { ...iface.role };

    mergeInterfaceImpls(units, links);

    // ★ 接口不该被一个「约定级」的实现覆盖
    expect(iface.role.roleSource).toBe(before.roleSource);
    expect(iface.role.layer).toBe(before.layer);
  });
});

// ══════════════════════════════════════════════════════════
// ② 修法 B：「调用仓储」不算 direct —— 那是「使用」不是「封装」
// ══════════════════════════════════════════════════════════

describe('★ v24 修法 B：调用 Mapper 是「使用」不是「封装」', () => {
  it('Service 方法调 Mapper —— 不被判成「直接操作 storage」', () => {
    const units = scanAll();
    const links = buildLinks(units, { dbIds: [] });
    mergeInterfaceImpls(units, links);

    const entries: Entry[] = [];
    const methodRoles = classifyMethods({
      units,
      entries,
      ctx: createProfileContext(['java']),
    });

    const ifaceId = findBy(units, ':AttributionBoardService').id;
    const table = methodRoles.get(ifaceId)!;
    const stocks = table['stocks']!;

    // ★★★ 核心断言：`stocks` 必须是**功能层**，不是基础层 ★★★
    expect(stocks.layer).toBe('function');
    expect(stocks.foundationKind).toBeUndefined();
  });

  it('Mapper 自己的方法 —— 仍然是基础层·存储（架构契约不变）', () => {
    const units = scanAll();
    const links = buildLinks(units, { dbIds: [] });
    mergeInterfaceImpls(units, links);

    const methodRoles = classifyMethods({
      units,
      entries: [],
      ctx: createProfileContext(['java']),
    });

    const mapperId = findBy(units, ':StockInfoMapper').id;
    const table = methodRoles.get(mapperId)!;
    const count = table['countAttributionStocks']!;

    // ★ Mapper 是架构契约 —— 访问存储是它的职责
    expect(count.layer).toBe('foundation');
    expect(count.foundationKind).toBe('storage');
  });

  it('直接对资源下命令（redis.set）—— 仍然是「封装」→ 基础层', () => {
    // ★ 修法 B 不能把「真的在封装资源」的形态也改掉。
    const unit = scan(
      'RedisLock.java',
      `
package com.x.common.redis;

import org.springframework.data.redis.core.StringRedisTemplate;

public class RedisLock {
  private final StringRedisTemplate redis;

  public RedisLock(StringRedisTemplate redis) {
    this.redis = redis;
  }

  public void lock(String key) {
    redis.opsForValue().set(key, "1");
  }
}
`,
    );

    const methodRoles = classifyMethods({
      units: [unit],
      entries: [],
      ctx: createProfileContext(['java']),
    });

    const table = methodRoles.get(unit.id)!;
    const lock = table['lock']!;

    // ★ 真的在操作 Redis → 基础层·缓存
    expect(lock.layer).toBe('foundation');
    expect(lock.foundationKind).toBe('cache');
  });
});

// ══════════════════════════════════════════════════════════
// ③ 端到端：画布上「功能层」这一环要存在
// ══════════════════════════════════════════════════════════

describe('★ v24 端到端：入口 → 功能层 → 基础层 三层都在', () => {
  it('Service（接口）是功能层 —— 不是基础层', () => {
    const { units } = fullPipeline();
    const svc = findBy(units, ':AttributionBoardService');

    expect(svc.role.layer).toBe('function');
    expect(svc.role.category).toBe('component');
    // ★ 不是基础层
    expect(svc.role.foundationKind).toBeUndefined();
  });

  it('类级汇总的 dominant 是 function', () => {
    const { units } = fullPipeline();
    const svc = findBy(units, ':AttributionBoardService');

    expect(svc.roleSummary?.dominant).toBe('function');
  });

  it('Mapper 是基础层·存储（没被带偏）', () => {
    const { units } = fullPipeline();
    const mapper = findBy(units, ':StockInfoMapper');

    expect(mapper.role.layer).toBe('foundation');
    expect(mapper.role.foundationKind).toBe('storage');
  });

  it('Controller 是入口层（没被带偏）', () => {
    const { units } = fullPipeline();
    const ctrl = findBy(units, ':AttributionBoardController');

    expect(ctrl.role.layer).toBe('entry');
  });

  it('私有转换方法 toVO —— 是支撑层（纯计算）', () => {
    const { units } = fullPipeline();
    const svc = findBy(units, ':AttributionBoardService');

    // ★ toVO 只做字段搬运 —— 零资源、零业务依赖
    const toVO = svc.methodRoles?.['toVO']!;
    expect(toVO.layer).toBeUndefined();
    expect(toVO.supportKind).toBe('util');
  });

  it('链路三层齐全：入口层 / 功能层 / 基础层', () => {
    const units = scanAll();
    const links = buildLinks(units, { dbIds: [] });
    const merged = mergeInterfaceImpls(units, links);

    const ctrlId = findBy(units, ':AttributionBoardController').id;
    const entries: Entry[] = [
      {
        id: 'e1',
        projectId: 'backend',
        stack: 'java',
        kind: 'http',
        label: 'GET /api/board/stocks',
        path: '/api/board/stocks',
        method: 'GET',
        ownerUnitId: ctrlId,
        handler: 'stocks',
        directUnitIds: [],
      },
    ];

    // ★ 方法级分类要在建链路之前跑
    const methodRoles = classifyMethods({
      units,
      entries,
      ctx: createProfileContext(['java']),
    });
    applyMethodClassification(units, methodRoles);

    const chains = buildChains({
      links,
      entries,
      units,
      ifaceByImpl: merged.ifaceByImpl,
    });

    expect(chains.length).toBeGreaterThan(0);
    const chain = chains[0]!;
    const layers = chain.layers.map((l) => l.layer);

    // ★ 三层都要在
    expect(layers).toContain('entry');
    expect(layers).toContain('function');
    expect(layers).toContain('foundation');

    // ★ 功能层那一环是 AttributionBoardService
    const fnNode = chain.layers.find((l) => l.unitId.endsWith(':AttributionBoardService'));
    expect(fnNode).toBeDefined();
    expect(fnNode!.layer).toBe('function');
  });
});
