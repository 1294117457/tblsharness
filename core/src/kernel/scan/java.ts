import type {
  CodeUnit,
  FieldSig,
  FoundationKind,
  MethodCall,
  MethodSig,
  ResourceUse,
  Role,
  RoleSource,
  Route,
  TableRef,
  UnitDep,
} from '../ir/index.js';
import { foundationRole, isUnresolved, role, supportRole, unknownRole } from '../ir/index.js';
import {
  detectDirectResourceUsage,
  detectHeldResource,
} from '../taxonomy/resources.js';
import { detectIoImports } from '../taxonomy/architecture.js';
import { BASE_MAPPER_METHODS } from '../taxonomy/methodEdges.js';
import {
  inferModuleCandidates,
  kindFromName,
  normalizeAnnotation,
  roleFromName,
  unitId,
  unwrapType,
  type RawEntry,
  type StackAdapter,
} from './adapter.js';
import { splitTopLevel } from './split.js';

/**
 * Java Spring Boot 适配器（Phase 0：正则版）。
 *
 * ★ 只提取**语法确定**的事实：
 *   - 类注解（@RestController / @Service / @Table 等）
 *   - 路由（@RequestMapping + @GetMapping 等）
 *   - 方法签名 / DTO 字段
 *   - 表名（@Table(name=)）
 *   - 领域标注（@Domain / @SecondaryDomain）
 *
 * ★ 入口抽象 —— 本技术栈的「入口」= Controller 上的每个 HTTP 方法。
 *   一个 Controller 类有 6 个接口 → 6 个 Entry（不是 1 个 CodeUnit）。
 *
 * Phase 1 会换成 tree-sitter 解析，接口不变。
 */

const ANNOTATION_RE = /@([A-Za-z_][\w.]*)\s*(?:\(([^)]*)\))?/g;
const CLASS_RE = /\b(?:public\s+|abstract\s+|final\s+)*(?:class|interface|enum|record)\s+(\w+)/;
/**
 * 方法签名 —— ★ 捕获访问修饰符（第 1 组）。
 *
 *   为什么要捕获修饰符：区分「真方法」和「误匹配」最可靠的信号就是它。
 *   Java 方法**必须**有 public/protected/private（package-private 少见但存在），
 *   而类声明、字段声明都没有。
 *
 *   ★ 返回类型要能吃下泛型通配：`ApiResponse<?>` / `Map<String, List<Foo>>` / `int[]`
 */
/**
 * ★ 方法声明 —— `public List<X> foo(...)`。
 *
 * ★★★ v9：**方法级泛型参数**的支持
 *
 *   Java 允许在方法上声明自己的类型参数：
 *
 *     public static <PO> List<PO> query(BaseMapper<PO> mapper, ...) {
 *
 *   ★ 老正则把 `<PO>` 当成了返回类型，`List` 当成了方法名 ——
 *     于是这个方法**整个被漏掉**（`TopN.query` 就是这样丢的）。
 *
 *   ★ 新正则：允许「返回类型」前面有一段 `<...>`（方法级类型参数）。
 *     `<\s*[A-Za-z_$][\w$]*\s*(?:,\s*[A-Za-z_$][\w$]*\s*)*>\s*` 是可选的。
 */
const METHOD_RE =
  /(public|protected|private)\s*(?:static\s+|final\s+|abstract\s+|synchronized\s+|native\s+)*(?:<\s*[A-Za-z_$][\w$]*\s*(?:,\s*[A-Za-z_$][\w$]*\s*)*>\s*)?([\w.]+(?:\s*<[^<>]*(?:<[^<>]*>)?[^<>]*>)?(?:\[\])?)\s+(\w+)\s*\(((?:[^()]|\([^()]*\))*)\)/g;

/**
 * ★★★ v23：**接口方法** —— `List<X> selectAll(Long id);`
 *
 * ★ 为什么需要单独一条正则
 *
 *   Java 的**接口方法没有访问修饰符**：
 *
 *     public interface PoolMemberMapper {
 *       List<PoolMembershipRow> selectMemberCounts(List<Long> poolIds);
 *     }
 *
 *   `METHOD_RE` 要求 `public|protected|private` ——
 *   所以**接口里的方法一个都匹配不到**。
 *
 * ★ 后果（用户可见的断链）：
 *
 *   `PoolMemberMapper` 被扫成**零方法**的空壳 →
 *     · 树里 Mapper 项是空的
 *     · 方法级边找不到目标方法 → `memberCounts → selectMemberCounts` 断掉
 *
 *   ★ 这正是 MyBatis Mapper 接口的常态 ——
 *     它们通常**没有** `public` 修饰符（默认就是 public）。
 *
 * ★ 判据：返回类型 + 方法名 + 参数列表，
 *   且**不能**是 `new`/控制流关键字。
 */
const INTERFACE_METHOD_RE =
  /(?:default\s+|static\s+|abstract\s+)*([\w.]+(?:\s*<[^<>]*(?:<[^<>]*>)?[^<>]*>)?(?:\[\])?)\s+(\w+)\s*\(((?:[^()]|\([^()]*\))*)\)\s*(?:throws\s+[\w.,\s]+)?\s*[;{]/g;

/** ★ 控制流 / 保留字 —— 不能当方法名。 */
const CONTROL_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'catch',
  'try',
  'finally',
  'return',
  'new',
  'throw',
  'throws',
  'assert',
  'synchronized',
  'super',
  'this',
  'break',
  'continue',
  'instanceof',
  'class',
  'interface',
  'enum',
  'record',
  'extends',
  'implements',
]);

/** ★ 这个源文件是不是一个接口声明。 */
function isInterfaceSource(source: string): boolean {
  return /^\s*(?:public\s+)?interface\s+\w+/m.test(source);
}

/** import 语句 —— 提取跨文件引用的关键。 */
const IMPORT_RE = /^\s*import\s+(?:static\s+)?([\w.]+(?:\.\*)?)\s*;/gm;
/** 字段/局部变量声明 —— `private final FooService fooService;` */
const FIELD_DECL_RE =
  /(?:private|protected|public)\s+(?:static\s+|final\s+|volatile\s+)*([\w.]+(?:<[^>]+>)?(?:\[\])?)\s+(\w+)\s*(?:=|;|,)/g;
/** 构造/方法参数注入 —— `(FooService fooService)` */
const PARAM_TYPE_RE = /\b([A-Z]\w+)\s+\w+\s*(?:,|\))/g;
/**
 * ★ 继承 / 实现 —— `class Foo extends Base implements Bar`
 *
 *   这是**持久层 → 实体层**链路的关键：
 *   MyBatis 的 `FooMapper extends BaseMapper<FooPO>` 靠 import 抽不到 PO，
 *   但实体类通常会在 Mapper 的方法签名里出现。
 *   继承链本身也要抽 —— `XxxServiceImpl extends XxxServiceImplBase` 这种
 *   项目内的基类也是链路的一环。
 */
const EXTENDS_RE = /\b(?:extends|implements)\s+([\w.]+(?:<[^>]*>)?)/g;

