import { useEffect, useState } from 'react';

export interface Viewport {
  w: number;
  h: number;
  dpr: number;
  coarsePointer: boolean;
}

const coarsePointer = () => window.matchMedia('(pointer: coarse)');

function read(): Viewport {
  return {
    w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1,
    coarsePointer: coarsePointer().matches,
  };
}

export function useViewport(): Viewport {
  const [vp, setVp] = useState(read);
  useEffect(() => {
    const pointer = coarsePointer();
    const on = () => setVp((prev) => {
      const next = read();
      return prev.w === next.w && prev.h === next.h && prev.dpr === next.dpr &&
        prev.coarsePointer === next.coarsePointer ? prev : next;
    });
    pointer.addEventListener('change', on);
    window.addEventListener('resize', on);
    window.visualViewport?.addEventListener('resize', on);
    return () => {
      pointer.removeEventListener('change', on);
      window.removeEventListener('resize', on);
      window.visualViewport?.removeEventListener('resize', on);
    };
  }, []);
  return vp;
}

export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
