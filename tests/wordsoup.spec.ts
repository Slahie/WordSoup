import { expect, test, type Page } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { Dictionary } from '../src/game/dictionary';
import { RankedInput, replayRanked, validateReplay } from '../src/game/ranked';
import { BOWL_CX, BOWL_CY, BUFFER_SIZE } from '../src/game/rules';
import { GameSession } from '../src/game/session';

const player = 'aaaaaaaa-1111-4111-8111-111111111111';
const ticket = 'bbbbbbbb-2222-4222-8222-222222222222';
const seed = 3175672107;
const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const testJwt = `${base64({ alg: 'HS256' })}.${base64({ sub: player, exp: 4102444800, role: 'authenticated' })}.test`;
const account = { id: player, aud: 'authenticated', role: 'authenticated', is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: '2026-12-01T12:00:00Z' };
const dictionary = Dictionary.parse(readFileSync(new URL('../public/data/words-v1.txt', import.meta.url), 'utf8'));

const noUpgrades = { golden: 0, simmer: 0, stove: 0, salt: 0, pepper: 0 };
/** What the server answers for a counted bowl. */
const counted = (id: string, kind: string, score: number, more: object = {}) => ({
  id, kind, score, points: score, multiplier: 1, streak: 1, today: score, todayGames: 1, lifetime: score, croutons: 0, balance: 0,
  best: score, newBest: true, ...more,
});

/** Play, then a mode. Works while the page's clock is paused. */
async function pick(page: Page, mode: 'Ranked' | 'Speedrun') {
  const play = page.getByRole('button', { name: 'Play', exact: true });
  await expect(play).toBeEnabled();
  await play.evaluate((button: HTMLButtonElement) => button.click());
  await page.locator('.mode-card').filter({ has: page.getByText(mode, { exact: true }) }).evaluate((button: HTMLButtonElement) => button.click());
}

function firstWordPath(seed: number, touch = false, speedrun = false) {
  const session = new GameSession({ mode: 'play', seed, dict: dictionary, speedrun });
  const input = new RankedInput(session);
  session.start();
  const tiles = session.world.bodies;
  let points: { x: number; y: number }[] = [];
  outer: for (const a of tiles) for (const b of tiles) for (const c of tiles) {
    if (a === b || b === c || c === a || !dictionary.has(a.ch + b.ch + c.ch)) continue;
    if (Math.hypot(a.rx - b.rx, a.ry - b.ry) > 25 || Math.hypot(b.rx - c.rx, b.ry - c.ry) > 25) continue;
    const path = [a, b, c].map((tile) => ({ x: tile.rx, y: tile.ry }));
    if (!input.press(path[0], touch)) continue;
    input.move(path.slice(1));
    if (session.wordStatus() === 'valid') { points = path; break outer; }
    input.cancel();
  }
  expect(points).toHaveLength(3);
  return points;
}

async function dragFirstWord(page: Page, seed: number, speedrun = false) {
  const points = firstWordPath(seed, false, speedrun);
  const canvas = page.getByRole('img', { name: 'Soup bowl', exact: false }).or(page.locator('canvas[aria-label^="Soup bowl"]'));
  const bounds = (await canvas.boundingBox())!;
  const screen = (point: { x: number; y: number }) => [
    bounds.x + (point.x + BOWL_CX) * bounds.width / BUFFER_SIZE,
    bounds.y + (point.y + BOWL_CY) * bounds.height / BUFFER_SIZE,
  ] as const;
  await page.mouse.move(...screen(points[0]));
  await page.mouse.down();
  await page.mouse.move(...screen(points[1]));
  await page.mouse.move(...screen(points[2]));
  await page.clock.runFor(100);
  await page.mouse.up();
}

test('Slahie Studios credits, canonical pages and production isolation', async ({ page, request }) => {
  const adRequests: string[] = [];
  page.on('request', (req) => { if (/googlesyndication|doubleclick|fundingchoices/.test(req.url())) adRequests.push(req.url()); });
  await page.goto('/#studio');
  await expect(page).toHaveTitle(/Slahie Studios/);
  await expect(page.getByText('Slahie Studios', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Privacy Policy', exact: true })).toHaveAttribute('href', '/privacy/');
  await expect(page.locator('a[href="/about/"]')).toHaveCount(0);
  for (const path of ['how-to-play', 'faq']) await expect(page.locator(`.title-credit a[href="/${path}/"]`)).toBeVisible();
  const schema = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent())!);
  expect(schema['@graph'][0]).toMatchObject({ '@type': 'WebSite', name: 'Word Soup', alternateName: ['WordSoup', 'wordsoup.io'] });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => '__soup' in window)).toBe(false);
  await page.goto('/about/');
  await expect(page.getByRole('heading', { name: 'About Word Soup' })).toBeVisible();
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', 'https://wordsoup.io/about/');
  for (const path of ['how-to-play', 'scoring', 'ranking', 'faq', 'privacy', 'terms', 'contact']) {
    const response = await request.get(`/${path}/`);
    expect(response.ok()).toBe(true);
    const html = await response.text();
    expect(html).toContain(`https://wordsoup.io/${path}/`);
    expect(html).not.toContain('href="/about/"');
  }
  expect((await request.get('/social.png')).headers()['content-type']).toContain('image/png');
  expect(adRequests).toEqual([]);
});

