/**
 * API 类型 —— 直接来自协议契约。
 *
 * ★ 为什么要改：
 *   原来这里手抄了一份内核的 IR 类型（440 行），三处副本靠人眼同步 —— 迟早漂移。
 *
 *   现在：
 *     @dustporridge/codial-sdk/contract  —— 协议契约（唯一真相源）
 *     Web                                —— 直接 re-export，不再抄
 *
 * ★ 协议契约住在 SDK 而不是内核：
 *   SDK 必须零 Node 依赖（浏览器可用），所以「客户端与服务端之间的契约」
 *   天然属于 SDK 这一侧。内核向下依赖它，Web 也只依赖它。
 *
 * ★ 类型不漂移的保证：
 *   内核侧有个 type test 检查内核 IR ↔ contract 类型的键集合一致。
 */

// ★ 显式逐个 re-export —— `export type *` 在 isolatedModules 下不可靠。
export type {
  Belong,
  Category,
  Chain,
  ChainLayer,
  ChainNode,
  CodeUnit,
  ConnectionDriver,
  ConnectionField,
  ConnectionProfile,
  CrossCutMount,
  Database,
  DetailFlags,
  DirListing,
  DiscoveredInstance,
  Domain,
  DomainChain,
  DomainIndex,
  DomainMember,
  DomainStatus,
  DomainView,
  Drift,
  DriverInfo,
  DsnExample,
  Entry,
  EntryKind,
  Facts,
  FieldRow,
  FoundationKind,
  ImplementationRef,
  Layer,
  Link,
  LinkKind,
  MethodEdge,
  MethodEdgeVia,
  MethodRef,
  MethodRole,
  ModuleFact,
  Peripheral,
  PeripheralKind,
  PickResult,
  RelationDensity,
  RelationDetail,
  RelationEdge,
  RelationMount,
  RelationNode,
  RelationView,
  Role,
  Satellite,
  Snapshot,
  Stack,
  Status,
  SupportKind,
  TableFieldComparison,
  TableSnapshot,
  TaxonomyDimension,
  TaxonomyGroup,
  TaxonomyIndex,
  UnitDep,
  UnitDetail,
  WorkspaceInfo,
  WorkspaceProject,
  WorkspaceRecord,
} from '@dustporridge/codial-sdk/contract';
