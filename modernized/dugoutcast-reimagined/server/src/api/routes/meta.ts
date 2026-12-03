// GET /api/health (RB-060: reports ai "unconfigured" instead of pretending) and GET /api/announcers.

import type { FastifyInstance } from "fastify";
import { ANNOUNCER_STYLE_IDS } from "../../domain/types.ts";
import { BOOTH_TALENT, STYLES } from "../../domain/styles.ts";
import { requireUser, type RouteDeps } from "./context.ts";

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

  app.get("/api/announcers", async (req) => {
    await requireUser(deps, req);
    return {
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
}
