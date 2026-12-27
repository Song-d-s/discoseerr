'use client';

import React, { useState } from 'react';

/**
 * Monogram placeholder instead of a generic glyph: missing artwork then reads as
 * a deliberate cover rather than a broken image. Same hard-edged brand surface.
 */
function monogram(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

export function CoverImage({
  src,
  alt,
  kind = 'album',
  className = '',
}: {
  src?: string | null;
  alt: string;
  kind?: 'artist' | 'album';
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = Boolean(src && failedSrc === src);

  if (!src || failed) {
    return (
      <div
        className={`bg-dot-grid flex h-full w-full items-center justify-center border border-brand-mid/30 bg-brand-surface ${className}`}
        role="img"
        aria-label={`${alt} — no artwork`}
      >
        <span
          className={`font-display font-bold tracking-tight text-brand-neutral-dark/45 ${ kind === 'artist' ? 'text-3xl' : 'text-2xl' }`}
          aria-hidden="true"
        >
          {monogram(alt)}
        </span>
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => {
        if (src) setFailedSrc(src);
      }}
      className={`h-full w-full object-cover ${className}`}
    />
  );
}