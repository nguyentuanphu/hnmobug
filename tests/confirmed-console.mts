// The console as an owner who has just confirmed an important action uses it: a request with a session cookie also gets
// the matching step-up cookie. For tests about what an action does; the step-up itself is tested in owner-auth.test.mts.
import consoleFn from '../netlify/functions/console.mts';
import { cookies, unsign } from '../netlify/lib/auth.mts';
import { hub } from '../netlify/lib/hub.mts';
import { sessionId, stepUpCookie, type Session } from '../netlify/lib/owner-auth.mts';

export { config } from '../netlify/functions/console.mts';

export default async (req: Request, context: { ip?: string }): Promise<Response> => {
  const session = req.method === 'POST' ? unsign<Session>(cookies(req).hnmo_session) : null;
  if (session) {
    const proof = await stepUpCookie(hub(), 'password', session.d, sessionId(session), '/c');
    req.headers.set('cookie', `${req.headers.get('cookie')}; ${proof.split(';')[0]}`);
  }
  return consoleFn(req, context);
};
