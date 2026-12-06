'use client';

import {useEffect, useState} from 'react';
import {Alert, Button, Empty, Image, Spin, Tag, Typography} from 'antd';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import {drivePhotoPreview} from '@/shared/lib/drive-photo-preview';
import type {ProductLinkedMovement} from '../transfer-contracts';
import {readProductLinkedMovements} from '../transfer-browser';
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

export function ProductLinkedMovements({productId}: {productId: string}) {
  const [rows, setRows] = useState<ProductLinkedMovement[]>([]);
  const [totalQuantity, setTotalQuantity] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [request, setRequest] = useState<{before?: string}>({});
  const [busy, setBusy] = useState(true);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState(false);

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

  return <div className={styles.content}>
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
        <Button className={styles.open} href={`/movements/${encodeURIComponent(row.movementId)}?${new URLSearchParams({shop: row.shopKey})}`}>
          Open movement
        </Button>
      </li>)}
    </ul> : !busy && !error && available ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No movement items linked to this product yet."/> : null}
    {busy && rows.length === 0 ? <Spin aria-label="Loading linked movement items"/> : null}
    {cursor && !error ? <Button className={styles.more} loading={busy} onClick={() => load(cursor)}>Load older movements</Button> : null}
  </div>;
}
