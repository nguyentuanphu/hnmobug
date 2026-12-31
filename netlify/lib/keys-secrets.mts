// Owner-only "Keys & secrets" inventory builder (console action `GET keys-secrets`).
// Strictly returns presence, non-secret metadata (keyId / timestamps / status), rotation controls, and leak guidance:
// NEVER exposes plaintext private keys, HMAC secrets, API keys, passwords, or wrapping secrets.
import {
  listManagedKeyAuditSafe,
  listManagedKeysStatus,
  type ManagedEd25519Purpose,
  type ManagedKeyAuditEntry,
  type ManagedKeysStatusMap,
} from './hub-keys.mts';
import { readOidcMigrationStateSafe, type OidcMigrationState } from './github-oidc.mts';
import { consoleCredentials, licenceKey, type Store } from './hub.mts';
import { ownerSettings } from './owner-auth.mts';
import { publicReleaseKey, releaseKey } from './release-sign.mts';
import { stripeSettings, payosSettings } from './shop.mts';
import { vapidConfig } from './push.mts';
import { turnstileSiteKey } from './turnstile.mts';
import { hvrUpdatesUrl, updatesUrl } from './updates.mts';

export type SecretWhere = 'netlify' | 'hub-store' | 'github-hnmo' | 'github-dktx' | 'cloudflare';
export type SecretStatus = 'ok' | 'missing' | 'to-retire' | 'retired' | 'pending' | 'external';
export type SecretDateKind = 'created' | 'rotated' | 'last-used' | 'presence-only' | 'derived' | 'external';

export interface BilingualCopy {
  en: string;
  vi: string;
}

export interface SecretInventoryRow {
  id: string;
  name: string;
  where: SecretWhere;
  whereDetail?: BilingualCopy;
  purpose: BilingualCopy;
  dateKind: SecretDateKind;
  timestamp: string | null;
  status: SecretStatus;
  statusDetail?: BilingualCopy;
  keyId?: string | null;
  source?: 'env' | 'blob' | null;
  rotatePurpose?: ManagedEd25519Purpose;
  canRetire?: boolean;
  leakSteps: BilingualCopy;
}

export interface KeysAndSecretsPayload {
  generatedAt: string;
  inventory: SecretInventoryRow[];
  migration: OidcMigrationState;
  managedKeys: ManagedKeysStatusMap;
  audit: ManagedKeyAuditEntry[];
}

const minLen = (env: NodeJS.ProcessEnv, key: string, min = 1): boolean =>
  (env[key] || '').trim().length >= min;

const managedLeakEn = (envVar: string): string =>
  `Click Rotate here to generate a fresh key immediately. If ${envVar} is set in Netlify env, remove or update it too.`;

const managedLeakVi = (envVar: string): string =>
  `Bấm Đổi khoá tại đây để tạo khoá mới ngay lập tức. Nếu biến ${envVar} đang đặt trong Netlify env, xoá hoặc cập nhật nó luôn.`;

