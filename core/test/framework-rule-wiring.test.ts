import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { buildLinks } from '../src/kernel/scan/links.js';
import { classifyMethods, applyMethodClassification } from '../src/kernel/taxonomy/methodRoles.js';
import { settleUnclassified } from '../src/kernel/taxonomy/unclassified.js';
import { createProfileContext } from '../src/kernel/taxonomy/profiles/index.js';
import type { CodeUnit, Entry } from '../src/kernel/ir/index.js';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v25：**框架增强规则接线** —— 回归测试
 * ══════════════════════════════════════════════════════════════
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 要回归的三个 bug
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **`@FeignClient` 被判成入口层**
 *
 *     用户原话：
 *       「这里 CollectorClient 应该算入口层吗？
 *         这里是不是实际时 controller 才是入口层然后调用 service 进而调用 Client;
 *         首先是不是应该将 Client 这种 openfeign 规划为基础层用于调用外部资源」
 *
 *     病根：
 *       · `java.ts` 里 `kindFromAnnotations` 硬编码了一份注解表，**漏了 `@FeignClient`**
 *       · `CollectorClient` 判不出 kind → 落到名称规则
 *       · 它的方法上有 `@GetMapping` → 被抽成**入站路由** → 生成 Entry
 *       · `methodRoles.ts` 规则①「是某个 Entry 的 handler」→ 入口层（fact）
 *
 *   ② **出站契约被当成入站路由**
 *
 *     Feign 的 `@GetMapping` 描述的是「我调别人哪个地址」，
 *     不是「别人调我哪个地址」——
 *     它不应该产生 Entry。
 *
 *   ③ **类级注解规则整条链路是断的**
 *
 *     `ctx.annotationRule()` 在内核里**零调用点** ——
 *     规则包写好的注解规则完全没生效。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v25 的修法
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 类级注解 → 角色，统一走 `ctx.annotationRule()`（规则包优先）
 *   ② 出站客户端（`@FeignClient` / `@HttpExchange`）**不产生入站路由**
 *   ③ 出站客户端的类级角色 = `foundation/remote`（来自 `spring.ts` 规则包）
 */

// ══════════════════════════════════════════════════════════
// 测试用的源码 —— 复刻 Attribution_Analysis 的真实形状
// ══════════════════════════════════════════════════════════

const COLLECTOR_CLIENT = `
package com.attribution.collect.client;

import java.util.Map;
import org.springframework.cloud.openfeign.FeignClient;
import org.springframework.web.bind.annotation.GetMapping;

@FeignClient(name = "collector", url = "http://collector:8080")
public interface CollectorClient {

    @GetMapping("/api/collect/services")
    Map<String, Object> services(Integer page, Integer pageSize);

    @GetMapping("/api/collect/health")
    String health();
}
`;

const COLLECTOR_CATALOG = `
package com.attribution.collect.service.support;

import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;
import com.attribution.collect.client.CollectorClient;
import lombok.RequiredArgsConstructor;

@Component
@RequiredArgsConstructor
public class CollectorCatalog {

    private final CollectorClient client;

    public List<Map<String, Object>> fetchItems() {
        Map<String, Object> envelope = client.services(1, 100);
        if (envelope == null) return null;
        return toItemList((List<?>) envelope.get("data"));
    }

    private static List<Map<String, Object>> toItemList(List<?> items) {
        return List.of();
    }
}
`;

const COLLECT_LOG_CONTROLLER = `
package com.attribution.collect.controller;

import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import com.attribution.collect.service.CollectLogService;

@RestController
@RequestMapping("/api/collect/log")
public class CollectLogController {

    private final CollectLogService service;

    @GetMapping("/page")
    public List<String> page() {
        return service.page();
    }
}
`;

const COLLECT_LOG_SERVICE = `
package com.attribution.collect.service;

import java.util.List;
import org.springframework.stereotype.Service;
import com.attribution.collect.mapper.collect.CollectLogMapper;

@Service
public class CollectLogService {

    private final CollectLogMapper mapper;

    public List<String> page() {
        return mapper.selectRecent();
    }
}
`;

