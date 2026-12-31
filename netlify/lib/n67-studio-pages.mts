// N67 (DRAFT, nothing live): Connects the 5 previously test-only 1.1.0 Hub UI modules
// to real routes behind fail-closed owner switches (all DEFAULT OFF):
//   - /studio/map      (map-studio:enabled)
//   - /studio/brand    (hub-brain:cloud-brand-studio)
//   - /studio/presets  (hub-brain:preset-library, Ed25519 signed via studio-signer.mts)
//   - /studio/custom   (any of the 5 custom:* switches)
//   - /whats-new-110   (site:whats-new-110)

import { sign as edSign, verify as edVerify } from 'node:crypto';
import {
  renderCloudBrandStudioUi,
  type HbxLocale,
} from './hub-brain-expansion-ui.mts';
import {
  DEFAULT_HUB_MAP_STUDIO_UI_STATE,
  renderHubMapStudioAndCustomModulesUi,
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
import { PRESET_PACK_DOMAIN } from './studio-signer.mts';

export const N67_OWNER_SWITCH_REGISTRY_KEY = 'config/owner-switch-registry-v1';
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
}

export interface SignedPresetListEnvelope {
  domain: 'HNMO-PRESET-PACK-V1';
  keyId: string;
  issuedAtUtc: string;
  expiresAtUtc: string;
  payload: { presets: readonly Record<string, unknown>[] };
  signatureBase64Url: string;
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
  const payload = { presets: params.presets };
  const bytes = Buffer.concat([
    Buffer.from(PRESET_PACK_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(payload), 'utf8'),
  ]);
  const signatureBase64Url = edSign(null, bytes, params.privateKeyPem).toString('base64url');
  return {
    domain: 'HNMO-PRESET-PACK-V1',
    keyId: params.keyId,
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: new Date(now.getTime() + ttl * 1000).toISOString(),
    payload,
    signatureBase64Url,
  };
}

export function verifyPresetListEnvelope(
  envelope: SignedPresetListEnvelope,
  publicKeyPem: string,
  nowUtc = new Date(),
): boolean {
  if (!envelope || envelope.domain !== 'HNMO-PRESET-PACK-V1' || !envelope.signatureBase64Url || !envelope.payload) {
    return false;
  }
  const expiresMs = Date.parse(envelope.expiresAtUtc);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowUtc.getTime()) {
    return false;
  }
  const bytes = Buffer.concat([
    Buffer.from(PRESET_PACK_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(envelope.payload), 'utf8'),
  ]);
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

export async function handleStudioPagesRequest(
  req: Request,
  store: N67StoreLike,
): Promise<Response> {
  if (req.method !== 'GET') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET' } });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const locale = url.searchParams.get('lang') === 'vi' ? 'vi' : 'en';
  const hostId = (url.searchParams.get('hostId') ?? '').trim().toLowerCase();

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

  if (path === '/studio/map') {
    if (!isSwitchOn(switchState, 'map-studio:enabled', hostId)) {
      return disabledPage('Map Studio', 'Map Studio');
    }
    return htmlResponse(
      wrapHtml(
        'Map Studio',
        path,
        locale,
        renderHubMapStudioAndCustomModulesUi(DEFAULT_HUB_MAP_STUDIO_UI_STATE, locale as MapStudioLocale),
      ),
    );
  }

  if (path === '/studio/custom') {
    const anyCustomOn = CUSTOM_MODULE_SWITCH_KEYS.some((k) => isSwitchOn(switchState, k, hostId));
    if (!anyCustomOn) {
      return disabledPage('Custom Modules', '5 Module Tùy chỉnh');
    }
    return htmlResponse(
      wrapHtml(
        locale === 'vi' ? '5 Module Tùy chỉnh' : 'Custom Modules',
        path,
        locale,
        renderHubMapStudioAndCustomModulesUi(DEFAULT_HUB_MAP_STUDIO_UI_STATE, locale as MapStudioLocale),
      ),
    );
  }

  if (path === '/studio/brand') {
    if (!isSwitchOn(switchState, 'hub-brain:cloud-brand-studio', hostId)) {
      return disabledPage('Brand Studio', 'Brand Studio');
    }
    return htmlResponse(
      wrapHtml(
        'Brand Studio',
        path,
        locale,
        renderCloudBrandStudioUi(
          {
            serverName: 'HNMO Server',
            logoUrl: '',
            accentColorHex: '#38bdf8',
            bannerUrl: '',
            footerText: '',
            whiteLabelEnabled: false,
          },
          locale as HbxLocale,
        ),
      ),
    );
  }

  if (path === '/studio/presets') {
    if (!isSwitchOn(switchState, 'hub-brain:preset-library', hostId)) {
      return disabledPage('Preset Library', 'Thư viện Preset');
    }
    const heading = locale === 'vi' ? 'Thư viện Preset Hub (Đã ký Ed25519)' : 'Hub Preset Library (Ed25519 Signed)';
    const desc =
      locale === 'vi'
        ? 'Các preset được ký bằng studio-signer.mts (HNMO-PRESET-PACK-V1) và máy chủ kiểm tra chữ ký trước khi mở xem trước.'
        : 'Presets are signed via studio-signer.mts (HNMO-PRESET-PACK-V1) and verified by the server before preview opens.';
    return htmlResponse(
      wrapHtml(
        heading,
        path,
        locale,
        `<section id="n67-presets-library"><h1>${heading}</h1><p>${desc}</p><p><a href="/api/presets">/api/presets</a></p></section>`,
      ),
    );
  }

  if (path === '/whats-new-110') {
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

  return new Response('Not Found', { status: 404 });
}
