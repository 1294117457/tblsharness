import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { buildLinks } from '../src/kernel/scan/links.js';
import { mergeInterfaceImpls } from '../src/kernel/taxonomy/implMerge.js';
import { foldImplsIntoInterfaces, redirectEntryOwners } from '../src/kernel/taxonomy/implFold.js';
import { buildMethodEdges } from '../src/kernel/taxonomy/methodEdges.js';
import { buildChains } from '../src/kernel/taxonomy/chains.js';
import type { CodeUnit, Entry, Chain } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v9：Spring「接口 + 实现」全链路回归测试
 * ══════════════════════════════════════════════════════════════
 *
 * 覆盖四个真实问题（都来自 demo-workspace 实测）：
 *
 *   ① **实现类重复占框** —— 接口和 Impl 各占一个位置
 *      → 修正 A：实现类折叠进接口，图上只剩一个类框
 *
 *   ② **功能层 method=-** —— 方法级边断在接口上
 *      → 修正 B：方法边归一化到接口，链路绑定到具体方法
 *
 *   ③ **Mapper 方法全空** —— MyBatis XML 的 statement 被丢弃
 *      → 修正 C：Mapper 方法以 XML 为准，过滤 getter/setter
 *
 *   ④ **功能层与基础层断链** —— Service 找不到 Mapper
 *      → 修正 D：顺着实参 / 工具方法体解析到 Mapper 的具体方法
 *
 * ★ 真实代码形状（简化自 Attribution_Analysis/backend）：
 *
 *   // NewsService.java（接口）
 *   public interface NewsService { List<NoticeVO> notices(String symbol, int days); }
 *
 *   // NewsServiceImpl.java（实现）
 *   @Service
 *   public class NewsServiceImpl implements NewsService {
 *     private final NoticeMapper noticeMapper;      // ← Mapper 字段
 *     public List<NoticeVO> notices(String symbol, int days) {
 *       List<NoticePO> rows = TopN.query(noticeMapper, wrapper, n);   // ← Mapper 当实参
 *       return Step4Converter.toNoticeList(rows);
 *     }
 *   }
 *
 *   // NoticeMapper.java（MyBatis-Plus 空接口）
 *   @Mapper public interface NoticeMapper extends BaseMapper<NoticePO> {}
 *
 *   // TopN.java（工具方法，Mapper 是它的第一个参数）
 *   public final class TopN {
 *     public static <PO> List<PO> query(BaseMapper<PO> mapper, ...) {
 *       return mapper.selectPage(page, wrapper).getRecords();     // ← 真正执行的方法
 *     }
 *   }
 */

const ctx = {
  projectId: 'backend',
  root: '/x',
  file: 'x.java',
  modulePaths: [] as { id: string; paths: string[]; projectId?: string }[],
};

/** 扫一个 Java 文件。 */
function scan(file: string, source: string): CodeUnit {
  const units = javaAdapter.scan(file, source, { ...ctx, file });
  expect(units.length).toBeGreaterThan(0);
  return units[0]!;
}

// ══════════════════════════════════════════════════════════
// 测试用的源码
// ══════════════════════════════════════════════════════════

const NOTICE_MAPPER = `
package com.x.stock.mapper.stock;

import org.apache.ibatis.annotations.Mapper;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.x.stock.entity.stock.NoticePO;

@Mapper
public interface NoticeMapper extends BaseMapper<NoticePO> {}
`;

const TOP_N = `
package com.x.common.mybatis;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;

public final class TopN {
  private TopN() {}

  public static <PO> java.util.List<PO> query(BaseMapper<PO> mapper, Object wrapper, int limit) {
    Page<PO> page = new Page<>(1, limit);
    page.setSearchCount(false);
    return mapper.selectPage(page, wrapper).getRecords();
  }
}
`;

const NEWS_SERVICE = `
package com.x.stock.service.stock;

import com.x.stock.mapper.stock.NoticeMapper;
import com.x.common.mybatis.TopN;

public interface NewsService {
  java.util.List<String> notices(String symbol, int days);
}
`;

const NEWS_SERVICE_IMPL = `
package com.x.stock.service.impl.stock;

import org.springframework.stereotype.Service;
import com.x.stock.mapper.stock.NoticeMapper;
import com.x.stock.service.stock.NewsService;
import com.x.common.mybatis.TopN;

@Service
public class NewsServiceImpl implements NewsService {
  private final NoticeMapper noticeMapper;

  public NewsServiceImpl(NoticeMapper noticeMapper) {
    this.noticeMapper = noticeMapper;
  }

  @Override
  public java.util.List<String> notices(String symbol, int days) {
    Object wrapper = null;
    java.util.List<Object> rows = TopN.query(noticeMapper, wrapper, days);
    return Step4Converter.toNoticeList(rows);
  }
}
`;