const COLLECT_LOG_MAPPER = `
package com.attribution.collect.mapper.collect;

import java.util.List;
import org.apache.ibatis.annotations.Mapper;

@Mapper
public interface CollectLogMapper {
    List<String> selectRecent();
}
`;

const COLLECT_LOG_CONVERTER = `
package com.attribution.collect.converter.collect;

import java.time.OffsetDateTime;
import java.util.List;

import com.attribution.common.response.PageResult;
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
        vo.setStatus(po.getStatus());
        return vo;
    }

    private static String _iso(OffsetDateTime t) {
        return t == null ? null : t.toString();
    }

    public static List<CollectLogVO> toVOList(List<CollectLogPO> pos) {
        return pos == null ? List.of() : pos.stream().map(CollectLogConverter::toVO).toList();
    }
}
`;

const COLLECT_LOG_PO = `
package com.attribution.collect.entity.collect;

import java.time.OffsetDateTime;
import com.baomidou.mybatisplus.annotation.TableName;

@TableName("collect_log")
public class CollectLogPO {
    private Long id;
    private String taskId;
    private String facet;
    private String status;
    private OffsetDateTime createdAt;

    public Long getId() { return id; }
    public String getTaskId() { return taskId; }
    public String getFacet() { return facet; }
    public String getStatus() { return status; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
}
`;

const COLLECT_LOG_VO = `
package com.attribution.collect.vo.collect;

import java.time.OffsetDateTime;

public class CollectLogVO {
    private Long id;
    private String taskId;
    private String facet;
    private String status;
    private OffsetDateTime createdAt;

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getTaskId() { return taskId; }
    public void setTaskId(String taskId) { this.taskId = taskId; }
    public String getFacet() { return facet; }
    public void setFacet(String facet) { this.facet = facet; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public OffsetDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(OffsetDateTime createdAt) { this.createdAt = createdAt; }
}
`;

/** ★ 扫一个 Java 源码文件。 */
function scanOne(file: string, source: string, projectId = 'p1'): CodeUnit {
  const units = javaAdapter.scan(file, source, {
    projectId,
    root: '/root',
    file,
    modulePaths: [],
  });
  const unit = units[0];
  if (!unit) throw new Error(`scan failed: ${file}`);
  return unit;
}

/** ★ 扫多个文件 + 建链 + 做方法级分类。 */
function scanAll(sources: { file: string; source: string }[]): {
  units: CodeUnit[];
  entries: Entry[];
} {
  const units = sources.map((s) => scanOne(s.file, s.source));
  const links = buildLinks(units);
  const entries = javaAdapter
    .findEntries(sources[0]!.file, sources[0]!.source, {
      projectId: 'p1',
      root: '/root',
      file: sources[0]!.file,
      modulePaths: [],
    })
    .map((e) => ({ ...e, stack: 'java' })) as Entry[];

  const ctx = createProfileContext(['java']);
  const methodRoles = classifyMethods({ units, entries, ctx });
  applyMethodClassification(units, methodRoles);
  return { units, entries };
}

