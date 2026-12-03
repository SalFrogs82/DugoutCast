// RB-107: on needs_review the affected ranges are listed (RB-017 failed windows, RB-031 line-score mismatch,
// RB-046 missing commentary, RB-070 cost ceiling).

import type { ReviewItem } from "../api/types.ts";
import { stageLabel } from "../domain/game.ts";
import { formatRange } from "../player/time.ts";

export interface ReviewListProps {
  items: readonly ReviewItem[];
  onJump?: (seconds: number) => void;
}

export function ReviewList({ items, onJump }: ReviewListProps) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="review-heading" className="rounded-lg border border-amber-300 bg-amber-50 p-3">
      <h2 id="review-heading" className="font-semibold">
        Parts that need a look
      </h2>
      <ul className="mt-2 flex flex-col gap-1 text-sm">
        {items.map((item, i) => (
          <li key={`${item.stage}-${item.fromSec}-${i}`}>
            {onJump ? (
              <button type="button" onClick={() => onJump(item.fromSec)} className="font-mono underline">
                {formatRange(item.fromSec, item.toSec)}
              </button>
            ) : (
              <span className="font-mono">{formatRange(item.fromSec, item.toSec)}</span>
            )}{" "}
            · {item.reason} <span className="text-slate-500">({stageLabel(item.stage)})</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