/** Java 适配器。 */
export const javaAdapter: StackAdapter = {
  stack: 'java',
  label: 'Java / Spring Boot',
  matches: (file) => file.endsWith('.java'),
  scan(file, source, ctx): CodeUnit[] {
    const classMatch = CLASS_RE.exec(source);
    if (!classMatch) return [];

    const className = classMatch[1]!;
    const packageName = /^\s*package\s+([\w.]+)\s*;/m.exec(source)?.[1];
    const { annotations, routeBase } = parseAnnotations(source);

    // 领域标注
    const domain = annotations.find((a) => a.name === 'Domain' || a.name === 'PrimaryDomain')?.args;
    const secondary = annotations
      .filter((a) => a.name === 'SecondaryDomain')
      .flatMap((a) => parseStringList(a.args ?? ''));

    // ══════════════════════════════════════════════════════════
    // ★★★ v10：kind 推导 —— 注解优先，其次类名后缀
    // ══════════════════════════════════════════════════════════
    //
    //   ★★★ 关键：要**记住 kind 是从哪来的** ★★★
    //
    //   旧实现：
    //     const kind = kindFromAnnotations(annotations) ?? kindFromName(className);
    //
    //   ★ 问题：来源信息丢了 ——
    //     `kindFromName('UserMapper')` 判出的 'repository'
    //     和 `kindFromAnnotations(['Mapper'])` 判出的 'repository'
    //     在下游**完全一样**，都享受 `roleSource='fact'` 的不可纠正特权。
    //
    //     实证：
    //       `LoginRateLimiter`（@Service，真注解）→ 功能层（对）
    //       `SomeHelper`（靠 *Helper 名字）      → 也被当硬事实（错）
    //
    //   ★ 名字判出来的只能享受「可纠正」的待遇。
    const kindFromAnn = kindFromAnnotations(annotations);
    const kind: CodeUnit['kind'] =
      kindFromAnn ?? kindFromName(className) ?? 'support';
    // ★ 来源标记 —— 注解 = 事实，名字 = 约定
    const kindSource: RoleSource = kindFromAnn ? 'fact' : 'name';

    // ★ interface 声明 —— Spring 的接口/实现分离
    //   接口本身也是链路的一环（Controller 注入的就是它）
    //   MyBatis Mapper 是 interface + @Mapper 注解 → 持久层
    const isInterface = isInterfaceSource(source);
    let finalKind: CodeUnit['kind'] = isInterface
      ? kind === 'repository'
        ? 'repository'
        : 'interface'
      : kind;

    // ══════════════════════════════════════════════════════════
    // ★★★ v11：**Lombok 数据载体** —— `@Data` / `@Value` / `@Builder` 的纯数据类
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（实测 demo-workspace）：
    //     `AgentModelRuntime`（`@Data @Builder`，只有 9 个字段、没有方法）
    //     → 名字后缀 `Runtime` → roleFromName 判成**功能层** ❌
    //
    //   ★ 它到底是什么：
    //     一个纯粹的**数据载体** —— 只在模块内流动的运行参数。
    //     它不编排任何业务，也���不访问任何资源 ——
    //     它是**数据体**，不是功能层。
    //
    //   ★ 判据（语法级事实，不靠名字）：
    //     ① 有 Lombok 数据注解（`@Data` / `@Value` / `@Builder` / `@Getter`）
    //     ② 类里**没有方法**（只有字段）
    //     ③ 有字段
    //
    //   ★ 为什么「没有方法」是关键：
    //     `@Data` 会生成 getter/setter，但那是**编译期生成的**，
    //     源码里看不到 —— 所以源码里没有方法 = 只有数据。
    //     而 `@Builder` 的 `builder()` 也是生成的，源码同样没有。
    //
    //   ★ 判据②③合起来 = 「这是一个纯数据类」。
    //     有方法的 `@Data` 类（比如带业务方法的 DTO）不算 —— 那是行为类。
    const lombokData =
      LOMBOK_DATA_ANNOTATIONS.some((a) => annotations.some((x) => x.name === a)) &&
      !hasMethodDeclaration(source) &&
      hasFieldDeclaration(source);
    if (lombokData && finalKind === 'support') {
      // ★ kind 也要改成 data —— 否则树的「数据体」分类会漏掉它
      finalKind = 'dto';
    }

    // ★ 语义角色 —— 技术栈无关的分层判定
    //
    //   ★ v10：接口的角色也要带上 kind 来源 ——
    //     `@Mapper` 注解的接口 → fact
    //     靠 `*Mapper` 名字的接口 → name（可被结构证据推翻）
    const baseRole = isInterface
      ? roleOfInterface(className, kindSource)
      : roleOfClass(finalKind, className, kindSource);

    // 表
    const tables: TableRef[] = [];
    const tableAnn = annotations.find((a) => a.name === 'Table' || a.name === 'TableName');
    const tableName = tableAnn ? parseStringArg(tableAnn.args ?? '') : undefined;
    if (tableName) {
      const [schema, key] = tableName.includes('.') ? tableName.split('.', 2) : [undefined, tableName];
      tables.push({ key: key ?? tableName, schema, belong: 'primary', via: 'orm' });
    }

    // 路由
    const routes: Route[] = [];
    for (const raw of extractMethods(source)) {
      if (raw.isDeclaration) continue;
      const methodAnnotations = parseMethodAnnotations(raw.raw);
      // ★ 必须优先找具体方法注解（@GetMapping 等）。
      //   方法切片会带上类级 @RequestMapping（它在 180 字窗口内），
      //   若按顺序 find 会先命中 RequestMapping，而它没有对应 HTTP 方法 → 路由被丢掉。
      const specific = methodAnnotations.filter((a) =>
        ['GetMapping', 'PostMapping', 'PutMapping', 'DeleteMapping', 'PatchMapping'].includes(a.name),
      );
      // 多个 RequestMapping 时取最后一个 —— 切片里靠后的那个才是方法自己的
      const requestMappings = methodAnnotations.filter((a) => a.name === 'RequestMapping');
      const httpAnn = specific[specific.length - 1] ?? requestMappings[requestMappings.length - 1];
      if (!httpAnn) continue;
      const method = httpMethodOf(httpAnn.name, httpAnn.args);
      if (!method) continue;
      const subPath = parseStringArg(httpAnn.args ?? '') ?? '';
      const path = joinPath(routeBase, subPath);
      const params = parseParams(raw.params);
      const returnType = unwrapType(raw.returnType);
      const permission = methodAnnotations.find(
        (a) => a.name === 'RequirePermission' || a.name === 'RBACRequirePermission',
      )?.args &&
        parseStringArg(
          methodAnnotations.find(
            (a) => a.name === 'RequirePermission' || a.name === 'RBACRequirePermission',
          )!.args ?? '',
        );
      routes.push({
        method,
        path,
        rawPath: path,
        handler: raw.name,
        params,
        returns: returnType,
        permission: permission ?? undefined,
        stack: 'java',
      });
    }

    // 方法签名（过滤掉注解行和类声明）
    // ★★ 方法级调用边 —— 需要字段类型表来反推接收者
    const fieldTypes = extractFieldTypes(source);
    // ★★★ v14：**本类已声明的方法名** —— 用来识别「同类裸调用」。
    //
    //   ★ 必须**先**把所有方法切出来才能知道这个集合 ——
    //     `memberCounts(rows)` 里的 `memberCounts` 要能和本类的声明对上，
    //     才知道它是「同类调用」而不是「调用了某个外部工具」。
    const rawMethods = extractMethods(source).filter((m) => m.isDeclaration !== true);
    const selfMethodNames = new Set(rawMethods.map((m) => m.name));
    const methods: MethodSig[] = rawMethods.map((m) => {
        // ★ 调用边从**方法体**里抽 —— raw 窗口只有 180 字符，
        //   装不下完整方法体，方法级调用边必须用 body。
        //
        // ★★★ v5：接收者类型解析 —— 三个来源，优先级从高到低：
        //   ① 字段声明（`private final PoolService poolService`）—— 注入依赖
        //   ② 方法参数（`public void f(PoolMapper mapper)`）—— 临时注入
        //   ③ 局部变量（`PoolMapper mapper = ...`）—— 方法内新建
        //
        //   三个来源合并成一张表 —— 变量名唯一即可。
        const receiverTypes = new Map(fieldTypes);
        for (const [name, type] of extractParamTypes(m.params)) {
          if (!receiverTypes.has(name)) receiverTypes.set(name, type);
        }
        for (const [name, type] of extractLocalVarTypes(m.body)) {
          if (!receiverTypes.has(name)) receiverTypes.set(name, type);
        }
        const calls = extractMethodCalls(m.body, receiverTypes, className, selfMethodNames);
        return {
          name: m.name,
          params: parseParams(m.params),
          returns: unwrapType(m.returnType),
          annotations: m.annotations?.length ? m.annotations : undefined,
          calls: calls.length ? calls : undefined,
        };
      });

    // DTO 字段
    const fields: FieldSig[] = [];
    if (
      kind === 'request' ||
      kind === 'response' ||
      kind === 'dto' ||
      kind === 'po' ||
      kind === 'vo' ||
      kind === 'bo' ||
      // ★ v11：Lombok 数据载体（`@Data @Builder`）也要抽字段 ——
      //   否则它的字段信息全丢，用户看不到「这个数据体装了什么」。
      lombokData
    ) {
      for (const f of extractFields(source)) {
        fields.push({ name: f.name, type: f.type, required: f.required });
      }
    }

    // ★ 跨文件引用 —— 这是链路能往下走的关键。
    //   没有 refs，链路就停在 Controller 一层，后端永远是「1 层链路」。
    const refs = extractJavaRefs(source, className);

    // ★★★ 类级依赖 —— UML 类图的「字段」区
    const deps = extractDeps(source, className);

    // ★★★ v11：**Lombok 数据载体** —— 合成 getter / setter
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题：
    //     `AgentModelRuntime`（`@Data @Builder`）源码里**一个方法都没有** ——
    //     但 getter/setter 是 `@Data` **明确声明**要生成的。
    //
    //   ★ 为什么必须合成：
    //     用户问「这个数据体有哪些方法」时，答案是
    //     `getConfigId()` / `getName()` / `getProvider()` …
    //     没有它们，树上和画布上只能看到一个光秃秃的文件框 ——
    //     正是用户反馈的「只显示关联代码文件，没有显示关联的方法」。
    //
    //   ★ 合成依据：**字段列表** —— `@Data` 对每个字段生成一对访问器。
    //     字段是源码里的事实，方法名是 Lombok 的**约定**（`getX` / `setX`）。
    //
    //   ★ 标记为 `inherited` —— 和 Mapper 的继承方法一样，
    //     下游能知道「这是合成的，不是源码里写的」。
    const lombokMethods = lombokData
      ? synthesizeLombokAccessors(
          extractFields(source).map((f) => ({ name: f.name, type: f.type })),
        )
      : [];

    // ══════════════════════════════════════════════════════════
    // ★★★ v11：**MyBatis-Plus 空 Mapper** —— 补上继承来的方法
    // ══════════════════════════════════════════════════════════
    //
    //   ★ 问题（实测 demo-workspace）：
    //     `public interface AgentConversationMapper extends BaseMapper<AgentConversationPO> {}`
    //     —— 空接口，**一个方法都没有**。
    //
    //     结果：
    //       ① 树里点开这个 Mapper，只看到文件名，看不到任何方法
    //       ② 画布上这个框永远是 `method=-`
    //
    //   ★ 解法：
    //     `selectList` / `selectById` / `updateById` 这些方法
    //     **确实存在**（运行时由 MyBatis-Plus 提供）——
    //     所以把它们补到这个单元的 `methods` 上。
    //
    //   ★ 为什么必须在这里补（而不是只在方法级边推导时合成）：
    //     方法级边推导是**按需**的 —— 只有链路上那个方法才被推。
    //     而树是**全量**的 —— 用户直接点开一个 Mapper，
    //     看不到方法就说「这个 Mapper 没方法」❌
    //
    //   ★ 判据（三条全中）：
    //     ① 是 Mapper（`@Mapper` 注解 / `*Mapper` / `*Dao` 名字）
    //     ② 源码里**自己没声明**方法（真的是空的）
    //     ③ 继承链上有 `BaseMapper` / `BaseMapperPlus`
    const mapperMethods = synthesizeMapperMethods({
      kind: finalKind,
      className,
      source,
      methods,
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
        //   ★ Spring 的注解已经很准，但资源判据能纠正「注解与实际不符」的情况
        resourceUse: detectJavaResourceUse(source),
        // ★★★ v10：注解级资源判据 —— `@FeignClient` / `@KafkaListener` 等
        //
        //   ★ 这类注解声明的资源，**类型名里没有任何线索**：
        //     `CollectorClient` 既不含 Http 也不含 RestTemplate ——
        //     只有 `@FeignClient` 能识别它是「访问外部服务」。
        //
        //   ★ 合并进 resourceUse —— 让下游只认一个入口。
        ...(() => {
          const ann = detectJavaResourceByAnnotations(annotations);
          if (!ann) return {};
          const ru = detectJavaResourceUse(source) ?? {};
          // ★ 注解判定的优先（它是明确的声明）
          if (!ru.direct) ru.direct = ann;
          if (!ru.held) ru.held = ann;
          ru.evidence = [...(ru.evidence ?? []), `注解声明资源：${ann}`];
          return { resourceUse: ru };
        })(),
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
    const { routeBase } = parseAnnotations(source);
    const unitIdValue = unitId(ctx.projectId, 'java', className);
    const entries: RawEntry[] = [];

    for (const raw of extractMethods(source)) {
      if (raw.isDeclaration) continue;
      const methodAnnotations = parseMethodAnnotations(raw.raw);
      const specific = methodAnnotations.filter((a) =>
        ['GetMapping', 'PostMapping', 'PutMapping', 'DeleteMapping', 'PatchMapping'].includes(a.name),
      );
      const requestMappings = methodAnnotations.filter((a) => a.name === 'RequestMapping');
      const httpAnn = specific[specific.length - 1] ?? requestMappings[requestMappings.length - 1];
      if (!httpAnn) continue;
      const method = httpMethodOf(httpAnn.name, httpAnn.args);
      if (!method) continue;
      const subPath = parseStringArg(httpAnn.args ?? '') ?? '';
      const path = joinPath(routeBase, subPath);
      const permission = methodAnnotations.find(
        (a) => a.name === 'RequirePermission' || a.name === 'RBACRequirePermission',
      )?.args &&
        parseStringArg(
          methodAnnotations.find(
            (a) => a.name === 'RequirePermission' || a.name === 'RBACRequirePermission',
          )!.args ?? '',
        );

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
    const { annotations } = parseAnnotations(source);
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
 * ★ 语义角色判定 —— 技术栈无关的分层。
 *
 *   ★ v3 模型（category + layer 两个正交维度）：
 *     entry       Controller / Router       → 入口层
 *     business    Service / UseCase         → 功能层
 *     persistence Repository / Mapper / DAO → 基础层
 *     po          PO / Entity               → 数据结构（不占层）
 *     util        工具类                     → 横切（不占层）
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ v10：`source` 参数 —— 「这个 kind 是从哪来的」
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 为什么要区分：
 *     `@Service` 注解 → 事实（fact），不可纠正
 *     `*Service` 名字 → 约定（name），**可被结构证据推翻**
 *
 *   ★ 实证：
 *     `LoginRateLimiter`（@Service）→ fact，但规则 -3 会用结构纠正它
 *     `SomeOrderService`（无注解，名字像）→ name，规则 2 能纠正它
 */
function roleOf(kind: CodeUnit['kind'], className: string, source: RoleSource): Role {
  switch (kind) {
    case 'controller':
    case 'router':
      // ★ 注解判定 —— 语法级事实
      return role('entry', source);
    case 'service':
      // ★ @Service 注解 —— 语法级事实
      //   ★ v10：名字判出来的 service 只是「约定」，可被纠正
      return role('function', source);
    case 'repository':
      // ★ @Repository / @Mapper 注解 —— 语法级事实
      //
      //   ★ v10：用 foundationRole 而不是 role ——
      //     `role('foundation')` 不带 foundationKind，
      //     而「访问存储」正是基础层存储细分的定义。
      //     少了它，Mapper 的 kind 就丢了「存储」这个语义。
      return foundationRole('storage', source);
    // ★ PO / Entity —— 数据结构，不占层
    case 'po':
      return role('data', source);
    case 'config':
      return supportRole('config', source);
    // ★ 契约类 —— Request / Response / DTO / VO
    //   它们是层与层之间流动的数据载体，不是实现步骤，也不占层。
    case 'request':
    case 'response':
    case 'dto':
    case 'vo':
      return role('data', source);
    case 'support':
      // ★ 名字像工具类 → 判定的横切；否则 → 待定（等 refineRoles 定层）
      //   ★ 名字判定标记为 name → refineRoles 可以纠正它
      return /(Util|Helper|Utils|Converter|Assembler)$/.test(className)
        ? supportRole('util', 'name')
        : unknownRole();
    default:
      return unknownRole();
  }
}

/**
 * ★★★ 类的语义角色 —— kind 优先，名字后缀兜底。
 *
 *   `kind` 是**语法判定**（靠注解），`名字后缀` 是**语义判定**（靠约定）。
 *
 *   为什么要兜底：注解只覆盖了一部分类。
 *     @Service   → kind='service' → 功能层  ✅
 *     AgentServiceClient（无注解）→ kind='support' → 靠后缀 → 基础层 ✅
 *
 *   后缀优先于 kind 的两个特例：
 *     - `XxxServiceImpl` 有 @Service 注解 → 功能层（对）
 *     - `XxxMapper`      有 @Mapper 注解 → 基础层（对）
 *   所以 kind 先判，判不出再走后缀。
 */
function roleOfClass(
  kind: CodeUnit['kind'],
  className: string,
  source: RoleSource,
): Role {
  const byKind = roleOf(kind, className, source);
  // ★ kind 是 support（判不出）时，用名字后缀猜 —— 这才是救回链路的关键
  if (isUnresolved(byKind)) return roleFromName(className) ?? byKind;
  return byKind;
}

/**
 * ★★★ 接口声明的语义角色。
 *
 *   Service 接口  → 功能层（它是功能层的契约）
 *   Mapper 接口   → 基础层
 *   Client 接口   → 基础层（对外服务的客户端属于「访问外部资源」）
 *   其它接口      → 按名字后缀猜
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v10：`source` —— 「这个接口的 kind 是从哪来的」
 * ══════════════════════════════════════════════════════════════
 *
 *   ★ 关键区分：
 *     `@Mapper` 注解的接口 → fact（不可纠正）
 *       `public interface FooMapper extends BaseMapper<FooPO> {}`
 *
 *     靠 `*Mapper` 名字的接口 → name（可被纠正）
 *       `public interface FooMapper {}`   ← 没注解
 *
 *   ★ 为什么重要：
 *     名字判出来的「基础层」如果被标成 fact，
 *     `refineRoles` 就**永远改不了它** ——
 *     而一个没继承 BaseMapper、也没 @Mapper 的空接口，
 *     名字判定其实很弱。
 */
function roleOfInterface(className: string, source: RoleSource = 'name'): Role {
  // ★ 注解判出的 repository（@Mapper）→ 事实
  if (source === 'fact' && /(Repository|Mapper|Dao)$/.test(className)) {
    return foundationRole('storage', 'fact');
  }
  // ★ 其余一律按名字 —— 只是「约定」，可被结构证据推翻
  if (/(Repository|Mapper|Dao)$/.test(className)) return foundationRole('storage', 'name');
  if (/Service$/.test(className)) return role('function', 'name');
  if (/(Client|Provider|Gateway)$/.test(className)) {
    return foundationRole('remote', 'name');
  }
  // ★ 接口也按后缀猜 —— `FooFilter` / `FooRuntime` 这类接口很常见
  return roleFromName(className) ?? unknownRole();
}

/**
 * 解析类级注解（只取 `class` 关键字之前的）。
 *
 * ★ 必须与 parseMethodAnnotations 分开：
 *   类级注解在 `class` 之前，方法级注解在 `class` 之后。
 *   之前两者共用一个函数，靠 `m.index > classPos` 过滤 ——
 *   于是解析方法切片时，方法自己的 @GetMapping 被当成"类之后的注解"丢掉了，
 *   路由永远扫不出来。
 */
function parseAnnotations(source: string): {
  annotations: { name: string; args?: string }[];
  routeBase: string;
} {
  // ★ 类/接口/枚举声明的位置 —— 之前是类级注解，之后是方法级
  const classPos = source.search(/\b(?:class|interface|enum|record)\s+\w+/);
  // 只看声明之前（含声明本身之前）的部分
  const head = classPos >= 0 ? source.slice(0, classPos) : source;
  const annotations = collectAnnotations(head);
  const base = annotations.find((a) => a.name === 'RequestMapping');
  return {
    annotations,
    routeBase: base ? (parseStringArg(base.args ?? '') ?? '') : '',
  };
}

/**
 * 解析方法级注解。
 *
 * 传入的是方法附近的切片；切片里通常只有方法自己的注解，
 * 但也可能带上类声明（如 @RestController 在 180 字窗口内）。
 * 这里保留全部注解，由调用方按名字挑（@GetMapping 等）。
 */
function parseMethodAnnotations(slice: string): { name: string; args?: string }[] {
  return collectAnnotations(slice);
}

/** 收集一段文本里的所有注解。 */
function collectAnnotations(text: string): { name: string; args?: string }[] {
  const annotations: { name: string; args?: string }[] = [];
  ANNOTATION_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ANNOTATION_RE.exec(text))) {
    annotations.push({ name: normalizeAnnotation(m[1] ?? ''), args: m[2] });
  }
  return annotations;
}

/** 从注解参数里抽第一个字符串字面量。 */
function parseStringArg(args: string): string | undefined {
  const m = /(?:value\s*=\s*)?"([^"]+)"/.exec(args) ?? /'([^']+)'/.exec(args);
  return m?.[1];
}

/** 从注解参数里抽字符串数组。 */
function parseStringList(args: string): string[] {
  const values: string[] = [];
  const re = /"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(args))) values.push(m[1]!);
  return values;
}

/** HTTP 方法。 */
function httpMethodOf(annotation: string, args?: string): Route['method'] | undefined {
  const map: Record<string, Route['method']> = {
    GetMapping: 'GET',
    PostMapping: 'POST',
    PutMapping: 'PUT',
    DeleteMapping: 'DELETE',
    PatchMapping: 'PATCH',
  };
  if (map[annotation]) return map[annotation];
  // 方法级 @RequestMapping(method = RequestMethod.GET)
  if (annotation === 'RequestMapping') {
    const m = /RequestMethod\.([A-Z]+)/i.exec(args ?? '');
    const verb = m?.[1]?.toUpperCase();
    if (verb && verb in { GET: 1, POST: 1, PUT: 1, DELETE: 1, PATCH: 1, HEAD: 1, OPTIONS: 1 }) {
      return verb as Route['method'];
    }
  }
  return undefined;
}

/** 拼路径，去重复斜杠并统一前缀。 */
function joinPath(base: string, sub: string): string {
  const full = `${base}/${sub}`.replace(/\/{2,}/g, '/');
  return full.length > 1 ? full.replace(/\/$/, '') : full;
}

/** 按注解推 kind。 */
function kindFromAnnotations(annotations: { name: string }[]): CodeUnit['kind'] | undefined {
  const names = annotations.map((a) => a.name);
  if (names.includes('RestController') || names.includes('Controller')) return 'controller';
  if (names.includes('Service')) return 'service';
  if (names.includes('Repository') || names.includes('Mapper')) return 'repository';
  if (names.includes('Entity') || names.includes('Table') || names.includes('TableName')) return 'po';
  return undefined;
}

/**
 * ★★★ v11：Lombok 的「数据载体」注解。
 *
 * ★ 这些注解的语义是「**自动生成访问器**」——
 *   它们声明「这个类只有数据，没有手写行为」。
 *
 *   @Data    —— getter + setter + equals + hashCode + toString
 *   @Value   —— 不可变版的 @Data
 *   @Builder ——  builder() 工厂（同样是生成的方法）
 *   @Getter  —— 只生成 getter
 *
 * ★ 加上「源码里没有方法」的判据 →
 *   它就确凿是一个**纯数据类**（数据体），而不是功能层。
 */
const LOMBOK_DATA_ANNOTATIONS = ['Data', 'Value', 'Builder', 'Getter', 'Setter'];

/**
 * ★★★ v11：**Lombok 访问器合成** —— `@Data` 对每个字段生成一对 getter/setter。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 命名约定（Lombok 的公开规范）
 *
 *   `getConfigId()` / `setConfigId(Long)`
 *   `getName()`     / `setName(String)`
 *
 *   ★ 布尔字段用 `isXxx()` —— Lombok 对 `boolean`（原始类型）用 `is`，
 *     对 `Boolean`（包装类型）用 `get`。这里**两种都生成**，
 *     因为静态分析分不清调用方写的是哪个 ——
 *     多一个方法不影响正确性，少一个会断链。
 *
 *   ★ 标记为 `inherited` —— 下游能知道这是**合成的**，
 *     不是源码里写的（`@Data` 是编译期生成的）。
 */
function synthesizeLombokAccessors(
  fields: { name: string; type: string }[],
): MethodSig[] {
  const out: MethodSig[] = [];
  const seen = new Set<string>();

  const push = (
    name: string,
    params: { name: string; type: string }[],
    returns?: string,
  ): void => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push({ name, params, returns, annotations: ['inherited'] });
  };

  for (const f of fields) {
    const cap = f.name.charAt(0).toUpperCase() + f.name.slice(1);
    const isBool = /^(?:boolean|Boolean)$/.test(f.type.trim());
    // ★ getter
    push(isBool ? `is${cap}` : `get${cap}`, [], f.type.trim());
    if (isBool) {
      // ★ Boolean 包装类型 —— Lombok 用 get
      push(`get${cap}`, [], f.type.trim());
    }
    // ★ setter
    push(`set${cap}`, [{ name: f.name, type: f.type.trim() }], 'void');
  }

  return out;
}

