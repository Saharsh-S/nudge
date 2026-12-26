import { type FormEvent, useState } from "react";
import { PROVIDER_CATALOG, type Provider } from "../../server/ai/models.ts";
import { agent } from "./agent.ts";

/** Desktop app only: the key goes straight to the app, never through a web request. */
export function ConnectClaude({
  provider = "claude",
  onConnected,
}: {
  provider?: Provider;
  onConnected: () => void;
}) {
  const [key, setKey] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const meta = PROVIDER_CATALOG[provider];

  async function submit(event: FormEvent) {
    event.preventDefault();
    setChecking(true);
    const problem = await agent!.connect(key, provider).catch(() => "Something went wrong. Try again.");
    setChecking(false);
    setError(problem);
    if (problem) return;
    setKey("");
    onConnected();
  }

  return (
    <form className="card" onSubmit={(event) => void submit(event)}>
      <h3>Connect {meta.label}</h3>
      <p>
        Create a key at{" "}
        <a href={meta.keyUrl} target="_blank" rel="noreferrer">
          {meta.keyUrlLabel}
        </a>{" "}
        and paste it here. It's stored encrypted on this computer.
      </p>
      <input
        type="password"
        aria-label={`${meta.label} API key`}
        placeholder={meta.keyPlaceholder}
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
