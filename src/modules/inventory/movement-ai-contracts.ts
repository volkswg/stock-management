export type MovementAISuggestion = {
  id: string;
  productCode: string;
  productName: string;
  variant: string;
  imageUrl: string;
};

export type MovementAIResult = {
  suggestions: MovementAISuggestion[];
  usage: { calls: number; inputTokens: number | null; outputTokens: number | null };
  unavailablePhotos?: number;
  additionalMatchesUnavailable?: true;
  reused?: true;
};

export const movementAIFixtureId = /^UAT-TRANSFER-AI-[A-Z0-9-]{1,70}$/;
export const movementAIFixturePhoto = /^\/assets\/movement-ai-uat\/(chair-red|chair-blue|desk|red-label|unlisted|unclear)\.png$/;
export const movementAIMaxCandidates = 5;
export const movementAIMaxSeenProducts = 30;
export const productMovementPageSize = 100;

export function isMovementAIProductId(id: unknown): id is string {
  return typeof id === "string" && /^[1-9][0-9]{0,18}$/.test(id) &&
    (id.length < 19 || id <= "9223372036854775807");
}

export type ProductMovementCandidate = {
  itemId: string;
  movementId: string;
  shopKey: string;
  from: string;
  to: string;
  quantity: string | null;
  imageUrl: string;
  revision: string;
};

export type ProductMovementMatch = ProductMovementCandidate & { score: number };
export type ProductMovementSearch = {
  matches: ProductMovementMatch[];
  nextBefore: string | null;
  scanned: number;
  unavailablePhotos: number;
  referenceCount: number;
};

// Production uses existing master/item ID syntax. Never use the fixture
// namespace to address a production row, even if fixtures were imported there.
const recordId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export function movementAIIdsAllowed(environment: "preview" | "production", master: string, item: string) {
  if (environment === "preview") return movementAIFixtureId.test(master) && movementAIFixtureId.test(item);
  return [master, item].every(id => recordId.test(id) && !/^UAT-/i.test(id));
}
