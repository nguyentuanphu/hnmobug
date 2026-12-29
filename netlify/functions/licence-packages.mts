// The licence shop's server-facing calls, in one function (owner, 2026-11-28: as few function calls as possible).
// GET  /api/licence-packages: active priced Server plans and the 14-day trial, plus configured payment providers (CDN).
// POST /api/licence-checkout: opens Stripe / PayOS / bank VietQR checkout for a server's authentic request.
// POST /api/licence-trial: claims the 14-day free trial (1 per computer, folder, and verified Hub account; design-i122).
import { consumeAccountClaim, readAuthenticatedAccount } from '../lib/accounts.mts';
import { CDN_HEADERS } from '../lib/cdn.mts';
import { sydneyDay } from '../lib/day.mts';
import { readFeaturePolicy } from '../lib/features.mts';
import { authenticRequest, clientIp, countOnce, hub, ipHash, json, type RequestRecord } from '../lib/hub.mts';
import { TransientError } from '../lib/ledger.mts';
import { cleanFolder, latestNotedFolder } from '../lib/limits.mts';
import { EXACT_MACHINE_RE } from '../lib/licence-concurrency.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { cleanMachine } from '../lib/report.mts';
import { isForOtherServer } from '../lib/server-sessions.mts';
import { CHECKOUTS_PER_DAY, forSale, providers, readCatalogue, ShopError, startCheckout, startTrial } from '../lib/shop.mts';
import { DONATE_IP_CHECKOUTS_PER_DAY, publicDonateSettings, readDonateSettings, startDonationCheckout } from '../lib/donate.mts';

const TRIAL_ACCOUNT_REQUIRED_MESSAGE =
  'Sign in with Google on your server’s Link Hub account page to start a free trial (one trial per account).';
const TRIAL_ACCOUNT_REQUIRED_MESSAGE_VI =
  'Hãy đăng nhập bằng Google ở trang liên kết tài khoản Hub trên server của bạn để dùng thử miễn phí (mỗi tài khoản 1 lần).';

