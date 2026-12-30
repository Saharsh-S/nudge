import type { Provider } from "../server/ai/models.ts";
import type { Tab } from "../server/nextStepTypes.ts";

export type BlobState = {
  /** Which side of its window the blob is on. The speech bubble goes on the other. */
  side: "left" | "right";
  panelOpen: boolean;
};

/** The only things the screen can ask of the desktop app. Missing in the browser version. */
export type AgentBridge = {
  /** The active shortcut in words, or "" if none could be set. */
  shortcut: string;
  /** Text that was on the clipboard when the shortcut was pressed. */
  onCopiedText: (listener: (text: string) => void) => () => void;
  onOpenTab: (listener: (tab: Tab) => void) => () => void;
  /** Something was saved, or the agent started or finished. */
  onChange: (listener: () => void) => () => void;
  onBlobState: (listener: (state: BlobState) => void) => () => void;
  hidePanel: () => void;
  /** A pop-up question takes the keyboard. This keeps the panel open while it does. */
  asking: (asking: boolean) => void;
  /** What's on the clipboard. Only for when the user presses "Use what I copied". */
  readCopied: () => Promise<string>;
  /** Puts text on the clipboard, then hides the panel so it can be pasted straight away. */
  copy: (text: string) => Promise<void>;
  /** Puts text on the clipboard without hiding the panel (e.g. before opening Gmail). */
  copyText: (text: string) => Promise<void>;
  /** Opens an https:// link in the system browser. Returns false if the OS could not open it. */
  openExternal: (url: string) => Promise<boolean>;
  /** The user copied this from the panel themselves. */
  copiedHere: (text: string) => void;
  /** Checks the key with the provider, then stores it encrypted. Returns "" or what went wrong. */
  connect: (key: string, provider?: Provider) => Promise<string>;
  blob: { solid: (solid: boolean) => void; down: () => void; up: () => void; menu: () => void };
};
