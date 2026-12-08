import { ChipAudio, soundForEvent, type AudioMix } from '../../audio/audio';
import { FPS, READY_FRAMES, type AudioCue } from '../sim';

// The recording's soundtrack: the game's own chiptune synth, rendered offline
// at the exact frame times of every gameplay event (no microphone, no screen
// audio capture, perfectly in sync with the video).

export const SAMPLE_RATE = 48000;

// Notes are scheduled one window at a time while the offline render runs (suspend → schedule → resume).
// Scheduling a whole round up front creates thousands of nodes that the browser processes for the entire
// render, even before they start: that took ~20 s for a 98 s round; windowed, it takes a fraction of that.
const WINDOW = 1; // seconds
const LEAD = 0.25; // schedule this far past the next suspend point
const FADE_OUT = 0.35; // seconds

/** `raw` skips the loudness lift and end fade, for callers that join several renders first (normalizeAudio after). `songShift`: the song heard
 * under this clip is that many seconds ahead of the one the clip would play itself, so the effects follow the right chords. `steady`
 * keeps the song at its written tempo, for videos cut to the beat: play still adds its layers. */
export async function renderAudio(cues: AudioCue[], startF: number, endF: number, mix: AudioMix, raw = false, songShift = 0, steady = false): Promise<AudioBuffer> {
  const dur = (endF - startF) / FPS;
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(dur * SAMPLE_RATE)), SAMPLE_RATE);
  const synth = ChipAudio.offline(ctx, mix, songShift, steady);
  let i = 0;
  const end = dur + 0.2;
  /** Schedule every cue (and the music and bubbling) before time `limit`. */
  const scheduleUntil = (limit: number) => {
    for (; i < cues.length && cues[i].f < endF; i++) {
      const cue = cues[i];
      const t = (cue.f - startF) / FPS; // negative = before the clip: state changes only, no sound
      if (t >= limit) return synth.advanceTo(Math.min(limit, end));
      synth.advanceTo(Math.max(-1e6, t));
      synth.at(t, (a) => play(a, cue));
    }
    synth.advanceTo(Math.min(limit, end));
  };
  scheduleUntil(WINDOW + LEAD);
  for (let k = 1; k * WINDOW < dur; k++) {
    void ctx.suspend(k * WINDOW).then(() => {
      scheduleUntil((k + 1) * WINDOW + LEAD);
      void ctx.resume();
    });
  }
  const buf = await ctx.startRendering();
  return raw ? buf : normalize(buf);
}

function play(a: ChipAudio, cue: AudioCue): void {
  const e = cue.e;
  if (e.type !== 'ui') return soundForEvent(a, e, cue.left);
  switch (e.name) {
    case 'ambient':
      a.startAmbient();
      a.setIntensity(0);
      // In the game the song is already playing when a round begins. Here it is placed so that the tune arrives
      // on "cook", out of the drum roll that ends the introduction.
      a.startMusic(READY_FRAMES / FPS);
      break;
    case 'ready':
      a.countdown(false);
      break;
    case 'cook':
      a.countdown(true);
      break;
    case 'tick':
      a.tick();
      break;
    case 'reveal':
      a.reveal();
      break;
    case 'stop':
      a.stopAmbient(); // the song plays on under the end card
      break;
  }
}

/**
 * The game mixes quietly (it sits under whatever else is playing). Social video wants it louder: lift the
 * whole clip so its peak lands at -1 dBFS, at most 4× (+12 dB). One gain for the clip, so dynamics are kept.
 */
export function normalize(buf: AudioBuffer, fadeOut = true): AudioBuffer {
  let peak = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) {
      const v = Math.abs(d[i]);
      if (v > peak) peak = v;
    }
  }
  if (peak < 1e-4) return buf;
  const g = Math.min(4, 0.891 / peak);
  // The song plays to the end of the clip, so the last moment fades rather than cutting mid-note.
  // (A looping video skips the fade: its end runs straight back into its start.)
  const fade = fadeOut ? Math.min(buf.length, Math.round(FADE_OUT * buf.sampleRate)) : 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] *= g * (fade ? Math.min(1, (d.length - i) / fade) : 1);
  }
  return buf;
}
