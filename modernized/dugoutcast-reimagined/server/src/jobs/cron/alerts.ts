// Founder alerts (critique M6): an email for every failed game and a daily cost summary. Bodies carry ids, stages,
// plain error summaries and numbers only: never roster names, team names or prompt bodies.

import type { Repos } from "../../db/ports.ts";
import { startOfUtcDay } from "../../domain/cost.ts";
import type { Mailer } from "../../mail.ts";

export async function sendFailedGameAlert(mailer: Mailer, adminEmails: readonly string[], game: { id: string; failedStage: string | null; error: string | null }) {
  for (const to of adminEmails) {
    await mailer.send({
      to,
      subject: `DugoutCast: game ${game.id} failed at ${game.failedStage ?? "unknown stage"}`,
      text: `Game ${game.id} failed at stage ${game.failedStage ?? "unknown"}.\nReason shown to the owner: ${game.error ?? "(none)"}\nSee RUNBOOK.md.`,
    });
  }
}

export async function sendDailyCostSummary(deps: { repos: Repos; mailer: Mailer; adminEmails: readonly string[]; now: () => Date }) {
  const today = startOfUtcDay(deps.now());
  const yesterday = new Date(today.getTime() - 86_400_000);
  const sinceYesterday = await deps.repos.costSinceUsd(yesterday);
  const sinceToday = await deps.repos.costSinceUsd(today);
  const spent = Math.round((sinceYesterday - sinceToday) * 100) / 100;
  for (const to of deps.adminEmails) {
    await deps.mailer.send({ to, subject: `DugoutCast: AI spend yesterday US$${spent.toFixed(2)}`, text: `AI spend on ${yesterday.toISOString().slice(0, 10)}: US$${spent.toFixed(2)}.` });
  }
}
