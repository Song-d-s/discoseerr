import axios from 'axios';
import { XMLParser } from 'fast-xml-parser';
import {
  parseHttpServiceUrl,
  redactSecrets,
  safeErrorMessage,
} from '@/lib/security';
import { getSettings, updateSettings } from '@/lib/settings';

export interface PlexPinCreated {
  id: number;
  code: string;
  clientId: string;
  authUrl: string;
}

export interface PlexPinStatus {
  id: number;
  authToken: string | null;
  expiresAt: string | null;
}

export interface PlexAccount {
  id: number;
  username: string;
  email: string | null;
  thumb: string | null;
}

export interface PlexServerIdentity {
  machineIdentifier: string;
  version: string;
}

function plexTvBase(): string {
  return (process.env.PLEX_TV_BASE_URL || 'https://plex.tv').replace(/\/$/, '');
}

/**
 * Parses Plex XML responses with DOCTYPE/ENTITY declarations blocked and
 * tight entity limits so numeric/predefined XML entities remain supported
 * without exposing XXE or entity-expansion vectors.
 */
export function parsePlexXml(xml: string): Record<string, unknown> {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error('XML DOCTYPE/ENTITY declarations are not permitted');
  }
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    processEntities: {
      maxTotalExpansions: 32,
      maxEntityCount: 1,
      maxEntitySize: 64,
    },
  });
  return parser.parse(xml) as Record<string, unknown>;
}

export function plexHeaders(clientId: string, token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Plex-Client-Identifier': clientId,
    'X-Plex-Product': 'Discoseerr',
    'X-Plex-Version': '0.1.0',
    'X-Plex-Product-Version': '0.1.0',
    'X-Plex-Platform': 'Web',
    'X-Plex-Device': 'Discoseerr (Web)',
  };
  if (token) {
    headers['X-Plex-Token'] = token;
  }
  return headers;
}

export async function createPlexPin(forwardOrigin: string): Promise<PlexPinCreated> {
  const { origin } = parseHttpServiceUrl(forwardOrigin, 'App URL');
  const { clientId } = await getSettings();

  let data: { id?: number; code?: string };
  try {
    const res = await axios.post(`${plexTvBase()}/api/v2/pins?strong=true`, null, {
      headers: plexHeaders(clientId),
      timeout: 10000,
    });
    data = res.data as { id?: number; code?: string };
  } catch (err) {
    throw new Error(safeErrorMessage(err, 'Failed to create Plex auth PIN'));
  }

  if (!data?.id || !data?.code) {
    throw new Error('Unexpected response from plex.tv while creating PIN');
  }

  const forwardUrl = `${origin}/login/callback?pinId=${encodeURIComponent(String(data.id))}`;
  const authUrl =
    `https://app.plex.tv/auth#?` +
    `clientID=${encodeURIComponent(clientId)}` +
    `&code=${encodeURIComponent(data.code)}` +
    `&context%5Bdevice%5D%5Bproduct%5D=Discoseerr` +
    `&forwardUrl=${encodeURIComponent(forwardUrl)}`;

  return {
    id: Number(data.id),
    code: String(data.code),
    clientId,
    authUrl,
  };
}

export async function pollPlexPin(pinId: number | string): Promise<PlexPinStatus> {
  const { clientId } = await getSettings();
  let data: {
    id?: number;
    authToken?: string | null;
    expiresAt?: string | null;
  };
  try {
    const res = await axios.get(
      `${plexTvBase()}/api/v2/pins/${encodeURIComponent(String(pinId))}`,
      {
        headers: plexHeaders(clientId),
        timeout: 10000,
      }
    );
    data = res.data as {
      id?: number;
      authToken?: string | null;
      expiresAt?: string | null;
    };
  } catch (err) {
    throw new Error(safeErrorMessage(err, 'Failed to poll Plex auth PIN'));
  }
  return {
    id: Number(data?.id ?? pinId),
    authToken: data?.authToken ? String(data.authToken) : null,
    expiresAt: data?.expiresAt ? String(data.expiresAt) : null,
  };
}

