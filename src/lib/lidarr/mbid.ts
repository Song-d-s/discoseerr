export type MbidEntityHint = 'artist' | 'album' | null;

export interface ParsedMbidQuery {
  mbid: string;
  entityHint: MbidEntityHint;
  rawType: 'uuid' | 'prefixed' | 'url';
}

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MB_URL_RE =
  /^(?:https?:\/\/)?(?:[\w-]+\.)?(?:musicbrainz|listenbrainz)\.org\/(artist|release-group|release|album)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#].*)?$/i;

const PREFIXED_NS_RE =
  /^(?:mbid:\/\/|(?:lidarr|mbid|mbz|musicbrainz):)(?:(artist|album|release-group|release|rg):)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const PREFIXED_ENTITY_RE =
  /^(artist|album|release-group|release|rg):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isValidMbid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

function mapEntityHint(segment?: string | null): MbidEntityHint {
  if (!segment) return null;
  const lower = segment.toLowerCase();
  if (lower === 'artist') return 'artist';
  if (
    lower === 'album' ||
    lower === 'release-group' ||
    lower === 'release' ||
    lower === 'rg'
  ) {
    return 'album';
  }
  return null;
}

/**
 * Parses an exact MusicBrainz target from bare UUIDs, prefixed strings
 * (`lidarr:`, `mbid:`, `mbz:`, `artist:`, `release-group:`, `release:`),
 * or pasted MusicBrainz / ListenBrainz URLs.
 */
export function parseMbidSearchQuery(input: string): ParsedMbidQuery | null {
  let s = input.trim();
  if (!s) return null;
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return null;

  if (UUID_RE.test(s)) {
    return {
      mbid: s.toLowerCase(),
      entityHint: null,
      rawType: 'uuid',
    };
  }

  const urlMatch = s.match(MB_URL_RE);
  if (urlMatch) {
    return {
      mbid: urlMatch[2].toLowerCase(),
      entityHint: mapEntityHint(urlMatch[1]),
      rawType: 'url',
    };
  }

  const nsMatch = s.match(PREFIXED_NS_RE);
  if (nsMatch) {
    return {
      mbid: nsMatch[2].toLowerCase(),
      entityHint: mapEntityHint(nsMatch[1]),
      rawType: 'prefixed',
    };
  }

  const entityMatch = s.match(PREFIXED_ENTITY_RE);
  if (entityMatch) {
    return {
      mbid: entityMatch[2].toLowerCase(),
      entityHint: mapEntityHint(entityMatch[1]),
      rawType: 'prefixed',
    };
  }

  return null;
}
