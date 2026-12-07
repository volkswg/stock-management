import "server-only";
import { currentTransaction } from "@/infrastructure/persistence/postgres/database";
import type { Clues } from "../../application/suggest-movement-product";
import { movementAIMaxCandidates, type MovementAISuggestion } from "../../movement-ai-contracts";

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

export async function readMovementAICandidates(clues: Clues) {
  const { rows } = await currentTransaction().query<MovementAISuggestion & { exact: boolean }>(`
    SELECT p.id::text,p."productCode",p."productName",coalesce(p.variant,'') AS variant,
      coalesce(media."sourceUrl",'') AS "imageUrl",
      length($1)>0 AND lower(p."productCode")=lower($1) AS exact
    FROM stock_operational.products p
    LEFT JOIN stock_operational.media media ON media.id=p."referenceImageMediaId" AND media."deletedAt" IS NULL
    WHERE p."deletedAt" IS NULL AND starts_with(p."productCode",'UAT-TRANSFER-AI-')
    ORDER BY exact DESC,
      (SELECT count(*) FROM unnest($2::text[]) AS terms(term)
       WHERE position(term IN lower(concat_ws(' ', p."productCode", p."productName", p.variant)))>0) DESC,
      (media.id IS NOT NULL) DESC,p.id
    LIMIT $3`, [clues.code, clues.terms, movementAIMaxCandidates]);
  return rows;
}