/**
 * ★★★ v11：**MyBatis-Plus 空 Mapper** —— 补上继承来的方法。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判据（三条全中才补）
 *
 *   ① 是 Mapper —— `@Mapper` / `@Repository` 注解，或 `*Mapper` / `*Dao` 名字
 *   ② 源码里**自己没声明**方法（真的是空接口）
 *   ③ 继承链上有 `BaseMapper` / `BaseMapperPlus`
 *
 * ★★ 为什么必须补
 *
 *   MyBatis-Plus 的标准写法是空接口：
 *
 *     @Mapper
 *     public interface AgentConversationMapper extends BaseMapper<AgentConversationPO> {}
 *
 *   ★ 源码里一个方法都没有 —— 但 `selectList` / `selectById` / `updateById`
 *     这些方法**在运行时确实存在**（由 BaseMapper 提供）。
 *
 *   不补的话：
 *     · 树里点开这个 Mapper —— 只有文件名，看不到任何方法
 *     · 画布上这个框 —— 永远是 `method=-`
 *
 * ★★ 置信度怎么表达
 *
 *   这些方法是**合成的**，不是源码里读到的 ——
 *   所以打一个标记，让下游知道「这是推断出来的」。
 *   `MethodSig.annotations` 放 `['inherited']`。
 *
 * @returns 合成的方法集（不满足条件时返回空数组）
 */
