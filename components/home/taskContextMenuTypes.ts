export interface TaskContextMenuItem {
  key: string;
  label: string;
  /** Ionicons glyph name. */
  icon: string;
  destructive?: boolean;
  onSelect: () => void;
}

export interface TaskContextMenuProps {
  /** Viewport position of the right-click; null hides the menu. */
  position: { x: number; y: number } | null;
  items: TaskContextMenuItem[];
  onClose: () => void;
}
