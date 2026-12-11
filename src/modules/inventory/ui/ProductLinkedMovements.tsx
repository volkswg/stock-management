'use client';

import {useEffect, useRef, useState} from 'react';
import {Alert, Button, Empty, Image, Modal, Spin, Tag, Typography} from 'antd';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import {drivePhotoPreview} from '@/shared/lib/drive-photo-preview';
import type {ProductLinkedMovement, TransferCommand, TransferReview} from '../transfer-contracts';
import {pendingTransfer, readProductLinkedMovements, readTransfer, retryTransfer, saveTransfer, transferPath} from '../transfer-browser';
import {ProductMovementSuggestions} from './ProductMovementSuggestions';
import styles from './linkedMovements.module.css';

dayjs.extend(utc);
const bangkok = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok',
});

function PackingDate({value}: {value: string | null}) {
  const date = dayjs.utc(value);
  return date.isValid() ? <time dateTime={date.toISOString()}>{bangkok.format(date.toDate())} (Bangkok)</time> : 'Packing date unavailable';
}

function MovementPhoto({source}: {source: string | null}) {
  const [failed, setFailed] = useState(false);
  const url = source ?? '';
  const thumbnail = drivePhotoPreview(url, 160).preview;
  if (!thumbnail || failed) return <span className={styles.noPhoto}>{source ? 'Photo unavailable' : 'No photo'}</span>;
  return <Image alt="Movement item photo" className={styles.photo} width={64} height={64} loading="lazy"
    src={thumbnail} onError={() => setFailed(true)} preview={{src: drivePhotoPreview(url, 900).preview}}/>;
}

type UnlinkCheck = {kind: 'ready'; review: TransferReview} | {kind: 'retry' | 'blocked'; message: string};
const movementHref = (row: ProductLinkedMovement) =>
  `/movements/${encodeURIComponent(row.movementId)}?${new URLSearchParams({shop: row.shopKey})}`;

function hasPendingUnlink(path: string, productId: string) {
  const pending = pendingTransfer(path);
  if (!pending) return false;
  const command: Partial<TransferCommand> | null = JSON.parse(pending.body);
  if (command?.mode !== 'unlink' || command.expectedProductId !== productId) {
    throw new Error('A different movement change needs review. Open the movement to check it first.');
  }
  return true;
}

