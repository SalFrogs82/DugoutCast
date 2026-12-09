// TanStack Query hooks over the API client. Live progress arrives over SSE (events.ts); these queries are the
// source of truth the stream invalidates, and a slow poll is the fallback when the stream is down.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../services.tsx";
import { isProcessing } from "../domain/game.ts";
import type { CommentaryRegenerateRequest, Game, GameSetup, GameSetupPatch } from "./types.ts";

export const queryKeys = {
  session: ["session"] as const,
  announcers: ["announcers"] as const,
  games: ["games"] as const,
  game: (id: string) => ["games", id] as const,
  plays: (id: string) => ["games", id, "plays"] as const,
  commentary: (id: string) => ["games", id, "commentary"] as const,
  upload: (id: string) => ["games", id, "upload"] as const,
};

/** Poll interval while a game is processing and the SSE stream is not delivering (fallback only). */
export const PROCESSING_POLL_MS = 15_000;

export function useSession() {
  const api = useApi();
  return useQuery({ queryKey: queryKeys.session, queryFn: ({ signal }) => api.getSession(signal), staleTime: 60_000 });
}

export function useAnnouncers() {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.announcers,
    queryFn: ({ signal }) => api.listAnnouncers(signal),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useGames() {
  const api = useApi();
  return useQuery({ queryKey: queryKeys.games, queryFn: ({ signal }) => api.listGames(signal) });
}

export function useGame(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.game(id),
    queryFn: ({ signal }) => api.getGame(id, signal),
    refetchInterval: (q) => {
      const g = q.state.data as Game | undefined;
      return g && (isProcessing(g.status) || g.broadcast.status === "queued" || g.broadcast.status === "rendering")
        ? PROCESSING_POLL_MS
        : false;
    },
  });
}

export function usePlays(id: string, enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: queryKeys.plays(id), queryFn: ({ signal }) => api.listPlays(id, signal), enabled });
}

export function useCommentary(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.commentary(id),
    queryFn: ({ signal }) => api.listCommentary(id, signal),
    enabled,
  });
}

export function useCreateGame() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (setup: GameSetup) => api.createGame(setup),
    onSuccess: (game) => {
      qc.setQueryData(queryKeys.game(game.id), game);
      void qc.invalidateQueries({ queryKey: queryKeys.games, exact: true });
    },
  });
}

export function useUpdateGame(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: GameSetupPatch) => api.updateGame(id, patch),
    onSuccess: (game) => qc.setQueryData(queryKeys.game(id), game),
  });
}

export function useDeleteGame() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteGame(id),
    onSuccess: (_r, id) => {
      qc.removeQueries({ queryKey: queryKeys.game(id) });
      void qc.invalidateQueries({ queryKey: queryKeys.games, exact: true });
    },
  });
}

export function useRetryGame(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.retryGame(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.game(id) }),
  });
}

export function useRenderBroadcast(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.renderBroadcast(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.game(id) }),
  });
}

export function useRegenerateCommentary(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CommentaryRegenerateRequest) => api.regenerateCommentary(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.game(id) }),
  });
}
