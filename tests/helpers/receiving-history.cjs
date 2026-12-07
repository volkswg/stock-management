/* eslint-disable @typescript-eslint/no-require-imports -- Bounded inverse for immutable pre-receiving witnesses only. */
const fs = require('node:fs'), assert = require('node:assert/strict'), { createHash } = require('node:crypto');
function restore(name, data, fixture) {
  const edit = JSON.parse(fs.readFileSync('tests/fixtures/' + fixture)).edits[name];
  if (!edit) return data;
  const hash = value => createHash('sha256').update(value).digest('hex');
  assert.equal(data === null ? null : hash(data), edit.afterSha256, name);
  const lines = data === null ? [] : data.toString().split(/(?<=\n)/);
  for (const delta of [...edit.inverse].reverse()) lines.splice(delta.start, delta.count, delta.before);
  const result = Buffer.from(lines.join(''));
  assert.equal(hash(result), edit.beforeSha256, name);
  return result;
}
exports.beforeReceiving = (name, data) => {
  data = restore(name, data, 'ci-split-before.json');
  data = restore(name, data, 'larger-order-item-previews-before.json');
  data = restore(name, data, 'flat-ai-name-button-before.json');
  data = restore(name, data, 'ai-name-sparkles-before.json');
  data = restore(name, data, 'compact-identification-ai-name-before.json');
  data = restore(name, data, 'movement-product-picker-toolbar-before.json');
  data = restore(name, data, 'movement-ai-errors-before.json');
  data = restore(name, data, 'movement-ai-empty-before.json');
  data = restore(name, data, 'movement-ai-production-before.json');
  data = restore(name, data, 'movement-ai-before.json');
  data = restore(name, data, 'web-movement-item-before.json');
  data = restore(name, data, 'ai-product-name-autofill-before.json');
  data = restore(name, data, 'ai-product-naming-before.json');
  data = restore(name, data, 'orders-list-photo-preview-before.json');
  data = restore(name, data, 'movement-larger-photo-comparison-before.json');
  data = restore(name, data, 'movement-product-picker-thumbnails-before.json');
  data = restore(name, data, 'order-linked-product-new-tab-before.json');
  data = restore(name, data, 'orders-delivery-status-filter-before.json');
  data = restore(name, data, 'orders-delivery-status-badges-before.json');
  data = restore(name, data, 'unlink-product-movement-before.json');
  data = restore(name, data, 'linked-movement-photos-before.json');
  data = restore(name, data, 'linked-movement-quantity-before.json');
  data = restore(name, data, 'product-linked-movements-before.json');
  data = restore(name, data, 'movement-identification-badge-before.json');
  data = restore(name, data, 'orders-shared-cards-before.json');
  data = restore(name, data, 'employees-mobile-before.json');
  data = restore(name, data, 'movement-navigation-before.json');
  data = restore(name, data, 'delivery-before-identification.json');
  data = restore(name, data, 'movement-destination-before.json');
  data = restore(name, data, 'movement-packed-before.json');
  data = restore(name, data, 'multi-date-work-logs-before.json');
  data = restore(name, data, 'mobile-orders-delivery-before.json');
  data = restore(name, data, 'thumbnail-previews-before.json');
  return restore(name, restore(name, data, 'stock-transfer-before.json'), 'receiving-before.json');
};
