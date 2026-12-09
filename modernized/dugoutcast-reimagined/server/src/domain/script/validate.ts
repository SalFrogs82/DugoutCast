// Backstop validator for model-written lines (RB-044, RB-045, critique M1). It runs on the TEMPLATE (the
// model's text with slots, before code fills them), so digits and names code inserts never trip it.
// It rejects: unknown slots; capitalised words not on the allow-list (both rosters, the booth, both team names,
// softball terms); bare digits next to score/out/inning/count words; measurement units the film cannot show.
// A rejected line is regenerated within the half-inning's attempt budget.

import type { GameSetup } from "../types.ts";
import { ANNOUNCERS } from "../booth.ts";
import { BOOTH_TALENT } from "../styles.ts";
import { isKnownSlot, parseSlots } from "./slots.ts";

export type IssueKind = "empty" | "unknown_slot" | "unknown_name" | "bare_number" | "measurement" | "missing_play" | "duplicate_play";

export interface ValidationIssue {
  kind: IssueKind;
  detail: string;
}

/** Softball vocabulary a sentence may start with or shout in capitals. */
export const SOFTBALL_TERMS = [
  "ball", "balls", "strike", "strikes", "foul", "fair", "out", "outs", "safe", "inning", "innings", "pitch", "pitches",
  "pitcher", "catcher", "batter", "hitter", "runner", "runners", "base", "bases", "plate", "home", "first", "second",
  "third", "short", "shortstop", "infield", "outfield", "left", "center", "right", "field", "fielder", "dugout",
  "bunt", "slap", "swing", "swings", "swung", "drag", "squeeze", "steal", "stolen", "pickoff", "tag", "tagged",
  "throw", "throws", "thrown", "relay", "cutoff", "grounder", "ground", "fly", "liner", "line", "drive", "popup",
  "pop", "rise", "riseball", "dropball", "changeup", "curve", "screwball", "windmill", "circle", "rubber", "count",
  "full", "walk", "walks", "strikeout", "struck", "single", "double", "triple", "homer", "homerun", "run", "runs",
  "score", "scores", "scored", "lead", "leads", "tied", "tie", "ballgame", "game", "umpire", "ump", "rbi", "error",
  "crack", "gone", "wow", "yes", "no", "oh", "boom", "dig", "go", "fired", "rips", "ripped", "smash", "smashed",
  "laser", "rocket", "dribbler", "chopper", "bloop", "gapper", "corner", "edge", "zone", "heat", "heater",
  "slider", "drop", "rise", "dropped", "caught", "catch", "diving", "dive", "slide", "slides", "headfirst",
] as const;

/** Common words that can begin a sentence. Not exhaustive: unknown sentence starters fall back to suffix rules. */
const COMMON_WORDS = [
  "a", "an", "the", "and", "but", "or", "so", "now", "here", "there", "that", "this", "these", "those", "what",
  "who", "how", "when", "where", "why", "it", "its", "it's", "she", "he", "they", "we", "you", "i", "her", "his",
  "their", "our", "your", "my", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "big", "great", "good", "nice", "well", "huge", "beautiful", "perfect", "terrific", "tremendous", "what's",
  "that's", "there's", "here's", "she's", "he's", "they're", "we're", "you're", "let's", "and", "after", "before",
  "with", "without", "on", "in", "at", "to", "from", "by", "for", "of", "off", "up", "down", "over", "under",
  "back", "again", "still", "just", "only", "even", "never", "always", "not", "nothing", "everything", "every",
  "all", "no", "yes", "look", "watch", "listen", "notice", "see", "take", "takes", "gets", "got", "puts", "makes",
  "keep", "keeps", "high", "low", "inside", "outside", "away", "quick", "quickly", "hard", "soft", "slow", "fast",
  "deep", "long", "short", "late", "early", "smart", "patient", "aggressive", "classic", "textbook", "easy",
  "tough", "another", "same", "next", "last", "lots", "plenty", "some", "many", "much", "more", "most", "few",
  "if", "then", "than", "as", "because", "while", "though", "although", "once", "until", "since", "yet",
  "can't", "don't", "doesn't", "didn't", "won't", "isn't", "wasn't", "aren't", "couldn't", "wouldn't",
  "remember", "think", "folks", "friends", "everybody", "everyone", "anybody", "somebody", "nobody", "pressure",
  "momentum", "defense", "offense", "contact", "power", "speed", "patience", "composure", "focus", "fans",
  "crowd", "sun", "dirt", "grip", "sign", "windup", "delivery", "set", "ready", "around", "toward", "through",
  "into", "onto", "along", "beyond", "past", "behind", "ahead", "trailing", "leading", "both", "either",
  "neither", "each", "plus", "absolutely", "definitely", "really", "truly", "certainly", "simply", "clearly",
] as const;

const SCORE_WORDS = new Set([
  "score", "scores", "scored", "scoring", "lead", "leads", "leading", "tied", "tie", "ahead", "behind", "trail",
  "trails", "trailing", "out", "outs", "inning", "innings", "count", "run", "runs", "up", "down", "balls", "strikes",
  "ball", "strike", "frame",
]);

