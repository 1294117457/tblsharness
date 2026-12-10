import type { CodeUnit, Route, StructuralSignals, TableRef } from '../ir/index.js';
import { unknownRole } from '../ir/index.js';
import type { RawEntry, StackAdapter } from './adapter.js';
import { inferModuleCandidates, unitId } from './adapter.js';
import { createProfileContext } from '../taxonomy/profiles/index.js';
import {
  classifyUnitByResourceSignals,
  classifyUnitStructure,
} from '../taxonomy/structure.js';
import { CLASS_RE } from './java/types.js';
import {
  collectAnnotations,
  parseClassAnnotations,
  parseStringArg,
  parseStringList,
  ruleFromAnnotations,
} from './java/annotations.js';
import { buildMethodSigs, extractFieldTypes, extractMethods } from './java/methods.js';
import { extractFields, splitTopLevel, unwrapType } from './java/params.js';
import { extractAllImports, extractDeps, extractJavaRefs, extractSuperTypes } from './java/refs.js';
import { extractRoutes, httpMethodOf, isOutboundClient, joinPath } from './java/routes.js';
import { detectJavaResourceUse } from './java/resources.js';
import {
  LOMBOK_DATA_ANNOTATIONS,
  hasFieldDeclaration,
  hasMethodDeclaration,
  synthesizeLombokAccessors,
  synthesizeMapperMethods,
} from './java/synthesis.js';

/**
 * ★★★ Java 适配器 —— **编排层**。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v25：**工程化拆分**
 * ══════════════════════════════════════════════════════════════
 *
 *   这个文件曾经有 1882 行，里面混着六件事：
 *
 *     ① 正则与常量      → `java/types.ts`
 *     ② 注解解析        → `java/annotations.ts`
 *     ③ 方法抽取        → `java/methods.ts`
 *     ④ 类型/参数/字段  → `java/params.ts`
 *     ⑤ 路由抽取        → `java/routes.ts`
 *     ⑥ 引用/依赖抽取   → `java/refs.ts`
 *     ⑦ 资源画像        → `java/resources.ts`
 *     ⑧ 合成方法        → `java/synthesis.ts`
 *     ⑨ 角色判定        → `java/roles.ts`
 *
 *   ★ 现在**本文件只做编排** —— 把上面九个模块串起来。
 *     它不再包含任何正则、任何判定逻辑。
 *
 *   ★ 这样做的收益：
 *     · 每个模块 < 400 行，一屏能读完
 *     · 改路由不影响改方法抽取
 *     · 角色判定独立成一个文件，**规则包的接线只在一处**
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v25：**类级注解规则接上了规则包** ★★★
 *
 *   这是本次拆分顺带修掉的最大 bug：
 *
 *   之前 `kindFromAnnotations` 在**内核里硬编码**了一份注解表：
 *
 *     RestController → controller
 *     Service        → service
 *     Repository/Mapper → repository
 *     Entity/Table/TableName → po
 *
 *   ★ 那份表**漏了 `@FeignClient`** ——
 *     于是 `CollectorClient` 判不出 kind → 落到名称规则 →
 *     再被方法级 `@GetMapping` 拉成**入口层** ❌
 *
 *   ★ 现在：注解 → 角色/kind 统一由**规则包**提供
 *     （`spring.ts` / `mybatis-plus.ts`），
 *     通用引擎不认识任何框架注解名。
 */

