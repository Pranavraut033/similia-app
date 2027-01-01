export interface PrescriptionDraftItem {
  remedy: string;
  potency: string;
  dose: string;
}

export function addRemedyToDraft(
  items: readonly PrescriptionDraftItem[],
  candidate: PrescriptionDraftItem,
): PrescriptionDraftItem[] {
  const key = `${candidate.remedy.toLowerCase()}::${candidate.potency.toLowerCase()}`;
  const exists = items.some(
    (item) => `${item.remedy.toLowerCase()}::${item.potency.toLowerCase()}` === key,
  );
  if (exists) return [...items];
  return [...items, candidate];
}

export function removeRemedyFromDraft(
  items: readonly PrescriptionDraftItem[],
  index: number,
): PrescriptionDraftItem[] {
  return items.filter((_, i) => i !== index);
}

export function sanitizeTranscriptText(input: string, maxLen = 1200): string {
  return input.slice(0, maxLen);
}
