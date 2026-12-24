// Owner, 24 Dec 2026: the Terms page shows the host agreement word for word, although it speaks of licences and a server
// plan; no other text of the site may. The wording guards look at a page through `outsideAgreement`.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOST_AGREEMENT_WORDINGS } from '../netlify/lib/host-agreement.mts';

const VERSION = '2026-12-24';
const lines = (language: 'en' | 'vi'): string[] => {
  const bytes = readFileSync(join(import.meta.dirname, '..', 'docs', 'host-agreement', `${VERSION}.${language}.txt`));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), HOST_AGREEMENT_WORDINGS[VERSION][language]);
  return bytes.toString('utf8').trimEnd().split('\n');
};
const vi = lines('vi');
/** The ten points exactly as the Terms page holds them, both languages in one element. */
export const AGREEMENT_POINTS = lines('en').slice(1, 11).map((en, i) => `<li data-vi="${vi[i + 1]}">${en}</li>`);

/** The page without the approved points: only on the Terms page, only whole and unchanged, and each only once. */
export const outsideAgreement = (page: string, html: string): string =>
  page === 'terms' ? AGREEMENT_POINTS.reduce((left, point) => left.replace(point, () => ''), html) : html;

/** Proves that a guard still finds its words everywhere else; `finds` says whether it objects to a page. */
export function assertGuardStillBites(terms: string, words: string[], finds: (page: string, html: string) => boolean): void {
  for (const point of AGREEMENT_POINTS) assert.ok(terms.includes(point), point);
  assert.equal(finds('terms', terms), false, 'the approved text itself passes');
  const add = (html: string, more: string) => html.replace('</main>', () => more + '</main>');
  for (const word of words) {
    assert.equal(finds('terms', add(terms, `<p>${word}</p>`)), true, `elsewhere on the Terms page: ${word}`);
    assert.equal(finds('terms', add(terms, `<p data-vi="${word}">x</p>`)), true, `elsewhere on the Terms page, Vietnamese: ${word}`);
  }
  const fourth = AGREEMENT_POINTS[3];
  assert.equal(finds('terms', add(terms, fourth)), true, 'a second copy');
  assert.equal(finds('terms', terms.replace(fourth, () => fourth.replace('You get', 'You can get'))), true, 'a changed line');
  assert.equal(finds('privacy', `<main>${fourth}</main>`), true, 'the approved line on another page');
}
