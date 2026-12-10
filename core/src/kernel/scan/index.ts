import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  Chain,
  CodeUnit,
  Facts,
  MethodSig,
  ProjectFact,
  Route,
  Stack,
  WorkspaceConfig,
} from '../ir/index.js';
import { listFiles } from '../util/glob.js';
import { isFrontendStack, roleSourcePriority } from '../ir/index.js';
import type { ClassificationDecision } from '../../engine/classify/index.js';
import { resolveDecisions } from '../../engine/classify/index.js';
import { FACTS_VERSION } from '../store/factsStore.js';
import { defaultWorkspace } from '../store/config.js';
import { projectAbsPath } from '../store/paths.js';
import { javaAdapter } from './java.js';
import { pythonAdapter } from './python.js';
import { reactAdapter } from './react.js';
import { vueAdapter } from './vue.js';
import { mybatisAdapter } from './mybatis.js';
import { SymbolTableImpl } from './symbolTable.js';
import { buildLinks } from './links.js';
import { buildEntries } from '../taxonomy/entries.js';
import { buildChains } from '../taxonomy/chains.js';
import { applyChainPatches, applyLinkPatches } from '../taxonomy/chainOverlay.js';
import type { ChainPatch } from '../store/chainOverrideStore.js';
import { buildMethodEdges } from '../taxonomy/methodEdges.js';
import { applyInheritanceRoles } from '../taxonomy/inheritance.js';
import { applyRoleRefinement } from '../taxonomy/roles.js';
import { applyStructuralClassification } from '../taxonomy/structure.js';
import { applyTopologyShapeRules } from '../taxonomy/topologyShape.js';
import { classifyMethods, applyMethodClassification } from '../taxonomy/methodRoles.js';
import { settleUnclassified } from '../taxonomy/unclassified.js';
import { createProfileContext, type ProfileSelection } from '../taxonomy/profiles/index.js';
import { mergeInterfaceImpls } from '../taxonomy/implMerge.js';
import { foldImplsIntoInterfaces, redirectEntryOwners } from '../taxonomy/implFold.js';
import { buildProviderIndex, refineByProviders, resolveDependsChains } from '../taxonomy/providers.js';
import { buildTypeIndex, computeTouches } from '../taxonomy/touches.js';
// ★ v17：方法级分类用的是 `methodEdges.ts` 的类型索引（多了 implByInterface / symbol）
import { buildTypeIndex as buildMethodTypeIndex } from '../taxonomy/methodEdges.js';
import type { RawEntry, ScanContext, StackAdapter } from './adapter.js';

/**
 * 工作区扫描编排器。
 *
 * 流程：
 *   1. 读 workspace.json → 工程列表（手动添加的任意目录）
 *   2. 逐工程扫描（并行、错误隔离）→ CodeUnit[]（id 带 projectId 前缀）
 *   3. 合并全部单元 → 关系边（HTTP / table / code）
 *   4. 构建入口（Entry）—— 分类的核心抓手
 *   5. 构建链路（Chain）—— 纵向实现链路
 *   6. 产出工作区级 facts.json
 *
 * ★ 跨工程关联是工作区模型的核心收益：
 *   前端仓的 api.ts 与后端仓的 Controller 在同一次扫描里，
 *   HTTP 路径才能真正匹配上。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v2：适配器驱动
 * ══════════════════════════════════════════════════════════════
 *
 *   扫描由**适配器**驱动，而不是硬编码的技术栈列表：
 *     Java / Python / Vue / React …… 各写一个 adapter
 *   加一个技术栈 = 加一个 adapter 文件，编排器不动。
 */

export interface WorkspaceScanOptions {
  /** 只扫这些工程 id */
  projects?: string[];
  /** 只扫这些技术栈 */
  stacks?: string[];
  /** 上一次事实（用于保留语义字段和 Agent 绑定） */
  previous?: Facts;
  /** 人工 / Agent 分类覆写裁决 */
  overrides?: ClassificationDecision[];
  /** 人工 / Agent 链路与关系增强补丁 */
  chainPatches?: ChainPatch[];
  /** 框架增强规则包开关（覆盖 workspace.json 的 profiles） */
  profiles?: ProfileSelection;
}

/** ★ 全部适配器。 */
export const adapters: StackAdapter[] = [
  javaAdapter,
  pythonAdapter,
  vueAdapter,
  reactAdapter,
];

/** 全部技术栈标识。 */
export const ALL_STACKS: Stack[] = adapters.map((a) => a.stack);

