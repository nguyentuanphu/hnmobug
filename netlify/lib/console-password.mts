// The console's password path: first use, sign-in, and confirming an important action. CONSOLE_PASSWORD_LOGIN=off ends it
// without a change here. To take it out for good, see README, "Removing the password".
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { base32Encode, checkPassword, checkTotp, hashPassword, totpStep } from './auth.mts';
import { clientIp, consoleCredentials, countOnce, ipHash, json, type ConsoleCredentials, type Store } from './hub.mts';
import { mutate } from './ledger.mts';
import { ownerAudit, ownerSettings, rememberDevice, sessionId, signInCookies, signInDone, signInRefused, stepUpCookie, trustedDevice, type Session } from './owner-auth.mts';
import { consumeRateLimit } from './rate-limit.mts';

/** Which ways to sign in work now. `configured` is false only when the page should ask for a first password. */
export async function signInWays(store: Store): Promise<{ configured: boolean; google: boolean; password: boolean }> {
  const { google, passwordOn, passwordSetup } = ownerSettings();
  const set = (await consoleCredentials(store)) !== null;
  return { configured: set || google !== null || !passwordSetup, google: google !== null, password: passwordOn && set };
}

const failKeyOf = (req: Request, context: { ip?: string }): string =>
  `auth/fail/${ipHash(clientIp(req, context) || 'unknown')}/${new Date().toISOString().slice(0, 13)}`;
const tooMany = async (store: Store, key: string): Promise<boolean> => Number((await store.get(key)) ?? 0) >= 10;

/** A code from the app works once for each purpose: one that was seen or caught can't be typed again. */
async function useCode(store: Store, purpose: 'sign-in' | 'step-up', code: string, credentials: ConsoleCredentials): Promise<boolean> {
  const step = totpStep(code, Date.now(), credentials.totpSecret);
  if (step === null) return false;
  return mutate<{ step: number }, boolean>(store, `auth/code-used/${purpose}`, async (last) =>
    last && last.step >= step ? { keep: false } : { next: { step }, result: true });
}

/**
 * First use: the hub key (which only the developer has) proves it's them; the password is set and an authenticator key is
 * made, shown once to add to the app. Refused once a sign-in exists, and once Google is used unless the password was asked for.
 */
export async function passwordSetup(req: Request, store: Store, context: { ip?: string }): Promise<Response> {
  if (!ownerSettings().passwordSetup) return json({ error: 'password-off' }, 403);
  const failKey = failKeyOf(req, context);
  if (await tooMany(store, failKey)) return json({ error: 'wait' }, 429);
  if (await consoleCredentials(store)) return json({ error: 'already set' }, 409);
  const body = (await req.json().catch(() => ({}))) as { hubKey?: string; password?: string };
  const expected = Buffer.from(process.env.HUB_KEY || '');
  const given = Buffer.from(typeof body.hubKey === 'string' ? body.hubKey.trim() : '');
  if (expected.length < 20 || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    await countOnce(store, failKey, 1000);
    return json({ error: 'wrong' }, 401);
  }
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 12 || password.length > 200) return json({ error: 'The password needs 12 characters or more.' }, 400);
  const credentials: ConsoleCredentials = { passwordHash: hashPassword(password), totpSecret: base32Encode(randomBytes(20)), made: new Date().toISOString() };
  await store.setJSON('config/console', credentials);
  return json({ ok: true, totpSecret: credentials.totpSecret, otpauth: `otpauth://totp/HNMO%20console?secret=${credentials.totpSecret}&issuer=HNMO` });
}

export async function passwordLogin(req: Request, store: Store, context: { ip?: string }, base: string): Promise<Response> {
  const settings = ownerSettings();
  if (!settings.passwordOn) {
    await signInRefused(store, 'password', 'password-off');
    return json({ error: 'password-off' }, 403);
  }
  const failKey = failKeyOf(req, context);
  if (await tooMany(store, failKey)) return json({ error: 'wait', message: 'Too many tries; wait an hour.' }, 429);
  const credentials = await consoleCredentials(store);
  if (!credentials) return json({ error: 'not set' }, 409);
  const fail = async (reason: string) => {
    await countOnce(store, failKey, 1000);
    await signInRefused(store, 'password', reason);
    return json({ error: 'wrong' }, 401);
  };
  const body = (await req.json().catch(() => ({}))) as { password?: string; code?: string };
  if (!checkPassword(body.password ?? '', credentials.passwordHash)) return fail('password');
  const known = await trustedDevice(req, store);
  // A known browser skips the code only as long as neither of the new settings is used.
  if (settings.strict || !known) {
    if (!body.code) return json({ needCode: true });
    const code = String(body.code);
    if (!(settings.strict ? await useCode(store, 'sign-in', code, credentials) : checkTotp(code, Date.now(), credentials.totpSecret))) return fail('code');
  }
  const device = await rememberDevice(store, known, req.headers.get('user-agent') ?? '');
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  for (const value of await signInCookies(store, 'password', device.id, base)) headers.append('Set-Cookie', value);
  await signInDone(store, 'password', device);
  return new Response(JSON.stringify({ ok: true }), { headers });
}

/** Confirms with the password and a code, both every time. 403 and not 401 on a mistake: the session itself is fine. */
export async function passwordStepUp(store: Store, session: Session, body: Record<string, unknown>, base: string): Promise<Response> {
  if (!ownerSettings().passwordOn) return json({ error: 'password-off' }, 403);
  const credentials = await consoleCredentials(store);
  if (!credentials) return json({ error: 'not set' }, 409);
  const limit = await consumeRateLimit(store, `owner-step-up/${session.d}`, 10, 15 * 60_000);
  if (!limit.allowed) return json({ error: 'wait' }, 429);
  const refuse = async (reason: string) => {
    await ownerAudit(store, { event: 'step-up-refused', method: 'password', device: session.d, reason });
    return json({ error: 'wrong' }, 403);
  };
  if (!checkPassword(typeof body.password === 'string' ? body.password : '', credentials.passwordHash)) return refuse('password');
  if (!(await useCode(store, 'step-up', typeof body.code === 'string' ? body.code : '', credentials))) return refuse('code');
  await ownerAudit(store, { event: 'step-up', method: 'password', device: session.d });
  return json({ ok: true }, 200, { 'Set-Cookie': await stepUpCookie(store, 'password', session.d, sessionId(session), base) });
}
