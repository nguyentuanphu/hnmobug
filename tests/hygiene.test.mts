// Repository hygiene guard: checks tracked non-binary files using SHA-256 of lower-cased tokens
// against constant hashes (never embedding banned vendor/legacy strings or split letters in source).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dirname, '..');

// Constant SHA-256 digests of disallowed lower-cased tokens (never stored as readable text or split strings).
const BANNED_ABBR_SHA256 = 'b7b147d5ee37576596219f9b3ae33bb92cff7062881e594ba69accac68def322';
const BANNED_WORD_SHA256 = new Set([
  BANNED_ABBR_SHA256,
  '28f2cc2d5ce9d8f14c5cb14104a05fdc13a214260875f7a417abf1d53c6a22fd',
  'be00f1f06d3d9fdf9fa19444b5ff2483f42145d3b51c566515ef407c003b3bab',
]);

// Coincidental English / technical identifiers whose hashes naturally contain the 3-letter substring hash.
const COINCIDENTAL_SUBSTR_RE = /^(?:figcaption|config|origin|sign|logic|gamelogic|magic|digital|navig|anticheat)/i;

const shaCache = new Map<string, string>();
const sha256Lower = (value: string): string => {
  const lower = value.toLowerCase();
  let cached = shaCache.get(lower);
  if (!cached) {
    cached = createHash('sha256').update(lower, 'utf8').digest('hex');
    shaCache.set(lower, cached);
  }
  return cached;
};

export function scanLinesForBannedTokens(
  relPath: string,
  lines: readonly string[],
  wordHashes: ReadonlySet<string> = BANNED_WORD_SHA256,
  abbrHash: string = BANNED_ABBR_SHA256,
): string[] {
  const hits: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const tokens = lines[i].match(/[A-Za-z0-9_]+/g) ?? [];
    for (const tok of tokens) {
      if (wordHashes.has(sha256Lower(tok))) {
        hits.push(`${relPath}:${i + 1} [banned-word]`);
        continue;
      }
      const lower = tok.toLowerCase();
      if (COINCIDENTAL_SUBSTR_RE.test(lower)) continue;
      for (let idx = 0; idx <= lower.length - 3; idx++) {
        if (sha256Lower(lower.slice(idx, idx + 3)) === abbrHash) {
          hits.push(`${relPath}:${i + 1} [banned-abbr]`);
          break;
        }
      }
    }
  }
  return hits;
}

test('tracked source, public pages, tests, and config contain zero banned vendor/legacy tokens or leaked paths', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT, encoding: 'utf8' })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);

  const violations: string[] = [];
  for (const relPath of files) {
    if (relPath === 'package-lock.json' || relPath.startsWith('public/demo/_content/')) continue;
    const full = join(REPO_ROOT, relPath);
    if (!existsSync(full)) continue;
    const raw = readFileSync(full);
    if (raw.includes(0)) continue;
    const text = raw.toString('utf8');
    const lines = text.split(/\r?\n/);

    violations.push(...scanLinesForBannedTokens(relPath, lines));

    // Shipped code (netlify/, public/) must never contain local filesystem paths or github.com links.
    if (relPath.startsWith('netlify/') || (relPath.startsWith('public/') && !relPath.startsWith('public/demo/'))) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/(?<![A-Za-z0-9_])[A-Za-z]:(?:\\\\|\\|\/)(?:Users|WorkSpace)/i.test(line)) {
          violations.push(`${relPath}:${i + 1} [local-windows-path]`);
        }
        if (/(?:^|[\s"'`=:(])\/(?:Users|home)\/[A-Za-z0-9._-]{2,}/.test(line)) {
          violations.push(`${relPath}:${i + 1} [local-unix-path]`);
        }
        const isOidcEndpointLine =
          relPath === 'netlify/lib/github-oidc.mts' &&
          /^\s*export const GITHUB_OIDC_ISSUER = 'https:\/\/token\.actions\.githubusercontent\.com';\s*$/.test(line);
        const isDirectoryBlocklistLine =
          relPath === 'netlify/lib/directory.mts' &&
          /^\s*if \(hostLow === 'github\.com' \|\| hostLow\.endsWith\('\.github\.com'\) \|\| hostLow\.endsWith\('\.githubusercontent\.com'\)\) return null;\s*$/.test(line);
        if (relPath !== 'netlify/lib/updates.mts' && !isOidcEndpointLine && !isDirectoryBlocklistLine && /github\.com|githubusercontent\.com|github\.io/i.test(line)) {
          violations.push(`${relPath}:${i + 1} [github-link]`);
        }
      }
    }
  }

  assert.deepEqual(violations, []);
});

test('SHA-256 hygiene scanner catches banned words and prefixed/suffixed 3-letter sequences without storing literals', () => {
  const synthWord = 'forbiddenlegacytoken';
  const synthAbbr = 'xyz';
  const hits = scanLinesForBannedTokens(
    'example.mts',
    [
      `const x = "${synthWord}";`,
      `class Foo_${synthAbbr}_Bar {}`,
      'const safe = "figcaption config origin";',
    ],
    new Set([sha256Lower(synthWord)]),
    sha256Lower(synthAbbr),
  );
  assert.deepEqual(hits, ['example.mts:1 [banned-word]', 'example.mts:2 [banned-abbr]']);
});
