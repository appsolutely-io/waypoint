export const appendComposerText = (current: string, next: string): string =>
  current.trim() ? `${current}${/\s$/.test(current) ? "" : " "}${next}` : next;

type DraftWrite = (draft: string) => Promise<void>;
const replacements = new WeakSet<DraftWrite>();

export function markComposerReplacement(write: DraftWrite): void {
  replacements.add(write);
}

export function takeComposerReplacement(write: DraftWrite): boolean {
  return replacements.delete(write);
}
