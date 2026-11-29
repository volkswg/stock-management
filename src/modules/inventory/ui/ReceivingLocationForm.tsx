'use client';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Select, Space } from 'antd';
import { createReceivingLocation, pendingReceiving, readReceivingLocations, ReceivingRequestError, retryReceiving } from '../receiving-browser';
import type { ReceivingLocation } from '../receiving-contracts';
const path = '/api/stock/locations';
export function ReceivingLocationForm({ onSaved }: { onSaved: (location: ReceivingLocation) => Promise<void> }) {
  const [name, setName] = useState(''), [shop, setShop] = useState<string>(), [kind, setKind] = useState('warehouse');
  const [shops, setShops] = useState<{ id: string; name: string }[]>([]), [error, setError] = useState('');
  const [busy, setBusy] = useState(false), [pending, setPending] = useState(false), [saved, setSaved] = useState(false);
  const saving = useRef(false);
  useEffect(() => {
    let active = true;
    async function load() {
      try { setPending(!!pendingReceiving(path)); const data = await readReceivingLocations(); if (active) setShops(data.shops); }
      catch (e) { if (active) setError(e instanceof Error ? e.message : 'Could not load locations.'); }
    }
    void load(); return () => { active = false; };
  }, []);
  async function save() {
    if (saving.current) return;
    saving.current = true; setBusy(true); setError('');
    try {
      const result = pending ? await retryReceiving<{ location: ReceivingLocation }>(path) : await createReceivingLocation(name, kind === 'shop' ? shop ?? '' : null);
      setPending(false); setSaved(true); await onSaved(result.location);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the location.'); if (e instanceof ReceivingRequestError) setPending(e.uncertain); }
    finally { saving.current = false; setBusy(false); }
  }
  return <Space orientation="vertical" style={{ width: '100%' }}>
    {error ? <Alert type="error" showIcon title={error} /> : null}
    {saved ? <Alert type="success" title="Location saved. Refresh receiving to see the latest list." /> : <>
      {pending ? <Alert type="warning" title="Confirm the previous location request before creating another." /> : <>
        <label>Location type<Select aria-label="Location type" value={kind} onChange={setKind} disabled={busy} style={{ width: '100%' }} options={[{ value: 'warehouse', label: 'Warehouse' }, { value: 'shop', label: 'Shop' }]} /></label>
        {kind === 'shop' ? <label>Shop<Select aria-label="Receiving shop" value={shop} onChange={setShop} disabled={busy} style={{ width: '100%' }} options={shops.map(s => ({ value: s.id, label: s.name }))} /></label> : null}
        <label>Location name<Input aria-label="Location name" value={name} maxLength={100} disabled={busy} onChange={e => setName(e.target.value)} /></label>
      </>}
      <Button loading={busy} disabled={!pending && (!name.trim() || (kind === 'shop' && !shop))} onClick={() => void save()}>{pending ? 'Retry saved location request' : 'Create receiving location'}</Button>
    </>}
  </Space>;
}