function synthesizeMapperMethods(args: {
  kind: CodeUnit['kind'];
  className: string;
  source: string;
  methods: MethodSig[];
}): MethodSig[] {
  const { kind, className, source, methods } = args;

  // ① 是 Mapper 吗？
  const isMapper =
    kind === 'repository' ||
    /@(?:Mapper|Repository)\b/.test(source) ||
    /(Mapper|Dao)$/.test(className);
  if (!isMapper) return [];

  // ② 自己声明了方法吗？—— 有就别合成（源码里的更准确）
  if (methods.length) return [];

  // ③ 继承链上有 BaseMapper 吗？
  const extendsBaseMapper = /extends\s+[\w.]*\b(BaseMapper|BaseMapperPlus)\b/.test(source);
  if (!extendsBaseMapper) return [];

  // ★ 合成 —— 全部标准 CRUD 方法
  return BASE_MAPPER_METHODS.map((name) => ({
    name,
    params: [],
    // ★ 标记为「继承来的」—— UI 可以据此显示成虚线/灰显
    annotations: ['inherited'],
  }));
}

/**
 * ★★★ v11：源码里**有没有手写的方法声明**。
 *
 * ★ 判据（语法级）：
 *   `public` / `protected` / `private` 修饰的、有参数列表和 `(` 的成员。
 *
 * ★ 要排除：
 *   · 构造器 —— `public AgentModelRuntime() {`（也是生成的构造）
 *   · 控制流关键字 —— `if (` / `for (` / `while (` / `switch (`
 *   · catch —— `catch (`
 *
 * ★ 用的是 `extractMethods` 同款的正则思路 ——
 *   宁可漏判（把行为类当数据类，错了但安全），不要误判。
 */
