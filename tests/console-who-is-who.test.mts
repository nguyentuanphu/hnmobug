import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { consolePage } from '../netlify/lib/console-page.mts';
import { grantsLess } from '../netlify/lib/shop.mts';

const page = consolePage('/c/test-console-slug-1234');
/** One top-level piece of the page's script. */
const piece = (name: string) => {
  const found = new RegExp(`^const ${name} = [\\s\\S]*?^};`, 'm').exec(page);
  assert.ok(found, name);
  return found[0].replace(`const ${name} =`, `globalThis.${name} =`);
};

test('the warning names everything that would be less, by the same rule as the shop', () => {
  const box = vm.createContext({ t: (key: string) => key, seasonNames: (ids: string[]) => ids.join('+'), featureName: (id: string) => 'name of ' + id, planText: () => 'PLAN' });
  vm.runInContext(piece('lessLine'), box);
  const line = (now: object, grant: object) => vm.runInContext(`lessLine(${JSON.stringify(now)}, ${JSON.stringify(grant)})`, box) as string;
  const now = { maxPlayers: 1000, expires: null, folders: 50, seasons: ['s6', 's9'], features: ['payments-vip'] };
  const same = { maxPlayers: 1000, expires: null, folders: 50, seasons: ['s6', 's9'], features: ['payments-vip'] };
  assert.equal(line(now, same), 'PLAN');
  const cases: Array<[object, RegExp]> = [
    [{ maxPlayers: 50 }, /1000 → 50/], [{ expires: '2027-01-01' }, /grantNever → 2027-01-01/], [{ folders: 1 }, /50 → 1/],
    [{ seasons: ['s6'] }, /-s9$/], [{ features: [] }, /-name of payments-vip/]];
  for (const [change, words] of cases) {
    const grant = { ...same, ...change };
    assert.equal(grantsLess(now as never, grant as never), true, JSON.stringify(change));
    assert.match(line(now, grant), words);
  }
});

test('a server is shown with its host, place, licence and id where the owner decides about it', () => {
  assert.match(page, /\.\.\.whoLines\(h\.machine\)/);
  assert.match(page, /\.\.\.whoLines\(id\)/);
  assert.match(page, /findText, 5, 'grantFind'\)/);
  assert.doesNotMatch(page, /replace\('\{machine\}', flag\.subject\)/);
});

test('every box with a heading gets its button to close it', () => {
  assert.match(page, /new MutationObserver\(foldCards\)\.observe\(view/);
  assert.match(page, /'aria-expanded': String\(!foldMem\[key\]\)/);
});
