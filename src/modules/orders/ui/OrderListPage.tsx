"use client";

import {
  FilterOutlined,
  LeftOutlined,
  RightOutlined,
  InboxOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  TruckOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  ConfigProvider,
  Empty,
  Input,
  Modal,
  Pagination,
  Select,
  Space,
  Tabs,
  Typography,
} from "antd";
import { useEffect, useRef, useState } from "react";
import type { OrderListQuery, OrderListItem, OrderListPageResult } from "@/modules/orders/contracts";
import { getOrderPage } from "./api";
import { OrderMobileCard } from "./OrderMobileCard";
import { OrderImageSearchButton, OrderImageSearchResults, useOrderImageSearch } from "./OrderListImageSearch";
import styles from "./orders.module.css";
import mobile from "./ordersMobile.module.css";

const { Text, Title } = Typography;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

function readPageFromUrl(): number {
  const value = new URL(window.location.href).searchParams.get("page");
  if (!value || !/^[1-9]\d*$/.test(value)) return 1;
  const page = Number(value);
  return Number.isSafeInteger(page) ? page : 1;
}

function readPageSizeFromUrl(): number {
  const value = new URL(window.location.href).searchParams.get("pageSize");
  return PAGE_SIZE_OPTIONS.find((size) => String(size) === value) ?? 10;
}

function writePaginationToUrl(page: number, pageSize: number, deliveryStatus: DeliveryStatusFilter): void {
  const url = new URL(window.location.href);
  if (page === 1) url.searchParams.delete("page");
  else url.searchParams.set("page", String(page));
  if (pageSize === 10) url.searchParams.delete("pageSize");
  else url.searchParams.set("pageSize", String(pageSize));
  if (deliveryStatus === "all") url.searchParams.delete("deliveryStatus");
  else url.searchParams.set("deliveryStatus", deliveryStatus);
  if (url.href !== window.location.href) {
    window.history.replaceState(window.history.state, "", url);
  }
}

type ShipmentLinkFilter = "all" | "linked" | "not-linked";
type DeliveryStatusFilter = NonNullable<OrderListQuery["deliveryStatus"]>;
const DELIVERY_FILTER_OPTIONS: { label: string; value: DeliveryStatusFilter }[] = [
  { label: "All delivery counts", value: "all" },
  { label: "Not counted", value: "not-counted" },
  { label: "Short", value: "short" },
  { label: "Not counted or short", value: "not-counted-or-short" },
];
function readDeliveryStatusFromUrl(): DeliveryStatusFilter {
  const value = new URL(window.location.href).searchParams.get("deliveryStatus");
  return DELIVERY_FILTER_OPTIONS.find(option => option.value === value)?.value ?? "all";
}
const SHIPMENT_FILTER_OPTIONS: { label: string; value: ShipmentLinkFilter }[] = [
  { label: "All shipments", value: "all" },
  { label: "Linked", value: "linked" },
  { label: "Not linked", value: "not-linked" },
];

const STATUS_FILTERS = [
  { label: "All", key: "all" },
  { label: "In progress", key: "in-progress" },
  { label: "Complete", key: "completed" },
];