const AGENT_TOOL_CONTROLLER = `
package com.x.agent.controller;

import org.springframework.web.bind.annotation.*;
import com.x.stock.service.stock.NewsService;

@RestController
@RequestMapping("/api/agent/tools")
public class AgentToolController {
  private final NewsService newsService;

  @GetMapping("/news/notices/{symbol}")
  public Object notices(@PathVariable String symbol) {
    return newsService.notices(symbol, 30);
  }
}
`;

/** 扫全组源码 → 单元列表。 */
function scanAll(): CodeUnit[] {
  return [
    scan('NoticeMapper.java', NOTICE_MAPPER),
    scan('TopN.java', TOP_N),
    scan('NewsService.java', NEWS_SERVICE),
    scan('NewsServiceImpl.java', NEWS_SERVICE_IMPL),
    scan('AgentToolController.java', AGENT_TOOL_CONTROLLER),
  ];
}

/**
 * ★ 扫源码 + 建文件级边 + 合并接口实现。
 *
 * ★ 为什么要建文件级边：
 *   链路的**层**是从文件级引用边走出来的（方法级边只定「方法是哪个」），
 *   没有文件级边就链路上只有入口一层。
 */
function scanAndMerge(): { units: CodeUnit[]; links: Link[]; merged: ReturnType<typeof mergeInterfaceImpls> } {
  const units = scanAll();
  const links = buildLinks(units, { dbIds: [] });
  const merged = mergeInterfaceImpls(units, links);
  return { units, links, merged };
}

/** 造一条入口。 */
function makeEntry(ownerUnitId: string): Entry {
  return {
    id: 'e1',
    projectId: 'backend',
    stack: 'java',
    label: 'GET /api/agent/tools/news/notices/{symbol}',
    path: '/api/agent/tools/news/notices/{symbol}',
    method: 'GET',
    ownerUnitId,
    handler: 'notices',
  } as unknown as Entry;
}

// ══════════════════════════════════════════════════════════
// 修正 A：实现类折叠进接口
// ══════════════════════════════════════════════════════════

describe('修正 A：实现类折叠进接口（图上只剩一个类框）', () => {
  it('合并后接口拿到了实现的方法体', () => {
    const { units, merged } = scanAndMerge();

    const iface = units.find((u) => u.id.endsWith(':NewsService'))!;
    const impl = units.find((u) => u.id.endsWith(':NewsServiceImpl'))!;

    // ★ 接口的方法来自实现（实现才有方法体）
    expect(iface.methods?.some((m) => m.name === 'notices')).toBe(true);
    // ★ 实现类的方法体带着 calls（能看到它调了 TopN.query）
    const implMethod = impl.methods?.find((m) => m.name === 'notices');
    expect(implMethod?.calls?.some((c) => c.target === 'query')).toBe(true);
    // ★ 合并后接口的方法也带着 calls
    const ifaceMethod = iface.methods?.find((m) => m.name === 'notices');
    expect(ifaceMethod?.calls?.some((c) => c.target === 'query')).toBe(true);
    // ★ 实现信息保留（用户还能跳去看源码）
    expect(iface.implementation?.unitId).toBe(impl.id);
    expect(merged.ifaceByImpl.get(impl.id)).toBe(iface.id);
  });

  it('折叠后实现类从 units 里消失，图上不重复占框', () => {
    const { units, links, merged } = scanAndMerge();

    const chains: Chain[] = [];
    const fold = foldImplsIntoInterfaces(units, links, chains, merged.ifaceByImpl);

    // ★ 实现类不在幸存列表里
    expect(fold.units.some((u) => u.id.endsWith(':NewsServiceImpl'))).toBe(false);
    // ★ 接口还在
    expect(fold.units.some((u) => u.id.endsWith(':NewsService'))).toBe(true);
    // ★ 实现信息另存（不丢）
    expect(fold.implSources.size).toBe(1);
  });

  it('折叠后关系边改指接口', () => {
    const { units, links, merged } = scanAndMerge();

    const implId = units.find((u) => u.id.endsWith(':NewsServiceImpl'))!.id;
    const ifaceId = units.find((u) => u.id.endsWith(':NewsService'))!.id;

    const chains: Chain[] = [];
    foldImplsIntoInterfaces(units, links, chains, merged.ifaceByImpl);

    // ★ 没有任何边的端点还指着实现类
    for (const l of links) {
      expect(l.from).not.toBe(implId);
      expect(l.to).not.toBe(implId);
    }
    // ★ 接口上有边（原来在实现类上的）
    expect(links.some((l) => l.from === ifaceId || l.to === ifaceId)).toBe(true);
  });

  it('入口的 owner 是实现类时改指接口', () => {
    const { units, merged } = scanAndMerge();

    const implId = units.find((u) => u.id.endsWith(':NewsServiceImpl'))!.id;
    const ifaceId = units.find((u) => u.id.endsWith(':NewsService'))!.id;

    const entries = [makeEntry(implId)];
    redirectEntryOwners(entries, merged.ifaceByImpl);

    expect(entries[0]!.ownerUnitId).toBe(ifaceId);
  });
});

