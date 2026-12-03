// Every stage re-reads its game at start and before each write, and exits quietly if the game was deleted or the
// stage was superseded (status moved on, e.g. a retry or a deletion raced the job).

import type { GameRecord, Repos } from "../db/ports.ts";
import type { GameStatus } from "../domain/types.ts";

export async function loadGameFor(repos: Repos, gameId: string, expected: readonly GameStatus[]): Promise<GameRecord | null> {
  const g = await repos.getGameById(gameId);
  if (!g || !expected.includes(g.status)) return null;
  return g;
}

export async function stillIn(repos: Repos, gameId: string, expected: readonly GameStatus[]): Promise<boolean> {
  return (await loadGameFor(repos, gameId, expected)) !== null;
}
