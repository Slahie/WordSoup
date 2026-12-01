type Placement = 'desktop' | 'mobile';
type TcfEvent = { eventStatus?: string; gdprApplies?: boolean; listenerId?: number; purpose?: { consents?: Record<number, boolean> }; vendor?: { consents?: Record<number, boolean> } };
type TcfApi = (command: string, version: number, callback: (event: TcfEvent, ok: boolean) => void, id?: number) => void;
type AdWindow = Window & {
  __tcfapi?: TcfApi;
  adsbygoogle?: unknown[];
  adBreak?: (options: Record<string, unknown>) => void;
};

interface AdsProvider {
  mount: (slot: Placement, el: HTMLElement) => Promise<void>;
  afterResult?: () => Promise<void>;
}

const publisher = import.meta.env.VITE_ADS_PUBLISHER ?? '';
const cmpUrl = import.meta.env.VITE_ADS_CMP_URL ?? '';
const cmpPattern = /^https:\/\/fundingchoicesmessages\.google\.com\/i\/pub-\d{16}(?:\?ers=1)?$/;
export const adsEnabled = !__SOUP_STUDIO__ && !navigator.webdriver && import.meta.env.PROD && import.meta.env.VITE_ADS_PROVIDER === 'google'
  && /^ca-pub-\d{16}$/.test(publisher) && cmpPattern.test(cmpUrl);
const preferenceKey = 'wordsoup:ad-consent';
const frequencyKey = 'wordsoup:ad-frequency';
const adWindow = window as AdWindow;
let cmp: Promise<boolean> | undefined;
let google: Promise<void> | undefined;

export function allowAds(): boolean {
  try { return adsEnabled && localStorage.getItem(preferenceKey) === 'allow'; }
  catch { return false; }
}

export function setAdPreference(allow: boolean): void {
  if (!adsEnabled) return;
  try { localStorage.setItem(preferenceKey, allow ? 'allow' : 'decline'); }
  catch { /* storage is unavailable */ }
  if (!allow) location.reload();
}

function script(url: string, attributes: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const element = document.createElement('script');
    element.async = true;
    element.src = url;
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    const fail = () => {
      clearTimeout(timeout);
      element.remove();
      reject(new Error('Advertising script unavailable.'));
    };
    const timeout = window.setTimeout(fail, 7500);
    element.onload = () => { clearTimeout(timeout); resolve(); };
    element.onerror = fail;
    document.head.append(element);
  });
}

async function consent(): Promise<boolean> {
  if (!allowAds()) return false;
  cmp ??= (async () => {
    try {
      if (!adWindow.__tcfapi) await script(cmpUrl);
      if (!adWindow.__tcfapi) return false;
      return await new Promise<boolean>((resolve) => {
        const api = adWindow.__tcfapi;
        let listener: number | undefined;
        const finish = (approved: boolean) => {
          clearTimeout(timer);
          if (listener != null) api?.('removeEventListener', 2, () => {}, listener);
          resolve(approved);
        };
        const timer = window.setTimeout(() => finish(false), 20_000);
        api?.('addEventListener', 2, (data, ok) => {
          listener = data.listenerId;
          if (!ok) finish(false);
          else if (data.eventStatus === 'tcloaded' || data.eventStatus === 'useractioncomplete') {
            // Google Advertising Products is vendor 755 in the IAB Global Vendor List.
            finish(data.gdprApplies === false || Boolean(data.purpose?.consents?.[1] && data.vendor?.consents?.[755]));
          }
        });
      });
    } catch { return false; }
  })();
  const allowed = await cmp;
  if (!allowed) cmp = undefined;
  return allowed && allowAds();
}

function googleReady(): Promise<void> {
  adWindow.adsbygoogle ??= [];
  adWindow.adBreak ??= (options) => { adWindow.adsbygoogle?.push(options); };
  google ??= script(`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${publisher}`, {
    crossorigin: 'anonymous', ...(import.meta.env.VITE_ADS_TEST === 'true' ? { 'data-adbreak-test': 'on' } : {}),
  }).catch((error) => { google = undefined; throw error; });
  return google;
}

const providers: Record<string, AdsProvider> = {
  google: {
    async mount(slot, container) {
      const id: string | undefined = slot === 'desktop' ? import.meta.env.VITE_ADS_DESKTOP_SLOT : import.meta.env.VITE_ADS_MOBILE_SLOT;
      if (!id || !/^\d{5,20}$/.test(id) || !await consent() || !container.isConnected) return;
      await googleReady();
      if (!allowAds() || !container.isConnected || container.clientWidth === 0) return;
      const ad = document.createElement('ins');
      ad.className = 'adsbygoogle game-ad-unit';
      ad.dataset.adClient = publisher;
      ad.dataset.adSlot = id;
      if (import.meta.env.VITE_ADS_TEST === 'true') ad.dataset.adtest = 'on';
      container.replaceChildren(ad);
      adWindow.adsbygoogle?.push({});
    },
    async afterResult() {
      if (import.meta.env.VITE_ADS_INTERSTITIAL !== 'true' || !await consent() || !google || !adWindow.adBreak) return;
      await google;
      await new Promise<void>((resolve, reject) => {
        // A full navigation clears a provider that failed to release the game.
        const timeout = window.setTimeout(() => location.replace('/'), 45_000);
        try {
          adWindow.adBreak?.({ type: 'next', name: 'after-ranked-bowl', adBreakDone: () => {
            clearTimeout(timeout);
            resolve();
          } });
        } catch (error) {
          clearTimeout(timeout);
          reject(error);
        }
      });
    },
  },
};

export const adsProvider = adsEnabled ? providers[import.meta.env.VITE_ADS_PROVIDER] : undefined;

export async function showPostGameAd(): Promise<void> {
  if (!adsProvider?.afterResult || !allowAds() || import.meta.env.VITE_ADS_INTERSTITIAL !== 'true') return;
  try {
    const now = Date.now();
    const state = JSON.parse(sessionStorage.getItem(frequencyKey) ?? '{"last":0,"rounds":0}') as { last: number; rounds: number };
    state.rounds++;
    const canShow = state.rounds >= 3 && now - state.last >= 180_000;
    if (canShow) { state.last = now; state.rounds = 0; }
    sessionStorage.setItem(frequencyKey, JSON.stringify(state));
    if (canShow) await adsProvider.afterResult();
  } catch { /* allow normal navigation when the provider fails */ }
}
