import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { needsDatabase, scopeFromGit } from './database-scope.mjs';
import { selectHistoricalTests } from './historical-sheets-scope.mjs';

const css = 'src/modules/orders/ui/ordersMobile.module.css';
const fixtures = 'tests/fixtures/photo-ui-before.json';
const jsHook = 'tests/helpers/receiving-history.cjs';
const pyHook = 'tools/native-postgres/receiving_history.py';
const uiChanges = [css, 'src/app/orders/page.tsx', 'tools/order-list/responsive-browser.cjs', fixtures, jsHook, pyHook];
const safeHooks = {
  [jsHook]: "+++ b/tests/helpers/receiving-history.cjs\n@@ -14,0 +15 @@\n+  data = restore(name, data, 'photo-ui-before.json');\n",
  [pyHook]: '+++ b/tools/native-postgres/receiving_history.py\n@@ -16,0 +17 @@\n+    data = restore(name, data, historical_edits("photo-ui-before.json").get(name))\n',
};
const readers = {
  fixture: () => ({ edits: { [css]: {}, 'tools/order-list/responsive-browser.cjs': {} } }),
  hookDiff: path => safeHooks[path],
};

test('UI-only and documentation changes do not schedule the database suite', () => {
  assert.equal(needsDatabase(uiChanges, readers), false);
  assert.equal(needsDatabase(['src/shared/ui/InlineActionInput.tsx', 'src/shared/ui/controls.module.css',
    'tests/native-postgres/scoped-order-pagination.test.mjs'], readers), false);
  assert.equal(needsDatabase(['docs/ai-product-naming.md', 'public/assets/catalogue/sample.png'], readers), false);
  assert.equal(needsDatabase([], readers), false);
});

test('database, recovery, API, runtime, CI, and unclassified changes schedule full acceptance', () => {
  for (const path of [
    'supabase/migrations/202612.sql', 'src/infrastructure/persistence/postgres/database.ts',
    'src/modules/orders/infrastructure/postgres/order-list-reader.ts', 'src/composition/postgres/route.ts',
    'src/app/api/orders/route.ts', 'src/proxy.ts', 'src/config/index.ts',
    'tools/migration/recovery.py', 'tools/archive/restore.sh', 'docs/database-migration.md',
    'tools/native-postgres/verify-pooling.sh', 'public/stock-staging-operations.js',
    'yarn.lock', '.github/workflows/app-checks.yml', 'tools/ci/database-scope.mjs',
    'tools/product-uat/postgres.test.cjs', 'new-owner/unclassified.txt',
    'src/shared/ui/server-helper.ts', 'src/shared/ui/schema.sql', 'src/shared/core/index.ts',
  ]) assert.equal(needsDatabase([css, path], readers), true, path);
});

test('only scoped UI witness additions may be excluded', () => {
  assert.equal(needsDatabase(uiChanges, { ...readers, fixture: () => ({ edits: { 'supabase/base.sql': {} } }) }), true);
  assert.equal(needsDatabase([css, fixtures], { ...readers, fixture: () => ({ edits: [] }) }), true);
  assert.equal(needsDatabase([jsHook], readers), true);
  assert.equal(needsDatabase(uiChanges, { ...readers, hookDiff: path => safeHooks[path] + '-  data = restore(name, data, otherFixture);\n' }), true);
  assert.equal(needsDatabase(uiChanges, { ...readers, hookDiff: () => '+  return data;\n' }), true);
});

