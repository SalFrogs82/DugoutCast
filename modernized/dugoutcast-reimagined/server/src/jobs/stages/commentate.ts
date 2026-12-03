// game.commentate: per half-inning (bounded pool): digest -> write (script.v1, guarded, attempt budget 3) -> fill slots
// -> validate (backstop) -> budget -> voice each line (voice.v1, guarded, budget 2) -> measure -> fit or rewrite once
// (RB-052) -> schedule (RB-042); replaces the half-inning's lines in one transaction and bumps its generation (RB-063).
// A half-inning whose script fails after its attempts gets no lines and a review item; no fallback text (RB-046).
//
// NOT IMPLEMENTED YET. The pure pieces it composes are implemented and tested: domain/script/{digest,slots,validate,
// budget,schedule}.ts, ai/prompts/{script,voice}.v1.ts, media/audio.ts (decode, fitLine), ai/guard.ts.
// Pending rules: RB-040, RB-046, RB-049 (P1), RB-017 end to end.

import { NotImplementedError } from "../../errors.ts";
import type { StageContext } from "../context.ts";
import type { GameJobData } from "../queue.ts";

export async function runCommentate(_ctx: StageContext, _data: GameJobData): Promise<void> {
  throw new NotImplementedError("commentate stage (RB-040, RB-046)");
}
