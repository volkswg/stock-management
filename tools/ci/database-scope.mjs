import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[a-f0-9]{40}$/;
const fixturePath = /^tests\/fixtures\/[a-z0-9-]+-before\.json$/;
const historyHooks = new Map([
  ['tests/helpers/receiving-history.cjs', /^  data = restore\(name, data, '([a-z0-9-]+-before\.json)'\);$/],
  ['tools/native-postgres/receiving_history.py', /^    data = restore\(name, data, historical_edits\("([a-z0-9-]+-before\.json)"\)\.get\(name\)\)$/],
]);

// Only known presentation and test-only paths may omit the full suite.
// New persistence, API, runtime config, CI, or recovery paths default to full.
function appOnly(path) {
  if (path === 'README.md') return true;
  if (/^docs\/.*\.md$/.test(path)) {
    return !/(?:^|[/_-])(database|postgres|schema|backup|recovery|restore|pooling|cutover|migration)(?:[/_.-]|$)/i.test(path)
      && path !== 'docs/refactoring/verification.md';
  }
  if (/^src\/modules\/[^/]+\/ui\/.+\.(tsx?|css)$/.test(path)) return true;
  if (/^src\/shared\/ui\/.+\.(tsx|css)$/.test(path)) return true;
  if (/^src\/app\/.+\.(tsx|css)$/.test(path)) {
    return !path.split('/').some(segment => ['api', 'auth', 'cron', 'webhook'].includes(segment));
  }
  return /^public\/assets\/.+\.(svg|avif|gif|jpe?g|png|webp)$/i.test(path)
    || path === 'tests/native-postgres/scoped-order-pagination.test.mjs'
    || /^tests\/native-postgres\/[^/]+-ui\.test\.[cm]js$/.test(path)
    || /^tools\/(order-list|product-uat|movement-ai|employee-directory|work-logs|stock-transfers|order-receiving)\/(?:[a-z0-9-]+-)?browser\.cjs$/.test(path);
}

// File names alone are not sufficient for fixture and hook changes. CI also
// checks their contents below before issuing a critical release witness.
export function criticalReleaseCandidatePath(path) {
  return appOnly(path) || fixturePath.test(path) || historyHooks.has(path);
}

export function needsDatabase(paths, { fixture, hookDiff }) {
  const uiFixtures = new Set();
  for (const path of paths) {
    if (appOnly(path) || historyHooks.has(path)) continue;
    if (!fixturePath.test(path)) return true;
    const edits = fixture(path)?.edits;
    if (!edits || typeof edits !== 'object' || Array.isArray(edits)) return true;
    const restored = Object.keys(edits);
    if (!restored.length || !restored.every(appOnly)) return true;
    uiFixtures.add(path);
  }

  // A UI-only source witness may add one restore line per fixture. Other
  // changes to a history hook can affect database evidence and run full CI.
  for (const path of paths) {
    const pattern = historyHooks.get(path);
    if (!pattern) continue;
    const lines = hookDiff(path).split('\n');
    const added = lines.filter(line => line.startsWith('+') && !line.startsWith('+++ '));
    if (!added.length || lines.some(line => line.startsWith('-') && !line.startsWith('--- '))) return true;
    if (!added.every(line => {
      const match = pattern.exec(line.slice(1));
      return match && uiFixtures.has('tests/fixtures/' + match[1]);
    })) return true;
  }
  return false;
}

export function scopeFromGit(base, head, cwd = process.cwd(), { criticalRelease = false } = {}) {
  const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    if (!SHA.test(base) || !SHA.test(head) || git('rev-parse', 'HEAD').toString().trim() !== head) {
      return { required: true, reason: 'Source identity could not be verified' };
    }
    const common = git('merge-base', base, head).toString().trim();
    if (!SHA.test(common)) return { required: true, reason: 'PR comparison base is unavailable' };
    if (criticalRelease && common !== base) {
      return { required: true, reason: 'Live source is not an ancestor of the release source' };
    }
    const paths = new TextDecoder('utf-8', { fatal: true })
      .decode(git('diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', common, head, '--'))
      .split('\0').filter(Boolean);
    if (criticalRelease && !paths.length) return { required: true, reason: 'Release comparison is empty' };
    const required = needsDatabase(paths, {
      fixture: path => JSON.parse(git('show', head + ':' + path).toString()),
      hookDiff: path => git('diff', '--unified=0', '--no-renames', '--no-ext-diff', '--no-textconv', common, head, '--', path).toString(),
    });
    const reason = required ? 'Database, recovery, CI, or unclassified changes' : 'Presentation or UI tests only';
    if (!criticalRelease || required) return { required, reason };
    const tree = git('rev-parse', head + '^{tree}').toString().trim();
    if (!SHA.test(tree)) return { required: true, reason: 'Release tree could not be verified' };
    return { required, reason, witness: { version: 1, profile: 'critical', baseSha: base, sourceSha: head,
      tree, changedPaths: paths.sort() } };
  } catch {
    return { required: true, reason: 'PR scope could not be verified' };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const criticalRelease = process.argv[2] === '--critical-release';
  const { required, reason, witness } = scopeFromGit(process.env.BASE_SHA, process.env.HEAD_SHA, process.cwd(), { criticalRelease });
  if (criticalRelease) {
    if (required || !witness) {
      console.error(`${reason}. Run full Migration acceptance instead.`);
      process.exitCode = 1;
    } else console.log(JSON.stringify(witness, null, 2));
  } else {
    console.log(`${reason}. Database and recovery acceptance: ${required ? 'required' : 'not needed'}.`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `database_required=${required}\n`);
  }
}
