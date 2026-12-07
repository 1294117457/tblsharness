import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { useAppActions, useAppState } from '../state/context';
import { api } from '../api/client';
import type { WorkspaceRecord } from '../api/types';

/**
 * ★ 工作区选择器 —— 顶栏上的下拉框。
 *
 * ★ 交互约定：
 *   1. 一个按钮显示**当前工作区名**，点开是下拉列表；
 *   2. 下拉框右侧是「+」新建按钮；
 *   3. 列表项**只显示名字**（路径放 title 里，鼠标悬停可见）；
 *   4. 悬停某项时，右侧浮现「×」删除按钮；
 *   5. 列表项**可拖拽排序**（按住拖到别的位置）。
 *
 * ★ 为什么只显示名字：
 *   路径通常很长（例如 `D:\projects\some-service`），
 *   挤在窄的下拉框里会撑爆布局。而路径是「偶尔要看」的信息，
 *   放 title（悬停提示）刚好。
 *
 * ★ 拖拽为什么用原生 HTML5 DnD：
 *   原生 API 零依赖，且在浏览器外（Electron / VSCode Webview）行为一致。
 *   拖拽只在「同一列表内」有意义，所以只处理 drop 到目标项的前/后。
 */
export function WorkspacePicker(): React.ReactElement {
  const state = useAppState();
  const actions = useAppActions();

  /** 下拉是否展开。 */
  const [open, setOpen] = useState(false);
  /** 新建工作区中。 */
  const [creating, setCreating] = useState(false);
  /** 正在拖拽的工作区 id。 */
  const [dragId, setDragId] = useState<string | null>(null);
  /** 拖拽悬停的目标 id —— 用来标出插入位置。 */
  const [overId, setOverId] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);

  /** 当前工作区 —— 用 root 匹配（名字可能重名）。 */
  const current = findCurrent(state.workspaces, state.current?.root);

  /**
   * ★ 判定「哪个工作区是当前工作区」。
   *
   *   为什么不能直接比字符串：
   *     注册表里的 path 是当初写入时的字符串（可能是 `d:\work\...`），
   *     而 /api/workspace 返回的 root 是解析过的绝对路径（`D:\work\...`）。
   *     同一个目录，字符串不一样 —— 直接 === 会一个都匹配不上，
   *     下拉框就显示「选择工作区」、也没有高亮项。
   *
   *   归一化三件事：斜杠方向、盘符大小写、末尾斜杠。
   */
  function findCurrent(
    workspaces: WorkspaceRecord[],
    root: string | undefined,
  ): WorkspaceRecord | undefined {
    if (!root) return undefined;
    const target = normalizePath(root);
    return workspaces.find((w) => normalizePath(w.path) === target);
  }

  // ── 点外面关闭下拉 ──
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const createWorkspace = async (): Promise<void> => {
    setCreating(true);
    try {
      const result = await api.createDefaultWorkspace({});
      await actions.refresh();
      // ★ 建完直接切过去 —— 用户刚点的「+」，就是要用这个新工作区。
      await actions.switchWorkspace(result.root);
      setOpen(false);
    } catch (e) {
      actions.reportError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const removeWorkspace = async (id: string, name: string): Promise<void> => {
    if (!window.confirm(`移除工作区「${name}」？`)) return;
    try {
      await actions.removeWorkspace(id);
    } catch (e) {
      actions.reportError((e as Error).message);
    }
  };

  /** ★ 拖拽落到目标项 —— 按「落在上半还是下半」决定插到前面还是后面。 */
  const handleDrop = useCallback(
    async (targetId: string, e: React.DragEvent): Promise<void> => {
      e.preventDefault();
      const fromId = dragId;
      setDragId(null);
      setOverId(null);
      if (!fromId || fromId === targetId) return;

      // 落在目标的上半 → 插到目标前面；下半 → 插到目标后面。
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;

      const ids = state.workspaces.map((w) => w.id);
      const fromIdx = ids.indexOf(fromId);
      const targetIdx = ids.indexOf(targetId);
      if (fromIdx === -1 || targetIdx === -1) return;

      ids.splice(fromIdx, 1);
      // ★ 移除源项后目标下标会前移 —— 重新算一次，否则会插错位置。
      const insertAt = ids.indexOf(targetId) + (after ? 1 : 0);
      ids.splice(insertAt, 0, fromId);

      await actions.reorderWorkspaces(ids);
    },
    [dragId, state.workspaces, actions],
  );

  return (
    <div className="ws-picker" ref={rootRef}>
      <button
        className={`ws-picker-btn ${open ? 'open' : ''}`}
        title={current?.path ?? '选择工作区'}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="ws-picker-name">{current?.name ?? '选择工作区'}</span>
        <span className="ws-picker-caret">{open ? '▴' : '▾'}</span>
      </button>

      <button
        className="btn-icon ws-picker-add"
        title="新建工作区"
        disabled={creating}
        onClick={() => void createWorkspace()}
      >
        {creating ? '…' : '+'}
      </button>

      {open && (
        <ul className="ws-menu">
          {state.workspaces.length === 0 && <li className="ws-menu-empty">还没有工作区</li>}
          {state.workspaces.map((w) => {
            const active = current?.id === w.id;
            return (
              <li
                key={w.id}
                className={[
                  'ws-menu-item',
                  active ? 'active' : '',
                  dragId === w.id ? 'dragging' : '',
                  overId === w.id ? 'drop-target' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                title={w.path}
                draggable
                onDragStart={(e) => {
                  setDragId(w.id);
                  e.dataTransfer.effectAllowed = 'move';
                  // ★ Firefox 需要 setData 才肯启动拖拽。
                  e.dataTransfer.setData('text/plain', w.id);
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setOverId(null);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (overId !== w.id) setOverId(w.id);
                }}
                onDrop={(e) => void handleDrop(w.id, e)}
              >
                <button
                  className="ws-menu-name"
                  onClick={() => {
                    setOpen(false);
                    if (!active) void actions.switchWorkspace(w.path);
                  }}
                >
                  {w.name}
                </button>
                <button
                  className="btn-icon sm ws-menu-del"
                  title="移除工作区"
                  onClick={() => void removeWorkspace(w.id, w.name)}
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * 归一化路径 —— 让「同一个目录的不同写法」能匹配上。
 *
 * ★ 处理三件事：
 *   1. 反斜杠 → 正斜杠（Windows 上两种都可能出现）
 *   2. 去掉末尾斜杠
 *   3. 整体小写（Windows 文件名不区分大小写，`D:\Work` 和 `d:\work` 是同一个目录）
 *
 *   ★ 为什么整体小写是对的：
 *   这里只用来**判断「是不是同一个目录」**，不做任何路径操作。
 *   真要在 Windows 上按不区分大小写匹配目录，非盘符部分也必须小写 ——
 *   只归一盘符的话 `D:\work` 和 `d:\Work` 仍然匹配不上。
 */
function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
