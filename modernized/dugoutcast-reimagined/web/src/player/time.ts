// RB-103 (fixes BR-061, where minutes never rolled over: 75.4 s showed "00:75").
// 75.4 -> "1:15", 3725 -> "1:02:05", 5 -> "0:05". Whole seconds, rounded down; negative or non-finite -> "0:00".

export function formatTime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** "13:32–14:05" for review ranges and play spans. */
export function formatRange(fromSec: number, toSec: number): string {
  return `${formatTime(fromSec)}–${formatTime(toSec)}`;
}
