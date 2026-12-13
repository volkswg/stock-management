"use client";

import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  DownOutlined,
  EditOutlined,
  DeleteOutlined,
  LeftOutlined,
  MoreOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  ConfigProvider,
  Dropdown,
  Empty,
  Image,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Skeleton,
  Space,
  Tag,
  Typography,
  Upload,
} from "antd";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { AddWebMovementItem } from "@/modules/inventory/ui/AddWebMovementItem";
import {MovementStockTransfer} from "@/modules/inventory/ui/MovementStockTransfer";
import { beginMovementDestination, MovementDestinationRequestError, pendingMovementDestination, readMovementDestinations, saveMovementDestination, type PendingMovementDestination } from "@/modules/inventory/ui/movement-destination-client";
import { maxMovementDestinationItems, type MovementDestinationOptions } from "@/modules/inventory/movement-destination-contracts";
import type { MovementPacking, MovementPackingProduct } from "@/modules/inventory/transfer-contracts";
import type { ProductMovementRecord } from "@/modules/inventory/contracts";
import { isValidMovementQuantity, parseQuantity } from "@/modules/inventory/quantity";
import {
  deliverMovement,
  getMovement,
  getMovements,
  removeMovementItem,
  saveMovementImage,
  saveMovementItem,
} from "../api";
import { movementDetailHref, movementFilterQuery, movementMonthForPackingDate, readMovementFilters, recentMovementOrder, rememberMovementOrder } from "../navigation";
import {
  formatBangkokDateTime,
  movementImageUrl,
  toNumber,
} from "../format";
import styles from "./movementDetail.module.css";

const { Paragraph, Text, Title } = Typography;
const { TextArea } = Input;
const MOVEMENT_IMAGE_PLACEHOLDER = "/assets/movement-image-placeholder.svg";

