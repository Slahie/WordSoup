import { useEffect, useRef, useState } from 'react';
import { adsEnabled, adsProvider, allowAds, setAdPreference } from '../online/ads';

export function ResultAds() {
  const slot = useRef<HTMLDivElement>(null);
  const [allowed, setAllowed] = useState(allowAds);
  useEffect(() => {
    if (!allowed || !slot.current) return;
    const container = slot.current;
    const placement = matchMedia('(min-width: 1200px)').matches ? 'desktop' : 'mobile';
    void adsProvider?.mount(placement, container).catch(() => {});
    return () => { container.replaceChildren(); };
  }, [allowed]);
  if (!adsEnabled) return null;
  return (
    <aside className="result-ad" aria-label="Advertising preferences">
      {allowed && <div ref={slot} className="game-ad-slot" aria-label="Advertisement" />}
      <button type="button" className="btn" onClick={() => { setAdPreference(!allowed); setAllowed(!allowed); }}>
        {allowed ? 'Disable ads' : 'Enable ads'}
      </button>
    </aside>
  );
}
