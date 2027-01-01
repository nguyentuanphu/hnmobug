// HUB-110-07: Shared Settings Library catalog, strict 42-key validation, and diff preview endpoints.
import { CDN_HEADERS } from '../lib/cdn.mts';
import { isKillSwitchActive, readFeaturePolicy } from '../lib/features.mts';
import { authenticRequest, clientIp, hub, ipHash, json } from '../lib/hub.mts';
import { signPresetListEnvelope } from '../lib/n67-studio-pages.mts';
import {
  listPresets,
  PRESET_PREFIX,
  previewPresetImport,
  savePreset,
  type PresetValue,
  type SharedPresetManifestV1,
} from '../lib/presets.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { cleanMachine } from '../lib/report.mts';

export default async (req: Request, context: { ip?: string } = {}) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const now = new Date();
  const ip = clientIp(req, context);
  const ipKey = ipHash(ip || 'unknown');

  if (path === '/api/presets' && req.method === 'GET') {
    const privPem = process.env.STUDIO_SIGNER_PRIVATE_KEY_PEM;
    const keyId = process.env.STUDIO_SIGNER_KEY_ID;
    if (!privPem || !keyId) {
      return json({ error: 'presets_signer_unconfigured' }, 503, { 'Cache-Control': 'no-store' });
    }
    const presets = await listPresets(store);
    const signedEnvelope = signPresetListEnvelope({
      presets: presets as unknown as readonly Record<string, unknown>[],
      privateKeyPem: privPem,
      keyId,
      nowUtc: now,
    });
    return json({ presets, signedEnvelope }, 200, CDN_HEADERS('presets'));
  }

  if (path.startsWith('/api/presets/') && req.method === 'GET') {
    const slug = path.slice('/api/presets/'.length).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{2,46}[a-z0-9]$/.test(slug)) return json({ error: 'not-found' }, 404);
    const preset = (await store.get(`${PRESET_PREFIX}${slug}`, { type: 'json' })) as SharedPresetManifestV1 | null;
    if (!preset) return json({ error: 'not-found' }, 404);
    return json(preset, 200, CDN_HEADERS('presets'));
  }

  if (path === '/api/presets/preview' && req.method === 'POST') {
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(await req.text()) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }
    const manifest = body.manifest as SharedPresetManifestV1 | undefined;
    const currentSettings = (body.currentSettings ?? {}) as Record<string, PresetValue>;
    if (!manifest || typeof manifest !== 'object') return json({ error: 'invalid-manifest' }, 400);
    return json(previewPresetImport(manifest, currentSettings));
  }

  if (path === '/api/presets' && req.method === 'POST') {
    const raw = await req.text();
    if (raw.length > 32_768) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }

    const machine = cleanMachine(body.machine);
    if (!machine) return json({ error: 'machine' }, 400);
    const legacy = cleanMachine(body.legacyMachine);
    const authReq = await authenticRequest(store, body, machine, legacy);
    if (!authReq) return json({ error: 'unknown-request' }, 404);

    const policy = await readFeaturePolicy(store).catch(() => null);
    if (policy && isKillSwitchActive(policy, 'hub-brain:preset-library')) {
      return json({ error: 'presets_disabled' }, 403);
    }

    const ipLim = await consumeRateLimit(store, `presets-1h/ip-${ipKey}`, 10, 3600_000, now);
    if (!ipLim.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(ipLim.retryAfterSeconds) });

    const saved = await savePreset(store, body.manifest, machine);
    if (!saved.ok) return json({ error: saved.error }, saved.status);
    return json({ ok: true, preset: saved.manifest });
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/api/presets', '/api/presets/*'] };