function hasMethodDeclaration(source: string): boolean {
  const re = /\b(public|protected|private)\s+(?!class\b|interface\b|enum\b)[\w<>,.\[\]?\s]*?\s(\w+)\s*\([^)]*\)\s*(?:throws\s+[\w.,\s]+)?\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const name = m[2]!;
    // ★ 构造器 —— 名字和类名相同（这里近似：没有返回类型也算构造器）
    //   构造器也算「行为」吗？不 —— @Builder/@Data 生成的构造器在源码里看不到。
    //   但如果源码里**手写**了构造器（带参数初始化逻辑），那是有行为的。
    //   保守起见：手写构造器也算「有方法」。
    if (name === source.match(/class\s+(\w+)/)?.[1]) continue;
    return true;
  }
  return false;
}

/**
 * ★★★ v11：源码里**有没有字段声明**。
 *
 * ★ 判据：`private` / `public` / `protected` + 类型 + 名字 + `;` 或 `=`。
 */
function hasFieldDeclaration(source: string): boolean {
  return /^\s*(?:private|public|protected)\s+(?:static\s+|final\s+|transient\s+|volatile\s+)*[\w<>,.?\[\]\s]+?\s+\w+\s*(?:[;=])/m.test(
    source,
  );
}

/**
 * ★ 抽取方法签名（粗粒度，Phase 1 用 tree-sitter 替换）。
 *
 * ★★ 三个关键点：
 *
 *   1. **注解要单独抽** —— `@PostMapping` / `@RequestBody` / `@Override`
 *      都是方法上的信息，对「这个接口怎么调」很有用。
 *
 *   2. **方法体要拿到** —— 方法级调用边（`calls`）全靠它。
 *
 *   3. **类声明要排除** —— 正则会把 `class Foo extends Bar` 误当成方法。
 *      判据：匹配位置前没有修饰符关键字（public/protected/private/static/final/abstract），
 *      且类型名以大写开头（Java 类型惯例）。
 */
function extractMethods(source: string): {
  raw: string;
  returnType: string;
  name: string;
  params: string;
  /** 访问修饰符（public/protected/private） */
  modifier?: string;
  /** 方法上的注解名（不含 @） */
  annotations?: string[];
  /** 方法体（含大括号） */
  body: string;
  /** ★ 这是不是类/接口声明误匹配出来的 */
  isDeclaration: boolean;
}[] {
  const results: {
    raw: string;
    returnType: string;
    name: string;
    params: string;
    modifier?: string;
    annotations?: string[];
    body: string;
    isDeclaration: boolean;
  }[] = [];
  METHOD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = METHOD_RE.exec(source))) {
    const modifier = m[1]!;
    const returnType = m[2]!;
    const name = m[3]!;
    const params = m[4] ?? '';

    // ── raw 窗口：方法前的注解 + 签名 ──
    //   ★ 保持 180 字符 —— 路由识别靠这个窗口里的注解，
    //     窗口太大会把**上一个方法的注解**捞进来，导致路由挂错方法。
    const before = source.slice(Math.max(0, m.index - 180), m.index);
    const raw = before + m[0];

    // ── 方法体：从 '{' 开始按花括号配平 ──
    const body = extractJavaBody(source, m.index + m[0].length);

    // ── 注解：只看紧挨着方法签名的那一段 ──
    const annotations = extractTrailingAnnotations(before);

    // ★ 判定「是不是真方法」——
    //   1. 返回类型是 class/interface/enum/record → 类声明
    //   2. 没有访问修饰符 → 不是方法（Java 方法至少有 public/protected/private）
    //   3. 名字是类名 → 构造器（构造器没有返回类型，但这里 type 是类名）
    //   4. 有修饰符但没有方法体 → 抽象方法 / 接口方法（合法，保留）
    const isDeclaration =
      returnType === 'class' ||
      returnType === 'interface' ||
      returnType === 'enum' ||
      returnType === 'record' ||
      !modifier;

    results.push({ raw, returnType, name, params, modifier, annotations, body, isDeclaration });
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v23：**接口方法** —— 没有访问修饰符的那些
  // ══════════════════════════════════════════════════════════
  //
  //   ★ `METHOD_RE` 只认带 `public|protected|private` 的方法。
  //     Java 的接口方法**默认就是 public**，源码里通常不写修饰符：
  //
  //       public interface PoolMemberMapper {
  //         List<PoolMembershipRow> selectMemberCounts(List<Long> poolIds);
  //       }
  //
  //   ★ 所以 MyBatis Mapper 接口被扫成**零方法**的空壳 ——
  //     方法级边找不到目标方法，链路在 Mapper 那一跳断掉。
  //
  //   ★ 这里补扫一遍**接口里的方法**（`;` 结尾的抽象方法 / `{}` 结尾的 default 方法）。
  if (isInterfaceSource(source)) {
    INTERFACE_METHOD_RE.lastIndex = 0;
    let im: RegExpExecArray | null;
    while ((im = INTERFACE_METHOD_RE.exec(source))) {
      const returnType = im[1]!;
      const name = im[2]!;
      const params = im[3] ?? '';

      // ── 跳过控制流 / 关键字 ──
      if (CONTROL_KEYWORDS.has(name)) continue;
      // ── 跳过类/接口声明 ──
      if (returnType === 'class' || returnType === 'interface') continue;
      // ── 跳过构造器形态（没有返回类型，`Foo bar(` 会被误当方法）──
      //   判据：返回类型以大写开头且名字和返回类型同段 —— 那是变量声明。
      if (/^[A-Z]/.test(returnType) && !/[\s.]/.test(returnType)) {
        // 泛型返回类型 `List<X>` 合法；裸大写类型（`String`）也合法 ——
        // 真正的歧义是 `Foo bar(` 这种**字段声明**，它没有 `;` 或 `{` 收尾。
        // 这里靠「后面紧跟 `;`/`{`」已经过滤掉了大部分。
      }

      // ── 已经由 METHOD_RE 抓到的不重复加 ──
      if (results.some((r) => r.name === name && r.isDeclaration !== true)) continue;

      const before = source.slice(Math.max(0, im.index - 180), im.index);
      const raw = before + im[0];
      const body = extractJavaBody(source, im.index + im[0].length);
      const annotations = extractTrailingAnnotations(before);

      results.push({
        raw,
        returnType,
        name,
        params,
        // ★ 接口方法没有访问修饰符 —— 标记成 'public'（Java 默认）
        modifier: 'public',
        annotations,
        body,
        isDeclaration: false,
      });
    }
  }

  return results;
}

/**
 * ★ 抽取紧挨在方法签名之前的注解。
 *
 *   从 `before` 的尾部往上扫，收集连续的 `@Xxx` 行。
 *   遇到非注解行就停（那是上一个方法的残留）。
 */
function extractTrailingAnnotations(before: string): string[] {
  const lines = before.split('\n');
  const out: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line) {
      // 空行 —— 如果已经收集到注解就停，否则继续往上找
      if (out.length) break;
      continue;
    }
    if (line.startsWith('@')) {
      for (const m of line.matchAll(/@([\w.]+)/g)) {
        out.unshift(normalizeAnnotation(m[1] ?? ''));
      }
      continue;
    }
    break; // 非注解行 → 停
  }
  return out;
}

/**
 * ★ 抽取 Java 方法体 —— 从 '{' 开始按花括号配平。
 *
 *   字符串字面量里的 '{' '}' 会干扰配平 —— 这里做一次简单处理。
 */
function extractJavaBody(source: string, from: number): string {
  const start = source.indexOf('{', from);
  if (start === -1) return '';
  let depth = 0;
  let inString: string | null = null;
  let inChar = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    // 字符串/字符字面量
    if (inString) {
      if (ch === '\\') {
        i++; // 跳过转义
        continue;
      }
      if (ch === inString) inString = null;
      continue;
    }
    if (inChar) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === "'") inChar = false;
      continue;
    }
    if (ch === '"') {
      inString = '"';
      continue;
    }
    if (ch === "'") {
      inChar = true;
      continue;
    }
    // 行注释
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i);
      if (nl === -1) return source.slice(start + 1);
      i = nl;
      continue;
    }
    // 块注释
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i);
      if (end === -1) return source.slice(start + 1);
      i = end + 1;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start + 1, i);
    }
  }
  return source.slice(start + 1);
}

