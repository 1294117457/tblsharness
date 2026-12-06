import type { CodeUnit, RoleSource, Route, TableRef } from '../ir/index.js';
import type { RawEntry, StackAdapter } from './adapter.js';
import { inferModuleCandidates, kindFromName, unitId } from './adapter.js';
import { createProfileContext } from '../taxonomy/profiles/index.js';
import { CLASS_RE } from './java/types.js';
import {
  collectAnnotations,
  parseClassAnnotations,
  parseStringArg,
  parseStringList,
  ruleFromAnnotations,
} from './java/annotations.js';
import { roleOfClass, roleOfInterface } from './java/roles.js';
import { buildMethodSigs, extractFieldTypes, extractMethods } from './java/methods.js';
import { extractFields, splitTopLevel, unwrapType } from './java/params.js';
import { extractDeps, extractJavaRefs } from './java/refs.js';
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
    const profileCtx = createProfileContext(['java']);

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
    const rule = ruleFromAnnotations(annotations, profileCtx);
    const kindFromAnn = rule?.kind as CodeUnit['kind'] | undefined;
    const kind: CodeUnit['kind'] = kindFromAnn ?? kindFromName(className) ?? 'support';
    // ★ 来源标记 —— 注解 = 事实，名字 = 约定
    const kindSource: RoleSource = kindFromAnn ? 'fact' : 'name';

    // ★ interface 声明 —— Spring 的接口/实现分离
    //   接口本身也是链路的一环（Controller 注入的就是它）
    //   MyBatis Mapper 是 interface + @Mapper 注解 → 持久层
    const isInterface = /^\s*(?:public\s+)?interface\s+\w+/m.test(source);
    let finalKind: CodeUnit['kind'] = isInterface
      ? kind === 'repository'
        ? 'repository'
        : 'interface'
      : kind;

    // ══════════════════════════════════════════════════════════
    // ★★★ v11：**Lombok 数据载体** —— `@Data` / `@Value` / `@Builder` 的纯数据类
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 判据（语法级事实，不靠名字）：
    //     ① 有 Lombok 数据注解
    //     ② 类里**没有方法**（只有字段）
    //     ③ 有字段
    const lombokData =
      LOMBOK_DATA_ANNOTATIONS.some((a) => annotationNames.includes(a)) &&
      !hasMethodDeclaration(source) &&
      hasFieldDeclaration(source);
    if (lombokData && finalKind === 'support') {
      // ★ kind 也要改成 data —— 否则树的「数据体」分类会漏掉它
      finalKind = 'dto';
    }

    // ★ 语义角色 —— **规则包优先**
    const baseRole = isInterface
      ? roleOfInterface(className, annotations, profileCtx, kindSource)
      : roleOfClass(finalKind, className, annotations, profileCtx, kindSource);

    // 表
    const tables: TableRef[] = [];
    const tableAnn = annotations.find((a) => a.name === 'Table' || a.name === 'TableName');
    const tableName = tableAnn ? parseStringArg(tableAnn.args ?? '') : undefined;
    if (tableName) {
      const [schema, key] = tableName.includes('.') ? tableName.split('.', 2) : [undefined, tableName];
      tables.push({ key: key ?? tableName, schema, belong: 'primary', via: 'orm' });
    }

    // ══════════════════════════════════════════════════════════
    // ★★★ v25：**出站客户端短路** —— Feign 不是入口
    // ══════════════════════════════════════════════════════════
    //
    //   ★ `@FeignClient` 接口上的 `@GetMapping` 是**出站契约**，
    //     不是入站路由 —— 不能生成 entry。
    const outboundClient = isOutboundClient(annotationNames);

    // 方法切分（一次，后面多处复用）
    const rawMethods = extractMethods(source);

    // 路由
    const routes: Route[] = extractRoutes(rawMethods, routeBase, outboundClient);

    // 方法签名（带调用边）
    const fieldTypes = extractFieldTypes(source);
    const methods = buildMethodSigs(
      rawMethods.filter((m) => m.isDeclaration !== true),
      fieldTypes,
      className,
      unwrapType,
    );

    // DTO 字段
    const fields: { name: string; type: string; required: boolean }[] = [];
    if (
      kind === 'request' ||
      kind === 'response' ||
      kind === 'dto' ||
      kind === 'po' ||
      kind === 'vo' ||
      kind === 'bo' ||
      // ★ v11：Lombok 数据载体也要抽字段 ——
      //   否则它的字段信息全丢，用户看不到「这个数据体装了什么」。
      lombokData
    ) {
      fields.push(...extractFields(source));
    }

    // ★ 跨文件引用 —— 这是链路能往下走的关键。
    const refs = extractJavaRefs(source, className);

    // ★ 类级依赖 —— UML 类图的「字段」区
    const deps = extractDeps(source, className);

    // ★★★ v11：**Lombok 数据载体** —— 合成 getter / setter
    const lombokMethods = lombokData
      ? synthesizeLombokAccessors(
          extractFields(source).map((f) => ({ name: f.name, type: f.type })),
        )
      : [];

    // ★★★ v11：**MyBatis-Plus 空 Mapper** —— 补上继承来的方法
    //
    //   ★ v25：方法集从**规则包**取（`ctx.inheritedMethods`），
    //     不再在这里硬编码一份。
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

    return [
      {
        id: unitId(ctx.projectId, 'java', className),
        projectId: ctx.projectId,
        stack: 'java',
        role: baseRole,
        fqn: packageName ? `${packageName}.${className}` : className,
        file,
        kind: finalKind,
        belong: 'primary',
        moduleCandidates: inferModuleCandidates(file, ctx),
        domain: parseStringArg(domain ?? '') ?? undefined,
        domains: secondary.length ? secondary : undefined,
        tables: tables.length ? tables : undefined,
        routes: routes.length ? routes : undefined,
        // ★ v11：补上继承方法后的完整方法集
        methods: allMethods.length ? allMethods : undefined,
        fields: fields.length ? fields : undefined,
        refs: refs.length ? refs : undefined,
        deps: deps.length ? deps : undefined,
        // ★★★ 资源使用画像 —— 分层的核心判据（与 Python 同构）
        //   ★ 类型级 + 注解级（注解级走规则包）
        resourceUse: detectJavaResourceUse(source, annotationNames, profileCtx),
      },
    ];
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
    const className = classMatch[1]!;
    const { annotations } = parseClassAnnotations(source, classMatch.index);
    const names = annotations.map((a) => a.name);

    if (names.some((n) => /Redis|Cache|Kafka|Rabbit|RocketMQ|Mq|Queue/i.test(n))) {
      return 'cache';
    }
    if (names.some((n) => /Mq|Queue|Producer|Consumer|Topic/i.test(n))) return 'mq';
    if (names.some((n) => /Configuration|Properties|Setting/i.test(n))) return 'config';
    if (/(Util|Helper|Utils|Converter|Assembler|Factory)$/.test(className)) return 'util';
    if (/RedisTemplate|StringRedisTemplate|Jedis/.test(source)) return 'cache';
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