test('mobile layout and unreachable API allow an offline game without signing in', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await page.clock.install({ time: new Date('2026-12-01T19:00:00Z') });
  // Offline bowls are random: fix the seed so the test knows its letters.
  await page.addInitScript((value) => {
    const real = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((array: Uint32Array) => array instanceof Uint32Array && array.length === 1 ? array.fill(value) : real(array)) as typeof crypto.getRandomValues;
  }, 4321);
  let signUps = 0;
  await page.route('https://auth.wordsoup.test/**', (route) => {
    if (route.request().url().includes('/signup')) signUps++;
    return route.abort();
  });
  await page.route('**/api/**', (route) => route.fulfill({ status: 503, json: { code: 'unavailable', error: 'Offline' } }));
  await page.goto('/');
  const start = page.getByRole('button', { name: 'Play', exact: true });
  await expect(start).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('Slahie Studios', { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('link', { name: 'Game guides' })).toHaveCount(0);
  await expect(page.getByText(/Local result/)).toHaveCount(0);
  await expect(page.getByText(/THE DAILY BOWL/)).toHaveCount(0);
  await page.screenshot({ path: 'test-results/title-320.png' });
  await start.click();
  for (const card of await page.locator('.mode-card').all()) await expect(card).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'test-results/modes-320.png' });
  await page.getByRole('button', { name: /Ranked/ }).click();
  await expect(page.locator('.bowl-status')).toHaveText('Ranked');
  await expect(page.getByText('Can’t connect. This game won’t count.')).toBeVisible();
  await expect(page.getByRole('timer')).toBeVisible();
  expect(signUps).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  const bowl = page.locator('canvas[aria-label^="Soup bowl"]');
  const preview = page.locator('.touch-preview');
  await expect(preview).toBeHidden();
  expect(await preview.count()).toBe(1);
  const bounds = (await bowl.boundingBox())!;
  expect(bounds.width).toBeCloseTo(312, 0);
  await page.clock.runFor(1400);
  const touchPoints = firstWordPath(4321, true)
    .map(({ x, y }) => ({ x: bounds.x + bounds.width * (0.5 + x / 156), y: bounds.y + bounds.height * (0.5 + y / 156) }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touchPoints[0]] });
  await expect(preview).toBeVisible();
  const previewBounds = (await preview.boundingBox())!;
  expect(previewBounds.y + previewBounds.height).toBeLessThan(bounds.y);
  expect(previewBounds.y).toBeGreaterThanOrEqual(0);
  expect(previewBounds.width).toBeGreaterThanOrEqual(112);
  expect(previewBounds.width).toBeCloseTo(previewBounds.height, 0);
  for (const point of touchPoints.slice(1)) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
  }
  await expect(page.locator('.below .word.valid')).toHaveText(/^[A-Za-z]{3}$/);
  await page.screenshot({ path: 'test-results/portrait-touch-drag.png' });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(preview).toBeHidden();
  await expect(page.locator('.hudbar .cell:first-child .val')).not.toHaveText('0');
  await page.setViewportSize({ width: 640, height: 320 });
  await expect(page.locator('.game.landscape')).toBeVisible();
  await expect(preview).toHaveCount(0);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.locator('.game.landscape')).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  const mouseBounds = (await bowl.boundingBox())!;
  expect(bounds.width / 156).toBeGreaterThan(mouseBounds.width / BUFFER_SIZE * 1.2);
});

test('multiplayer lobby offers random, hosted and code matches', async ({ page }) => {
  await page.route('https://auth.wordsoup.test/**', (route) => route.abort());
  await page.goto('/');
  await page.getByRole('button', { name: 'Multiplayer', exact: true }).click();
  const lobby = page.getByRole('dialog', { name: 'Multiplayer 1v1' });
  await expect(lobby.getByRole('button', { name: 'Find a random match' })).toBeVisible();
  await expect(lobby.getByRole('button', { name: 'Host a lobby' })).toBeVisible();
  const code = lobby.getByLabel('Join a friend’s lobby');
  await code.fill('ab-c');
  await expect(code).toHaveValue('ABC');
  await lobby.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(lobby.getByText('Enter the 5-character lobby code.')).toBeVisible();
  await page.screenshot({ path: 'test-results/multiplayer-lobby.png' });
  await lobby.getByRole('button', { name: 'Close' }).click();
  await expect(lobby).toHaveCount(0);
});