/**
 * ★★ 方法级调用抽取 —— 「这个方法体里调了谁」。
 *
 *   目标形态：
 *     this.poolService.listPools(q)   → owner=poolService, receiver=PoolService
 *     poolMapper.selectByCondition(x)  → owner=poolMapper, receiver=PoolMapper
 *     helper.doIt()                   → owner=helper
 *     this.helper()                   → owner=this
 *
 * ★ 只记**带接收者**的调用 —— 裸方法名（`validate(x)`）多半是本类自己的方法，
 *   记进去噪音太大（而且自己调自己是死循环边的来源）。
 *
 * ★ receiver 是**线索**，不是结论 —— 它靠「字段声明的类型」反推，
 *   反推不到就留空，让上层结合 refs 一起看。
 */
function extractMethodCalls(
  methodBody: string,
  fieldTypes: Map<string, string>,
  selfClass?: string,
  /** ★ v14：本类已声明的方法名 —— 用来识别「同类裸调用」 */
  selfMethodNames?: ReadonlySet<string>,
): MethodCall[] {
  const out: MethodCall[] = [];
  const seen = new Set<string>();

  // `接收者.方法名(` —— 接收者允许 this / 变量名 / 链式调用
  //
  // ★★★ v5 修复：**嵌套调用被吃掉**
  //
  //   老写法：`/(?:^|[^\w.$])(...)\s*\.\s*(\w+)\s*\(/g`
  //   —— 前面的「分隔符」被**消费**掉了，于是同一个语句里的第二个调用接不上：
  //
  //     return ApiResponse.ok(authService.login(request));
  //            ^^^^^^^^^^^^^ 吃掉 '(' 之后，authService.login 匹配不上
  //
  //   → 结果：**嵌套在别人参数里的调用全都丢了**。
  //     而 `return ApiResponse.ok(...)` 恰恰是最典型的 Controller 写法 ——
  //     也就是说「接口 → Service」这一跳，最关键的那一条恰好丢了。
  //
  //   新写法：用 **lookbehind**（零宽断言）代替消费式前缀。
  //   看的是「前面那个字符是什么」，但不把它吃掉。
  //   (?<![\w.$]) 的含义：前面不能是单词字符 / 点 —— 保证切在标识符边界上。
  const re = /(?<![\w.$])(this(?:\.\w+)*|\w+)\s*\.\s*(\w+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(methodBody))) {
    const owner = m[1]!;
    const target = m[2]!;

    // ★ 过滤噪音 ——
    //   · `this` 单独出现 → 调的是本类方法，交给 refs 处理
    //   · 链式调用 `a.b.c()` → owner 记 `a.b`
    //   · 常见的非方法调用（字符串 / 集合 / 系统类）
    if (owner === 'this') continue;
    if (target === 'toString' || target === 'equals' || target === 'hashCode') continue;
    if (target === 'log' || target === 'info' || target === 'warn' || target === 'error' || target === 'debug') continue;

    // 链式调用 → 取最后一段作为 owner
    const lastSeg = owner.split('.').pop() ?? owner;

    // ★ 构造器调用 `new FooService()` —— owner 就是类型名。
    //   这不是「调用某个对象的方法」，而是「创建了一个对象」——
    //   属于引用关系（refs），不属于方法调用边。
    if (selfClass && lastSeg === selfClass) continue;
    if (new RegExp(`\\bnew\\s+${escapeRegExpClass(lastSeg)}\\s*\\(`).test(methodBody)) continue;

    // ★ JDK / 框架类型 —— 没有对应的代码单元，记进来只会污染
    if (JDK_TYPES.has(lastSeg)) continue;

    const receiver = fieldTypes.get(lastSeg);

    const raw = `${owner}.${target}`;
    if (seen.has(raw)) continue;
    seen.add(raw);

    out.push({
      target,
      owner: lastSeg,
      receiver,
      raw,
      // ★★★ v9：调用实参 —— 「这次调用把谁传进去了」
      //
      //   ★ 为什么需要：
      //     Spring/MyBatis-Plus 的常见写法是**把 Mapper 当参数传给工具方法**：
      //
      //       List<NoticePO> rows = TopN.query(noticeMapper, wrapper, n);
      //
      //     这里 `noticeMapper` 是**实参**，不是接收者 ——
      //     所以调用边是 `TopN.query`，而 `NoticeMapper` 压根没出现在
      //     `receiver` 里。
      //
      //   ★ 有了 args，就能顺着实参找到「这个 Service 方法最终碰了哪个 Mapper」。
      args: extractCallArgs(methodBody, m.index + m[0].length),    });
  }

  // ══════════════════════════════════════════════════════════
  // ★★★ v14：**同类裸调用** —— `memberCounts(rows)`
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 问题（用户原话：「链路断在 Service 内部」）：
  //
  //     public List<PoolVO> list(PoolQuery q) {
  //       List<StockPoolPO> rows = stockPoolMapper.selectPage(q);
  //       Map<Long, Integer> counts = memberCounts(rows);   ← ★ 裸调用
  //       return toVO(rows, counts);
  //     }
  //
  //     private Map<Long, Integer> memberCounts(List<StockPoolPO> rows) {
  //       return poolMemberMapper.selectMemberCounts(rows);
  //     }
  //
  //   ★ Java 里同类的私有辅助方法**不需要接收者**。
  //     上面只记「带接收者」的调用（`x.y()`）——
  //     这条边整个丢了，方法级链子在「Service 内部」就断了，
  //     `PoolMemberMapper.selectMemberCounts` 完全看不见。
  //
  //   ★ 解法的**安全边界**（宁缺毋滥）：
  //     只有当调用名**恰好**是本类已声明的方法名时，才标成「同类调用」。
  //
  //       memberCounts(rows)  → 本类有 memberCounts → ✅ 同类调用
  //       Validate.check(...) → 本类没有 check      → ❌ 不是同类调用
  //
  //   ★ 还要排除**方法声明本身** ——
  //     `private Map<Long, Integer> memberCounts(...)` 里的 `memberCounts`
  //     是声明，不是调用 —— 否则会产生自环边。
  if (selfMethodNames && selfMethodNames.size) {
    // ── 先把「声明区」切掉 ──
    //   方法体是从 `{` 开始的 —— 只扫 `{` 之后的部分。
    const braceAt = methodBody.indexOf('{');
    const bodyOnly = braceAt >= 0 ? methodBody.slice(braceAt + 1) : methodBody;

    // ★ 裸调用 —— 一个标识符后面紧跟 `(`，且前面不是标识符/点
    const bareRe = /(?<![\w.$])([A-Za-z_]\w*)\s*\(/g;
    let bm: RegExpExecArray | null;
    while ((bm = bareRe.exec(bodyOnly))) {
      const name = bm[1]!;
      // ★ 关键字 / 控制流 —— 不是方法调用
      if (
        name === 'if' ||
        name === 'for' ||
        name === 'while' ||
        name === 'switch' ||
        name === 'catch' ||
        name === 'return' ||
        name === 'new' ||
        name === 'super' ||
        name === 'this' ||
        name === 'assert' ||
        name === 'synchronized' ||
        name === 'try'
      ) {
        continue;
      }
      // ★ 必须是本类声明过的方法
      if (!selfMethodNames.has(name)) continue;

      const raw = name;
      if (seen.has(raw)) continue;
      seen.add(raw);

      out.push({
        target: name,
        // ★ 没有接收者 —— 「同类」的标记
        owner: undefined,
        receiver: undefined,
        raw,
        // ★★★ `self: true` —— 告诉下游「这是同类调用」
        //
        //   ★ 为什么用**独立的标志位**而不是靠 owner 缺失来判断：
        //     owner 缺失也可能是「调用了一个静态导入的方法」——
        //     那种情况本类并没有声明它，不该被当成同类调用。
        self: true,
      });
    }
  }

  return out;}

/**
 * ★★★ v9：抽取一次调用的**实参** —— 「传了谁进去」。
 *
 * ★ 用途：
 *   `TopN.query(noticeMapper, wrapper, n)`
 *   → args = ['noticeMapper', 'wrapper', 'n']
 *
 *   有了它才能知道「这个 Service 方法最终操作了哪个 Mapper」——
 *   因为 Mapper 是**作为参数**传进去的，不是接收者。
 *
 * @param body 方法体
 * @param from 括号位置（`(` 的下标 + 1）
 */
