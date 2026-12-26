// Netlify Function: the admin panel demo at /demo/ (Vietnamese) and /demo/en/ (English), for signed-in accounts only.
// Without a sign-in it opens the account page, which returns here afterwards. Static files (styles, fonts, icons) under
// public/demo/ are served first.
import { hubSiteOrigin, readAuthenticatedAccount } from '../lib/accounts.mts';
import { demoPath, parseDemoPath, readDemoPage } from '../lib/demo-pages.mts';
import { hub } from '../lib/hub.mts';

// The [[headers]] of netlify.toml cover static files only.
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

const redirect = (location: string) => new Response(null, { status: 302, headers: { ...HEADERS, Location: location } });

export default async (req: Request) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('GET only', { status: 405, headers: HEADERS });
  const url = new URL(req.url);
  const origin = hubSiteOrigin(req);
  // A missing style or picture is a plain 404, not a page.
  if (/\.(?!html$)[a-z0-9]+$/i.test(url.pathname)) return new Response('Not found', { status: 404, headers: HEADERS });

  const { language, season, page } = parseDemoPath(url.pathname);
  const target = demoPath(page ?? '', language, season);
  if (!await readAuthenticatedAccount(req, hub())) return redirect(`${origin}/account?next=${encodeURIComponent(target)}`);
  if (url.pathname !== target) return redirect(`${origin}${target}`);

  const html = readDemoPage(page ?? '', language, season);
  if (html === null) return new Response('Not found', { status: 404, headers: HEADERS });
  return new Response(req.method === 'HEAD' ? null : html, {
    status: 200,
    headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
  });
};

export const config = { path: ['/demo', '/demo/*'], preferStatic: true };