test('email verification accepts a code and disabled Google sign-in is explained', async ({ page }) => {
  const email = 'player@example.test';
  const code = '12345678';
  const registered = { ...account, is_anonymous: false, email };
  await page.route('https://auth.wordsoup.test/auth/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/settings')) return route.fulfill({ json: { external: { google: false } } });
    if (path.endsWith('/otp')) {
      expect(route.request().postDataJSON()).toMatchObject({ email, create_user: true });
      return route.fulfill({ json: {} });
    }
    if (path.endsWith('/verify')) {
      expect(route.request().postDataJSON()).toMatchObject({ email, token: code, type: 'email' });
      return route.fulfill({ json: {
        user: registered, access_token: testJwt, refresh_token: 'test-refresh-token', expires_in: 3600, token_type: 'bearer',
      } });
    }
    return route.abort();
  });
  await page.route('**/api/profile**', (route) => route.fulfill({ json: {
    username: 'soup_taster', registered: true, games: 0, words: 0, best: 0, admin: false, history: [],
  } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
  await expect(page.getByText('Google sign-in is currently unavailable.')).toBeVisible();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send sign-in email' }).click();
  await page.getByLabel('Email code').fill(code);
  await page.getByRole('button', { name: 'Verify code' }).click();
  await expect(page.getByText('Email verified. You’re signed in to Word Soup.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('a Google identity linked to an existing player signs in automatically', async ({ page, baseURL }) => {
  const appUrl = new URL('/', baseURL).href;
  const registered = { ...account, id: 'bbbbbbbb-1111-4111-8111-111111111111', is_anonymous: false, email: 'chef@example.test' };
  const registeredToken = `${base64({ alg: 'HS256' })}.${base64({ sub: registered.id, exp: 4102444800, role: 'authenticated' })}.test`;
  let linkAttempts = 0;
  let signInAttempts = 0;
  const conflict = 'error=access_denied&error_code=identity_already_exists&error_description=Identity+is+already+linked';
  await page.route('https://auth.wordsoup.test/auth/v1/**', (route) => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case '/auth/v1/settings':
        return route.fulfill({ json: { external: { google: true } } });
      case '/auth/v1/signup':
        return route.fulfill({ json: {
          user: account, access_token: testJwt, refresh_token: 'guest-refresh-token', expires_in: 3600, token_type: 'bearer',
        } });
      case '/auth/v1/user/identities/authorize':
        linkAttempts++;
        expect(route.request().headers().authorization).toBe(`Bearer ${testJwt}`);
        expect(url.searchParams.get('provider')).toBe('google');
        return route.fulfill({ json: { url: 'https://auth.wordsoup.test/auth/v1/test-google-link' } });
      case '/auth/v1/test-google-link':
        return route.fulfill({ status: 302, headers: { location: appUrl + '#' + conflict } });
      case '/auth/v1/authorize':
        signInAttempts++;
        expect(url.searchParams.get('provider')).toBe('google');
        expect(url.searchParams.get('redirect_to')).toBe(appUrl);
        expect(url.searchParams.get('code_challenge')).toBeTruthy();
        return route.fulfill({ status: 302, headers: { location: appUrl + '?code=google-auth-code' } });
      case '/auth/v1/token':
        expect(url.searchParams.get('grant_type')).toBe('pkce');
        expect(route.request().postDataJSON()).toMatchObject({ auth_code: 'google-auth-code' });
        return route.fulfill({ json: {
          user: registered, access_token: registeredToken, refresh_token: 'registered-refresh-token', expires_in: 3600, token_type: 'bearer',
        } });
      default:
        return route.abort();
    }
  });
  await page.route('**/api/profile**', (route) => {
    const signedIn = route.request().headers().authorization === `Bearer ${registeredToken}`;
    return route.fulfill({ json: {
      username: signedIn ? 'existing_chef' : 'guest_test', registered: signedIn, games: 0, words: 0, best: 0,
      admin: false, history: [],
    } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByRole('button', { name: 'Connect Google' }).click();
  await expect(page.getByRole('heading', { name: 'existing_chef' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByText(/Sign-in did not finish/)).toHaveCount(0);
  expect(linkAttempts).toBe(1);
  expect(signInAttempts).toBe(1);

  await page.goto('/?' + conflict);
  await expect(page.getByText(/Sign-in did not finish/)).toBeVisible();
  expect(signInAttempts).toBe(1);
});

test('the private Studio locks its code and does not request ads or ranking APIs', async ({ page }) => {
  const studio = 'http://127.0.0.1:4188';
  const chunks = readdirSync(new URL('../.qa/studio/assets/studio/', import.meta.url)).filter((name) => name.endsWith('.js'));
  expect(chunks.length).toBeGreaterThan(0);
  const code = `${studio}/assets/studio/${chunks[0]}`;
  expect((await page.request.get(code)).status()).toBe(403);
  const unwanted: string[] = [];
  page.on('request', (req) => { if (/\/api\/|googlesyndication|doubleclick|fundingchoices/.test(req.url())) unwanted.push(req.url()); });
  await page.goto(`${studio}/#studio`);
  await expect(page.getByRole('dialog', { name: /developer access/ })).toBeVisible();
  await page.getByLabel('Developer code').fill('studio-browser-test-fixture');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Soup Studio' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Soup Studio', exact: true }).getByText('Slahie Studios')).toBeVisible();
  expect((await page.request.get(code)).status()).toBe(200);
  await page.getByRole('button', { name: 'Lock', exact: true }).click();
  expect((await page.request.get(code)).status()).toBe(403);
  expect(unwanted).toEqual([]);
});

test('a session video can be trimmed, saved, downloaded and put back', async ({ page }) => {
  await page.goto('http://127.0.0.1:4188/#studio');
  await page.getByLabel('Developer code').fill('studio-browser-test-fixture');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  const tab = (name: string) => page.getByRole('tab', { name }).or(page.getByRole('button', { name, exact: true }));
  await tab('Sessions').click();
  await expect(page.getByText('No sessions yet.', { exact: false })).toBeVisible();
  // A short clip stands in for a recorded session.
  await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 180, height: 320 });
    const g = canvas.getContext('2d')!;
    const draw = setInterval(() => { g.fillStyle = `hsl(${performance.now() / 10 % 360} 80% 50%)`; g.fillRect(0, 0, 180, 320); }, 30);
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm;codecs=vp8' });
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => parts.push(e.data);
    recorder.start();
    await new Promise((r) => setTimeout(r, 3000));
    await new Promise((r) => { recorder.onstop = r; recorder.stop(); });
    clearInterval(draw);
    const blob = new Blob(parts, { type: 'video/webm' });
    const thumb = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg'));
    const db = await new Promise<IDBDatabase>((r) => { const q = indexedDB.open('wordsoup-studio'); q.onsuccess = () => r(q.result); });
    const tx = db.transaction(['sessions', 'blobs'], 'readwrite');
    tx.objectStore('blobs').put({ id: 'qa', blob });
    tx.objectStore('sessions').put({ id: 'qa', day: '2026-12-05', number: 1, startedAt: Date.now(), createdAt: Date.now(), slot: null, kind: 'speedrun', title: 'QA session',
      summary: 'Test clip', duration: 3, width: 180, height: 320, fps: 30, mime: 'video/webm', ext: 'webm', size: blob.size, codec: 'vp8', seed: 1, botSeed: 1,
      personality: 'normal', skill: 'casual', score: 1, downloaded: false, thumb });
    await new Promise((r) => { tx.oncomplete = r; });
    db.close();
  });
  await tab('Gallery').click();
  await tab('Sessions').click();
  const card = page.locator('.studio-sess-card');
  await card.getByRole('button', { name: 'Trim', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Trim QA session' });
  await dialog.getByRole('slider', { name: 'Trim start' }).press('Shift+ArrowRight');
  await page.screenshot({ path: 'test-results/session-trim.png' });
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Save and download' }).click();
  expect((await download).suggestedFilename()).toMatch(/^2026-12-05_.*session-1_.*\.webm$/);
  await expect(dialog.getByText(/^Saved and downloaded: 0:01\.00/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(card).toContainText('trimmed · downloaded');
  await expect(card.locator('.studio-badge')).toHaveText(/^(1.9|2.0)s$/);
  // Trimming again starts from the full recording, with the last cut still marked.
  await card.getByRole('button', { name: 'Trim', exact: true }).click();
  await expect(dialog.getByRole('slider', { name: 'Trim start' })).toHaveAttribute('aria-valuenow', '1');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await card.getByRole('button', { name: 'Use full video' }).click();
  await expect(card.locator('.studio-badge')).toHaveText('3.0s');
  await expect(card.getByRole('button', { name: 'Use full video' })).toHaveCount(0);
  // Any of the video types can be picked; the last one stays on.
  const modes = page.getByRole('group', { name: 'Video types to make' });
  for (const name of ['Interactive challenge', 'Ridiculous words', 'Hidden messages', 'Noob vs Pro vs Inhuman', 'Clear the Bowl', 'Angry Customer', 'Full speedrun']) await modes.getByRole('button', { name }).click();
  await expect(modes.getByRole('button', { name: 'Satisfying speedrun' })).toBeDisabled();
  await expect(modes.locator('[aria-pressed=true]')).toHaveCount(1);
  // This stand-in has no real round behind it, so it can't be edited again and its video is left alone.
  await card.getByRole('button', { name: 'Redo edits' }).click();
  await expect(page.locator('.studio-log')).toContainText('can’t be edited again', { timeout: 30_000 });
  await expect(card.locator('.studio-badge')).toHaveText('3.0s');
});

test('guest result retries after a connection failure and shows the server score', async ({ page }) => {
  let guests = 0, submissions = 0;
  let online = true;
  let recordedScore = 0;
  const now = new Date('2026-12-01T19:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await page.route('https://auth.wordsoup.test/**', (route) => {
    if (route.request().url().includes('/signup')) {
      guests++;
      return route.fulfill({ json: {
        user: account, access_token: testJwt, refresh_token: 'test-refresh-token', expires_in: 3600, token_type: 'bearer',
      } });
    }
    return route.fulfill({ json: account });
  });
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/play')) return route.fulfill({ json: { id: ticket, seed, kind: 'ranked', upgrades: noUpgrades } });
    if (url.pathname.endsWith('/finish')) {
      submissions++;
      if (!online) return route.abort('internetdisconnected');
      const body = route.request().postDataJSON();
      expect(body.id).toBe(ticket);
      expect(body.score).toBeUndefined();
      const replay = replayRanked(seed, dictionary, validateReplay(body.events));
      recordedScore = replay.score;
      return route.fulfill({ json: counted(ticket, 'ranked', replay.score) });
    }
    if (url.pathname.endsWith('/around')) {
      return route.fulfill({ json: { place: 1, players: 23, value: recordedScore, rows: [{ rank: 1, pos: 1, username: 'soup_taster', value: recordedScore, me: true }] } });
    }
    if (url.pathname.endsWith('/profile')) return route.fulfill({ json: {
      username: 'soup_taster', registered: false, games: 1, words: 1, best: recordedScore, admin: false, history: [],
    } });
    return route.fulfill({ json: { rows: [{ rank: 1, username: 'soup_taster', value: recordedScore }], more: false } });
  });
  await page.goto('/');
  await pick(page, 'Ranked');
  await expect(page.locator('.bowl-status')).toHaveText('Ranked');
  await page.clock.runFor(1400);

  await dragFirstWord(page, seed);

  online = false;
  await page.clock.runFor(92_500);
  await page.clock.runFor(2500); // the first send is spread by up to 2 s
  await expect.poll(() => submissions).toBe(1);
  // The results stay behind one loader while the score is checked, then give up waiting after 8 s.
  await expect(page.getByText('Tasting your soup…')).toBeVisible();
  await page.clock.runFor(8000);
  await expect(page.getByText('Checking your score…')).toBeVisible();
  // A dropped send is retried by itself once the server's 15 s claim lock has passed.
  online = true;
  await page.clock.runFor(25_000);
  await expect(page.locator('.ladder-place')).toHaveText('#1');
  await expect(page.getByText('NEW PERSONAL BEST!')).toBeVisible();
  expect(recordedScore).toBeGreaterThan(0);
  expect(submissions).toBe(2);
  // Guests get a log-in shortcut under the scorecard; this one already has a name.
  const saveScore = page.locator('.save-score');
  await expect(saveScore.getByRole('button', { name: 'Log in' })).toBeVisible();
  await expect(saveScore.getByRole('button', { name: 'Pick a username' })).toHaveCount(0);
  await page.clock.resume(); // the auth client waits on timers
  await saveScore.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Save your progress' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Account' }).click();
  await expect(page.getByText('soup_taster')).toBeVisible();
  expect(guests).toBe(1);
  await expect(page.getByRole('button', { name: 'Enable ads' })).toHaveCount(0);
});

