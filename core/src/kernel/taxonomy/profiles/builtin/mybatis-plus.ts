import { foundationRole } from '../../../ir/index.js';
import type { FrameworkProfile } from '../types.js';

/**
 * ★★★ v16：**MyBatis-Plus 规则包** —— 存储契约 + 继承方法集。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 它解决的真实问题
 * ══════════════════════════════════════════════════════════════
 *
 *   ```java
 *   @Mapper
 *   public interface StockPoolMapper extends BaseMapper<StockPoolPO> {}
 *   ```
 *
 *   接口**空无一物** —— `selectPage` / `selectList` / `selectCount`
 *   全部继承自 `BaseMapper`，接口里一个声明都没有。
 *
 *   ★ 但这些方法**确实存在**（运行时由 MyBatis-Plus 提供）。
 *
 *   后果（改之前）：
 *     · 链路上的 Mapper 框永远是 `method=-` —— 用户看不到「查了哪个方法」
 *     · 「功能层 → 基础层」这一跳因为「两端都得有绑定方法」而被过滤掉
 *     · `Service.list()` 调了 `mapper.selectPage()`，
 *       但目标方法找不到 → 这条边丢失 → **方法级链路断裂**
 *
 *   ★ 所以继承方法集是**框架知识**，必须来自规则包。
 *     通用引擎只能知道「它继承了 BaseMapper」（语法事实）。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 方法集来源
 * ══════════════════════════════════════════════════════════════
 *
 *   MyBatis-Plus `BaseMapper<T>` 的公开 API（v3.x 稳定）。
 *   ★ 这是**有界集合** —— 运行时确实就这些方法。
 *     扫描器把它们挂到 Mapper 单元上（标注 `annotations: ['inherited']`），
 *     UI 和链路都能识别。
 */
const BASE_MAPPER_METHODS = [
  'insert',
  'deleteById',
  'deleteByMap',
  'delete',
  'deleteBatchIds',
  'updateById',
  'update',
  'updateByMap',
  'updateBatchById',
  'selectById',
  'selectBatchIds',
  'selectByMap',
  'selectOne',
  'selectCount',
  'selectList',
  'selectMaps',
  'selectObjs',
  'selectPage',
  'selectVoPage',
];

/**
 * ★ `BaseMapperPlus` —— 本工程自己在 `BaseMapper` 上包的一层。
 *
 * ★ 它比 `BaseMapper` 多了几个方法（`selectVoPage` / `selectVoList` 等）。
 *   把两个父类型都列上，兼容两种写法。
 */
const BASE_MAPPER_PLUS_METHODS = [
  ...BASE_MAPPER_METHODS,
  'selectVoList',
  'selectVoById',
  'selectVoOne',
  'selectVoMaps',
  'selectVoObjs',
];

/**
 * ★★★ MyBatis-Plus 规则包。
 */
export const mybatisPlusProfile: FrameworkProfile = {
  id: 'mybatis-plus',
  label: 'MyBatis-Plus',
  stacks: ['java'],
  priority: 10,
  detector: {
    annotations: ['Mapper'],
    importPrefixes: ['com.baomidou.mybatisplus', 'org.apache.ibatis'],
  },
  annotations: [
    {
      name: 'Mapper',
      role: foundationRole('storage', 'fact'),
      kind: 'repository',
      strength: 'fact',
    },
  ],
  dataMarkers: ['TableName'],
  storageContracts: [
    {
      superType: 'BaseMapper',
      inheritedMethods: { BaseMapper: BASE_MAPPER_METHODS },
    },
    {
      superType: 'BaseMapperPlus',
      inheritedMethods: { BaseMapperPlus: BASE_MAPPER_PLUS_METHODS },
    },
  ],
};