export function ProductLinkedMovements({productId, matchProduct}: {productId: string; matchProduct?: {name:string; imageUrl:string}}) {
  const [rows, setRows] = useState<ProductLinkedMovement[]>([]);
  const [totalQuantity, setTotalQuantity] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [request, setRequest] = useState<{before?: string}>({});
  const [busy, setBusy] = useState(true);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState(false);
  const [unlinkItem, setUnlinkItem] = useState<ProductLinkedMovement | null>(null);
  const [unlinkCheck, setUnlinkCheck] = useState<UnlinkCheck>();
  const [unlinkBusy, setUnlinkBusy] = useState(false);
  const unlinkFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void readProductLinkedMovements(productId, request.before, controller.signal).then(({linkedMovements}) => {
      if (controller.signal.aborted) return;
      setAvailable(linkedMovements !== null);
      setRows(previous => request.before ? [...previous, ...(linkedMovements?.records ?? [])] : linkedMovements?.records ?? []);
      if (!request.before) setTotalQuantity(linkedMovements?.totalQuantity ?? null);
      setCursor(linkedMovements?.nextBefore ?? null);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [productId, request]);

  function load(before?: string) {
    setError(false);
    setBusy(true);
    setRequest({before});
  }

  async function checkUnlink(row: ProductLinkedMovement) {
    if (busy || unlinkFlight.current) return;
    unlinkFlight.current = true;
    setUnlinkItem(row);
    setUnlinkCheck(undefined);
    setUnlinkBusy(true);
    const path = transferPath(row.movementId, row.itemId);
    try {
      if (hasPendingUnlink(path, productId)) {
        setUnlinkCheck({kind: 'retry', message: 'A previous unlink needs confirmation. Retry the saved request to check its result.'});
        return;
      }
      const {review} = await readTransfer(path);
      if (review.productId !== productId) {
        setUnlinkCheck({kind: 'blocked', message: 'This item is no longer linked to this product. Refresh the product to update the list.'});
      } else if (review.last && review.last.reversesId === null) {
        setUnlinkCheck({kind: 'blocked', message: 'Reverse the posted stock transfer on the movement before unlinking this item.'});
      } else setUnlinkCheck({kind: 'ready', review});
    } catch (e) {
      setUnlinkCheck({kind: 'blocked', message: e instanceof Error ? e.message : 'Could not check this movement item.'});
    } finally {
      unlinkFlight.current = false;
      setUnlinkBusy(false);
    }
  }

  async function confirmUnlink() {
    if (!unlinkItem || !unlinkCheck || unlinkCheck.kind === 'blocked' || unlinkFlight.current) return;
    const path = transferPath(unlinkItem.movementId, unlinkItem.itemId);
    unlinkFlight.current = true;
    setUnlinkBusy(true);
    try {
      if (unlinkCheck.kind === 'retry') {
        if (!hasPendingUnlink(path, productId)) throw new Error('No saved unlink request remains. Refresh the product to check the link.');
        await retryTransfer(path);
      } else if (unlinkCheck.kind === 'ready') {
        const {review} = unlinkCheck;
        await saveTransfer(path, {mode: 'unlink', expectedProductId: productId,
          revision: review.revision, expectedPostingId: review.last?.id ?? null});
      }
      setRows(previous => previous.filter(row => row.itemId !== unlinkItem.itemId));
      setTotalQuantity(null);
      setUnlinkItem(null);
      load();
    } catch (e) {
      let message = e instanceof Error ? e.message : 'Could not unlink this movement item.';
      let retry = false;
      try { retry = hasPendingUnlink(path, productId); }
      catch { message = 'A saved movement change needs review. Open the movement to check it first.'; }
      setUnlinkCheck({kind: retry ? 'retry' : 'blocked', message});
    } finally {
      unlinkFlight.current = false;
      setUnlinkBusy(false);
    }
  }

  return <div className={styles.content}>
    {matchProduct ? <ProductMovementSuggestions productId={productId} product={matchProduct} onLinked={() => load()}/> : null}
    <Typography.Text type="secondary">Items linked to this product, whether or not their stock transfer has been posted.</Typography.Text>
    {available && totalQuantity !== null ? <div className={styles.total}>
      <Typography.Text type="secondary">Total linked quantity</Typography.Text>
      <Typography.Text strong>{totalQuantity}</Typography.Text>
    </div> : null}
    {error ? <Alert showIcon type="error" title="Could not load linked movement items."
      action={<Button size="small" onClick={() => load(request.before)}>Retry</Button>}/> : null}
    {!available ? <Alert showIcon type="info" title="Movement links are unavailable."/> : null}
    {rows.length > 0 ? <ul className={styles.list} aria-label="Linked movement items">
      {rows.map(row => <li className={styles.row} key={row.itemId}>
        <div className={styles.identity}>
          <MovementPhoto key={row.imageUrl ?? ''} source={row.imageUrl}/>
          <div className={styles.route}>
            <Typography.Text strong>{row.from || 'Unknown source'} → {row.to || 'Unknown destination'}</Typography.Text>
            <Typography.Text type="secondary"><PackingDate value={row.packingDate}/></Typography.Text>
          </div>
        </div>
        <div className={styles.details}>
          <Typography.Text>{row.quantity === null ? 'Quantity not set' : `Qty ${row.quantity}`}</Typography.Text>
          <Tag color={row.delivered ? 'success' : 'default'}>{row.delivered ? 'Delivered' : 'Not delivered'}</Tag>
        </div>
        <div className={styles.actions}>
          <Button className={styles.open} href={movementHref(row)}>Open movement</Button>
          <Button className={styles.open} danger disabled={busy} onClick={() => void checkUnlink(row)}>Unlink</Button>
        </div>
      </li>)}
    </ul> : !busy && !error && available ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No movement items linked to this product yet."/> : null}
    {busy && rows.length === 0 ? <Spin aria-label="Loading linked movement items"/> : null}
    {cursor && !error ? <Button className={styles.more} loading={busy} onClick={() => load(cursor)}>Load older movements</Button> : null}
    {unlinkItem ? <Modal open title="Unlink this movement item?"
      okText={unlinkCheck?.kind === 'retry' ? 'Retry saved unlink' : 'Unlink item'}
      okButtonProps={{danger: true, disabled: !unlinkCheck || unlinkCheck.kind === 'blocked'}}
      confirmLoading={unlinkBusy} closable={!unlinkBusy} cancelButtonProps={{disabled: unlinkBusy}}
      onCancel={() => {if (!unlinkBusy) setUnlinkItem(null);}} onOk={() => void confirmUnlink()}>
      <div className={styles.content}>
        <Typography.Text>This removes the product link only. The movement, photo and quantity stay unchanged, and no stock is moved.</Typography.Text>
        {unlinkCheck && unlinkCheck.kind !== 'ready' ? <Alert showIcon
          type={unlinkCheck.kind === 'retry' ? 'warning' : 'error'} title={unlinkCheck.message}/> : null}
        {unlinkCheck?.kind === 'blocked' ? <Button href={movementHref(unlinkItem)}>Open movement</Button> : null}
      </div>
    </Modal> : null}
  </div>;
}
