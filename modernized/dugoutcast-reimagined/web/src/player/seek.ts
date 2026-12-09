// RB-105 (keeps BR-060): jumping to a play starts a little before it so the viewer sees the wind-up.
// A play at 812.0 s seeks to 809.0 s; never below 0.

export const LEAD_IN_SEC = 3;

export function seekToPlay(playStartSec: number, leadInSec: number = LEAD_IN_SEC): number {
  return Math.max(0, playStartSec - leadInSec);
}
