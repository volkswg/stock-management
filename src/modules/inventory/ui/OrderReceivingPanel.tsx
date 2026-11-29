'use client';
import { useRef, useState } from 'react';
import { Alert, Button, Card, Input, Modal, Select, Space, Table, Typography } from 'antd';
import type { Key } from 'react';
import type { ReceivingItem, ReceivingReview, ReconcileReceivingInput, ReceivingResult } from '../receiving-contracts';
import { pendingReceiving, receivingPath, ReceivingRequestError, reconcileReceiving, retryReceiving, reviewReceiving } from '../receiving-browser';
import { ReceivingLocationForm } from './ReceivingLocationForm';
const isQuantity = (value: string) => /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) <= BigInt("9007199254740991");
export function OrderReceivingPanel({ orderId, disabled = false }: { orderId: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false), [review, setReview] = useState<ReceivingReview>();
  const [mode, setMode] = useState<'reconcile' | 'reverse'>('reconcile'), [location, setLocation] = useState<string>();
  const [selected, setSelected] = useState<Key[]>([]), [note, setNote] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false), [needsRefresh, setNeedsRefresh] = useState(false);
  const [newLocation, setNewLocation] = useState(false);
  const running = useRef(false), path = receivingPath(orderId);
  const eligible = (item: ReceivingItem, operation = mode) => operation === 'reverse' ? !!item.received && item.received.quantity !== '0' : item.active && item.productActive && !!item.productId && isQuantity(item.deliveredQuantity);
  async function load() {
    setBusy(true); setError('');
    try {
      setPending(!!pendingReceiving(path));
      const data = await reviewReceiving(orderId);
      setReview(data); setSelected([]); setNeedsRefresh(false);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load receiving.'); }
    finally { setBusy(false); }
  }
  async function confirm() {
    if (running.current || !review) return;
    running.current = true; setBusy(true); setError('');
    let acknowledged = false;
    try {
      const input: ReconcileReceivingInput = { mode, locationId: location ?? null, note, items: review.items.filter(i => selected.includes(i.id)).map(i => ({ id: i.id, revision: i.revision, expectedReceived: i.received?.quantity ?? '0' })) };
      const result = pending ? await retryReceiving<{ result: ReceivingResult }>(path) : await reconcileReceiving(orderId, input);
      acknowledged = true; setPending(false); setNeedsRefresh(true);
      setNotice(result.result.changedItems ? `Confirmed stock changes for ${result.result.changedItems} item(s).` : 'These quantities were already confirmed. No stock was added.');
      const data = await reviewReceiving(orderId); setReview(data); setSelected([]); setNeedsRefresh(false); setNote('');
    } catch (e) {
      setError(acknowledged ? 'Your stock change was saved. Refresh receiving before confirming anything else.' : e instanceof Error ? e.message : 'Could not confirm receiving.');
      if (!acknowledged && e instanceof ReceivingRequestError) setPending(e.uncertain);
      // Even definitive stale failures require an explicit re-read of quantities and row revisions.
      if (!acknowledged && !(e instanceof ReceivingRequestError && e.uncertain)) setNeedsRefresh(true);
    } finally { running.current = false; setBusy(false); }
  }
  const chosen = review?.items.filter(i => selected.includes(i.id)) ?? [];
  const decreases = mode === 'reverse' || chosen.some(i => isQuantity(i.deliveredQuantity) && BigInt(i.deliveredQuantity) < BigInt(i.received?.quantity ?? '0'));
  return <Card title="Receiving reconciliation" style={{ marginBottom: 24 }}>
    <Space orientation="vertical" style={{ width: '100%' }}>
      <Typography.Text type="secondary">Confirm saved Delivered quantities into Product Master stock. Saving an order or shipment alone does not add stock.</Typography.Text>
      {disabled ? <Typography.Text type="warning">Save your item changes before reviewing receiving.</Typography.Text> : null}
      <Button disabled={disabled} onClick={() => { setOpen(true); setNotice(''); void load(); }}>Reconcile received stock</Button>
    </Space>
    <Modal title="Reconcile received stock" width={900} open={open} maskClosable={!busy} onCancel={() => { if (!busy) setOpen(false); }} footer={<Space wrap>
      <Button disabled={busy} onClick={() => setOpen(false)}>Close</Button>
      <Button disabled={busy} onClick={() => void load()}>Refresh receiving</Button>
      <Button type="primary" loading={busy} disabled={!review || (!pending && (disabled || needsRefresh || !chosen.length || (mode === 'reconcile' && !location) || (decreases && !note.trim())))} onClick={() => void confirm()}>{pending ? 'Retry saved receiving request' : mode === 'reverse' ? 'Confirm reversal' : 'Confirm received quantities'}</Button>
    </Space>}>
      <Space orientation="vertical" style={{ width: '100%' }} size="middle">
        {error ? <Alert type="error" showIcon title={error} /> : null}
        {notice ? <Alert type="success" showIcon title={notice} /> : null}
        <Alert type={pending ? 'warning' : 'info'} showIcon title={pending ? 'A previous receiving save needs confirmation. Retry its unchanged saved request.' : 'Only the change from previously confirmed totals is posted. This does not import historical stock or deduct sales.'} />
        {!pending && !needsRefresh && review ? <>
          <label>Operation<Select aria-label="Receiving operation" value={mode} disabled={busy} style={{ width: '100%' }} onChange={value => { setMode(value); setSelected([]); }} options={[{ value: 'reconcile', label: 'Confirm saved Delivered quantities' }, { value: 'reverse', label: 'Reverse previously confirmed receipts' }]} /></label>
          {mode === 'reconcile' ? <>
            <label>Receiving location<Select aria-label="Receiving location" value={location} disabled={busy} style={{ width: '100%' }} onChange={setLocation} options={review.locations.map(l => ({ value: l.id, label: `${l.name} · ${l.kind}` }))} /></label>
            <Button type="link" disabled={busy} onClick={() => setNewLocation(!newLocation)}>{newLocation ? 'Hide location form' : 'Add receiving location'}</Button>
            {newLocation ? <ReceivingLocationForm onSaved={async saved => { setLocation(saved.id); setNewLocation(false); await load(); }} /> : null}
          </> : <Alert type="warning" title="Reversal posts a counter-entry to each original product/location. It does not change the order's Delivered quantity." />}
          <Table<ReceivingItem> rowKey="id" size="small" loading={busy} dataSource={review.items} scroll={{ x: 650 }} pagination={{ pageSize: 10 }} rowSelection={{ selectedRowKeys: selected, onChange: keys => setSelected(keys.slice(0, 200)), getCheckboxProps: item => ({ disabled: busy || !eligible(item) }) }} columns={[
            { title: 'Product', key: 'product', render: (_, item) => item.productName || 'Link a Product Master record first' },
            { title: 'Item', dataIndex: 'id' },
            { title: 'Saved Delivered', dataIndex: 'deliveredQuantity', render: value => value || 'Not entered' },
            { title: 'Confirmed', render: (_, item) => item.received?.quantity ?? '0' },
            { title: 'Change', render: (_, item) => mode === 'reverse' ? `−${item.received?.quantity ?? '0'}` : isQuantity(item.deliveredQuantity) ? (BigInt(item.deliveredQuantity) - BigInt(item.received?.quantity ?? '0')).toString() : 'Enter a whole quantity' },
            { title: 'History', render: (_, item) => {
              const id = item.received?.productId ?? item.productId;
              return id ? <Button size="small" href={'/products/' + encodeURIComponent(id)}>View received stock</Button> : null;
            } },
          ]} />
          <label>{decreases ? 'Correction reason (required)' : 'Receiving note'}<Input.TextArea aria-label="Receiving note" value={note} maxLength={1000} disabled={busy} onChange={e => setNote(e.target.value)} /></label>
          <Typography.Text type="secondary">Select up to 200 items. To change a previously received product or location, reverse its receipt first.</Typography.Text>
        </> : null}
      </Space>
    </Modal>
  </Card>;
}
