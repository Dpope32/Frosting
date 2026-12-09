import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import type { TaskContextMenuProps } from './taskContextMenuTypes';

export type { TaskContextMenuItem, TaskContextMenuProps } from './taskContextMenuTypes';

// react-dom ships with Expo web but has no type package in this project.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createPortal } = require('react-dom') as {
  createPortal: (children: React.ReactNode, container: Element) => React.ReactPortal;
};

const MENU_WIDTH = 210;
const EDGE = 8;

/**
 * Right-click menu for the home task grid. Rendered into document.body: the grid's
 * ancestors use transforms and backdrop-filter, which would trap a position: fixed menu.
 */
export function TaskContextMenu({ position, items, onClose }: TaskContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null);

  // Keep the menu inside the viewport when the click is near the right or bottom edge.
  useLayoutEffect(() => {
    if (!position) {
      setPlaced(null);
      return;
    }
    const height = menuRef.current?.offsetHeight ?? items.length * 36 + 12;
    const left = Math.max(EDGE, Math.min(position.x, window.innerWidth - MENU_WIDTH - EDGE));
    const top = Math.max(EDGE, Math.min(position.y, window.innerHeight - height - EDGE));
    setPlaced({ left, top });
  }, [position, items.length]);

  useEffect(() => {
    if (!position) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onDismiss = () => onClose();
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('wheel', onDismiss, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('wheel', onDismiss);
    };
  }, [position, onClose]);

  if (!position || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: 'fixed',
        left: placed?.left ?? position.x,
        top: placed?.top ?? position.y,
        visibility: placed ? 'visible' : 'hidden',
        width: MENU_WIDTH,
        padding: 6,
        borderRadius: 12,
        background: 'rgba(24, 24, 26, 0.96)',
        border: '1px solid rgba(255, 255, 255, 0.12)',
        boxShadow: '0 10px 30px rgba(0, 0, 0, 0.55)',
        backdropFilter: 'blur(12px)',
        zIndex: 100000,
        fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
        userSelect: 'none',
      }}
    >
      {items.map((item) => (
        <MenuRow
          key={item.key}
          label={item.label}
          icon={item.icon}
          destructive={item.destructive}
          onSelect={() => {
            onClose();
            item.onSelect();
          }}
        />
      ))}
    </div>,
    document.body
  );
}

function MenuRow({
  label,
  icon,
  destructive,
  onSelect,
}: {
  label: string;
  icon: string;
  destructive?: boolean;
  onSelect: () => void;
}) {
  const [hover, setHover] = useState(false);
  const color = destructive ? '#ff6b6b' : '#e8e6e3';
  return (
    <div
      role="menuitem"
      tabIndex={-1}
      onClick={onSelect}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        height: 34,
        padding: '0 10px',
        borderRadius: 8,
        cursor: 'pointer',
        color,
        fontSize: 14,
        background: hover
          ? destructive
            ? 'rgba(255, 107, 107, 0.14)'
            : 'rgba(255, 255, 255, 0.08)'
          : 'transparent',
      }}
    >
      <Ionicons name={icon as any} size={16} color={color} />
      <span>{label}</span>
    </div>
  );
}