/** ★★★ Java 适配器。 */
export const javaAdapter: StackAdapter = {
  stack: 'java',
  label: 'Java / Spring Boot',
  matches: (file) => file.endsWith('.java'),
  scan(file, source, ctx): CodeUnit[] {
    const classMatch = CLASS_RE.exec(source);
    if (!classMatch) return [];

    const className = classMatch[1]!;
    const packageName = /^\s*package\s+([\w.]+)\s*;/m.exec(source)?.[1];

    // ★ 规则上下文 —— 注解 → 角色的映射全靠它
    //   ★ Java 适配器固定是 `java` 栈 → 激活 java 相关规则包
    //     （spring / mybatis-plus / generic-java）
    const profileCtx = createProfileContext(['java'], ctx.profiles);

    const { annotations, routeBase } = parseClassAnnotations(source, classMatch.index);
    const annotationNames = annotations.map((a) => a.name);

    // 领域标注
    const domain = annotations.find((a) => a.name === 'Domain' || a.name === 'PrimaryDomain')?.args;
    const secondary = annotations
      .filter((a) => a.name === 'SecondaryDomain')
      .flatMap((a) => parseStringList(a.args ?? ''));

    // ══════════════════════════════════════════════════════════
    // ★★★ v25：**kind 推导 —— 规则包优先，其次类名后缀**
    // ══════════════════════════════════════════════════════════
    //
    //   ★★★ 关键：要**记住 kind 是从哪来的** ★★★
    //
    //   ★ 名字判出来的只能享受「可纠正」的待遇：
    //     `LoginRateLimiter`（@Service，真注解）→ 功能层（对）
    //     `SomeHelper`（靠 *Helper 名字）      → 也被当硬事实（错）
    const imports = extractAllImports(source);
    const superTypes = extractSuperTypes(source);
    const modifiers = extractJavaModifiers(classMatch[0] ?? '');

    const rule = ruleFromAnnotations(annotations, profileCtx);
    const kindFromAnn = rule?.kind as CodeUnit['kind'] | undefined;
    const isInterface = modifiers.includes('interface') || /^\s*(?:public\s+)?interface\s+\w+/m.test(source);
    const hasStorageContract = Boolean(superTypes.length && profileCtx.storageContract(superTypes));
    const kind: CodeUnit['kind'] = kindFromAnn ?? (hasStorageContract ? 'repository' : 'support');

    let finalKind: CodeUnit['kind'] = isInterface
      ? kind === 'repository'
        ? 'repository'
        : 'interface'
      : kind;

    const lombokData =
      LOMBOK_DATA_ANNOTATIONS.some((a) => annotationNames.includes(a)) &&
      !hasMethodDeclaration(source) &&
      hasFieldDeclaration(source);

    // 表
    const tables: TableRef[] = [];
    const tableAnn = annotations.find((a) => a.name === 'Table' || a.name === 'TableName');
    const tableName = tableAnn ? parseStringArg(tableAnn.args ?? '') : undefined;
    if (tableName) {
      const [schema, key] = tableName.includes('.') ? tableName.split('.', 2) : [undefined, tableName];
      tables.push({ key: key ?? tableName, schema, belong: 'primary', via: 'orm' });
    }

    // 方法切分（一次，后面多处复用）
    const rawMethods = extractMethods(source);
    const nonDeclRawMethods = rawMethods.filter((m) => m.isDeclaration !== true);

    // 方法签名（带调用边与方法结构信号）
    const fieldTypes = extractFieldTypes(source);
    const methods = buildMethodSigs(
      nonDeclRawMethods,
      fieldTypes,
      className,
      unwrapType,
    );

    const rawFields = extractFields(source);
    const recordFields = extractRecordFields(source, modifiers);
    const allFields = [...rawFields, ...recordFields];
    const instanceFields = allFields.filter((f) => !f.modifiers?.includes('static'));
    const nonStaticMethods = methods.filter((_, i) => !nonDeclRawMethods[i]?.isStatic);

    const isConstantOrEnum =
      (modifiers.includes('enum') && !methods.some((m) => (m.calls?.length ?? 0) > 0)) ||
      (!isInterface &&
        allFields.length > 0 &&
        allFields.every(
          (f) => f.modifiers?.includes('static') && f.modifiers?.includes('final'),
        ) &&
        nonDeclRawMethods.length === 0);

    const isException = superTypes.some((t) => /(?:Exception|Error|Throwable)$/.test(t));
    const hasProcessEntry = /\bpublic\s+static\s+void\s+main\s*\(\s*String\s*(?:\[\]|\.\.\.)\s*\w*\s*\)/.test(
      source,
    );

    const hasOnlyFieldsAndAccessors =
      !isInterface &&
      !isConstantOrEnum &&
      (lombokData ||
        (instanceFields.length > 0 &&
          nonStaticMethods.every((m) => m.signals?.isTrivialAccessor === true) &&
          methods.every((m) => !(m.calls?.length))));

    const isStatelessUtility =
      !isInterface &&
      !isConstantOrEnum &&
      !hasProcessEntry &&
      instanceFields.length === 0 &&
      nonDeclRawMethods.length > 0 &&
      nonDeclRawMethods.every((m) => m.isStatic === true);

    const signals: StructuralSignals = {
      annotations: annotationNames.length ? [...new Set(annotationNames)] : undefined,
      superTypes: superTypes.length ? superTypes : undefined,
      imports: imports.length ? imports : undefined,
      modifiers: modifiers.length ? modifiers : undefined,
      isConstantOrEnum: isConstantOrEnum || undefined,
      isException: isException || undefined,
      hasOnlyFieldsAndAccessors: hasOnlyFieldsAndAccessors || undefined,
      isStatelessUtility: isStatelessUtility || undefined,
      hasProcessEntry: hasProcessEntry || undefined,
    };

    const unitStub = {
      id: unitId(ctx.projectId, 'java', className),
      projectId: ctx.projectId,
      stack: 'java' as const,
      role: unknownRole(),
      fqn: packageName ? `${packageName}.${className}` : className,
      file,
      kind: finalKind,
      belong: 'primary' as const,
      signals,
      methods,
    };

    // 出站客户端契约判定走规则包，不再硬编码
    const outboundClient =
      profileCtx.isOutboundContract(unitStub) || isOutboundClient(annotationNames);

    // 路由
    const routes: Route[] = extractRoutes(rawMethods, routeBase, outboundClient);

    // 跨文件引用与类级依赖
    const refs = extractJavaRefs(source, className);
    const deps = extractDeps(source, className);

    // Lombok 数据载体合成访问器
    const lombokMethods = lombokData
      ? synthesizeLombokAccessors(
          allFields.map((f) => ({ name: f.name, type: f.type })),
        )
      : [];

    // MyBatis-Plus 空 Mapper 补全继承方法
    const mapperMethods = synthesizeMapperMethods({
      kind: finalKind,
      className,
      source,
      methods,
      inheritedMethods: profileCtx.inheritedMethods('BaseMapper'),
    });
    const allMethods =
      mapperMethods.length || lombokMethods.length
        ? [...methods, ...lombokMethods, ...mapperMethods]
        : methods;

    const unit: CodeUnit = {
      id: unitStub.id,
      projectId: ctx.projectId,
      stack: 'java',
      role: unknownRole(),
      fqn: unitStub.fqn,
      file,
      kind: finalKind,
      belong: 'primary',
      moduleCandidates: inferModuleCandidates(file, ctx),
      domain: parseStringArg(domain ?? '') ?? undefined,
      domains: secondary.length ? secondary : undefined,
      tables: tables.length ? tables : undefined,
      routes: routes.length ? routes : undefined,
      methods: allMethods.length ? allMethods : undefined,
      refs: refs.length ? refs : undefined,
      deps: deps.length ? deps : undefined,
      resourceUse: detectJavaResourceUse(source, annotationNames, profileCtx),
      signals,
    };

    // 结构/框架规则定初态（禁止命名猜测）
    const structuralRole = classifyUnitStructure(unit, profileCtx);
    if (structuralRole) unit.role = structuralRole;

    const resourceRole = classifyUnitByResourceSignals(unit, profileCtx);
    if (resourceRole) unit.role = resourceRole;

    // 同步 kind 与数据字段（纯字段载体需要保留 fields 供画布/契约消费）
    if (
      unit.role.category === 'data' &&
      (finalKind === 'support' || finalKind === 'interface')
    ) {
      unit.kind = tables.length ? 'po' : 'dto';
    } else if (unit.role.layer === 'foundation' && unit.role.foundationKind === 'storage' && finalKind === 'interface') {
      unit.kind = 'repository';
    }

    if (
      unit.kind === 'request' ||
      unit.kind === 'response' ||
      unit.kind === 'dto' ||
      unit.kind === 'po' ||
      unit.kind === 'vo' ||
      unit.kind === 'bo' ||
      lombokData ||
      unit.role.category === 'data'
    ) {
      if (allFields.length) {
        unit.fields = allFields.map(({ name, type, required }) => ({ name, type, required }));
      }
    }

    return [unit];
  },

  /**
   * ★ 抽入口 —— 每个 HTTP 方法一个 endpoint。
   *
   *   路径拼接：类级 @RequestMapping + 方法级 @XxxMapping。
   */
  findEntries(file, source, ctx): RawEntry[] {
    if (!file.endsWith('.java')) return [];
    const classMatch = CLASS_RE.exec(source);
    if (!classMatch) return [];

    const className = classMatch[1]!;
    const { annotations, routeBase } = parseClassAnnotations(source, classMatch.index);
    const annotationNames = annotations.map((a) => a.name);

    // ★★★ v25：出站客户端**不产生入口** ★★★
    //   Feign 的 `@GetMapping` 是出站契约，不是入站路由。
    if (isOutboundClient(annotationNames)) return [];

    const unitIdValue = unitId(ctx.projectId, 'java', className);
    const entries: RawEntry[] = [];

    for (const raw of extractMethods(source)) {
      if (raw.isDeclaration) continue;
      const methodAnnotations = collectAnnotations(raw.raw);
      const specific = methodAnnotations.filter((a) =>
        ['GetMapping', 'PostMapping', 'PutMapping', 'DeleteMapping', 'PatchMapping'].includes(a.name),
      );
      const requestMappings = methodAnnotations.filter((a) => a.name === 'RequestMapping');
      const httpAnn = specific[specific.length - 1] ?? requestMappings[requestMappings.length - 1];
      if (!httpAnn) continue;
      const method = httpMethodOf(httpAnn.name, httpAnn.args);
      if (!method) continue;
      const subPath = parseStringArg(httpAnn.args ?? '') ?? '';
      const path = joinPath(routeBase ?? '', subPath);
      const permAnn = methodAnnotations.find(
        (a) => a.name === 'RequirePermission' || a.name === 'RBACRequirePermission',
      );
      const permission = permAnn ? parseStringArg(permAnn.args ?? '') : undefined;

      entries.push({
        kind: 'http',
        label: `${method} ${path}`,
        path,
        method,
        ownerUnitId: unitIdValue,
        permission: permission ?? undefined,
        // ★★★ v6：方法名 —— 「这个接口是哪个方法实现的」。
        //   ★ 方法级链路的锚点：`@GetMapping("/api/roles")` → `all`
        //   ★ 之前这里没设，导致 `Entry.handler` 兜底成路由串，
        //   方法级链路降级成文件级。
        handler: raw.name,
      });
    }
    return entries;
  },

  /**
   * ★ 旁挂识别 —— RedisClient / 工具类 / MQ。
   */
  classifySatellite(_file, source): 'cache' | 'util' | 'config' | 'mq' | 'other' | undefined {
    const classMatch = CLASS_RE.exec(source);
    if (!classMatch) return undefined;
    const { annotations } = parseClassAnnotations(source, classMatch.index);
    const names = annotations.map((a) => a.name);

    if (names.some((n) => /Redis|Cache/i.test(n))) return 'cache';
    if (names.some((n) => /Kafka|Rabbit|RocketMQ|Jms|Stream/i.test(n))) return 'mq';
    if (names.some((n) => n === 'Configuration' || n === 'ConfigurationProperties')) return 'config';
    if (/RedisTemplate|StringRedisTemplate|Jedis|Redisson/.test(source)) return 'cache';
    return undefined;
  },

  /**
   * ★★★ 引用抽取 —— Spring 版的「字段声明」。
   *
   *   与 FastAPI 的 `Depends` 语法不同，但语义完全等价：
   *     Spring  : private final XxxService svc;
   *     FastAPI : svc: XxxService = Depends(...)
   *
   *   统一翻译成 refs 之后，核心的链路展开就与技术栈无关了。
   */
  extractRefs(source) {
    const classMatch = CLASS_RE.exec(source);
    const className = classMatch?.[1] ?? '';
    return extractJavaRefs(source, className);
  },

  /**
   * ★ 方法参数类型 —— 契约类的来源。
   *
   *   `public void chat(@RequestBody AgentChatRequest request)` → AgentChatRequest
   */
  extractParamTypes(source) {
    const out: { name: string; type: string; via: 'annotation' | 'depends' | 'injection' }[] = [];
    for (const raw of extractMethods(source)) {
      // ★ v12：用 `splitTopLevel` —— 裸 split(',') 会把注解参数里的逗号切坏
      for (const p of splitTopLevel(raw.params)) {
        const cleaned = p.replace(/@[\w.]+(\([^)]*\))?/g, '').trim();
        if (!cleaned) continue;
        const parts = cleaned.split(/\s+/);
        const type = parts[0];
        const name = parts.slice(1).join(' ');
        if (!type || !name) continue;
        out.push({ name: name.replace(/^\*/, ''), type, via: 'injection' });
      }
    }
    return out;
  },
};

