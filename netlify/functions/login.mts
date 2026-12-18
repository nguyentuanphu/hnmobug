// /login (and /admin): a short, easy way in. It sends the browser to the console's hidden path, which is kept only in
// the site setting CONSOLE_SLUG (never in the code or the public pages). Uses the request's own origin so Netlify
// branch URLs (<branch>--hnmobug.netlify.app) work without redirecting away from that host.
export default async (req: Request) => {
  const slug = process.env.CONSOLE_SLUG || '';
  if (slug.length < 12) {
    return new Response('Not configured.', {
      status: 404,
      headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
    });
  }
  const target = new URL(`/c/${slug}/`, req.url).toString();
  return new Response(null, {
    status: 302,
    headers: {
      Location: target,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
    },
  });
};

export const config = { path: ['/login', '/admin'] };
