import "server-only";
import { currentTransaction } from "@/infrastructure/persistence/postgres/database";
import type { Clues } from "../../application/suggest-movement-product";
import { movementAIMaxCandidates, productMovementPageSize, type MovementAISuggestion, type ProductMovementCandidate } from "../../movement-ai-contracts";
import type { ProductPhotoReference } from "../movement-ai-bridge";

type Source = { id: string; photoId: string | null; imageUrl: string; posted: boolean };

export async function readMovementAIExclusionKey(environment: "preview" | "production") {
  // The bridge hashes the same numerically sorted IDs when building its photo index.
  const { rows: [result] } = await currentTransaction().query<{ key: string }>(`
    SELECT encode(sha256(convert_to(coalesce(string_agg(p.id::text, ',' ORDER BY p.id), ''), 'UTF8')), 'hex') AS key
    FROM stock_operational.products p
    WHERE p."deletedAt" IS NULL AND p."excludeFromMovementAI"
      AND starts_with(upper(p."productCode"),'UAT-')=$1`, [environment === "preview"]);
  return result.key;
}
export async function readMovementAIPhoto(masterId: string, itemId: string) {
  const { rows } = await currentTransaction().query<Source>(`
    SELECT m.id,m."productImageMediaId"::text AS "photoId",coalesce(media."sourceUrl",'') AS "imageUrl",
      coalesce((SELECT p."reversesId" IS NULL FROM stock_operational.stock_transfer_postings p
        WHERE p."movementItemId"=m.id ORDER BY p.id DESC LIMIT 1),false) AS posted
    FROM stock_operational.movement_details m
    JOIN stock_operational.movements d ON d.id=m."movementMasterId" AND d."deletedAt" IS NULL
    LEFT JOIN stock_operational.media media ON media.id=m."productImageMediaId" AND media."deletedAt" IS NULL
    WHERE m.id=$2 AND m."movementMasterId"=$1 AND m."deletedAt" IS NULL`, [masterId, itemId]);
  return rows[0];
}

export async function readMovementSamePhoto(photoId: string, seenProductIds: readonly string[] = []): Promise<MovementAISuggestion[]> {
  const { rows } = await currentTransaction().query<MovementAISuggestion>(`
    SELECT p.id::text,p."productCode",p."productName",coalesce(p.variant,'') AS variant,media."sourceUrl" AS "imageUrl"
    FROM stock_operational.products p
    JOIN stock_operational.media media ON media.id=p."referenceImageMediaId" AND media."deletedAt" IS NULL
    WHERE p."referenceImageMediaId"=$1::uuid AND p."deletedAt" IS NULL AND NOT p."excludeFromMovementAI"
      AND NOT starts_with(upper(p."productCode"),'UAT-') AND p.id <> ALL($2::bigint[])
    ORDER BY p.id LIMIT 3`, [photoId, seenProductIds]);
  return rows;
}

export async function readMovementPhotoMatches(references: ProductPhotoReference[]): Promise<MovementAISuggestion[]> {
  if (!references.length) return [];
  const ranked = references.map((reference, position) => ({ ...reference, position }));
  const { rows } = await currentTransaction().query<MovementAISuggestion>(`
    SELECT p.id::text,p."productCode",p."productName",coalesce(p.variant,'') AS variant,media."sourceUrl" AS "imageUrl"
    FROM jsonb_to_recordset($1::jsonb) AS ranked("productId" bigint,"imageUrl" text,position integer)
    JOIN stock_operational.products p ON p.id=ranked."productId" AND p."deletedAt" IS NULL
    JOIN stock_operational.media media ON media.id=p."referenceImageMediaId" AND media."deletedAt" IS NULL
      AND media."sourceUrl"=ranked."imageUrl"
    WHERE NOT p."excludeFromMovementAI" AND NOT starts_with(upper(p."productCode"),'UAT-')
    ORDER BY ranked.position LIMIT 3`, [JSON.stringify(ranked)]);
  return rows;
}

