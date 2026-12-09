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
  detector: {
    importPrefixes: ['org.springframework'],
    annotations: [
      'SpringBootApplication',
      'RestController',
      'Controller',
      'Service',
      'Repository',
      'FeignClient',
      'Configuration',
      'RestControllerAdvice',
    ],
  },
  annotations: [
    // ── 入口层（强事实）──
    { name: 'RestController', role: role('entry', 'fact'), kind: 'controller', strength: 'fact' },
    { name: 'Controller', role: role('entry', 'fact'), kind: 'controller', strength: 'fact' },
    { name: 'RestControllerAdvice', role: role('entry', 'fact'), kind: 'controller', strength: 'fact' },
    { name: 'RequestMapping', role: role('entry', 'fact'), kind: 'controller', strength: 'fact' },

    // ── 功能层（框架托管弱提示：允许被纯缓存封装 / 纯工具等强结构覆盖）──
    {
      name: 'Service',
      role: role('function', 'framework-hint'),
      kind: 'service',
      strength: 'hint',
    },

    // ── 基础层（强事实）──
    { name: 'Repository', role: foundationRole('storage', 'fact'), kind: 'repository', strength: 'fact' },
    { name: 'Mapper', role: foundationRole('storage', 'fact'), kind: 'repository', strength: 'fact' },
    { name: 'FeignClient', role: foundationRole('remote', 'fact'), kind: 'support', strength: 'fact' },
    { name: 'HttpExchange', role: foundationRole('remote', 'fact'), kind: 'support', strength: 'fact' },

    // ── 支撑层·配置 / AOP 横切（强事实）──
    { name: 'Configuration', role: supportRole('config', 'fact'), kind: 'config', strength: 'fact' },
    { name: 'ConfigurationProperties', role: supportRole('config', 'fact'), kind: 'config', strength: 'fact' },
    { name: 'SpringBootApplication', role: supportRole('config', 'fact'), kind: 'config', strength: 'fact' },
    { name: 'Aspect', role: supportRole('util', 'fact'), kind: 'support', strength: 'fact' },
    { name: 'ControllerAdvice', role: supportRole('util', 'fact'), kind: 'support', strength: 'fact' },

    // ── 数据实体契约（强事实）──
    { name: 'Entity', role: role('data', 'fact'), kind: 'po', strength: 'fact' },
    { name: 'Table', role: role('data', 'fact'), kind: 'po', strength: 'fact' },
    { name: 'Document', role: role('data', 'fact'), kind: 'po', strength: 'fact' },

    // ── 容器托管弱提示：不锁定具体层，交给结构 / IO / 拓扑管线裁决 ──
    {
      name: 'Component',
      role: { category: 'support', supportKind: 'unknown', roleSource: 'framework-hint' },
      kind: 'support',
      strength: 'hint',
    },
  ],

  outboundMarkers: ['FeignClient', 'HttpExchange'],

  storageContracts: [
    { superType: 'CrudRepository' },
    { superType: 'JpaRepository' },
    { superType: 'PagingAndSortingRepository' },
    { superType: 'ListCrudRepository' },
    { superType: 'ReactiveCrudRepository' },
    { superType: 'BaseRepository' },
    { superType: 'BaseDao' },
  ],

  implicitEntryMarkers: [
    'EventListener',
    'TransactionalEventListener',
    'Scheduled',
    'KafkaListener',
    'RabbitListener',
    'RocketMQMessageListener',
    'JmsListener',
    'StreamListener',
    'SqsListener',
    'PostConstruct',
    'WebFilter',
    'OncePerRequestFilter',
    'Filter',
    'CommandLineRunner',
    'ApplicationRunner',
  ],

  transactionMarkers: ['Transactional', 'TransactionTemplate', 'PlatformTransactionManager'],

  dataMarkers: ['Entity', 'Table', 'Document', 'Embeddable', 'Data', 'Value'],

  ioLibraries: {
    'org.springframework.data.jpa': 'storage',
    'org.springframework.data.mongodb': 'storage',
    'org.springframework.data.redis': 'cache',
    'org.springframework.kafka': 'mq',
    'org.springframework.amqp': 'mq',
    'org.springframework.web.client': 'remote',
    'org.springframework.web.reactive.function.client': 'remote',
    'org.springframework.cloud.openfeign': 'remote',
    'org.springframework.web.service': 'remote',
  },

  methodAnnotations: [
    // ── HTTP 路由 ──
    { name: 'GetMapping', layer: 'entry' },
    { name: 'PostMapping', layer: 'entry' },
    { name: 'PutMapping', layer: 'entry' },
    { name: 'DeleteMapping', layer: 'entry' },
    { name: 'PatchMapping', layer: 'entry' },
    { name: 'RequestMapping', layer: 'entry' },

    // ── 消息驱动 ──
    { name: 'KafkaListener', layer: 'entry' },
    { name: 'RabbitListener', layer: 'entry' },
    { name: 'JmsListener', layer: 'entry' },
    { name: 'RocketMQMessageListener', layer: 'entry' },
    { name: 'StreamListener', layer: 'entry' },
    { name: 'SqsListener', layer: 'entry' },

    // ── 定时任务 / 生命周期 / 事件监听 ──
    { name: 'Scheduled', layer: 'entry' },
    { name: 'EventListener', layer: 'entry' },
    { name: 'TransactionalEventListener', layer: 'entry' },
    { name: 'PostConstruct', layer: 'entry' },
  ],

  resources: {
    storage: [
      'EntityManager',
      'JdbcTemplate',
      'NamedParameterJdbcTemplate',
      'DataSource',
      'SqlSession',
    ],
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
