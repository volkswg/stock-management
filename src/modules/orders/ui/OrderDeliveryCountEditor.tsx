"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Alert, Button, Input, Modal } from "antd";
import { OrderItemQuantityType, type OrderProductImage } from "@/modules/orders/contracts";
import { OrderItemQuantityError, updateOrderItemQuantity } from "./api";
import styles from "./ordersMobile.module.css";

export function parseDeliveryCount(value: string): number | null {
  const quantity = Number(value.trim());
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}

export function OrderDeliveryCountEditor({ orderId, item, title, seller, onClose, onReload, onSaved }: {
  orderId: string;
  item: OrderProductImage;
  title: string;
  seller: string;
  onClose: () => void;
  onReload: () => void;
  onSaved: (quantity: string) => void;
}) {
  const initial = parseDeliveryCount(item.deliveredQuantity);
  const [draft, setDraft] = useState(initial === null ? "" : String(initial));
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ kind: "reload" | "retry"; message: string }>();
  const lock = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const field = useId();
  const quantity = parseDeliveryCount(draft);
  const canSave = quantity !== null && quantity !== initial && !saving;

  async function save() {
    if (lock.current || failure?.kind === "reload" || quantity === null || quantity === initial) return;
    lock.current = true;
    setSaving(true);
    try {
      const { item: updated } = await updateOrderItemQuantity(orderId, item.id, OrderItemQuantityType.Delivered, quantity);
      if (updated.id !== item.id || updated.quantityType !== OrderItemQuantityType.Delivered ||
          parseDeliveryCount(updated.quantity) !== quantity) {
        throw new Error("The server did not confirm this delivery count.");
      }
      if (mounted.current) onSaved(updated.quantity);
    } catch (error) {
      if (!mounted.current) return;
      const message = error instanceof Error ? error.message : "Could not confirm the delivery count.";
      const kind = error instanceof OrderItemQuantityError && [404, 409, 428].includes(error.status) ? "reload" : "retry";
      setFailure({ kind, message });
    } finally {
      lock.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  return (
    <Modal
      open
      title={`${title} delivery count`}
      width={420}
      centered
      mask={{ closable: !saving }}
      keyboard={!saving}
      closable={!saving}
      onCancel={() => { if (!lock.current) onClose(); }}
      footer={null}
    >
      <form onSubmit={event => { event.preventDefault(); void save(); }} className={styles.editor}>
        <p>{seller}{item.quoteQuantity ? ` · Quoted quantity ${item.quoteQuantity}` : ""}</p>
        <label htmlFor={field}>Delivered quantity</label>
        <Input id={field} type="number" inputMode="numeric" min={1} step={1} required value={draft}
          disabled={saving || Boolean(failure)} onChange={event => setDraft(event.target.value)} />
        <p>A saved delivery quantity marks this product as counted.</p>
        {failure && <Alert showIcon type="error" title={failure.message} description={
          failure.kind === "reload" ? "Reload the orders and review the saved count before trying again." :
            "Retry this same count, or close and review Order Details before entering a different one."
        } />}
        <div className={styles.editorActions}>
          <Button disabled={saving} onClick={() => { if (!lock.current) onClose(); }}>Cancel</Button>
          {failure?.kind === "reload" ? <Button type="primary" onClick={onReload}>Reload orders</Button> :
            <Button type="primary" htmlType="submit" loading={saving} disabled={!canSave}>
              {failure ? "Retry same count" : "Save count"}
            </Button>}
        </div>
      </form>
    </Modal>
  );
}
