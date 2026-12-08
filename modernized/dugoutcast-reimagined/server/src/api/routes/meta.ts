// GET /api/health (RB-060: reports ai "unconfigured" instead of pretending), GET /api/announcers (styles, and the
// announcers whose voices are set up, RB-056) and GET /api/announcers/{id}/sample (that voice's sample clip).

import type { FastifyInstance } from "fastify";
import { fetchVoicePreview } from "../../ai/elevenlabs/index.ts";
import { availableAnnouncers, defaultPick } from "../../domain/booth.ts";
import { ANNOUNCER_IDS, ANNOUNCER_STYLE_IDS, type AnnouncerId } from "../../domain/types.ts";
import { BOOTH_TALENT, STYLES } from "../../domain/styles.ts";
import { notFound } from "../errors.ts";
import { requireUser, type RouteDeps } from "./context.ts";

const SAMPLE_TIMEOUT_MS = 10_000;

export async function registerMetaRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  app.get("/api/health", async (_req, reply) => {
    const settle = async (p: Promise<boolean>) => {
      try {
        return (await p) ? "up" : "down";
      } catch {
        return "down";
      }
    };
    const [db, storage, queue] = await Promise.all([settle(deps.repos.ping()), settle(deps.storage.ping()), settle(deps.queue.ping())]);
    const ai = deps.config.ai.configured ? "configured" : "unconfigured";
    const healthy = db === "up" && storage === "up" && queue === "up";
    return reply.code(healthy ? 200 : 503).send({ status: healthy && ai === "configured" ? "ok" : "degraded", db, storage, queue, ai });
  });

  const el = deps.config.ai.elevenlabs;
  const announcers = availableAnnouncers(new Set(Object.keys(el?.voices ?? {})));

  app.get("/api/announcers", async (req) => {
    await requireUser(deps, req);
    return {
      announcers: announcers.map((a) => ({
        id: a.id,
        name: a.displayName,
        description: a.description,
        suggestedRole: a.suggestedRole,
        sampleUrl: el?.apiKey ? `/api/announcers/${a.id}/sample` : null,
      })),
      defaultPick: defaultPick(announcers),
      talent: Object.values(BOOTH_TALENT),
      styles: ANNOUNCER_STYLE_IDS.map((id) => {
        const s = STYLES[id];
        return {
          id: s.id,
          name: s.name,
          badge: s.badge,
          description: s.description,
          sampleCall: s.sampleCall,
          voices: { play_by_play: s.pbpVoice, color: s.colorVoice },
          tempo: s.tempo,
          energy: s.energy,
          default: id === "national_tv",
        };
      }),
    };
  });

  // The voice's own sample clip from ElevenLabs, fetched once per process; the API key never reaches the browser.
  const samples = new Map<AnnouncerId, Promise<{ audio: Uint8Array; contentType: string } | null>>();
  app.get<{ Params: { id: string } }>("/api/announcers/:id/sample", async (req, reply) => {
    await requireUser(deps, req);
    const id = req.params.id as AnnouncerId;
    const voiceId = (ANNOUNCER_IDS as readonly string[]).includes(id) ? el?.voices[id] : undefined;
    if (!el?.apiKey || !voiceId) throw notFound();
    let clip = samples.get(id);
    if (!clip) {
      clip = fetchVoicePreview({ apiKey: el.apiKey }, voiceId, fetch, AbortSignal.timeout(SAMPLE_TIMEOUT_MS)).catch(() => null);
      samples.set(id, clip);
    }
    const sample = await clip;
    if (!sample) {
      samples.delete(id); // try again next time
      throw notFound();
    }
    return reply.header("content-type", sample.contentType).header("cache-control", "private, max-age=86400").send(Buffer.from(sample.audio));
  });
}
