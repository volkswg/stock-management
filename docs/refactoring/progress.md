# Release and evidence ledger

This is the single current release-status record. Operations, architecture rules,
verification commands and proposed work live in their canonical guides; completed
packets and raw output stay linked in immutable Git history. A source merge is not
a deployment, and a retained receipt is not a new live inspection.

## Latest production release

[PR117](https://github.com/volkswg/stock-management/pull/117) is live on source
`7d18d27689dbe149d1e279472d07061be795f68f`; the merged tree matched
[CI run154](https://github.com/volkswg/stock-management/actions/runs/46260085497).
The app and LINE stayed open. Six availability checks, request guards and the
initial runtime scan passed. Database records, schema and protections stayed
unchanged.

The [PR116](https://github.com/volkswg/stock-management/pull/116) database release
converted `stock_locations.kind` to the `type` enum with labels `shop` and
`warehouse`. Verification covered 55 tables, five sequences, five live API
comparisons, the LINE signature check and restoration of the original firewall.

### Order receiving and Product Master stock — review branch only

The independently authorized receiving stage adds explicit confirmation of saved
Delivered quantities by product and receiving location. Cumulative deltas and
reasoned reversals retain append-only receipt history; Product Master displays
location totals and receipt history. Historical orders, LINE and current monthly
shop calculations are not backfilled or redirected. The new schema/release still
requires separate production approval, fresh recovery and maintenance. See
[operation and limitations](../database-migration.md#order-receiving-and-product-stock)
and [verification](verification.md#order-receiving-acceptance). This feature work
makes no production change. Further egress optimization remains deferred.

## Merged documentation baseline — PR107

[PR107](https://github.com/volkswg/stock-management/pull/107), merged as
`950d31e9ce3e89dd6b76d98762112e4a0787829c`, removed raw test logs from working docs
and preserved an immutable index. Its test-only inverse restores exact historical
doc bytes without changing existing fixtures/assertions. Final head
`5aba8c011d113f7b0280aa6d1467ace4b8ae666a` passed 894 Node + 3 Python locally,
27 focused checks, types/lint and [CI run131](https://github.com/volkswg/stock-management/actions/runs/45540776339).
It did not deploy; the live release remains the PR106 checkpoint above.

This consolidation changes documentation and test-only history reconstruction.
Its exact-commit validation/CI belongs in its PR; it grants no live action.

## Released milestones

| Milestone | Status / retained evidence |
| --- | --- |
| Storage migration and physical cleanup | Complete: native columns/IDs/timestamps, cell/row/lexeme/kind retirement, shared guards and deletedAt. [Earlier milestone index](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/progress.md#database-milestone-index). |
| Native adapters and private accounts | PostgreSQL-only business storage and private Loyverse configuration released. [Original account-transfer packet](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/database-migration.md#private-account-configuration-release); never rerun it as setup. |
| IDs, uploads and row edits | Bill/session/item identities converted; unused purchase reference retired; per-image uploads and row-scoped conflicts released. [Earlier release ledger](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/progress.md). |
| PR98/99 receipt payments | JSONB arrays preserve split tender; old operational table removed. Migration archive and recovery evidence retained. [Rebuild/retirement evidence](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/progress.md#legacy-operational-payment-dependency-cleanup--released-in-pr99). |
| PR100 | Order detail shipment lookup corrected; app released. [Historical evidence](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/progress.md). |
| PR101/102 | Sales/API/browser cleanup and unused integration wrappers released. Private completion receipts verify those releases; old "prepared" wrapper notes are historical. |
| PR103 | Product Master and order-item link/create released as `44ab4ac9e972b180c97fa431fb30bf679861f92c`; private completion receipt recorded 22 November 2026, 19:19 Bangkok. It is not a pending UAT-only feature. |
| PR105 | Pooling fix released as `c66bd976c36f396309037aa3d56d439694598cbe`; transaction 6543/shared pool 4/runtime limit 6. Controlled HTTP/guard checks passed, old sessions drained, system reopened. |
| PR104 (after PR105) | Shop-master IDs and explicit historical/session backfill released as `ffde7cb147e29824f5ff7d9fffe017379712f1c9`; private completion recorded 23 November 2026, 02:15 Bangkok. All53 tables/metadata/four sequences reconciled; original values/revisions/permissions preserved, system reopened. This is not a current data inventory. |
| PR106 | Seller editing/replay compatibility and Cloud workflow released; retained evidence is in its immutable PR and the historical ledger. |

Private receipts remain on the Mac. Do not publish business values, mappings,
tokens, hashes of private datasets, keys or dumps to substantiate this public index.
New auth/RBAC/shop permissions and backup automation remain deferred, not released.

## PostgreSQL schema rehearsal evidence

The eight retired-layout rehearsals run on demand in
[Legacy PostgreSQL acceptance](../../.github/workflows/legacy-postgres-acceptance.yml).
The workflow retains the pinned predecessor tests and writes
`persistence-history.log` plus the exact source SHA to a separate historical
artifact. [Original combined run and timings](https://github.com/volkswg/stock-management/actions/runs/48264628950/job/148166812388#logs)
remain linked. Use the historical workflow for older upgrade paths or old
restore checkpoints, not as production release evidence.

Routine Migration acceptance still builds disposable PostgreSQL from scratch,
tests the current native schema and post-cutover migrations, and runs recovery,
pooling, and account checks. New migration PRs keep their exact upgrade case on
the current production-shaped synthetic predecessor in native acceptance.
This is not a live database comparison or approval to run a migration.

## Historical document index

The original docs below are pinned at the pre-consolidation merge. Each current
path remains; retired sections are replaced by these immutable source links.
Earlier PR text and fixture strings are not rewritten. Old default-branch fragment
links may stop resolving; the exact archived file preserves its former sections.
Malformed historical Markdown may require source view/line links, not an invented
rendered anchor. No Git history or private recovery artifact is deleted.

| Original at immutable base | Current disposition |
| --- | --- |
| [README.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/README.md) | Current entrypoint/configuration, preserved feature workflows; obsolete Sheets setup archived |
| [docs/architecture/README.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/architecture/README.md) | Architecture entrypoint; release status links to this ledger |
| [docs/architecture/rules.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/architecture/rules.md) | Current ownership/dependency/lint rules; obsolete live bridge descriptions retired |
| [docs/architecture/migration-map.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/architecture/migration-map.md) | Current module/table map and active compatibility |
| [docs/architecture/decisions.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/architecture/decisions.md) | Current behavior invariants; historical extraction details archived |
| [docs/architecture/user-authentication-roadmap.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/architecture/user-authentication-roadmap.md) | Planning-only security roadmap, with current storage premise |
| [docs/database-migration.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/database-migration.md) | Active target/configuration/recovery/maintenance/rollback and Cloud procedures |
| [docs/refactoring/roadmap.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/roadmap.md) | Completed versus deferred work, not old release preparation |
| [docs/refactoring/progress.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/progress.md) | Current release/evidence index; earlier full ledgers linked below |
| [docs/refactoring/verification.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/verification.md) | Canonical checks and history boundaries; old run counts archived |
| [docs/movement-migration.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/movement-migration.md) | Current LINE/shop-ID behavior, no Sheets setup |
| [docs/expenses.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/expenses.md) | Current expense/master usage and PostgreSQL storage |
| [docs/shop-stock-adjustments.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/shop-stock-adjustments.md) | Existing monthly ledger workflow with current storage guidance |
| [docs/rich-menu-links.md](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/rich-menu-links.md) | Unchanged opt-in provider/menu procedure |

Earlier removed architecture documents retain their complete
[original consolidation index](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/progress.md#document-consolidation-index)
and [earlier historical index](https://github.com/volkswg/stock-management/blob/950d31e9ce3e89dd6b76d98762112e4a0787829c/docs/refactoring/progress.md#historical-document-index).
Full PR/commit tables, original mapping/hash witnesses and intermediate local/CI
counts remain there; they are not copied back into the current ledger.

## Archived raw test evidence — PR106

Original seller-investigation source: `a299920d3b14246dd7819cb58123d5d49e028fc6`;
baseline: `ffde7cb147e29824f5ff7d9fffe017379712f1c9`. These initial run counts are
distinct from the final PR106 counts above. All14 files and 13 log hashes were
verified before PR107 removed the working copies. The
[original command/hash manifest](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/commands.json)
retains exact commands, restrictions, working directories and exit results.

| Original file (immutable copy) | Command / recorded result |
| --- | --- |
| [base-bill-id.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/base-bill-id.txt) | Isolated `node --test --test-isolation=none tests/bill-identity.test.cjs`: six passed on baseline. |
| [head-bill-id.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/head-bill-id.txt) | Same isolated bill-ID command: six passed on initial seller source. |
| [base-combined-diagnostic.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/base-combined-diagnostic.txt) | Grouped wrapper/bill/user-state/item/reference diagnostic: four failures from shared mock hooks. |
| [head-combined-diagnostic.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/head-combined-diagnostic.txt) | Same grouped diagnostic: reproduced the baseline hook interference. |
| [base-npm-test.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/base-npm-test.txt) | Canonical `npm test`: 875 Node + 3 Python passed; no failed/cancelled/skipped tests. |
| [head-npm-test.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/head-npm-test.txt) | Canonical `npm test`: 885 Node + 3 Python passed; no failed/cancelled/skipped tests. |
| [lint.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/lint.txt) | `npm run lint`: zero errors, two inherited warnings. |
| [typecheck.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/typecheck.txt) | `npm run typecheck`: passed. |
| [isolated-build.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/isolated-build.txt) | `bash tools/migration/verify-build.sh`: passed; unchanged routes, 112 client chunks checked. |
| [order-regressions.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/order-regressions.txt) | Focused seller/UI/shipment/image tests: 33 passed. |
| [prior-sandbox-combined.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/prior-sandbox-combined.txt) | Earlier sandbox diagnostic: execution denied/intermediate failures; not passing evidence. |
| [prior-sandbox-base-npm-test-aborted.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/prior-sandbox-base-npm-test-aborted.txt) | Earlier baseline `npm test`: aborted with SIGTERM; not a completed baseline. |
| [prior-sandbox-head-npm-test-aborted.txt](https://github.com/volkswg/stock-management/blob/a299920d3b14246dd7819cb58123d5d49e028fc6/docs/refactoring/evidence/order-seller/prior-sandbox-head-npm-test-aborted.txt) | Earlier head `npm test`: aborted with SIGTERM; not a completed regression run. |


Aborted/denied runs are not passing evidence. Raw output stays in CI artifacts or
pinned Git, not a growing docs copy. PR107 reduced 27 files/1,185,527 bytes/12,915
lines to 13 files/384,198 bytes/4,332 lines; these are historical PR107 metrics.
The current consolidation's before/after measurements and checks belong in its PR.

## Location-first review sequence (29 November)

PR #115 is retargeted to main with the shared stock-location foundation and Home/
movement references. PR #114 is restacked on #115 and contains receiving plus the
Product detail page. Review/merge/release #115 first, then #114; neither is merged
or released by this preparation. Existing UAT has both schemas already: preserve
its location IDs/settings/receipts and validate adoption instead of reinstalling.
Prior combined test evidence stays linked in the immutable original PR commits;
new independent and stacked validation is reported on the updated PR heads.
Production and existing protected UAT deployment/data remain unchanged.
