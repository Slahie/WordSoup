import {
  ALL_FORMATS, AudioBufferSink, AudioBufferSource, BlobSource, BufferTarget, CanvasSink, CanvasSource, Input, Mp4OutputFormat, Output, Quality,
  WebMOutputFormat,
} from 'mediabunny';
import { makeCanvas } from '../render/palette';
import { choosePlan } from './record/encoder';
import { SAMPLE_RATE } from './record/audioRender';
import { WATERMARK } from './render/compositor';
import { throwIfAborted, nextTask } from './record/render';
import type { FacecamSettings } from './settings';

// Optional vertical (1080×1920) composition: the developer's own facecam in one
// band, the untouched 16:9 gameplay below it (never stretched; at most a slight
// zoom), optional hook/caption text inside platform safe zones, and the site
// address in small white text on a bar along the gameplay's bottom edge. Facecam comes
// from an imported file or the webcam (explicit permission, recorded in sync
// with gameplay playback). Nothing is generated or synthesised.

export const V_W = 1080;
export const V_H = 1920;

/** Platform UI overlays (px of a 1080×1920 frame) to keep text and key gameplay out of. */
export const SAFE_ZONES = {
  tiktok: { top: 150, bottom: 420, right: 140, left: 60 },
  reels: { top: 220, bottom: 420, right: 120, left: 60 },
  shorts: { top: 150, bottom: 360, right: 120, left: 60 },
} as const;

export interface VerticalTexts {
  hook: string;
  caption: string;
}

export interface VerticalGeometry {
  cam: { x: number; y: number; w: number; h: number };
  game: { x: number; y: number; w: number; h: number }; // drawn rect (may extend past the frame by the zoom crop)
  gameVisible: { y: number; h: number };
  hookY: number;
  /** The bar along the gameplay's bottom edge that carries the site address. */
  foot: { y: number; h: number };
  captionY: number;
}

export const HOOK_SIZE = 40;
export const CAPTION_SIZE = 30;
/**
 * The 16:9 gameplay is shown at about half size here, so the address recorded into it is too small to read. A
 * dark bar covers that strip of the gameplay (its bottom 40 of 1080 px: counter and the small address, nothing
 * of the game) and shows the address again at this size.
 */
const MARK_SIZE = 20;
const FOOT_BELOW = 10; // how far the bar extends under the gameplay
const LINE = 1.5;

