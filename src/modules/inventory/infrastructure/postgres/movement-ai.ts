import "server-only";
import { currentTransaction } from "@/infrastructure/persistence/postgres/database";
import type { Clues } from "../../application/suggest-movement-product";
import { movementAIMaxCandidates, type MovementAISuggestion } from "../../movement-ai-contracts";
import type { ProductPhotoReference } from "../movement-ai-bridge";

type Source = { id: string; photoId: string | null; imageUrl: string; posted: boolean };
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

export async function readMovementSamePhoto(photoId: string): Promise<MovementAISuggestion[]> {
  const { rows } = await currentTransaction().query<MovementAISuggestion>(`
    SELECT p.id::text,p."productCode",p."productName",coalesce(p.variant,'') AS variant,media."sourceUrl" AS "imageUrl"
    FROM stock_operational.products p
    JOIN stock_operational.media media ON media.id=p."referenceImageMediaId" AND media."deletedAt" IS NULL
    WHERE p."referenceImageMediaId"=$1::uuid AND p."deletedAt" IS NULL AND NOT starts_with(upper(p."productCode"),'UAT-')
    ORDER BY p.id LIMIT 3`, [photoId]);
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
    WHERE NOT starts_with(upper(p."productCode"),'UAT-')
    ORDER BY ranked.position LIMIT 3`, [JSON.stringify(ranked)]);
  return rows;
}

export async function readMovementAICandidates(clues: Clues, environment: "preview" | "production") {
  const { rows } = await currentTransaction().query<MovementAISuggestion & { exact: boolean; score: number }>(`
    SELECT candidates.* FROM (
      SELECT p.id::text,p."productCode",p."productName",coalesce(p.variant,'') AS variant,
        coalesce(media."sourceUrl",'') AS "imageUrl",
        length($1)>0 AND lower(p."productCode")=lower($1) AS exact,
        (SELECT count(*)::int FROM unnest($2::text[]) AS terms(term)
         WHERE position(term IN lower(concat_ws(' ', p."productCode", p."productName", p.variant)))>0) AS score
      FROM stock_operational.products p
      LEFT JOIN stock_operational.media media ON media.id=p."referenceImageMediaId" AND media."deletedAt" IS NULL
      WHERE p."deletedAt" IS NULL AND starts_with(upper(p."productCode"),'UAT-')=$4
        AND (NOT $4 OR starts_with(p."productCode",'UAT-TRANSFER-AI-'))
    ) candidates
    WHERE $4 OR exact OR score>0
    ORDER BY exact DESC,score DESC,("imageUrl"<>'') DESC,id::bigint
    LIMIT $3`, [clues.code, clues.terms, movementAIMaxCandidates, environment === "preview"]);
  return rows;
}
