import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { buildLinks } from '../src/kernel/scan/links.js';
import { mergeInterfaceImpls } from '../src/kernel/taxonomy/implMerge.js';
import { foldImplsIntoInterfaces } from '../src/kernel/taxonomy/implFold.js';
import { classifyMethods, applyMethodClassification } from '../src/kernel/taxonomy/methodRoles.js';
import { createProfileContext } from '../src/kernel/taxonomy/profiles/index.js';
import { buildChains } from '../src/kernel/taxonomy/chains.js';
import { settleUnclassified } from '../src/kernel/taxonomy/unclassified.js';
import type { CodeUnit, Entry } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v27：**三条分类硬规矩** —— 回归测试
 * ══════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 规矩 1：Converter 必须是**支撑层**，不是功能层
 * ══════════════════════════════════════════════════════════════
 *
 *   用户原话：
 *     「1. converter 应该不能为功能层而是支撑层」
 *
 *   ★ 真实代码形状（简化自 Attribution_Analysis/backend）：
 *     CollectLogConverter —— 静态工具类，PO → VO 纯转换
 *
 *   ★ 为什么它不能是功能层：
 *     它的方法是**纯计算**（`po.getXxx()` → `vo.setXxx()`），
 *     **零 IO**、零外部依赖 —— 它不「在某一层干活」，
 *     它是**帮别人干活**的横切能力 → 支撑层·util。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 规矩 2：@FeignClient 必须是**基础层·远程**，不是入口层
 * ══════════════════════════════════════════════════════════════
 *
 *   用户原话：
 *     「2. client 不应该为入口层而是基础层；
 *       这里是不是实际时 controller 才是入口层
 *       然后调用 service 进而调用 Client」
 *
 *   ★ 真实代码形状：
 *     CollectorClient —— `@FeignClient` 接口，
 *     方法上有 `@GetMapping` / `@PostMapping`
 *     —— 但那是**出站**契约，不是入站路由！
 *
 *   ★ 关键：`@FeignClient` 的 `@GetMapping` 是「我调别人」，
 *     `@RestController` 的 `@GetMapping` 是「别人调我」。
 *     方向相反，层位也相反。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 规矩 3：判不出的归**未分类**，不乱分类
 * ══════════════════════════════════════════════════════════════
 *
 *   用户原话：
 *     「3. 如果有存在可能分类不准的，不应该随意分类，
 *       而是增加一个未分类目录，专门收纳分类规则无法分类的对象或者类等、
 *       后续让 agent 来分类划分而不是乱分类，宁缺毋滥」
 */

// ══════════════════════════════════════════════════════════
// 测试用的源码 —— 复刻真实工程
// ══════════════════════════════════════════════════════════

/** ★ PO —— 数据体。 */
const COLLECT_LOG_PO = `
package com.attribution.collect.entity.collect;

public class CollectLogPO {
  private String taskId;
  private String facet;
  private String name;
  private String kind;
  private String mode;
  private String status;
  private Long total;
  private Long done;

  public String getTaskId() { return taskId; }
  public void setTaskId(String taskId) { this.taskId = taskId; }
  public String getFacet() { return facet; }
  public void setFacet(String facet) { this.facet = facet; }
  public String getName() { return name; }
  public void setName(String name) { this.name = name; }
  public String getKind() { return kind; }
  public void setKind(String kind) { this.kind = kind; }
  public String getMode() { return mode; }
  public void setMode(String mode) { this.mode = mode; }
  public String getStatus() { return status; }
  public void setStatus(String status) { this.status = status; }
  public Long getTotal() { return total; }
  public void setTotal(Long total) { this.total = total; }
  public Long getDone() { return done; }
  public void setDone(Long done) { this.done = done; }
}
`;

/** ★ VO —— 数据体。 */
const COLLECT_LOG_VO = `
package com.attribution.collect.vo.collect;

public class CollectLogVO {
  private String taskId;
  private String facet;
  private String name;
  private String kind;
  private String mode;
  private String status;
  private Long total;
  private Long done;

  public String getTaskId() { return taskId; }
  public void setTaskId(String taskId) { this.taskId = taskId; }
  public String getFacet() { return facet; }
  public void setFacet(String facet) { this.facet = facet; }
  public String getName() { return name; }
  public void setName(String name) { this.name = name; }
  public String getKind() { return kind; }
  public void setKind(String kind) { this.kind = kind; }
  public String getMode() { return mode; }
  public void setMode(String mode) { this.mode = mode; }
  public String getStatus() { return status; }
  public void setStatus(String status) { this.status = status; }
  public Long getTotal() { return total; }
  public void setTotal(Long total) { this.total = total; }
  public Long getDone() { return done; }
  public void setDone(Long done) { this.done = done; }
}
`;

