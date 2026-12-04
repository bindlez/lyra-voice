import type { SpeakOptions, SynthesisAdapter } from "../types";

export interface SpeechQueueOptions {
  transform: (text: string) => string;
  speakOptions: () => SpeakOptions;
  enabled: () => boolean;
  onUtterance: (text: string) => void;
  onStart: () => void;
  onIdle: () => void;
}

/** Sequential speech with cancellation that resolves pending promises. */
export class SpeechQueue {
  private items: string[] = [];
  private active = false;
  private run = 0;
  private waiters: Array<() => void> = [];

  constructor(
    private adapter: SynthesisAdapter | null,
    private options: SpeechQueueOptions,
  ) {}

  get busy(): boolean {
    return this.active || this.items.length > 0;
  }

  say(text: string): void {
    if (!this.adapter?.available || !this.options.enabled()) return;
    const clean = this.options.transform(text).trim();
    if (!clean) return;
    this.items.push(clean);
    void this.pump();
  }

  clear(): void {
    this.run += 1;
    this.items = [];
    this.active = false;
    this.adapter?.cancel();
    this.resolveWaiters();
  }

  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  private resolveWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter();
  }

  private async pump(): Promise<void> {
    if (this.active || !this.adapter) return;
    this.active = true;
    const run = ++this.run;
    this.options.onStart();

    while (this.items.length && run === this.run) {
      const item = this.items.shift()!;
      this.options.onUtterance(item);
      try {
        await this.adapter.speak(item, this.options.speakOptions());
      } catch {
        // A failed utterance shouldn't stop the queue.
      }
    }

    if (run !== this.run) return;
    this.active = false;
    if (!this.items.length) {
      this.options.onIdle();
      this.resolveWaiters();
    }
  }
}
