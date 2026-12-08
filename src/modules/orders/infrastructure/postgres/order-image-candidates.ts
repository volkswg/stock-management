import "server-only";
import { currentTransaction } from "@/infrastructure/persistence/postgres/database";
import type { OrderPhotoReference } from "@/modules/inventory/movement-ai-server";
import type { OrderImageMatch } from "../../order-image-search-contract";

export async function readOrderImageCandidates(
  code: string, terms: string[], preview: boolean,
): Promise<(OrderImageMatch & {exact: boolean})[]> {
  if (!code && !terms.length) return [];
  const { rows } = await currentTransaction().query<OrderImageMatch & {exact: boolean}>(`
    SELECT scored."orderId",scored."orderStatus",scored."orderDate",scored."itemId",
      scored."itemCode",scored."productName",scored.variant,scored."imageUrl",scored.exact
    FROM (
      SELECT o.id AS "orderId",o.status AS "orderStatus",o."createdAt"::text AS "orderDate",
        i.id::text AS "itemId",coalesce(i."productCode",'') AS "itemCode",
        coalesce(p."productName",'') AS "productName",coalesce(p.variant,'') AS variant,
        m."sourceUrl" AS "imageUrl",
        $1<>'' AND (lower(btrim(coalesce(i."productCode",'')))=lower($1)
          OR lower(btrim(coalesce(p."productCode",'')))=lower($1)) AS exact,
        (SELECT count(*) FROM unnest($2::text[]) terms(term)
          WHERE position(term IN lower(concat_ws(' ',i."productCode",p."productCode",p."productName",p.variant)))>0) AS score
      FROM stock_operational.order_items i
      JOIN stock_operational.orders o ON o.id=i."orderId" AND o."deletedAt" IS NULL
      JOIN stock_operational.media m ON m.id=i."imageMediaId" AND m."deletedAt" IS NULL
      LEFT JOIN stock_operational.products p ON p.id=i."productId" AND p."deletedAt" IS NULL
      WHERE i."deletedAt" IS NULL AND coalesce(m."sourceUrl",'')<>''
        AND starts_with(upper(o.id),'UAT-')=$3
    ) scored
    WHERE scored.exact OR scored.score>0
    ORDER BY scored.exact DESC,scored.score DESC,scored."orderDate" DESC,scored."orderId",scored."itemId"
    LIMIT 15`, [code, terms, preview]);
  return rows;
}

export async function readIndexedOrderImageCandidates(references: OrderPhotoReference[]): Promise<OrderImageMatch[]> {
  if (references.length === 0) return [];
  const ranked = references.map((reference, position) => ({ ...reference, position }));
  const { rows } = await currentTransaction().query<OrderImageMatch>(`
    SELECT o.id AS "orderId",o.status AS "orderStatus",o."createdAt"::text AS "orderDate",
      i.id::text AS "itemId",coalesce(i."productCode",'') AS "itemCode",
      coalesce(p."productName",'') AS "productName",coalesce(p.variant,'') AS variant,
      m."sourceUrl" AS "imageUrl"
    FROM jsonb_to_recordset($1::jsonb) AS ranked("orderId" text,"itemId" text,"imageUrl" text,position integer)
    JOIN stock_operational.orders o ON o.id=ranked."orderId" AND o."deletedAt" IS NULL
    JOIN stock_operational.order_items i ON i."orderId"=o.id AND i.id::text=ranked."itemId" AND i."deletedAt" IS NULL
    JOIN stock_operational.media m ON m.id=i."imageMediaId" AND m."deletedAt" IS NULL
      AND btrim(m."sourceUrl")=ranked."imageUrl"
    LEFT JOIN stock_operational.products p ON p.id=i."productId" AND p."deletedAt" IS NULL
    WHERE NOT starts_with(upper(o.id),'UAT-')
    ORDER BY ranked.position`, [JSON.stringify(ranked)]);
  return rows;
}
