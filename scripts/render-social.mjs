import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const art = await readFile('public/favicon.svg', 'utf8');
const font = await readFile('node_modules/@fontsource/press-start-2p/files/press-start-2p-latin-400-normal.woff2');
const browser = await chromium.launch({ executablePath: process.env.WORDSOUP_BROWSER || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(`<!doctype html><html lang="en"><style>
    @font-face { font-family: pixel; src: url(data:font/woff2;base64,${font.toString('base64')}); }
    * { box-sizing: border-box; }
    body { margin: 0; width: 1200px; height: 630px; color: #f5d58b; background: #181510;
      border: 24px solid #30251c; display: grid; grid-template-columns: 1.45fr 1fr;
      align-items: center; padding: 50px; font-family: pixel, monospace; }
    h1 { margin: 0; font-size: 67px; line-height: 1.3; letter-spacing: -2px; text-shadow: 6px 6px #963c23; }
    p { line-height: 1.55; font-size: 20px; margin: 30px 0 0; }
    small { color: #dccba6; display: block; font-size: 15px; margin-top: 44px; }
    svg { width: 100%; filter: drop-shadow(12px 12px #0c0a07); }
  </style><body><main><h1>WORD<br>SOUP</h1><p>A moving word search</p><small>Slahie Studios · wordsoup.io</small></main>${art}</body>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: 'public/social.png' });
} finally {
  await browser.close();
}
