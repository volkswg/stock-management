import { withPersistence } from "@/composition/postgres/route";
import { NextResponse } from "next/server";
import { createBusinessDatabase } from "@/composition/postgres/service";
import { createOrder, listOrders, listOrderPage } from "@/modules/orders/server";
import type { OrderListQuery } from "@/modules/orders/contracts";

export const runtime = "nodejs";

async function GETOperation(request: Request): Promise<NextResponse> {
  try {
    const params = new URL(request.url).searchParams;
    const paged = params.has("page") || params.has("pageSize") || params.has("deliveryStatus") || params.get("includeProductLinkStatus") === "1";
    const query = paged ? parseOrderPage(params) : undefined;
    if (paged && !query) return NextResponse.json({error:"Invalid order pagination or filters."},{status:400});
    const storage = createBusinessDatabase();
    if (query) return NextResponse.json(await listOrderPage({storage,query}));
    const orders = await listOrders({ storage });

    return NextResponse.json({ orders, total: orders.length });
  } catch (error) {
    console.error("Failed to list orders", {
      error: error instanceof Error ? error.message : String(error),
    });

    return NextResponse.json(
      { error: "Failed to load orders." },
      { status: 500 },
    );
  }
}

function parseOrderPage(params: URLSearchParams): OrderListQuery | undefined {
  const page = params.get("page") ?? "1", pageSize = params.get("pageSize") ?? "10";
  const status = params.get("status") ?? "all", shipmentLink = params.get("shipmentLink") ?? "all";
  const deliveryStatus = params.get("deliveryStatus") ?? "all";
  if (!/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page)) || !["10","20","50","100"].includes(pageSize) ||
    !["all","in-progress","completed"].includes(status) || !["all","linked","not-linked"].includes(shipmentLink) ||
    !["all","not-counted","short","not-counted-or-short"].includes(deliveryStatus)) return;
  return {page:Number(page),pageSize:Number(pageSize),query:params.get("query") ?? "",status:status as OrderListQuery["status"],shipmentLink:shipmentLink as OrderListQuery["shipmentLink"],deliveryStatus:deliveryStatus as OrderListQuery["deliveryStatus"],
    ...(params.get("includeProductLinkStatus") === "1" ? {includeProductLinkStatus:true} : {})};
}

async function POSTOperation(request: Request): Promise<NextResponse> {
  const body = await readJsonBody(request);
  const input = parseCreateOrderInput(body);
  if (!input) {
    return NextResponse.json(
      { error: "Enter valid order details." },
      { status: 400 },
    );
  }

  try {
    const storage = createBusinessDatabase();
    const order = await createOrder({
      storage,
      seller: input.seller,
      totalPrice: input.totalPrice,
      remark: input.remark,
      createdBy: "web",
    });

    return NextResponse.json({ order }, { status: 201 });
  } catch (error) {
    console.error("Failed to create order", {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { error: "Failed to create order." },
      { status: 500 },
    );
  }
}

type CreateOrderInput = {
  seller?: string;
  totalPrice?: number | null;
  remark?: string;
};

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

function parseCreateOrderInput(value: unknown): CreateOrderInput | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const seller = value.seller;
  const totalPrice = value.totalPrice;
  const remark = value.remark;
  if (
    (seller !== undefined && typeof seller !== "string") ||
    (typeof seller === "string" && seller.trim().length > 100) ||
    (totalPrice !== undefined &&
      totalPrice !== null &&
      (typeof totalPrice !== "number" ||
        !Number.isFinite(totalPrice) ||
        totalPrice < 0)) ||
    (remark !== undefined && typeof remark !== "string") ||
    (typeof remark === "string" && remark.length > 1000)
  ) {
    return undefined;
  }

  return {
    seller: typeof seller === "string" ? seller.trim() : undefined,
    totalPrice:
      typeof totalPrice === "number" || totalPrice === null
        ? totalPrice
        : undefined,
    remark: typeof remark === "string" ? remark.trim() : undefined,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const GET = withPersistence(GETOperation);
export const POST = withPersistence(POSTOperation);