/** 扫描整个工作区。 */
export async function scanWorkspace(
  workspaceRoot: string,
  config: WorkspaceConfig = defaultWorkspace(),
  options: WorkspaceScanOptions = {},
): Promise<Facts> {
  const selected = config.projects.filter(
    (p) => !options.projects?.length || options.projects.includes(p.id),
  );

  // 模块路径（可跨工程；带 projectId 限定）
  const modulePaths = (config.modules ?? []).map((m) => ({
    id: m.id,
    paths: m.paths ?? [],
    // 如果模块名 = 工程 id，则限定该工程；否则跨工程匹配
    projectId:
      config.projects.some((p) => p.id === m.id) && (m.paths?.length ?? 0) === 0
        ? m.id
        : undefined,
  }));

  // ── 逐工程扫描（并行，错误隔离）──
  const results = await Promise.all(
    selected.map(
      async (project): Promise<{ project: ProjectFact; units: CodeUnit[] }> => {
        const start = Date.now();
        const absRoot = projectAbsPath(workspaceRoot, project.path);
        const units: CodeUnit[] = [];
        const errors: string[] = [];

        // 工程存在性检查
        const stat = await fs.stat(absRoot).catch(() => null);
        if (!stat?.isDirectory()) {
          return {
            project: {
              id: project.id,
              name: project.name,
              path: project.path,
              unitCount: 0,
              routeCount: 0,
              tableCount: 0,
              errors: [`目录不存在：${absRoot}`],
            },
            units: [],
          };
        }

        const enabledStacks: Stack[] = (options.stacks ??
          project.scan?.stacks ??
          ALL_STACKS) as Stack[];

        // ★ roots 为空数组时必须回落到默认根。
        //   `??` 只在 null/undefined 时生效，`[]` 会原样通过 —— 于是工程被加进来却扫不出任何东西。
        const roots = project.scan?.roots?.length
          ? project.scan.roots
          : defaultRoots(enabledStacks);

        // ── 阶段 0：收集待扫文件，按「是否依赖符号表」分组 ──
        //   MyBatis XML 需要 Java 的符号表才能解出表名，必须放在 Java 之后。
        const pending: {
          adapter: StackAdapter;
          file: string;
          absPath: string;
          relFile: string;
        }[] = [];
        for (const scanRoot of roots) {
          if (!enabledStacks.includes(scanRoot.stack)) continue;
          const rootDir = path.resolve(absRoot, scanRoot.path);
          const files = await listFiles({
            cwd: rootDir,
            include: scanRoot.include ?? ['**/*'],
            exclude: [
              '**/node_modules/**',
              '**/target/**',
              '**/dist/**',
              '**/.git/**',
              ...('exclude' in scanRoot ? (scanRoot.exclude ?? []) : []),
            ],
          });
          for (const file of files) {
            // Mapper XML 不走常规适配器，单独识别
            const isMapperXml = file.endsWith('Mapper.xml') || file.endsWith('.mapper.xml');
            const adapter = isMapperXml
              ? mybatisAdapter
              : adapters.find((a) => a.stack === scanRoot.stack);
            if (!adapter || (!adapter.matches(file) && !isMapperXml)) continue;
            pending.push({
              adapter,
              file,
              absPath: path.join(rootDir, file),
              relFile: normalizeSlashes(path.join(scanRoot.path, file)),
            });
          }
        }

        // ── 阶段 1：先扫不依赖符号表的 ──
        const symbolTable = new SymbolTableImpl();
        const phase1 = pending.filter((p) => !p.adapter.needsSymbolTable);
        const phase2 = pending.filter((p) => p.adapter.needsSymbolTable);

        /** 扫一个文件，产物喂给符号表。 */
        const scanOne = async (item: (typeof pending)[number]) => {
          const ctx: ScanContext = {
            projectId: project.id,
            root: absRoot,
            // file 相对工程根（不是 scanRoot），供模块路径匹配
            file: item.relFile,
            modulePaths,
            symbolTable,
            profiles: options.profiles ?? config.profiles,
          };
          try {
            const source = await fs.readFile(item.absPath, 'utf8');
            const produced = item.adapter.scan(item.relFile, source, ctx);
            units.push(...produced);
            // 阶段 1 的产物喂给符号表，供阶段 2 使用
            symbolTable.absorb(produced, source, item.relFile);
          } catch (err) {
            const msg = `${item.relFile}: ${(err as Error).message}`;
            if (errors.length < 20) errors.push(msg); // 防止爆炸
          }
        };

        // ── 阶段 1a：先扫「提供 baseURL 的文件」（前端 http 客户端）──
        //   前端 api.ts 写的是相对 baseURL 的路径，必须先知道 baseURL 才能算对。
        //   所以先把 client.ts 这类文件扫掉，把 baseURL 收进符号表。
        const baseUrlProviders = phase1.filter(
          (p) => p.file.includes('/api/client') || /client\.tsx?$/.test(p.file),
        );
        for (const item of baseUrlProviders) await scanOne(item);

        for (const item of phase1) {
          if (baseUrlProviders.includes(item)) continue;
          await scanOne(item);
        }

        // ── 阶段 2：再扫依赖符号表的（MyBatis XML）──
        for (const item of phase2) {
          const ctx: ScanContext = {
            projectId: project.id,
            root: absRoot,
            file: item.relFile,
            modulePaths,
            symbolTable,
            profiles: options.profiles ?? config.profiles,
          };
          try {
            const source = await fs.readFile(item.absPath, 'utf8');
            units.push(...item.adapter.scan(item.relFile, source, ctx));
          } catch (err) {
            const msg = `${item.relFile}: ${(err as Error).message}`;
            if (errors.length < 20) errors.push(msg);
          }
        }

        // ── 阶段 3：抽入口（RawEntry）──
        //   ★ adapter.findEntries 抽出「这个技术栈的路由/接口长什么样」。
        //   结果合并回拥有它的 CodeUnit.routes —— 这样 buildEntries 只需读 units，
        //   不用再扫一遍文件，也保证 units 和 entries 永远一致。
        const rawEntries: RawEntry[] = [];
        for (const item of pending) {
          if (item.adapter === mybatisAdapter) continue;
          try {
            const source = await fs.readFile(item.absPath, 'utf8');
            const ctx: ScanContext = {
              projectId: project.id,
              root: absRoot,
              file: item.relFile,
              modulePaths,
              symbolTable,
            };
            rawEntries.push(...item.adapter.findEntries(item.relFile, source, ctx));
          } catch {
            // 入口抽失败不影响扫描
          }
        }

        // ★ 把 RawEntry 合并回 owner unit 的 routes
        const unitById = new Map(units.map((u) => [u.id, u]));
        for (const raw of rawEntries) {
          const owner = unitById.get(raw.ownerUnitId);
          if (!owner) continue;
          const route: Route = {
            method: raw.method as Route['method'],
            path: raw.path,
            rawPath: raw.path,
            // ★ v6：优先用 `RawEntry.handler`（方法名）——
            //   原来的 `raw.label` 是路由串（如 `POST /api/roles`），
            //   会让方法级链路降级成文件级。
            //   ★ 兜底才用 label —— 前端路由没有方法名，只有路径。
            handler: raw.handler ?? raw.label,
            permission: raw.permission,
            stack: owner.stack,
            owner: owner.id,
            calls: raw.calls?.map((c) => ({
              method: c.method as Route['method'],
              path: c.path,
            })),
            component: raw.component,
          };
          const existing = owner.routes ?? [];
          if (!existing.some((r) => r.method === route.method && r.path === route.path)) {
            owner.routes = [...existing, route];
          }
          // 前端路由的元信息（title 等）挂到 unit 上，供 UI 显示
          if (raw.meta && Object.keys(raw.meta).length) {
            const meta = { ...(owner.meta ?? {}), ...raw.meta };
            owner.meta = meta;
          }
        }

        // 显式注解归属 → 补候选（高置信）
        for (const unit of units) {
          if (unit.domain) {
            unit.moduleCandidates = [
              {
                module: unit.domain,
                reason: `显式标注 @domain(${unit.domain})`,
                confidence: 1,
                via: 'annotation',
              },
              ...(unit.moduleCandidates ?? []),
            ];
          }
        }

        return {
          project: {
            id: project.id,
            name: project.name,
            path: project.path,
            stacks: [...new Set(units.map((u) => u.stack))],
            unitCount: units.length,
            routeCount: units.reduce((n, u) => n + (u.routes?.length ?? 0), 0),
            entryCount: rawEntries.length,
            tableCount: units.reduce((n, u) => n + (u.tables?.length ?? 0), 0),
            scanMs: Date.now() - start,
            errors: errors.length ? errors : undefined,
          },
          units,
        };
      },
    ),
  );

  const rawUnits = results.flatMap((r) => r.units);

  // ★★★ 合并同 id 的重复单元 ──
  //
  //   ★ 为什么会有重复：
  //     Java 的 Mapper 接口   → id = `${projectId}:java:${className}`
  //     MyBatis 的 Mapper XML  → id = `${projectId}:java:${interfaceName}`
  //     两者**完全相同**（namespace 就是接口全限定名）。
  //
  //     但它们的内容是互补的：
  //       Java 接口 → 有 role / kind / refs / fields
  //       XML 文件  → 有 tables（表名在 resultType 里）/ methods（statement id）
  //
  //   ★ 之前不合并的后果：
  //     ① `new Map(units.map(u => [u.id, u]))` → 后者覆盖前者
  //        → 谁在后面谁赢，取决于扫描顺序（MyBatis 在阶段 2），
  //          于是 Java 接口的 role 被 XML 版本挤掉
  //     ② facts.json 里同一个 Mapper 出现**两份**
  //        → UI 上同一个文件在两个位置重复出现
  //     ③ 表信息随机丢失（取决于谁赢）
  //
  //   ★ 合并策略：各自补齐缺失字段，role 取「带 roleSource 的那个」
  //     （注解判定的比裸 role 更可信）。
  const allUnits = mergeDuplicateUnits(rawUnits);
  // ★ 模块没写 paths 时，用目录/包名约定推导归属候选
  //   规则：模块 id 出现在文件的路径段里 → 归属该模块（弱证据）
  const moduleIds = (config.modules ?? []).map((m) => m.id);
  for (const unit of allUnits) {
    if (unit.moduleCandidates?.length) continue;
    for (const moduleId of moduleIds) {
      if (conventionMatch(unit.file, moduleId)) {
        unit.moduleCandidates = [
          {
            module: moduleId,
            reason: `路径包含 "${moduleId}" 段（命名约定推导）`,
            confidence: 0.6,
            via: 'path',
          },
        ];
        break;
      }
    }
  }

  // ── 关系边 ──
  const links = buildLinks(allUnits, {
    dbIds: (config.databases ?? []).map((d) => d.id),
  });

  // ══════════════════════════════════════════════════════════
  // ★★★ Spring 的「接口 + 实现」合并 —— 必须在这里做
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 为什么在 links 之后：
  //     合并会**新增一条「实现」边**（impl → iface），
  //     而且要读 refs 里的「继承」标记来认 implements。
  //
  //   ★ 为什么在角色修正之前：
  //     合并后接口拿到了实现的**方法**和**依赖** ——
  //     `touchesStorageOf` / `isResourceEncapsulator` 才能判对。
  //     否则接口是空壳（没方法），规则 2 只能靠名字猜。
  //
  //   ★ 为什么在 chains 之前：
  //     链路是从「入口 → 功能 → 基础」走的，
  //     合并后接口才真正承载了实现的逻辑，链路才连得对。
  const mergeResult = mergeInterfaceImpls(allUnits, links);

  // ★★★ 被合并掉的实现类 —— 从「主视图」里隐藏
  //
  //   ★ 为什么隐藏：
  //     实现类已经并进接口了，再显示一遍就是重复。
  //     UML 类图讲究「一个类一个框」。
  //
  //   ★ 但**不删** —— 它还在 facts 里（`implementation` 字段指向它），
  //     用户想看实现代码时能跳过去。
  //
  //   ★ 用 `note` 标记而不是物理删除 —— 便于调试和审计。
  for (const implId of mergeResult.hiddenImplIds) {
    const impl = allUnits.find((u) => u.id === implId);
    if (!impl) continue;
    const ifaceId = mergeResult.ifaceByImpl.get(implId);
    const iface = ifaceId ? allUnits.find((u) => u.id === ifaceId) : undefined;
    impl.note = `已合并进接口 ${iface?.fqn.split('.').pop() ?? ''}`.trim();
  }

  // ── ★★★ Provider 索引 —— 顺着 `Depends(get_x)` 跨文件追层 ──
  //
  //   ★ `Depends` 本身不能定层：
  //     Depends(get_redis_dep)        → 返回 aioredis.Redis → 基础层·缓存
  //     Depends(get_ref_query_service) → 返回 RefQueryService  → 功能层
  //
  //   ★ 这一步用 provider 的**返回类型注解**来判定 —— 语法级事实。
  const providerIndex = buildProviderIndex(allUnits);
  refineByProviders(allUnits);
  resolveDependsChains(allUnits, providerIndex);

  // ── 规则上下文（基于实际单元注解、导入、技术栈自动激活框架增强规则包）──
  const profileCtx = createProfileContext(
    allUnits.map((u) => u.stack),
    options.profiles ?? config.profiles,
    allUnits,
  );

  // ── Step 2：代码结构与框架注解分类（无命名猜测）──
  applyStructuralClassification(allUnits, profileCtx);

  // ── Step 3：触达画像（外部 IO + 领域依赖）──
  const typeIndex = buildTypeIndex(allUnits);
  for (const unit of allUnits) {
    const t = computeTouches(unit, typeIndex, profileCtx);
    if (t) unit.touches = t;
  }

  // ── Step 4：强依赖图角色修正（不动点迭代）──
  applyRoleRefinement(allUnits, links, profileCtx);

  // ── Step 5：同工程继承与契约层级传播 ──
  applyInheritanceRoles(allUnits, links, profileCtx);

  // ── Step 6：全局图拓扑形状约束（高扇入工具 / 隐式入口 / 伪入口复核）──
  applyTopologyShapeRules(allUnits, links, profileCtx);

  // ── 跨工程引用匹配：把 HTTP 证据加到后端单元的候选 ──
  for (const edge of matchHttpRoutes(allUnits)) {
    const beUnit = allUnits.find((u) => u.id === edge.beUnitId);
    const feUnit = allUnits.find((u) => u.id === edge.feUnitId);
    if (!beUnit || !feUnit) continue;
    for (const candidate of feUnit.moduleCandidates ?? []) {
      const existing = beUnit.moduleCandidates?.find((c) => c.module === candidate.module);
      if (existing) {
        existing.confidence = Math.min(1, existing.confidence + 0.2);
        existing.evidence = [
          ...(existing.evidence ?? []),
          `${edge.method} ${edge.path} ← ${feUnit.id} (${candidate.module})`,
        ];
      } else if (candidate.confidence >= 0.5) {
        beUnit.moduleCandidates = [
          ...(beUnit.moduleCandidates ?? []),
          {
            module: candidate.module,
            reason: `跨工程 HTTP ${edge.method} ${edge.path} 被 ${feUnit.id} 调用`,
            confidence: candidate.confidence * 0.8,
            via: 'http',
          },
        ];
      }
    }
  }

  // ── 应用 Agent/人 确认过的绑定（扫描器不覆盖）──
  const bindings = options.previous?.bindings ?? [];
  for (const binding of bindings) {
    if (binding.unitId && binding.moduleId) {
      const unit = allUnits.find((u) => u.id === binding.unitId);
      if (unit) {
        unit.moduleId = binding.moduleId;
        // 确认绑定优先于扫描器候选；保留其它候选做审计
        const primary = unit.moduleCandidates?.find((c) => c.module === binding.moduleId);
        if (primary) primary.confidence = 1;
        else {
          unit.moduleCandidates = [
            {
              module: binding.moduleId,
              reason: binding.reason ?? 'Agent/人确认绑定',
              confidence: 1,
              via: 'annotation',
              evidence: binding.evidence,
            },
            ...(unit.moduleCandidates ?? []),
          ];
        }
      }
    }
  }

  // ── 入口（Entry）── 全工作区汇总 ──
  const entries = buildEntries(allUnits, { links });

  // ══════════════════════════════════════════════════════════
  // ★★★ v17：**方法级分类** —— 分类的真正最小单元
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 必须在 entries **之后** —— 入口 handler 是入口层判定的最强证据。
  //   ★ 必须在角色修正**之后** —— 修正后的 role 影响「目标是否业务单元」的判定。
  //
  //   ★ 这一步做两件事：
  //     ① 给每个方法写 `methodRoles`（方法自己的层判定）
  //     ② 汇总成类级的 `roleSummary`，并**校正**类级 `role`
  const methodRoles = classifyMethods({
    units: allUnits,
    entries,
    ctx: profileCtx,
    index: buildMethodTypeIndex(allUnits),
  });
  applyMethodClassification(allUnits, methodRoles);

  // ── Step 7：未分类结算（宁缺毋滥，留待 Agent 二次强化）──
  settleUnclassified(allUnits);

  // ── Step 7.5：应用人工 / Agent 分类覆写（高优先级裁决不可被静态规则覆盖）──
  if (options.overrides?.length) {
    const unitById = new Map(allUnits.map((u) => [u.id, u]));
    const unitDecisions = new Map<string, ClassificationDecision[]>();
    for (const d of options.overrides) {
      const unit = unitById.get(d.target.unitId);
      if (!unit) continue;
      if (d.target.method) {
        unit.methodRoles = unit.methodRoles ?? {};
        unit.methodRoles[d.target.method] = {
          layer: d.role.layer,
          foundationKind: d.role.foundationKind,
          supportKind: d.role.supportKind,
          roleSource: d.source,
          state: 'resolved',
          evidence: d.reason ? [d.reason] : d.evidence.map((e) => e.value),
        };
      } else {
        const list = unitDecisions.get(unit.id) ?? [];
        list.push(d);
        unitDecisions.set(unit.id, list);
      }
    }
    for (const [unitId, list] of unitDecisions) {
      const unit = unitById.get(unitId);
      const best = resolveDecisions(list);
      if (!unit || !best) continue;
      if (roleSourcePriority(best.roleSource) >= roleSourcePriority(unit.role.roleSource)) {
        unit.role = best;
      }
    }
  }

  const effectiveLinks = options.chainPatches?.length
    ? applyLinkPatches(links, allUnits, options.chainPatches)
    : links;

  const globalMethodEdges = buildMethodEdges({
    units: allUnits,
    links: effectiveLinks,
    ifaceByImpl: mergeResult.ifaceByImpl,
  }).edges;

  const builtChains: Chain[] = buildChains({
    links: effectiveLinks,
    entries,
    units: allUnits,
    methodEdges: globalMethodEdges,
    ifaceByImpl: mergeResult.ifaceByImpl,
    ctx: profileCtx,
  });
  const chains: Chain[] = options.chainPatches?.length
    ? applyChainPatches(builtChains, allUnits, options.chainPatches)
    : builtChains;

  // ══════════════════════════════════════════════════════════
  // ★★★ v9：接口 / 实现 的**物理折叠** —— 功能层不再翻倍
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 为什么要这一步：
  //     `mergeInterfaceImpls` 已经把实现的**方法和依赖**并进了接口，
  //     但实现类**本身还在 units 里** ——
  //     画布上 `NewsService` 和 `NewsServiceImpl` 各占一个框，
  //     9 个真实业务类占了 18 个位置。
  //
  //   ★ 折叠之后：
  //     · 实现类从 units 移走（信息另存到 implSources，UI 可跳去看源码）
  //     · links / chains / entries 里的实现类引用**全部改指接口**
  //       —— 图上就只剩 `Controller → NewsService`，正是用户脑子里的调用链
  //
  //   ★ 为什么放在 chains 之后：
  //     链路构建要看到**真实的实现单元**（方法体在实现里）。
  const fold = foldImplsIntoInterfaces(allUnits, effectiveLinks, chains, mergeResult.ifaceByImpl);
  redirectEntryOwners(entries, fold.ifaceByImpl);
  const visibleUnits = fold.units;

  // ── 按模块聚合 ──
  const previousModules = new Map((options.previous?.modules ?? []).map((m) => [m.id, m]));
  const modules = (config.modules ?? []).map((m) => {
    const prev = previousModules.get(m.id);
    return {
      id: m.id,
      name: m.name ?? prev?.name,
      paths: m.paths ?? prev?.paths,
      summary: prev?.summary,
      purpose: prev?.purpose,
      status: prev?.status,
      next: prev?.next,
      owner: prev?.owner,
      notes: prev?.notes,
      codeUnits: [] as CodeUnit[],
      routes: [] as Route[],
      tables: [] as NonNullable<CodeUnit['tables']>,
    };
  });
  const moduleMap = new Map(modules.map((m) => [m.id, m]));
  for (const unit of visibleUnits) {
    // 确认归属优先，否则用候选
    const targetModules = unit.moduleId
      ? [unit.moduleId]
      : (unit.moduleCandidates ?? []).map((c) => c.module);
    for (const moduleId of targetModules) {
      const module = moduleMap.get(moduleId);
      if (!module) continue;
      module.codeUnits.push(unit);
      module.routes.push(...(unit.routes ?? []));
      module.tables.push(...(unit.tables ?? []));
    }
  }

  const facts: Facts = {
    version: FACTS_VERSION,
    generatedAt: new Date().toISOString(),
    project: {
      name: config.name,
      stacks: [...new Set(visibleUnits.map((u) => u.stack))],
    },
    projects: results.map((r) => r.project),
    modules: modules.map((m) => ({
      id: m.id,
      name: m.name,
      paths: m.paths,
      summary: m.summary,
      purpose: m.purpose,
      status: m.status,
      next: m.next,
      owner: m.owner,
      notes: m.notes,
      codeUnits: m.codeUnits.length ? m.codeUnits : undefined,
      routes: m.routes.length ? m.routes : undefined,
      tables: m.tables.length ? dedupeTables(m.tables) : undefined,
    })),
    units: visibleUnits,
    // ★ v9：被折叠的实现类 → 记下它并进了哪个接口（UI 可跳去看源码）
    implSources:
      fold.implSources.size > 0
        ? Object.fromEntries(
            [...fold.implSources.keys()].map((implId) => [implId, fold.ifaceByImpl.get(implId)!]),
          )
        : undefined,
    entries,
    chains,
    // ★★★ v2：方法级边独立成一层（全局的，不是每条链路各存一份）。
    methodEdges: globalMethodEdges.length ? globalMethodEdges : undefined,
    tables: options.previous?.tables ?? [],
    bindings,
  };
  return facts;
}

