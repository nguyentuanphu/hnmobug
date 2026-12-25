// The admin panel demo (owner, 22 Dec 2026): it needs an hnmo.au sign-in and shows five pages only. The page files are
// kept outside public/, so nobody can open them without signing in; only styles, fonts and icons stay in public/demo/.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Dashboard ('' is the first page), servers, players, item drops and events. */
export const DEMO_PAGES = ['', 'servers', 'accounts', 'edit-item-drops', 'timetable'] as const;
export type DemoLanguage = 'vi' | 'en';

/** The public address of a demo page: Vietnamese at /demo/, English at /demo/en/. */
export const demoPath = (page: string, language: DemoLanguage): string =>
  `/demo/${language === 'en' ? 'en/' : ''}${page ? `${page}/` : ''}`;

/** Reads the language and the page from an address, or null for a page which is not in the demo. */
export function parseDemoPath(pathname: string): { language: DemoLanguage; page: string | null } {
  const rest = pathname.replace(/^\/demo\/?/, '').replace(/\/?index\.html$/, '').replace(/\/+$/, '');
  const language: DemoLanguage = rest === 'en' || rest.startsWith('en/') ? 'en' : 'vi';
  const page = language === 'en' ? rest.slice(2).replace(/^\//, '') : rest;
  return { language, page: (DEMO_PAGES as readonly string[]).includes(page) ? page : null };
}

/** True for the exact address of a demo page, so a sign-in may return to it. */
export const isDemoPath = (pathname: string): boolean => {
  const { language, page } = parseDemoPath(pathname);
  return page !== null && pathname === demoPath(page, language);
};

export function readDemoPage(page: string, language: DemoLanguage): string | null {
  if (!(DEMO_PAGES as readonly string[]).includes(page)) return null;
  const name = `${page || 'index'}.html`;
  // netlify.toml's included_files keeps the pages at netlify/demo-pages under the function's root.
  for (const root of [process.cwd(), process.env.LAMBDA_TASK_ROOT || '']) {
    if (!root) continue;
    const file = join(root, 'netlify', 'demo-pages', language, name);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return null;
}
