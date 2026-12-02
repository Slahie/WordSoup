/** Kitchen ranks earned with lifetime points. */
export const CHEF_RANKS = [
  { title: 'Dishwasher', min: 0 },
  { title: 'Prep Cook', min: 10_000 },
  { title: 'Line Cook', min: 40_000 },
  { title: 'Sous Chef', min: 120_000 },
  { title: 'Head Chef', min: 300_000 },
  { title: 'Executive Chef', min: 750_000 },
  { title: 'Soup Legend', min: 2_000_000 },
] as const;

export interface ChefRank {
  title: string;
  level: number; // 1-based
  next: { title: string; min: number } | null;
  /** 0–1 progress toward the next rank (1 at the top rank). */
  progress: number;
}

export function chefRank(points: number): ChefRank {
  let i = 0;
  while (i + 1 < CHEF_RANKS.length && points >= CHEF_RANKS[i + 1].min) i++;
  const here = CHEF_RANKS[i], next = CHEF_RANKS[i + 1] ?? null;
  return {
    title: here.title,
    level: i + 1,
    next,
    progress: next ? Math.max(0, Math.min(1, (points - here.min) / (next.min - here.min))) : 1,
  };
}

/** Daily-streak bonus applied to lifetime points (mirrors word_soup.streak_bonus). */
export function streakBonus(streak: number): number {
  return streak >= 30 ? 1.5 : streak >= 14 ? 1.3 : streak >= 7 ? 1.2 : streak >= 3 ? 1.1 : 1;
}
