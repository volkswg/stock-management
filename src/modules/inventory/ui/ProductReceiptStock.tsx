'use client';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Space, Table, Typography } from 'antd';
import type { ProductReceiptBalance, ProductReceiptHistory } from '../receiving-contracts';
import {ProductInventoryPositions} from './ProductInventoryPositions';
import { readProductReceipts } from '../receiving-browser';
export function ProductReceiptStock({ productId }: { productId: string }) {
  const [balances, setBalances] = useState<ProductReceiptBalance[]>([]), [history, setHistory] = useState<ProductReceiptHistory[]>([]);
  const [busy, setBusy] = useState(true), [error, setError] = useState(''), [more, setMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const running = useRef(false), serial = useRef(0);
  useEffect(() => {
    let active = true; const sequence = ++serial.current;
    async function load() {
      try { const data = await readProductReceipts(productId); if (active && sequence === serial.current) { setBalances(data.balances); setHistory(data.history); setMore(data.history.length === 50); setLoaded(true); } }
      catch (e) { if (active && sequence === serial.current) setError(e instanceof Error ? e.message : 'Could not load received stock.'); }
      finally { if (active && sequence === serial.current) setBusy(false); }
    }
    void load(); return () => { active = false; };
  }, [productId]);
  async function load(older = false) {
    if (running.current) return;
    running.current = true; const sequence = ++serial.current; setBusy(true); setError('');
    try {
      const data = await readProductReceipts(productId, older ? history.at(-1)?.id : undefined);
      if (sequence === serial.current) { setBalances(data.balances); setHistory(previous => older ? [...previous, ...data.history] : data.history); setMore(data.history.length === 50); setLoaded(true); }
    } catch (e) { if (sequence === serial.current) setError(e instanceof Error ? e.message : 'Could not load received stock.'); }
    finally { if (sequence === serial.current) setBusy(false); running.current = false; }
  }
  return <Space orientation="vertical" style={{ width: '100%' }} size="middle">
    <ProductInventoryPositions key={productId} productId={productId}/>
    <Alert type="info" title="The receipt totals below count confirmed order receipts only." showIcon />
    {error ? <Alert type="error" title={error} showIcon /> : null}
    <Typography.Text strong>Total confirmed received: {loaded ? balances.reduce((sum, row) => sum + BigInt(row.quantity), BigInt("0")).toString() : busy ? 'Loading…' : 'Unavailable'}</Typography.Text>
    <Button loading={busy} onClick={() => void load()}>Refresh stock</Button>
    <Table<ProductReceiptBalance> rowKey="locationId" size="small" loading={busy} dataSource={balances} pagination={false} columns={[{ title: 'Location', dataIndex: 'locationName' }, { title: 'Confirmed received', dataIndex: 'quantity' }]} />
    <Typography.Title level={4}>Receipt history</Typography.Title>
    <Table<ProductReceiptHistory> rowKey="id" size="small" loading={busy} dataSource={history} scroll={{ x: 650 }} pagination={{ pageSize: 10 }} columns={[
      { title: 'Order', dataIndex: 'orderId', render: value => <a href={'/orders/' + encodeURIComponent(value)}>{value}</a> },
      { title: 'Item', dataIndex: 'itemId' }, { title: 'Location', dataIndex: 'locationName' }, { title: 'Change', dataIndex: 'delta' },
      { title: 'Item total after confirmation', dataIndex: 'quantity' }, { title: 'Note', dataIndex: 'note' },
      { title: 'Confirmed (Bangkok)', dataIndex: 'createdAt', render: value => new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Bangkok' }) },
    ]} />
    {more ? <Button loading={busy} onClick={() => void load(true)}>Load older receipts</Button> : null}
  </Space>;
}