/** Where everything goes. hookLines/captionLines = wrapped line counts (0 when the text is off). */
export function verticalGeometry(cfg: FacecamSettings, hasCam: boolean, hookLines = 0, captionLines = 0): VerticalGeometry {
  const safe = SAFE_ZONES[cfg.safeZone];
  const camH = hasCam ? Math.round((V_H * cfg.heightPct) / 100) : 0;
  const gw = Math.round(V_W * cfg.gameplayZoom), gh = Math.round((gw * 9) / 16);
  const top = cfg.position === 'top' ? camH : 0;
  const bottom = cfg.position === 'top' ? V_H : V_H - camH;
  // The hook gets its own band above the gameplay (never over it), clear of the platform's top overlay.
  const hookY = Math.max(top, safe.top) + 22;
  const hookH = hookLines ? Math.round(hookLines * HOOK_SIZE * LINE) + 22 : 0;
  // Gameplay: centred in what's left, kept above the platform's bottom caption/UI overlay when it fits.
  const freeTop = hookLines ? hookY + hookH : top + 12;
  const freeBottom = Math.min(bottom, V_H - safe.bottom);
  let y = Math.max(freeTop, top + Math.round((freeBottom - top - gh) / 2));
  if (y + gh > freeBottom) y = Math.max(freeTop, freeBottom - gh);
  if (y + gh > bottom - 8) y = bottom - 8 - gh;
  const footIn = Math.round((gh * 40) / 1080);
  const foot = { y: y + gh - footIn, h: footIn + FOOT_BELOW };
  const textTop = foot.y + foot.h;
  const capH = captionLines * CAPTION_SIZE * LINE;
  const captionY = Math.min(textTop + 24, Math.max(textTop + 8, V_H - safe.bottom - capH - 10));
  const cam = cfg.position === 'top' ? { x: 0, y: 0, w: V_W, h: camH } : { x: 0, y: V_H - camH, w: V_W, h: camH };
  return { cam, game: { x: Math.round((V_W - gw) / 2), y, w: gw, h: gh }, gameVisible: { y, h: gh }, hookY, foot, captionY };
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, size: number, maxW: number): string[] {
  ctx.font = `${size}px "Press Start 2P", monospace`;
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Draw one vertical frame. Sources may be null (no facecam yet / outside its range). */
export function drawVertical(
  ctx: CanvasRenderingContext2D, game: CanvasImageSource | null, gameSize: { w: number; h: number }, cam: CanvasImageSource | null,
  camSize: { w: number; h: number }, cfg: FacecamSettings, texts: VerticalTexts, opts: { safeOverlay: boolean; hasCam: boolean },
): void {
  const safe = SAFE_ZONES[cfg.safeZone];
  const maxW = V_W - safe.left - safe.right - 40;
  const hookLines = cfg.hook && texts.hook.trim() ? wrapLines(ctx, texts.hook.toUpperCase(), HOOK_SIZE, maxW) : [];
  const capLines = cfg.caption && texts.caption.trim() ? wrapLines(ctx, texts.caption, CAPTION_SIZE, maxW) : [];
  const g = verticalGeometry(cfg, opts.hasCam, hookLines.length, capLines.length);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#181510';
  ctx.fillRect(0, 0, V_W, V_H);
  if (game && cfg.background === 'blur') {
    // Background only: a blurred, darkened copy. The real gameplay sits on top, uncropped.
    const s = Math.max(V_W / gameSize.w, V_H / gameSize.h);
    ctx.filter = 'blur(26px) brightness(0.45)';
    ctx.drawImage(game, (V_W - gameSize.w * s) / 2, (V_H - gameSize.h * s) / 2, gameSize.w * s, gameSize.h * s);
    ctx.filter = 'none';
  } else if (cfg.background === 'kitchen') {
    for (let y = 0, r = 0; y < V_H; y += 44, r++) {
      ctx.fillStyle = r % 2 ? '#2a2017' : '#30251c';
      ctx.fillRect(0, y, V_W, 44);
      ctx.fillStyle = '#15100b';
      ctx.fillRect(0, y, V_W, 3);
    }
  }
  if (game) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(game, g.game.x, g.game.y, g.game.w, g.game.h);
    ctx.fillStyle = '#0c0a07';
    ctx.fillRect(0, g.game.y - 4, V_W, 4);
    ctx.fillRect(0, g.foot.y, V_W, g.foot.h);
  }
  if (opts.hasCam && g.cam.h > 0) {
    ctx.fillStyle = '#0c0a07';
    ctx.fillRect(g.cam.x, g.cam.y, g.cam.w, g.cam.h);
    if (cam && camSize.w && camSize.h) {
      const s = Math.max(g.cam.w / camSize.w, g.cam.h / camSize.h) * cfg.facecamZoom;
      const dw = camSize.w * s, dh = camSize.h * s;
      const dx = g.cam.x + (g.cam.w - dw) / 2 - cfg.facecamX * ((dw - g.cam.w) / 2);
      const dy = g.cam.y + (g.cam.h - dh) / 2 - cfg.facecamY * ((dh - g.cam.h) / 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(g.cam.x, g.cam.y, g.cam.w, g.cam.h);
      ctx.clip();
      ctx.drawImage(cam, dx, dy, dw, dh);
      ctx.restore();
    }
    ctx.fillStyle = '#f5d58b';
    ctx.fillRect(0, cfg.position === 'top' ? g.cam.h - 6 : g.cam.y, V_W, 6);
  }
  // After the facecam, which can overlap the end of the bar when the gameplay sits right against it.
  if (game) drawLines(ctx, [WATERMARK], g.foot.y + Math.round((g.foot.h - MARK_SIZE) / 2) + 1, MARK_SIZE, { left: 0, right: 0 }, '#ffffff', 0);
  drawLines(ctx, hookLines, g.hookY, HOOK_SIZE, safe, '#ffcf45');
  drawLines(ctx, capLines, g.captionY, CAPTION_SIZE, safe, '#fff0d0');
  if (opts.safeOverlay) {
    ctx.fillStyle = 'rgba(224, 122, 85, 0.28)';
    ctx.fillRect(0, 0, V_W, safe.top);
    ctx.fillRect(0, V_H - safe.bottom, V_W, safe.bottom);
    ctx.fillRect(V_W - safe.right, safe.top, safe.right, V_H - safe.top - safe.bottom);
    ctx.fillRect(0, safe.top, safe.left, V_H - safe.top - safe.bottom);
  }
  ctx.restore();
}

function drawLines(
  ctx: CanvasRenderingContext2D, lines: string[], y: number, size: number, safe: { left: number; right: number }, color: string, outline = 4,
): void {
  if (!lines.length) return;
  ctx.font = `${size}px "Press Start 2P", monospace`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  const cx = safe.left + (V_W - safe.left - safe.right) / 2;
  lines.forEach((l, i) => {
    const ly = y + i * size * LINE;
    ctx.fillStyle = '#0c0a07';
    const o = outline, p = outline * 1.25;
    if (o) for (const [dx, dy] of [[o, o], [-o, o], [o, -o], [-o, -o], [0, p], [p, 0], [0, -p], [-p, 0]]) ctx.fillText(l, cx + dx, ly + dy);
    ctx.fillStyle = color;
    ctx.fillText(l, cx, ly);
  });
}

// ---------- Webcam reaction booth ----------

export interface BoothRecording {
  blob: Blob;
  mime: string;
  ext: string;
  /** Seconds of gameplay that had already played when the camera started recording. */
  offset: number;
}

/** Ask for camera + microphone. Only call from an explicit user action. */
export function openCamera(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: true });
}

