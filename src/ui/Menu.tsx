import { useEffect, useRef, useState } from 'react';
import { audio } from '../audio/audio';
import { DOUBLE_SECONDS } from '../game/orders';
import { COMBO_WINDOW_SECONDS, GAME_SECONDS, basePoints } from '../game/rules';
import { adsEnabled, allowAds, setAdPreference } from '../online/ads';
import { updateSettings, useSettings, type Settings } from '../store/settings';

export function Menu({ onClose, initialTab = 'settings' }: { onClose: () => void; initialTab?: 'settings' | 'help' }) {
  const [tab, setTab] = useState(initialTab);
  const panel = useRef<HTMLDivElement>(null);
  // Focus the menu itself so short screens open at the top, not scrolled to the Close button.
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Menu" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="panel" ref={panel} tabIndex={-1}>
        <div className="tabs" role="tablist">
          <button className="btn" role="tab" aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>
            Settings
          </button>
          <button className="btn" role="tab" aria-selected={tab === 'help'} onClick={() => setTab('help')}>
            How to play
          </button>
        </div>
        {tab === 'settings' ? <SettingsPanel /> : <Help />}
        <button className="btn close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

function Toggle({ k, label }: { k: keyof Settings; label: string }) {
  const s = useSettings();
  const on = !!s[k];
  return (
    <div className="setting">
      <span>{label}</span>
      <button
        className="btn toggle"
        aria-pressed={on}
        onClick={() => {
          audio.click();
          updateSettings({ [k]: !on } as Partial<Settings>);
        }}
      >
        {on ? 'ON' : 'OFF'}
      </button>
    </div>
  );
}

function Slider({ k, label }: { k: 'music' | 'sfx' | 'ambient'; label: string }) {
  const s = useSettings();
  return (
    <label className="setting">
      <span>{label}</span>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={Math.round(s[k] * 100)}
        onChange={(e) => updateSettings({ [k]: Number(e.target.value) / 100 })}
        onPointerUp={() => k === 'sfx' && audio.select(3)}
        aria-label={`${label} volume`}
      />
    </label>
  );
}

function SettingsPanel() {
  const [ads, setAds] = useState(allowAds);
  return (
    <div>
      <Slider k="music" label="Music" />
      <Slider k="sfx" label="Sound effects" />
      <Slider k="ambient" label="Bubbling" />
      <Toggle k="muted" label="Mute everything" />
      <Toggle k="scanlines" label="CRT scanlines" />
      <Toggle k="reducedMotion" label="Reduced motion" />
      <Toggle k="highContrast" label="High contrast" />
      {adsEnabled && <label className="online-actions">
        <input type="checkbox" checked={ads} onChange={(event) => {
          setAds(event.target.checked);
          setAdPreference(event.target.checked);
        }} />
        Allow ads after verified games
      </label>}
    </div>
  );
}

function Help() {
  return (
    <div className="help">
      <p>
        <b>DRAG</b> across floating letters to spell a word, in any direction. Release to serve it. Words need {3}+ letters.
      </p>
      <p>
        <b>TIME SLOWS</b> to 10% while you spell, but the {GAME_SECONDS}-second clock keeps ticking.
      </p>
      <p>
        Slide back onto the previous letter to undo it. Each letter can be used once per word.
      </p>
      <table>
        <tbody>
          {[3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
            <tr key={n}>
              <td>{n === 10 ? '10+ letters' : `${n} letters`}</td>
              <td>{basePoints(n)}</td>
            </tr>
          ))}
          <tr>
            <td>Each J Q X Z / K V W Y</td>
            <td>+30 / +15</td>
          </tr>
          <tr>
            <td>Uncommon / rare / legendary word</td>
            <td>×1.1 / ×1.25 / ×1.5</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>HEAT</b> Serve another word within {COMBO_WINDOW_SECONDS} seconds to build heat: ×1.5, ×2, ×2.5, up to ×3. A wrong or repeated word cools it off.
      </p>
      <p>
        <b>THE SOUP HEATS UP</b> from SIMMER to BOIL to a ROLLING BOIL, and the letters move faster.
      </p>
      <p>
        <b>ORDERS</b> A ticket asks for a word. Serve it to double your points for {DOUBLE_SECONDS} seconds.
      </p>
      <p>
        <b>RANKED</b> Every game you finish adds to your total for today and for life.
      </p>
      <p>
        <b>SPEEDRUN</b> Empty the whole bowl as fast as you can. No new letters come in, the clock can’t be paused, and you get unlimited tries. Extra letters drop in if you get stuck.
      </p>
    </div>
  );
}
