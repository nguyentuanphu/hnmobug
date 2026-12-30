// HBX-AF-02 (Part 1): Cloud Brand Studio Media Validator, EXIF Stripper & Ed25519 Signer (HNMO-BRAND-PACK-V1).
// Strictly validates magic bytes (png, webp, ico only — rejects SVG scripts, HTML, polyglots),
// strips EXIF/metadata chunks, caps total pack <= 2 MB, enforces download.hnmo.au origin & 0 GitHub links.

import { createHash, randomBytes, sign as edSign, verify as edVerify } from 'node:crypto';
import { keyIdOf } from './keys.mts';

export const BRAND_PACK_DOMAIN = 'HNMO-BRAND-PACK-V1\n';
export const MAX_BRAND_PACK_BYTES = 2 * 1024 * 1024;
export const BRAND_CDN_ORIGIN = 'https://download.hnmo.au';

const HEX16_RE = /^[0-9a-f]{16}$/;
const FORBIDDEN_CODE_HOST_RE = /(?:github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org)/i;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICO_MAGIC = Buffer.from([0x00, 0x00, 0x01, 0x00]);

export type BrandImageFormat = 'png' | 'webp' | 'ico';

export interface BrandMediaInput {
  slot: 'logo' | 'icon' | 'background';
  bytes: Uint8Array;
  width: number;
  height: number;
  url: string;
}

export interface SignedBrandAsset {
  slot: 'logo' | 'icon' | 'background';
  url: string;
  sha256: string;
  bytes: number;
}

export interface BrandPackPayload {
  featureSwitch: 'hub-brain:cloud-brand-studio';
  hostId: string;
  tier: string;
  revision: number;
  issuedAtUtc: string;
  expiresAtUtc: string;
  nonce: string;
  serverName: string;
  tagline: { en: string; vi: string };
  assets: SignedBrandAsset[];
}

export interface SignedBrandPackEnvelope {
  schemaVersion: 1;
  domain: 'HNMO-BRAND-PACK-V1';
  kid: string;
  signatureBase64Url: string;
  payload: BrandPackPayload;
}

const SLOT_DIM_LIMITS = {
  logo: { maxW: 512, maxH: 512 },
  icon: { maxW: 256, maxH: 256 },
  background: { maxW: 1920, maxH: 1080 },
} as const;

export function detectAllowedImageFormat(raw: Uint8Array): BrandImageFormat | null {
  if (raw.length < 12) return null;
  const buf = Buffer.from(raw);

  // Reject SVG / HTML / script polyglots
  const headText = buf.subarray(0, Math.min(256, buf.length)).toString('utf8').toLowerCase();
  if (headText.includes('<svg') || headText.includes('<html') || headText.includes('<script')) {
    return null;
  }

  if (buf.subarray(0, 8).equals(PNG_MAGIC)) return 'png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'webp';
  }
  if (buf.subarray(0, 4).equals(ICO_MAGIC)) return 'ico';
  return null;
}

/** Strips non-essential metadata chunks (e.g., PNG eXIf/tEXt/iTXt/zTXt; WebP EXIF/XMP). */
export function stripImageMetadata(raw: Uint8Array, format: BrandImageFormat): Buffer {
  const buf = Buffer.from(raw);
  if (format === 'png') {
    const out: Buffer[] = [buf.subarray(0, 8)];
    let offset = 8;
    while (offset + 12 <= buf.length) {
      const len = buf.readUInt32BE(offset);
      const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
      const totalChunk = 12 + len;
      if (offset + totalChunk > buf.length) break;
      if (type !== 'eXIf' && type !== 'tEXt' && type !== 'iTXt' && type !== 'zTXt') {
        out.push(buf.subarray(offset, offset + totalChunk));
      }
      offset += totalChunk;
      if (type === 'IEND') break;
    }
    return Buffer.concat(out);
  }

  if (format === 'webp' && buf.length >= 12) {
    const chunks: Buffer[] = [];
    let offset = 12;
    while (offset + 8 <= buf.length) {
      const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
      const size = buf.readUInt32LE(offset + 4);
      const paddedSize = size + (size % 2);
      const total = 8 + paddedSize;
      if (offset + total > buf.length) break;
      if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
        chunks.push(buf.subarray(offset, offset + total));
      }
      offset += total;
    }
    const body = Buffer.concat(chunks);
    const header = Buffer.alloc(12);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(4 + body.length, 4);
    header.write('WEBP', 8, 'ascii');
    return Buffer.concat([header, body]);
  }

  return buf;
}

