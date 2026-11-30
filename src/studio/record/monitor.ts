// Live monitor: plays a round's soundtrack through the speakers in step with
// the on-screen playback, so you can watch the bot with sound. Recordings
// never use this; their audio is mixed offline (audioRender.ts).

const LEVEL = 0.8;
const TOLERANCE = 0.15; // seconds of drift before the sound is re-cued

let ctx: AudioContext | null = null;
let out: GainNode | null = null;

function context(): AudioContext | null {
  if (ctx) return ctx;
  if (typeof AudioContext === 'undefined') return null;
  ctx = new AudioContext({ latencyHint: 'playback' });
  out = ctx.createGain();
  out.gain.value = LEVEL;
  out.connect(ctx.destination);
  return ctx;
}

/** Call from a click or key press: browsers only allow sound after a user gesture. */
export function unlockMonitor(): void {
  const c = context();
  if (c && c.state !== 'running') void c.resume().catch(() => {});
}

/** One round's (or clip's) soundtrack, kept in sync with a video clock. */
export class MonitorTrack {
  private src: AudioBufferSourceNode | null = null;
  private t0 = 0; // context time at which buffer position 0 plays

  constructor(private buffer: AudioBuffer) {}

  /** Keep the sound at video time `t` (seconds), re-cueing after pauses, hidden stretches or drift. */
  sync(t: number, audible: boolean): void {
    const c = context();
    if (!audible || !c || c.state !== 'running' || t >= this.buffer.duration) {
      this.stop();
      return;
    }
    if (this.src && Math.abs(c.currentTime - this.t0 - t) < TOLERANCE) return;
    this.stop();
    const s = c.createBufferSource();
    s.buffer = this.buffer;
    s.connect(out!);
    s.start(0, Math.max(0, t));
    this.t0 = c.currentTime - t;
    this.src = s;
  }

  stop(): void {
    if (!this.src) return;
    try {
      this.src.stop();
    } catch {
      /* already stopped */
    }
    this.src.disconnect();
    this.src = null;
  }
}
