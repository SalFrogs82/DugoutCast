// game.assemble: commentary track (RB-053, media/track.ts) + WebVTT captions (RB-055, domain/captions.ts), stored as
// media assets; then, once the playback copy exists, game -> ready, or needs_review when review_items is not empty
// (RB-017), and the broadcast render is queued (broadcast_status none -> queued).
//
// NOT IMPLEMENTED YET (the track builder and caption writer it composes are implemented and tested).

import { NotImplementedError } from "../../errors.ts";
import type { StageContext } from "../context.ts";
import type { GameJobData } from "../queue.ts";

export async function runAssemble(_ctx: StageContext, _data: GameJobData): Promise<void> {
  throw new NotImplementedError("assemble stage (RB-017 end to end, RB-053 storage, RB-055 storage)");
}
