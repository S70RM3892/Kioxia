/**
 * 横スワイプの検出（Pointer Events）。縦スクロールは邪魔しない（touch-action: pan-y を併用）。
 */
import { useRef, useState } from 'react';

export const SWIPE_THRESHOLD = 70;

export interface SwipeHandlers {
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: (e: React.PointerEvent) => void;
  onPointerCancel: () => void;
}

export function useSwipe(opts: { enabled: boolean; onLeft: () => void; onRight: () => void }): {
  dx: number;
  handlers: SwipeHandlers;
  /** 直前の操作がスワイプだったか（クリックと区別する） */
  wasSwipe: () => boolean;
} {
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const swiped = useRef(false);
  const [dx, setDx] = useState(0);

  const handlers: SwipeHandlers = {
    onPointerDown: (e) => {
      if (!opts.enabled) return;
      start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
      swiped.current = false;
    },
    onPointerMove: (e) => {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      const x = e.clientX - s.x;
      const y = e.clientY - s.y;
      if (Math.abs(x) > 8 && Math.abs(x) > Math.abs(y)) setDx(x);
    },
    onPointerUp: (e) => {
      const s = start.current;
      start.current = null;
      if (!s || s.id !== e.pointerId) return;
      const x = e.clientX - s.x;
      const y = e.clientY - s.y;
      setDx(0);
      if (Math.abs(x) >= SWIPE_THRESHOLD && Math.abs(x) > Math.abs(y) * 1.5) {
        swiped.current = true;
        if (x < 0) opts.onLeft();
        else opts.onRight();
      } else if (Math.abs(x) > 10) {
        swiped.current = true; // 途中でやめたドラッグはタップ扱いしない
      }
    },
    onPointerCancel: () => {
      start.current = null;
      setDx(0);
    },
  };
  return { dx, handlers, wasSwipe: () => swiped.current };
}
