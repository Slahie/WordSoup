import { formatBowlNumber } from '../game/daily';
import { Rng } from '../game/rng';
import { BOWL_CX, BOWL_CY, CONTAIN_RADIUS } from '../game/rules';
import type { RunSummary } from '../game/session';
import { bowlArt } from '../render/bowlArt';
import { PAL, makeCanvas } from '../render/palette';
import { SPRITE_HALF, letterSprite, shadowSprite } from '../render/sprites';
import { drawPastaWord } from './PastaWord';

export interface ShareInfo {
  bowl: number;
  summary: RunSummary;
  streak: number;
  /** A practice or 1v1 bowl: a random bowl, so it has no daily bowl number. */
  practice: boolean;
  /** A daily bowl that will not be ranked (offline, interrupted, or failed verification). */
  unranked: boolean;
  percentile: number | null; // only from real ranked data; null hides the line
  rank: { place: number; players: number } | null; // verified daily placement; null hides the line
}

const placeText = (r: { place: number; players: number }) =>
  `#${r.place.toLocaleString('en-US')} OF ${r.players.toLocaleString('en-US')}`;

const ordersText = (n: number) => `${n} ORDER${n === 1 ? '' : 'S'} FULFILLED`;

const site = () => 'wordsoup.io';

/** Text result. */
export function shareText(i: ShareInfo): string {
  const s = i.summary;
  const title = i.practice ? 'WORD SOUP CASUAL BOWL' : `WORD SOUP ${formatBowlNumber(i.bowl)}${i.unranked ? ' (CASUAL)' : ''}`;
  const lines = [title, ''];
  if (i.rank) {
    const top = i.percentile !== null ? ` · TOP ${Math.max(1, Math.round(100 - i.percentile))}%` : '';
    lines.push(`🏆 RANK ${placeText(i.rank)}${top}`);
  }
  lines.push(`⭐ ${s.score.toLocaleString('en-US')} POINTS`);
  lines.push(`🔤 ${s.words.length} WORD${s.words.length === 1 ? '' : 'S'}`);
  lines.push(`🔥 ${s.maxCombo.toFixed(1)}× COMBO`);
  if (s.orders?.length) lines.push(`🧾 ${ordersText(s.orders.length)}`);
  if (i.streak > 1) lines.push(`📅 ${i.streak}-DAY STREAK`);
  lines.push('', 'Can you beat my bowl?', site());
  return lines.join('\n');
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/** 1200×630 pixel-art share card, recognisable at a glance by its bowl of pasta letters. */
export async function makeShareCard(i: ShareInfo): Promise<Blob> {
  const S = 3; // final px per art px
  const AW = 400, AH = 210;
  const art = makeCanvas(AW, AH);
  const a = art.getContext('2d')!;
  a.imageSmoothingEnabled = false;
  const rng = new Rng(i.bowl * 7919 + 13);

  // Counter planks.
  a.fillStyle = PAL.bg;
  a.fillRect(0, 0, AW, AH);
  for (let y = 0, r = 0; y < AH; y += 12, r++) {
    a.fillStyle = r % 2 ? '#2A2017' : '#30251C';
    a.fillRect(0, y, AW, 12);
    a.fillStyle = '#15100B';
    a.fillRect(0, y, AW, 1);
    a.fillStyle = '#3A2D21';
    a.fillRect(0, y + 1, AW, 1);
    for (let g = 0; g < 26; g++) {
      a.fillStyle = g % 4 ? '#211912' : '#382B1F';
      a.fillRect(rng.int(AW), y + 2 + rng.int(9), 3 + rng.int(10), 1);
    }
  }

  // The bowl, exactly as in the game, filled with (non-revealing) pasta letters.
  const art2 = bowlArt();
  const ox = 8, oy = 7;
  a.drawImage(art2.shadow, ox, oy);
  a.drawImage(art2.broth, ox, oy);
  const placed: { x: number; y: number }[] = [];
  const letters = 'SOUPWORDAEIOTNRLS';
  for (let k = 0; k < 400 && placed.length < 52; k++) {
    const ang = rng.next() * Math.PI * 2, rad = Math.sqrt(rng.next()) * (CONTAIN_RADIUS - 7);
    const x = Math.cos(ang) * rad, y = Math.sin(ang) * rad;
    if (placed.some((p) => Math.hypot(p.x - x, p.y - y) < 12)) continue;
    placed.push({ x, y });
  }
  for (const p of placed) {
    const b = Math.round(rng.range(-3, 3));
    const ch = letters[rng.int(letters.length)];
    a.globalAlpha = 0.5;
    a.drawImage(shadowSprite(ch, b), Math.round(ox + BOWL_CX + p.x - SPRITE_HALF) + 1, Math.round(oy + BOWL_CY + p.y - SPRITE_HALF) + 1);
    a.globalAlpha = 1;
    a.drawImage(letterSprite(ch, b, 'normal', false), Math.round(ox + BOWL_CX + p.x - SPRITE_HALF), Math.round(oy + BOWL_CY + p.y - SPRITE_HALF));
  }
  a.drawImage(art2.rim, ox, oy);

  // Logo in pasta letters.
  drawPastaWord(a, 'WORD SOUP', 228, 12, 0, false, 'normal', false);

  // Panel behind the stats.
  a.fillStyle = 'rgba(12,10,7,0.88)';
  a.fillRect(220, 44, 172, 150);
  a.fillStyle = PAL.rim[4];
  a.fillRect(220, 44, 172, 1);
  a.fillRect(220, 193, 172, 1);
  a.fillRect(220, 44, 1, 150);
  a.fillRect(391, 44, 1, 150);

  const out = makeCanvas(AW * S, AH * S);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(art, 0, 0, AW * S, AH * S);

  await document.fonts.load('16px "Press Start 2P"');
  const px = (size: number) => `${size}px "Press Start 2P", monospace`;
  const text = (t: string, x: number, y: number, size: number, color: string) => {
    ctx.font = px(size);
    ctx.fillStyle = PAL.letterShadow;
    ctx.fillText(t, x + 3, y + 3);
    ctx.fillStyle = color;
    ctx.fillText(t, x, y);
  };
  const s = i.summary;
  const L = 222 * S + 22;
  ctx.textBaseline = 'top';
  text(i.practice ? 'CASUAL BOWL' : `DAILY BOWL ${formatBowlNumber(i.bowl)}`, L, 50 * S + 6, 16, PAL.pasta);
  if (!i.practice && i.unranked) text('CASUAL', L, 50 * S + 32, 12, PAL.brothHi);
  text(s.score.toLocaleString('en-US'), L, 66 * S + 10, 48, PAL.gold);
  text('POINTS', L, 86 * S + 6, 12, PAL.rim[2]);
  let y = 100 * S;
  const row = (t: string, color: string = PAL.text) => {
    text(t, L, y, 16, color);
    y += 34;
  };
  if (i.rank) row(`RANK ${placeText(i.rank)}`, PAL.gold);
  if (i.percentile !== null) row(`TOP ${Math.max(1, Math.round(100 - i.percentile))}%`, PAL.gold);
  row(`${s.words.length} WORDS`);
  row(`${s.maxCombo.toFixed(1)}x COMBO`, PAL.brothHi);
  if (s.orders?.length) row(ordersText(s.orders.length), PAL.gold);
  if (i.streak > 1) row(`${i.streak}-DAY STREAK`, PAL.good);
  ctx.textAlign = 'center';
  text(site().toUpperCase(), 306 * S, 199 * S, 12, PAL.rim[1]);

  return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error('card failed'))), 'image/png'));
}

export async function shareImage(blob: Blob, info: ShareInfo): Promise<'shared' | 'downloaded'> {
  const file = new File([blob], `word-soup-${String(info.bowl).padStart(3, '0')}.png`, { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], text: shareText(info) });
      return 'shared';
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return 'shared';
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return 'downloaded';
}
