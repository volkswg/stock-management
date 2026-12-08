export const maxOrderSearchImageBytes = 512 * 1024;

export type OrderImageMatch = {
  orderId: string;
  orderStatus: string;
  orderDate: string;
  itemId: string;
  itemCode: string;
  productName: string;
  variant: string;
  imageUrl: string;
  matchKind?: "likely";
};