export async function buildKeysAndSecretsInventory(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<KeysAndSecretsPayload> {
  const [
    managedKeys,
    migration,
    audit,
    lic,
    rel,
    consoleCreds,
    vapidBlob,
    payosBlob,
  ] = await Promise.all([
    listManagedKeysStatus(store, env, now),
    readOidcMigrationStateSafe(store),
    listManagedKeyAuditSafe(store, 30),
    licenceKey(store),
    releaseKey(store),
    consoleCredentials(store),
    store.get('vapid/keys', { type: 'json' }).catch(() => null),
    store.get('config/payos', { type: 'json' }).catch(() => null),
  ]);

  const hasLicenceMaster = minLen(env, 'LICENCE_KEY_SECRET', 32);
  const hasHubSaltOverride = minLen(env, 'HUB_SALT', 1);
  const hasUpdateTokenSecret = minLen(env, 'UPDATE_TOKEN_SECRET', 20);
  const hasAllAccountEnvs =
    minLen(env, 'ACCOUNT_SESSION_SECRET', 32) &&
    minLen(env, 'ACCOUNT_PII_SECRET', 32) &&
    minLen(env, 'ACCOUNT_HASH_SALT', 16);
  const hasAnyAccountEnv =
    minLen(env, 'ACCOUNT_SESSION_SECRET', 32) ||
    minLen(env, 'ACCOUNT_PII_SECRET', 32) ||
    minLen(env, 'ACCOUNT_HASH_SALT', 16);

  const relPublic = rel ? publicReleaseKey(rel) : null;
  const stripe = stripeSettings(env);
  const payosFromEnv = Boolean(payosSettings(env));
  const payosStored = Boolean(payosBlob && typeof payosBlob === 'object');
  const vapidFromEnv = Boolean(vapidConfig(env));
  const vapidStored = Boolean(vapidBlob && typeof vapidBlob === 'object');
  const hasTurnstile = Boolean(turnstileSiteKey(env)) && minLen(env, 'TURNSTILE_SECRET_KEY', 10);
  const hasGoogle = minLen(env, 'GOOGLE_CLIENT_ID', 10) && minLen(env, 'GOOGLE_CLIENT_SECRET', 10);
  const owner = ownerSettings(env);
  const hasReleaseHmacEnv = minLen(env, 'RELEASE_PUBLISH_KEY', 32);

  const hvrInfo = managedKeys.hvr;
  const adminAuthInfo = managedKeys['admin-auth'];
  const hvrAuthInfo = managedKeys['hvr-auth'];
  const hubLinkInfo = managedKeys['hub-link'];

  const hmacStatus: SecretStatus = migration.hmacRetired
    ? 'retired'
    : migration.hnmoOidcSeenAt
      ? 'to-retire'
      : hasReleaseHmacEnv
        ? 'ok'
        : 'missing';

  const inventory: SecretInventoryRow[] = [
    // --- Hub Store Signing Keys (auto-generated + Console rotatable) ---
    {
      id: 'key-hvr',
      name: 'HVR Ed25519 signing key (keys/hvr)',
      where: hvrInfo.source === 'env' ? 'netlify' : 'hub-store',
      whereDetail: hvrInfo.source === 'env'
        ? { en: 'Netlify env override (HUB_HVR_SIGNING_PRIVATE_KEY_PEM) over Hub store', vi: 'Biến Netlify (HUB_HVR_SIGNING_PRIVATE_KEY_PEM) ghi đè Hub store' }
        : { en: 'Hub store (HKDF-wrapped Blob)', vi: 'Hub store (Blob bọc HKDF)' },
      purpose: {
        en: `Signs HVR release manifests (/api/hvr/release-sign). Keeps ${hvrInfo.retiredCount ?? 0} retired public key(s) so older HVR releases keep verifying.`,
        vi: `Ký manifest bản phát hành HVR (/api/hvr/release-sign). Đang giữ ${hvrInfo.retiredCount ?? 0} khoá công khai cũ để bản HVR cũ vẫn xác minh được.`,
      },
      dateKind: hvrInfo.blobMade ? 'rotated' : 'presence-only',
      timestamp: hvrInfo.made ?? hvrInfo.blobMade ?? null,
      status: hvrInfo.configured ? 'ok' : 'missing',
      keyId: hvrInfo.keyId,
      source: hvrInfo.source,
      rotatePurpose: 'hvr',
      leakSteps: {
        en: `${managedLeakEn('HUB_HVR_SIGNING_PRIVATE_KEY_PEM')} Then update repo-committed expected HVR key ID / rebuild HVR.`,
        vi: `${managedLeakVi('HUB_HVR_SIGNING_PRIVATE_KEY_PEM')} Sau đó cập nhật mã khoá HVR kỳ vọng trong repo / build lại HVR.`,
      },
    },
    {
      id: 'key-admin-auth',
      name: 'Admin-auth assertion key (keys/admin-auth)',
      where: adminAuthInfo.source === 'env' ? 'netlify' : 'hub-store',
      whereDetail: adminAuthInfo.source === 'env'
        ? { en: 'Netlify env override (HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM) over Hub store', vi: 'Biến Netlify (HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM) ghi đè Hub store' }
        : { en: 'Hub store (HKDF-wrapped Blob)', vi: 'Hub store (Blob bọc HKDF)' },
      purpose: {
        en: 'Signs AdminPanel Google OIDC relay assertions (purpose: admin) on /api/admin-auth/exchange.',
        vi: 'Ký xác thực chuyển tiếp Google OIDC cho AdminPanel (purpose: admin) tại /api/admin-auth/exchange.',
      },
      dateKind: adminAuthInfo.blobMade ? 'rotated' : 'presence-only',
      timestamp: adminAuthInfo.made ?? adminAuthInfo.blobMade ?? null,
      status: adminAuthInfo.configured ? 'ok' : 'missing',
      keyId: adminAuthInfo.keyId,
      source: adminAuthInfo.source,
      rotatePurpose: 'admin-auth',
      leakSteps: {
        en: `${managedLeakEn('HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM')} AdminPanel fetches the new key on next relay start.`,
        vi: `${managedLeakVi('HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM')} AdminPanel tự lấy khoá mới ở lần đăng nhập relay tiếp theo.`,
      },
    },
    {
      id: 'key-hvr-auth',
      name: 'HVR-auth assertion key (keys/hvr-auth)',
      where: hvrAuthInfo.source === 'env' ? 'netlify' : 'hub-store',
      whereDetail: hvrAuthInfo.source === 'env'
        ? { en: 'Netlify env override (HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM) over Hub store', vi: 'Biến Netlify (HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM) ghi đè Hub store' }
        : { en: 'Hub store (HKDF-wrapped Blob)', vi: 'Hub store (Blob bọc HKDF)' },
      purpose: {
        en: `Signs HVR Google OIDC relay assertions (purpose: hvr-google-signin-v1, HNMO-HVR-IDENTITY-V1) on /api/hvr-auth/exchange. Keeps ${hvrAuthInfo.retiredCount ?? 0} retired public key(s) for brief rotation grace.`,
        vi: `Ký xác thực chuyển tiếp Google OIDC cho HVR (purpose: hvr-google-signin-v1, HNMO-HVR-IDENTITY-V1) tại /api/hvr-auth/exchange. Đang giữ ${hvrAuthInfo.retiredCount ?? 0} khoá công khai cũ để chuyển tiếp ngắn khi xoay vòng.`,
      },
      dateKind: hvrAuthInfo.blobMade ? 'rotated' : 'presence-only',
      timestamp: hvrAuthInfo.made ?? hvrAuthInfo.blobMade ?? null,
      status: hvrAuthInfo.configured ? 'ok' : 'missing',
      keyId: hvrAuthInfo.keyId,
      source: hvrAuthInfo.source,
      rotatePurpose: 'hvr-auth',
      leakSteps: {
        en: `${managedLeakEn('HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM')} HVR fetches the new key from /api/hvr-auth/public-key (60s cache).`,
        vi: `${managedLeakVi('HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM')} HVR tự lấy khoá mới từ /api/hvr-auth/public-key (cache 60 giây).`,
      },
    },
    {
      id: 'key-hub-link',
      name: 'Hub-link receipt key (keys/hub-link)',
      where: hubLinkInfo.source === 'env' ? 'netlify' : 'hub-store',
      whereDetail: hubLinkInfo.source === 'env'
        ? { en: 'Netlify env override (HUB_LINK_SIGNING_PRIVATE_KEY_PEM) over Hub store', vi: 'Biến Netlify (HUB_LINK_SIGNING_PRIVATE_KEY_PEM) ghi đè Hub store' }
        : { en: 'Hub store (HKDF-wrapped Blob)', vi: 'Hub store (Blob bọc HKDF)' },
      purpose: {
        en: 'Signs Host-link unlimited-season receipts (HNMO-HOST-LINK-V1) published at /api/hub-link/key.',
        vi: 'Ký biên nhận liên kết server mở toàn bộ season (HNMO-HOST-LINK-V1), công khai tại /api/hub-link/key.',
      },
      dateKind: hubLinkInfo.blobMade ? 'rotated' : 'presence-only',
      timestamp: hubLinkInfo.made ?? hubLinkInfo.blobMade ?? null,
      status: hubLinkInfo.configured ? 'ok' : 'missing',
      keyId: hubLinkInfo.keyId,
      source: hubLinkInfo.source,
      rotatePurpose: 'hub-link',
      leakSteps: {
        en: `${managedLeakEn('HUB_LINK_SIGNING_PRIVATE_KEY_PEM')} Existing servers refresh receipts on next online sync.`,
        vi: `${managedLeakVi('HUB_LINK_SIGNING_PRIVATE_KEY_PEM')} Các server đang chạy tự làm mới biên nhận ở lần đồng bộ online tới.`,
      },
    },
    {
      id: 'key-release',
      name: 'HNMO release key (keys/release)',
      where: 'hub-store',
      purpose: {
        en: 'Signs HNMO integrity lists, update manifests, client manifests, pak manifests, and latest.json.',
        vi: 'Ký danh sách toàn vẹn HNMO, manifest cập nhật, manifest client, pak manifest và latest.json.',
      },
      dateKind: 'created',
      timestamp: relPublic?.made ?? null,
      status: relPublic ? 'ok' : 'missing',
      keyId: relPublic?.keyId ?? null,
      leakSteps: {
        en: 'Replace in Console Security tab ("Replace the release key"), update embedded public key/id in HNMO, and re-sign latest.',
        vi: 'Thay trong mục Bảo mật của Console ("Thay khoá ký bản phát hành"), cập nhật khoá công khai mới vào HNMO và ký lại.',
      },
    },
    {
      id: 'key-licence',
      name: 'HNMO licence key (keys/licence)',
      where: 'hub-store',
      purpose: {
        en: 'Signs paid, trial, and add-on HNMO licence files & claims.',
        vi: 'Ký giấy phép HNMO trả phí, dùng thử và gói mua thêm.',
      },
      dateKind: 'created',
      timestamp: lic?.made ?? null,
      status: lic ? 'ok' : 'missing',
      leakSteps: {
        en: 'Withdraw forged licences in Licences, rotate via Store backup/key replacement, and ship updated licence-pub.pem in HNMO.',
        vi: 'Thu hồi giấy phép giả trong mục Giấy phép, thay khoá trong Hub store và cập nhật licence-pub.pem trong HNMO.',
      },
    },

    // --- GitHub OIDC & Legacy Publish Secret ---
    {
      id: 'oidc-hnmo',
      name: 'GitHub OIDC (nguyentuanphu/HNMO)',
      where: 'github-hnmo',
      whereDetail: {
        en: 'GitHub nguyentuanphu/HNMO -> environment release-signing (.github/workflows/hnmo-package.yml@refs/heads/main)',
        vi: 'GitHub nguyentuanphu/HNMO -> environment release-signing (.github/workflows/hnmo-package.yml@refs/heads/main)',
      },
      purpose: {
        en: 'Passwordless federated JWT auth (pinned repo/owner IDs + single-use jti) for /api/release-sign and /api/publish-release.',
        vi: 'Xác thực JWT liên kết không mật khẩu (ghim repo/owner ID + jti dùng một lần) cho /api/release-sign và /api/publish-release.',
      },
      dateKind: 'last-used',
      timestamp: migration.hnmoOidcLastUsedAt ?? migration.hnmoOidcSeenAt,
      status: migration.hnmoOidcSeenAt ? 'ok' : 'pending',
      statusDetail: migration.hnmoOidcSeenAt
        ? { en: 'Verified on refs/heads/main', vi: 'Đã xác minh trên refs/heads/main' }
        : { en: 'Ready — awaiting first OIDC run on main', vi: 'Sẵn sàng — chờ lần chạy OIDC đầu tiên trên main' },
      leakSteps: {
        en: 'Tokens are short-lived and single-use (jti locked). Audit GitHub Actions run logs, check Releases in R2, and put latest release on Hold if needed.',
        vi: 'Token sống ngắn và jti chỉ dùng 1 lần. Kiểm tra nhật ký GitHub Actions, R2 Releases và Tạm dừng bản phát hành nếu cần.',
      },
    },
    {
      id: 'hmac-release-publish',
      name: 'RELEASE_PUBLISH_KEY (legacy HNMO HMAC)',
      where: 'github-hnmo',
      whereDetail: {
        en: 'GitHub nguyentuanphu/HNMO Actions secret + Netlify env (during OIDC transition only)',
        vi: 'GitHub nguyentuanphu/HNMO secret + biến Netlify (chỉ dùng trong lúc chuyển sang OIDC)',
      },
      purpose: {
        en: 'Legacy HMAC secret for HNMO CI. Accepted only until OIDC works on main and you click Retire below.',
        vi: 'Khoá HMAC cũ cho HNMO CI. Chỉ chấp nhận tới khi OIDC chạy xong trên main và anh bấm Ngừng dùng bên dưới.',
      },
      dateKind: migration.hmacRetired ? 'rotated' : 'last-used',
      timestamp: migration.hmacRetired ? migration.hmacRetiredAt : migration.hnmoHmacLastUsedAt,
      status: hmacStatus,
      canRetire: Boolean(migration.hnmoOidcSeenAt && !migration.hmacRetired),
      statusDetail: migration.hmacRetired
        ? hasReleaseHmacEnv
          ? { en: 'Retired in Hub — remove RELEASE_PUBLISH_KEY from GitHub HNMO and Netlify env', vi: 'Hub đã chặn vĩnh viễn — hãy xoá RELEASE_PUBLISH_KEY khỏi GitHub HNMO và Netlify' }
          : { en: 'Permanently retired', vi: 'Đã ngừng dùng vĩnh viễn' }
        : migration.hnmoOidcSeenAt
          ? { en: 'OIDC verified on main — safe to click Retire old publish key', vi: 'OIDC đã chạy thành công trên main — sẵn sàng bấm Ngừng khoá cũ' }
          : undefined,
      leakSteps: {
        en: 'Click "Retire old publish key" (once OIDC is verified on main) or rotate RELEASE_PUBLISH_KEY in Netlify & GitHub HNMO; place latest release on Hold first.',
        vi: 'Bấm "Ngừng dùng khoá phát hành cũ" (khi OIDC đã chạy trên main) hoặc đổi RELEASE_PUBLISH_KEY trên Netlify & GitHub HNMO; tạm giữ phát hành trước.',
      },
    },
    {
      id: 'oidc-dktx',
      name: 'GitHub OIDC (nguyentuanphu/dktx)',
      where: 'github-dktx',
      whereDetail: {
        en: 'GitHub nguyentuanphu/dktx -> environment hvr-release (.github/workflows/ci.yml on main or v* tags)',
        vi: 'GitHub nguyentuanphu/dktx -> environment hvr-release (.github/workflows/ci.yml trên main hoặc tag v*)',
      },
      purpose: {
        en: 'OIDC-only auth (pinned repo/owner IDs + single-use jti) for /api/hvr/release-sign and /api/hvr/publish. No HVR_PUBLISH_KEY shared secret exists.',
        vi: 'Xác thực chỉ dùng OIDC (ghim repo/owner ID + jti dùng một lần) cho /api/hvr/release-sign và /api/hvr/publish. Không dùng mật khẩu chung HVR_PUBLISH_KEY.',
      },
      dateKind: 'last-used',
      timestamp: migration.dktxOidcLastUsedAt,
      status: migration.dktxOidcLastUsedAt ? 'ok' : 'pending',
      statusDetail: migration.dktxOidcLastUsedAt
        ? undefined
        : { en: 'OIDC-only active — awaiting first dktx release run', vi: 'OIDC sẵn sàng — chờ lần phát hành dktx đầu tiên' },
      leakSteps: {
        en: 'Tokens expire within minutes and reject replay (jti). Hold HVR publishing in Console HVR tab, inspect dktx workflow permissions & R2 hnmo-hvr objects.',
        vi: 'Token hết hạn sau vài phút và chặn dùng lại (jti). Tạm giữ HVR trong mục HVR của Console, kiểm tra quyền workflow dktx và tệp trên R2 hnmo-hvr.',
      },
    },

    // --- Netlify Master & Runtime Secrets (presence-only) ---
    {
      id: 'env-licence-key-secret',
      name: 'LICENCE_KEY_SECRET',
      where: 'netlify',
      purpose: {
        en: 'Master HKDF-SHA256 & AES-256-GCM key: wraps keys/hvr, keys/admin-auth, keys/hvr-auth, keys/hub-link, keys/licence, keys/release, PayOS, and derives ACCOUNT_* secrets when env overrides are unset.',
        vi: 'Khoá gốc HKDF-SHA256 & AES-256-GCM: bọc keys/hvr, keys/admin-auth, keys/hvr-auth, keys/hub-link, keys/licence, keys/release, PayOS và tự suy xuất ACCOUNT_* khi chưa đặt biến ghi đè.',
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: hasLicenceMaster ? 'ok' : 'missing',
      leakSteps: {
        en: 'Rotate LICENCE_KEY_SECRET in Netlify env immediately, then rotate/re-wrap HVR, admin-auth, hvr-auth, hub-link, release, licence, and PayOS secrets.',
        vi: 'Đổi LICENCE_KEY_SECRET trên Netlify ngay, rồi đổi/bọc lại khoá HVR, admin-auth, hvr-auth, hub-link, release, licence và PayOS.',
      },
    },
    {
      id: 'env-session-secret',
      name: 'SESSION_SECRET',
      where: 'netlify',
      purpose: {
        en: 'Signs owner Console session cookies and 365-day trusted-browser cookies.',
        vi: 'Ký cookie đăng nhập Console chủ Hub và cookie trình duyệt tin cậy 365 ngày.',
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: minLen(env, 'SESSION_SECRET', 32) ? 'ok' : 'missing',
      leakSteps: {
        en: 'Replace SESSION_SECRET in Netlify env (all existing Console browsers sign out immediately) and remove suspicious devices in Security.',
        vi: 'Đổi SESSION_SECRET trên Netlify (mọi trình duyệt Console đăng xuất ngay) và xoá trình duyệt lạ trong Bảo mật.',
      },
    },
    {
      id: 'env-console-slug',
      name: 'CONSOLE_SLUG & HUB_KEY',
      where: 'netlify',
      purpose: {
        en: 'CONSOLE_SLUG sets secret Console URL path; HUB_KEY guards first-time Console setup and /api/reports.',
        vi: 'CONSOLE_SLUG đặt đường dẫn bí mật của Console; HUB_KEY bảo vệ cài đặt Console lần đầu và /api/reports.',
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: minLen(env, 'CONSOLE_SLUG', 12) && minLen(env, 'HUB_KEY', 20) ? 'ok' : 'missing',
      leakSteps: {
        en: 'Change CONSOLE_SLUG and HUB_KEY in Netlify env and redeploy; remove unknown trusted browsers in Security.',
        vi: 'Đổi CONSOLE_SLUG và HUB_KEY trên Netlify rồi deploy lại; xoá trình duyệt tin cậy lạ trong Bảo mật.',
      },
    },
    {
      id: 'store-console-creds',
      name: 'Console password + TOTP (config/console)',
      where: consoleCreds?.made ? 'hub-store' : 'netlify',
      purpose: {
        en: 'Owner bcrypt/scrypt password hash and TOTP secret for Console 2FA.',
        vi: 'Mật khẩu băm và khoá 2FA TOTP đăng nhập Console chủ Hub.',
      },
      dateKind: consoleCreds?.made ? 'created' : 'presence-only',
      timestamp: consoleCreds?.made || null,
      status: consoleCreds ? 'ok' : 'missing',
      leakSteps: {
        en: 'Delete config/console in Hub store (or replace CONSOLE_PASSWORD_HASH / CONSOLE_TOTP_SECRET), reset with new TOTP, and remove old trusted browsers.',
        vi: 'Xoá config/console trong Hub store (hoặc thay biến env mật khẩu/TOTP), đặt lại mã 2FA mới và xoá hết trình duyệt tin cậy cũ.',
      },
    },
    {
      id: 'env-hub-salt',
      name: 'HUB_SALT',
      where: 'netlify',
      purpose: {
        en: 'Salt for ephemeral daily/rate-limit keys and IP hashes (HKDF-derived from LICENCE_KEY_SECRET when unset; persisted records store normalized real IPs).',
        vi: 'Muối băm cho khoá đếm/giới hạn tạm theo ngày và mã băm IP (tự suy xuất bằng HKDF từ LICENCE_KEY_SECRET nếu không đặt; bản ghi lưu giữ IP thật chuẩn hoá).',
      },
      dateKind: hasHubSaltOverride ? 'presence-only' : hasLicenceMaster ? 'derived' : 'presence-only',
      timestamp: null,
      status: hasHubSaltOverride || hasLicenceMaster ? 'ok' : 'missing',
      statusDetail: hasHubSaltOverride
        ? { en: 'Env override', vi: 'Ghi đè bằng biến môi trường (Env override)' }
        : hasLicenceMaster
          ? { en: 'Derived (HKDF-SHA256 from LICENCE_KEY_SECRET)', vi: 'Tự suy xuất (Derived, HKDF-SHA256 từ LICENCE_KEY_SECRET)' }
          : undefined,
      leakSteps: {
        en: 'Set or rotate HUB_SALT env override in Netlify; ephemeral daily & rate-limit bucket keys reset cleanly without affecting stored real IPs.',
        vi: 'Đặt hoặc đổi biến ghi đè HUB_SALT trên Netlify; khoá đếm tạm theo ngày và giới hạn tốc độ sẽ làm mới mà không ảnh hưởng IP thật đã lưu.',
      },
    },
    {
      id: 'env-update-token-secret',
      name: 'UPDATE_TOKEN_SECRET',
      where: 'netlify',
      purpose: {
        en: 'Dedicated HMAC secret signing short-lived /api/update-file download tokens.',
        vi: 'Khoá HMAC riêng ký token tải tệp cập nhật ngắn hạn /api/update-file.',
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: hasUpdateTokenSecret ? 'ok' : 'missing',
      statusDetail: hasUpdateTokenSecret ? { en: 'Env override', vi: 'Biến môi trường Netlify' } : undefined,
      leakSteps: {
        en: 'Rotate UPDATE_TOKEN_SECRET in Netlify env immediately; existing short-lived update download tokens invalidate immediately.',
        vi: 'Đổi UPDATE_TOKEN_SECRET trên Netlify ngay; mọi token tải cập nhật ngắn hạn đều mất hiệu lực ngay.',
      },
    },
    {
      id: 'env-account-secrets',
      name: 'ACCOUNT_SESSION_SECRET / ACCOUNT_PII_SECRET / ACCOUNT_HASH_SALT',
      where: 'netlify',
      purpose: {
        en: 'Host portal (/account) cookie HMAC, AES-256-GCM encryption of account emails/names, and salted account, email, folder, and Google lookup hashes (HKDF-derived from LICENCE_KEY_SECRET when env vars are unset).',
        vi: 'Ký cookie cổng chủ server (/account), mã hoá AES-256-GCM email/tên tài khoản và băm tra cứu tài khoản/email/thư mục/Google có muối (tự suy xuất từ LICENCE_KEY_SECRET khi chưa đặt biến env).',
      },
      dateKind: hasAllAccountEnvs ? 'presence-only' : hasLicenceMaster ? 'derived' : 'presence-only',
      timestamp: null,
      status: hasAllAccountEnvs || hasLicenceMaster ? 'ok' : 'missing',
      statusDetail: hasAllAccountEnvs
        ? { en: 'Env override', vi: 'Ghi đè bằng biến môi trường (Env override)' }
        : hasLicenceMaster && hasAnyAccountEnv
          ? { en: 'Derived / Env override mix (HKDF-SHA256 + Netlify env)', vi: 'Tự suy xuất / Ghi đè kết hợp (HKDF-SHA256 + biến Netlify)' }
          : hasLicenceMaster
            ? { en: 'Derived (HKDF-SHA256 from LICENCE_KEY_SECRET)', vi: 'Tự suy xuất (Derived, HKDF-SHA256 từ LICENCE_KEY_SECRET)' }
            : undefined,
      leakSteps: {
        en: 'Set/rotate the affected Netlify env override or LICENCE_KEY_SECRET (note: changing effective PII or hash keys requires migrating encrypted emails & salted lookup indexes).',
        vi: 'Đổi biến ghi đè trên Netlify hoặc LICENCE_KEY_SECRET (lưu ý: đổi khoá mã hoá email hoặc muối băm cần chuyển đổi dữ liệu đã lưu).',
      },
    },
    {
      id: 'env-google-oauth',
      name: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET',
      where: 'netlify',
      purpose: {
        en: 'Google OAuth client shared by Host Portal /account, Desktop/Mobile PKCE, AdminPanel Hub Relay, and HVR Hub Relay.',
        vi: 'Cặp Google OAuth dùng cho cổng /account, ứng dụng PKCE, chuyển tiếp AdminPanel và chuyển tiếp HVR.',
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: hasGoogle ? 'ok' : 'missing',
      leakSteps: {
        en: 'Reset Client Secret in Google Cloud Console -> APIs & Services -> Credentials and update GOOGLE_CLIENT_SECRET in Netlify env.',
        vi: 'Đặt lại Client Secret trong Google Cloud Console -> Credentials rồi cập nhật GOOGLE_CLIENT_SECRET trên Netlify.',
      },
    },
    {
      id: 'env-owner-sign-in',
      name: 'OWNER_GOOGLE_SUB / CONSOLE_PASSWORD_LOGIN',
      where: 'netlify',
      purpose: {
        en: 'The one Google account which may open the Console, and whether the password still works.',
        vi: 'Tài khoản Google duy nhất được mở Console, và mật khẩu còn dùng được hay không.',
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: owner.google ? 'ok' : 'missing',
      statusDetail: owner.passwordOn
        ? { en: owner.google ? 'Google on, password on' : 'Google off, password on', vi: owner.google ? 'Google bật, mật khẩu bật' : 'Google tắt, mật khẩu bật' }
        : { en: owner.google ? 'Google on, password off' : 'Google off, password off', vi: owner.google ? 'Google bật, mật khẩu tắt' : 'Google tắt, mật khẩu tắt' },
      leakSteps: {
        en: 'If that Google account was taken over: change or clear OWNER_GOOGLE_SUB in Netlify and deploy; its sessions end at once.',
        vi: 'Nếu tài khoản Google đó bị chiếm: đổi hoặc xoá OWNER_GOOGLE_SUB trên Netlify rồi deploy; các phiên của nó hết ngay.',
      },
    },
    {
      id: 'env-email-resend',
      name: 'EMAIL_API_KEY (Resend)',
      where: 'netlify',
      purpose: {
        en: 'Sends 6-digit email verification OTP codes for host account sign-in.',
        vi: 'Gửi mã OTP 6 số qua email khi chủ server đăng nhập tài khoản.',
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: minLen(env, 'EMAIL_API_KEY', 10) ? 'ok' : 'missing',
      leakSteps: {
        en: 'Revoke the key in Resend dashboard, create a new sending key restricted to hnmo.au, and update EMAIL_API_KEY in Netlify env.',
        vi: 'Thu hồi khoá trên Resend, tạo khoá mới chỉ giới hạn domain hnmo.au rồi cập nhật EMAIL_API_KEY trên Netlify.',
      },
    },
    {
      id: 'env-payments',
      name: 'Stripe & PayOS credentials',
      where: payosStored && !payosFromEnv ? 'hub-store' : 'netlify',
      purpose: {
        en: `Automated Server plan checkout: Stripe (${stripe ? (stripe.live ? 'live' : 'test') : 'not set'}) and PayOS (${payosFromEnv ? 'Netlify env' : payosStored ? 'Console encrypted' : 'not set'}).`,
        vi: `Thanh toán Gói server: Stripe (${stripe ? (stripe.live ? 'chế độ thật' : 'chế độ thử') : 'chưa đặt'}) và PayOS (${payosFromEnv ? 'biến Netlify' : payosStored ? 'mã hoá trong Console' : 'chưa đặt'}).`,
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: stripe || payosFromEnv || payosStored ? 'ok' : 'missing',
      leakSteps: {
        en: 'Roll Stripe restricted/webhook keys in Stripe Dashboard or regenerate PayOS API/Checksum keys in PayOS Portal & save updated values.',
        vi: 'Tạo lại khoá API/webhook trong Stripe Dashboard hoặc PayOS Portal rồi cập nhật lại trên Netlify / mục Gói server.',
      },
    },
    {
      id: 'store-vapid',
      name: 'Web Push VAPID keypair (vapid/keys)',
      where: vapidFromEnv ? 'netlify' : 'hub-store',
      purpose: {
        en: 'Signs push alerts sent to subscribed owner Console browsers.',
        vi: 'Ký thông báo đẩy gửi tới trình duyệt Console đã đăng ký của chủ Hub.',
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: vapidFromEnv || vapidStored ? 'ok' : 'missing',
      leakSteps: {
        en: 'Clear vapid/keys in Hub store (or change VAPID_* env) and re-subscribe Console devices.',
        vi: 'Xoá vapid/keys trong Hub store (hoặc đổi biến VAPID_*) và bật lại thông báo trên từng trình duyệt.',
      },
    },
    // --- Cloudflare ---
    {
      id: 'cf-turnstile',
      name: 'TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY',
      where: 'cloudflare',
      whereDetail: {
        en: 'Cloudflare Turnstile dashboard + Netlify env',
        vi: 'Cloudflare Turnstile dashboard + biến Netlify',
      },
      purpose: {
        en: 'Protects public email OTP and host login forms against automated abuse.',
        vi: 'Bảo vệ biểu mẫu gửi mã OTP email và đăng nhập khỏi bot tự động.',
      },
      dateKind: 'presence-only',
      timestamp: null,
      status: hasTurnstile ? 'ok' : 'missing',
      leakSteps: {
        en: 'Rotate Turnstile secret key in Cloudflare dashboard and update TURNSTILE_SECRET_KEY in Netlify env.',
        vi: 'Đổi secret key Turnstile trong Cloudflare dashboard rồi cập nhật TURNSTILE_SECRET_KEY trên Netlify.',
      },
    },
    {
      id: 'cf-r2-and-edge',
      name: 'Cloudflare R2 API tokens & Edge/DNS credentials',
      where: 'cloudflare',
      whereDetail: {
        en: 'Cloudflare R2 buckets (hnmo-updates / hnmo-hvr) used by GitHub HNMO, GitHub dktx, and public R2 custom domains',
        vi: 'Cloudflare R2 (bucket hnmo-updates / hnmo-hvr) dùng bởi GitHub HNMO, GitHub dktx và tên miền R2 công khai',
      },
      purpose: {
        en: `Uploads & serves signed HNMO (${updatesUrl() ? 'UPDATES_URL set' : 'UPDATES_URL unset'}) and HVR (${hvrUpdatesUrl() ? 'HVR_UPDATES_URL set' : 'HVR_UPDATES_URL unset'}) release artifacts.`,
        vi: `Tải lên và phân phối gói HNMO (${updatesUrl() ? 'đã đặt UPDATES_URL' : 'chưa đặt UPDATES_URL'}) và HVR (${hvrUpdatesUrl() ? 'đã đặt HVR_UPDATES_URL' : 'chưa đặt HVR_UPDATES_URL'}).`,
      },
      dateKind: 'external',
      timestamp: null,
      status: updatesUrl() && hvrUpdatesUrl() ? 'external' : 'missing',
      statusDetail: updatesUrl() && hvrUpdatesUrl()
        ? { en: 'Managed in Cloudflare & GitHub Actions secrets', vi: 'Quản lý tại Cloudflare & GitHub Actions secrets' }
        : { en: 'UPDATES_URL or HVR_UPDATES_URL missing in Netlify env', vi: 'Thiếu UPDATES_URL hoặc HVR_UPDATES_URL trên Netlify env' },
      leakSteps: {
        en: 'Revoke R2 API tokens immediately in Cloudflare -> R2 -> Manage R2 API Tokens, create new scoped tokens in GitHub HNMO/dktx, and verify uploaded release checksums.',
        vi: 'Thu hồi R2 API token ngay trong Cloudflare -> R2 -> Manage R2 API Tokens, tạo token mới giới hạn quyền vào GitHub HNMO/dktx và kiểm tra lại checksum gói trên R2.',
      },
    },
  ];

  return {
    generatedAt: now.toISOString(),
    inventory,
    migration,
    managedKeys,
    audit,
  };
}