/** Records the camera while the gameplay video plays from the start, so the two line up. */
export function recordReaction(stream: MediaStream, gameplay: HTMLVideoElement, signal: AbortSignal): Promise<BoothRecording> {
  const types = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
  const mime = types.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6_000_000 } : undefined);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  return new Promise((resolve, reject) => {
    let offset = 0;
    const finish = () => {
      if (rec.state !== 'inactive') rec.stop();
    };
    rec.onstart = () => {
      offset = Math.max(0, gameplay.currentTime);
    };
    rec.onstop = () => {
      gameplay.removeEventListener('ended', finish);
      const type = (rec.mimeType || mime || 'video/webm').split(';')[0];
      resolve({ blob: new Blob(chunks, { type }), mime: type, ext: type.includes('mp4') ? 'mp4' : 'webm', offset });
    };
    rec.onerror = () => reject(new Error('Camera recording failed'));
    gameplay.addEventListener('ended', finish, { once: true });
    signal.addEventListener('abort', finish, { once: true });
    gameplay.currentTime = 0;
    gameplay.muted = false;
    void gameplay.play().then(() => rec.start(1000), reject);
  });
}

// ---------- Export ----------

export interface VerticalResult {
  blob: Blob;
  mime: string;
  ext: string;
  duration: number;
  thumb: Blob;
}

async function decodeAudio(input: Input, ctx: OfflineAudioContext, at: number, gain: number, until: number): Promise<void> {
  const track = await input.getPrimaryAudioTrack();
  if (!track || !(await track.canDecode())) return;
  const g = ctx.createGain();
  g.gain.value = gain;
  g.connect(ctx.destination);
  for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
    const t = timestamp + at;
    if (t >= until) break;
    if (t + buffer.duration <= 0) continue;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(g);
    if (t >= 0) src.start(t);
    else src.start(0, -t);
  }
}

