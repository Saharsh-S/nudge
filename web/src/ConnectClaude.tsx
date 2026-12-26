import { type FormEvent, useState } from "react";
import { agent } from "./agent.ts";

/** Desktop app only: the key goes straight to the app, never through a web request. */
export function ConnectClaude({ onConnected }: { onConnected: () => void }) {
  const [key, setKey] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setChecking(true);
    const problem = await agent!.connect(key).catch(() => "Something went wrong. Try again.");
    setChecking(false);
    setError(problem);
    if (problem) return;
    setKey("");
    onConnected();
  }

  return (
    <form className="card" onSubmit={(event) => void submit(event)}>
      <h3>Connect Claude</h3>
      <p>
        Create a key at{" "}
        <a href="https://platform.claude.com/keys/api-keys" target="_blank" rel="noreferrer">
          platform.claude.com
        </a>{" "}
        and paste it here. It's stored encrypted on this computer.
      </p>
      <input
        type="password"
        aria-label="Claude API key"
        placeholder="sk-ant-…"
        autoComplete="off"
        value={key}
        onChange={(event) => setKey(event.target.value)}
      />
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      <button type="submit" className="primary" disabled={!key.trim() || checking}>
        {checking ? "Checking…" : "Connect"}
      </button>
    </form>
  );
}