/**
 * 命名约定匹配 —— 路径的某一段与模块 id 相关。
 *
 * 例：模块 `account` 匹配
 *   `src/features/account/api.ts`      → 段 `account` 精确相等
 *   `com/x/account/service/UserService` → 段 `account` 精确相等
 *
 * 只做**段级精确匹配**，不做子串匹配（避免 `collect` 误配 `collector`）。
 */
function conventionMatch(file: string, moduleId: string): boolean {
  const segments = file.split('/').filter(Boolean);
  const target = moduleId.toLowerCase();
  return segments.some((seg) => {
    const lower = seg.toLowerCase();
    if (lower === target) return true;
    // 允许 `account-service`、`accountService`、`account_service` 这类组合
    const normalized = lower.replace(/[-_.]/g, '');
    return normalized === target || normalized === `${target}service` || normalized === `${target}api`;
  });
}

/** 默认扫描根（根据技术栈推目录）。 */
function defaultRoots(stacks?: Stack[]): { stack: Stack; path: string; include: string[] }[] {
  const map: Record<string, string[]> = {
    java: ['**/*.java', '**/*Mapper.xml'],
    python: ['**/*.py'],
    vue: ['**/*.vue', '**/*.ts'],
    react: ['**/*.tsx', '**/*.ts'],
  };
  return (stacks ?? ALL_STACKS).map((stack) => ({
    stack,
    path: '.',
    include: map[stack] ?? ['**/*'],
  }));
}

