// game.render: broadcast MP4 with its own progress and status (broadcast_status queued -> rendering -> done | failed),
// so a slow render never holds `ready` back (critique H1). Uses media/render.ts.
//
// NOT IMPLEMENTED YET: RB-054 is pending.

import { NotImplementedError } from "../../errors.ts";
import type { StageContext } from "../context.ts";
import type { GameJobData } from "../queue.ts";

export async function runRender(_ctx: StageContext, _data: GameJobData): Promise<void> {
  throw new NotImplementedError("render stage (RB-054)");
}
