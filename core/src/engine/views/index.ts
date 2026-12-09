/**
 * Layer ② engine/views —— 关系图、单元详情、上下文包、漂移检测与视图派生。
 */
export * from '../../kernel/views/relations.js';
export * from '../../kernel/views/unitDetail.js';
export * from '../../kernel/views/context.js';
export * from '../../kernel/views/graph.js';
export * from '../../kernel/views/check.js';
export * from '../../kernel/views/render.js';
export {
  CATEGORY_META,
  categoryLabel,
  buildProjectTree,
  displayName as treeDisplayName,
  type TreeCategory,
  type TreeItem,
  type TreeGroup,
  type TreeCategoryNode,
  type ProjectTree,
  type BuildTreeOptions,
} from './projectTree.js';