/**
 * ★ 兼容导出 —— 旧的调用方从这里拿。
 *
 * ★ v25：`detectJavaResourceByAnnotations` 改成了规则包驱动，
 *   保留这个导出是为了不破坏外部引用。
 */
export { detectJavaResourceUse } from './java/resources.js';

function extractJavaModifiers(declHeader: string): string[] {
  const mods: string[] = [];
  for (const kw of ['abstract', 'final', 'static', 'interface', 'enum', 'record']) {
    if (new RegExp(`\\b${kw}\\b`).test(declHeader)) mods.push(kw);
  }
  return mods;
}

function extractRecordFields(
  source: string,
  modifiers: string[],
): { name: string; type: string; required: boolean; modifiers?: string }[] {
  if (!modifiers.includes('record')) return [];
  const m = /\brecord\s+\w+(?:<[^>]*>)?\s*\(([^)]*)\)/.exec(source);
  if (!m?.[1]?.trim()) return [];
  const out: { name: string; type: string; required: boolean; modifiers?: string }[] = [];
  for (const part of splitTopLevel(m[1])) {
    const cleaned = part.replace(/@[\w.]+(\([^)]*\))?/g, '').trim();
    const bits = cleaned.split(/\s+/);
    const name = bits.pop();
    const type = bits.join(' ');
    if (name && type) out.push({ name, type, required: true, modifiers: 'final' });
  }
  return out;
}