/** 跨工程 HTTP 匹配，返回边信息。 */
export function matchHttpRoutes(units: CodeUnit[]): {
  feUnitId: string;
  beUnitId: string;
  method: string;
  path: string;
}[] {
  const edges: { feUnitId: string; beUnitId: string; method: string; path: string }[] = [];
  // ★ 前端单元的特征：
  //   · stack 在前端清单里（vue / react / …）—— 最可靠
  //   · 或者是「入口层」（前端路由）
  //
  // ★ v4 修复：旧版靠 `role.layer === 'ui' || 'request'` 判断前端 ——
  //   但 v4 把前端的界面/请求都归到了「功能层」，
  //   所以旧判据会**把所有前端单元当成后端**，跨栈匹配全断。
  //   → 改用 FRONTEND_STACKS 判定。
  const isFrontend = (u: CodeUnit): boolean =>
    isFrontendStack(u.stack) || u.role.layer === 'entry';
  const backend = units.filter((u) => !isFrontend(u) && u.routes?.length);
  const frontend = units.filter((u) => isFrontend(u) && u.routes?.length);

  for (const feUnit of frontend) {
    for (const feRoute of feUnit.routes ?? []) {
      for (const beUnit of backend) {
        for (const beRoute of beUnit.routes ?? []) {
          if (feRoute.method !== beRoute.method) continue;
          if (normalizeRoutePath(feRoute.path) !== normalizeRoutePath(beRoute.path)) continue;
          const record = beRoute as Route & { usedBy?: string[] };
          record.usedBy = [...new Set([...(record.usedBy ?? []), feUnit.id])];
          edges.push({
            feUnitId: feUnit.id,
            beUnitId: beUnit.id,
            method: feRoute.method,
            path: feRoute.path,
          });
        }
      }
    }
  }
  return edges;
}

