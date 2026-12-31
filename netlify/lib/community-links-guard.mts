// HUB-110-COMMUNITY-LINKS: Hub-Controlled Discord & Zalo Community Links guard.
// Owner SuperAdmin-only config updates, strict URL allowlists (discord.gg, discord.com/invite, zalo.me),
// disabled-by-default, public /api/community-links (Cache-Control: public, max-age=60) + additive /api/latest field.

export const MAX_COMMUNITY_URL_LENGTH = 256;
const INVITE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export interface CommunityLinksConfig {
  discordEnabled: boolean;
  discordUrl: string;
  zaloEnabled: boolean;
  zaloUrl: string;
}

export interface PublicCommunityLinksPayload {
  discordUrl?: string;
  zaloUrl?: string;
}

export type CommunityLinksActorRole = 'owner_superadmin' | 'host' | 'public' | 'unknown';

export type CommunityLinksUpdateResult =
  | {
      ok: true;
      config: CommunityLinksConfig;
    }
  | {
      ok: false;
      status: 400 | 403;
      error:
        | 'owner_superadmin_required'
        | 'invalid_discord_url'
        | 'invalid_zalo_url'
        | 'url_too_long';
    };

export function defaultCommunityLinksConfig(): CommunityLinksConfig {
  return {
    discordEnabled: false,
    discordUrl: '',
    zaloEnabled: false,
    zaloUrl: '',
  };
}

