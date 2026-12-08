// Only retired worksheet and migration behavior. Keep mixed PostgreSQL,
// recovery, provider guard and shared contract tests in release acceptance.
export const sheetsOnly = Object.freeze([
  'database-migration.test.mjs',
  'hr-worksheets.test.mjs',
  'inventory-worksheets.test.mjs',
  'orders-sheet-types.test.mjs',
  'postgres-legacy-create.test.mjs',
  'remaining-worksheets.test.mjs',
  'sales-worksheet-boundaries.test.mjs',
  'sales-worksheets.test.mjs',
  'user-state-worksheet.test.mjs',
  'worksheet-boundaries.test.mjs',
  'worksheet-ownership.test.mjs',
]);

export function selectHistoricalTests(files, scope) {
  if (!['postgres-release', 'sheets-history'].includes(scope)) throw Error('Unknown historical test scope');
  const discovered = new Set(files.filter(file => file.endsWith('.test.mjs')));
  for (const file of sheetsOnly) {
    if (!discovered.has(file)) throw Error(`Missing archived Sheets witness: ${file}`);
  }
  const selected = [...discovered].filter(file => sheetsOnly.includes(file) === (scope === 'sheets-history')).sort();
  if (!selected.length) throw Error(`No historical tests selected for ${scope}`);
  return selected.map(file => `tests/${file}`);
}
