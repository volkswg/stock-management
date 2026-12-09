import { ShipmentStatus, type ShipmentOrder } from "../contracts";
import type { ShipmentOrderLinkStore } from "./ports/shipment-order-link-store";

export type LinkOrderToShipmentResult = {
  shipmentOrder: ShipmentOrder;
  created: boolean;
};

export type LinkOrderToShipmentErrorCode =
  | "shipment_not_found"
  | "order_not_found"
  | "order_already_linked"
  | "shipment_link_changed"
  | "shipment_not_linkable";

export class LinkOrderToShipmentError extends Error {
  constructor(
    readonly code: LinkOrderToShipmentErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LinkOrderToShipmentError";
  }
}

export type LinkOrderInput = {
  shipmentId: string;
  orderId: string;
  createdBy: string;
  expectedShipmentId?: string;
};

export type LinkOrderDependencies = {
  store: ShipmentOrderLinkStore;
  now: () => string;
  createId: () => string;
};

export async function linkOrderToShipment(
  { shipmentId, orderId, createdBy, expectedShipmentId }: LinkOrderInput,
  { store, now: readClock, createId }: LinkOrderDependencies,
): Promise<LinkOrderToShipmentResult> {
  const snapshot = await store.readLinkSnapshot();
  const shipment = snapshot.findActiveShipment(shipmentId);
  if (!shipment) {
    throw new LinkOrderToShipmentError(
      "shipment_not_found",
      "Shipment not found.",
    );
  }

  const orderExists = snapshot.hasActiveOrder(orderId);
  if (!orderExists) {
    throw new LinkOrderToShipmentError("order_not_found", "Order not found.");
  }

  const existingLink = snapshot.findLatestActiveLink(orderId);
  if (expectedShipmentId !== undefined && existingLink?.shipmentId !== expectedShipmentId) {
    throw shipmentLinkChanged();
  }
  if (existingLink?.shipmentId === shipmentId) {
    return { shipmentOrder: existingLink, created: false };
  }
  if (existingLink && expectedShipmentId === undefined) {
    throw new LinkOrderToShipmentError(
      "order_already_linked",
      "Order is already linked to another shipment.",
    );
  }

  if (existingLink && !canEditShipment(snapshot.findActiveShipment(existingLink.shipmentId)?.readStatus())) {
    throw new LinkOrderToShipmentError(
      "shipment_not_linkable",
      "Only orders in draft or ready-to-ship shipments can be moved.",
    );
  }
  if (!canEditShipment(shipment.readStatus())) {
    throw new LinkOrderToShipmentError(
      "shipment_not_linkable",
      "Orders can only be linked to draft or ready-to-ship shipments.",
    );
  }

  const now = readClock();
  const shipmentOrder: ShipmentOrder = {
    id: createId(),
    shipmentId,
    orderId,
    createdAt: now,
    updatedAt: now,
    deletedAt: "",
    createdBy,
  };

  // Both records change in the command transaction. The unique active link
  // stays enforced, and rollback restores the original link if insertion fails.
  if (existingLink && !(await store.retireShipmentOrder(existingLink, now))) {
    throw shipmentLinkChanged();
  }
  await store.appendShipmentOrder(shipmentOrder);

  return { shipmentOrder, created: true };
}

function canEditShipment(value: string | undefined): boolean {
  return value === ShipmentStatus.Draft || value === ShipmentStatus.ReadyToShip;
}

function shipmentLinkChanged() {
  return new LinkOrderToShipmentError(
    "shipment_link_changed",
    "The linked shipment changed. Refresh the order before editing it again.",
  );
}
