// RB-114 (with the server's RB-056): pick the two announcers who call the game, from the voices set up on the server
// (GET /api/announcers). Any announcer can take either seat, never both: choosing the one in the other seat swaps
// them. Each announcer has a description and a button that plays their sample clip; one clip plays at a time.

import { useEffect, useId, useRef, useState } from "react";
import { BOOTH_ROLES, type Announcer, type AnnouncerId, type AnnouncerPick, type BoothRole } from "../api/types.ts";
import { useServices, type SampleAudio } from "../services.tsx";

export interface VoicePickerProps {
  announcers: readonly Announcer[];
  value: AnnouncerPick;
  onChange: (pick: AnnouncerPick) => void;
}

const SEAT_LABEL: Readonly<Record<BoothRole, string>> = { play_by_play: "Play-by-play", color: "Color analyst" };
const SUGGESTED: Readonly<Record<BoothRole, string>> = { play_by_play: "Play-by-play voice", color: "Color voice" };
const other = (role: BoothRole): BoothRole => (role === "play_by_play" ? "color" : "play_by_play");

/** The pick after putting `id` in `role`: the announcer already in the other seat trades places. */
export function assignSeat(pick: AnnouncerPick, role: BoothRole, id: AnnouncerId): AnnouncerPick {
  if (pick[role] === id) return pick;
  const next = { ...pick, [role]: id };
  if (pick[other(role)] === id) next[other(role)] = pick[role];
  return next;
}

export function VoicePicker({ announcers, value, onChange }: VoicePickerProps) {
  const { createSampleAudio } = useServices();
  const idBase = useId();
  const audio = useRef<SampleAudio | null>(null);
  const [playing, setPlaying] = useState<AnnouncerId | null>(null);
  const [unavailable, setUnavailable] = useState<ReadonlySet<AnnouncerId>>(new Set());

  useEffect(() => () => audio.current?.pause(), []);

  const stop = () => {
    audio.current?.pause();
    audio.current = null;
    setPlaying(null);
  };

  const toggleSample = (a: Announcer) => {
    if (playing === a.id) return stop();
    stop();
    if (!a.sampleUrl) return;
    const clip = createSampleAudio(a.sampleUrl);
    audio.current = clip;
    setPlaying(a.id);
    const failed = () => {
      if (audio.current === clip) stop();
      setUnavailable((s) => new Set(s).add(a.id));
    };
    clip.addEventListener("ended", () => {
      if (audio.current === clip) stop();
    });
    clip.addEventListener("error", failed);
    clip.play().catch(failed);
  };

  const seatOf = (id: AnnouncerId) => BOOTH_ROLES.find((r) => value[r] === id);

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 font-semibold">Announcers</legend>
      <p className="text-sm text-slate-600">Pick who calls the game. Any voice can take either seat.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {BOOTH_ROLES.map((role) => (
          <label key={role} className="flex flex-col gap-1">
            {SEAT_LABEL[role]}
            <select
              value={value[role]}
              onChange={(e) => onChange(assignSeat(value, role, e.currentTarget.value as AnnouncerId))}
              className="rounded border px-3 py-2"
            >
              {announcers.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <ul aria-label="Announcer voices" className="flex flex-col gap-2">
        {announcers.map((a) => {
          const seat = seatOf(a.id);
          const descId = `${idBase}-${a.id}-desc`;
          return (
            <li
              key={a.id}
              aria-label={a.name}
              aria-describedby={descId}
              className={`flex items-start justify-between gap-3 rounded-lg border p-3 ${seat ? "border-amber-500 bg-amber-50" : "border-slate-200"}`}
            >
              <span className="flex flex-col gap-1">
                <span className="font-medium">
                  {a.name}
                  {seat ? <span className="ml-2 text-xs font-semibold uppercase text-amber-700">{SEAT_LABEL[seat]}</span> : null}
                </span>
                <span id={descId} className="text-sm text-slate-600">
                  {a.description}
                </span>
                <span className="text-xs text-slate-500">{SUGGESTED[a.suggestedRole]}</span>
              </span>
              {a.sampleUrl && !unavailable.has(a.id) ? (
                <button
                  type="button"
                  aria-pressed={playing === a.id}
                  aria-label={`${playing === a.id ? "Stop" : "Hear"} ${a.name}`}
                  onClick={() => toggleSample(a)}
                  className="shrink-0 rounded-md border border-slate-300 px-3 py-1 text-sm"
                >
                  {playing === a.id ? "■ Stop" : "▶ Hear"}
                </button>
              ) : (
                <span className="shrink-0 text-xs text-slate-500">No sample</span>
              )}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
