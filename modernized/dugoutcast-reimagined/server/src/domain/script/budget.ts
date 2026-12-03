// Words budget per line (RB-041): a line for a play starts between 0.5 s before and 1.0 s after the play and
// has at most floor((nextPlay - start) x wordsPerSecond x tempo) words.

export const START_LEAD_SEC = 0.5;
export const START_LAG_SEC = 1.0;

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

export function lineStartWindow(playSec: number): { earliest: number; latest: number } {
  return { earliest: playSec - START_LEAD_SEC, latest: playSec + START_LAG_SEC };
}

/** Default start: the play itself, or right after the previous line if that ends later (never before the window). */
export function lineStart(playSec: number, previousLineEndSec: number | null): number {
  const { earliest } = lineStartWindow(playSec);
  return Math.max(earliest, playSec, previousLineEndSec ?? -Infinity);
}

export function maxWords(startSec: number, nextPlaySec: number, wordsPerSec: number, tempo: number): number {
  const raw = (nextPlaySec - startSec) * wordsPerSec * tempo;
  return Math.max(0, Math.floor(raw + 1e-9));
}

export function fitsBudget(text: string, limit: number): boolean {
  return wordCount(text) <= limit;
}

export function splitSentences(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Cuts a line at the last sentence boundary that fits. When not even the first sentence fits, returns the first
 * `limit` words (method "words") so a play-by-play line still exists; the caller may prefer to drop a color line.
 */
export function cutToFit(text: string, limit: number): { text: string; method: "none" | "sentence" | "words" } {
  if (wordCount(text) <= limit) return { text: text.trim(), method: "none" };
  const sentences = splitSentences(text);
  let kept = "";
  for (const s of sentences) {
    const next = kept ? `${kept} ${s}` : s;
    if (wordCount(next) > limit) break;
    kept = next;
  }
  if (kept) return { text: kept, method: "sentence" };
  const words = text.trim().split(/\s+/).slice(0, Math.max(1, limit));
  return { text: words.join(" ").replace(/[,;:\-–—]+$/, ""), method: "words" };
}
