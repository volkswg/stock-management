# Verification guide

This guide contains reproducible checks and their limits. Dated results and CI/
release evidence belong in the [single evidence ledger](progress.md), not repeated
here. A successful preview is not proof of tests, provider availability or access
control. Use existing Node 24 dependencies and `yarn.lock`; do not add a lockfile.

## Offline checks

```sh
npm test
npm run lint
npm run typecheck
python3 -m unittest discover -s tools/migration -p 'test_*.py' -v
```

Run the relevant characterization before a behavior-sensitive move, then final
checks. Report introduced versus inherited failures and actual counts/skips.
The historical runner uses `--test-isolation=none` with its matching source.
Current native files run separately; do not replace `npm test` with a current-source
glob. Bill/item identity mocks have suite-scoped hooks, including for deliberately
grouped diagnostics. Closed source loaders execute
actual owners with fake ports/auth/fetch; TypeScript transpilation is not type
checking or a security sandbox. Preserve exact allowlists, source witnesses and
historical fixtures rather than regenerating expectations to make a change pass.

## Pull request CI

[App checks](../../.github/workflows/app-checks.yml) runs on every pull request.
It checks the exact PR head using current-source app regressions, lint, type
checking and the credential-free build with route and bundle checks. To run
the same fast regression set locally, use `node tools/ci/app-tests.mjs`. It does
not start PostgreSQL or replace the full suite.

The app workflow calls [Migration acceptance](../../.github/workflows/migration-acceptance.yml)
when the PR includes a schema, database adapter, API, recovery, dependency or
CI change. Only recognized UI (including shared UI components and styles), ordinary docs, and narrowly scoped UI test
changes omit that job. The scope check compares the complete Git diff from the
merge base and runs full acceptance for missing history or unclassified paths.
For a database or recovery PR, wait for both jobs to pass.

### Production release checks

For a presentation-only release, use
[Critical release acceptance](../../.github/workflows/critical-release.yml).
Pass the full SHA currently serving production as `base_sha` and the current
merged `main` SHA as `source_sha`. It compares the complete live-to-release
diff before installing dependencies, then runs the fast app regressions, lint,
type checking, and the credential-free build with route and bundle checks.
It does not run PostgreSQL, historical migration replays, or recovery drills.
The workflow refuses missing, divergent, empty or unclassified comparisons.

```sh
gh workflow run critical-release.yml --ref main -f source_sha=FULL_COMMIT_SHA -f base_sha=LIVE_COMMIT_SHA
```

