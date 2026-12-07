import { useEffect, useRef, useState } from 'react';
import { audio } from '../audio/audio';
import { canPublishRun, onlineEnabled, publishRunVideo } from '../online/client';
import { Spinner } from './Loader';
import type { RunVideo } from './run-video';
import { copyText } from './share';

export function RunShare({ video, resultText }: { video?: RunVideo; resultText?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const uploadId = useRef<string>(undefined);
  const [file, setFile] = useState<File | null>(null);
  const [preparing, setPreparing] = useState(!!video);
  const [watchUrl, setWatchUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [download, setDownload] = useState('');

  useEffect(() => {
    let active = true;
    void video?.then((recorded) => {
      if (active) {
        setFile(recorded);
        setPreparing(false);
      }
    });
    return () => { active = false; };
  }, [video]);

  useEffect(() => {
    if (!file) return;
    const localUrl = URL.createObjectURL(file);
    setDownload(localUrl);
    return () => URL.revokeObjectURL(localUrl);
  }, [file]);

  const publish = async () => {
    if (!file || busy) return;
    setStatus('');
    setBusy(true);
    try {
      uploadId.current ??= crypto.randomUUID();
      setWatchUrl(await publishRunVideo(uploadId.current, file));
      setStatus('Watch link ready.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not publish the video. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string) => setStatus(await copyText(text) ? 'Copied.' : 'Could not copy. Select and copy the link.');
  const share = async (data: ShareData) => {
    setStatus('');
    try {
      await navigator.share(data);
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'AbortError') {
        setStatus(data.files ? 'Try saving the video and attaching it in your app.' : 'Try copying the watch link.');
      }
    }
  };
  const shareFiles = file && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] });
  const encodedUrl = encodeURIComponent(watchUrl);

  return <>
    <button className="btn btn-primary" onClick={() => { audio.click(); dialog.current?.showModal(); }}>Share result</button>
    <dialog ref={dialog} className="panel online-dialog run-share" aria-labelledby="run-share-title">
      <header className="online-head">
        <h2 id="run-share-title">Share result</h2>
        <button type="button" className="btn close-btn" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {preparing && <p role="status"><Spinner /> Preparing your video…</p>}
      {!preparing && !file && <p>A run video isn’t available for this bowl.</p>}
      {file && <>
        <h3>Run video</h3>
        <div className="buttons">
          {shareFiles && <button className="btn btn-primary" onClick={() => void share({ files: [file] })}>Share video</button>}
          {download && <a className="btn save-video" href={download} download={file.name}>Save video</a>}
        </div>
        <p>{shareFiles ? 'Choose an app from the share menu, or save the video to upload it yourself.' : 'Save the video, then attach it in your social app.'}</p>
        <div className="run-share-links" aria-label="Social apps">
          <a href="https://www.tiktok.com/upload" target="_blank" rel="noopener noreferrer">TikTok</a>
          <a href="https://www.instagram.com/" target="_blank" rel="noopener noreferrer">Instagram</a>
          <a href="https://www.facebook.com/" target="_blank" rel="noopener noreferrer">Facebook</a>
          <a href="https://x.com/compose/post" target="_blank" rel="noopener noreferrer">X</a>
          <a href="https://studio.youtube.com/" target="_blank" rel="noopener noreferrer">YouTube</a>
        </div>
        <h3>Watch link</h3>
        <p>Anyone with the link can watch for 7 days.</p>
        {watchUrl ? <>
          <input className="run-share-url" aria-label="Public watch link" readOnly value={watchUrl} onFocus={(event) => event.currentTarget.select()} />
          <div className="buttons">
            <button className="btn btn-primary" onClick={() => void copy(watchUrl)}>Copy link</button>
            {typeof navigator.share === 'function' && <button className="btn" onClick={() => void share({ url: watchUrl })}>Share link</button>}
            <a className="btn" href={watchUrl} target="_blank" rel="noopener noreferrer">Open</a>
          </div>
          <div className="run-share-links" aria-label="Share watch link">
            <a href={`https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`} target="_blank" rel="noopener noreferrer">Share link on Facebook</a>
            <a href={`https://twitter.com/intent/tweet?url=${encodedUrl}`} target="_blank" rel="noopener noreferrer">Share link on X</a>
          </div>
        </> : canPublishRun(file) ?
          <button className="btn btn-primary" disabled={busy} onClick={() => void publish()}>{busy ? <><Spinner /> Publishing…</> : 'Publish watch link'}</button> :
          <p>{onlineEnabled ? 'This video is too large to publish. You can still save it.' : 'Watch links are unavailable offline.'}</p>}
      </>}
      {status && <p className="dialog-status" role="status">{status}</p>}
      {resultText && <button className="btn" onClick={() => void copy(resultText)}>Copy score</button>}
    </dialog>
  </>;
}
