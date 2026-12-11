import { movementAIMaxCandidates, type MovementAIResult, type MovementAISuggestion } from "../movement-ai-contracts";

export type Clues = { code: string; terms: string[] };
export type Usage = { inputTokens: number; outputTokens: number } | null;
export type Candidate = MovementAISuggestion & { photo: string; exact: boolean };
type Reply<T> = { value: T; usage: Usage };

export async function suggestMovementProduct(input: {
  photo: string;
  findSamePhoto?: () => Promise<MovementAISuggestion[]>;
  searchPhotos?: (photo: string) => Promise<MovementAIResult>;
  find: (clues: Clues) => Promise<Candidate[]>;
  extract: (photo: string) => Promise<Reply<Clues>>;
  compare: (photo: string, candidates: Candidate[]) => Promise<Reply<string[]>>;
}): Promise<MovementAIResult> {
  const samePhoto = await input.findSamePhoto?.();
  if (samePhoto?.length) {
    return { suggestions: samePhoto, usage: { calls: 0, inputTokens: 0, outputTokens: 0 } };
  }
  const visual = await input.searchPhotos?.(input.photo);
  if (visual?.suggestions.length) return visual;

  const count = (usage: Usage) => ({ calls: 1, inputTokens: usage?.inputTokens ?? null, outputTokens: usage?.outputTokens ?? null });
  const first = await input.extract(input.photo);
  const candidates = (await input.find(first.value)).slice(0, movementAIMaxCandidates);
  const exact = candidates.filter(row => row.exact);
  const comparable = candidates.filter(row => row.photo);
  const usages = visual ? [visual.usage, count(first.usage)] : [count(first.usage)];
  let selected: Candidate[] = [];
  if (exact.length === 1) {
    selected = exact;
  } else if (comparable.length) {
    const ranked = await input.compare(input.photo, comparable);
    usages.push(count(ranked.usage));
    const allowed = new Map(comparable.map(row => [row.id, row]));
    selected = [...new Set(ranked.value)].flatMap(id => {
      const match = allowed.get(id);
      return match ? [match] : [];
    }).slice(0, 3);
  }
  const sum = (key: "inputTokens" | "outputTokens") => usages.every(row => row[key] !== null)
    ? usages.reduce((total, row) => total + (row[key] ?? 0), 0) : null;
  return {
    suggestions: selected.map(({ id, productCode, productName, variant, imageUrl }) => ({ id, productCode, productName, variant, imageUrl })),
    usage: { calls: usages.reduce((total, row) => total + row.calls, 0), inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens") },
    ...(visual?.unavailablePhotos ? { unavailablePhotos: visual.unavailablePhotos } : {}),
  };
}