export function signBrandPack(params: {
  hostId: string;
  tier: string;
  revision: number;
  expiresAtUtc: string;
  serverName: string;
  tagline: { en: string; vi: string };
  media: BrandMediaInput[];
  privateKeyPem: string;
  publicKeyPem: string;
  now?: Date;
}): { ok: true; envelope: SignedBrandPackEnvelope; totalBytes: number } | { ok: false; error: string } {
  const hostId = params.hostId.trim().toLowerCase();
  if (!HEX16_RE.test(hostId)) return { ok: false, error: 'invalid_host_id' };

  const serverName = params.serverName.trim();
  if (!serverName || serverName.length > 40 || FORBIDDEN_CODE_HOST_RE.test(serverName)) {
    return { ok: false, error: 'invalid_server_name' };
  }
  if (FORBIDDEN_CODE_HOST_RE.test(params.tagline.en) || FORBIDDEN_CODE_HOST_RE.test(params.tagline.vi)) {
    return { ok: false, error: 'forbidden_code_host_text' };
  }

  let totalBytes = 0;
  const signedAssets: SignedBrandAsset[] = [];

  for (const item of params.media) {
    const format = detectAllowedImageFormat(item.bytes);
    if (!format) return { ok: false, error: 'invalid_image_magic_bytes' };

    const limits = SLOT_DIM_LIMITS[item.slot];
    if (!limits || item.width <= 0 || item.height <= 0 || item.width > limits.maxW || item.height > limits.maxH) {
      return { ok: false, error: 'invalid_image_dimensions' };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(item.url);
    } catch {
      return { ok: false, error: 'invalid_brand_url' };
    }
    if (parsedUrl.origin !== BRAND_CDN_ORIGIN || !parsedUrl.pathname.startsWith(`/brand/${hostId}/`)) {
      return { ok: false, error: 'disallowed_brand_url' };
    }

    const cleanBytes = stripImageMetadata(item.bytes, format);
    totalBytes += cleanBytes.length;
    if (totalBytes > MAX_BRAND_PACK_BYTES) {
      return { ok: false, error: 'brand_pack_exceeds_2mb' };
    }

    signedAssets.push({
      slot: item.slot,
      url: parsedUrl.toString(),
      sha256: createHash('sha256').update(cleanBytes).digest('hex'),
      bytes: cleanBytes.length,
    });
  }

  const now = params.now ?? new Date();
  const payload: BrandPackPayload = {
    featureSwitch: 'hub-brain:cloud-brand-studio',
    hostId,
    tier: params.tier,
    revision: params.revision,
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: params.expiresAtUtc,
    nonce: `b_${randomBytes(8).toString('hex')}`,
    serverName,
    tagline: params.tagline,
    assets: signedAssets,
  };

  const kid = keyIdOf(params.publicKeyPem);
  const signingBytes = Buffer.concat([
    Buffer.from(BRAND_PACK_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(payload), 'utf8'),
  ]);
  const signatureBase64Url = edSign(null, signingBytes, params.privateKeyPem).toString('base64url');

  return {
    ok: true,
    envelope: {
      schemaVersion: 1,
      domain: 'HNMO-BRAND-PACK-V1',
      kid,
      signatureBase64Url,
      payload,
    },
    totalBytes,
  };
}

export function verifyBrandPack(
  envelope: SignedBrandPackEnvelope,
  publicKeyPem: string,
): boolean {
  if (!envelope || envelope.domain !== 'HNMO-BRAND-PACK-V1' || !envelope.payload || !envelope.signatureBase64Url) {
    return false;
  }
  const bytes = Buffer.concat([
    Buffer.from(BRAND_PACK_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(envelope.payload), 'utf8'),
  ]);
  try {
    return edVerify(null, bytes, publicKeyPem, Buffer.from(envelope.signatureBase64Url, 'base64url'));
  } catch {
    return false;
  }
}
