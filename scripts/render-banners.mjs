// Renders the Facebook cover and YouTube channel banner into marketing/.
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const font = await readFile('node_modules/@fontsource/press-start-2p/files/press-start-2p-latin-400-normal.woff2');

/**
 * width x height: the image. safe: the box every device shows (YouTube 1546x423; Facebook's phone
 * crop of a 1640x624 cover is about 1100 px wide). Everything important stays inside it.
 */
const banners = [
  { file: 'marketing/facebook-cover.png', width: 1640, height: 624, safe: { w: 1100, h: 624 },
    title: 96 },
  { file: 'marketing/youtube-banner.png', width: 2560, height: 1440, safe: { w: 1546, h: 423 },
    title: 136 },
];

// Deterministic scattered pasta letters for the background, kept clear of the safe box.
function scatter({ width, height, safe }, count) {
  let s = 20261203;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const letters = 'WORDSOUPAEIRSTLNC';
  const out = [];
  const sx = (width - safe.w) / 2 - 40, sy = (height - safe.h) / 2 - 30;
  for (let tries = 0; out.length < count && tries < count * 40; tries++) {
    const x = rnd() * width, y = rnd() * height;
    if (x > sx && x < width - sx && y > sy && y < height - sy) continue;
    if (out.some((p) => Math.hypot(p.x - x, p.y - y) < 110)) continue;
    out.push({ x, y, ch: letters[Math.floor(rnd() * letters.length)], r: (rnd() - 0.5) * 50, a: 0.1 + rnd() * 0.14, size: 40 + Math.floor(rnd() * 3) * 16 });
  }
  return out.map((p) => `<i style="left:${p.x.toFixed(0)}px;top:${p.y.toFixed(0)}px;font-size:${p.size}px;opacity:${p.a.toFixed(2)};transform:translate(-50%,-50%) rotate(${p.r.toFixed(0)}deg)">${p.ch}</i>`).join('');
}

await mkdir('marketing', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.WORDSOUP_BROWSER || undefined });
try {
  for (const b of banners) {
    const page = await browser.newPage({ viewport: { width: b.width, height: b.height } });
    const backdrop = scatter(b, b.width > 2000 ? 70 : 34);
    await page.setContent(`<!doctype html><html lang="en"><style>
      @font-face { font-family: pixel; src: url(data:font/woff2;base64,${font.toString('base64')}); }
      * { box-sizing: border-box; margin: 0; }
      body { width: ${b.width}px; height: ${b.height}px; overflow: hidden; position: relative; font-family: pixel, monospace;
        color: #f5d58b; background: radial-gradient(ellipse at center, #2a1e15 0%, #181510 62%, #110e0a 100%); }
      i { position: absolute; font-style: normal; color: #f5d58b; text-shadow: 4px 4px #963c23; white-space: nowrap; }
      main { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); }
      h1 { white-space: nowrap; }
      h1 { font-size: ${b.title}px; line-height: 1.16; font-weight: 400; letter-spacing: -1px; text-shadow: ${Math.round(b.title / 14)}px ${Math.round(b.title / 14)}px #963c23; }
      h1 span { color: #ffcf45; }
    </style><body>${backdrop}<main><h1>WORDSOUP<span>.IO</span></h1></main></body>`);
    await page.evaluate(() => document.fonts.ready);
    const box = await page.locator('main').boundingBox();
    const fits = box.width <= b.safe.w && box.height <= b.safe.h;
    console.log(`${b.file}: ${b.width}x${b.height}, content ${Math.round(box.width)}x${Math.round(box.height)} (safe ${b.safe.w}x${b.safe.h}) ${fits ? 'fits' : 'OVERFLOWS'}`);
    await page.screenshot({ path: b.file });
    await page.close();
  }
} finally {
  await browser.close();
}
