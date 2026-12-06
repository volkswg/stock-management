import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(file, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {fileName: file, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  }}).outputText;
  vm.runInNewContext(code, {exports, require(name) {
    assert.ok(Object.hasOwn(imports, name), `Unexpected dependency ${name}`);
    return imports[name];
  }});
  return exports;
}

const comparison = load('src/modules/orders/ui/orderQuantityComparison.ts');
const jsx = (type, props) => ({type, props});
const {OrderQuantityStatus} = load('src/modules/orders/ui/OrderQuantityStatus.tsx', {
  'react/jsx-runtime': {jsx, jsxs: jsx}, antd: {Progress: 'Progress', Tag: 'Tag'},
  './orderQuantityComparison': comparison, './orderQuantityStatus.module.css': {},
});

test('list comparisons and detail status agree for matched, short, and extra quantities', () => {
  for (const [delivered, state, label] of [[10, 'matched', 'Matched'], [6, 'partial', 'Short'], [15, 'exceeds', 'Extra']]) {
    const result = comparison.compareOrderQuantities(delivered, 10);
    assert.deepEqual({...result}, {state, label, delivered, quoted: 10});
    const detail = OrderQuantityStatus({deliveredQuantity: delivered, quoteQuantity: 10});
    assert.equal(detail.props['data-state'], state);
    assert.equal(detail.props.children[1].props.children, label);
    assert.equal(detail.props.children[2].props.percent, Math.min(delivered * 10, 100));
  }
});

test('no matched/short/extra status for missing, zero, negative, or non-integer quantities', () => {
  for (const [delivered, quoted] of [[null, 10], [10, null], [0, 10], [10, 0], [-1, 10], [10, -1], [1.5, 10], [10, 1.5], [NaN, 10], [10, Infinity]]) {
    assert.equal(comparison.compareOrderQuantities(delivered, quoted), null);
    assert.equal(OrderQuantityStatus({deliveredQuantity: delivered, quoteQuantity: quoted}), null);
  }
});