/** Renders the vertical composition to a video file. offset = seconds of gameplay before the facecam starts. */
export async function renderVertical(
  gameBlob: Blob, camBlob: Blob | null, offset: number, cfg: FacecamSettings, texts: VerticalTexts,
  onProgress: (p: number) => void, signal: AbortSignal, preview?: HTMLCanvasElement,
): Promise<VerticalResult> {
  const gameIn = new Input({ source: new BlobSource(gameBlob), formats: ALL_FORMATS });
  const camIn = camBlob ? new Input({ source: new BlobSource(camBlob), formats: ALL_FORMATS }) : null;
  try {
    const gTrack = await gameIn.getPrimaryVideoTrack();
    if (!gTrack) throw new Error('The gameplay file has no video');
    const duration = await gameIn.computeDuration();
    const cTrack = camIn ? await camIn.getPrimaryVideoTrack() : null;
    const fps = 30;
    const plan = await choosePlan(V_W, V_H, fps, 9_000_000, 'mp4');
    if (!plan) throw new Error('This browser cannot encode video (WebCodecs unavailable)');

    // Soundtrack: gameplay audio plus your microphone, mixed offline.
    const actx = new OfflineAudioContext(2, Math.ceil(duration * SAMPLE_RATE), SAMPLE_RATE);
    await decodeAudio(gameIn, actx, 0, cfg.gameVolume, duration);
    if (camIn) await decodeAudio(camIn, actx, offset, cfg.camVolume, duration);
    const audio = await actx.startRendering();
    throwIfAborted(signal);

    const canvas = makeCanvas(V_W, V_H);
    const ctx = canvas.getContext('2d', { alpha: false })!;
    const output = new Output({
      format: plan.container === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
      target: new BufferTarget(),
    });
    const vsrc = new CanvasSource(canvas, { codec: plan.video, quality: new Quality({ bitrate: plan.bitrate }), keyFrameInterval: 1 });
    const asrc = new AudioBufferSource({ codec: plan.audio, quality: new Quality({ bitrate: 192_000 }) });
    output.addVideoTrack(vsrc, { frameRate: plan.fps });
    output.addAudioTrack(asrc);
    output.setMetadataTags({ title: 'Word Soup gameplay', comment: 'Automated gameplay (bot) with facecam, composed in Soup Studio.' });
    await output.start();
    await asrc.add(audio);

    const n = Math.floor(duration * plan.fps);
    const times = Array.from({ length: n }, (_, i) => i / plan.fps);
    const gSink = new CanvasSink(gTrack, { poolSize: 2 });
    const cSink = cTrack && (await cTrack.canDecode()) ? new CanvasSink(cTrack, { poolSize: 2 }) : null;
    const gIt = gSink.canvasesAtTimestamps(times);
    const cIt = cSink ? cSink.canvasesAtTimestamps(times.map((t) => Math.max(0, t - offset))) : null;
    const gSize = { w: gTrack.displayWidth, h: gTrack.displayHeight };
    const cSize = cTrack ? { w: cTrack.displayWidth, h: cTrack.displayHeight } : { w: 0, h: 0 };
    let thumb: Blob | null = null;
    const pctx = preview?.getContext('2d') ?? null;
    let last = performance.now();
    try {
      for (let i = 0; i < n; i++) {
        throwIfAborted(signal);
        const gw = (await gIt.next()).value ?? null;
        const cw = cIt ? (await cIt.next()).value ?? null : null;
        const camVisible = times[i] >= offset;
        drawVertical(ctx, gw?.canvas ?? null, gSize, camVisible ? cw?.canvas ?? null : null, cSize, cfg, texts, { safeOverlay: false, hasCam: !!camBlob });
        await vsrc.add(times[i], 1 / plan.fps);
        if (!thumb && i >= Math.min(n - 1, plan.fps * 2)) thumb = await canvasBlob(canvas, 270);
        if (pctx && i % 3 === 0) pctx.drawImage(canvas, 0, 0, pctx.canvas.width, pctx.canvas.height);
        onProgress((i + 1) / n);
        if (performance.now() - last > 14) {
          await nextTask();
          last = performance.now();
        }
      }
      vsrc.close();
      asrc.close();
      await output.finalize();
    } catch (e) {
      await output.cancel().catch(() => {});
      throw e;
    } finally {
      await gIt.return(undefined);
      if (cIt) await cIt.return(undefined);
    }
    const buf = output.target.buffer;
    if (!buf) throw new Error('Encoder produced no data');
    return { blob: new Blob([buf], { type: plan.mime }), mime: plan.mime, ext: plan.ext, duration, thumb: thumb ?? (await canvasBlob(canvas, 270)) };
  } finally {
    gameIn.dispose();
    camIn?.dispose();
  }
}

export function canvasBlob(canvas: HTMLCanvasElement, w: number): Promise<Blob> {
  const h = Math.round((w * canvas.height) / canvas.width);
  const c = makeCanvas(w, h);
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, 0, 0, w, h);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('thumbnail failed'))), 'image/jpeg', 0.82));
}
