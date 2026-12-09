"use client";

import { PlusOutlined } from "@ant-design/icons";
import { Alert, Button, Modal, Upload, message, type UploadFile } from "antd";
import { useRef, useState } from "react";
import {
  addOrderItemsFromUploads,
  MAX_ORDER_IMAGE_BYTES,
  pendingOrderItemCount,
  uploadOrderItemImage,
} from "./api";
import type { OrderProductImage, UploadedOrderCreationImage } from "@/modules/orders/contracts";

type PhotoState =
  | { status: "uploading" }
  | { status: "done"; image: UploadedOrderCreationImage }
  | { status: "error"; error: string };
const allowedImages = new Set(["image/jpeg", "image/png", "image/webp"]);

export function OrderProductImageUpload({
  orderId,
  onUploaded,
  triggerClassName,
}: {
  orderId: string;
  onUploaded: (images: OrderProductImage[]) => void;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [photos, setPhotos] = useState<Record<string, PhotoState>>({});
  const jobs = useRef(new Map<string, PhotoState>());
  const savingLock = useRef(false);
  const [saving, setSaving] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [error, setError] = useState<string>();
  const [messageApi, messageContextHolder] = message.useMessage();

  const readPending = () => {
    try {
      setPendingCount(pendingOrderItemCount(orderId));
      setStorageBlocked(false);
    } catch (failure) {
      setStorageBlocked(true);
      setError(failure instanceof Error ? failure.message : "The previous item save needs review.");
    }
  };

  const setPhoto = (uid: string, state: PhotoState) => {
    jobs.current.set(uid, state);
    setPhotos(current => ({ ...current, [uid]: state }));
  };

  const upload = async (file: UploadFile, retry = false) => {
    const prior = jobs.current.get(file.uid);
    if (savingLock.current || (prior && (!retry || prior.status !== "error"))) return;
    setPhoto(file.uid, { status: "uploading" });
    try {
      if (!file.originFileObj) throw new Error("Select this photo again.");
      setPhoto(file.uid, { status: "done", image: await uploadOrderItemImage(orderId, file.originFileObj) });
    } catch (failure) {
      setPhoto(file.uid, { status: "error", error: failure instanceof Error ? failure.message : "Image upload failed." });
    }
  };

  const resetSelection = () => {
    setFiles([]);
    jobs.current.clear();
    setPhotos({});
  };

  const saveItems = async () => {
    if (savingLock.current || storageBlocked) return;
    let selection: UploadedOrderCreationImage[] | undefined;
    if (!pendingCount) {
      if (files.length === 0) return;
      selection = [];
      for (const file of files) {
        const photo = jobs.current.get(file.uid);
        if (photo?.status !== "done") return;
        selection.push(photo.image);
      }
      if (new Set(selection.map(image => image.uploadKey)).size !== selection.length) {
        setError("The same photo is selected more than once. Remove the duplicate before adding items.");
        return;
      }
    }
    savingLock.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const items = await addOrderItemsFromUploads(orderId, selection);
      onUploaded(items);
      setPendingCount(0);
      resetSelection();
      setOpen(false);
      messageApi.success("Product images added.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Failed to add items.");
      readPending();
    } finally {
      savingLock.current = false;
      setSaving(false);
    }
  };

  const uploadedCount = files.filter(file => photos[file.uid]?.status === "done").length;
  const uploading = files.some(file => photos[file.uid]?.status === "uploading");
  const locked = saving || uploading;
  const selectionDisabled = saving || pendingCount > 0 || storageBlocked;
  const canSave = !storageBlocked && (pendingCount > 0 || (files.length > 0 && uploadedCount === files.length));

  return (
    <>
      {messageContextHolder}
      <Button
        aria-label="Add images"
        className={triggerClassName}
        icon={<PlusOutlined />}
        onClick={() => {
          setError(undefined);
          readPending();
          setOpen(true);
        }}
      >
        Add images
      </Button>
      <Modal
        title="Add product images"
        open={open}
        okText={pendingCount ? "Check saved items" : "Add items"}
        confirmLoading={saving}
        okButtonProps={{ disabled: !canSave }}
        cancelButtonProps={{ disabled: locked }}
        closable={!locked}
        mask={{ closable: !locked }}
        keyboard={!locked}
        onOk={() => void saveItems()}
        onCancel={() => {
          if (savingLock.current || uploading) return;
          setOpen(false);
          resetSelection();
          setError(undefined);
        }}
      >
        {error ? <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} /> : null}
        {pendingCount ? (
          <Alert type="warning" showIcon title="Check your previous item save"
            description={`${pendingCount} uploaded ${pendingCount === 1 ? "photo is" : "photos are"} ready to check. You don’t need to select them again.`} />
        ) : (
          <>
            <p role="status" aria-label="Product image upload progress">
              {files.length ? `${uploadedCount} of ${files.length} uploaded` : "0 uploaded"}
            </p>
            <Upload.Dragger
              accept="image/jpeg,image/png,image/webp"
              aria-label="Select product images"
              multiple
              listType="picture"
              fileList={files.map(file => ({ ...file, status: photos[file.uid]?.status }))}
              disabled={selectionDisabled}
              beforeUpload={(file) => {
                if (!allowedImages.has(file.type) || !file.size) {
                  setError(`${file.name}: Select a JPEG, PNG, or WebP image.`);
                  return Upload.LIST_IGNORE;
                }
                if (file.size > MAX_ORDER_IMAGE_BYTES) {
                  setError(`${file.name} is larger than 4 MB.`);
                  return Upload.LIST_IGNORE;
                }
                return false;
              }}
              onRemove={(file) => !selectionDisabled && jobs.current.get(file.uid)?.status !== "uploading"}
              onChange={({ fileList }) => {
                if (selectionDisabled || savingLock.current) return;
                setFiles(fileList);
                for (const file of fileList) void upload(file);
              }}
              itemRender={(node, file) => {
                const photo = photos[file.uid];
                return <div>{node}{photo?.status === "error" ? <div>
                  <span role="alert">{photo.error}</span>{" "}
                  <Button size="small" disabled={selectionDisabled} onClick={() => void upload(file, true)}>Retry same image</Button>
                </div> : null}</div>;
              }}
            >
              <p className="ant-upload-text">Click or drag product images here</p>
              <p className="ant-upload-hint">Each photo uploads on selection. JPEG, PNG, or WebP, up to 4 MB each.</p>
            </Upload.Dragger>
          </>
        )}
      </Modal>
    </>
  );
}
