// Native has no right-click; the web build resolves TaskContextMenu.web.tsx instead.
import type { TaskContextMenuProps } from './taskContextMenuTypes';

export type { TaskContextMenuItem, TaskContextMenuProps } from './taskContextMenuTypes';

export function TaskContextMenu(_props: TaskContextMenuProps) {
  return null;
}
