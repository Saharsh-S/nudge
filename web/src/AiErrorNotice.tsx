import type { AiError } from "../../server/ai/events.ts";
import { agent } from "./agent.ts";
import { ConnectClaude } from "./ConnectClaude.tsx";

type Props = { error: AiError; onRetry: () => void; onConnected: () => Promise<void> };

export function AiErrorNotice({ error, onRetry, onConnected }: Props) {
  return (
    <div role="alert" className="card">
      <p>{error.message}</p>
      {(error.code === "no_credentials" || error.code === "bad_credentials") &&
        (agent ? <ConnectClaude onConnected={() => void onConnected().then(onRetry)} /> : <SetupSteps />)}
      <button type="button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

/** For the browser version, which can't store a key itself. */
function SetupSteps() {
  // The app and the browser are always on the same computer.
  const windows = navigator.userAgent.includes("Windows");
  return (
    <>
      {!windows && (
        <>
          <p>In a terminal, install Anthropic's sign-in tool and sign in with your Claude Console account:</p>
          <pre>
            brew install anthropics/tap/ant{"\n"}
            ant auth login
          </pre>
        </>
      )}
      <p>
        {windows ? "Create" : "Or create"} an API key at{" "}
        <a href="https://platform.claude.com/keys/api-keys" target="_blank" rel="noreferrer">
          platform.claude.com
        </a>
        . In a terminal in the project folder, run this, then paste the key after <code>ANTHROPIC_API_KEY=</code>:
      </p>
      <pre>
        {windows ? "copy .env.example .env" : "cp .env.example .env"}
        {"\n"}
        {windows ? "notepad .env" : "open -e .env"}
      </pre>
      <p>Then restart the app and retry.</p>
    </>
  );
}