export async function readMovementAICandidates(clues: Clues, environment: "preview" | "production", seenProductIds: readonly string[] = []) {
  const { rows } = await currentTransaction().query<MovementAISuggestion & { exact: boolean; score: number }>(`
    SELECT candidates.* FROM (
      SELECT p.id::text,p."productCode",p."productName",coalesce(p.variant,'') AS variant,
        coalesce(media."sourceUrl",'') AS "imageUrl",
        length($1)>0 AND lower(p."productCode")=lower($1) AS exact,
        (SELECT count(*)::int FROM unnest($2::text[]) AS terms(term)
         WHERE position(term IN lower(concat_ws(' ', p."productCode", p."productName", p.variant)))>0) AS score
      FROM stock_operational.products p
      LEFT JOIN stock_operational.media media ON media.id=p."referenceImageMediaId" AND media."deletedAt" IS NULL
      WHERE p."deletedAt" IS NULL AND NOT p."excludeFromMovementAI" AND starts_with(upper(p."productCode"),'UAT-')=$4
        AND (NOT $4 OR starts_with(p."productCode",'UAT-TRANSFER-AI-')) AND p.id <> ALL($5::bigint[])
    ) candidates
    WHERE $4 OR exact OR score>0
    ORDER BY exact DESC,score DESC,("imageUrl"<>'') DESC,id::bigint
    LIMIT $3`, [clues.code, clues.terms, movementAIMaxCandidates, environment === "preview", seenProductIds]);
  return rows;
}

export async function readProductMovementReferences(productId: string) {
  const db = currentTransaction();
  const { rows: [product] } = await db.query<{ imageUrl: string }>(`
    SELECT coalesce(photo."sourceUrl",'') AS "imageUrl"
    FROM stock_operational.products p
    LEFT JOIN stock_operational.media photo ON photo.id=p."referenceImageMediaId" AND photo."deletedAt" IS NULL
    WHERE p.id=$1::bigint AND p."deletedAt" IS NULL AND NOT starts_with(upper(p."productCode"),'UAT-')`, [productId]);
  if (!product?.imageUrl) return product && { primary: "", angles: [] };
  const { rows } = await db.query<{ imageUrl: string }>(`
    SELECT photo."sourceUrl" AS "imageUrl"
    FROM stock_operational.movement_details m
    JOIN stock_operational.movements d ON d.id=m."movementMasterId" AND d."deletedAt" IS NULL
    JOIN stock_operational.media photo ON photo.id=m."productImageMediaId" AND photo."deletedAt" IS NULL
    WHERE m."productId"=$1::bigint AND m."deletedAt" IS NULL AND photo."sourceUrl"<>$2
      AND NOT starts_with(upper(m.id),'UAT-') AND NOT starts_with(upper(d.id),'UAT-')
    GROUP BY photo."sourceUrl"
    ORDER BY max(m."updatedAt") DESC NULLS LAST, photo."sourceUrl" LIMIT 8`, [productId, product.imageUrl]);
  return { primary: product.imageUrl, angles: rows.map(row => row.imageUrl) };
}

export async function readUnlinkedMovementPhotos(before: string | null, itemIds?: string[]) {
  if (itemIds?.length === 0) return [];
  // Page by item ID so a concurrent link cannot invalidate the next page's cursor.
  const { rows } = await currentTransaction().query<ProductMovementCandidate>(`
    SELECT m.id AS "itemId",d.id AS "movementId",m.revision::text,trim_scale(m.quantity)::text AS quantity,
      coalesce(nullif(m."shopId",''),nullif(m."shopName",''),'Unknown') AS "shopKey",
      coalesce(m."fromLocation",'') AS "from",
      coalesce(nullif(m."toLocation",''),m."shopName",'') AS "to",photo."sourceUrl" AS "imageUrl"
    FROM stock_operational.movement_details m
    JOIN stock_operational.movements d ON d.id=m."movementMasterId" AND d."deletedAt" IS NULL
    JOIN stock_operational.media photo ON photo.id=m."productImageMediaId" AND photo."deletedAt" IS NULL
    WHERE m."productId" IS NULL AND m."deletedAt" IS NULL AND photo."sourceUrl"<>''
      AND m.id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' AND d.id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
      AND NOT starts_with(upper(m.id),'UAT-') AND NOT starts_with(upper(d.id),'UAT-')
      AND ($1::text IS NULL OR m.id<$1)
      AND ($2::text[] IS NULL OR m.id=ANY($2))
      AND NOT coalesce((SELECT p."reversesId" IS NULL FROM stock_operational.stock_transfer_postings p
        WHERE p."movementItemId"=m.id ORDER BY p.id DESC LIMIT 1),false)
    ORDER BY m.id DESC LIMIT $3`, [before, itemIds ?? null, itemIds?.length ?? productMovementPageSize + 1]);
  return rows;
}
