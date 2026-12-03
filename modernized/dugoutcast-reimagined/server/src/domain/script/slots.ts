// The model refers to players and game facts only through slots; code fills them from the roster and the
// engine's state (RB-044, RB-045), so the booth cannot name the wrong child or state the wrong score.
//
// Grammar: {batter} {batter.last} {fielder:N} (N = scoring position 1-9) {runner:N} (N = base 1-3)
//          {pitcher} {score} {outs} {inning} {count}

import type { GameSetup, GameState, Play, RosterEntry, TeamSide } from "../types.ts";
import { battingSide, fieldingSide, rosterFor, teamName } from "../types.ts";
import { ordinal } from "../engine/reconcile.ts";

export interface SlotRef {
  raw: string;
  name: string;
  arg: string | null;
}

const SLOT_RE = /\{([a-zA-Z_]+)(?:([.:])([a-zA-Z0-9_]+))?\}/g;
const BRACE_RE = /\{[^{}]*\}/g;

const POSITIONS: Record<number, { abbrev: string; label: string }> = {
  1: { abbrev: "P", label: "pitcher" },
  2: { abbrev: "C", label: "catcher" },
  3: { abbrev: "1B", label: "first baseman" },
  4: { abbrev: "2B", label: "second baseman" },
  5: { abbrev: "3B", label: "third baseman" },
  6: { abbrev: "SS", label: "shortstop" },
  7: { abbrev: "LF", label: "left fielder" },
  8: { abbrev: "CF", label: "center fielder" },
  9: { abbrev: "RF", label: "right fielder" },
};
const BASE_LABEL: Record<number, "first" | "second" | "third"> = { 1: "first", 2: "second", 3: "third" };

export function parseSlots(template: string): SlotRef[] {
  const out: SlotRef[] = [];
  for (const m of template.matchAll(BRACE_RE)) {
    const raw = m[0];
    const inner = new RegExp(SLOT_RE.source).exec(raw);
    if (!inner || inner[0] !== raw) {
      out.push({ raw, name: raw.slice(1, -1), arg: null });
      continue;
    }
    out.push({ raw, name: `${inner[1]}${inner[2] === "." ? `.${inner[3]}` : ""}`, arg: inner[2] === ":" ? inner[3]! : null });
  }
  return out;
}

export function isKnownSlot(ref: SlotRef): boolean {
  switch (ref.name) {
    case "batter":
    case "batter.last":
    case "pitcher":
    case "score":
    case "outs":
    case "inning":
    case "count":
      return ref.arg === null;
    case "fielder": {
      const n = Number(ref.arg);
      return Number.isInteger(n) && n >= 1 && n <= 9;
    }
    case "runner": {
      const n = Number(ref.arg);
      return Number.isInteger(n) && n >= 1 && n <= 3;
    }
    default:
      return false;
  }
}

export interface SlotContext {
  setup: Pick<GameSetup, "homeTeam" | "awayTeam" | "ourSide" | "roster" | "opponentRoster">;
  play: Pick<Play, "batterJersey" | "stateBefore" | "stateAfter">;
  /** The play is the first plate appearance of its half-inning. */
  leadoff?: boolean;
}

export function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

function sameJersey(a: string, b: string): boolean {
  return a === b || (/^\d+$/.test(a) && /^\d+$/.test(b) && Number(a) === Number(b));
}

export function findByJersey(roster: readonly RosterEntry[], jersey: string | null | undefined): RosterEntry | null {
  if (!jersey || jersey === "?") return null;
  return roster.find((r) => sameJersey(r.jersey, jersey)) ?? null;
}

function findByPosition(roster: readonly RosterEntry[], n: number): RosterEntry | null {
  const pos = POSITIONS[n];
  if (!pos) return null;
  return roster.find((r) => {
    const p = (r.position ?? "").trim().toUpperCase();
    return p === pos.abbrev || p === String(n);
  }) ?? null;
}

function lastName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts[parts.length - 1] ?? name;
}

export function describeScore(state: GameState, setup: Pick<GameSetup, "homeTeam" | "awayTeam">): string {
  const { home, away } = state.score;
  if (home === away) return `tied ${home}-${away}`;
  const leader: TeamSide = home > away ? "home" : "away";
  return `${Math.max(home, away)}-${Math.min(home, away)} ${teamName(setup, leader)}`;
}

const OUT_WORDS = ["no outs", "one out", "two outs", "three outs"];

export function fillSlot(ref: SlotRef, ctx: SlotContext): string | null {
  if (!isKnownSlot(ref)) return null;
  const before = ctx.play.stateBefore;
  const after = ctx.play.stateAfter ?? before;
  if (!before || !after) return null;
  const bat = battingSide(before.half);
  const field = fieldingSide(before.half);
  const batTeam = teamName(ctx.setup, bat);
  const fieldTeam = teamName(ctx.setup, field);
  const batRoster = rosterFor(ctx.setup, bat);
  const fieldRoster = rosterFor(ctx.setup, field);

  switch (ref.name) {
    case "batter":
    case "batter.last": {
      const p = findByJersey(batRoster, ctx.play.batterJersey);
      if (p) return ref.name === "batter" ? p.name : lastName(p.name);
      return `the ${possessive(batTeam)} ${ctx.leadoff ? "leadoff hitter" : "batter"}`;
    }
    case "pitcher": {
      const p = findByPosition(fieldRoster, 1);
      return p ? p.name : `the ${possessive(fieldTeam)} pitcher`;
    }
    case "fielder": {
      const n = Number(ref.arg);
      const p = findByPosition(fieldRoster, n);
      return p ? p.name : `the ${POSITIONS[n]!.label}`;
    }
    case "runner": {
      const n = Number(ref.arg);
      const base = BASE_LABEL[n]!;
      const p = findByJersey(batRoster, before.bases[base]);
      return p ? p.name : `the runner on ${base}`;
    }
    case "score":
      return describeScore(after, ctx.setup);
    case "outs": {
      // Outs only go down when the half ended (three outs), whether or not that also ended the game.
      const flipped =
        after.inning !== before.inning || after.half !== before.half || (Boolean(after.final) && after.outs < before.outs);
      return flipped ? OUT_WORDS[3]! : OUT_WORDS[Math.min(after.outs, 3)]!;
    }
    case "inning":
      return `the ${before.half} of the ${ordinal(before.inning)}`;
    case "count": {
      const useBefore = after.balls === 0 && after.strikes === 0;
      const s = useBefore ? before : after;
      return `${s.balls}-${s.strikes}`;
    }
    default:
      return null;
  }
}

export interface FillResult {
  text: string;
  unknownSlots: string[];
}

export function fillSlots(template: string, ctx: SlotContext): FillResult {
  const unknown: string[] = [];
  const text = template.replace(BRACE_RE, (raw) => {
    const ref = parseSlots(raw)[0];
    const v = ref ? fillSlot(ref, ctx) : null;
    if (v === null) {
      unknown.push(raw);
      return raw;
    }
    return v;
  });
  return { text: text.replace(/\s+/g, " ").trim(), unknownSlots: unknown };
}