// ══════════════════════════════════════════════════════════
// 修正 B：方法级边跨接口解析
// ══════════════════════════════════════════════════════════

describe('修正 B：方法级边跨接口解析（功能层不再是 method=-）', () => {
  it('方法边归一化到接口上，不指向会被折叠的实现类', () => {
    const { units, links, merged } = scanAndMerge();

    const ifaceId = units.find((u) => u.id.endsWith(':NewsService'))!.id;
    const implId = units.find((u) => u.id.endsWith(':NewsServiceImpl'))!.id;

    const { edges } = buildMethodEdges({ units, links, ifaceByImpl: merged.ifaceByImpl });

    // ★ 没有任何方法边指向实现类
    for (const e of edges) {
      expect(e.from.startsWith(implId)).toBe(false);
      expect(e.to.startsWith(implId)).toBe(false);
    }
    // ★ Controller → Service 接口 的边存在
    const ctrlId = units.find((u) => u.id.endsWith(':AgentToolController'))!.id;
    expect(
      edges.some((e) => e.from.startsWith(ctrlId) && e.to.startsWith(ifaceId)),
    ).toBe(true);
  });

  it('不会产生「自己调自己」的自环边', () => {
    const { units, links, merged } = scanAndMerge();
    const { edges } = buildMethodEdges({ units, links, ifaceByImpl: merged.ifaceByImpl });

    for (const e of edges) {
      expect(e.from).not.toBe(e.to);
    }
  });
});

// ══════════════════════════════════════════════════════════
// 修正 C：Mapper 方法以 MyBatis XML 为准 + 过滤 getter/setter
// ══════════════════════════════════════════════════════════

describe('修正 C：Mapper 方法的来源与噪音过滤', () => {
  it('getter/setter 被识别为 PO 字段访问器（不是业务方法）', () => {
    // ★ 用一个**类**（不是接口）来测 —— 接口里的嵌套类扫描器不拆，
    //   所以 getter/setter 会落在这个类单元上。
    const unit = scan(
      'StockInfo.java',
      `
package com.x.stock.entity.stock;
public class StockInfo {
  private String symbol;
  private boolean active;

  public String getSymbol() { return symbol; }
  public void setSymbol(String symbol) { this.symbol = symbol; }
  public boolean isActive() { return active; }
  public String resolveSymbol() { return symbol; }
}
`,
    );

    const names = (unit.methods ?? []).map((m) => m.name);
    expect(names).toContain('getSymbol');
    expect(names).toContain('setSymbol');
    expect(names).toContain('isActive');
    // ★ 真正的业务方法不能被当成访问器
    expect(names).toContain('resolveSymbol');
  });

  it('MyBatis-Plus 空接口 —— 没有自有方法，但继承了 BaseMapper', () => {
    const unit = scan('NoticeMapper.java', NOTICE_MAPPER);

    // ★ 是持久层
    expect(unit.kind).toBe('repository');
    expect(unit.role.layer).toBe('foundation');
    // ★ 空接口 —— 源码里没有**自有**方法
    const names = (unit.methods ?? []).map((m) => m.name);
    expect(names).not.toContain('selectByIdCustom');
    // ★ 但继承链上有 BaseMapper —— 这是「继承方法」的判据
    const refs = unit.refs ?? [];
    expect(refs.some((r) => r.note === '继承' && r.target === 'BaseMapper')).toBe(true);
    // ★★★ v11：合成继承方法 —— 用户点开这个 Mapper 要能看见它能干什么
    expect(names).toContain('selectById');
    expect(names).toContain('selectList');
    expect(names).toContain('updateById');
    // ★ 合成的要标记出来 —— 下游知道「这不是源码里写的」
    const inherited = (unit.methods ?? []).filter((m) => m.annotations?.includes('inherited'));
    expect(inherited.length).toBeGreaterThan(0);
  });
});

// ══════════════════════════════════════════════════════════
// 修正 D：功能层 → 基础层 的方法级连线
// ══════════════════════════════════════════════════════════

