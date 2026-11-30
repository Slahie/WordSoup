import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBlob, newId, saveItem, type GalleryItem } from '../gallery/db';
import { downloadItem } from '../gallery/exporter';
import { V_H, V_W, canvasBlob, drawVertical, openCamera, recordReaction, renderVertical } from '../facecam';
import { setStudio, useStudio, type FacecamSettings } from '../settings';
import { Section, Segmented, Select, Slider, Toggle, NumberField } from './controls';
import { useGallery } from './GalleryPanel';

// Optional facecam composition. Your own camera footage only: imported from a
// file, or recorded here with explicit permission while the gameplay plays back.

function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

export function FacecamPanel({ itemId, onPick }: { itemId: string | null; onPick: (id: string | null) => void }) {
  const st = useStudio();
  const cfg = st.facecam;
  const set = (p: Partial<FacecamSettings>) => setStudio({ facecam: { ...cfg, ...p } });
  const items = useGallery();
  const gameplayItems = items.filter((i) => i.kind === 'raw' || i.kind === 'clip');
  const game = gameplayItems.find((i) => i.id === itemId) ?? null;
  const cams = items.filter((i) => i.kind === 'facecam' && i.parentId === game?.id);
  const [camId, setCamId] = useState<string | null>(null);
  const cam = cams.find((c) => c.id === camId) ?? cams[0] ?? null;
  const [offset, setOffset] = useState(0);
  const [gameBlob, setGameBlob] = useState<Blob | null>(null);
  const [camBlob, setCamBlob] = useState<Blob | null>(null);
  const gameUrl = useObjectUrl(gameBlob);
  const camUrl = useObjectUrl(camBlob);
  const gameRef = useRef<HTMLVideoElement>(null);
  const camRef = useRef<HTMLVideoElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [consent, setConsent] = useState(false);
  const [recording, setRecording] = useState<AbortController | null>(null);
  const [status, setStatus] = useState('');
  const [exporting, setExporting] = useState<AbortController | null>(null);
  const [hook, setHook] = useState('');
  const [caption, setCaption] = useState('');
  const work = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = V_W;
    c.height = V_H;
    return c;
  }, []);

  useEffect(() => {
    setGameBlob(null);
    if (game) void getBlob(game.id).then(setGameBlob);
    setHook(game?.captions[0]?.hook ?? '');
    setCaption(game?.captions[0]?.caption ?? '');
  }, [game?.id]);

  useEffect(() => {
    setCamBlob(null);
    setOffset(cam?.offset ?? 0);
    if (cam) void getBlob(cam.id).then(setCamBlob);
  }, [cam?.id]);

  // Camera off when leaving the tab.
  useEffect(() => () => stream?.getTracks().forEach((t) => t.stop()), [stream]);
  useEffect(() => {
    if (liveRef.current && stream) liveRef.current.srcObject = stream;
  }, [stream]);

  const draw = useCallback(() => {
    const g = gameRef.current, c = camRef.current, p = previewRef.current;
    if (!p) return;
    const ctx = work.getContext('2d')!;
    const gameOk = g && g.readyState >= 2;
    const camOk = c && c.readyState >= 2 && (g?.currentTime ?? 0) >= offset;
    const live = !camBlob && stream && liveRef.current && liveRef.current.readyState >= 2 ? liveRef.current : null;
    const camSrc = camOk ? c : live;
    drawVertical(
      ctx, gameOk ? g : null, { w: g?.videoWidth ?? 1920, h: g?.videoHeight ?? 1080 }, camSrc,
      { w: camSrc?.videoWidth ?? 0, h: camSrc?.videoHeight ?? 0 }, cfg, { hook, caption }, { safeOverlay: cfg.showSafeZones, hasCam: !!camBlob || !!stream },
    );
    const pc = p.getContext('2d')!;
    pc.imageSmoothingQuality = 'high';
    pc.drawImage(work, 0, 0, p.width, p.height);
  }, [cfg, hook, caption, offset, camBlob, stream, work]);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const g = gameRef.current, c = camRef.current;
      if (g && c && camBlob && !g.paused) {
        const want = g.currentTime - offset;
        if (want >= 0 && Math.abs(c.currentTime - want) > 0.15) c.currentTime = want;
        if (want >= 0 && c.paused) void c.play().catch(() => {});
      }
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [draw, camBlob, offset]);

  const enableCamera = async () => {
    try {
      setStatus('Waiting for camera permission…');
      setStream(await openCamera());
      setStatus('Camera on. It is only recorded while you press Record reaction.');
    } catch (e) {
      setStatus(`Camera unavailable: ${(e as Error).message}`);
    }
  };

  const stopCamera = () => {
    stream?.getTracks().forEach((t) => t.stop());
    setStream(null);
  };

  const record = async () => {
    if (!stream || !gameRef.current || !game) return;
    const ac = new AbortController();
    setRecording(ac);
    setStatus('Recording your reaction… it stops when the gameplay ends.');
    try {
      const r = await recordReaction(stream, gameRef.current, ac.signal);
      const thumb = await snapshot(liveRef.current);
      const item: GalleryItem = {
        ...game, id: newId(), kind: 'facecam', createdAt: Date.now(), title: `Facecam for: ${game.title}`, mime: r.mime, ext: r.ext, size: r.blob.size, codec: r.mime,
        width: liveRef.current?.videoWidth ?? 1280, height: liveRef.current?.videoHeight ?? 720, fps: 30, favorite: false, parentId: game.id, offset: r.offset,
        duration: gameRef.current.currentTime - r.offset, captions: [], featuredWords: [], thumb,
      };
      await saveItem(item, r.blob);
      setCamId(item.id);
      setStatus('Reaction saved. Compose and export below, or download it on its own.');
    } catch (e) {
      setStatus(`Recording failed: ${(e as Error).message}`);
    } finally {
      setRecording(null);
    }
  };

  const importFile = async (f: File) => {
    if (!game) return;
    const thumb = await videoThumb(f).catch(() => new Blob());
    const item: GalleryItem = {
      ...game, id: newId(), kind: 'facecam', createdAt: Date.now(), title: `Facecam (imported) for: ${game.title}`, mime: f.type || 'video/mp4',
      ext: (f.name.split('.').pop() ?? 'mp4').toLowerCase(), size: f.size, codec: f.type, favorite: false, parentId: game.id, offset: 0, captions: [], featuredWords: [], thumb,
    };
    await saveItem(item, f);
    setCamId(item.id);
    setStatus('Facecam imported. Adjust the sync offset if needed.');
  };

  const exportVertical = async () => {
    if (!game || !gameBlob) return;
    const ac = new AbortController();
    setExporting(ac);
    setStatus('Exporting vertical video…');
    try {
      const res = await renderVertical(gameBlob, camBlob, offset, cfg, { hook, caption }, (p) => setStatus(`Exporting vertical video… ${Math.round(p * 100)}%`), ac.signal, previewRef.current ?? undefined);
      await saveItem({
        ...game, id: newId(), kind: 'vertical', createdAt: Date.now(), title: `Vertical: ${game.title}`, mime: res.mime, ext: res.ext, size: res.blob.size, codec: res.mime,
        width: V_W, height: V_H, fps: 30, duration: res.duration, favorite: false, parentId: game.id, thumb: res.thumb,
      }, res.blob);
      setStatus('Vertical video saved to the gallery.');
    } catch (e) {
      setStatus((e as DOMException).name === 'AbortError' ? 'Export cancelled.' : `Export failed: ${(e as Error).message}`);
    } finally {
      setExporting(null);
    }
  };

  return (
    <>
      <div className="studio-col studio-col-main studio-facecam-main">
        <div className="studio-vertical">
          <canvas ref={previewRef} width={360} height={640} className="studio-vpreview" aria-label="Vertical composition preview" />
          <div className="studio-vside">
            {gameUrl ? (
              <video ref={gameRef} src={gameUrl} controls playsInline className="studio-gamevid" onSeeked={() => {
                const c = camRef.current;
                if (c && gameRef.current) c.currentTime = Math.max(0, gameRef.current.currentTime - offset);
              }} onPause={() => camRef.current?.pause()} />
            ) : (
              <div className="panel studio-empty">{game ? 'Loading gameplay…' : 'Pick a gameplay video to start.'}</div>
            )}
            {camUrl && <video ref={camRef} src={camUrl} muted playsInline className="studio-hidden" />}
            {stream && <video ref={liveRef} muted autoPlay playsInline className="studio-live" aria-label="Camera preview" />}
            <p className="studio-dim">{status}</p>
          </div>
        </div>
      </div>

      <div className="studio-col studio-col-side panel">
        <Section title="Gameplay">
          <Select
            label="Video"
            value={game?.id ?? ''}
            options={[{ value: '', label: '— choose —' }, ...gameplayItems.map((i) => ({ value: i.id, label: `${i.kind === 'raw' ? 'Round' : 'Clip'} · ${i.title.slice(0, 40)}` }))]}
            onChange={(v) => onPick(v || null)}
          />
          {game && (
            <button className="btn studio-small" onClick={() => void downloadItem(game)}>
              Download gameplay only
            </button>
          )}
        </Section>

        {game && (
          <Section title="Facecam">
            {cams.length > 0 && (
              <Select label="Footage" value={cam?.id ?? ''} options={cams.map((c) => ({ value: c.id, label: c.title.slice(0, 44) }))} onChange={(v) => setCamId(v)} />
            )}
            {cam && (
              <button className="btn studio-small" onClick={() => void downloadItem(cam)}>
                Download facecam only
              </button>
            )}
            <label className="btn studio-file">
              Import facecam video…
              <input type="file" accept="video/*" onChange={(e) => e.target.files?.[0] && void importFile(e.target.files[0])} />
            </label>
            <div className="studio-booth">
              <div className="label">Webcam reaction booth</div>
              {!stream ? (
                <>
                  <label className="studio-consent">
                    <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                    <span>Use my camera and microphone. Recording happens only while I press Record, and stays on this computer.</span>
                  </label>
                  <button className="btn" disabled={!consent} onClick={() => void enableCamera()}>
                    Enable camera
                  </button>
                </>
              ) : (
                <div className="studio-row">
                  {!recording ? (
                    <button className="btn btn-primary studio-small" disabled={!gameUrl} onClick={() => void record()}>
                      Record reaction
                    </button>
                  ) : (
                    <button className="btn studio-small" onClick={() => recording.abort()}>
                      Stop recording
                    </button>
                  )}
                  <button className="btn studio-small" disabled={!!recording} onClick={stopCamera}>
                    Camera off
                  </button>
                </div>
              )}
            </div>
            {camBlob && (
              <NumberField label="Sync offset" hint="Seconds of gameplay before the facecam starts" value={Math.round(offset * 100) / 100} min={-30} max={600} step={0.05} suffix="s" onChange={setOffset} />
            )}
          </Section>
        )}

        <Section title="Layout (1080×1920)">
          <Segmented label="Facecam position" value={cfg.position} options={[{ value: 'top', label: 'Facecam top' }, { value: 'bottom', label: 'Facecam bottom' }]} onChange={(v) => set({ position: v })} />
          <Slider label="Facecam height" value={cfg.heightPct} min={20} max={55} step={1} format={(v) => `${v}%`} onChange={(v) => set({ heightPct: v })} />
          <Slider label="Facecam zoom" value={cfg.facecamZoom} min={1} max={2} step={0.05} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => set({ facecamZoom: v })} />
          <Slider label="Facecam framing X" value={cfg.facecamX} min={-1} max={1} step={0.05} format={(v) => v.toFixed(2)} onChange={(v) => set({ facecamX: v })} />
          <Slider label="Facecam framing Y" value={cfg.facecamY} min={-1} max={1} step={0.05} format={(v) => v.toFixed(2)} onChange={(v) => set({ facecamY: v })} />
          <Slider label="Gameplay zoom" hint="At most a slight crop; gameplay is never stretched" value={cfg.gameplayZoom} min={1} max={1.15} step={0.01} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => set({ gameplayZoom: v })} />
          <Select label="Background" value={cfg.background} options={[{ value: 'blur', label: 'Blurred gameplay' }, { value: 'kitchen', label: 'Kitchen planks' }, { value: 'black', label: 'Dark' }]} onChange={(v) => set({ background: v })} />
          <Select label="Safe zones" value={cfg.safeZone} options={[{ value: 'tiktok', label: 'TikTok' }, { value: 'reels', label: 'Instagram Reels' }, { value: 'shorts', label: 'YouTube Shorts' }]} onChange={(v) => set({ safeZone: v })} />
          <Toggle label="Show safe zones (preview only)" value={cfg.showSafeZones} onChange={(v) => set({ showSafeZones: v })} />
        </Section>

        <Section title="Text (optional)">
          <Toggle label="Hook text" value={cfg.hook} onChange={(v) => set({ hook: v })} />
          {cfg.hook && <input className="studio-input studio-wide" value={hook} onChange={(e) => setHook(e.target.value)} aria-label="Hook text" />}
          <Toggle label="Caption text" value={cfg.caption} onChange={(v) => set({ caption: v })} />
          {cfg.caption && <textarea className="studio-input studio-wide" rows={2} value={caption} onChange={(e) => setCaption(e.target.value)} aria-label="Caption text" />}
          {game?.captions.length ? (
            <div className="studio-row studio-wrap">
              {game.captions.map((c, k) => (
                <button key={k} className="btn studio-small" onClick={() => (setHook(c.hook), setCaption(c.caption))}>
                  Idea {k + 1}
                </button>
              ))}
            </div>
          ) : null}
        </Section>

        <Section title="Audio mix">
          <Slider label="Game audio" value={cfg.gameVolume} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set({ gameVolume: v })} />
          <Slider label="Facecam audio" value={cfg.camVolume} min={0} max={1.5} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set({ camVolume: v })} />
        </Section>

        <div className="studio-actions">
          {!exporting ? (
            <button className="btn btn-primary" disabled={!gameBlob || !!recording} onClick={() => void exportVertical()}>
              Export vertical video
            </button>
          ) : (
            <button className="btn" onClick={() => exporting.abort()}>
              Cancel export
            </button>
          )}
        </div>
      </div>
    </>
  );
}

async function snapshot(v: HTMLVideoElement | null): Promise<Blob> {
  if (!v || !v.videoWidth) return new Blob();
  const c = document.createElement('canvas');
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  c.getContext('2d')!.drawImage(v, 0, 0);
  return canvasBlob(c, 320);
}

function videoThumb(file: File): Promise<Blob> {
  return new Promise((res, rej) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    v.muted = true;
    v.src = url;
    v.onloadeddata = () => {
      v.currentTime = Math.min(1, (v.duration || 2) / 2);
    };
    v.onseeked = () => {
      void snapshot(v).then(res, rej).finally(() => URL.revokeObjectURL(url));
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      rej(new Error('Unreadable video'));
    };
  });
}
