// CAP-01 + CAP-02: game setup (teams, our side, innings, rosters, announcer style, optional line score, film start
// and the situation at the film's first pitch) and the film upload. RB-006 (upload validation and recovery), RB-109
// (style picker), RB-114 (announcers), RB-115 (mid-game film).

import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { ValidationError } from "../api/client.ts";
import { useAnnouncers, useCreateGame } from "../api/queries.ts";
import {
  DEFAULT_ANNOUNCER_STYLE,
  SETUP_LIMITS,
  type Game,
  type GameSetup,
  type RosterEntry,
  type TeamSide,
} from "../api/types.ts";
import { FilmPicker, type PickedFilm } from "../components/FilmPicker.tsx";
import { LineScoreEditor } from "../components/LineScoreEditor.tsx";
import { RosterEditor } from "../components/RosterEditor.tsx";
import { StartingSituationEditor } from "../components/StartingSituationEditor.tsx";
import { StylePicker } from "../components/StylePicker.tsx";
import { Uploader } from "../components/Uploader.tsx";
import { VoicePicker } from "../components/VoicePicker.tsx";

const EMPTY_SETUP: GameSetup = {
  homeTeam: "",
  awayTeam: "",
  scheduledInnings: SETUP_LIMITS.scheduledInningsDefault,
  announcerStyle: DEFAULT_ANNOUNCER_STYLE,
  roster: [],
  opponentRoster: [],
};

const cleanRoster = (r: readonly RosterEntry[] | undefined): RosterEntry[] =>
  (r ?? [])
    .map((e) => ({ jersey: e.jersey.trim(), name: e.name.trim(), ...(e.position?.trim() ? { position: e.position.trim() } : {}) }))
    .filter((e) => e.jersey !== "" || e.name !== "");

/** Trimmed setup without empty optional fields (what POST /api/games receives). */
export function cleanSetup(s: GameSetup): GameSetup {
  const out: GameSetup = { homeTeam: s.homeTeam.trim(), awayTeam: s.awayTeam.trim() };
  if (s.title?.trim()) out.title = s.title.trim();
  if (s.ourSide) out.ourSide = s.ourSide;
  out.roster = cleanRoster(s.roster);
  out.opponentRoster = cleanRoster(s.opponentRoster);
  out.scheduledInnings = s.scheduledInnings ?? SETUP_LIMITS.scheduledInningsDefault;
  out.announcerStyle = s.announcerStyle ?? DEFAULT_ANNOUNCER_STYLE;
  if (s.voices) out.voices = s.voices;
  if (s.filmStartsAt?.trim()) out.filmStartsAt = s.filmStartsAt.trim();
  if (s.startingSituation) out.startingSituation = s.startingSituation;
  if (s.lineScore) out.lineScore = s.lineScore;
  if (s.finalScore) out.finalScore = s.finalScore;
  return out;
}

