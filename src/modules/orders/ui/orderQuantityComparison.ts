const labels = { matched: "Matched", partial: "Short", exceeds: "Extra" } as const;

export function compareOrderQuantities(delivered: number | null, quoted: number | null) {
  if (delivered === null || quoted === null || !Number.isInteger(delivered) || !Number.isInteger(quoted) ||
      delivered <= 0 || quoted <= 0) return null;

  const state = delivered === quoted ? "matched" : delivered < quoted ? "partial" : "exceeds";
  return { state, label: labels[state], delivered, quoted } as const;
}
