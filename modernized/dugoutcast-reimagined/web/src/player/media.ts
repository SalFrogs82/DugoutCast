// The subset of HTMLMediaElement the player logic uses, so sync, mixer and URL refresh can be tested with fakes.

export interface MediaLike {
  src: string;
  currentTime: number;
  playbackRate: number;
  readonly paused: boolean;
  readonly duration: number;
  play(): Promise<void> | void;
  pause(): void;
  addEventListener(type: string, listener: (ev: Event) => void): void;
  removeEventListener(type: string, listener: (ev: Event) => void): void;
}
