"""Exact pre-receiving inverse for historical source reconstruction only."""
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


@lru_cache(maxsize=1)
def edits():
    return json.loads((ROOT / 'tests/fixtures/receiving-before.json').read_text())['edits']


def before_receiving(name, data):
    from unused_compatibility_history import edits as historical_edits, restore
    data = restore(name, data, historical_edits("movement-product-search-feedback-before.json").get(name))
    data = restore(name, data, historical_edits("orders-delivered-shop-badge-before.json").get(name))
    data = restore(name, data, historical_edits("orders-moved-to-shop-before.json").get(name))
    data = restore(name, data, historical_edits("movement-ai-product-exclusion-before.json").get(name))
    data = restore(name, data, historical_edits("postgres-first-ci-before.json").get(name))
    data = restore(name, data, historical_edits("inline-product-name-action-before.json").get(name))
    data = restore(name, data, historical_edits("movement-detail-unlinked-filter-before.json").get(name))
    data = restore(name, data, historical_edits("movement-linked-product-new-tab-before.json").get(name))
    data = restore(name, data, historical_edits("movement-product-master-disclosure-before.json").get(name))
    data = restore(name, data, historical_edits("product-movement-quantity-before.json").get(name))
    data = restore(name, data, historical_edits("product-movement-matches-before.json").get(name))
    data = restore(name, data, historical_edits("movement-product-name-contains-before.json").get(name))
    data = restore(name, data, historical_edits("movement-high-thinking-before.json").get(name))
    data = restore(name, data, historical_edits("orders-product-link-status-before.json").get(name))
    data = restore(name, data, historical_edits("movement-product-visual-search-before.json").get(name))
    data = restore(name, data, historical_edits("movement-product-pagination-before.json").get(name))
    data = restore(name, data, historical_edits("shared-openclaw-client-before.json").get(name))
    data = restore(name, data, historical_edits("sticky-order-quantity-before.json").get(name))
    data = restore(name, data, historical_edits("linked-shipment-edit-before.json").get(name))
    data = restore(name, data, historical_edits("order-detail-photo-size-before.json").get(name))
    data = restore(name, data, historical_edits("order-detail-upload-flow-before.json").get(name))
    data = restore(name, data, historical_edits("order-create-upload-counts-before.json").get(name))
    data = restore(name, data, historical_edits("critical-release-acceptance-before.json").get(name))
    data = restore(name, data, historical_edits("orders-photo-search-icon-before.json").get(name))
    data = restore(name, data, historical_edits("legacy-postgres-ci-before.json").get(name))
    data = restore(name, data, historical_edits("ai-environment-prefix-before.json").get(name))
    data = restore(name, data, historical_edits("shared-dropdown-inset-before.json").get(name))
    data = restore(name, data, historical_edits("orders-single-divider-before.json").get(name))
    data = restore(name, data, historical_edits("paste-movement-item-photo-before.json").get(name))
    data = restore(name, data, historical_edits("orders-openclaw-catalog-before.json").get(name))
    data = restore(name, data, historical_edits("orders-visual-index-before.json").get(name))
    data = restore(name, data, historical_edits("orders-photo-readonly-before.json").get(name))
    data = restore(name, data, historical_edits("legacy-sheets-ci-before.json").get(name))
    data = restore(name, data, historical_edits("orders-image-lookup-before.json").get(name))
    data = restore(name, data, historical_edits("orders-centered-thumbnails-before.json").get(name))
    data = restore(name, data, historical_edits("order-photo-overflow-before.json").get(name))
    data = restore(name, data, historical_edits("confirmed-unused-code-before.json").get(name))
    data = restore(name, data, historical_edits("ci-split-before.json").get(name))
    data = restore(name, data, historical_edits("larger-order-item-previews-before.json").get(name))
    data = restore(name, data, historical_edits("flat-ai-name-button-before.json").get(name))
    data = restore(name, data, historical_edits("ai-name-sparkles-before.json").get(name))
    data = restore(name, data, historical_edits("compact-identification-ai-name-before.json").get(name))
    data = restore(name, data, historical_edits("movement-product-picker-toolbar-before.json").get(name))
    data = restore(name, data, historical_edits("movement-ai-errors-before.json").get(name))
    data = restore(name, data, historical_edits("movement-ai-empty-before.json").get(name))
    data = restore(name, data, historical_edits("movement-ai-production-before.json").get(name))
    data = restore(name, data, historical_edits("movement-ai-before.json").get(name))
    data = restore(name, data, historical_edits("web-movement-item-before.json").get(name))
    data = restore(name, data, historical_edits("ai-product-name-autofill-before.json").get(name))
    data = restore(name, data, historical_edits("ai-product-naming-before.json").get(name))
    data = restore(name, data, historical_edits("orders-list-photo-preview-before.json").get(name))
    data = restore(name, data, historical_edits("movement-larger-photo-comparison-before.json").get(name))
    data = restore(name, data, historical_edits("movement-product-picker-thumbnails-before.json").get(name))
    data = restore(name, data, historical_edits("order-linked-product-new-tab-before.json").get(name))
    data = restore(name, data, historical_edits("orders-delivery-status-filter-before.json").get(name))
    data = restore(name, data, historical_edits("orders-delivery-status-badges-before.json").get(name))
    data = restore(name, data, historical_edits("unlink-product-movement-before.json").get(name))
    data = restore(name, data, historical_edits("linked-movement-photos-before.json").get(name))
    data = restore(name, data, historical_edits("linked-movement-quantity-before.json").get(name))
    data = restore(name, data, historical_edits("product-linked-movements-before.json").get(name))
    data = restore(name, data, historical_edits("movement-identification-badge-before.json").get(name))
    data = restore(name, data, historical_edits("orders-shared-cards-before.json").get(name))
    data = restore(name, data, historical_edits("employees-mobile-before.json").get(name))
    data = restore(name, data, historical_edits("movement-navigation-before.json").get(name))
    data = restore(name, data, historical_edits("delivery-before-identification.json").get(name))
    data = restore(name, data, historical_edits("movement-destination-before.json").get(name))
    data = restore(name, data, historical_edits("movement-packed-before.json").get(name))
    data = restore(name, data, historical_edits("multi-date-work-logs-before.json").get(name))
    data = restore(name, data, historical_edits("mobile-orders-delivery-before.json").get(name))
    data = restore(name, data, historical_edits("thumbnail-previews-before.json").get(name))
    data = restore(name, data, historical_edits("stock-transfer-before.json").get(name))
    edit = edits().get(name)
    if not edit:
        return data
    assert data is not None and sha256(data).hexdigest() == edit['afterSha256'], name
    lines = data.decode().splitlines(keepends=True)
    for delta in reversed(edit['inverse']):
        lines[delta['start']:delta['start'] + delta['count']] = [delta['before']]
    result = ''.join(lines).encode()
    assert sha256(result).hexdigest() == edit['beforeSha256'], name
    return result