/**
 * ★★★ 规矩 1 的主角：**静态转换器** ★★★
 *
 *   ★ 真实形状（简化自 CollectLogConverter.java）：
 *     · final class + 私有构造器
 *     · 方法全是 static
 *     · 纯 PO → VO 字段搬运，零 IO
 */
const COLLECT_LOG_CONVERTER = `
package com.attribution.collect.converter.collect;

import java.util.List;
import com.attribution.collect.entity.collect.CollectLogPO;
import com.attribution.collect.vo.collect.CollectLogVO;

public final class CollectLogConverter {

  private CollectLogConverter() {
  }

  public static CollectLogVO toVO(CollectLogPO po) {
    if (po == null) return null;
    CollectLogVO vo = new CollectLogVO();
    vo.setTaskId(po.getTaskId());
    vo.setFacet(po.getFacet());
    vo.setName(po.getName());
    vo.setKind(po.getKind());
    vo.setMode(po.getMode());
    vo.setStatus(po.getStatus());
    vo.setTotal(po.getTotal());
    vo.setDone(po.getDone());
    return vo;
  }

  public static List<CollectLogVO> toVOList(List<CollectLogPO> pos) {
    return pos == null ? List.of() : pos.stream().map(CollectLogConverter::toVO).toList();
  }
}
`;

/**
 * ★★★ 规矩 2 的主角：**@FeignClient 接口** ★★★
 *
 *   ★ 真实形状（简化自 CollectorClient.java）：
 *     · `@FeignClient` 接口
 *     · 方法上有 `@GetMapping` / `@PostMapping`（**出站**契约）
 *     · 返回 `Map<String, Object>`（原始信封，不定义 DTO）
 */
const COLLECTOR_CLIENT = `
package com.attribution.collect.client;

import java.util.Map;
import org.springframework.cloud.openfeign.FeignClient;
import org.springframework.web.bind.annotation.*;

@FeignClient(name = "collector", url = "\${collector.base-url:http://localhost:8001}")
public interface CollectorClient {

  @GetMapping("/api/collect/services")
  Map<String, Object> services(
      @RequestParam(value = "page", required = false, defaultValue = "1") Integer page);

  @PostMapping("/api/collect/tasks/{facet}/{name}")
  Map<String, Object> createTask(
      @PathVariable("facet") String facet,
      @PathVariable("name") String name,
      @RequestBody Map<String, Object> body);
}
`;

/** ★ Service —— 功能层。 */
const COLLECT_LOG_SERVICE = `
package com.attribution.collect.service;

import org.springframework.stereotype.Service;
import java.util.List;
import com.attribution.collect.entity.collect.CollectLogPO;
import com.attribution.collect.vo.collect.CollectLogVO;
import com.attribution.collect.converter.collect.CollectLogConverter;
import com.attribution.collect.mapper.collect.CollectLogMapper;

@Service
public class CollectLogService {
  private final CollectLogMapper collectLogMapper;

  public CollectLogService(CollectLogMapper collectLogMapper) {
    this.collectLogMapper = collectLogMapper;
  }

  public List<CollectLogVO> page(String name) {
    List<CollectLogPO> rows = collectLogMapper.selectByName(name);
    return CollectLogConverter.toVOList(rows);
  }
}
`;

/** ★ Mapper —— 基础层·存储。 */
const COLLECT_LOG_MAPPER = `
package com.attribution.collect.mapper.collect;

import org.apache.ibatis.annotations.Mapper;
import java.util.List;
import com.attribution.collect.entity.collect.CollectLogPO;

@Mapper
public interface CollectLogMapper {
  List<CollectLogPO> selectByName(String name);
}
`;

