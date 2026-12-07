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
  reused?: true;
};

export const movementAIFixtureId = /^UAT-TRANSFER-AI-[A-Z0-9-]{1,70}$/;
export const movementAIFixturePhoto = /^\/assets\/movement-ai-uat\/(chair-red|chair-blue|desk|red-label|unlisted|unclear)\.png$/;
export const movementAIMaxCandidates = 5;