export function NewGamePage() {
  const navigate = useNavigate();
  const announcers = useAnnouncers();
  const createGame = useCreateGame();
  const [setup, setSetup] = useState<GameSetup>(EMPTY_SETUP);
  const [film, setFilm] = useState<PickedFilm | null>(null);
  const [created, setCreated] = useState<Game | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const fieldErrors = createGame.error instanceof ValidationError ? createGame.error.fields : {};
  const set = (patch: Partial<GameSetup>) => setSetup((s) => ({ ...s, ...patch }));
  // RB-114: with announcer voices set up, the game is called by a picked pair (preselected by the server).
  const offered = announcers.data?.announcers ?? [];
  const voices = announcers.data?.defaultPick ? (setup.voices ?? announcers.data.defaultPick) : undefined;
  const voiceError = fieldErrors["voices.play_by_play"] ?? fieldErrors["voices.color"] ?? fieldErrors.voices;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!film) {
      setFormError("Choose the game film to upload.");
      return;
    }
    createGame.mutate(cleanSetup({ ...setup, ...(voices ? { voices } : {}) }), { onSuccess: (game) => setCreated(game) });
  };

  if (created && film) {
    return (
      <section className="flex flex-col gap-4">
        <h1 className="text-2xl font-bold">Uploading</h1>
        <Uploader
          gameId={created.id}
          file={film.file}
          contentType={film.contentType}
          onUploaded={() => void navigate(`/games/${encodeURIComponent(created.id)}`, { replace: true })}
        />
      </section>
    );
  }

  const innings = setup.scheduledInnings ?? SETUP_LIMITS.scheduledInningsDefault;

  return (
    <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
      <h1 className="text-2xl font-bold">New game</h1>

      <FilmPicker onPick={setFilm} />

      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="font-semibold">Teams</legend>
        <label className="flex flex-col gap-1">
          Away team
          <input
            required
            maxLength={SETUP_LIMITS.teamNameMaxLength}
            value={setup.awayTeam}
            onChange={(e) => set({ awayTeam: e.currentTarget.value })}
            aria-invalid={Boolean(fieldErrors.awayTeam)}
            className="rounded border px-3 py-2"
          />
          {fieldErrors.awayTeam ? <span className="text-sm text-red-700">{fieldErrors.awayTeam}</span> : null}
        </label>
        <label className="flex flex-col gap-1">
          Home team
          <input
            required
            maxLength={SETUP_LIMITS.teamNameMaxLength}
            value={setup.homeTeam}
            onChange={(e) => set({ homeTeam: e.currentTarget.value })}
            aria-invalid={Boolean(fieldErrors.homeTeam)}
            className="rounded border px-3 py-2"
          />
          {fieldErrors.homeTeam ? <span className="text-sm text-red-700">{fieldErrors.homeTeam}</span> : null}
        </label>
        <label className="flex flex-col gap-1">
          Our team
          <select
            value={setup.ourSide ?? ""}
            onChange={(e) => set({ ourSide: (e.currentTarget.value || undefined) as TeamSide | undefined })}
            className="rounded border px-3 py-2"
          >
            <option value="">Neither (neutral booth)</option>
            <option value="away">Away team</option>
            <option value="home">Home team</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Innings
          <input
            type="number"
            min={SETUP_LIMITS.scheduledInningsMin}
            max={SETUP_LIMITS.scheduledInningsMax}
            value={innings}
            onChange={(e) => set({ scheduledInnings: Number(e.currentTarget.value) || SETUP_LIMITS.scheduledInningsDefault })}
            className="rounded border px-3 py-2"
          />
        </label>
      </fieldset>

      {announcers.data ? (
        <>
          {voices ? (
            <>
              <VoicePicker announcers={offered} value={voices} onChange={(v) => set({ voices: v })} />
              {voiceError ? <p className="text-sm text-red-700">{voiceError}</p> : null}
            </>
          ) : null}
          <StylePicker
            styles={announcers.data.styles}
            value={setup.announcerStyle ?? DEFAULT_ANNOUNCER_STYLE}
            onChange={(announcerStyle) => set({ announcerStyle })}
            showVoices={!voices}
          />
        </>
      ) : announcers.isError ? (
        <p role="alert">Announcer styles couldn't be loaded. The default style will be used.</p>
      ) : (
        <p>Loading announcer styles…</p>
      )}

      <RosterEditor label="Our roster" value={setup.roster ?? []} onChange={(roster) => set({ roster })} />
      <RosterEditor
        label="Opponent roster"
        value={setup.opponentRoster ?? []}
        onChange={(opponentRoster) => set({ opponentRoster })}
      />

      <details className="flex flex-col gap-3">
        <summary className="cursor-pointer font-semibold">Scoring help (optional)</summary>
        <LineScoreEditor
          innings={innings}
          awayTeam={setup.awayTeam}
          homeTeam={setup.homeTeam}
          value={setup.lineScore}
          onChange={(lineScore) => set({ lineScore })}
        />
        <label className="flex flex-col gap-1">
          First pitch in the film at (m:ss or h:mm:ss)
          <input
            value={setup.filmStartsAt ?? ""}
            onChange={(e) => set({ filmStartsAt: e.currentTarget.value })}
            className="w-32 rounded border px-3 py-2 font-mono"
          />
        </label>
        <StartingSituationEditor
          awayTeam={setup.awayTeam}
          homeTeam={setup.homeTeam}
          value={setup.startingSituation}
          onChange={(startingSituation) => set({ startingSituation })}
        />
      </details>

      {formError ? (
        <p role="alert" className="text-red-700">
          {formError}
        </p>
      ) : null}
      {createGame.isError && !(createGame.error instanceof ValidationError) ? (
        <p role="alert" className="text-red-700">
          {createGame.error.message}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={createGame.isPending}
        className="self-start rounded-md bg-amber-500 px-5 py-2 font-semibold text-slate-950"
      >
        Create game and upload
      </button>
    </form>
  );
}
