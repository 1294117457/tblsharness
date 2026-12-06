import { foundationRole, role, supportRole } from '../../../ir/index.js';
import type { FrameworkProfile } from '../types.js';

/**
 * ★★★ v16：**Spring 规则包** —— 注解事实。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 它管什么
 * ══════════════════════════════════════════════════════════════
 *
 *   `@RestController` / `@Controller` → 入口层
 *   `@Service`                       → 功能层
 *   `@Repository` / `@Mapper`        → 基础层·存储
 *   `@FeignClient`                   → 基础层·远程
 *   `@Component`                     → **不给层**（只给 kind）
 *   `@Configuration` / `@ConfigurationProperties` → 支撑层·配置
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 关键设计：`@Component` 不给 role
 * ══════════════════════════════════════════════════════════════
 *
 *   原来的 `roles.ts` 里有一大段 `@Service` 的「保守纠正」逻辑
 *   （「@Service + 只用 Redis + 不调别的 Service → 降级成基础层·缓存」）。
 *
 *   ★ 那段逻辑**不是** Spring 知识，是**通用拓扑推理**：
 *     「一个被注入到入口层的单元，只依赖单一外部资源，
 *       没有任何业务单元依赖它 → 它更像基础层」。
 *
 *   ★ 所以它应该留在通用引擎（`roles.ts`）里，
 *     而不是塞进 Spring 规则包 ——
 *     否则 FastAPI 场景下就没有这段纠正了。
 *
 *   ★ Spring 规则包只提供**纯框架事实**：注解 → 角色。
 *     `@Component` 恰恰**不**说明层（`@Component` 什么都能标），
 *     所以只给 `kind`，让通用引擎去判层。
 */
export const springProfile: FrameworkProfile = {
  id: 'spring',
  label: 'Spring',
  stacks: ['java'],
  priority: 5,
  annotations: [
    // ── 入口层 ──
    { name: 'RestController', role: role('entry', 'fact'), kind: 'controller' },
    { name: 'Controller', role: role('entry', 'fact'), kind: 'controller' },
    { name: 'RestControllerAdvice', role: role('entry', 'fact'), kind: 'controller' },
    // ★★★ v17：`@RequestMapping`（类级）→ 入口层
    //   它和 `@RestController` 等价 —— Spring 允许只写它。
    { name: 'RequestMapping', role: role('entry', 'fact'), kind: 'controller' },

    // ── 功能层 ──
    { name: 'Service', role: role('function', 'fact'), kind: 'service' },

    // ── 基础层 ──
    { name: 'Repository', role: foundationRole('storage', 'fact'), kind: 'repository' },
    // ★★★ v17：`@Mapper`（MyBatis）→ 基础层·存储
    //   ★ 它现在在 `mybatis-plus` 规则包里也有 —— 那边优先级更高（10）。
    { name: 'Mapper', role: foundationRole('storage', 'fact'), kind: 'repository' },
    // ★★★ v17：`@FeignClient` → 基础层·远程
    //   ★ 这是**架构契约**：它的职责就是「对外发 HTTP」。
    { name: 'FeignClient', role: foundationRole('remote', 'fact') },

    // ── 支撑层·配置 ──
    { name: 'Configuration', role: supportRole('config', 'fact'), kind: 'config' },
    { name: 'ConfigurationProperties', role: supportRole('config', 'fact'), kind: 'config' },

    // ── 横切（AOP / 全局异常处理）──
    // ★★★ v17：新增
    //   `@Aspect` —— 切面，横切关注点 → 支撑层
    //   `@ControllerAdvice` —— 全局异常处理 → 支撑层
    { name: 'Aspect', role: supportRole('util', 'fact') },
    { name: 'ControllerAdvice', role: supportRole('util', 'fact') },

    // ── 只给 kind，不给层 ──
    // ★ `@Component` 是「我是个 bean」，不说明它在哪一层。
    //   给了 role 反而会锁死层位，让通用引擎无法纠正。
    { name: 'Component', role: role('component', 'name'), kind: 'support' },
  ],

  // ══════════════════════════════════════════════════════════
  // ★★★ v17：方法级注解 —— 入口层判定的**最强证据**
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 为什么必须做方法级：
  //     `@RestController` 只说明「这个**类**是入口」。
  //     但它里面的方法五花八门：
  //
  //       @GetMapping("/list")  public List<X> list() {...}   ← 入口
  //       private boolean validate(X x) {...}                  ← 纯计算
  //
  //     只做类级判定 → 整个类的所有方法都是入口层 ❌
  //     有了方法级注解 → 「哪些方法是入口」是**事实**，不是推断 ✅
  methodAnnotations: [
    // ── HTTP 路由 ──
    { name: 'GetMapping', layer: 'entry' },
    { name: 'PostMapping', layer: 'entry' },
    { name: 'PutMapping', layer: 'entry' },
    { name: 'DeleteMapping', layer: 'entry' },
    { name: 'PatchMapping', layer: 'entry' },
    { name: 'RequestMapping', layer: 'entry' },

    // ── 消息驱动 ──
    // ★ MQ 消费者也是入口 —— 它是「消息触发的入口」。
    { name: 'KafkaListener', layer: 'entry' },
    { name: 'RabbitListener', layer: 'entry' },
    { name: 'JmsListener', layer: 'entry' },
    { name: 'RocketMQMessageListener', layer: 'entry' },
    { name: 'StreamListener', layer: 'entry' },

    // ── 定时任务 ──
    // ★ 定时任务也是入口 —— 它是「时间触发的入口」。
    { name: 'Scheduled', layer: 'entry' },

    // ── 事件监听 ──
    { name: 'EventListener', layer: 'entry' },
  ],

  // ══════════════════════════════════════════════════════════
  // ★★★ v17：资源类型表 —— 方法级触达判定的依据
  // ══════════════════════════════════════════════════════════
  //
  //   ★ 这张表决定「方法体直接操作的资源」怎么分类：
  //     `redis.set(...)` → cache  → 基础层·缓存
  //     `kafka.send(...)` → mq    → 基础层·消息
  //     `restTemplate.getForObject(...)` → remote → 基础层·远程
  //
  //   ★ 没有这张表，方法级触达画像就无从判断。
  resources: {
    cache: [
      'StringRedisTemplate',
      'RedisTemplate',
      'RedisConnectionFactory',
      'RedissonClient',
      'RedissonBucket',
      'CacheManager',
      'Caffeine',
      'ConcurrentMapCache',
    ],
    mq: [
      'KafkaTemplate',
      'KafkaListenerContainerFactory',
      'RabbitTemplate',
      'RabbitListenerContainerFactory',
      'RocketMQTemplate',
      'StreamBridge',
      'JmsTemplate',
      'AmqpTemplate',
    ],
    remote: [
      'RestTemplate',
      'WebClient',
      'OkHttpClient',
      'HttpClient',
      'HttpURLConnection',
      'FeignClient',
    ],
  },
};
