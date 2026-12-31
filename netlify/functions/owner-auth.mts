// Google sends the owner's browser back here after a sign-in or a confirmation which the console started
// (lib/owner-auth.mts). The address is public, so nothing here tells where the console is until the browser which started
// has proved itself; anyone else gets the same short refusal, and no record or alert.
import { clientIp, hub, ipHash } from '../lib/hub.mts';
import {
  clearTransaction,
  finishGoogle,
  ownerAudit,
  rememberDevice,
  signInCookies,
  signInDone,
  signInRefused,
  stepUpCookie,
} from '../lib/owner-auth.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';

const REASONS: Record<string, [string, string]> = {
  'cancelled': ['You stopped at Google.', 'Anh đã dừng ở bước Google.'],
  'wrong-account': ['This Google account may not open the console.', 'Tài khoản Google này không được mở console.'],
  'old-auth-time': [
    'Google did not ask for your password again. Sign out of Google in this browser, then confirm once more.',
    'Google không hỏi lại mật khẩu. Anh đăng xuất Google trên trình duyệt này rồi xác nhận lại.',
  ],
  'no-auth-time': [
    'Google did not say when you signed in. Switch on "Session age claims" for the app in Google Auth Platform (README).',
    'Google không cho biết lúc anh đăng nhập. Hãy bật "Session age claims" cho ứng dụng trong Google Auth Platform (README).',
  ],
};
const FAILED: [string, string] = ['That did not work. Start again from the console.', 'Không được. Anh bắt đầu lại từ console.'];

/** A small page in the console's style; `back` is only given to the browser which started. */
const page = (text: [string, string], status: number, cookies: string[], back = '', script = ''): Response => {
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
    'Referrer-Policy': 'no-referrer',
  });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(`<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>HNMO</title><link rel="stylesheet" href="/console.css"></head>
<body><main><div class="card auth"><h1>HNMO</h1><p>${text[1]}</p><p lang="en">${text[0]}</p>${back ? `<p><a href="${back}/">Console</a></p>` : ''}</div></main>${script ? `<script>${script}</script>` : ''}</body></html>`, { status, headers });
};

export async function handleOwnerAuth(req: Request, context: { ip?: string } = {}, send: typeof fetch = fetch): Promise<Response> {
  const slug = process.env.CONSOLE_SLUG || '';
  const clear = clearTransaction();
  if (req.method !== 'GET' || slug.length < 12) return page(FAILED, 404, []);
  const store = hub();
  const limit = await consumeRateLimit(store, `owner-google-back/ip-${ipHash(clientIp(req, context) || 'unknown')}`, 30, 15 * 60_000);
  if (!limit.allowed) return page(FAILED, 429, []);

  const base = `/c/${slug}`;
  const outcome = await finishGoogle(req, store, send);
  if (!outcome.ok) {
    if (!outcome.known) return page(FAILED, 403, [clear]);
    if (outcome.purpose === 'step-up') {
      await ownerAudit(store, { event: 'step-up-refused', method: 'google', reason: outcome.reason, ...(outcome.device ? { device: outcome.device } : {}) });
    } else if (outcome.reason !== 'cancelled') {
      await signInRefused(store, 'google', outcome.reason, outcome.device);
    }
    return page(REASONS[outcome.reason] ?? FAILED, 403, [clear], base);
  }

  if (outcome.purpose === 'step-up') {
    const proof = await stepUpCookie(store, 'google', outcome.device ?? '', outcome.session ?? '', base);
    await ownerAudit(store, { event: 'step-up', method: 'google', device: outcome.device ?? '' });
    // The console waits in its own window with everything typed; it hears this and goes on.
    return page(['Confirmed. You can close this window.', 'Đã xác nhận. Anh đóng cửa sổ này được rồi.'], 200, [clear, proof], '',
      "try { new BroadcastChannel('hnmo-owner').postMessage('done'); } catch {} setTimeout(() => window.close(), 300);");
  }

  const device = await rememberDevice(store, outcome.device, req.headers.get('user-agent') ?? '');
  const cookies = await signInCookies(store, 'google', device.id, base);
  await signInDone(store, 'google', device);
  const headers = new Headers({ Location: `${base}/`, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' });
  for (const value of [clear, ...cookies]) headers.append('Set-Cookie', value);
  return new Response(null, { status: 303, headers });
}

export default (req: Request, context: { ip?: string }) => handleOwnerAuth(req, context);

export const config = { path: '/api/owner-auth/callback' };