function extractCallArgs(body: string, from: number): string[] | undefined {
  const args: string[] = [];
  let depth = 0;
  let current = '';
  let inString: string | null = null;

  for (let i = from; i < body.length; i++) {
    const ch = body[i]!;

    // ── 字符串字面量 ──
    if (inString) {
      if (ch === '\\') {
        current += ch + (body[i + 1] ?? '');
        i++;
        continue;
      }
      if (ch === inString) {
        inString = null;
        current += ch;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      current += ch;
      continue;
    }

    // ── 括号配对 ──
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) {
        // ★ 调用结束 —— 收尾
        if (current.trim()) args.push(current.trim());
        break;
      }
      depth--;
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  if (!args.length) return undefined;
  // ★ 只保留「像标识符」的实参 —— `n`、`wrapper`、`noticeMapper`
  //   复杂的表达式（`a + b`、方法调用）对找接收者没用。
  const simple = args.filter((a) => /^[A-Za-z_$][\w$]*$/.test(a));
  return simple.length ? simple : undefined;
}

/**
 * ★ JDK / 框架里最常见的类型 —— 调用它们没有「对应单元」，记了是噪音。
 */
const JDK_TYPES = new Set([
  'Objects', 'Arrays', 'List', 'Map', 'Set', 'Collection', 'Optional', 'Stream',
  'String', 'StringBuilder', 'StringBuffer', 'Integer', 'Long', 'Double', 'Float',
  'Boolean', 'Character', 'Byte', 'Short', 'Math', 'System', 'Thread',
  'Collectors', 'LocalDate', 'LocalDateTime', 'LocalTime', 'Instant', 'Duration',
  'UUID', 'Pattern', 'Matcher', 'Base64', 'Files', 'Paths',
]);

/** 正则转义（用于构造动态正则）。 */
function escapeRegExpClass(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * ★ 字段名 → 类型名 —— 用于反推接收者的类型。
 *
 *   `private final PoolService poolService;` → `poolService` → `PoolService`
 */
function extractFieldTypes(source: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /^\s*(?:private|public|protected)\s+(?:final\s+)?([\w<>,.?\[\]]+)\s+(\w+)\s*(?:=|;)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const type = (m[1] ?? '').trim();
    const name = m[2] ?? '';
    if (!type || !name) continue;
    // 剥掉泛型
    const bare = type.replace(/<.*$/, '');
    map.set(name, bare);
  }
  return map;
}

/**
 * ★★★ 方法参数 → 变量名 : 类型名 —— 反推接收者的第二种来源。
 *
 *   `public void f(PoolMapper mapper, LoginReq req)` →
 *     mapper → PoolMapper
 *     req    → LoginReq
 *
 * ★ 为什么重要：Controller 的方法参数里常常直接带 Service
 *   （虽然更常见是字段注入，但方法注入也很多）。
 */
function extractParamTypes(params: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!params?.trim()) return map;
  // ★ v12：用 `splitTopLevel` —— 裸 split(',') 会把注解参数里的逗号切坏
  for (const p of splitTopLevel(params)) {
    const cleaned = p.replace(/@[\w.]+(\([^)]*\))?/g, '').replace(/\bfinal\s+/, '').trim();
    if (!cleaned) continue;
    const parts = cleaned.split(/\s+/);
    if (parts.length < 2) continue;
    const name = parts.pop() ?? '';
    const type = (parts.join(' ') ?? '').replace(/<.*$/, '').trim();
    if (!name || !type) continue;
    map.set(name, type);
  }
  return map;
}

/**
 * ★★★ 局部变量 → 变量名 : 类型名 —— 反推接收者的第三种来源。
 *
 *   `PoolMapper mapper = new PoolMapperImpl();` → mapper → PoolMapper
 *   `var mapper = ...`                            → 跳过（Java 10+ 推断类型）
 *
 * ★ 只认**显式类型声明** —— 宁可漏，不可猜。
 */
function extractLocalVarTypes(body: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!body) return map;
  const re = /(?:^|[;{(]|\bfor\s*\()\s*(?:final\s+)?([A-Z]\w*)\s+(\w+)\s*(?:=|;|,)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const type = m[1]!;
    const name = m[2]!;
    // ★ 类型名必须首字母大写 —— 类名的基本特征，
    //   避免把 `int count = 0` 这种基本类型当成类。
    if (!type || !name) continue;
    map.set(name, type);
  }
  return map;
}

/** 解析参数列表。 */
function parseParams(params: string): { name: string; type: string; annotations?: string[] }[] {
  if (!params.trim()) return [];
  return splitTopLevel(params)
    .map((p) => {
      const annotations = [...p.matchAll(/@([\w.]+)/g)].map((m) => normalizeAnnotation(m[1] ?? ''));
      const cleaned = p.replace(/@[\w.]+(\([^)]*\))?/g, '').replace(/final\s+/, '').trim();
      const parts = cleaned.split(/\s+/);
      const name = parts.pop() ?? '';
      return {
        name,
        type: parts.join(' '),
        annotations: annotations.length ? annotations : undefined,
      };
    })
    .filter((p) => p.name && p.type);
}

/** 抽取字段（粗粒度）。 */
function extractFields(source: string): { name: string; type: string; required: boolean }[] {
  const fields: { name: string; type: string; required: boolean }[] = [];
  const re = /^\s*(?:private|public|protected)\s+(?:final\s+)?([\w<>,.?\[\]\s]+?)\s+(\w+)\s*(?:=|;)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const type = (m[1] ?? '').trim();
    const name = m[2] ?? '';
    const lineContext = source.slice(Math.max(0, m.index - 120), m.index);
    const required = /@(?:NotNull|NotBlank|NotEmpty)/.test(lineContext);
    if (type && name) fields.push({ name, type, required });
  }
  return fields;
}

/**
 * ★ 跨文件引用抽取 —— Java 链路的骨架。
 *
 *   三类来源：
 *   1. `import com.x.FooService;`     → 显式导入
 *   2. `private final FooService foo;` → 字段注入（Spring 常用）
 *   3. `new FooService()` / `FooService.xxx()` → 直接使用
 *
 *   只保留**项目内部类型**（java.* / com.* 之类），
 *   框架类型（org.springframework.*）跳过 —— 它们没有对应单元。
 */
/**
 * ★★★ 抽取类级依赖 —— 「这个类持有哪些 collaborator」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要它（UML 类图）
 * ══════════════════════════════════════════════════════════════
 *
 *   `refs` 回答的是「这个文件 import 了什么」——
 *   那是**文件级**的关系，不是**类级**的。
 *
 *   UML 类图要画的是**类与类之间的依赖**：
 *
 *     ┌──────────────────────┐
 *     │ RoleServiceImpl      │
 *     │──────────────────────│
 *     │ - RoleMapper mapper  │  ← 字段（依赖）
 *     │ + list()             │  ← 方法
 *     └──────────────────────┘
 *
 *   ★ 只看 `refs` 的话，画出来是一堆 import —— 那是依赖清单，不是类图。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 抽取来源
 * ══════════════════════════════════════════════════════════════
 *
 *   ① 字段声明 —— `@Autowired private final RoleMapper mapper;`
 *      ★ 这是 Spring 最主要的协作形式。
 *
 *   ② 构造注入 —— `RoleServiceImpl(RoleMapper mapper) { ... }`
 *
 *   ★ 排除：
 *     · JDK / 框架类型（`String` / `List` / `Logger` / `RedisTemplate`）
 *       —— 它们不是项目内的 collaborator
 *     · 数据载体（`RolePO` / `CreateRoleRequest`）
 *       —— 那是**数据流**，不是依赖
 */

/**
 * ★ JDK / 语言内置类型 —— 不是 collaborator。
 *
 * ★ 为什么需要单独一张表：
 *   `isProjectType` 只看「大写开头」→ `String` / `Integer` / `List`
 *   都会被放行（它们确实是类名形状），但它们**不是协作对象**。
 */
const JDK_SIMPLE_TYPES = new Set([
  'String', 'CharSequence', 'StringBuilder', 'StringBuffer',
  'Object', 'Class', 'Integer', 'Long', 'Double', 'Float', 'Short', 'Byte',
  'Boolean', 'Character', 'Number', 'Math', 'System', 'Thread', 'Runnable',
  'Exception', 'RuntimeException', 'Error', 'Throwable', 'ClassCastException',
  'IllegalArgumentException', 'IllegalStateException', 'NullPointerException',
  'Optional', 'Arrays', 'Collections', 'Objects', 'UUID',
  'List', 'ArrayList', 'LinkedList', 'Map', 'HashMap', 'LinkedHashMap', 'TreeMap',
  'Set', 'HashSet', 'LinkedHashSet', 'TreeSet', 'Collection', 'Collections',
  'Iterator', 'Stream', 'Collectors', 'Comparator', 'Predicate', 'Function',
  'Supplier', 'Consumer', 'LocalDate', 'LocalDateTime', 'LocalTime', 'Instant',
  'Duration', 'Period', 'ZoneId', 'Date', 'Calendar', 'BigDecimal', 'BigInteger',
]);