/** 兼容旧调用：matchHttpRoutes(units) 只返回边数。 */
export function countHttpMatches(units: CodeUnit[]): number {
  return matchHttpRoutes(units).length;
}

/** 路径归一化。 */
export function normalizeRoutePath(p: string): string {
  let s = p.trim().replace(/\{[^}]+\}/g, '{param}').replace(/\$\{[^}]+\}/g, '{param}');
  s = s.replace(/\/{2,}/g, '/');
  if (!s.startsWith('/')) s = `/${s}`;
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

function normalizeSlashes(p: string): string {
  return p.split(path.sep).join('/');
}

/** 去重表引用。 */
function dedupeTables(tables: NonNullable<CodeUnit['tables']>): NonNullable<CodeUnit['tables']> {
  const seen = new Set<string>();
  return tables.filter((t) => {
    const key = `${t.db ?? ''}:${t.key}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * ★★★ 合并同 id 的重复单元。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 谁会产生重复
 * ══════════════════════════════════════════════════════════════
 *
 *   Java 的 Mapper 接口   → id = `${projectId}:java:${className}`
 *   MyBatis 的 Mapper XML  → id = `${projectId}:java:${interfaceName}`
 *
 *   两者**完全相同**（XML 的 namespace 就是接口的全限定名）。
 *
 *   内容是互补的：
 *     Java 接口 → role / kind / refs / fields / routes
 *     XML 文件  → tables（表名在 resultType 里）/ methods（statement id）
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 合并策略
 * ══════════════════════════════════════════════════════════════
 *
 *   · 缺失字段各补各的（谁有算谁的）
 *   · role 取「带 roleSource 的那个」——
 *     注解判定的（'fact' / 'name'）比裸 role 更可信
 *   · file / fqn 优先保留 **.java** 那个：
 *     MyBatis XML 的 fqn 是完整 namespace（带包名），
 *     Java 接口的 fqn 也是完整包名 —— 但 file 要能定位到源码
 *   · extraFiles 记录被合并掉的另一个文件（供 UI 提示）
 */
function mergeDuplicateUnits(units: CodeUnit[]): CodeUnit[] {
  const byId = new Map<string, CodeUnit>();
  const order: string[] = [];

  for (const unit of units) {
    const prev = byId.get(unit.id);
    if (!prev) {
      byId.set(unit.id, unit);
      order.push(unit.id);
      continue;
    }

    // ── 字段补齐 —— 谁有算谁的（已有的优先） ──
    const merged: CodeUnit = {
      ...prev,
      tables: prev.tables ?? unit.tables,
      methods: prev.methods ?? unit.methods,
      fields: prev.fields ?? unit.fields,
      refs: prev.refs ?? unit.refs,
      deps: prev.deps ?? unit.deps,
      implementation: prev.implementation ?? unit.implementation,
      routes: prev.routes ?? unit.routes,
      resourceUse: prev.resourceUse ?? unit.resourceUse,
      providers: prev.providers ?? unit.providers,
      moduleCandidates: prev.moduleCandidates ?? unit.moduleCandidates,
      domain: prev.domain ?? unit.domain,
      domains: prev.domains ?? unit.domains,
      note: prev.note ?? unit.note,
      // ★ role —— 带 roleSource 的更可信
      role: prev.role.roleSource ? prev.role : unit.role,
    };

    // ══════════════════════════════════════════════════════════
    // ★★★ v9：Mapper（Java 接口 + MyBatis XML）的**专项合并**
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（实测 demo-workspace）：
    //
    //     ① Java 接口先扫，它的方法是 **PO 字段的 getter/setter**
    //        （`getPoolId` / `setPoolId` / `getMemberCount` …）
    //        —— 那是**内嵌 PO 类的字段访问器**，不是 Mapper 的业务方法。
    //        纯噪声。
    //
    //     ② XML 里的真实 SQL 方法（`selectBoard` / `selectDetail` /
    //        `countMembers`）因为「先到先得」被**整体丢弃**。
    //
    //     ③ 52 个 Mapper 的方法**全是空的** —— 因为它们继承
    //        MyBatis-Plus 的 `BaseMapper`，方法没声明在接口里。
    //
    //   ★ 合并策略（Mapper 专属）：
    //     · 方法 = Java 侧（去掉 getter/setter）∪ XML 侧（SQL 语句）
    //     · 同名时 **XML 优先** —— XML 才是真正的 SQL
    //     · 表 = Java 侧 ∪ XML 侧（XML 的 resultType 解出的表名）
    //
    //   ★ 其它单元不受影响 —— 只有 repository 走这条路径。
    if (isMapperLike(prev) || isMapperLike(unit)) {
      applyMapperMerge(merged, prev, unit);
    }

    // ── file / fqn —— 优先 .java（XML 的 file 是 .xml） ──
    if (!/\.java$/i.test(merged.file) && /\.java$/i.test(unit.file)) {
      merged.file = unit.file;
      merged.fqn = unit.fqn;
    }

    // ★ 记住另一个物理文件 —— 便于 UI 提示「这个 Mapper 还有个 XML」
    const otherFile = merged.file === unit.file ? prev.file : unit.file;
    if (otherFile && otherFile !== merged.file) {
      const extra = merged.extraFiles ?? [];
      if (!extra.includes(otherFile)) extra.push(otherFile);
      merged.extraFiles = extra;
    }

    byId.set(unit.id, merged);
  }

  return order.map((id) => byId.get(id)!);
}

/**
 * ★★★ v9：这个单元是不是「Mapper」（Java 接口 或 MyBatis XML）。
 *
 * ★ 判据：
 *   · `kind === 'repository'` —— MyBatis XML 适配器产出的
 *   · 类名以 `Mapper` / `Dao` 结尾 —— Java 侧的 Mapper 接口
 */
function isMapperLike(unit: CodeUnit): boolean {
  if (unit.kind === 'repository') return true;
  const simple = unit.fqn.split('.').pop() ?? unit.fqn;
  return /Mapper$/.test(simple);
}

/**
 * ★★★ v9：getter/setter 的识别 —— 「这是 PO 字段访问器，不是业务方法」。
 *
 * ★ 判据：
 *   `getXxx` / `setXxx` / `isXxx`，且**后面没有参数**（getter）或
 *   **只有一个参数**（setter）。
 *
 * ★ 为什么：
 *   Mapper 接口里常内嵌一个 PO 类（`StockInfoMapper` 里就有 `StockInfo`），
 *   扫描器把内嵌类的 getter/setter 也算成了 Mapper 的方法 ——
 *   16 个 `getSymbol` / `setSymbol` 全是噪声，
 *   把真正的 `selectBySymbol` 挤掉了。
 */
function isAccessorMethod(m: MethodSig): boolean {
  const name = m.name;
  const params = m.params?.length ?? 0;
  if (/^(get|is)[A-Z]/.test(name)) return params === 0;
  if (/^set[A-Z]/.test(name)) return params === 1;
  return false;
}

/**
 * ★★★ v9：Mapper 的专项合并 —— 方法以 **MyBatis XML** 为准。
 *
 * @param merged 合并结果（原地改写）
 * @param prev 先到的那个（通常是 Java 接口）
 * @param unit 后到的那个（通常是 MyBatis XML）
 */
function applyMapperMerge(merged: CodeUnit, prev: CodeUnit, unit: CodeUnit): void {
  // ── 0. 认出哪边是 XML ──
  //
  //   ★ XML 的 file 以 .xml 结尾（且是 Mapper.xml）
  //   ★ Java 侧的 file 以 .java 结尾
  //
  //   ★ 为什么要认：
  //     「同名时 XML 优先」—— XML 的 statement 才是真实的 SQL。
  //     如果不认，就不知道该保哪个。
  const prevIsXml = /\.xml$/i.test(prev.file);

  // ★ Java 侧 = 非 XML 的那个；XML 侧 = XML 的那个
  const javaSide = prevIsXml ? unit : prev;
  const xmlSide = prevIsXml ? prev : unit;

  // ── 1. 挑出两侧的「业务方法」 ──
  //
  //   ★ Java 侧：去掉 getter/setter（PO 字段访问器）
  //   ★ XML 侧：statement id —— 全是要的
  const javaMethods = (javaSide.methods ?? []).filter((m) => !isAccessorMethod(m));
  const xmlMethods = (xmlSide.methods ?? []).filter((m) => !isAccessorMethod(m));

  // ── 2. 合并 —— 同名时 XML 优先 ──
  //
  //   ★ 为什么 XML 优先：
  //     XML 的 statement 是**真实的 SQL**，
  //     Java 侧的同名方法只是接口声明（可能是 `@Select` 注解，也可能没有）。
  const byName = new Map<string, MethodSig>();
  for (const m of javaMethods) byName.set(m.name, m);
  for (const m of xmlMethods) byName.set(m.name, m);

  const mergedMethods = [...byName.values()];
  if (mergedMethods.length) merged.methods = mergedMethods;
  else if (javaSide.methods?.length || xmlSide.methods?.length) {
    // ★ 两边都是 accessor（全是噪声）—— 保留空，别显示假方法
    merged.methods = undefined;
  }

  // ── 3. 表 —— 两边合并 ──
  //
  //   ★ XML 的 resultType 解出的表名是**最有价值的信息**
  //   （`SectorIndexMapper` 之前 tables 是 undefined，白白浪费了）
  const tables = [...(javaSide.tables ?? []), ...(xmlSide.tables ?? [])];
  const seenTables = new Set<string>();
  const uniqueTables = tables.filter((t) => {
    const key = `${t.db ?? ''}:${t.key}`;
    if (seenTables.has(key)) return false;
    seenTables.add(key);
    return true;
  });
  if (uniqueTables.length) merged.tables = uniqueTables;
}

/** 兼容旧名字。 */
export const scanProject = scanWorkspace;
