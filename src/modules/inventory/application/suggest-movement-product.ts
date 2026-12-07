import { movementAIMaxCandidates, type MovementAIResult, type MovementAISuggestion } from "../movement-ai-contracts";

export type Clues = { code: string; terms: string[] };
export type Usage = { inputTokens: number; outputTokens: number } | null;
export type Candidate = MovementAISuggestion & { photo: string; exact: boolean };
type Reply<T> = { value: T; usage: Usage };

export async function suggestMovementProduct(input: {
  photo: string;
  find: (clues: Clues) => Promise<Candidate[]>;
  extract: (photo: string) => Promise<Reply<Clues>>;
  compare: (photo: string, candidates: Candidate[]) => Promise<Reply<string[]>>;
}): Promise<MovementAIResult> {
  const first = await input.extract(input.photo);
  const candidates = (await input.find(first.value)).slice(0, movementAIMaxCandidates);
  const exact = candidates.filter(row => row.exact);
  const comparable = candidates.filter(row => row.photo);
  const usages = [first.usage];
  let selected: Candidate[] = [];
  if (exact.length === 1) {
    selected = exact;
  } else if (comparable.length) {
    const ranked = await input.compare(input.photo, comparable);
    usages.push(ranked.usage);
    const allowed = new Map(comparable.map(row => [row.id, row]));
    selected = [...new Set(ranked.value)].flatMap(id => {
      const match = allowed.get(id);
      return match ? [match] : [];
    }).slice(0, 3);
  }
  const sum = (key: "inputTokens" | "outputTokens") => usages.every(Boolean)
    ? usages.reduce((total, row) => total + (row?.[key] ?? 0), 0) : null;
  return {
    suggestions: selected.map(({ id, productCode, productName, variant, imageUrl }) => ({ id, productCode, productName, variant, imageUrl })),
    usage: { calls: usages.length, inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens") },
  };
}