describe('v25 框架增强规则接线', () => {
  // ══════════════════════════════════════════════════════════
  // ① @FeignClient → 基础层·远程
  // ══════════════════════════════════════════════════════════
  describe('@FeignClient 接口', () => {
    const unit = scanOne(
      'backend/attribution-collect/src/main/java/com/attribution/collect/client/CollectorClient.java',
      COLLECTOR_CLIENT,
    );

    it('判成基础层·远程（foundation/remote）', () => {
      expect(unit.role.layer).toBe('foundation');
      expect(unit.role.foundationKind).toBe('remote');
    });

    it('角色来源是 fact（注解硬事实，不可被纠正）', () => {
      expect(unit.role.roleSource).toBe('fact');
    });

    it('不是入口层', () => {
      expect(unit.role.layer).not.toBe('entry');
    });
  });

  // ══════════════════════════════════════════════════════════
  // ② 出站契约不产生入站路由
  // ══════════════════════════════════════════════════════════
  describe('Feign 的 @GetMapping', () => {
    it('不生成入站路由', () => {
      const unit = scanOne(
        'backend/attribution-collect/src/main/java/com/attribution/collect/client/CollectorClient.java',
        COLLECTOR_CLIENT,
      );
      expect(unit.routes).toBeUndefined();
    });

    it('不产生 Entry', () => {
      const entries = javaAdapter.findEntries(
        'backend/attribution-collect/src/main/java/com/attribution/collect/client/CollectorClient.java',
        COLLECTOR_CLIENT,
        {
          projectId: 'p1',
          root: '/root',
          file: 'x.java',
          modulePaths: [],
        },
      );
      expect(entries).toHaveLength(0);
    });
  });

  // ══════════════════════════════════════════════════════════
  // ③ Controller 仍然是入口层（增强规则没把正常的东西弄坏）
  // ══════════════════════════════════════════════════════════
  describe('正常的三层链路', () => {
    const { units } = scanAll([
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/controller/CollectLogController.java',
        source: COLLECT_LOG_CONTROLLER,
      },
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/service/CollectLogService.java',
        source: COLLECT_LOG_SERVICE,
      },
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/mapper/collect/CollectLogMapper.java',
        source: COLLECT_LOG_MAPPER,
      },
    ]);

    it('Controller → 入口层', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectLogController'))!;
      expect(u.role.layer).toBe('entry');
    });

    it('Service → 功能层', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectLogService'))!;
      expect(u.role.layer).toBe('function');
    });

    it('Mapper → 基础层·存储', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectLogMapper'))!;
      expect(u.role.layer).toBe('foundation');
      expect(u.role.foundationKind).toBe('storage');
    });
  });

  // ══════════════════════════════════════════════════════════
  // ④ CollectorCatalog —— 用户点 fetchItems 时不该看到入口层
  // ══════════════════════════════════════════════════════════
  describe('CollectorCatalog（@Component，调用 Feign 客户端）', () => {
    const { units } = scanAll([
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/service/support/CollectorCatalog.java',
        source: COLLECTOR_CATALOG,
      },
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/client/CollectorClient.java',
        source: COLLECTOR_CLIENT,
      },
    ]);

    it('不是入口层（它不是 Controller）', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectorCatalog'))!;
      expect(u.role.layer).not.toBe('entry');
    });

    it('Feign 客户端在链路上是基础层·远程', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectorClient'))!;
      expect(u.role.layer).toBe('foundation');
      expect(u.role.foundationKind).toBe('remote');
    });
  });

  // ══════════════════════════════════════════════════════════
  // ⑤ Converter → 支撑层（不是功能层）
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 病根（用户原话：「converter 应该不能为功能层而是支撑层」）：
  //
  //     `CollectLogPO` 有 `@TableName("collect_log")`
  //     → `isStorageLike` 判它是「仓储」
  //     → Converter 的 `toVO(po)` → `held: ['storage']`
  //     → 「使用基础设施」→ 判成**功能层** ❌
  //
  //   ★ 但 PO 是**数据载体**（表的一行），不是「访问表的那个东西」。
  //     访问表的是 Mapper / Repository。
  describe('Converter（PO → VO 纯转换）', () => {
    const { units } = scanAll([
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/converter/collect/CollectLogConverter.java',
        source: COLLECT_LOG_CONVERTER,
      },
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/entity/collect/CollectLogPO.java',
        source: COLLECT_LOG_PO,
      },
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/vo/collect/CollectLogVO.java',
        source: COLLECT_LOG_VO,
      },
    ]);

    it('是支撑层（support），不是功能层', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectLogConverter'))!;
      expect(u.role.category).toBe('support');
      expect(u.role.layer).not.toBe('function');
    });

    it('支撑层细分是 util（工具/转换）', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectLogConverter'))!;
      expect(u.role.supportKind).toBe('util');
    });

    it('每个方法都是支撑层（不是功能层）', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectLogConverter'))!;
      for (const [name, mr] of Object.entries(u.methodRoles ?? {})) {
        expect(mr.layer, `方法 ${name} 不该是功能层`).not.toBe('function');
      }
    });
  });

  // ══════════════════════════════════════════════════════════
  // ⑥ 数据体（PO / VO）→ data，不占层
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 它们的方法全是 getter/setter ——
  //     方法级判成「零外部依赖（纯计算）」→ 支撑层·util
  //     → 汇总会把类级 role 覆盖成 `support/util` ❌
  //
  //   ★ 但 PO / VO 是**层间流动的数据载体**，不是支撑层。
  describe('数据体（PO / VO）', () => {
    const { units } = scanAll([
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/entity/collect/CollectLogPO.java',
        source: COLLECT_LOG_PO,
      },
      {
        file: 'backend/attribution-collect/src/main/java/com/attribution/collect/vo/collect/CollectLogVO.java',
        source: COLLECT_LOG_VO,
      },
    ]);

    it('PO → 数据体（category=data，不占层）', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectLogPO'))!;
      expect(u.role.category).toBe('data');
      expect(u.role.layer).toBeUndefined();
    });

    it('VO → 数据体（category=data，不占层）', () => {
      const u = units.find((x) => x.fqn.endsWith('CollectLogVO'))!;
      expect(u.role.category).toBe('data');
      expect(u.role.layer).toBeUndefined();
    });
  });

  // ══════════════════════════════════════════════════════════
  // ⑦ 未分类 —— 判不出就进「未分类」目录（宁缺毋滥）
  // ══════════════════════════════════════════════════════════
  //
  //   用户原话：
  //     「如果有存在可能分类不准的，不应该随意分类，
  //       而是增加一个未分类目录，专门收纳分类规则无法分类的对象或者类等、
  //       后续让 agent 来分类划分而不是乱分类，宁缺毋滥」
  describe('未分类结算', () => {
    it('判不出层归属的单元 → category=unclassified', () => {
      // ── 一个没有任何线索的类 ──
      //   没有注解、名字没有后缀规律、没有调用者、没有资源
      //   → 所有判定路径都空 → 真的判不出来
      const mystery = `
package com.attribution.mystery;

public class MysteryThing {
    public void doIt() {
        System.out.println("x");
    }
}
`;
      const unit = scanOne('backend/x/src/main/java/com/attribution/mystery/MysteryThing.java', mystery);
      // ── 先跑一遍完整判定，再结算 ──
      const ctx = createProfileContext(['java']);
      const methodRoles = classifyMethods({ units: [unit], entries: [], ctx });
      applyMethodClassification([unit], methodRoles);
      settleUnclassified([unit]);

      expect(unit.role.category).toBe('unclassified');
      expect(unit.role.layer).toBeUndefined();
    });

    it('有结论的单元不被改成未分类（宁缺毋滥，不误伤）', () => {
      const unit = scanOne(
        'backend/attribution-collect/src/main/java/com/attribution/collect/client/CollectorClient.java',
        COLLECTOR_CLIENT,
      );
      const ctx = createProfileContext(['java']);
      const methodRoles = classifyMethods({ units: [unit], entries: [], ctx });
      applyMethodClassification([unit], methodRoles);
      settleUnclassified([unit]);

      // ★ Feign 客户端有明确结论 —— 不能被推进未分类
      expect(unit.role.category).toBe('component');
      expect(unit.role.layer).toBe('foundation');
    });

    it('结算是幂等的（不会重复计数）', () => {
      const unit = scanOne('backend/x/src/main/java/com/attribution/mystery/MysteryThing.java', `
package com.attribution.mystery;

public class MysteryThing {
    public void doIt() {}
}
`);
      const ctx = createProfileContext(['java']);
      const methodRoles = classifyMethods({ units: [unit], entries: [], ctx });
      applyMethodClassification([unit], methodRoles);

      expect(settleUnclassified([unit])).toBe(1);
      expect(settleUnclassified([unit])).toBe(0);
    });
  });
});