Use [Migration acceptance](../../.github/workflows/migration-acceptance.yml)
for database, API, runtime configuration, dependency, CI, backup and recovery
changes, or whenever the critical workflow refuses the scope. The full
`synthetic-acceptance` job still publishes evidence tied to the exact source SHA. A green
app-only PR check or a legacy Sheets run is not production release evidence.
For either eligible workflow, follow the
[production release procedure](../database-migration.md#cloud-application-only-release).

### Legacy Google Sheets acceptance

[Legacy Google Sheets acceptance](../../.github/workflows/legacy-sheets-acceptance.yml)
runs only on request. It retains the original worksheet and offline export tests,
23-tab import and reconciliation, original-app parity, and archive-only restore
rehearsal. It uses synthetic records and the pinned historical source, with no
live workbook access or deployment. Run it with:

```sh
gh workflow run legacy-sheets-acceptance.yml --ref main -f source_sha=FULL_COMMIT_SHA
```

`npm test -- --sheets-history` runs the historical Node and nested Python checks
without Docker. `npm test -- --postgres-release` preserves the other historical
regressions, historical type witnesses, and all current native source checks.
Unqualified `npm test` runs both sets as before. Neither the historical runner nor
the Sheets import runs in required CI. No import tool or migration evidence was removed.

[Legacy PostgreSQL acceptance](../../.github/workflows/legacy-postgres-acceptance.yml)
keeps the eight archived PostgreSQL rehearsals on demand. Select `extended` to
also run the predecessor application, database and hosted-cutover harnesses.

### Codex Cloud

Use Node24, Python3.9+ and the existing locked dependencies:

```sh
npm run cloud:doctor
npm run cloud:test
npm run lint
npm run typecheck
bash tools/migration/verify-build.sh
```

The doctor tests both Node and Python child-process execution with a credential-free
environment. `EPERM`/`EACCES` is a blocked environment, not a failed SQL assertion or
a passing check. Change execution permissions only through supported environment
controls; do not disable security or edit tests to hide the denial. Configure and
publish the reusable environment, then start a new task when necessary; existing
Cloud tasks retain their own setup. See the [official environment guide](https://learn.chatgpt.com/docs/environments/cloud-environments).

When local Cloud execution is blocked, publish the source and use the existing
**Migration acceptance** workflow. Its manual entrypoint takes a full 40-character
`source_sha` and checks out exactly that commit. The workflow contains no production
credentials and never deploys. The app PR checks still run automatically. An authenticated Cloud GitHub CLI can run:

```sh
gh workflow run migration-acceptance.yml --ref main -f source_sha=FULL_COMMIT_SHA
```

Read the resulting run's source SHA, conclusion and artifacts. Cancelled, stalled or
permission-blocked runs remain incomplete. Use the [application release procedure](../database-migration.md#cloud-application-only-release)
only after successful source/tree CI and separate owner release approval.

## Scoped-query acceptance

Scoped-read acceptance is part of the canonical runner and PostgreSQL campaign.
`tests/native-postgres/scoped-order-pagination.test.mjs` executes current UI
callbacks/effects, including filter debounce, URL restore, server clamping, retries
and response races. Older client-only pagination tests retain their exact
pre-optimization source through the bounded scoped-read inverse; they are historical
witnesses, not evidence for current server paging.

`tools/native-postgres/scoped-reads.test.cjs` runs actual current adapters and HTTP
owners on a fresh synthetic final-schema clone. It compares complete reports and
movement/LINE projections with the pinned predecessors, checks split payments,
Unicode search, stable ordering, scoped row tokens and stale-write rejection, and
measures database result rows/serialized JSON bytes. These measurements demonstrate
fixture reduction, not exact PostgreSQL wire bytes or a production billing forecast.
The existing synthetic-only Product UAT local runner includes the same campaign;
its hash-pinned synthetic fixture is never a production recovery checkpoint.

## Order receiving acceptance

`tests/native-postgres/receiving.test.cjs` exercises current pure reconciliation,
browser durable identity and exact import boundaries. `receiving-ui.test.mjs`
executes current panel callbacks, pending recovery, reversal and read-after-save
failure paths. Product Master CRUD and existing Orders detail tests remain active.
The historical inverse preserves old witnesses, without substituting current SQL.

`tools/order-receiving/postgres.test.cjs` is included in the native PostgreSQL
campaign and synthetic Product UAT launcher. It checks the additive migration and
empty-only inverse, private append-only grants, cumulative differences, same-key
and stale-snapshot concurrency, item ownership/revisions, archived-product reversal
and recovery after a lost COMMIT acknowledgement. Independent restore fingerprints
cover both receiving tables/sequences plus the shared location table/sequence.
The empty inverse is tested with a populated Home location and preserves its ID,
default-source setting and sequence state. Existing application and LINE SQL
tests run on copies with the receiving schema installed. No hosted target or real
provider is involved.

## Credential-free build

Next can load `.env` files even with a cleared process environment. Prepare an
owned empty directory containing the exact reviewed source, public assets and build
configuration, existing dependencies, and only tracked `.env.example`. Inspect
filenames without printing or copying private application env files. Exclude
`.next`, caches, `.vercel`, private Git configuration and operational artifacts.

Use [`verify-build.sh`](../../tools/migration/verify-build.sh) with a real dependency
directory. On this Mac the checkout's `node_modules` is a shared symlink; its
resolved directory must be copied into the owned isolated root. Preserve the shared
install. Then, in that isolated root:

```sh
env -i PATH="$PATH" CI=1 NEXT_TELEMETRY_DISABLED=1 npm run build
```

For uncommitted work, copy the reviewed working files and verify their bytes;
building an archive of old HEAD does not verify those edits. Clearing credentials
is not network isolation. If prerendering gains IO, use explicit fake dependencies.
Do not run rich-menu setup, production startup, imports or real providers as checks.

## Actual PostgreSQL and historical schemas

```sh
# Fresh minimal synthetic PostgreSQL/PgBouncer; no hosted access.
bash tools/native-postgres/verify-pooling.sh

# Fresh disposable synthetic PostgreSQL only; Docker and existing browser tools.
bash tools/native-postgres/verify-postgres.sh

# Explicit older-schema evidence with the hash-pinned PR79 record adapter.
bash tools/migration/verify-persistence-history.sh
```


Pooling acceptance reproduces 53300 using six idle direct sessions, then exercises
24 client sockets/12 actual-transport copies behind a four-backend pool. It checks
affinity, role reset, read-only enforcement, permissions, rollback/replay/conflict
and lost-COMMIT recovery, with synthetic request context for the Vercel hook.
Local PostgreSQL/PgBouncer does not certify hosted Supavisor/Vercel behavior.

`npm test` reconstructs immutable pre-native source/type witnesses in an owned
credential-free copy, then runs current physical-source checks separately. Old
`tests/*.types.ts` signatures compile against their predecessor; current types
compile with current source. Do not substitute a glob, mock out SQL behavior or
use an old overlay as evidence of current execution.

The three historical Python copiers and CJS history loader validate exact current
and restored hashes before earlier fixture chains. A docs cleanup can also affect
those pins: add a bounded test-only inverse for the reviewed files, never rewrite
existing fixtures, skip assertions or silently accept arbitrary documentation drift.
Keep source witnesses compact; original human-readable history stays linked in Git.

Required PostgreSQL acceptance runs `npm test -- --current` and builds an empty
database in a disposable PostgreSQL 17 container. The schema-only CI checkpoint
predates receiving, transfers and destination edits. The runner applies their
reviewed SQL to reproduce the released schema. The checkpoint is a test fixture,
not a deployment baseline or a production backup.

New versioned SQL is applied to both empty and populated copies of that released
schema. The populated data is written directly in SQL, with no Sheets credentials,
exports or import. The manifest rejects edits to already-released SQL and flags
new guarded operator SQL that needs an explicit synthetic rehearsal. When moving
the checkpoint forward, review the new schema and migration list together and
retain the original upgrade evidence.

Current tests exercise production adapters and app routes against those databases,
including LINE images, order retry/reload, receipt payments, receiving and stock
transfers. The job restores a synthetic logical dump and compares table digests,
sequence state, schema and permissions, including private configuration and the
archive. It publishes checksums and counts only. Separate recovery checks retain
restricted-reader safety and legacy fingerprint compatibility without importing a
workbook. This does not change production recovery formats or authorize a restore.

`bash tools/native-postgres/verify-accounts.sh` separately checks synthetic private
account configuration, metadata/token separation, runtime/reader denials, constraints,
wrong-target/populated-target refusal, redaction and dump/restore permissions.
No real tokens, records, providers or hosted resource are involved.

The full acceptance workflow retains regression/lint/types, current PostgreSQL,
pooling, accounts, recovery and the credential-free production build.
Parent-owned historical scripts may be
sourced phases, not standalone production commands. Reuse passing evidence where
the delta permits; a failure warrants investigating/rechecking the affected chain.
Detailed older campaign counts are in the [archived verification guide](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/verification.md).

## Compatibility and boundaries

- Use actual application, adapter and HTTP owners with fake external capabilities.
  Characterize defaults, synchronous errors, pending IO, partial failures, provider
  ordering, response loss and retries; do not mock away the behavior under test.
- Preserve money/quantity precision, nullable/empty values, Bangkok calendar rules,
  opaque IDs, stable ordering, public scalar types and LINE state/selection rules.
- Check actual flat-config lint and TypeScript-resolved runtime/type-inclusive
  graphs, browser reachability, cycles and named cross-feature public contracts.
  Keep archived inverse fixtures separate from current physical-source checks.
- Retain [`route-contracts.json`](../../tests/fixtures/route-contracts.json).
  Compare actual API/page paths and methods, response contracts and the build
  manifest; never regenerate fixtures merely to approve an accidental route change.

- Audit packages/env/schema/assets and browser bundles for unintended changes or
  private database strings. Follow the [architecture rules](../architecture/rules.md).

## Documentation-only changes

Verify the diff contains only intended documentation and archived-log changes.
Record commands, source SHA, results and immutable evidence links in the ledger;
keep raw test output in CI artifacts or pinned history rather than growing docs.
Audit every local link,
fragment, renamed path and inbound repository reference, including `AGENTS.md` and
README. Preserve original rules/invariants and map removed history to immutable
commit URLs in [progress](progress.md#historical-document-index). Historical fixture
strings and published PR bodies retain their original text; do not rewrite them.
Record the old/new file/line totals and historical URL tradeoffs. Do not create
synthetic database tests that simply mirror documentation edits.

## Limits of evidence

Offline/fake-provider results do not establish real LINE delivery, Google OAuth,
Drive uploads, Loyverse outcomes, UI visual equivalence, production concurrency,
staff authorization or recovery RTO/RPO. Distinguish local, CI, private-checkpoint
and hosted evidence in the ledger. Production read checks are not a real business
write canary. Follow the separately approved
[maintenance and recovery procedure](../database-migration.md) for live work.


## Product catalogue UAT

Current catalogue/domain/browser/boundary tests are part of `npm test`. The native
PostgreSQL campaign runs `tools/product-uat/postgres.test.cjs` against actual
Orders/Products/HTTP owners on a fresh synthetic clone. The existing
`tools/product-uat/browser.cjs` exercises create/link, duplicate review, lost response,
reload and exact-key replay against a localhost-only app. Use the
[UAT procedure](../database-migration.md#product-master-uat) for target and privacy
limits; Product Master is already released, not an unactivated production feature.
