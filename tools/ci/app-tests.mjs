import { spawnSync } from 'node:child_process';

// Current-source fixtures only. The canonical acceptance runner remains
// responsible for archival source reconstruction and database acceptance.
const suites = [
  ['tools/ci/database-scope.test.mjs'],
  ['tests/native-postgres/scoped-order-pagination.test.mjs', 'tests/native-postgres/order-page-size.test.mjs',
    'tests/native-postgres/order-list-pagination.test.mjs', 'tests/native-postgres/order-quantity-comparison.test.mjs'],
  ['tests/native-postgres/order-seller-ui.test.mjs', 'tests/native-postgres/order-detail-shipment.test.cjs',
    'tests/native-postgres/order-image-uploads.test.mjs'],
  ['tests/native-postgres/product-catalogue-ui.test.mjs', 'tests/native-postgres/product-master-page.test.mjs',
    'tests/native-postgres/receiving-ui.test.mjs'],
  ['tests/native-postgres/work-logs.test.cjs', 'tests/native-postgres/movement-ai.test.cjs',
    'tests/native-postgres/sales-naming.test.cjs'],
  ['tests/native-postgres/contracts.test.mjs', 'tests/native-postgres/api-fields.test.cjs',
    'tests/postgres-browser-keys.test.mjs', 'tools/cloud/workflow.test.mjs'],
];

for (const files of suites) {
  const result = spawnSync(process.execPath, ['--test', ...files], {
    env: { PATH: process.env.PATH, CI: '1' }, stdio: 'inherit',
  });
  if (result.error || result.status !== 0) {
    console.error('App regression checks failed or could not start.');
    process.exitCode = result.status || 1;
    break;
  }
}
