import type { Playground } from "./usePlayground";

/**
 * A development-only seam for browser tests. It deliberately calls the same
 * `insertDictation` the SDK dictation event calls, so the test exercises the
 * real repair gate, prompt, model, cleanup and surgical parser.
 */
export interface LyraTestBridge {
  dictate(text: string, source?: "voice" | "typed"): Promise<void>;
  editorReady(): boolean;
  code(): string;
  brainState(): string;
  draftNote(): string | null;
  notice(): string | null;
}

declare global {
  interface Window {
    __lyraTest?: LyraTestBridge;
  }
}

export function installTestBridge(getPlayground: () => Playground): () => void {
  const bridge: LyraTestBridge = {
    dictate: (text, source = "voice") => getPlayground().insertDictation(text, source),
    editorReady: () => Boolean(getPlayground().bridgeRef.current),
    code: () => getPlayground().bridgeRef.current?.getText() ?? getPlayground().code,
    brainState: () => getPlayground().brainStatus.state,
    draftNote: () => getPlayground().draft?.note ?? null,
    notice: () => getPlayground().notice?.text ?? null,
  };
  window.__lyraTest = bridge;
  return () => {
    if (window.__lyraTest === bridge) delete window.__lyraTest;
  };
}