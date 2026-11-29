/* eslint-disable @typescript-eslint/no-require-imports -- Browser-safe preview URL ownership. */
require('../helpers/postgres-runtime.cjs');
const test=require('node:test'),assert=require('node:assert/strict');
const {productReferenceUrls}=require('../../src/modules/inventory/product-reference-url.ts');

test('only recognized Drive file links go to the thumbnail and file viewer',()=>{
  const result={preview:'https://drive.google.com/thumbnail?id=FILE_x-1&sz=w600',driveViewer:'https://drive.google.com/file/d/FILE_x-1/view'};
  for(const path of ['/file/d/FILE_x-1/view','/file/u/0/d/FILE_x-1/view','/open?id=FILE_x-1','/uc?id=FILE_x-1&export=view','/thumbnail?id=FILE_x-1&sz=w400'])
    assert.deepEqual(productReferenceUrls('https://drive.google.com'+path),result);
});

test('preserve Drive resource keys and drop unrelated viewer query parameters',()=>{
  assert.deepEqual(productReferenceUrls('https://drive.google.com/file/d/FILE_x-1/view?usp=sharing&resourcekey=0-PRIVATE'),{
    preview:'https://drive.google.com/thumbnail?id=FILE_x-1&sz=w600&resourcekey=0-PRIVATE',
    driveViewer:'https://drive.google.com/file/d/FILE_x-1/view?resourcekey=0-PRIVATE',
  });
});

test('direct images and non-file or lookalike URLs do not gain an Open in Drive link',()=>{
  for(const source of [
    '/product-uat-demo.svg', 'https://images.example.test/photo.jpg?id=FILE_1',
    'https://drive.google.com.evil.test/open?id=FILE_1','https://fake@drive.google.com/open?id=FILE_1',
    'https://drive.google.com:444/open?id=FILE_1','http://drive.google.com/open?id=FILE_1',
    'https://drive.google.com/drive/folders/FILE_1','https://drive.google.com/open?id=not%2Fvalid',
  ])assert.deepEqual(productReferenceUrls(source),{preview:source});
});
