'use client';

import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Image, Modal, Space, Tag, Typography } from 'antd';
import { drivePhotoPreview } from '@/shared/lib/drive-photo-preview';
import type { ProductMovementMatch, ProductMovementSearch } from '../movement-ai-contracts';
import type { TransferCommand, TransferReview } from '../transfer-contracts';
import {
  pendingTransfer, readProductMovementSearchAvailability, readTransfer, retryTransfer, saveTransfer, searchProductMovements, transferPath,
} from '../transfer-browser';
import styles from './linkedMovements.module.css';

type ProductReference = { name: string; imageUrl: string };
type Review = { match: ProductMovementMatch } & (
  { kind: 'checking' } | { kind: 'ready'; transfer: TransferReview } |
  { kind: 'retry'; message: string } | { kind: 'blocked'; message: string }
);

function savedLink(path: string, productId: string, match: ProductMovementMatch) {
  const pending = pendingTransfer(path);
  if (!pending) return false;
  const command: Partial<TransferCommand> | null = JSON.parse(pending.body);
  if (command?.mode !== 'link' || command.productId !== productId || command.revision !== match.revision) {
    throw new Error('A different change needs review. Open the movement to check its saved request.');
  }
  return true;
}

const movementHref = (match: ProductMovementMatch) =>
  `/movements/${encodeURIComponent(match.movementId)}?${new URLSearchParams({shop: match.shopKey})}`;
const quantityText = (quantity: string | null) => quantity ? `Qty ${quantity}` : 'Quantity not set';

