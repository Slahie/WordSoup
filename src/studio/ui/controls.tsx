import type { ReactNode } from 'react';

// Small form controls in the game's pixel style (reusing .setting, .btn, .toggle).

export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="setting studio-setting" title={hint}>
      <span>
        {label}
        {hint && <small className="studio-hint">{hint}</small>}
      </span>
      <span className="studio-control">{children}</span>
    </div>
  );
}

export function Toggle({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <Row label={label} hint={hint}>
      <button className="btn toggle" aria-pressed={value} disabled={disabled} onClick={() => onChange(!value)}>
        {value ? 'ON' : 'OFF'}
      </button>
    </Row>
  );
}

export function Select<T extends string | number>({
  label, hint, value, options, onChange, disabled,
}: { label: string; hint?: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <Row label={label} hint={hint}>
      <select
        className="studio-select"
        value={String(value)}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => {
          const o = options.find((x) => String(x.value) === e.target.value);
          if (o) onChange(o.value);
        }}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange, disabled, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean; label: string }) {
  return (
    <div className="studio-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} className="btn" role="radio" aria-checked={o.value === value} disabled={disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Slider({
  label, hint, value, min, max, step, onChange, format, disabled,
}: { label: string; hint?: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; format?: (v: number) => string; disabled?: boolean }) {
  return (
    <Row label={label} hint={hint}>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} />
      <b className="studio-val">{format ? format(value) : value}</b>
    </Row>
  );
}

export function NumberField({ label, hint, value, min, max, step, onChange, suffix, disabled }: { label: string; hint?: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; suffix?: string; disabled?: boolean }) {
  return (
    <Row label={label} hint={hint}>
      <input
        className="studio-input studio-number"
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
        }}
      />
      {suffix && <span className="studio-suffix">{suffix}</span>}
    </Row>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="studio-section">
      <h3 className="label">{title}</h3>
      {children}
    </section>
  );
}