export async function getPlexAccount(authToken: string): Promise<PlexAccount> {
  const { clientId } = await getSettings();
  let payload: { user?: Record<string, unknown> } & Record<string, unknown>;
  try {
    const res = await axios.get(`${plexTvBase()}/users/account.json`, {
      headers: plexHeaders(clientId, authToken),
      timeout: 10000,
    });
    payload = res.data as { user?: Record<string, unknown> } & Record<string, unknown>;
  } catch (err) {
    throw new Error(safeErrorMessage(err, 'Failed to fetch Plex account', [authToken]));
  }
  const u = payload?.user ?? payload;
  if (!u || !u.id) {
    throw new Error('Invalid Plex account payload from plex.tv');
  }

  return {
    id: Number(u.id),
    username: String(u.username || u.title || 'Plex User'),
    email: u.email ? String(u.email) : null,
    thumb: u.thumb ? String(u.thumb) : null,
  };
}

export async function fetchPlexServerIdentity(
  plexUrl: string,
  plexToken?: string
): Promise<PlexServerIdentity> {
  const { normalized: baseUrl } = parseHttpServiceUrl(plexUrl, 'Plex URL');
  let rawData: unknown;
  try {
    const res = await axios.get(`${baseUrl}/identity`, {
      headers: {
        Accept: 'application/xml, text/xml, application/json',
        ...(plexToken ? { 'X-Plex-Token': plexToken } : {}),
      },
      responseType: 'text',
      timeout: 6000,
    });
    rawData = res.data;
  } catch (err) {
    throw new Error(
      safeErrorMessage(err, 'Failed to fetch Plex server identity', [plexToken])
    );
  }

  let parsed: Record<string, unknown>;
  if (typeof rawData === 'string') {
    const trimmed = rawData.trim();
    if (trimmed.startsWith('{')) {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } else {
      parsed = parsePlexXml(trimmed);
    }
  } else {
    parsed = rawData as Record<string, unknown>;
  }

  const container = (parsed?.MediaContainer ?? parsed) as Record<string, unknown> | undefined;
  const machineIdentifier = container?.machineIdentifier
    ? String(container.machineIdentifier)
    : '';
  const version = container?.version ? String(container.version) : '';

  if (!machineIdentifier) {
    throw new Error('Plex /identity response did not include machineIdentifier');
  }

  return { machineIdentifier, version };
}

export async function ensurePlexMachineId(): Promise<string> {
  const settings = await getSettings();
  if (settings.plexMachineId) {
    return settings.plexMachineId;
  }
  const identity = await fetchPlexServerIdentity(settings.plexUrl, settings.plexToken);
  await updateSettings({ plexMachineId: identity.machineIdentifier });
  return identity.machineIdentifier;
}

export async function checkUserPlexServerAccess(
  account: { id: number; email: string | null },
  mainToken: string,
  machineId: string
): Promise<boolean> {
  const { clientId } = await getSettings();
  let xmlText: string;
  try {
    const res = await axios.get(`${plexTvBase()}/api/users`, {
      headers: {
        ...plexHeaders(clientId, mainToken),
        Accept: 'application/xml',
      },
      responseType: 'text',
      timeout: 12000,
    });
    xmlText = String(res.data);
  } catch (err) {
    throw new Error(
      safeErrorMessage(err, 'Failed to verify Plex server shares', [mainToken])
    );
  }

  const parsed = parsePlexXml(xmlText) as {
    MediaContainer?: {
      User?: Record<string, unknown> | Array<Record<string, unknown>>;
    };
  };

  const rawUsers = parsed?.MediaContainer?.User;
  const users = Array.isArray(rawUsers) ? rawUsers : rawUsers ? [rawUsers] : [];

  const matchedUser = users.find((u) => {
    const uid = Number(u.id);
    if (!Number.isNaN(uid) && uid === account.id) return true;
    if (account.email && u.email) {
      return String(u.email).toLowerCase() === account.email.toLowerCase();
    }
    return false;
  });

  if (!matchedUser) {
    return false;
  }

  const rawServers = matchedUser.Server as
    | Record<string, unknown>
    | Array<Record<string, unknown>>
    | undefined;
  const servers = Array.isArray(rawServers)
    ? rawServers
    : rawServers
      ? [rawServers]
      : [];

  return servers.some((s) => String(s?.machineIdentifier ?? '') === machineId);
}

export { redactSecrets };
