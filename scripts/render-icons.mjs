// Draws favicon.ico (48px, for search results and older browsers) and the iPhone home-screen icon from favicon.svg.
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const art = await readFile('public/favicon.svg', 'utf8');
const browser = await chromium.launch({ executablePath: process.env.WORDSOUP_BROWSER || undefined });
try {
  const page = await browser.newPage();
  const draw = async (size, background, pad) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<!doctype html><style>
      body { margin: 0; padding: ${pad}px; background: ${background}; }
      svg { display: block; width: ${size - pad * 2}px; height: ${size - pad * 2}px; }
    </style>${art}`);
    return page.screenshot({ omitBackground: true });
  };
  await writeFile('public/apple-touch-icon.png', await draw(180, '#181510', 10));
  const png = await draw(48, 'transparent', 0);
  const header = Buffer.alloc(22); // one-image ICO holding a PNG
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(48, 6);
  header.writeUInt8(48, 7);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  await writeFile('public/favicon.ico', Buffer.concat([header, png]));
} finally {
  await browser.close();
}
