// Browser services the app depends on, injected so tests can swap them: the API client, the EventSource
// constructor (jsdom has none), the AudioContext factory (Web Audio mixer, RB-106) and the player for an
// announcer's sample clip (RB-114; jsdom cannot play audio).

import { createContext, useContext, type ReactNode } from "react";
import type { ApiClient } from "./api/client.ts";
import type { EventSourceFactory } from "./api/events.ts";
import type { AudioContextFactory } from "./player/mixer.ts";

/** What the voice picker needs from an audio element (HTMLAudioElement satisfies it). */
export interface SampleAudio {
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: "ended" | "error", listener: () => void): void;
}

export interface Services {
  api: ApiClient;
  createEventSource: EventSourceFactory;
  createAudioContext: AudioContextFactory;
  createSampleAudio: (url: string) => SampleAudio;
}

const ServicesContext = createContext<Services | null>(null);

export function ServicesProvider({ services, children }: { services: Services; children: ReactNode }) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function useServices(): Services {
  const s = useContext(ServicesContext);
  if (!s) throw new Error("useServices() outside <ServicesProvider>");
  return s;
}

export const useApi = (): ApiClient => useServices().api;