test('complete Git comparison uses the merge base, includes renames and fails closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stock-ci-scope-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  const write = (path, contents) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  };
  const commit = msg => {
    git('add', '-A');
    git('-c', 'user.name=Synthetic', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', msg);
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q', '-b', 'main');
    write('supabase/fixture.sql', '-- synthetic fixture\n');
    const live = commit('base');
    git('branch', 'feature');
    write('supabase/base-only.sql', '-- landed on base, not this PR\n');
    const base = commit('base advances');
    git('switch', '-q', 'feature');
    write(css, '.tile {}\n');
    const ui = commit('change UI');
    const release = { criticalRelease: true };
    assert.equal(scopeFromGit(base, ui, dir).required, false);
    assert.equal(scopeFromGit('f'.repeat(40), ui, dir).required, true);
    assert.equal(scopeFromGit(base, base, dir).required, true);
    assert.deepEqual(scopeFromGit(live, ui, dir, release).witness, {
      version: 1, profile: 'critical', baseSha: live, sourceSha: ui,
      tree: git('rev-parse', 'HEAD^{tree}'), changedPaths: [css],
    });
    assert.equal(scopeFromGit(base, ui, dir, release).required, true, 'a divergent live source is not eligible');
    assert.equal(scopeFromGit(ui, ui, dir, release).required, true, 'an empty comparison is not eligible');
    assert.equal(scopeFromGit('f'.repeat(40), ui, dir, release).required, true, 'unknown live source is not eligible');
    write('src/app/api/orders/route.ts', '// a prior unreleased backend change\n');
    const api = commit('change API');
    write(css, '.tile { color: red; }\n');
    const moreUi = commit('change only UI in the latest commit');
    assert.equal(scopeFromGit(api, moreUi, dir, release).required, false);
    assert.equal(scopeFromGit(live, moreUi, dir, release).required, true, 'the complete production diff includes the API change');
    git('mv', 'supabase/fixture.sql', 'src/modules/orders/ui/moved.css');
    assert.equal(scopeFromGit(base, commit('move database file'), dir).required, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('critical release CI verifies main and scope, runs the core app checks and emits separate evidence', () => {
  const yaml = readFileSync('.github/workflows/critical-release.yml', 'utf8');
  assert.match(yaml, /^  workflow_dispatch:/m);
  assert.doesNotMatch(yaml, /^  (?:pull_request|workflow_call|push|schedule):/m);
  assert.match(yaml, /"\$GITHUB_REF" == 'refs\/heads\/main' && "\$GITHUB_SHA" == "\$SOURCE_SHA"/);
  assert.match(yaml, /ref: \$\{\{ inputs\.source_sha \}\}\s+fetch-depth: 0/);
  assert.match(yaml, /HEAD_SHA: \$\{\{ inputs\.source_sha \}\}\s+BASE_SHA: \$\{\{ inputs\.base_sha \}\}/);
  assert.match(yaml, /node tools\/ci\/database-scope\.mjs --critical-release > evidence\/release-scope\.json/);
  assert.ok(yaml.indexOf('--critical-release') < yaml.indexOf('yarn@'));
  for (const command of ['node tools/ci/app-tests.mjs', 'npm run lint', 'npm run typecheck', 'bash tools/migration/verify-build.sh']) {
    assert.ok(yaml.includes(command), command);
  }
  assert.match(yaml, /name: release-critical-\$\{\{ inputs\.source_sha \}\}/);
  assert.doesNotMatch(yaml, /secrets\.|VERCEL_TOKEN|SUPABASE_ACCESS_TOKEN|--postgres-release|verify-postgres\.sh|verify-recovery-fingerprints\.sh/);
});

test('fast PR checks call the full suite only after scope selection, and manual releases keep exact evidence', () => {
  const app = readFileSync('.github/workflows/app-checks.yml', 'utf8');
  const full = readFileSync('.github/workflows/migration-acceptance.yml', 'utf8');
  assert.match(app, /^  pull_request:/m);
  assert.doesNotMatch(app, /^    (?:paths(?:-ignore)?|branches(?:-ignore)?):/m);
  assert.match(app, /needs: app-checks\s+if: \$\{\{ needs\.app-checks\.outputs\.database_required != 'false' \}\}/);
  assert.match(app, /uses: \.\/\.github\/workflows\/migration-acceptance\.yml/);
  assert.match(app, /source_sha: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(full, /^  workflow_dispatch:/m);
  assert.match(full, /^  workflow_call:/m);
  assert.doesNotMatch(full, /^  pull_request:/m);
  assert.match(full, /ref: \$\{\{ inputs\.source_sha \}\}/);
  assert.match(full, /git rev-parse HEAD > evidence\/source-sha\.txt/);
  assert.doesNotMatch(app + full, /secrets\.|pull_request_target|VERCEL_TOKEN|SUPABASE_ACCESS_TOKEN/);
});

test('retired Sheets tests are manual-only and do not weaken PostgreSQL release or recovery checks', () => {
  const full = readFileSync('.github/workflows/migration-acceptance.yml', 'utf8');
  const legacy = readFileSync('.github/workflows/legacy-sheets-acceptance.yml', 'utf8');
  assert.match(legacy, /^  workflow_dispatch:/m);
  assert.doesNotMatch(legacy, /^  (?:workflow_call|pull_request|push|schedule):/m);
  assert.match(legacy, /test "\$\(git rev-parse HEAD\)" = "\$SOURCE_SHA"/);
  assert.match(legacy, /npm test -- --sheets-history/);
  for (const check of ['verify-postgres.sh', 'application-parity.test.cjs']) {
    assert.ok(legacy.includes(`tools/migration/${check}`), check);
    assert.ok(!full.includes(`tools/migration/${check}`), check);
  }
  for (const check of ['tools/native-postgres/verify-current-postgres.sh', 'tools/native-postgres/verify-pooling.sh',
    'tools/native-postgres/verify-accounts.sh', 'tools/migration/verify-recovery-fingerprints.sh',
    'tools/migration/verify-restricted-backup.sh', 'test_pending_migrations.py']) {
    assert.ok(full.includes(check), check);
  }
  assert.match(full, /npm test -- --current/);
  assert.doesNotMatch(full, /history-copy\.py|--postgres-release|--sheets-history|legacy-sheets-acceptance\.yml/);
  assert.match(full, /name: migration-synthetic-\$\{\{ inputs\.source_sha \}\}/);
  assert.match(legacy, /name: legacy-sheets-synthetic-\$\{\{ inputs\.source_sha \}\}/);
  assert.doesNotMatch(legacy, /secrets\.|pull_request_target|VERCEL_TOKEN|SUPABASE_ACCESS_TOKEN/);
});

test('the eight old PostgreSQL schema rehearsals are manual and leave current acceptance intact', () => {
  const manual = readFileSync('.github/workflows/legacy-postgres-acceptance.yml', 'utf8');
  const routine = readFileSync('.github/workflows/migration-acceptance.yml', 'utf8');
  const app = readFileSync('.github/workflows/app-checks.yml', 'utf8');
  const history = readFileSync('tools/migration/verify-persistence-history.sh', 'utf8');
  assert.match(manual, /^  workflow_dispatch:/m);
  assert.doesNotMatch(manual, /^  (?:workflow_call|pull_request|push|schedule):/m);
  assert.match(manual, /ref: \$\{\{ inputs\.source_sha \}\}/);
  assert.match(manual, /test "\$\(git rev-parse HEAD\)" = "\$SOURCE_SHA"/);
  assert.match(manual, /history-copy\.py "\$RUNNER_TEMP\/stock-legacy-postgres"/);
  assert.match(manual, /bash tools\/migration\/verify-persistence-history\.sh schema 2>&1 \| tee "\$GITHUB_WORKSPACE\/evidence\/persistence-history\.log"/);
  assert.match(history, /stages=\(operational named-columns row-order native-timestamps cell-kinds cell-kinds-final lexemes lexemes-final\)/);
  assert.match(manual, /name: legacy-postgres-synthetic-\$\{\{ inputs\.source_sha \}\}/);
  assert.doesNotMatch(manual, /secrets\.|VERCEL_TOKEN|SUPABASE_ACCESS_TOKEN|name: migration-synthetic-/);
  assert.doesNotMatch(app + routine, /legacy-postgres-acceptance\.yml/);
  assert.doesNotMatch(routine, /verify-persistence-history\.sh|native-postgres\/verify-postgres\.sh/);
  assert.match(manual, /if: inputs\.extended/);
  assert.match(manual, /verify-persistence-history\.sh --hosted-tooling/);
  assert.match(manual, /native-postgres\/verify-postgres\.sh/);
  assert.match(routine, /verify-build\.sh/);
});

test('historical test selection preserves all pinned files and defaults mixed or new tests to release', () => {
  const fixture = JSON.parse(readFileSync('tests/fixtures/native-postgres-before.json', 'utf8'));
  const original = Object.keys(fixture.files).filter(path => /^tests\/[^/]+\.test\.mjs$/.test(path));
  const files = original.map(path => path.slice('tests/'.length));
  const release = selectHistoricalTests([...files, 'new.test.mjs'], 'postgres-release');
  const legacy = selectHistoricalTests(files, 'sheets-history');
  assert.deepEqual([...release, ...legacy].sort(), [...original, 'tests/new.test.mjs'].sort());
  assert.ok(legacy.includes('tests/database-migration.test.mjs'), 'nested full historical Python suite is on demand');
  for (const check of ['typed-postgres', 'production-release', 'readonly-account-configuration',
    'line-migration-cutoff', 'staging-line-retry', 'staging-upload-outcomes', 'constraint-validation']) {
    assert.ok(release.includes(`tests/${check}.test.mjs`), check);
  }
  assert.throws(() => selectHistoricalTests(files.filter(file => file !== 'database-migration.test.mjs'), 'postgres-release'),
    /Missing archived Sheets witness/);
});