export function OrderListPage() {
  const imageSearch = useOrderImageSearch();
  const [result, setResult] = useState<OrderListPageResult & {requestKey: string; error?: string}>();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<OrderListQuery["status"]>("all");
  const [shipmentLink, setShipmentLink] =
    useState<ShipmentLinkFilter>("all");
  const [deliveryStatus, setDeliveryStatus] = useState<DeliveryStatusFilter>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [requestId, setRequestId] = useState(0);
  const [initialized, setInitialized] = useState(false);
  const [search, setSearch] = useState("");
  const requestKey = JSON.stringify([page,pageSize,search,status,shipmentLink,deliveryStatus,requestId]);
  const current = query === search && result?.requestKey === requestKey ? result : undefined;
  const loading = current === undefined;
  const error = current?.error;
  const total = current?.total ?? 0;
  const currentPage = current?.page ?? page;
  const visibleOrders = current?.orders ?? [];
  const [expandProducts, setExpandProducts] = useState(true);
  const [productExpansion, setProductExpansion] = useState(new Map<string, boolean>());
  const [filterDraft, setFilterDraft] = useState<{shipmentLink: ShipmentLinkFilter; deliveryStatus: DeliveryStatusFilter}>();
  const activeFilterCount = Number(shipmentLink !== "all") + Number(deliveryStatus !== "all");
  const listTop = useRef<HTMLDivElement>(null);
  const expanded = (id: string) => productExpansion.get(id) ?? expandProducts;
  const ordersWithProducts = visibleOrders.filter(order => order.productImages.length || order.productsWithoutImages?.length);
  const anyProductsExpanded = ordersWithProducts.some(order => expanded(order.id));
  const reload = () => setRequestId(value => value + 1);

  useEffect(() => {
    const restorePage = () => {
      setPage(readPageFromUrl());
      setPageSize(readPageSizeFromUrl());
      setDeliveryStatus(readDeliveryStatusFromUrl());
      setInitialized(true);
    };
    restorePage();
    window.addEventListener("popstate", restorePage);
    return () => window.removeEventListener("popstate", restorePage);
  }, []);

  const changePage = (value: number, nextPageSize = pageSize, nextDeliveryStatus = deliveryStatus): void => {
    setPage(value);
    writePaginationToUrl(value, nextPageSize, nextDeliveryStatus);
  };

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query), 250);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!initialized || query !== search) return;
    const controller = new AbortController();
    let active = true;
    getOrderPage({page,pageSize,query:search,status,shipmentLink,deliveryStatus,includeProductLinkStatus:true},controller.signal)
      .then((response) => {
        if (!active) return;
        setResult({...response,requestKey});
        writePaginationToUrl(response.page,pageSize,deliveryStatus);
      })
      .catch((requestError: unknown) => {
        if (active) setResult({requestKey,orders:[],total:0,page,pageSize,error:requestError instanceof Error ? requestError.message : "Failed to load orders."});
      });
    return () => { active = false; controller.abort(); };
  }, [initialized,page,pageSize,query,search,status,shipmentLink,deliveryStatus,requestId,requestKey]);

  const rememberCount = (orderId: string, itemId: string, deliveredQuantity: string) => {
    // A saved count can remove an order from the filtered result. Refresh its
    // membership, total and page from the server after acknowledgement.
    if (deliveryStatus !== "all") { reload(); return; }
    // Only an acknowledged update changes the displayed count, and only on
    // the currently displayed page. No second list GET after a confirmed write.
    setResult(previous => {
      if (previous?.requestKey !== requestKey) return previous;
      return {...previous, orders: previous.orders.map(order => {
        if (order.id !== orderId) return order;
        const update = (item: OrderListItem["productImages"][number]) =>
          item.id === itemId ? { ...item, deliveredQuantity } : item;
        return {
          ...order,
          productImages: order.productImages.map(update),
          ...(order.productsWithoutImages ? {productsWithoutImages: order.productsWithoutImages.map(update)} : {}),
        };
      })};
    });
  };

  const renderPager = (bottom: boolean) => {
    const start = (currentPage - 1) * pageSize;
    const move = (next: number) => {
      changePage(next);
      if (bottom) listTop.current?.scrollIntoView({block: "start"});
    };
    return (
      <nav aria-label={bottom ? "Orders pagination below list" : "Orders pagination above list"}
        className={mobile.pager + (bottom ? " " + mobile.pagerBottom : "")}>
        <span aria-live={bottom ? undefined : "polite"}>{visibleOrders.length
          ? (start + 1) + "–" + (start + visibleOrders.length) + " of " + total + " orders"
          : loading ? "Loading orders…" : error ? "Orders unavailable" : "0 orders"}</span>
        <Pagination
          className={mobile.desktopOnly}
          current={currentPage}
          pageSize={pageSize}
          total={total}
          disabled={loading || total === 0}
          responsive
          showSizeChanger={false}
          onChange={move}
        />
        <div className={mobile.compactPagerButtons}>
          <Button aria-label="Previous page" icon={<LeftOutlined />} disabled={loading || !total || currentPage <= 1}
            onClick={() => move(currentPage - 1)} />
          <Button aria-label="Next page" icon={<RightOutlined />} disabled={loading || currentPage * pageSize >= total}
            onClick={() => move(currentPage + 1)} />
        </div>
      </nav>
    );
  };

  return (
    <ConfigProvider
      theme={{
        token: {
          colorPrimary: "#157347",
          colorBgLayout: "#f3f5f4",
          colorBorderSecondary: "#e1e5e2",
          borderRadius: 6,
          fontFamily: "Arial, Helvetica, sans-serif",
        },
      }}
    >
      <div className={styles.appShell}>
        <main className={styles.content + " " + mobile.listContent}>
          <header className={styles.pageHeader + " " + mobile.listHeader}>
            <div>
              <Text className={styles.eyebrow + " " + mobile.desktopOnly}>Order management</Text>
              <Title level={1}>Orders</Title>
              <Text type="secondary" className={mobile.desktopOnly}>
                Track incoming orders from creation through completion.
              </Text>
            </div>
            <Space className={styles.pageActions + " " + mobile.listActions} wrap>
              <Button
                href="/orders/create"
                icon={<PlusOutlined />}
                type="primary"
              >
                Create order
              </Button>
              <Button href="/shipments" icon={<TruckOutlined />}>
                Shipments
              </Button>
            </Space>
          </header>

          <Card className={styles.orderList + " " + mobile.listPanel} styles={{ body: { padding: 0 } }}>
            <div className={styles.listToolbar + " " + mobile.toolbar}>
              <Input
                aria-label="Search orders"
                allowClear
                className={imageSearch.enabled ? `${styles.searchInput} ${styles.withPhotoSearch}` : styles.searchInput}
                prefix={<SearchOutlined />}
                suffix={imageSearch.enabled ? <OrderImageSearchButton lookup={imageSearch}/> : undefined}
                placeholder="Seller, user or order ref"
                value={query}
                disabled={!!imageSearch.photo}
                onChange={(event) => {
                  setQuery(event.target.value);
                  changePage(1);
                }}
              />
              {!imageSearch.photo && <>
              <Select<ShipmentLinkFilter>
                aria-label="Filter orders by shipment link"
                className={styles.shipmentFilter + " " + mobile.desktopOnly}
                options={SHIPMENT_FILTER_OPTIONS}
                value={shipmentLink}
                onChange={(value) => {
                  setShipmentLink(value);
                  changePage(1);
                }}
              />
              <Select<DeliveryStatusFilter>
                aria-label="Filter orders by delivery count"
                className={styles.deliveryFilter + " " + mobile.desktopOnly}
                options={DELIVERY_FILTER_OPTIONS}
                value={deliveryStatus}
                onChange={value => { setDeliveryStatus(value); changePage(1, pageSize, value); }}
              />
              <div className={mobile.mobileOnly}>
                <Button icon={<FilterOutlined aria-hidden />} onClick={() => setFilterDraft({shipmentLink, deliveryStatus})}>
                  {activeFilterCount ? `Filters (${activeFilterCount})` : "Filters"}
                </Button>
              </div>
              {filterDraft && <Modal
                title="Filter orders" open centered width={420} okText="Apply"
                onCancel={() => setFilterDraft(undefined)}
                onOk={() => {
                  setShipmentLink(filterDraft.shipmentLink);
                  setDeliveryStatus(filterDraft.deliveryStatus);
                  changePage(1, pageSize, filterDraft.deliveryStatus);
                  setFilterDraft(undefined);
                }}
              >
                <label className={mobile.filterField}>
                  <span>Shipment</span>
                  <select aria-label="Filter orders by shipment link" value={filterDraft.shipmentLink}
                    onChange={event => setFilterDraft({...filterDraft, shipmentLink: event.target.value as ShipmentLinkFilter})}>
                    {SHIPMENT_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
                <label className={mobile.filterField}>
                  <span>Delivery count</span>
                  <select aria-label="Filter orders by delivery count" value={filterDraft.deliveryStatus}
                    onChange={event => setFilterDraft({...filterDraft, deliveryStatus: event.target.value as DeliveryStatusFilter})}>
                    {DELIVERY_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
              </Modal>}
              </>}
            </div>

            {imageSearch.photo ? <OrderImageSearchResults lookup={imageSearch}/> : <>
            <Tabs
              activeKey={status}
              className={styles.filterTabs + " " + mobile.tabs}
              items={STATUS_FILTERS}
              onChange={(value) => {
                setStatus(value as OrderListQuery["status"]);
                changePage(1);
              }}
            />

            <div ref={listTop}>
              <div className={mobile.settings}>
                <label htmlFor="orders-page-size">
                  <span>Orders per page</span>
                  <select id="orders-page-size" aria-label="Orders per page" value={pageSize} disabled={!initialized}
                    onChange={event => {
                      const size = Number(event.target.value);
                      if (!PAGE_SIZE_OPTIONS.includes(size)) return;
                      setPageSize(size);
                      changePage(1, size);
                    }}>
                    {PAGE_SIZE_OPTIONS.map(size => <option key={size} value={size}>{size}</option>)}
                  </select>
                </label>
                {ordersWithProducts.length > 0 && <Button type="text" className={mobile.bulkToggle}
                  onClick={() => { setExpandProducts(!anyProductsExpanded); setProductExpansion(new Map()); }}>
                  {anyProductsExpanded ? "Collapse all" : "Expand all"}
                </Button>}
              </div>
              {renderPager(false)}
            </div>

            <section aria-label="Orders list" className={mobile.orderCards}>
              {loading ? (
                Array.from({ length: 3 }, (_, index) => (
                  <Card loading key={index} />
                ))
              ) : visibleOrders.length > 0 ? (
                visibleOrders.map((order) => (
                  <OrderMobileCard key={order.id} order={order} expanded={expanded(order.id)}
                    onToggle={() => setProductExpansion(previous => new Map(previous).set(order.id, !(previous.get(order.id) ?? expandProducts)))}
                    onCountSaved={rememberCount} onReload={reload} />
                ))
              ) : (
                <div className={mobile.emptyOrders}><OrderEmptyState filtered={deliveryStatus !== "all"} /></div>
              )}
            </section>

            {error ? (
              <Alert
                className={styles.errorAlert}
                type="error"
                showIcon
                title="Orders could not be loaded"
                description={error}
                action={
                  <Button
                    icon={<ReloadOutlined />}
                    onClick={reload}
                  >
                    Retry
                  </Button>
                }
              />
            ) : null}

            {renderPager(true)}
            </>}
          </Card>
        </main>
      </div>
    </ConfigProvider>
  );
}

function OrderEmptyState({filtered}: {filtered: boolean}) {
  return (
    <Empty
      image={<InboxOutlined className={styles.emptyIcon} />}
      description={
        <Space orientation="vertical" size={2}>
          <Text strong>{filtered ? "No matching orders" : "No orders yet"}</Text>
          <Text type="secondary">
            {filtered ? "Try another delivery count filter." : "Orders created from LINE will appear here."}
          </Text>
        </Space>
      }
    />
  );
}
