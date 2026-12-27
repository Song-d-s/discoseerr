import { normalizeArtistName } from '@/lib/discovery/plex-history';

/** Canonical stem so backing-band variants don't consume two draw slots. */
export function artistVariantStem(name: string): string {
  return normalizeArtistName(name)
    .replace(/\s+(?:&|and|\+)\s+the\s+.+$/i, '')
    .trim();
}

/** Efraimidis-Spirakis weighted permutation without replacement. */
export function weightedSampleOrder<T>(
  items: T[],
  getWeight: (item: T) => number
): T[] {
  return items
    .map((item) => {
      const w = Math.max(1e-9, getWeight(item));
      const u = Math.max(1e-9, Math.random());
      return { item, key: Math.pow(u, 1 / w) };
    })
    .sort((a, b) => b.key - a.key)
    .map((entry) => entry.item);
}