export function ProductMovementSuggestions({productId, product, onLinked}: {
  productId: string; product: ProductReference; onLinked: () => void;
}) {
  const [enabled, setEnabled] = useState(false);
  const [result, setResult] = useState<ProductMovementSearch>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<Review>();
  const [saving, setSaving] = useState(false);
  const searchRequest = useRef<AbortController | null>(null);
  const linkFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void readProductMovementSearchAvailability(productId, controller.signal).then(data => {
      if (!controller.signal.aborted) setEnabled(data.enabled === true);
    }).catch(() => {
      if (!controller.signal.aborted) setEnabled(false);
    });
    return () => {
      controller.abort();
      searchRequest.current?.abort();
      searchRequest.current = null;
    };
  }, [productId]);

  async function scan(before: string | null) {
    if (searchRequest.current || linkFlight.current) return;
    const controller = new AbortController();
    searchRequest.current = controller;
    setSearching(true);
    setError('');
    try {
      const page = await searchProductMovements(productId, before, controller.signal);
      if (controller.signal.aborted) return;
      setResult(previous => {
        if (!before || !previous) return page;
        const matches = new Map(previous.matches.map(match => [match.itemId, match]));
        for (const match of page.matches) matches.set(match.itemId, match);
        return {...page, matches: [...matches.values()].sort((a, b) => b.score - a.score),
          scanned: previous.scanned + page.scanned, unavailablePhotos: previous.unavailablePhotos + page.unavailablePhotos,
          referenceCount: page.referenceCount || previous.referenceCount};
      });
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not search movement photos.');
    } finally {
      if (searchRequest.current === controller) {
        searchRequest.current = null;
        setSearching(false);
      }
    }
  }

  async function openReview(match: ProductMovementMatch) {
    if (linkFlight.current) return;
    linkFlight.current = true;
    setReview({match, kind: 'checking'});
    const path = transferPath(match.movementId, match.itemId);
    try {
      if (savedLink(path, productId, match)) {
        setReview({match, kind: 'retry', message: 'Retry the saved link to check its result.'});
        return;
      }
      const {review: transfer} = await readTransfer(path);
      if (transfer.productId !== null || transfer.revision !== match.revision || (transfer.last && transfer.last.reversesId === null)) {
        setReview({match, kind: 'blocked', message: 'This movement changed. Search again before linking it.'});
      } else setReview({match, kind: 'ready', transfer});
    } catch (e) {
      setReview({match, kind: 'blocked', message: e instanceof Error ? e.message : 'Could not review this movement item.'});
    } finally {
      linkFlight.current = false;
    }
  }

  async function confirmLink() {
    if (!review || (review.kind !== 'ready' && review.kind !== 'retry') || linkFlight.current) return;
    const match = review.match;
    const path = transferPath(match.movementId, match.itemId);
    linkFlight.current = true;
    setSaving(true);
    try {
      if (review.kind === 'retry' && !savedLink(path, productId, match)) throw new Error('The saved link is unavailable. Search again.');
      const saved = review.kind === 'retry' ? await retryTransfer(path) : await saveTransfer(path, {
        mode: 'link', productId, revision: review.transfer.revision, expectedPostingId: review.transfer.last?.id ?? null,
      });
      if (saved.review.productId !== productId) throw new Error('Could not verify the product link. Open the movement to review it.');
      setResult(previous => previous && {...previous, matches: previous.matches.filter(row => row.itemId !== match.itemId)});
      setReview(undefined);
      onLinked();
    } catch (e) {
      let message = e instanceof Error ? e.message : 'Could not link the movement.';
      let retry = false;
      try { retry = savedLink(path, productId, match); }
      catch { message = 'A saved change needs review. Open the movement to check it.'; }
      setReview({match, kind: retry ? 'retry' : 'blocked', message});
    } finally {
      linkFlight.current = false;
      setSaving(false);
    }
  }

  if (!enabled) return null;
  return <section className={styles.content} aria-label="AI movement matches">
    <Space wrap>
      <Button loading={searching && !result} disabled={searching || !!review} onClick={() => void scan(null)}>
        {result ? 'Search again' : 'Find matching movements'}
      </Button>
      {result?.nextBefore ? <Button loading={searching} disabled={!!review} onClick={() => void scan(result.nextBefore)}>Search more</Button> : null}
    </Space>
    {error ? <Alert showIcon type="warning" title={error}/> : null}
    {result ? <Typography.Text type="secondary" aria-live="polite">
      {result.scanned} movement {result.scanned === 1 ? 'item' : 'items'} checked
      {result.referenceCount ? ` · ${result.referenceCount} reference ${result.referenceCount === 1 ? 'photo' : 'photos'}` : ''}
      {result.unavailablePhotos ? ` · ${result.unavailablePhotos} photos unavailable` : ''}
    </Typography.Text> : null}
    {result?.matches.length ? <ul className={styles.list} aria-label="Possible movement matches">
      {result.matches.map(match => <li className={styles.row} key={match.itemId}>
        <div className={styles.identity}>
          <Image alt="Movement item photo" className={styles.photo} width={64} height={64}
            src={drivePhotoPreview(match.imageUrl, 160).preview} loading="lazy"
            preview={{src: drivePhotoPreview(match.imageUrl, 900).preview}}/>
          <div className={styles.route}>
            <Typography.Text strong>{match.from || 'Unknown source'} → {match.to || 'Unknown destination'}</Typography.Text>
            <div className={styles.details}>
              <Typography.Text type="secondary">{match.movementId}</Typography.Text>
              <Typography.Text>{quantityText(match.quantity)}</Typography.Text>
            </div>
          </div>
        </div>
        <Tag color={match.score >= 75 ? 'success' : 'default'}>{match.score >= 75 ? 'Strong match' : 'Possible match'}</Tag>
        <div className={styles.actions}>
          <Button className={styles.open} href={movementHref(match)}>Open movement</Button>
          <Button className={styles.open} disabled={searching || !!review} onClick={() => void openReview(match)}>Review match</Button>
        </div>
      </li>)}
    </ul> : result ? <Alert type="info" showIcon title={result.nextBefore ? 'No possible matches yet. Search more to check other items.' : 'No possible matches found.'}/> : null}
    {review ? <Modal open title="Link this movement item?" okText={review.kind === 'retry' ? 'Retry saved link' : 'Link item'}
      okButtonProps={{disabled: review.kind === 'checking' || review.kind === 'blocked'}} confirmLoading={saving}
      closable={!saving} cancelButtonProps={{disabled:saving}}
      onCancel={() => { if (!linkFlight.current) setReview(undefined); }} onOk={() => void confirmLink()}>
      <div className={styles.content}>
        <Typography.Text>Confirm the match for {product.name}. This photo can serve as another reference angle in future searches.</Typography.Text>
        <Typography.Text strong>{quantityText(review.match.quantity)}</Typography.Text>
        <Space wrap size="middle">
          <Image alt="Product Master reference photo" width={128} height={128} className={styles.photo} src={drivePhotoPreview(product.imageUrl, 400).preview}/>
          <Image alt="Suggested movement photo" width={128} height={128} className={styles.photo} src={drivePhotoPreview(review.match.imageUrl, 400).preview}/>
        </Space>
        {review.kind === 'retry' || review.kind === 'blocked' ? <Alert showIcon type="warning" title={review.message}/> : null}
      </div>
    </Modal> : null}
  </section>;
}
