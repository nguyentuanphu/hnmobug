// N67 (DRAFT, nothing live): Connects the 5 previously test-only 1.1.0 Hub UI modules
// to real GET/POST routes behind fail-closed owner switches (all DEFAULT OFF):
//   - /studio/map      (map-studio:enabled, session-authenticated host, AF signMapOverridePack)
//   - /studio/brand    (hub-brain:cloud-brand-studio, session-authenticated host, persisted state)
//   - /studio/presets  (hub-brain:preset-library, Ed25519 signed envelope covering ALL fields)
//   - /studio/custom   (any of the 5 custom:* switches, session-authenticated host, AF signCustomModulePack)
//   - /whats-new-110   (site:whats-new-110, public read-only page)

import { createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';
import type { Store } from '@netlify/blobs';
import { readAuthenticatedAccount, type AuthenticatedAccount } from './accounts.mts';
import { ownServers, type OwnServer } from './host-links.mts';
import {
  renderCloudBrandStudioUi,
  type CloudBrandStudioUiState,
  type HbxLocale,
} from './hub-brain-expansion-ui.mts';
import {
  DEFAULT_HUB_MAP_STUDIO_UI_STATE,
  renderHubMapStudioAndCustomModulesUi,
  type HubMapStudioUiState,
  type MapStudioLocale,
} from './hub-map-studio-ui.mts';
import {
  defaultOwnerSwitchRegistryState,
  isOwnerSwitchEnabledForHost,
  type OwnerSwitchRegistryState,
} from './owner-switch-registry.mts';
import {
  DEFAULT_RELEASE_110_WHATS_NEW_CONFIG,
  renderRelease110WhatsNewSection,
  type WhatsNewLocale,
} from './release-110-whats-new-ui.mts';
import {
  PRESET_PACK_DOMAIN,
  signCustomModulePack,
  signMapOverridePack,
  STUDIO_PACK_STORAGE_PREFIX,
  type CustomPackInput,
  type MapOverrideInput,
} from './studio-signer.mts';

export const N67_OWNER_SWITCH_REGISTRY_KEY = 'config/owner-switch-registry-v1';
export const N67_BRAND_STORAGE_PREFIX = 'studio-brand/';
export const WHATS_NEW_110_SWITCH_KEY = 'site:whats-new-110';

export const CUSTOM_MODULE_SWITCH_KEYS = [
  'custom:titles-and-crest-glow',
  'custom:shader-tint-reskin',
  'custom:monster-invasion-builder',
  'custom:map-weather-festival',
  'custom:rank-badge-and-rings',
] as const;

export interface N67StoreLike {
  get(key: string, opts: { type: 'json' }): Promise<unknown>;
  setJSON?(key: string, value: unknown): Promise<unknown>;
}

export interface N67HandlerDeps {
  readAuth?: (req: Request, store: N67StoreLike) => Promise<AuthenticatedAccount | null>;
  getOwnServers?: (store: N67StoreLike, accountId: string) => Promise<OwnServer[]>;
  getReferralTier?: (store: N67StoreLike, accountId: string) => Promise<{ referralTier: number; qualifiedHostsCount: number }>;
  signerPrivateKeyPem?: string;
  signerPublicKeyPem?: string;
  signerKeyId?: string;
  nowUtc?: Date;
}

export interface SignedPresetListEnvelope {
  domain: 'HNMO-PRESET-PACK-V1';
  keyId: string;
  issuedAtUtc: string;
  expiresAtUtc: string;
  payload: { presets: readonly Record<string, unknown>[] };
  signatureBase64Url: string;
}

function canonicalPresetEnvelopeBytes(params: {
  domain: 'HNMO-PRESET-PACK-V1';
  keyId: string;
  issuedAtUtc: string;
  expiresAtUtc: string;
  payload: { presets: readonly Record<string, unknown>[] };
}): Buffer {
  // Sign EVERY envelope field (domain, keyId, issuedAtUtc, expiresAtUtc, payload) so an old list
  // cannot be re-stamped with a new expiry, issue time, or keyId.
  const canonical = JSON.stringify({
    domain: params.domain,
    keyId: params.keyId,
    issuedAtUtc: params.issuedAtUtc,
    expiresAtUtc: params.expiresAtUtc,
    payload: params.payload,
  });
  return Buffer.concat([
    Buffer.from(PRESET_PACK_DOMAIN, 'utf8'),
    Buffer.from(canonical, 'utf8'),
  ]);
}

/** Reuses AF's Ed25519 domain-separated signing convention from studio-signer.mts. */
export function signPresetListEnvelope(params: {
  presets: readonly Record<string, unknown>[];
  privateKeyPem: string;
  keyId: string;
  nowUtc?: Date;
  ttlSeconds?: number;
}): SignedPresetListEnvelope {
  const now = params.nowUtc ?? new Date();
  const ttl = Math.max(60, Math.min(86_400 * 14, params.ttlSeconds ?? 3600));
  const issuedAtUtc = now.toISOString();
  const expiresAtUtc = new Date(now.getTime() + ttl * 1000).toISOString();
  const payload = { presets: params.presets };
  const bytes = canonicalPresetEnvelopeBytes({
    domain: 'HNMO-PRESET-PACK-V1',
    keyId: params.keyId,
    issuedAtUtc,
    expiresAtUtc,
    payload,
  });
  const signatureBase64Url = edSign(null, bytes, params.privateKeyPem).toString('base64url');
  return {
    domain: 'HNMO-PRESET-PACK-V1',
    keyId: params.keyId,
    issuedAtUtc,
    expiresAtUtc,
    payload,
    signatureBase64Url,
  };
}

export function verifyPresetListEnvelope(
  envelope: SignedPresetListEnvelope,
  publicKeyPem: string,
  nowUtc = new Date(),
): boolean {
  if (
    !envelope ||
    envelope.domain !== 'HNMO-PRESET-PACK-V1' ||
    !envelope.keyId ||
    !envelope.issuedAtUtc ||
    !envelope.expiresAtUtc ||
    !envelope.signatureBase64Url ||
    !envelope.payload
  ) {
    return false;
  }
  const issuedMs = Date.parse(envelope.issuedAtUtc);
  const expiresMs = Date.parse(envelope.expiresAtUtc);
  const maxClockSkewMs = 5 * 60_000;
  if (
    !Number.isFinite(issuedMs) ||
    !Number.isFinite(expiresMs) ||
    expiresMs <= nowUtc.getTime() ||
    issuedMs > expiresMs ||
    issuedMs > nowUtc.getTime() + maxClockSkewMs
  ) {
    return false;
  }
  const bytes = canonicalPresetEnvelopeBytes({
    domain: envelope.domain,
    keyId: envelope.keyId,
    issuedAtUtc: envelope.issuedAtUtc,
    expiresAtUtc: envelope.expiresAtUtc,
    payload: envelope.payload,
  });
  try {
    return edVerify(null, bytes, publicKeyPem, Buffer.from(envelope.signatureBase64Url, 'base64url'));
  } catch {
    return false;
  }
}

function renderNavBar(activePath: string, locale: 'en' | 'vi'): string {
  const links: readonly [string, string, string][] = [
    ['/studio/map', 'Map Studio', 'Map Studio'],
    ['/studio/brand', 'Brand Studio', 'Brand Studio'],
    ['/studio/presets', 'Preset Library', 'Thư viện Preset'],
    ['/studio/custom', 'Custom Modules', '5 Module Tùy chỉnh'],
    ['/whats-new-110', "What's New 1.1.0", 'Có gì mới 1.1.0'],
  ];
  const items = links
    .map(([href, en, vi]) => {
      const label = locale === 'vi' ? vi : en;
      const active = activePath === href ? ' aria-current="page" style="font-weight:700;"' : '';
      return `<a href="${href}?lang=${locale}"${active}>${label}</a>`;
    })
    .join(' · ');
  return `<nav id="n67-studio-nav" style="padding:12px 16px;border-bottom:1px solid #334155;">${items} · <a href="/">hnmo.au</a></nav>`;
}

function wrapHtml(title: string, activePath: string, locale: 'en' | 'vi', body: string): string {
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — HNMO</title></head><body style="margin:0;background:#0f172a;color:#e2e8f0;font-family:system-ui,sans-serif;">${renderNavBar(activePath, locale)}<main style="max-width:1100px;margin:0 auto;padding:16px;">${body}</main></body></html>`;
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function isSwitchOn(
  state: OwnerSwitchRegistryState,
  key: string,
  hostId?: string,
): boolean {
  if (key === WHATS_NEW_110_SWITCH_KEY) {
    return state.switches[WHATS_NEW_110_SWITCH_KEY] === true;
  }
  return isOwnerSwitchEnabledForHost(state, key, hostId ?? '');
}

async function resolveSessionHost(
  req: Request,
  store: N67StoreLike,
  requestedHostId: string,
  deps: N67HandlerDeps,
): Promise<{ ok: true; hostId: string; accountId: string } | { ok: false; response: Response }> {
  const authFn = deps.readAuth ?? ((r, s) => readAuthenticatedAccount(r, s as Store));
  const ownFn = deps.getOwnServers ?? ((s, id) => ownServers(s as Store, id));

  const auth = await authFn(req, store);
  if (!auth) {
    return { ok: false, response: jsonResponse({ error: 'unauthenticated' }, 401) };
  }

  const servers = await ownFn(store, auth.account.id);
  if (servers.length === 0) {
    return { ok: false, response: jsonResponse({ error: 'no_linked_host' }, 403) };
  }

  if (requestedHostId) {
    const match = servers.find((s) => s.machine.toLowerCase() === requestedHostId);
    if (!match) {
      return { ok: false, response: jsonResponse({ error: 'forbidden_host_mismatch' }, 403) };
    }
    return { ok: true, hostId: match.machine.toLowerCase(), accountId: auth.account.id };
  }

  return { ok: true, hostId: servers[0].machine.toLowerCase(), accountId: auth.account.id };
}

function sanitizeHttpsUrl(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  try {
    const parsed = new URL(text);
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

export async function handleStudioPagesRequest(
  req: Request,
  store: N67StoreLike,
  deps: N67HandlerDeps = {},
): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, POST' } });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const locale = url.searchParams.get('lang') === 'vi' ? 'vi' : 'en';
  const requestedHostId = (url.searchParams.get('hostId') ?? '').trim().toLowerCase();
  const now = deps.nowUtc ?? new Date();

  const rawState = (await store.get(N67_OWNER_SWITCH_REGISTRY_KEY, { type: 'json' })) as OwnerSwitchRegistryState | null;
  const switchState = rawState ?? defaultOwnerSwitchRegistryState();

  const disabledPage = (en: string, vi: string) =>
    htmlResponse(
      wrapHtml(
        locale === 'vi' ? vi : en,
        path,
        locale,
        `<section id="n67-feature-off"><h1>${locale === 'vi' ? vi : en}</h1><p>${locale === 'vi' ? 'Tính năng này đang tắt theo công tắc của chủ sở hữu.' : 'This feature is currently turned off by the owner switch.'}</p></section>`,
      ),
      403,
    );

  // Public read-only page (owner switch OFF by default)
  if (path === '/whats-new-110') {
    if (req.method !== 'GET') return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET' } });
    if (!isSwitchOn(switchState, WHATS_NEW_110_SWITCH_KEY)) {
      return disabledPage("What's New 1.1.0", 'Có gì mới 1.1.0');
    }
    return htmlResponse(
      wrapHtml(
        locale === 'vi' ? 'Có gì mới 1.1.0' : "What's New 1.1.0",
        path,
        locale,
        renderRelease110WhatsNewSection(DEFAULT_RELEASE_110_WHATS_NEW_CONFIG, locale as WhatsNewLocale),
      ),
    );
  }

  // Preset library GET (public read-only when switch ON; POST requires session)
  if (path === '/studio/presets' && req.method === 'GET') {
    if (!isSwitchOn(switchState, 'hub-brain:preset-library')) {
      return disabledPage('Preset Library', 'Thư viện Preset');
    }
    const heading = locale === 'vi' ? 'Thư viện Preset Hub (Đã ký Ed25519)' : 'Hub Preset Library (Ed25519 Signed)';
    const desc =
      locale === 'vi'
        ? 'Các preset được ký bằng studio-signer.mts (HNMO-PRESET-PACK-V1) bao gồm đầy đủ domain, keyId, issuedAtUtc, expiresAtUtc và payload.'
        : 'Presets are signed via studio-signer.mts (HNMO-PRESET-PACK-V1) covering domain, keyId, issuedAtUtc, expiresAtUtc, and payload.';
    return htmlResponse(
      wrapHtml(
        heading,
        path,
        locale,
        `<section id="n67-presets-library"><h1>${heading}</h1><p>${desc}</p><p><a href="/api/presets">/api/presets</a></p></section>`,
      ),
    );
  }

function resolveSignerPublicKeyPem(deps: N67HandlerDeps): string | null {
  if (deps.signerPublicKeyPem) {
    return deps.signerPublicKeyPem;
  }
  if (!deps.signerPrivateKeyPem) {
    return null;
  }
  try {
    return createPublicKey(deps.signerPrivateKeyPem).export({ type: 'spki', format: 'pem' }).toString();
  } catch {
    return null;
  }
}

  // Host-authenticated routes: check SESSION FIRST (401) before checking owner switch (403)
  // so unauthenticated callers never learn which hosts have a switch enabled (AQ2 F2).
  if (path === '/studio/map') {
    const session = await resolveSessionHost(req, store, requestedHostId, deps);
    if (!session.ok) return session.response;
    if (!isSwitchOn(switchState, 'map-studio:enabled', session.hostId)) {
      return req.method === 'POST'
        ? jsonResponse({ error: 'map_studio_disabled' }, 403)
        : disabledPage('Map Studio', 'Map Studio');
    }

    const storageKey = `${STUDIO_PACK_STORAGE_PREFIX}${session.hostId}/map`;
    if (req.method === 'POST') {
      const pubPem = resolveSignerPublicKeyPem(deps);
      if (!deps.signerPrivateKeyPem || !pubPem || !store.setJSON) {
        return jsonResponse({ error: 'signer_unconfigured' }, 503);
      }
      let input: MapOverrideInput;
      try {
        input = (await req.json()) as MapOverrideInput;
      } catch {
        return jsonResponse({ error: 'invalid_json' }, 400);
      }
      const signed = signMapOverridePack({
        input: { ...input, hostId: session.hostId },
        privateKeyPem: deps.signerPrivateKeyPem,
        publicKeyPem: pubPem,
        now,
      });
      if (!signed.ok) {
        return jsonResponse({ error: signed.error }, 400);
      }
      await store.setJSON(storageKey, signed.envelope);
      return jsonResponse({ ok: true, hostId: session.hostId, bytes: signed.byteSize, envelope: signed.envelope });
    }

    const stored = (await store.get(storageKey, { type: 'json' })) as { payload?: Partial<HubMapStudioUiState> } | null;
    const uiState: HubMapStudioUiState = {
      ...DEFAULT_HUB_MAP_STUDIO_UI_STATE,
      ...(stored?.payload ?? {}),
    };
    return htmlResponse(
      wrapHtml(
        'Map Studio',
        path,
        locale,
        renderHubMapStudioAndCustomModulesUi(uiState, locale as MapStudioLocale),
      ),
    );
  }

  if (path === '/studio/custom') {
    const session = await resolveSessionHost(req, store, requestedHostId, deps);
    if (!session.ok) return session.response;
    const anyCustomOn = CUSTOM_MODULE_SWITCH_KEYS.some((k) => isSwitchOn(switchState, k, session.hostId));
    if (!anyCustomOn) {
      return req.method === 'POST'
        ? jsonResponse({ error: 'custom_modules_disabled' }, 403)
        : disabledPage('Custom Modules', '5 Module Tùy chỉnh');
    }

    const storageKey = `${STUDIO_PACK_STORAGE_PREFIX}${session.hostId}/custom`;
    if (req.method === 'POST') {
      const pubPem = resolveSignerPublicKeyPem(deps);
      if (!deps.signerPrivateKeyPem || !pubPem || !store.setJSON) {
        return jsonResponse({ error: 'signer_unconfigured' }, 503);
      }
      let input: CustomPackInput;
      try {
        input = (await req.json()) as CustomPackInput;
      } catch {
        return jsonResponse({ error: 'invalid_json' }, 400);
      }
      const signed = signCustomModulePack({
        input: { ...input, hostId: session.hostId },
        privateKeyPem: deps.signerPrivateKeyPem,
        publicKeyPem: pubPem,
        now,
      });
      if (!signed.ok) {
        return jsonResponse({ error: signed.error }, 400);
      }
      await store.setJSON(storageKey, signed.envelope);
      return jsonResponse({ ok: true, hostId: session.hostId, totalBytes: signed.totalBytes, envelope: signed.envelope });
    }

    const stored = (await store.get(storageKey, { type: 'json' })) as { payload?: Partial<HubMapStudioUiState> } | null;
    const uiState: HubMapStudioUiState = {
      ...DEFAULT_HUB_MAP_STUDIO_UI_STATE,
      ...(stored?.payload ?? {}),
    };
    return htmlResponse(
      wrapHtml(
        locale === 'vi' ? '5 Module Tùy chỉnh' : 'Custom Modules',
        path,
        locale,
        renderHubMapStudioAndCustomModulesUi(uiState, locale as MapStudioLocale),
      ),
    );
  }

  if (path === '/studio/brand') {
    const session = await resolveSessionHost(req, store, requestedHostId, deps);
    if (!session.ok) return session.response;
    if (!isSwitchOn(switchState, 'hub-brain:cloud-brand-studio', session.hostId)) {
      return req.method === 'POST'
        ? jsonResponse({ error: 'brand_studio_disabled' }, 403)
        : disabledPage('Brand Studio', 'Brand Studio');
    }

    const storageKey = `${N67_BRAND_STORAGE_PREFIX}${session.hostId}`;
    if (req.method === 'POST') {
      if (!store.setJSON) {
        return jsonResponse({ error: 'store_readonly' }, 503);
      }
      let raw: Record<string, unknown>;
      try {
        raw = (await req.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: 'invalid_json' }, 400);
      }
      const next = {
        serverName: String(raw.serverName ?? 'HNMO Server').trim().slice(0, 60) || 'HNMO Server',
        logoUrl: sanitizeHttpsUrl(raw.logoUrl),
        accentColorHex: /^#[0-9a-fA-F]{6}$/.test(String(raw.accentColorHex ?? '')) ? String(raw.accentColorHex) : '#38bdf8',
        bannerUrl: sanitizeHttpsUrl(raw.bannerUrl),
        footerText: String(raw.footerText ?? '').trim().slice(0, 200),
      };
      await store.setJSON(storageKey, next);
      return jsonResponse({ ok: true, hostId: session.hostId, brand: next });
    }

    const stored = (await store.get(storageKey, { type: 'json' })) as {
      serverName?: string;
      logoUrl?: string;
      accentColorHex?: string;
      bannerUrl?: string;
      footerText?: string;
    } | null;
    const tierInfo = deps.getReferralTier
      ? await deps.getReferralTier(store, session.accountId)
      : { referralTier: 0, qualifiedHostsCount: 0 };
    const brandName = (stored?.serverName ?? 'HNMO Server').replace(/[&<>"]/g, (ch) =>
      ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : '&quot;');
    const brandState: CloudBrandStudioUiState = {
      enabled: true,
      googleAuthenticated: true,
      referralTier: tierInfo.referralTier,
      qualifiedHostsCount: tierInfo.qualifiedHostsCount,
      activeBrandName: stored?.serverName ?? 'HNMO Server',
    };
    const summaryHtml = `<div id="n67-brand-saved" data-host="${session.hostId}"><strong>${brandName}</strong></div>`;
    return htmlResponse(
      wrapHtml(
        'Brand Studio',
        path,
        locale,
        `${renderCloudBrandStudioUi(brandState, locale as HbxLocale)}${summaryHtml}`,
      ),
    );
  }

  return new Response('Not Found', { status: 404 });
}
