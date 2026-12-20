"use client";
/* eslint-disable @next/next/no-img-element -- Use the same Drive thumbnail endpoint as the order gallery. */

import { DownOutlined, EditOutlined, EnvironmentOutlined, RightOutlined, ZoomInOutlined } from "@ant-design/icons";
import { Button, Modal } from "antd";
import { useId, useState } from "react";
import { OrderStatus, type OrderListItem, type OrderProductImage } from "@/modules/orders/contracts";
import { drivePhotoPreview } from "@/shared/lib/drive-photo-preview";
import { OrderDeliveryCountEditor, parseDeliveryCount } from "./OrderDeliveryCountEditor";
import { compareOrderQuantities } from "./orderQuantityComparison";
import { formatOrderStatus, formatOrderTotal } from "./orderListFormat";
import styles from "./ordersMobile.module.css";
import gallery from "./orders.module.css";

const mobileDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok", day: "numeric", month: "short",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const fullDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short",
});

const waitingLabels: Partial<Record<OrderStatus, string>> = {
  [OrderStatus.WaitingForBillImage]: "Needs bill",
  [OrderStatus.WaitingForProductImage]: "Needs products",
  [OrderStatus.WaitingForTotalPrice]: "Needs total",
};

function ProductThumbnail({ source, title, onPreview }: { source: string; title: string; onPreview: () => void }) {
  const [failed, setFailed] = useState(false);
  const photo = drivePhotoPreview(source, 640).preview;
  if (!photo) return <span className={styles.thumbnail}>No photo</span>;
  return <div className={styles.thumbnail}>
    <button type="button" className={styles.photoButton}
      aria-label={`Preview photo for ${title}`} aria-haspopup="dialog" onClick={onPreview}>
      {failed ? <span>Photo unavailable</span> :
        <img src={photo} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />}
      <span className={styles.photoZoom} aria-hidden="true"><ZoomInOutlined /></span>
    </button>
  </div>;
}

type ProductPhoto = { title: string; source: string; open: boolean };