test('a ranked bowl can be paused, and leaving one reports why', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const reports: { id: string; reason: string; second: number }[] = [];
  await page.route('https://auth.wordsoup.test/**', (route) => route.fulfill({ json: route.request().url().includes('/signup')
    ? { user: account, access_token: testJwt, refresh_token: 'test-refresh-token', expires_in: 3600, token_type: 'bearer' } : account }));
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    if (url.endsWith('/play')) return route.fulfill({ json: { id: ticket, seed, kind: 'ranked', upgrades: noUpgrades } });
    if (url.includes('/profile')) return route.fulfill({ json: {
      username: 'soup_taster', registered: false, games: 0, words: 0, best: 0, admin: false, history: [],
    } });
    if (!url.endsWith('/left')) return route.fulfill({ json: { rows: [], more: false } });
    expect(route.request().headers().authorization).toBe(`Bearer ${testJwt}`);
    reports.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  const reasons = () => reports.map((report) => report.reason);
  await page.goto('/');
  await pick(page, 'Ranked');
  await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByText('Finish this bowl to get your points.')).toBeVisible();
  await page.screenshot({ path: 'test-results/paused-320.png' });
  const time = page.getByRole('timer');
  const before = await time.textContent();
  await page.waitForTimeout(1500);
  await expect(time).toHaveText(before!);
  await page.getByRole('button', { name: 'Resume' }).click();
  expect(reports).toEqual([]);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Quit to menu' }).click();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await expect.poll(reasons).toEqual(['quit']);
  expect(reports[0].id).toBe(ticket);
  await pick(page, 'Ranked');
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(reasons).toEqual(['quit', 'closed']);
});