/** ★ Controller —— 入口层。 */
const COLLECT_LOG_CONTROLLER = `
package com.attribution.collect.controller;

import org.springframework.web.bind.annotation.*;
import java.util.List;
import com.attribution.collect.service.CollectLogService;
import com.attribution.collect.vo.collect.CollectLogVO;

@RestController
@RequestMapping("/api/collect-logs")
public class CollectLogController {
  private final CollectLogService collectLogService;

  public CollectLogController(CollectLogService collectLogService) {
    this.collectLogService = collectLogService;
  }

  @GetMapping
  public List<CollectLogVO> page(@RequestParam(required = false) String name) {
    return collectLogService.page(name);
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
    scan('CollectLogPO.java', COLLECT_LOG_PO),
    scan('CollectLogVO.java', COLLECT_LOG_VO),
    scan('CollectLogConverter.java', COLLECT_LOG_CONVERTER),
    scan('CollectorClient.java', COLLECTOR_CLIENT),
    scan('CollectLogMapper.java', COLLECT_LOG_MAPPER),
    scan('CollectLogService.java', COLLECT_LOG_SERVICE),
    scan('CollectLogController.java', COLLECT_LOG_CONTROLLER),
  ];
}

/** ★ 完整流水线 —— 和 `scan/index.ts` 的顺序一致。 */
function fullPipeline(extra: CodeUnit[] = []): { units: CodeUnit[]; links: Link[]; entries: Entry[] } {
  const units = [...extra, ...scanAll()];
  const links = buildLinks(units, { dbIds: [] });
  const merged = mergeInterfaceImpls(units, links);

  const entries: Entry[] = [];
  const ctxProfile = createProfileContext(['java']);
  const methodRoles = classifyMethods({ units, entries, ctx: ctxProfile });
  applyMethodClassification(units, methodRoles);

  const chains = buildChains({ links, entries, units, ifaceByImpl: merged.ifaceByImpl });
  const fold = foldImplsIntoInterfaces(units, links, chains, merged.ifaceByImpl);

  // ★ 最后一步 —— 判不出的归未分类
  settleUnclassified(fold.units);

  return { units: fold.units, links, entries };
}

const findBy = (units: CodeUnit[], suffix: string): CodeUnit =>
  units.find((u) => u.id.endsWith(suffix))!;

// ══════════════════════════════════════════════════════════
// 规矩 1：Converter → 支撑层
// ══════════════════════════════════════════════════════════

describe('★ v27 规矩 1：Converter 必须是**支撑层**（不是功能层）', () => {
  it('★ Converter 的 category 是 support，不是 function', () => {
    const { units } = fullPipeline();
    const conv = findBy(units, ':CollectLogConverter');

    expect(conv.role.category).toBe('support');
    expect(conv.role.layer).toBeUndefined(); // ★ 不占层
    expect(conv.role.supportKind).toBe('util');
  });

  it('★ Converter **不能**是功能层', () => {
    const { units } = fullPipeline();
    const conv = findBy(units, ':CollectLogConverter');
    expect(conv.role.layer).not.toBe('function');
    expect(conv.role.layer).not.toBe('foundation');
  });

  it('★ Converter 不产生**入口**', () => {
    const { units } = fullPipeline();
    const conv = findBy(units, ':CollectLogConverter');
    expect(conv.role.layer).not.toBe('entry');
  });
});

// ══════════════════════════════════════════════════════════
// 规矩 2：@FeignClient → 基础层·远程
// ══════════════════════════════════════════════════════════

describe('★ v27 规矩 2：@FeignClient 必须是**基础层·远程**（不是入口层）', () => {
  it('★ FeignClient 的 layer 是 foundation', () => {
    const { units } = fullPipeline();
    const client = findBy(units, ':CollectorClient');

    expect(client.role.layer).toBe('foundation');
    expect(client.role.foundationKind).toBe('remote');
    expect(client.role.roleSource).toBe('fact'); // ★ 注解是硬事实
  });

  it('★ FeignClient **不能**是入口层', () => {
    const { units } = fullPipeline();
    const client = findBy(units, ':CollectorClient');
    expect(client.role.layer).not.toBe('entry');
    expect(client.role.category).not.toBe('data');
  });

  it('★ FeignClient 的 `@GetMapping` **不产生入口**（出站 ≠ 入站）', () => {
    // ★ 扫描期就该挡掉 —— `findEntries` 对出站客户端直接返回 []
    const client = scan('CollectorClient.java', COLLECTOR_CLIENT);
    const entries = javaAdapter.findEntries('CollectorClient.java', COLLECTOR_CLIENT, {
      ...ctx,
      file: 'CollectorClient.java',
    });
    expect(entries).toHaveLength(0);

    // ★ 而且它自己不能被判成入口层
    expect(client.role.layer).not.toBe('entry');
  });
});

// ══════════════════════════════════════════════════════════
// 规矩 3：判不出的 → 未分类
// ══════════════════════════════════════════════════════════

describe('★ v27 规矩 3：判不出的归**未分类**（宁缺毋滥）', () => {
  it('★ 一个什么线索都没有的类 → 未分类', () => {
    // ★ 没有注解、名字也不像任何约定 → 三条路径都给不出结论
    const mystery = scan('Mystery.java', `
package com.attribution.collect.weird;

