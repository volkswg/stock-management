export type TransferPosting = {
  id: string; movementId: string; itemId: string; quantity: string;
  from: string; to: string; reversesId: string | null; note: string; createdAt: string;
};
export type TransferReview = {
  revision: string; productId: string | null; productLabel: string | null; quantity: string;
  from: string | null; to: string | null; eligibleRoute: boolean; delivered: boolean; available: string | null;
  last: TransferPosting | null;
};
export type TransferCommand = {
  mode: 'link' | 'unlink' | 'post' | 'reverse'; revision: string; expectedPostingId: string | null;
  productId?: string; expectedProductId?: string; note?: string;
};
export type ProductInventory = {
  balances: { locationId: string; locationName: string; quantity: string }[];
  transfers: TransferPosting[];
};

export type ProductLinkedMovement = {
  itemId: string;
  movementId: string;
  shopKey: string;
  packingDate: string | null;
  from: string;
  to: string;
  quantity: string | null;
  delivered: boolean;
  imageUrl: string | null;
};

export type ProductLinkedMovements = {
  records: ProductLinkedMovement[];
  nextBefore: string | null;
  totalQuantity: string | null;
};

export type MovementPackingProduct = {
  id: string; label: string; imageUrl: string; active: boolean;
};
export type MovementPacking = Record<string, MovementPackingProduct | null>;
