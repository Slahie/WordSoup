type Widget = {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  remove(id: string): void;
};

const sitekey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
let script: Promise<Widget> | undefined;

function load(): Promise<Widget> {
  script ??= new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    tag.async = true;
    const timer = window.setTimeout(() => tag.onerror?.(new Event('timeout')), 7000);
    tag.onload = () => {
      window.clearTimeout(timer);
      const widget = (window as Window & { turnstile?: Widget }).turnstile;
      if (widget) resolve(widget);
      else reject(new Error('Verification unavailable.'));
    };
    tag.onerror = () => {
      window.clearTimeout(timer);
      tag.remove();
      script = undefined;
      reject(new Error('Verification unavailable.'));
    };
    document.head.append(tag);
  });
  return script;
}

/** The player closed or ignored the check. Not an outage: callers should leave the player where they were. */
export class CaptchaCancelled extends Error {}

export async function captchaToken(): Promise<string | undefined> {
  if (!sitekey) return undefined;
  const widget = await load();
  return new Promise((resolve, reject) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'online-dialog panel';
    dialog.setAttribute('aria-label', 'Verify online play');
    const label = document.createElement('p');
    label.textContent = 'Verify online play';
    const host = document.createElement('div');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn';
    cancel.textContent = 'Cancel verification';
    dialog.append(label, host, cancel);
    document.body.append(dialog);
    dialog.showModal();
    let id: string | undefined;
    let finished = false;
    const end = (token?: string, failed = false) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      if (id) widget.remove(id);
      dialog.remove();
      if (token) resolve(token);
      else if (failed) reject(new Error('Online verification was interrupted.'));
      else reject(new CaptchaCancelled('Verification canceled.'));
    };
    const timer = window.setTimeout(end, 60_000);
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); end(); });
    cancel.onclick = () => end();
    try {
      id = widget.render(host, {
        sitekey, theme: 'dark', size: 'flexible', callback: (token: string) => end(token),
        'error-callback': () => { end(undefined, true); return true; }, 'expired-callback': () => end(),
      });
    } catch {
      end(undefined, true);
    }
  });
}
