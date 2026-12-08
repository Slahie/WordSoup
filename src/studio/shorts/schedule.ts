import { SHORT_KINDS, type ShortKind } from './kinds';

// The daily recording schedule and the shuffle that decides what each session makes. Times are the computer's
// local time. The five daily sessions draw from a shuffled bag holding each video type you picked. With fewer than five
// picked, every day starts a new bag with one extra, so each appears every day. With five or more the bag carries over
// to the next day, so each appears before any comes round again. The order is never shown in advance.
// The pure functions take the state and return a new one; persistence is separate.

export const SLOT_TIMES = ['07:00', '10:30', '13:00', '16:00', '20:00'] as const;
export type SlotTime = (typeof SLOT_TIMES)[number];

/** A slot still starts if the computer catches it this many minutes late (asleep, browser closed for a moment). */
export const GRACE_MINUTES = 90;

export type SlotStatus = 'upcoming' | 'due' | 'running' | 'done' | 'failed' | 'missed';

export interface SlotRecord {
  status: 'running' | 'done' | 'failed';
  at: number;
  sessionId?: string;
}

export interface ScheduleState {
  auto: boolean;
  /** The video types sessions may make: at least one. */
  kinds: ShortKind[];
  /** How many video types there were when this was saved (absent: the first four). */
  known?: number;
  /** The remaining draws. */
  bag: { day: string; kinds: ShortKind[] } | null;
  last: ShortKind | null;
  /** day → slot time → what happened. */
  slots: Record<string, Partial<Record<SlotTime, SlotRecord>>>;
  /** Titles used lately, oldest first (titles.ts avoids repeating them). */
  recentTitles: string[];
}

export const INITIAL_SCHEDULE: ScheduleState = { auto: false, kinds: [...SHORT_KINDS], known: SHORT_KINDS.length, bag: null, last: null, slots: {}, recentTitles: [] };

const pad = (n: number) => String(n).padStart(2, '0');

/** Local calendar day, YYYY-MM-DD. */
export function dayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 24-hour local time as HHMM, for file names. */
export function hhmm(d: Date): string {
  return `${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function slotDate(day: string, slot: SlotTime): Date {
  const [y, m, d] = day.split('-').map(Number);
  const [h, min] = slot.split(':').map(Number);
  return new Date(y, m - 1, d, h, min, 0, 0);
}

export function slotLabel(slot: SlotTime): string {
  return slotDate('2000-01-01', slot).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function slotStatus(state: ScheduleState, day: string, slot: SlotTime, now: number): SlotStatus {
  const rec = state.slots[day]?.[slot];
  if (rec) return rec.status;
  const at = slotDate(day, slot).getTime();
  if (now < at) return 'upcoming';
  return now - at <= GRACE_MINUTES * 60000 ? 'due' : 'missed';
}

/** The slot to record now, if any (the earliest due one today). */
export function dueSlot(state: ScheduleState, now: number): SlotTime | null {
  const day = dayKey(new Date(now));
  return SLOT_TIMES.find((s) => slotStatus(state, day, s, now) === 'due') ?? null;
}

/** The next scheduled start after `now` (today or tomorrow). */
export function nextSlot(state: ScheduleState, now: number): { day: string; slot: SlotTime; at: number } | null {
  const today = new Date(now);
  for (const offset of [0, 1]) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
    const day = dayKey(d);
    for (const slot of SLOT_TIMES) {
      const st = slotStatus(state, day, slot, now);
      if (st === 'upcoming' || st === 'due') return { day, slot, at: slotDate(day, slot).getTime() };
    }
  }
  return null;
}

function shuffle<T>(a: T[], rand: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * A fresh bag: every picked type once (plus one random extra on a day's first bag, for five sessions), shuffled so that
 * the same type never plays twice in a row, including across bags (unless only one is picked).
 */
export function newBag(picked: readonly ShortKind[], last: ShortKind | null, extra: boolean, rand: () => number): ShortKind[] {
  const kinds = [...picked];
  if (extra) kinds.push(picked[Math.floor(rand() * picked.length)]);
  for (let tries = 0; tries < 50; tries++) {
    const b = shuffle([...kinds], rand);
    if (b[0] !== last && b.every((k, i) => i === 0 || k !== b[i - 1])) return b;
  }
  return shuffle(kinds, rand);
}

/** Draws the next video type for a session on `day`. */
export function drawKind(state: ScheduleState, day: string, rand: () => number): { kind: ShortKind; state: ScheduleState } {
  const many = state.kinds.length >= SLOT_TIMES.length;
  let kinds = many || state.bag?.day === day ? (state.bag?.kinds ?? []) : [];
  if (!kinds.length) kinds = newBag(state.kinds, state.last, !many && state.bag?.day !== day, rand);
  const [kind, ...rest] = kinds;
  return { kind, state: { ...state, bag: { day, kinds: rest }, last: kind } };
}

/** Picks or drops a video type. The last one picked stays. */
export function toggleKind(state: ScheduleState, kind: ShortKind): ScheduleState {
  const kinds = SHORT_KINDS.filter((k) => (k === kind ? !state.kinds.includes(k) : state.kinds.includes(k)));
  return kinds.length ? { ...state, kinds, bag: null } : state;
}

export function markSlot(state: ScheduleState, day: string, slot: SlotTime, rec: SlotRecord): ScheduleState {
  // Two weeks of history is plenty.
  const days = Object.keys(state.slots).sort().slice(-14);
  const slots: ScheduleState['slots'] = {};
  for (const d of days) slots[d] = state.slots[d];
  slots[day] = { ...slots[day], [slot]: rec };
  return { ...state, slots };
}

export function rememberTitle(state: ScheduleState, title: string): ScheduleState {
  return { ...state, recentTitles: [...state.recentTitles.filter((t) => t !== title), title].slice(-60) };
}

// ---------- Persistence ----------

const KEY = 'wordsoup:studio:sessions:v1';

export function loadSchedule(): ScheduleState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = { ...INITIAL_SCHEDULE, known: 4, ...(JSON.parse(raw) as Partial<ScheduleState>) };
      // New video types join in if every type there was is picked; a narrower choice is left as it is.
      if (s.known < SHORT_KINDS.length && s.kinds.length >= s.known) Object.assign(s, { kinds: [...SHORT_KINDS], bag: null });
      s.known = SHORT_KINDS.length;
      // A session that was recording when the page closed did not finish.
      for (const day of Object.keys(s.slots)) {
        for (const slot of Object.keys(s.slots[day]) as SlotTime[]) {
          const r = s.slots[day][slot];
          if (r?.status === 'running') s.slots[day][slot] = { ...r, status: 'failed' };
        }
      }
      return s;
    }
  } catch {
    /* ignore */
  }
  return structuredClone(INITIAL_SCHEDULE);
}

export function saveSchedule(s: ScheduleState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage may be unavailable */
  }
}
