// The admin panel demo (owner, 22 Dec 2026): it needs an hnmo.au sign-in and shows five pages only. The page files are
// kept outside public/, so nobody can open them without signing in; only styles, fonts and icons stay in public/demo/.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Dashboard ('' is the first page), servers, players, item drops and events. */
export const DEMO_PAGES = ['', 'servers', 'accounts', 'edit-item-drops', 'timetable'] as const;
export const DEMO_SEASONS = ['s6', 's9', 'arena', 'classic'] as const;
export type DemoLanguage = 'vi' | 'en';
export type DemoSeason = (typeof DEMO_SEASONS)[number];

/** The public address of a demo page: Vietnamese at /demo/, English at /demo/en/, secondary seasons under <season>/. */
export const demoPath = (page: string, language: DemoLanguage, season: DemoSeason = 's6'): string =>
  `/demo/${language === 'en' ? 'en/' : ''}${season === 's6' ? '' : `${season}/`}${page ? `${page}/` : ''}`;

/** Reads the language, season and page from an address, or null for a page which is not in the demo. */
export function parseDemoPath(pathname: string): { language: DemoLanguage; season: DemoSeason; page: string | null } {
  const rest = pathname.replace(/^\/demo\/?/, '').replace(/\/?index\.html$/, '').replace(/\/+$/, '');
  const language: DemoLanguage = rest === 'en' || rest.startsWith('en/') ? 'en' : 'vi';
  let tail = language === 'en' ? rest.slice(2).replace(/^\//, '') : rest;
  let season: DemoSeason = 's6';
  for (const s of ['s9', 'arena', 'classic'] as const) {
    if (tail === s || tail.startsWith(`${s}/`)) {
      season = s;
      tail = tail.slice(s.length).replace(/^\//, '');
      break;
    }
  }
  return { language, season, page: (DEMO_PAGES as readonly string[]).includes(tail) ? tail : null };
}

/** True for the exact address of a demo page, so a sign-in may return to it. */
export const isDemoPath = (pathname: string): boolean => {
  const { language, season, page } = parseDemoPath(pathname);
  return page !== null && pathname === demoPath(page, language, season);
};

export function readDemoPage(page: string, language: DemoLanguage, season: DemoSeason = 's6'): string | null {
  if (!(DEMO_PAGES as readonly string[]).includes(page)) return null;
  const name = `${page || 'index'}.html`;
  // netlify.toml's included_files keeps the pages at netlify/demo-pages under the function's root.
  for (const root of [process.cwd(), process.env.LAMBDA_TASK_ROOT || '']) {
    if (!root) continue;
    const file = season === 's6'
      ? join(root, 'netlify', 'demo-pages', language, name)
      : join(root, 'netlify', 'demo-pages', language, season, name);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return null;
}
