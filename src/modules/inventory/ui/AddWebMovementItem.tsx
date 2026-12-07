"use client";

import { Alert, Form, Modal, Select, Space, Spin, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import { movementPhotoAccept, webMovementItemId, type WebMovementItemOptions } from "../web-movement-item-contracts";
import { clearWebMovementItem, pendingWebMovementItem, submitWebMovementItem, webMovementItemOptions, webMovementPhotoError } from "./web-movement-item-client";

export function AddWebMovementItem({ movementId, currentShop, checkSaved, onSaved, onClose }: {
  movementId: string;
  currentShop: string;
  checkSaved: (itemId: string) => Promise<boolean>;
  onSaved: (shopId: string) => void;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<WebMovementItemOptions>();
  const [unavailable, setUnavailable] = useState("");
  const [shopId, setShopId] = useState(currentShop);
  const [photo, setPhoto] = useState<File>();
  const [pending, setPending] = useState<ReturnType<typeof pendingWebMovementItem>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const flight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      const previous = pendingWebMovementItem(movementId);
      setPending(previous);
      if (previous) setShopId(previous.shopId);
      const result = await webMovementItemOptions(movementId, controller.signal);
      if (controller.signal.aborted) return;
      setOptions(result);
      if (!previous) setShopId(value => result.shops.some(shop => shop.id === value)
        ? value : result.shops.length === 1 ? result.shops[0].id : "");
    }).catch(reason => {
      if (!controller.signal.aborted) setUnavailable(reason instanceof Error ? reason.message : "Could not load destination shops.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [movementId]);

  const validShop = options?.shops.some(shop => shop.id === shopId) ?? false;
  async function save() {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setError("");
    try {
      if (pending) {
        const itemId = webMovementItemId(pending.key);
        if (itemId && await checkSaved(itemId)) {
          clearWebMovementItem(movementId, pending);
          onSaved(pending.shopId);
          return;
        }
      }
      if (!photo || !validShop) {
        setError("This item is not visible yet. Reselect the same original photo to check the upload, or ask an operator if the destination is no longer available.");
        return;
      }
      const result = await submitWebMovementItem(movementId, shopId, photo);
      if (!result.error) {
        onSaved(shopId);
        return;
      }
      setError(result.error);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Movement item upload could not be confirmed.");
    } finally {
      try { setPending(pendingWebMovementItem(movementId)); } catch { /* Keep the request error visible. */ }
      flight.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal title={pending ? "Check previous movement item" : "Add movement item"} open centered
      okText={pending && !photo ? "Check saved item" : pending ? "Check and retry same photo" : "Upload and add item"}
      onOk={() => void save()} okButtonProps={{ disabled: loading || (!pending && (!validShop || !photo)) }}
      onCancel={() => { if (!flight.current) onClose(); }} confirmLoading={busy}
      closable={!busy} keyboard={!busy} mask={{ closable: !busy }} cancelButtonProps={{ disabled: busy }}>
      <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
        {pending ? <Alert showIcon type="warning" title="The previous upload has not been confirmed"
          description="Check whether it was saved first. If needed, reselect the same original photo. Do not start another upload for this item." /> : null}
        {loading ? <Spin /> : null}
        {unavailable ? <Alert showIcon type="error" title={unavailable} /> : null}
        {options ? <>
          <Typography.Text type="secondary">From {options.sourceName}. You can enter the quantity and identify the product after saving.</Typography.Text>
          {!options.shops.length ? <Alert showIcon type="warning" title="There are no active destination shops with a stock location." /> : null}
          <Form layout="vertical">
            <Form.Item label="Destination shop" htmlFor="web-movement-item-shop" required>
              <Select id="web-movement-item-shop" value={shopId || undefined} placeholder="Select a shop" disabled={busy || !!pending}
                options={options.shops.map(shop => ({ value: shop.id, label: shop.name }))} onChange={setShopId} />
            </Form.Item>
            <Form.Item label="Product photo" htmlFor="web-movement-item-photo" required extra="One JPEG, PNG or WebP, up to 4 MB.">
              <input id="web-movement-item-photo" type="file" accept={movementPhotoAccept} disabled={busy || !validShop}
                style={{ maxWidth: "100%" }} onChange={event => {
                  const file = event.target.files?.[0];
                  const invalid = file ? webMovementPhotoError(file) : undefined;
                  if (invalid) event.target.value = "";
                  setPhoto(invalid ? undefined : file);
                  setError(invalid ?? "");
                }} />
            </Form.Item>
          </Form>
        </> : null}
        {error ? <Alert showIcon type="error" title={error} /> : null}
      </Space>
    </Modal>
  );
}