export function MovementDetailPage({ movementMasterId }: { movementMasterId: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [records, setRecords] = useState<ProductMovementRecord[]>([]);
  const [packingDate, setPackingDate] = useState<string>();
  const [navigation, setNavigation] = useState<{ scope: string; ids: readonly string[]; failed?: boolean }>();
  const [navigating, startNavigation] = useTransition();
  const [dirtyItemIds, setDirtyItemIds] = useState<Set<string>>(new Set());
  const [packing, setPacking] = useState<MovementPacking>({});
  const [packedIds, setPackedIds] = useState<Set<string>>(new Set());
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [uploadingIds, setUploadingIds] = useState<Set<string>>(new Set());
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [addItemOpen, setAddItemOpen] = useState(false);
  const [delivering, setDelivering] = useState(false);
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [itemFilter, setItemFilter] = useState<"all" | "missing" | "unlinked">("all");
  const [destinationOptions, setDestinationOptions] = useState<MovementDestinationOptions>();
  const [destinationSelecting, setDestinationSelecting] = useState(false);
  const [destinationIds, setDestinationIds] = useState<Set<string>>(new Set());
  const [destinationOpen, setDestinationOpen] = useState(false);
  const [destinationTarget, setDestinationTarget] = useState("");
  const [destinationBusy, setDestinationBusy] = useState(false);
  const [destinationError, setDestinationError] = useState("");
  const [destinationBlocked, setDestinationBlocked] = useState(false);
  const [pendingDestination, setPendingDestination] = useState<PendingMovementDestination | null>(null);
  const [nextShop, setNextShop] = useState("");
  const destinationFlight = useRef(false);
  const filterScope = movementFilterQuery(readMovementFilters(searchParams));
  const includePackingDate = !filterScope;
  const browseScope = filterScope || movementMonthForPackingDate(packingDate);
  const movementOrder = navigation?.scope === browseScope ? navigation : undefined;
  const movementIndex = movementOrder?.ids.findIndex(id => id.toUpperCase() === movementMasterId.toUpperCase()) ?? -1;
  const previousId = movementIndex > 0 ? movementOrder?.ids[movementIndex - 1] : undefined;
  const nextId = movementIndex >= 0 ? movementOrder?.ids[movementIndex + 1] : undefined;
  const onDirtyChange = useCallback((id: string, dirty: boolean) => {
    setDirtyItemIds(current => {
      if (current.has(id) === dirty) return current;
      if (!dirty) return without(current, id);
      return new Set(current).add(id);
    });
  }, []);

  useEffect(() => {
    setDestinationSelecting(false);
    setDestinationIds(new Set());
    setDestinationOpen(false);
    setDestinationBlocked(false);
    setDestinationError("");
    setPendingDestination(null);
    setNextShop("");
    try {
      const pending = pendingMovementDestination(movementMasterId);
      setPendingDestination(pending);
      if (pending) setDestinationOpen(true);
    } catch (error) {
      setDestinationBlocked(true);
      setDestinationError(errorMessage(error));
    }
  }, [movementMasterId]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    getMovement(movementMasterId, controller.signal, includePackingDate)
      .then((next) => {
        if (!controller.signal.aborted) {
          setRecords(next.records);
          setPacking(next.packing ?? {});
          setPackingDate(next.packingDate);
        }
      })
      .catch((requestError: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(requestError));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [includePackingDate, movementMasterId]);

  useEffect(() => {
    if (!browseScope) return;
    const cached = recentMovementOrder(browseScope, movementMasterId);
    if (cached) {
      setNavigation({ scope: browseScope, ids: cached });
      return;
    }
    const controller = new AbortController();
    getMovements(readMovementFilters(new URLSearchParams(browseScope)), controller.signal)
      .then(rows => {
        if (!controller.signal.aborted) setNavigation({ scope: browseScope, ids: rememberMovementOrder(browseScope, rows) });
      })
      .catch(() => {
        if (!controller.signal.aborted) setNavigation({ scope: browseScope, ids: [], failed: true });
      });
    return () => controller.abort();
  }, [browseScope, movementMasterId]);

  const recordsByShop = useMemo(() => groupByShop(records), [records]);
  const shops = Object.keys(recordsByShop);
  const shopLabel = (key: string) => recordsByShop[key]?.[0]?.shopName || "Unknown";
  const selectedShop = searchParams.get("shop")?.trim() || "";
  const currentShop =
    (nextShop && shops.includes(nextShop) ? nextShop : "") ||
    shops.find(
      (shop) => shop.toLocaleLowerCase() === selectedShop.toLocaleLowerCase(),
    ) ||
    shops.find(shop => recordsByShop[shop].some(record => record.shopName.toLocaleLowerCase() === selectedShop.toLocaleLowerCase())) ||
    shops[0] ||
    "";
  const currentRecords = recordsByShop[currentShop] || [];
  const missingRecords = currentRecords.filter((record) => !isValidMovementQuantity(record.quantity));
  const shopMissingCount = missingRecords.length;
  const unlinkedRecords = currentRecords.filter((record) => packing[record.movementId] === null);
  const wouldHideEdits = currentRecords.some((record) => dirtyItemIds.has(record.movementId) && packing[record.movementId] !== null);
  const visibleRecords = itemFilter === "missing" ? missingRecords
    : itemFilter === "unlinked"
      // Keep a draft visible if a product link is saved while its item is being edited.
      ? currentRecords.filter((record) => packing[record.movementId] === null || dirtyItemIds.has(record.movementId))
      : currentRecords;
  const emptyDescription = itemFilter === "unlinked" ? "No unlinked items in this shop" : "All quantities for this shop are ready";
  const totalQuantity = sumQuantity(records);
  const missingQuantityCount = records.filter((record) => !isValidMovementQuantity(record.quantity)).length;
  const pendingProductCount = records.filter(record =>
    Object.hasOwn(packing, record.movementId) && !packing[record.movementId]?.active
  ).length;
  const isDelivered =
    records.length > 0 && records.every((record) => record.status === "delivered");
  const destinationEligible = (destinationOptions?.items ?? []).filter(item =>
    item.shopId === currentShop && currentRecords.some(record => record.movementId === item.id && record.status !== "delivered"));
  const destinationEligibleIds = new Set(destinationEligible.map(item => item.id));
  const destinationChoices = (destinationOptions?.shops ?? []).filter(shop => shop.id !== currentShop);
  const allSelected = destinationEligible.length > 0 && destinationEligible.every(item => destinationIds.has(item.id));
  const otherEditsBusy = delivering || refreshing || savingIds.size > 0 || uploadingIds.size > 0 || deletingIds.size > 0;
  const destinationLocked = addItemOpen || destinationBusy || destinationSelecting || destinationOpen || pendingDestination !== null;
  const navigationBlocked = loading || navigating || otherEditsBusy || destinationLocked || dirtyItemIds.size > 0;

  function goToMovement(id?: string) {
    if (!id || navigationBlocked) return;
    startNavigation(() => router.push(movementDetailHref(id, browseScope, currentShop)));
  }

  useEffect(() => {
    if (nextShop && selectedShop === nextShop) setNextShop("");
    if (!currentShop || selectedShop === currentShop) return;

    const nextSearchParams = new URLSearchParams(searchParams.toString());
    nextSearchParams.set("shop", currentShop);
    router.replace(`${pathname}?${nextSearchParams.toString()}`, {
      scroll: false,
    });
  }, [currentShop, nextShop, pathname, router, searchParams, selectedShop]);

  function selectShop(shop: string) {
    cancelDestinationSelection();
    setNextShop(shop);
    const nextSearchParams = new URLSearchParams(searchParams.toString());
    nextSearchParams.set("shop", shop);
    router.replace(`${pathname}?${nextSearchParams.toString()}`, {
      scroll: false,
    });
  }

  function cancelDestinationSelection() {
    setDestinationSelecting(false);
    setDestinationIds(new Set());
    setDestinationError("");
    setDestinationOptions(undefined);
  }

  async function selectDestinationItems() {
    if (destinationFlight.current || destinationBlocked || pendingDestination) return;
    destinationFlight.current = true;
    setDestinationBusy(true);
    setDestinationError("");
    setNotice(undefined);
    try {
      const options = await readMovementDestinations(movementMasterId);
      if (!options.available) throw new Error("Changing the destination is not available on this deployment.");
      if (!options.shops.some(shop => shop.id !== currentShop)) throw new Error("No other active shop has a stock location.");
      if (!options.items.some(item => item.shopId === currentShop)) throw new Error("No undelivered items with mapped locations can be moved from this shop.");
      setDestinationOptions(options);
      setDestinationSelecting(true);
      setDestinationIds(new Set());
      setItemFilter("all");
    } catch (error) {
      setDestinationError(errorMessage(error));
    } finally {
      destinationFlight.current = false;
      setDestinationBusy(false);
    }
  }

  function toggleDestinationItem(id: string, checked: boolean) {
    if (!destinationEligibleIds.has(id)) return;
    setDestinationIds(current => {
      if (!checked) return without(current,id);
      return current.size < maxMovementDestinationItems ? new Set(current).add(id) : current;
    });
  }

  async function confirmDestination() {
    if (destinationFlight.current) return;
    const target = destinationChoices.find(shop => shop.id === destinationTarget);
    const items = destinationEligible.filter(item => destinationIds.has(item.id)).map(({id,revision}) => ({id,revision}));
    if (!pendingDestination && (!target || !items.length || items.length !== destinationIds.size)) return;
    destinationFlight.current = true;
    setDestinationBusy(true);
    setDestinationError("");
    try {
      const operation = pendingDestination ?? beginMovementDestination(movementMasterId, {
        shopId: target!.id, sourceShopId: currentShop, items,
      }, target!.name);
      setPendingDestination(operation);
      const result = await saveMovementDestination(movementMasterId, operation);
      setPendingDestination(null);
      setDestinationOpen(false);
      setRecords(result.records);
      const moved = new Set(result.movedIds);
      setPackedIds(current => new Set([...current].filter(id => !moved.has(id))));
      selectShop(result.shopId);
      setNotice(`${moved.size} ${moved.size === 1 ? "item" : "items"} moved to ${operation.shopName}. Packed cleared for the moved items.`);
      // Refresh row edit tokens and eligibility before later item edits.
      void refreshMovement();
    } catch (error) {
      if (error instanceof MovementDestinationRequestError && !error.uncertain) {
        setPendingDestination(null);
        // Keep the explanation visible. The next attempt must review fresh rows.
        setDestinationSelecting(false);
        setDestinationIds(new Set());
        setDestinationTarget("");
        setDestinationOptions(undefined);
        const index = currentRecords.findIndex(record => record.movementId === error.itemId);
        setDestinationError(`${index < 0 ? "" : `Item ${String(index + 1).padStart(2, "0")}: `}${error.message} No items were moved.`);
      } else {
        setDestinationError(errorMessage(error));
      }
    } finally {
      destinationFlight.current = false;
      setDestinationBusy(false);
    }
  }

  function reviewMissingQuantities() {
    const nextShop = shopMissingCount > 0 ? currentShop : shops.find((shop) =>
      recordsByShop[shop].some((record) => !isValidMovementQuantity(record.quantity)),
    );
    if (nextShop) selectShop(nextShop);
    setItemFilter("missing");
    document.getElementById("movement-items")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function refreshMovement() {
    setRefreshing(true);
    setError(undefined);
    try {
      const next=await getMovement(movementMasterId);
      setRecords(next.records);setPacking(next.packing??{});
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setRefreshing(false);
    }
  }

  async function markDelivered() {
    setDelivering(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await deliverMovement(movementMasterId);
      setRecords(result.records);
      setNotice(
        result.movementMaster.deliverDateTime
          ? `Movement marked as delivered at ${formatBangkokDateTime(result.movementMaster.deliverDateTime)}.`
          : "Movement marked as delivered.",
      );
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setDelivering(false);
    }
  }

  async function updateItem(input: {
    movementId: string;
    quantity?: string;
    remark?: string;
    stockCounted?: boolean;
    isNewArrival?: boolean;
  }) {
    setSavingIds((current) => new Set(current).add(input.movementId));
    setMessages((current) => ({ ...current, [input.movementId]: "Saving changes…" }));
    try {
      const result = await saveMovementItem({ movementMasterId, ...input });
      setRecords(result.records);
      setMessages((current) => ({ ...current, [input.movementId]: "Saved." }));
    } catch (requestError) {
      setMessages((current) => ({ ...current, [input.movementId]: errorMessage(requestError) }));
      throw requestError;
    } finally {
      setSavingIds((current) => without(current, input.movementId));
    }
  }

  async function deleteItem(movementId: string) {
    setDeletingIds((current) => new Set(current).add(movementId));
    setMessages((current) => ({ ...current, [movementId]: "Deleting record…" }));
    try {
      const result = await removeMovementItem(movementMasterId, movementId);
      setRecords(result.records);
      setPackedIds((current) => without(current, movementId));
      setNotice("Movement record deleted. The original Drive file is unchanged.");
    } catch (requestError) {
      setMessages((current) => ({ ...current, [movementId]: errorMessage(requestError) }));
      throw requestError;
    } finally {
      setDeletingIds((current) => without(current, movementId));
    }
  }

  async function updateImage(movementId: string, file: File) {
    setUploadingIds((current) => new Set(current).add(movementId));
    setMessages((current) => ({ ...current, [movementId]: "Updating image…" }));
    try {
      const result = await saveMovementImage({ movementMasterId, movementId, file });
      setRecords(result.records);
      setMessages((current) => ({ ...current, [movementId]: "Image updated." }));
    } catch (requestError) {
      setMessages((current) => ({ ...current, [movementId]: errorMessage(requestError) }));
    } finally {
      setUploadingIds((current) => without(current, movementId));
    }
  }

  return (
    <ConfigProvider theme={movementTheme}>
      <div className={styles.appShell}>
        <main className={styles.content}>
          <div className={styles.topBar}>
            <Button className={styles.backButton} href={browseScope ? `/movements?${browseScope}` : "/movements"} icon={<ArrowLeftOutlined />} type="text">Movements</Button>
            <Button
              className={styles.refreshButton}
              disabled={loading || otherEditsBusy || destinationLocked}
              icon={<ReloadOutlined />}
              loading={refreshing}
              onClick={() => void refreshMovement()}
            >Refresh</Button>
          </div>
          <header className={styles.pageHeader}>
            <div>
              <Text className={styles.eyebrow}>{[...new Set(records.map(record=>record.fromLocation).filter(Boolean))].join(" + ") || "Source"} → {shops.length > 0 ? shops.map(shopLabel).join(" + ") : "Shop"}</Text>
              <Title level={1}>Movement details</Title>
              <Text className={styles.movementReference}>{movementMasterId}</Text>
            </div>
            <Tag className={styles.movementStatus} color={isDelivered ? "green" : "default"}>
              {isDelivered ? "Delivered" : "Created"}
            </Tag>
          </header>
          <nav className={styles.movementNavigator} aria-label="Browse movements">
            <Button aria-label="Previous movement" icon={<LeftOutlined aria-hidden="true" />} disabled={navigationBlocked || !previousId} onClick={() => goToMovement(previousId)}>Prev</Button>
            <span role="status">{movementIndex >= 0 ? `${movementIndex + 1} of ${movementOrder?.ids.length}` : movementOrder?.failed ? "Unavailable" : loading || (browseScope && !movementOrder) ? "Loading…" : "No adjacent movements"}</span>
            <Button aria-label="Next movement" icon={<RightOutlined aria-hidden="true" />} iconPlacement="end" disabled={navigationBlocked || !nextId} onClick={() => goToMovement(nextId)}>Next</Button>
            {dirtyItemIds.size > 0 ? <Text type="secondary" className={styles.navigationHint}>Save or cancel edits to browse other movements.</Text> : null}
          </nav>
          {missingQuantityCount > 0 ? <Alert className={styles.alert} title={`${missingQuantityCount} ${missingQuantityCount === 1 ? "item needs" : "items need"} a quantity`} description="Add a note or quantity below before marking this movement delivered." showIcon type="warning" /> : null}
          {pendingProductCount > 0 ? (
            <Alert className={styles.alert}
              title={`${pendingProductCount} ${pendingProductCount === 1 ? "item still needs" : "items still need"} product identification`}
              description={isDelivered
                ? "Identify the products before posting their stock transfers."
                : "You can deliver now and identify the products later. Stock balances change only when a transfer is posted."}
              showIcon type="info"
            />
          ) : null}
          {error ? <Alert className={styles.alert} title={error} showIcon type="error" /> : null}
          {destinationError && !destinationOpen ? <Alert className={styles.alert} title={destinationError} showIcon type="error" /> : null}
          {notice ? <Alert className={styles.alert} title={notice} showIcon type="success" closable={{ onClose: () => setNotice(undefined) }} /> : null}
          {!loading && !isDelivered && (!error || records.length > 0) ? (
            <Button className={styles.addItemAction} icon={<PlusOutlined />} disabled={otherEditsBusy || destinationLocked || dirtyItemIds.size > 0}
              onClick={() => setAddItemOpen(true)}>Add item</Button>
          ) : null}
          {addItemOpen ? <AddWebMovementItem key={movementMasterId} movementId={movementMasterId} currentShop={currentShop}
            checkSaved={async itemId => (await getMovement(movementMasterId)).records.some(record => record.movementId === itemId)}
            onClose={() => setAddItemOpen(false)}
            onSaved={shopId => {
              setAddItemOpen(false);
              selectShop(shopId);
              setItemFilter("all");
              setNotice("Item added. Enter its quantity and identify the product when ready.");
              void refreshMovement();
            }} /> : null}
          {loading ? <Card><Skeleton active paragraph={{ rows: 9 }} /></Card> : records.length === 0 ? <Card><Empty description="No records in this movement" /></Card> : (
            <>
              <div className={styles.shopSummary} aria-label="Selected shop summary">
                <div><span>Items</span><strong>{currentRecords.length}</strong></div>
                <div><span>Total pieces</span><strong>{sumQuantity(currentRecords)}</strong></div>
                <div><span>Need quantity</span><strong className={shopMissingCount ? styles.pendingCount : undefined}>{shopMissingCount}</strong></div>
              </div>
              <div className={styles.reviewToolbar}>
                <Segmented
                  aria-label="Movement shops"
                  className={styles.shopTabs}
                  options={shops.map((shop) => ({ label: `${shopLabel(shop)} · ${recordsByShop[shop].length} ${recordsByShop[shop].length === 1 ? "item" : "items"}`, value: shop }))}
                  value={currentShop}
                  onChange={selectShop}
                  disabled={destinationBusy || destinationOpen || pendingDestination !== null}
                  block
                />
                {!destinationSelecting ? <div className={styles.itemFilters} role="group" aria-label="Filter movement items">
                  <Button type={itemFilter === "all" ? "primary" : "default"} aria-pressed={itemFilter === "all"} onClick={() => setItemFilter("all")}>All items <span>{currentRecords.length}</span></Button>
                  <Button type={itemFilter === "missing" ? "primary" : "default"} aria-pressed={itemFilter === "missing"} onClick={() => setItemFilter("missing")}>Needs quantity <span>{shopMissingCount}</span></Button>
                  <Button type={itemFilter === "unlinked" ? "primary" : "default"} aria-pressed={itemFilter === "unlinked"}
                    disabled={itemFilter !== "unlinked" && wouldHideEdits} onClick={() => setItemFilter("unlinked")}>Unlinked <span>{unlinkedRecords.length}</span></Button>
                  {wouldHideEdits ? <Text type="secondary" className={styles.filterHint}>Save or cancel edits to hide linked items.</Text> : null}
                </div> : null}
                <div className={styles.destinationToolbar}>
                  {destinationSelecting ? <>
                    <Checkbox
                      checked={allSelected}
                      indeterminate={destinationIds.size > 0 && !allSelected}
                      disabled={!destinationEligible.length || destinationEligible.length > maxMovementDestinationItems || destinationBusy}
                      onChange={event => setDestinationIds(new Set(event.target.checked ? destinationEligible.map(item => item.id) : []))}
                    >Select all in this shop</Checkbox>
                    <Button disabled={destinationBusy} onClick={cancelDestinationSelection}>Cancel selection</Button>
                  </> : pendingDestination ? (
                    <Button onClick={() => setDestinationOpen(true)}>Check previous change</Button>
                  ) : currentRecords.some(record => record.shopId && record.status !== "delivered") ? (
                    <Button disabled={otherEditsBusy || destinationBlocked} loading={destinationBusy} onClick={() => void selectDestinationItems()}>Select items</Button>
                  ) : null}
                  {destinationSelecting && destinationEligible.length > maxMovementDestinationItems ?
                    <Text type="secondary">Select up to {maxMovementDestinationItems} items at a time.</Text> : null}
                </div>
              </div>
              <section id="movement-items" className={styles.itemGrid} aria-label={`${shopLabel(currentShop)} movement items`}>
                {visibleRecords.length === 0 ? <Card className={styles.emptyCard}><Empty description={emptyDescription}><Button onClick={() => setItemFilter("all")}>Show all items</Button></Empty></Card> : null}
                {visibleRecords.map((record) => (
                  <MovementItem
                    checked={packedIds.has(record.movementId)}
                    key={record.movementId}
                    record={record}
                    packProduct={packing[record.movementId]}
                    itemNumber={currentRecords.indexOf(record) + 1}
                    saving={savingIds.has(record.movementId)}
                    uploading={uploadingIds.has(record.movementId)}
                    deleting={deletingIds.has(record.movementId)}
                    actionsDisabled={otherEditsBusy || destinationLocked}
                    destinationSelection={destinationSelecting ? {
                      checked: destinationIds.has(record.movementId),
                      disabled: !destinationEligibleIds.has(record.movementId) || destinationBusy ||
                        (destinationIds.size >= maxMovementDestinationItems && !destinationIds.has(record.movementId)),
                      onChange: checked => toggleDestinationItem(record.movementId, checked),
                    } : undefined}
                    message={messages[record.movementId]}
                    onDirtyChange={onDirtyChange}
                    onChecked={(checked) => setPackedIds((current) => checked ? new Set(current).add(record.movementId) : without(current, record.movementId))}
                    onSave={updateItem}
                    onStockChanged={(productChanged) => {
                      // Keep a packing check when the item is identified for the first time.
                      // Replacing an active match still requires rechecking the packed item.
                      if (productChanged && packing[record.movementId]?.active) {
                        setPackedIds((current) => without(current, record.movementId));
                      }
                      void refreshMovement();
                    }}
                    onDelete={() => deleteItem(record.movementId)}
                    onStockCounted={(stockCounted) => updateItem({ movementId: record.movementId, stockCounted })}
                    onNewArrival={(isNewArrival) => updateItem({ movementId: record.movementId, isNewArrival })}
                    onUpdateImage={(file) => updateImage(record.movementId, file)}
                  />
                ))}
              </section>
            </>
          )}
        </main>
        {!loading && records.length > 0 && destinationSelecting ? (
          <footer className={styles.deliveryBar} aria-label="Destination selection">
            <div className={styles.deliveryInner}>
              <Text strong aria-live="polite">{destinationIds.size} selected</Text>
              <Button type="primary" disabled={!destinationIds.size || destinationBusy} onClick={() => {
                setDestinationTarget("");
                setDestinationError("");
                setDestinationOpen(true);
              }}>Change destination</Button>
            </div>
          </footer>
        ) : null}
        {!loading && records.length > 0 && !destinationLocked ? (
          <footer className={styles.deliveryBar} aria-label="Movement completion">
            <div className={styles.deliveryInner}>
              <div className={styles.deliveryInfo}>
                <Text strong>{isDelivered ? "Movement delivered" : missingQuantityCount > 0 ? `${missingQuantityCount} ${missingQuantityCount === 1 ? "quantity" : "quantities"} to add` : "Ready to deliver"}</Text>
                <Text type="secondary">{records.length} items · {totalQuantity} pieces · all shops</Text>
              </div>
              {missingQuantityCount > 0 ? (
                <Button type="primary" onClick={reviewMissingQuantities}>Add quantities</Button>
              ) : (
                <Popconfirm
                  disabled={isDelivered || otherEditsBusy}
                  title="Mark this movement as delivered?"
                  description="All items across all shops will be marked delivered. This does not post stock transfers."
                  okText="Mark delivered"
                  onConfirm={markDelivered}
                >
                  <Button disabled={isDelivered || otherEditsBusy} icon={<CheckCircleOutlined />} loading={delivering} type="primary">
                    {isDelivered ? "Delivered" : "Mark delivered"}
                  </Button>
                </Popconfirm>
              )}
            </div>
          </footer>
        ) : null}
        <Modal
          title={pendingDestination ? "Check destination change" : "Change destination"}
          open={destinationOpen}
          onCancel={() => { if (!destinationFlight.current) { setDestinationOpen(false); setDestinationError(""); } }}
          closable={!destinationBusy}
          mask={{ closable: !destinationBusy }}
          cancelText="Back"
          cancelButtonProps={{ disabled: destinationBusy }}
          okText={pendingDestination ? "Check previous change" : `Move ${destinationIds.size} ${destinationIds.size === 1 ? "item" : "items"}`}
          okButtonProps={{ disabled: !pendingDestination && (!destinationTarget || !destinationIds.size) }}
          confirmLoading={destinationBusy}
          onOk={() => void confirmDestination()}
        >
          <div className={styles.destinationDialog}>
            {pendingDestination ? <Text>Check the saved request for {pendingDestination.items.length} items moving to {pendingDestination.shopName}.</Text> : <>
              <Text>Current shop <strong>{shopLabel(currentShop)}</strong></Text>
              <label htmlFor="movement-destination-select">New destination shop</label>
              <select id="movement-destination-select" value={destinationTarget} disabled={destinationBusy}
                onChange={event => setDestinationTarget(event.target.value)}>
                <option value="">Choose a shop</option>
                {destinationChoices.map(shop => <option key={shop.id} value={shop.id}>{shop.name}</option>)}
              </select>
              {destinationIds.size ? <Text type="secondary">
                {currentRecords.flatMap((record, index) => destinationIds.has(record.movementId) ? [`Item ${String(index + 1).padStart(2, "0")}`] : []).join(" · ")}
              </Text> : null}
              <Text type="secondary">Packed will be cleared for these items. No stock will be moved.</Text>
            </>}
            {destinationError ? <Alert title={destinationError} showIcon type="error" /> : null}
          </div>
        </Modal>
      </div>
    </ConfigProvider>
  );
}

function MovementItem({ checked, record, packProduct, itemNumber, saving, uploading, deleting, actionsDisabled, destinationSelection, message, onChecked, onDirtyChange, onSave, onStockChanged, onStockCounted, onNewArrival, onUpdateImage, onDelete }: {
  checked: boolean;
  record: ProductMovementRecord;
  packProduct?: MovementPackingProduct|null;
  itemNumber: number;
  saving: boolean;
  uploading: boolean;
  deleting: boolean;
  actionsDisabled: boolean;
  destinationSelection?: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void };
  message?: string;
  onChecked: (checked: boolean) => void;
  onDirtyChange: (id: string, dirty: boolean) => void;
  onStockChanged: (productChanged:boolean) => void;
  onSave: (input: { movementId: string; quantity: string; remark: string }) => Promise<void>;
  onStockCounted: (value: boolean) => Promise<void>;
  onNewArrival: (value: boolean) => Promise<void>;
  onUpdateImage: (file: File) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(() => !isValidMovementQuantity(record.quantity));
  const [quantity, setQuantity] = useState(record.quantity);
  const [remark, setRemark] = useState(record.remark);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();
  const [productPanelExpanded, setProductPanelExpanded] = useState<boolean>();
  const nextRemark = remark.trim();
  const calculatedQuantity = nextRemark !== record.remark ? parseQuantity(nextRemark)?.quantity : undefined;
  const nextQuantity = calculatedQuantity || quantity.trim();
  const quantityMissing = !isValidMovementQuantity(record.quantity);
  const busy = saving || uploading || deleting || actionsDisabled;
  const hasPacking=packProduct!==undefined;
  const productPanelOpen = productPanelExpanded ?? !packProduct?.active;
  const productLinkStatus = packProduct ? (packProduct.active ? "Linked" : "Archived") : "Not linked";
  const productPanelId = `movement-product-master-${record.movementId}`;
  const requestPhoto=movementImageUrl(record.productImageUrl,900);
  const referencePhoto=movementImageUrl(packProduct?.imageUrl ?? "",600);
  const noteInputId = `movement-note-${record.movementId}`;
  const quantityInputId = `movement-quantity-${record.movementId}`;
  const changed = nextQuantity !== record.quantity || nextRemark !== record.remark;
  const dirty = editing && changed;
  const itemId = record.movementId;
  useEffect(() => {
    if (!dirty) return;
    onDirtyChange(itemId, true);
    return () => onDirtyChange(itemId, false);
  }, [dirty, itemId, onDirtyChange]);

  function updateRemark(value: string) {
    setRemark(value);
    const calculated = parseQuantity(value);
    if (calculated) setQuantity(calculated.quantity);
  }

  function cancel() {
    setQuantity(record.quantity);
    setRemark(record.remark);
    setEditing(false);
  }

  return (
    <Card className={`${styles.itemCard} ${checked ? styles.packed : ""}`} data-needs-quantity={quantityMissing} data-destination-selected={destinationSelection?.checked}>
      {destinationSelection ? <div className={styles.destinationItemSelection}>
        <Checkbox disabled={destinationSelection.disabled} checked={destinationSelection.checked}
          onChange={event => destinationSelection.onChange(event.target.checked)}>
          Select item {String(itemNumber).padStart(2, "0")}
        </Checkbox>
        {destinationSelection.disabled && record.status === "delivered" ? <Text type="secondary">Already delivered</Text> : null}
      </div> : null}
      <div className={styles.itemHeader}>
        <div className={styles.itemHeading}>
          <Text strong>Item {String(itemNumber).padStart(2, "0")}</Text>
          <Text type="secondary">{record.fromLocation} → {record.toLocation}</Text>
        </div>
        <div className={styles.itemHeaderActions}>
          <Checkbox disabled={busy} checked={checked} onChange={(event) => onChecked(event.target.checked)}>Packed</Checkbox>
        </div>
      </div>
      <div className={styles.itemLayout}>
        <div className={styles.imageColumn}>
          <Text strong>Staff request photo</Text>
          <Image
            alt={`Staff request photo for item ${itemNumber}`}
            className={styles.productImage}
            fallback={MOVEMENT_IMAGE_PLACEHOLDER}
            src={requestPhoto || MOVEMENT_IMAGE_PLACEHOLDER}
            preview={{ src: movementImageUrl(record.productImageUrl, 1600) || MOVEMENT_IMAGE_PLACEHOLDER }}
          />
          <Text className={styles.photoHint} type="secondary">Tap photo to zoom</Text>
          {editing ? <Upload accept="image/*" beforeUpload={(file) => { void onUpdateImage(file as File); return false; }} disabled={busy} showUploadList={false}><Button block icon={<UploadOutlined />} loading={uploading} disabled={saving}>Change photo</Button></Upload> : null}
        </div>
        <div className={styles.itemBody}>
          {hasPacking?<div className={styles.packingProduct}>
            <button type="button" className={styles.packingProductToggle}
              aria-expanded={productPanelOpen} aria-controls={productPanelId}
              onClick={() => setProductPanelExpanded(previous => !(previous ?? !packProduct?.active))}>
              <span className={styles.packingProductHeading}>
                <Text strong>Identify Product Master item</Text>
                {!productPanelOpen && packProduct ? <span className={styles.packingProductName}>{packProduct.label}</span> : null}
              </span>
              <span className={styles.packingProductStatus} data-linked={packProduct?.active === true}>{productLinkStatus}</span>
              <DownOutlined className={styles.packingProductChevron} aria-hidden="true" />
            </button>
            <div id={productPanelId} className={styles.packingProductBody} hidden={!productPanelOpen}>
              {packProduct?<><a href={'/products/'+encodeURIComponent(packProduct.id)} target="_blank" rel="noopener noreferrer">{packProduct.label}</a>
                {referencePhoto?<div><Text type="secondary">Product Master reference</Text><br/><Image width={88} height={72} style={{objectFit:'contain'}} src={referencePhoto} preview={{src:movementImageUrl(packProduct.imageUrl,1600)}} alt="Product Master reference photo"/></div>:null}
                {!packProduct.active?<Text type="warning">This product is archived. Choose an active product before posting stock.</Text>:null}
              </>:<Text type="secondary">Match the staff request photo to an existing product before posting stock. You can do this after delivery.</Text>}
              <MovementStockTransfer master={record.movementMasterId} item={record.movementId} purpose="identify"
                disabled={busy} requestPhoto={requestPhoto} linkedLabel={packProduct?.label} onChanged={onStockChanged}/>
            </div>
          </div>:null}
          <Space className={styles.itemBadges} size={6} wrap>
            <Tag color={quantityMissing ? "orange" : "cyan"}>{quantityMissing ? "Needs quantity" : `${record.quantity} pieces`}</Tag>
            {record.stockCounted ? <Tag color="green">Stock counted</Tag> : null}
            {record.isNewArrival ? <Tag color="blue">New arrival</Tag> : null}
            {record.status === "delivered" ? <Tag color="green">Delivered</Tag> : null}
          </Space>
          {editing ? (
            <div className={styles.editForm}>
              <div className={styles.noteField}>
                <label htmlFor={noteInputId}>Breakdown / note</label>
                <TextArea id={noteInputId} autoSize={{ minRows: 3, maxRows: 8 }} disabled={busy} value={remark} placeholder={"ดำ 5\nขาว 7"} onChange={(event) => updateRemark(event.target.value)} aria-describedby={`${noteInputId}-help`} />
                <Text id={`${noteInputId}-help`} type="secondary">One quantity per line, or just a number. We add them for you.</Text>
              </div>
              <div className={styles.quantityField}>
                <label htmlFor={quantityInputId}>Quantity <span>{calculatedQuantity ? "Calculated from note" : "Or enter directly"}</span></label>
                <Input id={quantityInputId} aria-label="Quantity" inputMode="decimal" size="large" disabled={busy} readOnly={Boolean(calculatedQuantity)} value={nextQuantity} placeholder="0" onChange={(event) => setQuantity(event.target.value)} suffix="pieces" aria-describedby={`${quantityInputId}-help`} />
                <Text id={`${quantityInputId}-help`} type="secondary">{isValidMovementQuantity(nextQuantity) ? "" : "Enter a quantity greater than 0 to save."}</Text>
              </div>
              <div className={styles.editActions}>
                <Button disabled={busy} onClick={cancel}>Cancel</Button>
                <Button disabled={busy || !isValidMovementQuantity(nextQuantity) || !changed} loading={saving} type="primary" onClick={() => void onSave({ movementId: record.movementId, quantity: nextQuantity, remark: nextRemark }).then(() => { setQuantity(nextQuantity); setRemark(nextRemark); setEditing(false); }).catch(() => undefined)}>
                  Save item
                </Button>
              </div>
            </div>
          ) : record.remark ? <Paragraph className={styles.remark}>{record.remark}</Paragraph> : null}
          {message ? <Text className={styles.saveMessage} role="status" type={message === "Saved." || message === "Image updated." ? "success" : busy ? "secondary" : "danger"}>{message}</Text> : null}
          {hasPacking&&packProduct?<MovementStockTransfer master={record.movementMasterId} item={record.movementId} purpose="stock" disabled={editing||busy} onChanged={onStockChanged}/>:null}
          <div className={styles.itemFooter}>
            <div className={styles.itemMeta}>
              <Text type="secondary">Created {formatBangkokDateTime(record.createdAt)}</Text>
              <Text type="secondary">{record.movementId}</Text>
            </div>
            <Dropdown
              disabled={busy}
              trigger={["click"]}
              placement="topRight"
              menu={{
                items: [
                  ...(!editing ? [{ key: "edit", label: "Edit", icon: <EditOutlined /> }] : []),
                  { key: "stockCounted", label: record.stockCounted ? "Unmark stock counted" : "Mark stock counted" },
                  { key: "newArrival", label: record.isNewArrival ? "Unmark new arrival" : "Mark new arrival" },
                  { type: "divider" },
                  { key: "delete", label: "Delete record", icon: <DeleteOutlined />, danger: true },
                ],
                onClick: ({ key }) => {
                  if (key === "edit") {
                    setQuantity(record.quantity);
                    setRemark(record.remark);
                    setEditing(true);
                  } else if (key === "stockCounted") {
                    void onStockCounted(!record.stockCounted).catch(() => undefined);
                  } else if (key === "newArrival") {
                    void onNewArrival(!record.isNewArrival).catch(() => undefined);
                  } else if (key === "delete") {
                    setDeleteError(undefined);
                    setDeleteOpen(true);
                  }
                },
              }}
            >
              <Button type="text" disabled={busy} icon={<MoreOutlined />} aria-label={`More actions for item ${itemNumber}`} />
            </Dropdown>
          </div>
        </div>
      </div>
      <Modal
        title="Delete movement record?"
        open={deleteOpen}
        centered
        width={440}
        okText="Delete record"
        cancelText="Keep record"
        okButtonProps={{ danger: true, disabled: busy }}
        cancelButtonProps={{ autoFocus: true, disabled: deleting }}
        confirmLoading={deleting}
        mask={{ closable: false }}
        closable={!deleting}
        keyboard={!deleting}
        onCancel={() => { if (!deleting) setDeleteOpen(false); }}
        onOk={async () => {
          setDeleteError(undefined);
          try {
            await onDelete();
            setDeleteOpen(false);
          } catch (error) {
            setDeleteError(errorMessage(error));
          }
        }}
      >
        <Paragraph>This removes the item from this movement, including its photo link, quantity, note and flags. This cannot be undone here.</Paragraph>
        <div className={styles.deleteRecordSummary}>
          <Text strong>Item {String(itemNumber).padStart(2, "0")} · {record.fromLocation} → {record.toLocation}</Text>
          <Text>{isValidMovementQuantity(record.quantity) ? `${record.quantity} pieces` : "Quantity not entered"}</Text>
          <Text type="secondary">{record.movementId}</Text>
        </div>
        <Paragraph type="secondary">The original photo in Google Drive will be kept.</Paragraph>
        {deleteError ? <Alert type="error" showIcon title={deleteError} /> : null}
      </Modal>
    </Card>
  );
}

function groupByShop(records: ProductMovementRecord[]): Record<string, ProductMovementRecord[]> {
  const groups = new Map<string, ProductMovementRecord[]>();
  for (const record of records) {
    const shop = record.shopId || record.shopName || "Unknown";
    groups.set(shop, [...(groups.get(shop) || []), record]);
  }
  return Object.fromEntries(groups);
}

function sumQuantity(records: ProductMovementRecord[]): number {
  return records.reduce((sum, record) => sum + toNumber(record.quantity), 0);
}

function without(values: Set<string>, value: string): Set<string> {
  const next = new Set(values);
  next.delete(value);
  return next;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Movement request failed.";
}

const movementTheme = {
  components: {
    Button: {
      borderRadius: 16,
      borderRadiusLG: 16,
      borderRadiusSM: 16,
      controlHeight: 44,
      controlHeightLG: 44,
      controlHeightSM: 44,
    },
  },
  token: {
    colorPrimary: "#157347",
    colorBgLayout: "#f3f5f4",
    colorBorderSecondary: "#e1e5e2",
    borderRadius: 12,
    controlHeight: 44,
    controlHeightLG: 48,
    fontFamily: "Arial, Helvetica, sans-serif",
  },
};
