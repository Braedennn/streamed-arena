'use client';

import * as React from 'react';
import { ArrowLeft } from 'lucide-react';
import { watchPlayback } from '@/lib/playback-startup';
import { tvGoBack } from './SpatialNav';

interface Props {
  src: string;
  title: string;
  onStarved?: () => void;
}

/** WebKit's native HLS player provides fullscreen, AirPlay and accessible controls. */
export function IPhonePlayer({ src, title, onStarved }: Props) {
  const ref = React.useRef<HTMLVideoElement>(null);
  const [failure, setFailure] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let cancelled = false;
    let paused = false;
    const recover = () => {
      if (cancelled) return;
      cancelled = true;
      if (onStarved) onStarved();
      else setFailure(true);
    };
    const stop = watchPlayback(video, recover, () => paused || document.hidden);
    video.onerror = recover;
    video.onended = recover;
    video.onpause = () => { paused = !video.error && !video.ended; };
    video.onplay = () => { paused = false; };
    video.src = src;
    void video.play().catch(error => {
      if (cancelled) return;
      if (error.name === 'NotAllowedError') paused = true;
      else if (error.name !== 'AbortError') recover();
    });
    return () => {
      cancelled = true;
      stop();
      video.onerror = video.onended = video.onpause = video.onplay = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [src, attempt, onStarved]);

  return (
    <main className="flex h-[100dvh] flex-col bg-black text-white" style={{
      padding: 'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)',
    }}>
      <header className="flex h-12 shrink-0 items-center gap-2 pr-4">
        <button className="grid h-12 w-12 shrink-0 place-items-center" aria-label="Back to games" onClick={tvGoBack}><ArrowLeft /></button>
        <h1 className="truncate text-sm font-semibold">{title || 'Live coverage'}</h1>
      </header>
      <video ref={ref} controls playsInline className="min-h-0 w-full flex-1 object-contain" aria-label={title || 'Live game'} />
      {failure && <button className="m-4 rounded-xl bg-red-600 p-4" onClick={() => {
        setFailure(false);
        setAttempt(n => n + 1);
      }}>Retry coverage</button>}
    </main>
  );
}
