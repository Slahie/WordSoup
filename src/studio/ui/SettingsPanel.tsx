import { DEFAULT_WEIGHTS, type QualityWeights } from '../scoring';
import { DEFAULT_STUDIO, setStudio, useStudio } from '../settings';
import { Section, Slider, Toggle } from './controls';

const WEIGHT_LABELS: Record<keyof QualityWeights, string> = {
  length: 'Word length',
  rarity: 'Rarity',
  points: 'Points',
  multiplier: 'Heat multiplier',
  timing: 'Last-second timing',
  entertainment: 'Entertainment (funny, golden, rapid)',
};

export function SettingsPanel({ disabled }: { disabled: boolean }) {
  const s = useStudio();
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <div className="studio-settings">
      <div className="panel">
        <Section title="In the footage">
          <p className="studio-dim">Recordings look like a screen recording of a normal practice game: no labels, no zoom. The live view still marks bot play.</p>
          <Toggle label="Show cursor" hint="The standard mouse pointer, as a screen recording shows it" value={s.cursor} disabled={disabled} onChange={(v) => setStudio({ cursor: v })} />
          <Toggle label="CRT scanlines" hint="Like the game's scanlines setting. Off by default: fine lines can shimmer after platforms downscale the video" value={s.scanlines} disabled={disabled} onChange={(v) => setStudio({ scanlines: v })} />
        </Section>
        <Section title="Highlight clips">
          <Toggle label="Burn in hook text" hint="Not part of normal gameplay. Off = hooks stay in the gallery as suggestions only" value={s.hookOverlay} disabled={disabled} onChange={(v) => setStudio({ hookOverlay: v })} />
          <Toggle label="Burn in word call-outs" hint="Not part of normal gameplay" value={s.callouts} disabled={disabled} onChange={(v) => setStudio({ callouts: v })} />
          <Slider label="Context before" value={s.preSeconds} min={2} max={10} step={0.5} format={(v) => `${v}s`} disabled={disabled} onChange={(v) => setStudio({ preSeconds: v })} />
          <Slider label="Time after the serve" value={s.postSeconds} min={1.5} max={6} step={0.1} format={(v) => `${v.toFixed(1)}s`} disabled={disabled} onChange={(v) => setStudio({ postSeconds: v })} />
        </Section>
      </div>
      <div className="panel">
        <Section title="Highlight quality weights">
          {(Object.keys(WEIGHT_LABELS) as (keyof QualityWeights)[]).map((k) => (
            <Slider key={k} label={WEIGHT_LABELS[k]} value={s.weights[k]} min={0} max={1} step={0.05} format={pct} disabled={disabled} onChange={(v) => setStudio({ weights: { ...s.weights, [k]: v } })} />
          ))}
          <button className="btn studio-small" disabled={disabled} onClick={() => setStudio({ weights: { ...DEFAULT_WEIGHTS } })}>
            Reset weights
          </button>
        </Section>
        <Section title="Recording audio mix">
          <Slider label="Music" value={s.mix.music} min={0} max={1} step={0.05} format={pct} disabled={disabled} onChange={(v) => setStudio({ mix: { ...s.mix, music: v } })} />
          <Slider label="Sound effects" value={s.mix.sfx} min={0} max={1} step={0.05} format={pct} disabled={disabled} onChange={(v) => setStudio({ mix: { ...s.mix, sfx: v } })} />
          <Slider label="Bubbling" value={s.mix.ambient} min={0} max={1} step={0.05} format={pct} disabled={disabled} onChange={(v) => setStudio({ mix: { ...s.mix, ambient: v } })} />
          <p className="studio-dim">Recordings use the game's own synth rendered offline, independent of the player mute button.</p>
        </Section>
        <button className="btn" disabled={disabled} onClick={() => setStudio(structuredClone(DEFAULT_STUDIO))}>
          Reset all studio settings
        </button>
      </div>
    </div>
  );
}
