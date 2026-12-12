import { noDynamicServerBypass } from './orders-boundaries.mjs';
const scopes = {
  'src/modules/inventory/receiving-contracts.ts': [],
  'src/modules/inventory/domain/receiving.ts': ['../receiving-contracts'],
  'src/modules/inventory/application/ports/receiving.ts': ['../../receiving-contracts'],
  'src/modules/inventory/application/receiving.ts': ['./ports/receiving', '../receiving-contracts', '../domain/receiving'],
  'src/modules/inventory/infrastructure/postgres/receiving.ts': ['server-only', '@/infrastructure/persistence/postgres/database', '@/infrastructure/persistence/postgres/text', '../../application/ports/receiving', '../../receiving-contracts', '../../domain/receiving', './stock-position'],
  'src/modules/inventory/receiving-server.ts': ['server-only', './application/receiving', './infrastructure/postgres/receiving', './domain/receiving'],
  'src/modules/inventory/receiving-browser.ts': ['./receiving-contracts'],
  'src/modules/inventory/ui/ReceivingLocationForm.tsx': ['react', 'antd', '../receiving-browser', '../receiving-contracts'],
  'src/modules/inventory/ui/OrderReceivingPanel.tsx': ['react', 'antd', '../receiving-browser', '../receiving-contracts', './ReceivingLocationForm'],
  'src/modules/products/ui/ProductDetailPage.tsx': ['react', '@ant-design/icons', 'antd', '../contracts', '../browser', './productMaster.module.css', '@/modules/inventory/ui/ProductReceiptStock', '@/modules/inventory/ui/ProductLinkedMovements', '@/shared/lib/drive-photo-preview'],
  'src/modules/inventory/ui/ProductLinkedMovements.tsx': ['react', 'antd', 'dayjs', 'dayjs/plugin/utc', '@/shared/lib/drive-photo-preview', '../transfer-browser', '../transfer-contracts', './linkedMovements.module.css', './ProductMovementSuggestions'],
  'src/modules/inventory/ui/ProductReceiptStock.tsx': ['react', 'antd', '../receiving-browser', '../receiving-contracts', './ProductInventoryPositions'],
};
export const receivingBoundaries = Object.entries(scopes).map(([file, paths]) => ({
  files: [file],
  rules: {
    'no-restricted-imports': ['error', { patterns: [{ regex: paths.length ? `^(?!(?:${paths.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$).+` : '.+', message: 'Receiving uses its own ports and browser contracts; SQL stays in the scoped adapter.' }] }],
    'no-restricted-syntax': [...noDynamicServerBypass, { selector: 'ExportAllDeclaration', message: 'Keep receiving exports named.' }],
    ...(/\/(application|domain)\//.test(file) ? { 'no-restricted-globals': ['error', 'process', 'Buffer', 'fetch', 'Date', 'crypto', 'performance'] } : {}),
  },
}));
