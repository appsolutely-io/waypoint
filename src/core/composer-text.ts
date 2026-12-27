export const appendComposerText = (current: string, next: string): string =>
  current.trim() ? `${current}${/\s$/.test(current) ? "" : " "}${next}` : next;