const MEASUREMENT_RE =
  /\b(mph|kph|km\/h|rpm|degrees?|°|miles per hour|feet|ft|meters?|inches|exit velocity|launch angle|spin rate|spin rates|velo)\b/i;

const VOCAB = new Set<string>([...SOFTBALL_TERMS, ...COMMON_WORDS]);

function norm(word: string): string {
  return word.toLowerCase().replace(/[’]/g, "'").replace(/^'+|'+$/g, "");
}

/** Every word of both rosters, both team names and the names of the game's booth (RB-056), lower-cased. */
export function buildAllowList(
  setup: Pick<GameSetup, "homeTeam" | "awayTeam" | "roster" | "opponentRoster"> & Partial<Pick<GameSetup, "voices">>,
  extra: readonly string[] = [],
): Set<string> {
  const booth = setup.voices ? [ANNOUNCERS[setup.voices.play_by_play].displayName, ANNOUNCERS[setup.voices.color].displayName] : [BOOTH_TALENT.play_by_play.displayName, BOOTH_TALENT.color.displayName];
  const names = [
    setup.homeTeam,
    setup.awayTeam,
    ...setup.roster.map((r) => r.name),
    ...setup.opponentRoster.map((r) => r.name),
    ...booth,
    ...extra,
  ];
  const allow = new Set<string>();
  for (const n of names) {
    for (const w of n.split(/[\s\-–—/.,]+/)) {
      const k = norm(w.replace(/'s$/i, ""));
      if (k) allow.add(k);
    }
  }
  return allow;
}

function looksLikeOrdinaryWord(lower: string): boolean {
  return VOCAB.has(lower) || /(ing|ed|ly|es|s)$/.test(lower);
}

export function validateTemplate(template: string, allow: ReadonlySet<string>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!template.trim()) return [{ kind: "empty", detail: "empty line" }];

  for (const ref of parseSlots(template)) {
    if (!isKnownSlot(ref)) issues.push({ kind: "unknown_slot", detail: ref.raw });
  }
  const withoutSlots = template.replace(/\{[^{}]*\}/g, " SLOT ");

  const m = MEASUREMENT_RE.exec(withoutSlots);
  if (m) issues.push({ kind: "measurement", detail: m[0] });

  // Scores and counts written as numbers: "3-1", "2–2".
  const scoreLike = /\b\d+\s*[-–—]\s*\d+\b/.exec(withoutSlots);
  if (scoreLike) issues.push({ kind: "bare_number", detail: scoreLike[0] });

  const tokens = [...withoutSlots.matchAll(/[A-Za-z0-9][A-Za-z0-9'’]*|[.!?…]+/g)].map((t) => t[0]);
  let sentenceStart = true;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (/^[.!?…]+$/.test(tok)) {
      sentenceStart = true;
      continue;
    }
    if (tok === "SLOT") {
      sentenceStart = false;
      continue;
    }
    if (/^\d+(st|nd|rd|th)?$/i.test(tok)) {
      const near = tokens.slice(Math.max(0, i - 3), i + 4).map(norm);
      if (!scoreLike && near.some((w) => SCORE_WORDS.has(w))) issues.push({ kind: "bare_number", detail: tok });
      sentenceStart = false;
      continue;
    }
    const lower = norm(tok);
    const isCapitalised = /^[A-Z]/.test(tok);
    const isAllCaps = tok.length > 1 && tok === tok.toUpperCase() && /[A-Z]/.test(tok);
    if (isCapitalised && lower !== "i" && !allow.has(lower) && !allow.has(lower.replace(/'s$/, ""))) {
      const ok = sentenceStart || isAllCaps ? looksLikeOrdinaryWord(lower) : false;
      if (!ok) issues.push({ kind: "unknown_name", detail: tok });
    }
    sentenceStart = false;
  }
  return dedupe(issues);
}

function dedupe(issues: ValidationIssue[]): ValidationIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.kind}:${i.detail}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Every callable play has exactly one play-by-play line; a color line is linked to at most one play (RB-040). */
export function checkCoverage(
  callablePlayIds: readonly string[],
  lines: readonly { speaker: "play_by_play" | "color"; playId: string | null }[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const counts = new Map<string, number>();
  for (const l of lines) {
    if (l.speaker !== "play_by_play" || !l.playId) continue;
    counts.set(l.playId, (counts.get(l.playId) ?? 0) + 1);
  }
  for (const id of callablePlayIds) {
    const n = counts.get(id) ?? 0;
    if (n === 0) issues.push({ kind: "missing_play", detail: id });
    if (n > 1) issues.push({ kind: "duplicate_play", detail: id });
  }
  return issues;
}

/** Plays that must be called: pitches, balls in play and baserunning, not flagged after the game ended. */
export function isCallable(p: { kind: string; flags: readonly string[] }): boolean {
  return (p.kind === "pitch" || p.kind === "ball_in_play" || p.kind === "baserunning") && !p.flags.includes("after_game_end");
}