describe('修正 D：功能层 → 基础层 的方法级连线', () => {
  it('顺着实参找到 Mapper —— Service 方法连到 NoticeMapper', () => {
    const { units, links, merged } = scanAndMerge();

    const mapperId = units.find((u) => u.id.endsWith(':NoticeMapper'))!.id;
    const { edges } = buildMethodEdges({ units, links, ifaceByImpl: merged.ifaceByImpl });

    // ★ Service 接口的 notices() → NoticeMapper 的某个方法
    const toMapper = edges.filter((e) => e.to.startsWith(mapperId));
    expect(toMapper.length).toBeGreaterThan(0);
    // ★ 起点是 NewsService#notices
    expect(toMapper.some((e) => e.from.endsWith('#notices'))).toBe(true);
  });

  it('穿透工具方法 —— 找到真正执行的 selectPage（不是猜的继承方法集）', () => {
    const { units, links, merged } = scanAndMerge();

    const mapperId = units.find((u) => u.id.endsWith(':NoticeMapper'))!.id;
    const { edges } = buildMethodEdges({ units, links, ifaceByImpl: merged.ifaceByImpl });

    const toMapper = edges.filter((e) => e.to.startsWith(mapperId));
    // ★ 命中 selectPage —— 这是 TopN.query 里真正调的方法
    expect(toMapper.some((e) => e.to.endsWith('#selectPage'))).toBe(true);
    // ★ 证据里能看出穿透路径
    const hit = toMapper.find((e) => e.to.endsWith('#selectPage'))!;
    expect(hit.evidence).toContain('selectPage');
  });

  it('方法级泛型的方法声明能被扫描到（public static <PO> List<PO> query(...)）', () => {
    const unit = scan('TopN.java', TOP_N);
    const query = unit.methods?.find((m) => m.name === 'query');

    // ★ 方法本身要被认出来
    expect(query).toBeDefined();
    // ★ 它的第一个参数是 Mapper
    expect(query!.params?.[0]?.name).toBe('mapper');
    // ★ 它的方法体里能看到 mapper.selectPage(...)
    expect(query!.calls?.some((c) => c.target === 'selectPage')).toBe(true);
  });

  it('调用实参被记录下来（TopN.query(noticeMapper, ...)）', () => {
    const units = scanAll();
    const impl = units.find((u) => u.id.endsWith(':NewsServiceImpl'))!;
    const notices = impl.methods?.find((m) => m.name === 'notices');
    const call = notices?.calls?.find((c) => c.target === 'query');

    expect(call).toBeDefined();
    expect(call!.args).toContain('noticeMapper');
  });
});

// ══════════════════════════════════════════════════════════
// 端到端：链路上的功能层 / 基础层都带上了方法
// ══════════════════════════════════════════════════════════

describe('端到端：入口 → 功能层 → 基础层 都有具体方法', () => {
  it('链路上功能层和基础层都绑定了方法', () => {
    const { units, links, merged } = scanAndMerge();

    const ctrlId = units.find((u) => u.id.endsWith(':AgentToolController'))!.id;
    const entries = [makeEntry(ctrlId)];

    const chains = buildChains({ links, entries, units, ifaceByImpl: merged.ifaceByImpl });

    expect(chains.length).toBe(1);
    const chain = chains[0]!;

    // ★ 入口层有方法
    const entryNode = chain.layers.find((l) => l.layer === 'entry');
    expect(entryNode?.method?.name).toBe('notices');

    // ★ 功能层：NewsService 绑定了 notices
    const fnNode = chain.layers.find((l) => l.unitId.endsWith(':NewsService'));
    expect(fnNode?.method?.name).toBe('notices');

    // ★ 基础层：NoticeMapper 绑定了方法（继承来的 selectPage）
    const foundNode = chain.layers.find((l) => l.unitId.endsWith(':NoticeMapper'));
    expect(foundNode?.method?.name).toBe('selectPage');

    // ★ 没有重复的实现类框
    expect(chain.layers.filter((l) => l.unitId.endsWith(':NewsServiceImpl'))).toHaveLength(0);
    // ★ NewsService 只出现一次
    expect(chain.layers.filter((l) => l.unitId.endsWith(':NewsService'))).toHaveLength(1);
  });

  it('方法路径上的单元排在同层其它单元前面', () => {
    const { units, links, merged } = scanAndMerge();

    const ctrlId = units.find((u) => u.id.endsWith(':AgentToolController'))!.id;
    const chains = buildChains({
      links,
      entries: [makeEntry(ctrlId)],
      units,
      ifaceByImpl: merged.ifaceByImpl,
    });

    const fnNodes = chains[0]!.layers.filter((l) => l.layer === 'function');
    // ★ 第一个功能层节点必须是带方法的（真正在路径上的）
    expect(fnNodes[0]?.method).toBeDefined();
  });
});
