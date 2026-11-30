import { ChipAudio, soundForEvent, type AudioMix } from '../../audio/audio';
import { FPS, type AudioCue } from '../sim';

// The recording's soundtrack: the game's own chiptune synth, rendered offline
// at the exact frame times of every gameplay event (no microphone, no screen
// audio capture, perfectly in sync with the video).

export const SAMPLE_RATE = 48000;

export async function renderAudio(cues: AudioCue[], startF: number, endF: number, mix: AudioMix): Promise<AudioBuffer> {
  const dur = (endF - startF) / FPS;
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(dur * SAMPLE_RATE)), SAMPLE_RATE);
  const synth = ChipAudio.offline(ctx, mix);
  for (const cue of cues) {
    if (cue.f >= endF) break;
    const t = (cue.f - startF) / FPS; // negative = before the clip: state changes only, no sound
    synth.advanceTo(Math.max(-1e6, t));
    synth.at(t, (a) => {
      const e = cue.e;
      if (e.type !== 'ui') return soundForEvent(a, e);
      switch (e.name) {
        case 'ambient':
          a.startAmbient();
          a.setIntensity(0);
          break;
        case 'ready':
          a.countdown(false);
          break;
        case 'cook':
          a.countdown(true);
          a.startMusic();
          break;
        case 'tick':
          a.tick();
          break;
        case 'reveal':
          a.reveal();
          break;
        case 'stop':
          a.stopMusic();
          a.stopAmbient();
          break;
      }
    });
  }
  synth.advanceTo(dur + 0.2);
  return normalize(await ctx.startRendering());
}

/**
 * The game mixes quietly (it sits under whatever else is playing). Social video wants it louder: lift the
 * whole clip so its peak lands at -1 dBFS, at most 4× (+12 dB). One gain for the clip, so dynamics are kept.
 */
function normalize(buf: AudioBuffer): AudioBuffer {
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
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] *= g;
  }
  return buf;
}
