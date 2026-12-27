'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/ToastProvider';

export interface PreviewTarget {
  foreignArtistId: string;
  title: string;
  deezerArtistId?: number | null;
}

/**
 * Shared 30-second HTML5 audio preview player hook with automatic unmount
 * cleanup and race-free cancellation on rapid track switching.
 */
export function useAudioPreview() {
  const { showToast } = useToast();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewReqSeqRef = useRef(0);

  const [previewArtistId, setPreviewArtistId] = useState<string | null>(null);
  const [previewStatus, setPreviewStatus] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [previewTrackTitle, setPreviewTrackTitle] = useState<string | null>(null);
  const [previewProgress, setPreviewProgress] = useState(0);

  const stopPreview = useCallback(() => {
    previewReqSeqRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
    setPreviewArtistId(null);
    setPreviewStatus('idle');
    setPreviewTrackTitle(null);
    setPreviewProgress(0);
  }, []);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const togglePreview = useCallback(
    async (item: PreviewTarget) => {
      if (previewArtistId === item.foreignArtistId && previewStatus !== 'idle') {
        stopPreview();
        return;
      }

      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }

      const seq = ++previewReqSeqRef.current;
      setPreviewArtistId(item.foreignArtistId);
      setPreviewStatus('loading');
      setPreviewTrackTitle(null);
      setPreviewProgress(0);

      try {
        const qs = new URLSearchParams({
          artist: item.title,
          mbid: item.foreignArtistId,
        });
        if (item.deezerArtistId) {
          qs.set('deezerId', String(item.deezerArtistId));
        }
        const res = await fetch(`/api/discover/preview?${qs.toString()}`, {
          cache: 'no-store',
        });
        if (seq !== previewReqSeqRef.current) return;

        const json = (await res.json().catch(() => null)) as {
          preview?: {
            trackTitle: string;
            previewUrl: string;
          } | null;
        } | null;

        if (!res.ok || !json?.preview?.previewUrl) {
          stopPreview();
          showToast(`No 30s preview available for ${item.title}`, 'info');
          return;
        }

        const audio = new Audio(json.preview.previewUrl);
        audioRef.current = audio;

        audio.addEventListener('timeupdate', () => {
          if (seq !== previewReqSeqRef.current) return;
          const dur =
            Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 30;
          setPreviewProgress(Math.round((audio.currentTime / dur) * 100));
        });
        audio.addEventListener('ended', () => {
          if (seq === previewReqSeqRef.current) stopPreview();
        });
        audio.addEventListener('error', () => {
          if (seq === previewReqSeqRef.current) {
            stopPreview();
            showToast('Audio preview could not be played', 'error');
          }
        });

        setPreviewTrackTitle(json.preview.trackTitle);
        setPreviewStatus('playing');
        await audio.play();
      } catch {
        if (seq === previewReqSeqRef.current) {
          stopPreview();
          showToast('Unable to start audio preview in this browser', 'error');
        }
      }
    },
    [previewArtistId, previewStatus, showToast, stopPreview]
  );

  return {
    previewArtistId,
    previewStatus,
    previewTrackTitle,
    previewProgress,
    stopPreview,
    togglePreview,
  };
}