function extractDeps(source: string, selfClass: string): UnitDep[] {
  const deps: UnitDep[] = [];
  const seen = new Set<string>();

  const push = (typeName: string, name: string | undefined, via: UnitDep['via']): void => {
    const bare = typeName.replace(/<.*$/, '').trim();
    if (!bare) return;
    if (bare === selfClass) return;
    // ★ JDK 内置类型不是 collaborator
    if (JDK_SIMPLE_TYPES.has(bare)) return;
    // ★ 只保留项目内部类型（框架/JDK 不是 collaborator）
    if (!isProjectType(bare)) return;
    // ★ 排除数据载体 —— 那是数据流，不是依赖
    if (/(PO|Entity|DO|Request|Response|VO|DTO|Dto|BO|Query|Command|Param)$/.test(bare)) return;
    const key = `${bare}:${name ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    deps.push({ typeName: bare, name, via });
  };

  // ── ① 字段声明 ──
  FIELD_DECL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FIELD_DECL_RE.exec(source))) {
    const type = m[1]!;
    if (type.includes('<')) continue; // 泛型跳过
    push(type, m[2], '字段注入');
  }

  // ── ② 构造注入 ──
  //   `public RoleServiceImpl(RoleMapper mapper) {`
  const ctorRe = /\b(?:public|protected|private)\s+\w+\s*\(([^)]*)\)/g;
  while ((m = ctorRe.exec(source))) {
    for (const part of splitTopLevel(m[1]!)) {
      const cleaned = part.replace(/@[\w.]+(\([^)]*\))?/g, '').replace(/\bfinal\s+/, '').trim();
      const bits = cleaned.split(/\s+/);
      const name = bits.pop() ?? '';
      const type = bits.join(' ');
      if (!type || !name) continue;
      push(type, name, '构造注入');
    }
  }

  return deps;
}

/**
 * ★ 跨文件引用抽取 —— Java 链路的骨架。
 *
 *   三类来源：
 *   1. `import com.x.FooService;`     → 显式导入
 *   2. `private final FooService foo;` → 字段注入（Spring 常用）
 *   3. `new FooService()` / `FooService.xxx()` → 直接使用
 *
 *   只保留**项目内部类型**（java.* / com.* 之类），
 *   框架类型（org.springframework.*）跳过 —— 它们没有对应单元。
 */
function extractJavaRefs(
  source: string,
  selfClass: string,
): { target: string; kind: 'code'; note: string }[] {
  const refs: { target: string; kind: 'code'; note: string }[] = [];
  const seen = new Set<string>();

  const push = (target: string, note: string) => {
    if (!target || target === selfClass) return;
    // 全限定名与自身比较时取简单名
    const simple = target.split('.').pop() ?? target;
    if (simple === selfClass) return;
    if (seen.has(target)) return;
    // 跳过框架 / JDK / 第三方包 —— 它们没有对应单元
    if (!isProjectType(target)) return;
    seen.add(target);
    refs.push({ target, kind: 'code', note });
  };

  // 1) import 语句
  IMPORT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMPORT_RE.exec(source))) {
    const fqn = m[1]!;
    if (fqn.endsWith('.*')) continue; // 通配符 import 无法定位
    push(fqn, 'import');
  }

  // 2) 字段声明（Spring 依赖注入的主要形式）
  FIELD_DECL_RE.lastIndex = 0;
  while ((m = FIELD_DECL_RE.exec(source))) {
    const type = m[1]!;
    if (type.includes('<')) continue; // 泛型跳过
    push(type, '字段注入');
  }

  // 3) 方法参数里的类型
  PARAM_TYPE_RE.lastIndex = 0;
  while ((m = PARAM_TYPE_RE.exec(source))) {
    push(m[1]!, '参数注入');
  }

  // 4) ★ 继承 / 实现 —— `extends BaseMapper<FooPO>` / `implements Bar`
  //    泛型实参也要抽 —— `BaseMapper<FooPO>` 里的 FooPO 正是实体层。
  EXTENDS_RE.lastIndex = 0;
  while ((m = EXTENDS_RE.exec(source))) {
    const raw = m[1]!;
    // 先抽裸类型
    const bare = raw.replace(/<.*$/, '');
    push(bare, '继承');
    // 再抽泛型实参 —— `BaseMapper<FooPO>` → FooPO
    const args = /<([^>]+)>/.exec(raw)?.[1];
    if (args) {
      for (const arg of args.split(',')) {
        const t = arg.trim().replace(/[?]/g, '');
        if (!t) continue;
        push(t, '泛型实参');
      }
    }
  }

  return refs;
}

/**
 * ★ 判断是不是「项目内部类型」。
 *
 *   项目内部：com.* / cn.* / org.* 里的业务包（没法精确判断，粗筛）
 *   框架类型：java.* / javax.* / jakarta.* / sun.* / kotlin.* → 排除
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 简单类名要放行
 * ══════════════════════════════════════════════════════════════
 *
 *   字段声明里的类型是**简单类名**，不是全限定名：
 *
 *     private final AgentConversationService conversationService;
 *                    ^^^^^^^^^^^^^^^^^^^^^^^ 没有包名
 *
 *   之前这里要求必须有包名（`if (!pkg) return false`），
 *   于是**所有字段注入都被过滤掉了** ——
 *   Spring 链路永远停在 Controller 一层。
 *
 *   ★ 简单类名的过滤依据只能是「大写开头」（像类不像像变量），
 *     以及排除已知框架前缀。
 */
function isProjectType(fqn: string): boolean {
  const simple = fqn.split('.').pop() ?? fqn;
  // 以大写开头 = 类名（排除 java.util.List 这种）
  if (!/^[A-Z]/.test(simple)) return false;
  const pkg = fqn.split('.').slice(0, -1).join('.');
  // ★ 简单类名 —— 放行（大写开头已经是过滤）
  if (!pkg) return true;
  // JDK / 语言内置
  if (/^(java|javax|jakarta|sun|kotlin|scala)\./.test(pkg)) return false;
  return true;
}

/**
 * ★★★ Java 的资源使用画像 —— 分层的核心判据。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么 Spring 也需要这个
 * ══════════════════════════════════════════════════════════════
 *
 * Spring 的注解（@Service / @Mapper）已经很准 —— 但注解是**声明**，
 * 实际干活的可能是别的：
 *
 *   @Service
 *   class MaterializeLock {   ← 声明是「业务」
 *       void lock() { redis.set(...); }   ← 实际是「缓存基础设施」
 *   }
 *
 * ★ 资源判据能纠正这种「声明与实现不符」的情况。
 */
function detectJavaResourceUse(source: string): ResourceUse | undefined {
  const ioImports = detectIoImports(source, 'java');
  const direct = detectDirectResourceUsage(source);
  const held = detectHeldResource(source);

  const out: ResourceUse = {};
  if (direct) out.direct = direct;
  if (held) out.held = held;
  if (ioImports.length) out.ioImports = ioImports;

  const evidence: string[] = [];
  if (direct) evidence.push(`直接操作资源：${direct}`);
  if (held) evidence.push(`持有资源：${held}`);
  if (ioImports.length) evidence.push(`IO 依赖：${ioImports.join(', ')}`);
  if (evidence.length) out.evidence = evidence;

  return Object.keys(out).length ? out : undefined;
}

/**
 * ★★★ v10：Java 特有的**注解级**资源判据。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 *   有一类远程客户端，**类型名里没有任何 HTTP 线索**：
 *
 *     @FeignClient(name = "collector", url = "...")
 *     public interface CollectorClient {
 *       @GetMapping("/api/collect/services")
 *       Map<String, Object> services();
 *     }
 *
 *   ★ `CollectorClient` 这个名字既不含 `Http` 也不含 `RestTemplate` ——
 *     类型级判据完全识别不出它是「访问外部服务」的。
 *
 *   ★ 但 `@FeignClient` 是**语法级事实** ——
 *     它明确声明「这个接口是对外 HTTP 契约」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 判定哪些注解代表「访问外部资源」
 * ══════════════════════════════════════════════════════════════
 *
 *   @FeignClient        → remote（Feign HTTP 客户端）
 *   @HttpExchange       → remote（Spring 6 的 HTTP 接口）
 *   @RabbitListener    → mq（RabbitMQ 消费者）
 *   @KafkaListener     → mq（Kafka 消费者）
 *   @JmsListener       → mq（JMS）
 *   @Scheduled         → 无（它是入口形态，不是资源）
 *
 * ★ 只返回「明确的一类」，不猜。
 */
export function detectJavaResourceByAnnotations(
  annotations: { name: string }[],
): FoundationKind | undefined {
  const names = new Set(annotations.map((a) => a.name));

  // ── 远程服务 ──
  if (names.has('FeignClient') || names.has('HttpExchange')) return 'remote';

  // ── 消息队列 ──
  if (names.has('RabbitListener') || names.has('KafkaListener') || names.has('JmsListener')) {
    return 'mq';
  }

  return undefined;
}
