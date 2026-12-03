// One game: upload (draft), live progress (RB-107), failure with Retry (RB-069), review ranges, then the player
// (pending, see BroadcastPlayer) and the MP4 download (RB-112).

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { NotFoundError } from "../api/client.ts";
import { subscribeToGame } from "../api/events.ts";
import {
  queryKeys,
  useAnnouncers,
  useCommentary,
  useDeleteGame,
  useGame,
  usePlays,
  useRenderBroadcast,
  useRetryGame,
} from "../api/queries.ts";
import type { FailedEvent, Game, StageProgress as StageProgressItem } from "../api/types.ts";
import { BroadcastPlayer } from "../components/BroadcastPlayer.tsx";
import { DownloadButton } from "../components/DownloadButton.tsx";
import { FilmPicker, type PickedFilm } from "../components/FilmPicker.tsx";
import { ReviewList } from "../components/ReviewList.tsx";
import { StageProgress } from "../components/StageProgress.tsx";
import { Uploader } from "../components/Uploader.tsx";
import { isFinal, isPlayable, isProcessing, isRetryable, stageLabel } from "../domain/game.ts";
import { useServices } from "../services.tsx";
import { gameTitle } from "./Games.tsx";
import { NotFoundPage } from "./NotFound.tsx";

function withProgress(progress: readonly StageProgressItem[], p: StageProgressItem): StageProgressItem[] {
  const i = progress.findIndex((x) => x.stage === p.stage);
  return i < 0 ? [...progress, p] : progress.map((x, j) => (j === i ? p : x));
}

function useLiveProgress(game: Game | undefined) {
  const { api, createEventSource } = useServices();
  const qc = useQueryClient();
  const [failure, setFailure] = useState<FailedEvent | null>(null);
  const id = game?.id;
  const live = game ? isProcessing(game.status) : false;

  useEffect(() => {
    if (!id || !live) return;
    const key = queryKeys.game(id);
    const patch = (fn: (g: Game) => Game) => qc.setQueryData<Game>(key, (g) => (g ? fn(g) : g));
    return subscribeToGame(
      api.eventsPath(id),
      {
        onStatus: ({ status }) => {
          patch((g) => ({ ...g, status }));
          if (isFinal(status)) {
            void qc.invalidateQueries({ queryKey: key });
          }
        },
        onProgress: (p) => patch((g) => ({ ...g, progress: withProgress(g.progress, p) })),
        onPlaysUpdated: () => void qc.invalidateQueries({ queryKey: queryKeys.plays(id) }),
        onFailed: (f) => {
          setFailure(f);
          patch((g) => ({ ...g, status: "failed", error: f.error, failedStage: f.stage }));
          void qc.invalidateQueries({ queryKey: key });
        },
      },
      { createEventSource },
    );
  }, [id, live, api, createEventSource, qc]);

  return failure;
}

export function GamePage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { api } = useServices();
  const gameQ = useGame(id);
  const game = gameQ.data;
  const failure = useLiveProgress(game);
  const playable = game ? isPlayable(game.status) : false;
  const plays = usePlays(id, playable);
  const commentary = useCommentary(id, playable);
  const announcers = useAnnouncers();
  const retry = useRetryGame(id);
  const render = useRenderBroadcast(id);
  const del = useDeleteGame();
  const [film, setFilm] = useState<PickedFilm | null>(null);

  if (gameQ.isPending) return <p>Loading…</p>;
  if (gameQ.error instanceof NotFoundError) return <NotFoundPage />;
  if (gameQ.isError || !game) return <p role="alert">{gameQ.error?.message ?? "Something went wrong."}</p>;

  const retryable = failure ? failure.retryable : isRetryable(game.status);

  return (
    <article className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{gameTitle(game)}</h1>
          <p className="text-sm text-slate-500">
            {game.setup.awayTeam} at {game.setup.homeTeam}
          </p>
        </div>
        <button
          type="button"
          className="text-sm text-red-700 underline"
          onClick={() => {
            if (!window.confirm("Delete this game, its film and its broadcast? This can't be undone.")) return;
            del.mutate(game.id, { onSuccess: () => void navigate("/games", { replace: true }) });
          }}
        >
          Delete game
        </button>
      </header>

      {game.status === "draft" || game.status === "uploading" ? (
        <section className="flex flex-col gap-3">
          <FilmPicker onPick={setFilm} label="Choose the game film (the same file resumes an interrupted upload)" />
          {film ? (
            <Uploader
              gameId={game.id}
              file={film.file}
              contentType={film.contentType}
              onUploaded={() => void gameQ.refetch()}
            />
          ) : null}
        </section>
      ) : null}

      {isProcessing(game.status) ? <StageProgress progress={game.progress} /> : null}

      {game.status === "failed" ? (
        <section role="alert" className="flex flex-col gap-2 rounded-lg border border-red-300 bg-red-50 p-3">
          <p className="font-semibold">
            Processing stopped{game.failedStage ? ` at “${stageLabel(game.failedStage)}”` : ""}.
          </p>
          <p>{game.error ?? "Something went wrong while processing this game."}</p>
        </section>
      ) : null}

      {retryable && (game.status === "failed" || game.status === "needs_review") ? (
        <button
          type="button"
          onClick={() => retry.mutate()}
          disabled={retry.isPending}
          className="self-start rounded-md bg-slate-900 px-4 py-2 text-white"
        >
          Retry
        </button>
      ) : null}

      {game.status === "needs_review" ? <ReviewList items={game.reviewItems} /> : null}

      {playable ? (
        <>
          <BroadcastPlayer
            game={game}
            plays={plays.data ?? []}
            lines={commentary.data ?? []}
            talent={announcers.data?.talent ?? []}
          />
          <DownloadButton
            href={api.mediaPath(game.id, "broadcast_mp4")}
            broadcast={game.broadcast}
            fileName={`${gameTitle(game)}.mp4`}
            onRender={() => render.mutate()}
            rendering={render.isPending}
          />
        </>
      ) : null}
    </article>
  );
}
