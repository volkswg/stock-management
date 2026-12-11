import { movementAIMaxCandidates, type MovementAIResult, type MovementAISuggestion } from "../movement-ai-contracts";

export type Clues = { code: string; terms: string[] };
export type Usage = { inputTokens: number; outputTokens: number } | null;
export type Candidate = MovementAISuggestion & { photo: string; exact: boolean };
type Reply<T> = { value: T; usage: Usage };
const suggestionLimit = 3;

export async function suggestMovementProduct(input: {
  photo: string;
  findSamePhoto?: () => Promise<MovementAISuggestion[]>;
  searchPhotos?: (photo: string, hasSavedMatch: boolean) => Promise<MovementAIResult | undefined>;
  find: (clues: Clues) => Promise<Candidate[]>;
  extract: (photo: string) => Promise<Reply<Clues>>;
  compare: (photo: string, candidates: Candidate[]) => Promise<Reply<string[]>>;
}): Promise<MovementAIResult> {
  const samePhoto = await input.findSamePhoto?.() ?? [];
  const savedMatch = { suggestions: samePhoto.slice(0, suggestionLimit), usage: { calls: 0, inputTokens: 0, outputTokens: 0 } };
  if (samePhoto.length >= suggestionLimit) return savedMatch;

  const visual = await input.searchPhotos?.(input.photo, samePhoto.length > 0);
  if (samePhoto.length) {
    if (!visual) return input.searchPhotos ? { ...savedMatch, additionalMatchesUnavailable: true } : savedMatch;
    const ranked = new Map<string, MovementAISuggestion>();
    for (const candidate of [...samePhoto, ...visual.suggestions]) {
      if (!ranked.has(candidate.id)) ranked.set(candidate.id, candidate);
    }
    return { ...visual, suggestions: [...ranked.values()].slice(0, suggestionLimit) };
  }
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
    }).slice(0, suggestionLimit);
  }
  const sum = (key: "inputTokens" | "outputTokens") => usages.every(row => row[key] !== null)
    ? usages.reduce((total, row) => total + (row[key] ?? 0), 0) : null;
  return {
    suggestions: selected.map(({ id, productCode, productName, variant, imageUrl }) => ({ id, productCode, productName, variant, imageUrl })),
    usage: { calls: usages.reduce((total, row) => total + row.calls, 0), inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens") },
    ...(visual?.unavailablePhotos ? { unavailablePhotos: visual.unavailablePhotos } : {}),
  };
}
