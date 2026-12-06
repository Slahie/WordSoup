import { useEffect, useRef } from 'react';
import { renderKitchen, type Rect } from '../render/kitchen';
import type { Viewport } from './hooks';

export interface SceneLayout {
  bowl: { cx: number; cy: number; r: number } | null;
  scale: number; // device px per art px
  keepOut: Rect[];
}

export function sameLayout(a: SceneLayout, b: SceneLayout): boolean {
  const r = (v: number) => Math.round(v);
  if (r(a.scale * 100) !== r(b.scale * 100) || a.keepOut.length !== b.keepOut.length) return false;
  if (!!a.bowl !== !!b.bowl) return false;
  if (a.bowl && b.bowl && (r(a.bowl.cx) !== r(b.bowl.cx) || r(a.bowl.cy) !== r(b.bowl.cy) || r(a.bowl.r) !== r(b.bowl.r))) return false;
  return a.keepOut.every((k, i) => {
    const o = b.keepOut[i];
    return r(k.x) === r(o.x) && r(k.y) === r(o.y) && r(k.w) === r(o.w) && r(k.h) === r(o.h);
  });
}

export function KitchenBackground({ layout, vp, scanlines }: { layout: SceneLayout; vp: Viewport; scanlines: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  // Layout often changes several times in one frame while the screen settles: draw only the last.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      if (ref.current) renderKitchen(ref.current, { width: vp.w, height: vp.h, dpr: vp.dpr, scale: layout.scale, bowl: layout.bowl, keepOut: layout.keepOut });
    });
    return () => cancelAnimationFrame(id);
  }, [layout, vp]);
  return (
    <div className={`kitchen-wrap ${scanlines ? 'scan' : ''}`} aria-hidden="true">
      <canvas ref={ref} className="kitchen pixel" />
    </div>
  );
}
