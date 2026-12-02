const id = new URLSearchParams(location.search).get('v');
const status = document.querySelector('#watch-status');
const video = document.querySelector('video');

async function loadVideo() {
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    status.textContent = 'This watch link is unavailable.';
    return;
  }
  try {
    const response = await fetch(`/api/watch?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(12_000) });
    if (response.status === 404) {
      status.textContent = 'This watch link is unavailable or expired.';
      return;
    }
    if (!response.ok) throw new Error('Watch request failed');
    const { url } = await response.json();
    const media = new URL(url);
    const isHosted = media.protocol === 'https:' && media.hostname.endsWith('.supabase.co');
    const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) &&
      media.protocol === 'http:' && media.hostname === location.hostname;
    if ((!isHosted && !isLoopback) ||
        media.pathname !== `/storage/v1/object/sign/run-clips/${id.toLowerCase()}` || !media.searchParams.has('token')) {
      throw new Error('Invalid video URL');
    }
    video.addEventListener('error', () => {
      video.hidden = true;
      status.hidden = false;
      status.textContent = 'This video could not play in your browser.';
    }, { once: true });
    video.src = media.href;
    video.hidden = false;
    status.hidden = true;
  } catch {
    status.textContent = 'Video playback is temporarily unavailable. Try reloading the page.';
  }
}

void loadVideo();
