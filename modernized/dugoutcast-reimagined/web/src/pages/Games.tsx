// CAP-13: the caller's games, newest first (the server orders them).

import { Link } from "react-router";
import { useGames } from "../api/queries.ts";
import type { Game } from "../api/types.ts";

const STATUS_TEXT: Record<Game["status"], string> = {
  draft: "Not uploaded",
  uploading: "Uploading",
  queued: "Queued",
  ingesting: "Reading the film",
  analyzing: "Watching the game",
  scoring: "Keeping score",
  commentating: "Calling the game",
  assembling: "Mixing",
  ready: "Ready",
  needs_review: "Ready (needs a look)",
  failed: "Failed",
};

export function gameTitle(game: Pick<Game, "setup">): string {
  return game.setup.title?.trim() || `${game.setup.awayTeam} at ${game.setup.homeTeam}`;
}

export function GamesPage() {
  const games = useGames();
  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">My games</h1>
        <Link to="/games/new" className="rounded-md bg-amber-500 px-4 py-2 font-semibold text-slate-950">
          New game
        </Link>
      </div>
      {games.isPending ? <p>Loading…</p> : null}
      {games.isError ? <p role="alert">{games.error.message}</p> : null}
      {games.data && games.data.length === 0 ? <p>No games yet. Upload your first game film.</p> : null}
      {games.data && games.data.length > 0 ? (
        <ul className="divide-y divide-slate-200">
          {games.data.map((g) => (
            <li key={g.id}>
              <Link to={`/games/${encodeURIComponent(g.id)}`} className="flex justify-between gap-3 py-3">
                <span className="font-medium">{gameTitle(g)}</span>
                <span className="text-sm text-slate-500">{STATUS_TEXT[g.status]}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
