export const maxMovementDestinationItems = 50;

export type MovementDestinationShop = { id: string; name: string };
export type MovementDestinationItem = { id: string; revision: string };
export type MovementDestinationOptions = {
  available: boolean;
  shops: MovementDestinationShop[];
  items: Array<MovementDestinationItem & { shopId: string }>;
};
export type MovementDestinationChange = {
  shopId: string;
  sourceShopId: string;
  items: MovementDestinationItem[];
};