function parseSafeHttpsUrl(raw: unknown): { ok: true; url: URL } | { ok: false; reason: 'too_long' | 'invalid' } {
  if (typeof raw !== 'string') return { ok: false, reason: 'invalid' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: 'invalid' };
  if (trimmed.length > MAX_COMMUNITY_URL_LENGTH) return { ok: false, reason: 'too_long' };
  if (/[\s<>'"`]/.test(trimmed)) return { ok: false, reason: 'invalid' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, url: parsed };
}

export function validateDiscordCommunityUrl(raw: unknown): { ok: true; normalized: string } | { ok: false; reason: 'too_long' | 'invalid' } {
  const parsedRes = parseSafeHttpsUrl(raw);
  if (!parsedRes.ok) return parsedRes;
  const { url } = parsedRes;
  const host = url.hostname.toLowerCase();

  if (host === 'discord.gg') {
    const seg = url.pathname.replace(/^\/+|\/+$/g, '');
    if (!seg || !INVITE_SEGMENT_RE.test(seg) || url.search || url.hash) {
      return { ok: false, reason: 'invalid' };
    }
    return { ok: true, normalized: `https://discord.gg/${seg}` };
  }

  if (host === 'discord.com') {
    const match = /^\/invite\/([A-Za-z0-9._-]+)\/?$/.exec(url.pathname);
    if (!match || url.search || url.hash) {
      return { ok: false, reason: 'invalid' };
    }
    return { ok: true, normalized: `https://discord.com/invite/${match[1]}` };
  }

  return { ok: false, reason: 'invalid' };
}

export function validateZaloCommunityUrl(raw: unknown): { ok: true; normalized: string } | { ok: false; reason: 'too_long' | 'invalid' } {
  const parsedRes = parseSafeHttpsUrl(raw);
  if (!parsedRes.ok) return parsedRes;
  const { url } = parsedRes;
  const host = url.hostname.toLowerCase();

  if (host !== 'zalo.me') {
    return { ok: false, reason: 'invalid' };
  }
  const segs = url.pathname.replace(/^\/+|\/+$/g, '').split('/');
  if (
    segs.length === 0 ||
    segs.length > 2 ||
    segs.some((s) => !s || s === '.' || s === '..' || !INVITE_SEGMENT_RE.test(s)) ||
    url.search ||
    url.hash
  ) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, normalized: `https://zalo.me/${segs.join('/')}` };
}

export function updateCommunityLinksConfig(params: {
  actorRole: CommunityLinksActorRole;
  isOwnerTrustedDevice: boolean;
  next: Partial<CommunityLinksConfig>;
  current?: CommunityLinksConfig;
}): CommunityLinksUpdateResult {
  if (params.actorRole !== 'owner_superadmin' || !params.isOwnerTrustedDevice) {
    return { ok: false, status: 403, error: 'owner_superadmin_required' };
  }

  const base = params.current ?? defaultCommunityLinksConfig();
  const discordEnabled = typeof params.next.discordEnabled === 'boolean' ? params.next.discordEnabled : base.discordEnabled;
  const zaloEnabled = typeof params.next.zaloEnabled === 'boolean' ? params.next.zaloEnabled : base.zaloEnabled;
  const rawDiscord = typeof params.next.discordUrl === 'string' ? params.next.discordUrl.trim() : base.discordUrl;
  const rawZalo = typeof params.next.zaloUrl === 'string' ? params.next.zaloUrl.trim() : base.zaloUrl;

  let normalizedDiscord = '';
  if (discordEnabled || rawDiscord.length > 0) {
    const res = validateDiscordCommunityUrl(rawDiscord);
    if (!res.ok) {
      return {
        ok: false,
        status: 400,
        error: res.reason === 'too_long' ? 'url_too_long' : 'invalid_discord_url',
      };
    }
    normalizedDiscord = res.normalized;
  }

  let normalizedZalo = '';
  if (zaloEnabled || rawZalo.length > 0) {
    const res = validateZaloCommunityUrl(rawZalo);
    if (!res.ok) {
      return {
        ok: false,
        status: 400,
        error: res.reason === 'too_long' ? 'url_too_long' : 'invalid_zalo_url',
      };
    }
    normalizedZalo = res.normalized;
  }

  return {
    ok: true,
    config: {
      discordEnabled,
      discordUrl: normalizedDiscord,
      zaloEnabled,
      zaloUrl: normalizedZalo,
    },
  };
}

/** Public read-only payload returning ONLY enabled and strictly validated links. */
export function buildPublicCommunityLinksPayload(config: CommunityLinksConfig): PublicCommunityLinksPayload {
  const payload: PublicCommunityLinksPayload = {};
  if (config.discordEnabled) {
    const d = validateDiscordCommunityUrl(config.discordUrl);
    if (d.ok) payload.discordUrl = d.normalized;
  }
  if (config.zaloEnabled) {
    const z = validateZaloCommunityUrl(config.zaloUrl);
    if (z.ok) payload.zaloUrl = z.normalized;
  }
  return payload;
}

export function communityLinksHttpResponse(config: CommunityLinksConfig): Response {
  return new Response(JSON.stringify(buildPublicCommunityLinksPayload(config)), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** Additive field helper for /api/latest responses. */
export function attachCommunityLinksToLatest<T extends Record<string, unknown>>(
  latestPayload: T,
  config: CommunityLinksConfig,
): T & { communityLinks: PublicCommunityLinksPayload } {
  return {
    ...latestPayload,
    communityLinks: buildPublicCommunityLinksPayload(config),
  };
}

export const COMMUNITY_LINKS_BLOB_KEY = 'config/community-links';

export interface CommunityLinksStoreLike {
  get(key: string, opts: { type: 'json' }): Promise<unknown>;
}

/** Handles GET /api/community-links with public caching and safe defaults. */
export async function handleCommunityLinksRequest(
  req: Request,
  store: CommunityLinksStoreLike,
): Promise<Response> {
  if (req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'method-not-allowed' }), {
      status: 405,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Allow: 'GET',
      },
    });
  }

  const stored = (await store.get(COMMUNITY_LINKS_BLOB_KEY, { type: 'json' })) as Partial<CommunityLinksConfig> | null;
  const defaults = defaultCommunityLinksConfig();
  const effective: CommunityLinksConfig = {
    discordEnabled: typeof stored?.discordEnabled === 'boolean' ? stored.discordEnabled : defaults.discordEnabled,
    discordUrl: typeof stored?.discordUrl === 'string' ? stored.discordUrl : defaults.discordUrl,
    zaloEnabled: typeof stored?.zaloEnabled === 'boolean' ? stored.zaloEnabled : defaults.zaloEnabled,
    zaloUrl: typeof stored?.zaloUrl === 'string' ? stored.zaloUrl : defaults.zaloUrl,
  };
  return communityLinksHttpResponse(effective);
}