export default async (req: Request, context: { ip?: string } = {}) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  if (path === '/api/licence-packages') {
    if (req.method !== 'GET') return json({ error: 'Open the Server plan page (/server-plan) in your HNMO admin panel.' }, 410);
    const hasMachineFilter = url.searchParams.has('machine') || url.searchParams.has('legacyMachine');
    const machine = cleanMachine(url.searchParams.get('machine'));
    const legacyMachine = cleanMachine(url.searchParams.get('legacyMachine'));
    const [catalogue, featurePolicy, donateSettings] = await Promise.all([readCatalogue(store), readFeaturePolicy(store), readDonateSettings(store)]);
    return json(
      {
        packages: forSale(catalogue, featurePolicy, machine || legacyMachine ? { machine, legacyMachine } : undefined),
        providers: await providers(store),
        enforceFeatureGates: featurePolicy.enforceFeatureGates,
        donate: publicDonateSettings(donateSettings),
      },
      200,
      hasMachineFilter ? { 'Cache-Control': 'no-store' } : CDN_HEADERS('licence-packages'),
    );
  }

  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const raw = await req.text();
  if (raw.length > 4_000) return json({ error: 'too big' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'not JSON' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'not JSON' }, 400);
  const machine = cleanMachine(body.machine);
  if (!machine) return json({ error: 'machine' }, 400);
  const legacy = cleanMachine(body.legacyMachine);
  let request: RequestRecord | null = null;
  if (path === '/api/donate-checkout') {
    const hasAuth = (body.request !== undefined && body.request !== null && body.request !== '')
      || (body.token !== undefined && body.token !== null && body.token !== '');
    if (hasAuth) {
      request = await authenticRequest(store, body, machine, legacy);
      if (!request) return json({ error: 'unknown request' }, 404);
    }
  } else {
    request = await authenticRequest(store, body, machine, legacy);
    if (!request) return json({ error: 'unknown request' }, 404);
  }

  try {
    if (path === '/api/licence-trial') {
      const ip = clientIp(req, context);
      const dayBucket = `trial-${sydneyDay()}/ip-${ipHash(ip || 'unknown')}`;
      const limited = await consumeRateLimit(store, dayBucket, 5, 24 * 3600_000);
      if (!limited.allowed) {
        return json({ error: 'limit' }, 429, { 'Retry-After': String(limited.retryAfterSeconds) });
      }

      const rawBodyFolder = body.folder;
      const hasBodyFolder = rawBodyFolder !== undefined && rawBodyFolder !== null && rawBodyFolder !== '';
      if (hasBodyFolder && !cleanFolder(rawBodyFolder)) {
        return json({ error: 'folder', message: 'A valid folder id is required.' }, 400);
      }
      let folder = cleanFolder(hasBodyFolder ? rawBodyFolder : request!.folder);
      if (!folder) {
        folder = await latestNotedFolder(store, machine);
      }
      if (!folder) {
        return json(
          {
            error: 'setup-required',
            message: 'This computer has no recorded setup folder yet; send a setup report first or restart the server.',
          },
          400,
        );
      }
      const requireAccount = process.env.REQUIRE_TRIAL_ACCOUNT !== '0';

      let claimCtx: Parameters<typeof startTrial>[2] | null = null;
      if (typeof body.accountClaim === 'string' && body.accountClaim.trim()) {
        const consumed = await consumeAccountClaim(store, body.accountClaim.trim(), machine, folder);
        if (!consumed) return json({ error: 'account-required' }, 401);
        claimCtx = {
          accountId: consumed.accountId,
          canonicalEmailHash: consumed.canonicalEmailHash,
          googleSubHash: consumed.googleSubHash,
          folder,
          legacyFolder: cleanFolder(body.legacyFolder),
          legacyMachine: legacy,
          requireAccount,
        };
      } else {
        const auth = await readAuthenticatedAccount(req, store);
        if (auth && isForOtherServer(auth.session, machine, folder)) return json({ error: auth.session.machine === machine ? 'other-folder' : 'other-machine' }, 403);
        if (auth) {
          claimCtx = {
            accountId: auth.account.id,
            canonicalEmailHash: auth.account.canonicalEmailHash,
            googleSubHash: auth.account.googleSubHash,
            folder,
            legacyFolder: cleanFolder(body.legacyFolder),
            legacyMachine: legacy,
            requireAccount,
          };
        } else if (!requireAccount) {
          claimCtx = {
            folder,
            legacyFolder: cleanFolder(body.legacyFolder),
            legacyMachine: legacy,
            requireAccount: false,
          };
        }
      }
      if (!claimCtx) {
        return json({
          error: 'account-required',
          message: TRIAL_ACCOUNT_REQUIRED_MESSAGE,
          messageVi: TRIAL_ACCOUNT_REQUIRED_MESSAGE_VI,
        }, 401);
      }

      const licence = await startTrial(store, request!, claimCtx);
      return json({ status: 'issued', licence: licence.file });
    }
    if (path === '/api/donate-checkout') {
      const day = sydneyDay();
      const ip = clientIp(req, context);
      // Enforce hashed per-IP daily cap before per-machine bucket to stop rotating-machine spam.
      const ipLimited = await consumeRateLimit(store, `${day}/donate/ip-${ipHash(ip || 'unknown')}`, DONATE_IP_CHECKOUTS_PER_DAY, 24 * 3600_000);
      if (!ipLimited.allowed) {
        return json({ error: 'limit' }, 429, { 'Retry-After': String(ipLimited.retryAfterSeconds) });
      }
      const machineLimited = await consumeRateLimit(store, `${day}/donate/m-${machine}`, CHECKOUTS_PER_DAY, 24 * 3600_000);
      if (!machineLimited.allowed) {
        return json({ error: 'limit' }, 429, { 'Retry-After': String(machineLimited.retryAfterSeconds) });
      }
      return json(await startDonationCheckout(store, {
        machine,
        request,
        amount: body.amount,
        currency: body.currency,
        provider: body.provider,
        idempotencyKey: body.idempotencyKey,
      }));
    }
    const rawMachine = typeof body.machine === 'string' ? body.machine.trim() : '';
    const rawToMachine = typeof body.toMachine === 'string' ? body.toMachine.trim() : '';
    if (!(await countOnce(store, `limits/${sydneyDay()}/checkout/m-${machine}`, CHECKOUTS_PER_DAY))) return json({ error: 'limit' }, 429);
    return json(await startCheckout(store, {
      machine,
      strictMachine: EXACT_MACHINE_RE.test(rawMachine),
      legacyMachine: legacy,
      request: request!,
      packageId: body.packageId,
      currency: body.currency,
      provider: body.provider,
      toMachine: EXACT_MACHINE_RE.test(rawToMachine) ? rawToMachine : null,
    }));
  } catch (error) {
    if (error instanceof TransientError) return json({ error: 'busy' }, 503);
    if (error instanceof ShopError) return json({ error: error.code, ...error.detail }, error.status);
    return json({ error: 'checkout' }, 502);
  }
};

export const config = { path: ['/api/licence-packages', '/api/licence-checkout', '/api/licence-trial', '/api/donate-checkout'] };
