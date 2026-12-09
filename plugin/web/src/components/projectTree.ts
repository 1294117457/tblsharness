/**
 * 工程树分组投影 —— 已下沉至 `@dustporridge/codial-core` (`engine/views/projectTree`)。
 * 此处仅保留薄 re-export，确保现有 Web 组件与单测无缝衔接。
 */
export {
  CATEGORY_META,
  categoryLabel,
  buildProjectTree,
  displayName,
  type TreeCategory,
  type TreeItem,
  type TreeGroup,
  type TreeCategoryNode,
  type ProjectTree,
  type BuildTreeOptions,
} from '@dustporridge/codial-core/http/contract';
