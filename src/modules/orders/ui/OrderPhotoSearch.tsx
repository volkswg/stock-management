'use client';

import {useEffect, useRef, useState} from 'react';
import {Alert, Button, Image} from 'antd';
import type {Product} from '@/modules/products/contracts';
import {drivePhotoPreview} from '@/shared/lib/drive-photo-preview';
import styles from './orderItemCatalogue.module.css';

export type OrderPhotoMatch = Pick<Product, 'id' | 'productCode' | 'productName' | 'variant' | 'imageUrl'>;
type Props = {
 orderId: string;
 itemId: string;
 revision: string;
 selectedId?: string;
 disabled: boolean;
 onSelect: (product: OrderPhotoMatch) => void;
};
const fallback = 'Photo matching is unavailable. Search by code or name.';

function isMatch(value: unknown): value is OrderPhotoMatch {
 if (!value || typeof value !== 'object') return false;
 const product = value as Partial<OrderPhotoMatch>;
 return typeof product.id === 'string' && typeof product.productCode === 'string' &&
  typeof product.productName === 'string' && typeof product.variant === 'string' && typeof product.imageUrl === 'string';
}

export function OrderPhotoSearch({orderId,itemId,revision,selectedId,disabled,onSelect}:Props) {
 const path = `/api/orders/${encodeURIComponent(orderId)}/items/${encodeURIComponent(itemId)}/product-suggestion`;
 const [enabled,setEnabled] = useState(false);
 const [busy,setBusy] = useState(false);
 const [matches,setMatches] = useState<OrderPhotoMatch[]>();
 const [error,setError] = useState('');
 const active = useRef<AbortController|null>(null);

 useEffect(() => {
  const controller = new AbortController();
  void fetch(path,{cache:'no-store',signal:controller.signal})
   .then(async response => response.ok && (await response.json()).enabled === true)
   .then(available => {if (!controller.signal.aborted) setEnabled(available);})
   .catch(() => {if (!controller.signal.aborted) setEnabled(false);});
  return () => {
   controller.abort();
   active.current?.abort();
   active.current = null;
  };
 },[path]);

 async function search() {
  if (!enabled || disabled || active.current) return;
  const controller = new AbortController();
  active.current = controller;
  setBusy(true);
  setError('');
  setMatches(undefined);
  try {
   const response = await fetch(path,{method:'POST',headers:{'If-Match':`"${revision}"`},cache:'no-store',signal:controller.signal});
   const data = await response.json();
   if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : fallback);
   if (!Array.isArray(data.suggestions) || !data.suggestions.every(isMatch)) throw new Error(fallback);
   if (!controller.signal.aborted) setMatches(data.suggestions);
  } catch (error) {
   if (!controller.signal.aborted) setError(error instanceof Error ? error.message : fallback);
  } finally {
   if (active.current === controller) {
    active.current = null;
    setBusy(false);
   }
  }
 }

 if (!enabled) return null;
 return <div className={styles.photoSearch}>
  <Button htmlType="button" disabled={disabled} loading={busy} onClick={() => void search()}>Find product from photo</Button>
  {error ? <Alert type="warning" showIcon title={error}/> : null}
  {matches && (matches.length ? <div className={styles.photoMatches} aria-label="Suggested products" role="group">
   {matches.map(product => {
    const photo = drivePhotoPreview(product.imageUrl,96).preview;
    const label = [product.productCode,product.productName,product.variant].filter(Boolean).join(' · ');
    return <Button key={product.id} htmlType="button" className={styles.photoMatch}
     disabled={disabled} aria-pressed={selectedId === product.id}
     type={selectedId === product.id ? 'primary' : 'default'} onClick={() => onSelect(product)}>
     {photo ? <Image src={photo} width={44} height={44} preview={false} alt=""/> : null}
     <span>{label}</span>
    </Button>;
   })}
  </div> : <Alert type="info" showIcon title="No photo match. Search by code or name." />)}
 </div>;
}