function ProductPhotoPreview({ photo, onClose, afterClose }: {
  photo: ProductPhoto; onClose: () => void; afterClose: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const { preview, driveViewer } = drivePhotoPreview(photo.source, 1600);
  return <Modal centered destroyOnHidden open={photo.open} title={`${photo.title} photo preview`}
    width="min(1180px, calc(100vw - 16px))" className={styles.photoPreviewDialog}
    classNames={{container:styles.photoPreviewContainer}} footer={null} onCancel={onClose} afterClose={afterClose}>
    <div className={gallery.nativeImagePreviewLayout}>
      {preview && !failed ? <div className={gallery.nativeImagePreview}>
        <img src={preview} alt={`${photo.title} product photo`} className={`${gallery.nativeImage} ${styles.previewImage}`}
          onError={() => setFailed(true)} />
      </div> : <p role="status">Photo preview unavailable.</p>}
      {driveViewer && <Button type="link" className={styles.openPreviewInDrive} href={driveViewer}
        target="_blank" rel="noopener noreferrer">Open in Drive</Button>}
    </div>
  </Modal>;
}

export function OrderMobileCard({ order, expanded, onToggle, onCountSaved, onReload }: {
  order: OrderListItem;
  expanded: boolean;
  onToggle: () => void;
  onCountSaved: (orderId: string, itemId: string, quantity: string) => void;
  onReload: () => void;
}) {
  const sectionId = useId();
  const [editing, setEditing] = useState<{ item: OrderProductImage; title: string }>();
  const [photo, setPhoto] = useState<ProductPhoto>();
  const products = [...order.productImages, ...(order.productsWithoutImages ?? [])];
  const counted = products.filter(item => parseDeliveryCount(item.deliveredQuantity) !== null).length;
  const seller = order.seller.trim() || "Seller not set";
  const created = new Date(order.createdAt);
  const hasDate = Number.isFinite(created.valueOf());
  const date = hasDate ? mobileDate.format(created) : "Date not set";
  const status = waitingLabels[order.status] ?? formatOrderStatus(order.status);
  const tone = waitingLabels[order.status] ? "waiting" :
    [OrderStatus.Complete, OrderStatus.Delivered].includes(order.status) ? "complete" :
    [OrderStatus.Shipped, OrderStatus.Paid].includes(order.status) ? "progress" :
    order.status === OrderStatus.Canceled ? "canceled" : "neutral";

  return (
    <article className={styles.card}>
      <a
        className={styles.summary}
        href={`/orders/${encodeURIComponent(order.id)}`}
        aria-label={`Open order for ${seller}, ${date}`}
      >
        <span className={styles.summaryCopy}>
          <span className={styles.summaryLine}>
            <strong className={styles.seller}>{seller}</strong>
            <strong className={styles.total}>{order.totalPrice === null ? "Total not set" : formatOrderTotal(order.totalPrice)}</strong>
          </span>
          <time className={styles.date} dateTime={hasDate ? created.toISOString() : undefined}
            title={hasDate ? fullDate.format(created) : undefined}>{date}</time>
          <span className={styles.summaryLine}>
            <span className={styles.status} data-tone={tone}>{status}</span>
            <span className={styles.shipment}>{order.shipmentId ? "Shipment linked" : "Not linked"}</span>
          </span>
        </span>
        <RightOutlined aria-hidden />
      </a>

      {products.length > 0 ? (
        <div className={styles.products}>
          <button type="button" className={styles.productsToggle} aria-expanded={expanded} aria-controls={sectionId} onClick={onToggle}>
            <span>Products · {products.length}</span>
            <span className={styles.tally}>{counted} / {products.length} counted</span>
            <DownOutlined aria-hidden className={styles.disclosureIcon} />
          </button>
          <div id={sectionId} hidden={!expanded}>
            {expanded && <ul className={styles.productGrid} aria-label={`Products for ${seller}`}>
              {products.map((item, index) => {
                const title = item.productCode || `Product ${index + 1}`;
                const quantity = parseDeliveryCount(item.deliveredQuantity);
                const comparison = compareOrderQuantities(quantity, Number(item.quoteQuantity));
                const badge = comparison?.label ?? (quantity === null ? "Not counted" : "Counted");
                const state = comparison?.state ?? (quantity === null ? "uncounted" : "counted");
                const linkLabel = item.productLinked === true ? "Product linked" : item.productLinked === false ? "Product not linked" : "Product link unknown";
                const movedToShop = item.productLinked === true && item.movedToShop === true;
                const countLabel = comparison ? `, delivered ${quantity} of ${comparison.quoted} quoted`
                  : quantity === null ? "" : `, delivered ${quantity}`;
                return (
                  <li key={item.id} className={styles.productTile}>
                    <ProductThumbnail key={item.imageUrl} source={item.imageUrl} title={title}
                      onPreview={() => setPhoto({ title, source: item.imageUrl, open: true })} />
                    <button
                      type="button"
                      className={styles.productCopy}
                      aria-label={`${title}, ${badge.toLowerCase()}${countLabel}, ${linkLabel.toLowerCase()}${movedToShop ? ", moved to shop" : ""}. Edit delivery count`}
                      aria-haspopup="dialog"
                      onClick={() => setEditing({ item, title })}
                    >
                      <strong>{title}</strong>
                      <span className={styles.productLinkLine} data-linked={item.productLinked}>
                        <span>{linkLabel}</span><EditOutlined aria-hidden />
                      </span>
                      <span className={styles.productBadges}>
                        <span className={styles.deliveryBadge} data-state={state}>{badge}</span>
                        {movedToShop && <span className={styles.movedToShopBadge}>
                          <EnvironmentOutlined aria-hidden /> Moved to shop
                        </span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>}
          </div>
        </div>
      ) : <p className={styles.noProducts}>No products yet</p>}

      {editing && <OrderDeliveryCountEditor
        orderId={order.id}
        item={editing.item}
        title={editing.title}
        seller={seller}
        onClose={() => setEditing(undefined)}
        onReload={() => { setEditing(undefined); onReload(); }}
        onSaved={quantity => {
          onCountSaved(order.id, editing.item.id, quantity);
          setEditing(undefined);
        }}
      />}
      {photo && <ProductPhotoPreview key={photo.source} photo={photo}
        onClose={() => setPhoto(current => current && { ...current, open: false })}
        afterClose={() => setPhoto(current => current?.open ? current : undefined)} />}
    </article>
  );
}
