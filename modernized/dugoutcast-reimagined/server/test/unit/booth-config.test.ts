// The announcer voices the setup can pick (RB-056): which ones a server offers (ELEVENLABS_VOICES_JSON and the key),
// what it must be able to price, the preselected pair, and whose names the script's name check accepts.

import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../src/config.ts";
import { ANNOUNCERS, availableAnnouncers, defaultPick } from "../../src/domain/booth.ts";
import { buildAllowList } from "../../src/domain/script/validate.ts";
import { createAi } from "../../src/wiring.ts";
import { testEnv } from "../support/env.ts";
import { SETUP } from "../support/harness.ts";

const VOICES = JSON.stringify({ ray_donnelly: "RayVoiceId00001", erin_matthews: "ErinVoiceId0001" });
const priced = { inPerMTok: 1, outPerMTok: 1 };
const PRICES = { "video-m": priced, "text-m": priced, "tts-m": priced, eleven_multilingual_v2: { inPerMTok: 0, outPerMTok: 0, inPerKChar: 0.08 } };
const gemini = (extra: Record<string, string | undefined> = {}, table: Record<string, unknown> = PRICES) =>
  testEnv({
    AI_PROVIDER: "gemini",
    GEMINI_API_KEY: "fake-gemini-key",
    GEMINI_VIDEO_MODEL: "video-m",
    GEMINI_TEXT_MODEL: "text-m",
    GEMINI_TTS_MODEL: "tts-m",
    AI_PRICES_JSON: JSON.stringify(table),
    ...extra,
  });

describe("announcer voices: configuration", () => {
  it("with a key and a voices map, the worker gets an ElevenLabs voice port next to the Gemini one, on the default model", () => {
    const config = loadConfig(gemini({ ELEVENLABS_API_KEY: "fake-elevenlabs-key", ELEVENLABS_VOICES_JSON: VOICES }), "worker");
    expect(config.ai.elevenlabs).toEqual({
      apiKey: "fake-elevenlabs-key",
      model: "eleven_multilingual_v2",
      voices: { ray_donnelly: "RayVoiceId00001", erin_matthews: "ErinVoiceId0001" },
    });
    const ai = createAi(config);
    expect(ai.voice.model).toBe("tts-m");
    expect(ai.customVoice?.model).toBe("eleven_multilingual_v2");
  });

  it("without the key no announcer is offered and there is no ElevenLabs port, so setups cannot pick one", () => {
    const config = loadConfig(gemini({ ELEVENLABS_VOICES_JSON: VOICES }), "worker");
    expect(config.ai.elevenlabs).toBeNull();
    expect(createAi(config).customVoice).toBeUndefined();
  });

  it("a worker refuses to start while the ElevenLabs model has no price; the api process does not need one", () => {
    const { eleven_multilingual_v2: _el, ...noPrice } = PRICES;
    const env = gemini({ ELEVENLABS_API_KEY: "fake-elevenlabs-key", ELEVENLABS_VOICES_JSON: VOICES }, noPrice);
    expect(() => loadConfig(env, "worker")).toThrow(/eleven_multilingual_v2/);
    expect(loadConfig(env, "api").ai.elevenlabs).not.toBeNull();
    const flash = gemini({ ELEVENLABS_API_KEY: "fake-elevenlabs-key", ELEVENLABS_VOICES_JSON: VOICES, ELEVENLABS_TTS_MODEL: "eleven_flash_v2_5" });
    expect(() => loadConfig(flash, "worker")).toThrow(/eleven_flash_v2_5/);
  });

  it("an unknown announcer, a malformed voice ID or bad JSON in ELEVENLABS_VOICES_JSON is refused, naming the variable", () => {
    for (const bad of ['{"vin_scully":"AbcdEfgh12345678"}', '{"ray_donnelly":"not an id"}', "{ray_donnelly:"]) {
      try {
        loadConfig(testEnv({ ELEVENLABS_VOICES_JSON: bad }), "worker");
        expect.unreachable(`accepted ${bad}`);
      } catch (e) {
        expect(e).toBeInstanceOf(ConfigError);
        expect((e as ConfigError).variables).toEqual(["ELEVENLABS_VOICES_JSON"]);
      }
    }
  });

  it("with fake AI the voices map alone offers the announcers (no key needed in tests)", () => {
    const config = loadConfig(testEnv({ ELEVENLABS_VOICES_JSON: VOICES }), "worker");
    expect(config.ai.elevenlabs).toMatchObject({ apiKey: null, voices: { ray_donnelly: "RayVoiceId00001" } });
  });
});

describe("announcer voices: the offered list and the preselected pair", () => {
  const offer = (...ids: string[]) => availableAnnouncers(new Set(ids));

  it("lists only the set-up voices, in catalog order", () => {
    expect(offer("hank_purcell", "ray_donnelly").map((a) => a.id)).toEqual(["ray_donnelly", "hank_purcell"]);
  });

  it("preselects Ray Donnelly and Erin Matthews when both are there, otherwise one voice suggested for each seat", () => {
    expect(defaultPick(offer("ray_donnelly", "erin_matthews", "walt_hensley"))).toEqual({ play_by_play: "ray_donnelly", color: "erin_matthews" });
    expect(defaultPick(offer("walt_hensley", "kelsey_ward"))).toEqual({ play_by_play: "walt_hensley", color: "kelsey_ward" });
    expect(defaultPick(offer("ray_donnelly", "gary_lindell"))).toEqual({ play_by_play: "ray_donnelly", color: "gary_lindell" });
  });

  it("offers no pair with fewer than two voices", () => {
    expect(defaultPick(offer("ray_donnelly"))).toBeNull();
    expect(defaultPick(offer())).toBeNull();
  });
});

describe("announcer voices: the script's name check", () => {
  it("accepts the picked announcers' names and not the default booth's when a pair is picked", () => {
    const allow = buildAllowList({ ...SETUP, voices: { play_by_play: "walt_hensley", color: "kelsey_ward" } });
    expect(allow.has("walt")).toBe(true);
    expect(allow.has("ward")).toBe(true);
    expect(allow.has("miller")).toBe(false);
    const plain = buildAllowList(SETUP);
    expect(plain.has("miller")).toBe(true);
    expect(plain.has("hensley")).toBe(false);
  });

  it("every announcer has a name, a description and a suggested seat", () => {
    for (const a of Object.values(ANNOUNCERS)) {
      expect(a.displayName).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
      expect(a.description.length).toBeGreaterThan(10);
      expect(["play_by_play", "color"]).toContain(a.suggestedRole);
    }
  });
});