test('speedrun: LiveSplit timer, instant restarts, and a verified time on its own leaderboard', async ({ page }) => {
  test.setTimeout(120_000);
  const runs: { id: string; seed: number }[] = [];
  let time = 0;
  const now = new Date('2026-12-01T19:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await page.route('https://auth.wordsoup.test/**', (route) => route.fulfill({ json: route.request().url().includes('/signup')
    ? { user: account, access_token: testJwt, refresh_token: 'r', expires_in: 3600, token_type: 'bearer' } : account }));
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/play')) {
      expect(route.request().postDataJSON()).toMatchObject({ kind: 'speedrun' });
      runs.push({ id: `eeeeeeee-3333-4333-8333-00000000000${runs.length}`, seed: 900 + runs.length });
      return route.fulfill({ json: { ...runs.at(-1), kind: 'speedrun', upgrades: noUpgrades } });
    }
    if (url.pathname.endsWith('/finish')) {
      const body = route.request().postDataJSON();
      const run = runs.at(-1)!;
      expect(body.id).toBe(run.id);
      const summary = replayRanked(run.seed, dictionary, validateReplay(body.events, 300), undefined, false, true);
      time = summary.time!;
      return route.fulfill({ json: counted(run.id, 'speedrun', summary.score, { points: 0, today: 0, time, best: time }) });
    }
    if (url.pathname.endsWith('/profile')) return route.fulfill({ json: {
      username: 'me', registered: true, games: 4, words: 60, best: 5200, today: 12450, points: 48200, bestTime: 64520, admin: false, history: [],
    } });
    const board = [[1, 'brothy', 41230], [2, 'kale_yeah', 48770], [3, 'ladle_lord', 58300], [4, 'me', time || 64520]]
      .map(([rank, username, value]) => ({ rank, pos: rank, username, value, me: username === 'me' }));
    if (url.pathname.endsWith('/around')) {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(url.searchParams.get('period')!.startsWith('speed') ? { place: 4, players: 12, value: time || 64520, rows: board } : null) });
    }
    if (!url.searchParams.get('period')!.startsWith('speed')) return route.fulfill({ json: {
      more: false, players: 214, games: 3180, record: { username: 'ladle_lord', value: 14880 },
      rows: [['ladle_lord', 2184200, 18450, 14880, 341], ['guest_0f3a9c1b2d4', 484200, null, 9120, 96], ['a_twenty_letter_name', 184200, 112450, 8800, 61], ['brothy', 9200, 1200, 5100, 4]]
        .map(([username, total, today, best, games], i) => ({ rank: i + 1, username, value: total, total, today, best, games })),
    } });
    const more = Array.from({ length: 8 }, (_, i) => ({ rank: i + 5, username: `noodle_${i + 5}`, value: 71230 + i * 13370 }));
    return route.fulfill({ json: {
      more: false, players: 12, games: 1204, record: { username: 'brothy', value: 41230, day: '2026-11-28' },
      rows: [...board, ...more].map(({ rank, username, value }, i) => ({ rank, username, value, best: value, today: i % 3 ? null : value + 900,
        day: ['2026-11-28', '2026-12-01', '2026-11-30', '2026-09-12'][i % 4], words: 17 + i, games: 212 - i * 9 })),
    } });
  });
  await page.goto('/');
  await pick(page, 'Speedrun');
  const timer = page.locator('.split-timer.in-game');
  await expect(timer).toHaveText('0.00');
  await page.clock.runFor(1400 + 7000);
  await expect(timer).toHaveText(/^\d\.\d\d$/);
  // Every size people stream or film at: the timer is fully on screen and off the bowl's letters.
  for (const [name, width, height] of [['1080p', 1920, 1080], ['720p', 1280, 720], ['vertical', 540, 960], ['landscape', 844, 390], ['phone', 390, 844], ['small', 320, 568], ['square', 600, 700], ['window', 1000, 900]] as const) {
    await page.setViewportSize({ width, height });
    await page.clock.runFor(200);
    await page.waitForTimeout(200);
    await expect(timer).toBeInViewport({ ratio: 1 });
    const t = (await timer.boundingBox())!;
    const bowl = (await page.locator('.game .bowl-wrap canvas').first().boundingBox())!;
    const overlaps = t.x < bowl.x + bowl.width * 0.95 && t.x + t.width > bowl.x + bowl.width * 0.05 && t.y < bowl.y + bowl.height * 0.95 && t.y + t.height > bowl.y + bowl.height * 0.05;
    expect(overlaps, `timer over the bowl at ${name}`).toBe(false);
    await page.screenshot({ path: `test-results/speedrun-${name}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.keyboard.press('Escape');
  await expect(page.getByText('A speedrun can’t be paused.')).toBeVisible();
  await page.screenshot({ path: 'test-results/speedrun-leave.png' });
  // R starts over on a fresh bowl, as often as you like.
  for (const count of [2, 3]) {
    await page.keyboard.press('r');
    await expect.poll(() => runs.length).toBe(count);
    await expect(timer).toHaveText('0.00');
    await page.clock.runFor(1500);
  }
  // Served letters are gone for good.
  await page.clock.runFor(100);
  await dragFirstWord(page, runs.at(-1)!.seed, true);
  await page.clock.runFor(100);
  await expect(page.locator('.hudbar.run .time .val')).toHaveText('67');
  // One leaderboard shows both modes, without tabs.
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Quit to menu' }).click();
  await page.clock.resume();
  await page.getByRole('button', { name: 'Leaderboard' }).click();
  const boards = page.getByRole('dialog', { name: 'Leaderboard' });
  const speed = boards.getByRole('region', { name: 'Speedrun' });
  const points = boards.getByRole('region', { name: 'Ranked' });
  await expect(points.getByText('Finish a ranked game to get on this board.')).toBeVisible();
  await expect(points.getByRole('row', { name: /ladle_lord/ })).toContainText('184,200');
  await expect(points.getByRole('columnheader')).toHaveText(['Rank', 'Player', /Points/, 'Today', 'Best', 'Games', 'Average', 'Kitchen']);
  await expect(speed.getByRole('columnheader')).toHaveText(['Rank', 'Runner', /Time/, 'Behind', 'Today', 'Words', 'Runs', 'Date']);
  await expect(speed.locator('.board-record')).toContainText('brothy');
  await expect(speed.locator('.board-you')).toContainText('You’re 4th of 12 with 1:04.52, 6.22 behind 3rd');
  await expect(speed.getByRole('row', { name: /brothy/ })).toContainText('WR');
  await expect(speed.locator('.board-me')).toContainText('+23.29');
  await page.screenshot({ path: 'test-results/boards.png' });
  // Ten rows a page, and a way back to your own.
  await speed.getByRole('button', { name: 'Next' }).click();
  await expect(speed.getByRole('row')).toHaveCount(3);
  await speed.getByRole('button', { name: 'Find me' }).click();
  await expect(speed.locator('.board-me')).toBeVisible();
  // Sorting by today re-ranks the same table.
  await speed.getByRole('button', { name: 'Today' }).click();
  await expect(speed.getByRole('columnheader', { name: 'Today' })).toHaveAttribute('aria-sort', 'ascending');
  await expect(speed.locator('.board-you')).toContainText('today');
  for (const [name, width, height] of [['1080p', 1920, 1080], ['laptop', 1366, 768], ['narrow', 1190, 800], ['tablet', 820, 1100], ['phone', 360, 740], ['small', 320, 568], ['landscape', 844, 390]] as const) {
    await page.setViewportSize({ width, height });
    await boards.evaluate((el, ranked) => { el.scrollTop = ranked ? el.scrollHeight / 2 : 0; }, name === 'small');
    await page.screenshot({ path: `test-results/boards-${name}.png` });
    expect(await boards.evaluate((el) => el.scrollWidth - el.clientWidth), `sideways scroll at ${name}`).toBe(0);
    expect(await boards.locator('td:not(:nth-child(2)), th').evaluateAll((cells) => cells.filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent)), `cut off at ${name}`).toEqual([]);
  }
  expect(time).toBe(0); // no unfinished run was sent
});

test('ranked bowls come from the server and every one adds verified points', async ({ page }) => {
  const bonusId = 'cccccccc-3333-4333-8333-333333333333';
  const bonusSeed = 2894711235;
  let verified = 0;
  let clipId = '';
  let clipType = '';
  let clip: Buffer | null = null;
  const mediaHost = 'https://clips.supabase.co';
  let kitchen = { croutons: 3, earned: 3, levels: { golden: 0, simmer: 0, stove: 0, salt: 0, pepper: 0 } };
  const now = new Date('2026-12-01T19:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await page.route('https://auth.wordsoup.test/**', (route) => {
    const req = route.request();
    if (req.url().endsWith(`/storage/v1/object/run-clips/${clipId}`)) {
      expect(req.method()).toBe('POST');
      expect(req.headers()['authorization']).toBe(`Bearer ${testJwt}`);
      expect(req.headers()['content-type']).toBe(clipType);
      clip = req.postDataBuffer();
      expect(clip?.length).toBeGreaterThan(12);
      if (clipType === 'video/mp4') expect(clip?.subarray(4, 8).toString()).toBe('ftyp');
      else expect(clip?.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
      return route.fulfill({ json: { Key: `run-clips/${clipId}` } });
    }
    return req.url().includes('/signup')
      ? route.fulfill({ json: { user: account, access_token: testJwt, refresh_token: 'r', expires_in: 3600, token_type: 'bearer' } })
      : route.fulfill({ json: account });
  });
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/play')) {
      expect(route.request().postDataJSON()).toMatchObject({ kind: 'ranked' });
      return route.fulfill({ json: { id: bonusId, seed: bonusSeed, kind: 'ranked', upgrades: noUpgrades } });
    }
    if (url.pathname.endsWith('/finish')) {
      const body = route.request().postDataJSON();
      expect(body.id).toBe(bonusId);
      const replay = replayRanked(bonusSeed, dictionary, validateReplay(body.events), undefined, true);
      expect(replay.score).toBeGreaterThan(0); // the drag only scores on the server's bowl
      verified = replay.score;
      const points = Math.floor(replay.score * 1.1);
      return route.fulfill({ json: counted(bonusId, 'ranked', replay.score, { points, multiplier: 1.1, streak: 3, today: 8200 + points, todayGames: 4,
        lifetime: 9990 + points, croutons: 3, balance: 3, best: 5000, newBest: false }) });
    }
    if (url.pathname.endsWith('/leaderboard')) return route.fulfill({ json: { rows: [], more: false } });
    if (url.pathname.endsWith('/profile')) return route.fulfill({ json: {
      username: 'me', registered: false, games: 2, words: 3, best: verified, admin: false, history: [],
      points: 9990 + Math.floor(verified * 1.1), today: 8200, kitchen,
    } });
    if (url.pathname.endsWith('/buy')) {
      expect(route.request().postDataJSON()).toEqual({ upgrade: 'golden' });
      kitchen = { croutons: kitchen.croutons - 2, earned: 3, levels: { ...kitchen.levels, golden: 1 } };
      return route.fulfill({ json: kitchen });
    }
    if (url.pathname.endsWith('/around')) {
      const rows = [[1, 'chef_mo', 912000], [2, 'ladle_lord', 640000], [3, 'brothy', 410500],
        [40, 'kale_yeah', 10400], [41, 'umami_ok', 10210], [42, 'me', 10056], [43, 'pastaqueen', 9900], [44, 'noodle', 8700]]
        .map(([rank, username, value]) => ({ rank, pos: rank, username, value, me: username === 'me' }));
      return route.fulfill({ json: { place: 42, players: 180, value: 10056, rows } });
    }
    if (url.pathname.endsWith('/share-run')) {
      const body = route.request().postDataJSON();
      expect(route.request().headers()['authorization']).toBe(`Bearer ${testJwt}`);
      if (body.action === 'reserve') {
        expect(body.mime).toMatch(/^video\/(mp4|webm)$/);
        clipId = body.id;
        clipType = body.mime;
        return route.fulfill({ json: { published: false } });
      }
      expect(body).toEqual({ action: 'publish', id: clipId });
      expect(clip).toBeTruthy();
      return route.fulfill({ json: { path: `/watch/?v=${clipId}` } });
    }
    if (url.pathname.endsWith('/watch')) {
      expect(url.searchParams.get('id')).toBe(clipId);
      expect(route.request().headers()['authorization']).toBeUndefined();
      return route.fulfill({ json: { url: `${mediaHost}/storage/v1/object/sign/run-clips/${clipId}?token=qa` } });
    }
    return route.fulfill({ status: 503, json: { code: 'unavailable', error: 'Offline' } });
  });
  await page.goto('/');
  await pick(page, 'Ranked');
  await expect(page.locator('.game .bowl-wrap canvas')).toBeVisible();
  await expect(page.locator('.game .bowl-status')).toHaveText('Ranked');
  await page.clock.runFor(1400);
  await dragFirstWord(page, bonusSeed);
  await page.setViewportSize({ width: 1536, height: 740 });
  await page.clock.runFor(50);
  await expect(page.locator('.game .order-ticket')).toBeVisible();
  await page.screenshot({ path: 'test-results/game-desktop.png' });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.screenshot({ path: 'test-results/game-landscape.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'test-results/game-portrait.png' });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.runFor(92_500);
  await expect(page.getByText('Tasting your soup…')).toBeVisible();
  await page.screenshot({ path: 'test-results/results-loading.png' });
  await page.clock.runFor(2500); // the first send is spread by up to 2 s
  await expect.poll(() => verified).toBeGreaterThan(0);
  await page.clock.runFor(1500);
  await expect(page.getByText(`+${Math.floor(verified * 1.1).toLocaleString()}`, { exact: false })).toBeVisible();
  await expect(page.getByText('×1.1 streak bonus')).toBeVisible();
  await expect(page.locator('.totals')).toContainText((8200 + Math.floor(verified * 1.1)).toLocaleString());
  await expect(page.locator('.totals')).toContainText((9990 + Math.floor(verified * 1.1)).toLocaleString());
  await expect(page.getByText('Prep Cook')).toHaveCount(0); // ranks live on the Account tab only
  const ladder = page.getByRole('list', { name: 'Today’s leaderboard around you' });
  await expect(ladder.locator('li.me')).toContainText('You');
  await expect(page.getByText('#42', { exact: true })).toBeVisible();
  // Croutons pour into the jar; a tap skips to the total.
  const reward = page.locator('.crouton-reward');
  await expect(reward).toBeVisible();
  await reward.scrollIntoViewIfNeeded();
  await page.clock.runFor(600); // the bowl's wobble, then the croutons pour (in real time)
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test-results/crouton-pour.png' });
  await reward.click();
  await expect(reward.locator('.crouton-gain')).toContainText('+3');
  await page.clock.runFor(2000);
  await page.screenshot({ path: 'test-results/ranked-points.png' });
  const orders = page.locator('.orders-fulfilled');
  await expect(orders).toContainText('Orders fulfilled');
  await expect(orders.locator('.count')).toHaveText('0');
  await orders.screenshot({ path: 'test-results/orders-empty.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText('#42', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/results-portrait.png' });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.getByText('#42', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/results-landscape.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.resume();
  await reward.getByRole('button', { name: 'Upgrade my kitchen' }).click();
  const shop = page.getByRole('dialog', { name: 'My Kitchen' });
  const golden = shop.locator('.upgrade-card').filter({ hasText: 'Golden Letters' });
  await expect(golden.getByText('0 per game')).toBeVisible();
  await expect(shop.locator('.upgrade-card').filter({ hasText: 'Low Flame' }).getByRole('button')).toBeEnabled();
  await golden.getByRole('button', { name: /Upgrade/ }).click();
  await expect(golden.getByText('Level 1', { exact: true })).toBeVisible();
  await expect(golden.getByText('2 per game')).toBeVisible();
  await expect(shop.locator('.upgrade-card').filter({ hasText: 'Low Flame' }).getByText('Need 1 more')).toBeVisible();
  await page.screenshot({ path: 'test-results/kitchen-levelup.png' });
  await shop.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Share result' }).click();
  const share = page.getByRole('dialog', { name: 'Share result' });
  await expect(share.getByRole('link', { name: 'Save video' })).toHaveAttribute('download', /^word-soup-run\.(mp4|webm)$/);
  expect(clipId).toBe('');
  await share.getByRole('button', { name: 'Publish watch link' }).click();
  const publicLink = share.getByRole('textbox', { name: 'Public watch link' });
  await expect(publicLink).toHaveValue(/\/watch\/\?v=[0-9a-f-]{36}$/);
  await page.screenshot({ path: 'test-results/run-share.png' });
  await page.route(`${mediaHost}/**`, (route) => route.fulfill({ body: clip!, contentType: clipType }));
  await page.goto(await publicLink.inputValue());
  const player = page.locator('video');
  await expect(player).toBeVisible();
  await expect.poll(() => player.evaluate((el: HTMLVideoElement) => el.videoWidth)).toBe(384);
});
