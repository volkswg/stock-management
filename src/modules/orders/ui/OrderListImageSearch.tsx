"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Alert, Button, Image, Space, Spin, Typography } from "antd";
import { drivePhotoPreview } from "@/shared/lib/drive-photo-preview";
import { maxOrderSearchImageBytes, type OrderImageMatch } from "../order-image-search-contract";
import styles from "./orderListImageSearch.module.css";

const endpoint = "/api/orders/photo-search";
const unavailable = "Photo search is unavailable. You can still search by text.";

async function preparePhoto(file: File) {
  if (!file.type.startsWith("image/") || file.size > 20 * 1024 * 1024) {
    throw new Error("Choose an image under 20 MB.");
  }
  const image = await createImageBitmap(file).catch(() => { throw new Error("This image could not be opened. Try a JPEG or PNG."); });
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 768 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error(unavailable);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.8));
    if (!jpeg || jpeg.size > maxOrderSearchImageBytes) throw new Error("The photo is too large. Choose a smaller image.");
    return jpeg;
  } finally {
    image.close();
  }
}

export function useOrderImageSearch() {
  const [enabled, setEnabled] = useState(false);
  const [photo, setPhoto] = useState<{name: string; url: string}>();
  const [orders, setOrders] = useState<OrderImageMatch[]>([]);
  const [unavailablePhotos, setUnavailablePhotos] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const previewUrl = useRef("");

  useEffect(() => {
    const discovery = new AbortController();
    void fetch(endpoint, {cache:"no-store", signal:discovery.signal})
      .then(async response => response.ok && (await response.json()).enabled === true)
      .then(found => { if (!discovery.signal.aborted) setEnabled(found); })
      .catch(() => {});
    return () => {
      discovery.abort();
      pending.current?.abort();
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    };
  }, []);

  const clear = () => {
    pending.current?.abort();
    pending.current = null;
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = "";
    setPhoto(undefined);
    setBusy(false);
    setOrders([]);
    setUnavailablePhotos(0);
    setError("");
  };

  const search = async (file: File) => {
    if (!enabled) return;
    clear();
    const request = new AbortController();
    pending.current = request;
    setPhoto({name:file.name,url:""});
    setBusy(true);
    try {
      const jpeg = await preparePhoto(file);
      if (request.signal.aborted) return;
      previewUrl.current = URL.createObjectURL(jpeg);
      setPhoto({name:file.name,url:previewUrl.current});
      const response = await fetch(endpoint, {
        method:"POST", headers:{"Content-Type":"image/jpeg"}, body:jpeg, signal:request.signal, cache:"no-store",
      });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.orders)) throw new Error(typeof data.error === "string" ? data.error : unavailable);
      if (!request.signal.aborted) {
        setOrders(data.orders);
        setUnavailablePhotos(data.unavailablePhotos ?? 0);
      }
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : unavailable);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  return {enabled, photo, orders, unavailablePhotos, busy, error, search, clear};
}

type Lookup = ReturnType<typeof useOrderImageSearch>;
const photoSearchLabel = "Search by photo";
const photoSearchIcon = (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M3 9V7a3 3 0 0 1 3-3h2l1.5-1.5h5L16 4h2a3 3 0 0 1 3 3v2M3 15v2a3 3 0 0 0 3 3h3" />
    <circle cx="12" cy="11.75" r="3.15" />
    <circle cx="18.5" cy="17.75" r="1.65" fill="currentColor" stroke="none" />
  </svg>
);

export function OrderImageSearchButton({lookup}: {lookup:Lookup}) {
  const file = useRef<HTMLInputElement>(null);
  return <>
    <input type="file" hidden accept="image/*" ref={file} onChange={event => {
      const chosen = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (chosen) void lookup.search(chosen);
    }}/>
    <button type="button" className={styles.searchButton} aria-label={photoSearchLabel} title={photoSearchLabel}
      onClick={() => file.current?.click()}>{photoSearchIcon}</button>
  </>;
}

export function OrderImageSearchResults({lookup}: {lookup:Lookup}) {
  const {photo, orders, unavailablePhotos, busy, error, clear} = lookup;
  if (!photo) return null;
  return <section className={styles.results} aria-label="Orders matching the uploaded photo">
    <div className={styles.photo}>
      {photo.url && <Image width={44} height={44} src={photo.url} preview={false} alt="Uploaded product"/>}
      <div className={styles.details}>
        <Typography.Text strong>{photo.name}</Typography.Text>
        <Typography.Text type="secondary" aria-live="polite">
          {busy ? <Space><Spin size="small"/>Searching orders…</Space> : error ? "Search couldn’t finish" :
            `${orders.length} ${orders.length === 1 ? "order" : "orders"} to review`}
        </Typography.Text>
      </div>
      <Button type="text" onClick={clear}>Clear photo</Button>
    </div>
    {error && <Alert showIcon type="warning" title={error}/>}
    {!busy && !error && unavailablePhotos > 0 && <Typography.Text type="secondary">
      Could not check {unavailablePhotos} saved {unavailablePhotos === 1 ? "photo" : "photos"}.
    </Typography.Text>}
    {!busy && !error && orders.length === 0 && <Typography.Text>No order item matched this photo.</Typography.Text>}
    {orders.map(order => {
      const photo = drivePhotoPreview(order.imageUrl, 96).preview;
      const item = [order.itemCode, order.productName, order.variant].filter(Boolean).join(" · ");
      return <article key={order.orderId} className={styles.order}>
        <div className={styles.details}>
          <Link href={`/orders/${encodeURIComponent(order.orderId)}`}>{order.orderId}</Link>
          {order.orderDate && <Typography.Text type="secondary">{order.orderDate.split(/[T ]/)[0]}</Typography.Text>}
        </div>
        <div className={styles.item}>
          {photo && <Image width={44} height={44} src={photo} preview={false} alt="Matched item"/>}
          <div className={styles.details}>
            <Typography.Text strong>{item || "Matched order item"}</Typography.Text>
            <Typography.Text type="secondary">{order.matchKind === "likely" && "Likely match · "}Item {order.itemId}</Typography.Text>
          </div>
        </div>
        <Typography.Text type="secondary" className={styles.status}>{order.orderStatus.replaceAll("_", " ")}</Typography.Text>
      </article>;
    })}
  </section>;
}
