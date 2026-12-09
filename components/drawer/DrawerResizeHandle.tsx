import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isWeb } from 'tamagui';

export const DRAWER_MIN_WIDTH = 160;
export const DRAWER_MAX_WIDTH = 360;
const STORAGE_KEY = 'kaiba-drawer-width';

export const clampDrawerWidth = (w: number) =>
  Math.round(Math.min(DRAWER_MAX_WIDTH, Math.max(DRAWER_MIN_WIDTH, w)));

const readSavedWidth = (): number | null => {
  if (!isWeb || typeof window === 'undefined') return null;
  try {
    const n = Number(window.localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(n) && n > 0 ? clampDrawerWidth(n) : null;
  } catch {
    return null;
  }
};

/**
 * Web: the drawer's width, which the user can drag to change; it is kept in localStorage.
 * Elsewhere it is just `defaultWidth`.
 */
export function useDrawerWidth(defaultWidth: number) {
  const [width, setWidth] = useState<number>(() => readSavedWidth() ?? defaultWidth);

  const commit = useCallback((w: number) => {
    try { window.localStorage.setItem(STORAGE_KEY, String(w)); } catch {}
  }, []);

  const reset = useCallback(() => {
    try { window.localStorage.removeItem(STORAGE_KEY); } catch {}
    setWidth(defaultWidth);
  }, [defaultWidth]);

  return { width, setWidth, commit, reset };
}

interface DrawerResizeHandleProps {
  width: number;
  onResize: (width: number) => void;
  onResizeEnd: (width: number) => void;
  onReset: () => void;
  accentColor: string;
}

/** A thin strip on the drawer's right edge: drag to resize, double-click to reset. Web only. */
export function DrawerResizeHandle({ width, onResize, onResizeEnd, onReset, accentColor }: DrawerResizeHandleProps) {
  const [active, setActive] = useState(false);
  const [hover, setHover] = useState(false);
  const frame = useRef<number | null>(null);
  const latest = useRef(width);

  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); }, []);

  if (!isWeb) return null;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setActive(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const move = (ev: PointerEvent) => {
      latest.current = clampDrawerWidth(ev.clientX);
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        onResize(latest.current);
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setActive(false);
      onResize(latest.current);
      onResizeEnd(latest.current);
    };
    latest.current = width;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const showLine = active || hover;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      title="Drag to resize, double-click to reset"
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        position: 'fixed',
        top: 0,
        bottom: 0,
        left: width - 4,
        width: 8,
        zIndex: 30,
        cursor: 'col-resize',
        display: 'flex',
        justifyContent: 'center',
        touchAction: 'none',
      }}
    >
      <div
        style={{
          width: 2,
          height: '100%',
          background: accentColor,
          opacity: showLine ? 0.8 : 0,
          transition: 'opacity 0.15s ease',
        }}
      />
    </div>
  );
}
