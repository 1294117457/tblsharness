/**
 * ★★★ v16：规则包（RulePack）公共出口。
 *
 * ★ 通用引擎 import **这个文件**（而不是具体规则包），
 *   这样「内核不依赖任何框架」这条约束在 import 图上就是可见的。
 */
export type {
  AnnotationRule,
  FrameworkProfile,
  MethodAnnotationRule,
  NamingRule,
  ProfileContext,
  ProfileDetector,
  ProfileMeta,
  ProfileSelection,
  ResourceRule,
  StorageContractRule,
} from './types.js';
export { LAYER_ORDER } from './types.js';
export {
  activateProfiles,
  BUILTIN_PROFILES,
  createProfileContext,
  DEFAULT_PROFILE_CONTEXT,
  detectProjectProfiles,
  listProfiles,
} from './registry.js';
