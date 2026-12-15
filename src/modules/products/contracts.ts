export type ProductInput = { productCode: string; productName: string; variant: string };
export type ProductUpdateInput = ProductInput & { excludeFromMovementAI?: boolean };
export type Product = ProductInput & {
  id: string; referenceImageMediaId: string | null; imageUrl: string;
  createdAt: string; updatedAt: string; deletedAt: string | null; revision: string;
  excludeFromMovementAI: boolean;
};
export type ProductCataloguePage = { products: Product[]; nextCursor: string | null };
export type ProductCreateInput = ProductInput & { referenceImageMediaId: string | null; confirmSimilar: boolean };
