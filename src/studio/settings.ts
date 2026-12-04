import { useSyncExternalStore } from 'react';
import type { AudioMix } from '../audio/audio';
import type { Personality, Skill } from './bot/profile';
import { DEFAULT_WEIGHTS, type QualityWeights } from './scoring';

// Soup Studio settings, persisted locally. Separate from player settings: the
// recording mix ignores the player's mute button, and nothing here changes how
// the public game behaves.

export interface FacecamSettings {
  position: 'top' | 'bottom';
  heightPct: number; // facecam band height, % of 1920
  facecamZoom: number; // 1..2 (crop into the facecam)
  facecamX: number; // -1..1 horizontal focus
  facecamY: number; // -1..1 vertical focus
  gameplayZoom: number; // 1..1.15 (at most a slight crop of the 16:9 gameplay)
  background: 'blur' | 'kitchen' | 'black';
  hook: boolean;
  caption: boolean;
  safeZone: 'tiktok' | 'reels' | 'shorts';
  showSafeZones: boolean;
  gameVolume: number;
  camVolume: number;
}

export interface StudioSettings {
  personality: Personality | 'rotate';
  skill: Skill;
  minQuality: number;
  output: 'raw' | 'highlights' | 'both';
  /** Landscape 16:9 (the desktop game) or vertical 9:16 for TikTok, Reels and Shorts. */
  frame: 'landscape' | 'vertical';
  resolution: '1080p' | '1440p';
  fps: 60 | 30;
  quality: 'standard' | 'high' | 'max';
  container: 'mp4' | 'webm';
  /** Watch the bot: every round plays on the stage at normal speed (recordings are identical either way). */
  live: boolean;
  /** Play the live view's sound through the speakers. */
  liveSound: boolean;
  continuous: boolean;
  sessionMinutes: number; // 0 = no limit
  storageLimitMB: number;
  maxClips: number;
  clipsPerRound: number;
  cursor: boolean;
  scanlines: boolean;
  hookOverlay: boolean;
  callouts: boolean;
  preSeconds: number;
  postSeconds: number;
  weights: QualityWeights;
  mix: AudioMix;
  facecam: FacecamSettings;
}

export const DEFAULT_STUDIO: StudioSettings = {
  personality: 'viral',
  skill: 'expert',
  minQuality: 80,
  output: 'raw',
  frame: 'landscape',
  resolution: '1080p',
  fps: 60,
  quality: 'high',
  container: 'mp4',
  live: true,
  liveSound: true,
  continuous: true,
  sessionMinutes: 120,
  storageLimitMB: 4096,
  maxClips: 150,
  clipsPerRound: 2,
  cursor: true,
  scanlines: false,
  hookOverlay: false,
  callouts: false,
  preSeconds: 4.5,
  postSeconds: 2.8,
  weights: { ...DEFAULT_WEIGHTS },
  mix: { music: 0.45, sfx: 0.8, ambient: 0.6 },
  facecam: {
    position: 'top', heightPct: 36, facecamZoom: 1, facecamX: 0, facecamY: 0, gameplayZoom: 1, background: 'blur', hook: true, caption: false,
    safeZone: 'tiktok', showSafeZones: true, gameVolume: 0.8, camVolume: 1,
  },
};

const KEY = 'wordsoup:studio:v1';

function load(): StudioSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<StudioSettings>;
      for (const gone of ['disclosure', 'zoom', 'pacing']) delete (v as Record<string, unknown>)[gone]; // retired options
      return {
        ...DEFAULT_STUDIO, ...v,
        weights: { ...DEFAULT_STUDIO.weights, ...v.weights },
        mix: { ...DEFAULT_STUDIO.mix, ...v.mix },
        facecam: { ...DEFAULT_STUDIO.facecam, ...v.facecam },
      };
    }
  } catch {
    /* ignore */
  }
  return structuredClone(DEFAULT_STUDIO);
}

let current = load();
const listeners = new Set<() => void>();

export function getStudio(): StudioSettings {
  return current;
}

export function setStudio(patch: Partial<StudioSettings>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* storage may be unavailable */
  }
  listeners.forEach((fn) => fn());
}

export function useStudio(): StudioSettings {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getStudio,
  );
}

/** Video bitrate for the chosen resolution and quality preset (bits per second). */
export function bitrateFor(s: StudioSettings): number {
  const base = s.resolution === '1440p' ? 20_000_000 : 12_000_000;
  const k = s.quality === 'standard' ? 0.65 : s.quality === 'max' ? 1.6 : 1;
  return Math.round(base * k * (s.fps === 30 ? 0.7 : 1));
}

export function dprFor(s: StudioSettings): number {
  if (s.frame === 'vertical') return s.resolution === '1440p' ? 8 / 3 : 2;
  return s.resolution === '1440p' ? 4 / 3 : 1;
}

/** Output size in pixels, as the resolution menu describes it. */
export function frameSize(s: Pick<StudioSettings, 'frame' | 'resolution'>): { w: number; h: number } {
  const [long, short] = s.resolution === '1440p' ? [2560, 1440] : [1920, 1080];
  return s.frame === 'vertical' ? { w: short, h: long } : { w: long, h: short };
}