public class Mystery {
  public void doIt(int a) {
    int b = a + 1;
    if (b > 0) System.out.println(b);
  }
}
`);
    const { units } = fullPipeline([mystery]);

    const m = findBy(units, ':Mystery');
    expect(m.role.category).toBe('unclassified');
    expect(m.role.layer).toBeUndefined();
  });

  it('★ 未分类的单元**不占任何层**', () => {
    const { units } = fullPipeline();
    for (const u of units) {
      if (u.role.category !== 'unclassified') continue;
      expect(u.role.layer).toBeUndefined();
      expect(u.role.foundationKind).toBeUndefined();
      expect(u.role.supportKind).toBeUndefined();
    }
  });

  it('★ 有结论的单元**不能**被归入未分类', () => {
    const { units } = fullPipeline();
    const expected: Record<string, string> = {
      ':CollectLogConverter': 'support',
      ':CollectorClient': 'component',
      ':CollectLogMapper': 'component',
      ':CollectLogService': 'component',
      ':CollectLogController': 'component',
    };
    for (const [suffix, category] of Object.entries(expected)) {
      const u = findBy(units, suffix);
      expect(u.role.category).toBe(category);
    }
  });
});

// ══════════════════════════════════════════════════════════
// 规矩 4：**调用基础层 ≠ 编排业务**（CollectorCatalog 的真实案例）
// ══════════════════════════════════════════════════════════

/**
 * ★ 真实形状（简化自 CollectorCatalog.java）：
 *   · `@Component`（**不给层** —— 只给 kind='support'）
 *   · 在 `service/support/` 包里
 *   · 持有 `CollectorClient`（基础层·远程），包一层异常兜底
 *
 * ★ 用户原话：
 *   「这里我点击 fetchItems，会显示对应的入口层的 CollectorClient …」
 *   —— 说明它被当成功能层了。
 */
const COLLECTOR_CATALOG = `
package com.attribution.collect.service.support;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import com.attribution.collect.client.CollectorClient;

@Component
public class CollectorCatalog {

  private static final Logger log = LoggerFactory.getLogger(CollectorCatalog.class);

  private final CollectorClient client;

  public CollectorCatalog(CollectorClient client) {
    this.client = client;
  }

  public List<Map<String, Object>> fetchItems() {
    Map<String, Object> envelope;
    try {
      envelope = client.services(1, 100);
    } catch (Exception e) {
      log.warn("拉取 collector 目录失败: {}", e.toString());
      return null;
    }
    if (envelope == null) return null;
    return toItemList(envelope.get("data"));
  }

  private List<Map<String, Object>> toItemList(Object dataObj) {
    return new ArrayList<>();
  }
}
`;

describe('★ v27 规矩 4：调用基础层 ≠ 编排业务', () => {
  it('★ `CollectorCatalog`（@Component + 只调远程）→ **支撑层**，不是功能层', () => {
    const catalog = scan('CollectorCatalog.java', COLLECTOR_CATALOG);
    const units = [catalog, ...scanAll()];
    const links = buildLinks(units, { dbIds: [] });
    const merged = mergeInterfaceImpls(units, links);
    const entries: Entry[] = [];
    const ctxProfile = createProfileContext(['java']);
    const methodRoles = classifyMethods({ units, entries, ctx: ctxProfile });
    applyMethodClassification(units, methodRoles);
    const chains = buildChains({ links, entries, units, ifaceByImpl: merged.ifaceByImpl });
    const fold = foldImplsIntoInterfaces(units, links, chains, merged.ifaceByImpl);
    settleUnclassified(fold.units);

    const cat = fold.units.find((u) => u.id.endsWith(':CollectorCatalog'))!;
    expect(cat.role.category).toBe('support');
    expect(cat.role.supportKind).toBe('util');
    expect(cat.role.layer).toBeUndefined();
  });

  it('★ `CollectorClient` 的方法 → **基础层·远程**（不是功能层）', () => {
    const units = [scan('CollectorCatalog.java', COLLECTOR_CATALOG), ...scanAll()];
    const links = buildLinks(units, { dbIds: [] });
    const merged = mergeInterfaceImpls(units, links);
    const entries: Entry[] = [];
    const ctxProfile = createProfileContext(['java']);
    const methodRoles = classifyMethods({ units, entries, ctx: ctxProfile });

    const clientRoles = methodRoles.get(findBy(units, ':CollectorClient').id)!;
    const svc = clientRoles['services']!;
    expect(svc.layer).toBe('foundation');
    expect(svc.foundationKind).toBe('remote');
    expect(svc.roleSource).toBe('fact');
  });

  it('★ `@Service` 的类即使只调基础层 → **仍然是功能层**', () => {
    //   ★ 类级注解事实优先 —— 拓扑推断不能推翻注解。
    const units = scanAll();
    const links = buildLinks(units, { dbIds: [] });
    const merged = mergeInterfaceImpls(units, links);
    const entries: Entry[] = [];
    const ctxProfile = createProfileContext(['java']);
    const methodRoles = classifyMethods({ units, entries, ctx: ctxProfile });

    const svcRoles = methodRoles.get(findBy(units, ':CollectLogService').id)!;
    //   `page()` 调 Mapper（基础层）→ 靠 `@Service` 的类级事实兜住
    expect(svcRoles['page']!.layer).toBe('function');
  });
});
