export const MAC = navigator.userAgent.includes("Mac");
/** Cmd on Mac, Ctrl on Windows. */
export const held = (event: KeyboardEvent): boolean => (MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
export const COPY_KEYS = MAC ? "Cmd+Return" : "Ctrl+Enter";
export const SENT_KEYS = MAC ? "Cmd+Shift+Return" : "Ctrl+Shift+Enter";
export const NEXT_KEYS = MAC ? "Cmd+J" : "Ctrl+J";
export const STOP_KEYS = MAC ? "Cmd+." : "Ctrl+.";
