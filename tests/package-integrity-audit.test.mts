import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

test('package.json has zero unpinned (* or latest) dependencies and zero install lifecycle hooks', () => {
  const pkgPath = join(process.cwd(), 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    private?: boolean;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  assert.equal(pkg.private, true);
  for (const [groupName, deps] of [
    ['dependencies', pkg.dependencies ?? {}],
    ['devDependencies', pkg.devDependencies ?? {}],
  ] as const) {
    for (const [name, version] of Object.entries(deps)) {
      assert.equal(
        version === '*' || version === 'latest' || version.startsWith('http:') || version.startsWith('git+'),
        false,
        `Unpinned or remote ${groupName} entry ${name}: ${version}`,
      );
    }
  }

  const forbiddenHooks = ['preinstall', 'install', 'postinstall', 'preuninstall', 'postuninstall'];
  for (const hook of forbiddenHooks) {
    assert.equal(pkg.scripts?.[hook], undefined, `Unexpected lifecycle script ${hook} in package.json`);
  }
});

test('package-lock.json exists with lockfileVersion >= 2 and tsconfig.json enforces strict + noEmit', () => {
  const lockPath = join(process.cwd(), 'package-lock.json');
  assert.equal(existsSync(lockPath), true, 'package-lock.json must exist');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as { lockfileVersion?: number };
  assert.ok(typeof lock.lockfileVersion === 'number' && lock.lockfileVersion >= 2, 'lockfileVersion must be >= 2');

  const tsconfigPath = join(process.cwd(), 'tsconfig.json');
  const tsconfig = JSON.parse(readFileSync(tsconfigPath, 'utf8')) as {
    compilerOptions?: { strict?: boolean; noEmit?: boolean };
  };
  assert.equal(tsconfig.compilerOptions?.strict, true, 'tsconfig.json must enforce strict: true');
  assert.equal(tsconfig.compilerOptions?.noEmit, true, 'tsconfig.json must enforce noEmit: true');
});
