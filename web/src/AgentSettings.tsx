import { type FormEvent, useState } from "react";
import {
  type AgentStatus,
  PROVIDER_CATALOG,
  PROVIDERS,
  type Provider,
} from "../../server/ai/models.ts";
import { agent } from "./agent.ts";
import { api } from "./api.ts";

type Props = {
  status: AgentStatus | null;
  onChange: () => Promise<void>;
};

/** Lets the user pick the central AI provider (Claude, ChatGPT, Gemini), model, and API key. */
export function AgentSettings({ status, onChange }: Props) {
  const activeProvider: Provider = status?.provider ?? "claude";
  const activeModel = status?.model ?? PROVIDER_CATALOG[activeProvider].defaultModel;
  const connectedMap = status?.connected ?? { claude: false, openai: false, gemini: false };

  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [key, setKey] = useState("");
  const [checkingKey, setCheckingKey] = useState(false);
  const [keyError, setKeyError] = useState("");

  const meta = PROVIDER_CATALOG[activeProvider];
  const isConnected = connectedMap[activeProvider];
  const windows = navigator.userAgent.includes("Windows");

  async function select(provider: Provider, model: string) {
    setSaving(true);
    setError("");
    setNotice("");
    setKeyError("");
    try {
      await api<AgentStatus>("PUT", "/api/agent", { provider, model });
      await onChange();
      const chosen = PROVIDER_CATALOG[provider];
      const modelLabel = chosen.models.find((m) => m.id === model)?.label ?? model;
      setNotice(`Active agent: ${chosen.label} · ${modelLabel}`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function submitKey(event: FormEvent) {
    event.preventDefault();
    if (!agent || !key.trim()) return;
    setCheckingKey(true);
    setKeyError("");
    setNotice("");
    const problem = await agent.connect(key, activeProvider).catch(() => "Something went wrong. Try again.");
    setCheckingKey(false);
    setKeyError(problem);
    if (problem) return;
    setKey("");
    await onChange();
    setNotice(`${meta.label} connected.`);
  }

  return (
    <section className="agent-settings">
      <h2>Central agent</h2>
      <p className="note">
        Pick the AI provider and model that powers voice learning, angle finding, drafting, and fact checks.
      </p>

      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="note">
          {notice}
        </p>
      )}

      <h3>Provider</h3>
      <div className="providers" role="group" aria-label="AI provider">
        {PROVIDERS.map((id) => {
          const item = PROVIDER_CATALOG[id];
          const selected = id === activeProvider;
          const ok = connectedMap[id];
          return (
            <button
              key={id}
              type="button"
              className="provider-btn"
              aria-pressed={selected}
              disabled={saving}
              onClick={() => {
                if (!selected) void select(id, item.defaultModel);
              }}
            >
              <strong>{item.label}</strong>
              <span className="note">{item.vendor}</span>
              <span className={ok ? "status-dot on" : "status-dot"}>{ok ? "Connected" : "No key"}</span>
            </button>
          );
        })}
      </div>

      <h3>Model</h3>
      <div className="models" role="group" aria-label={`${meta.label} models`}>
        {meta.models.map((option) => {
          const selected = option.id === activeModel;
          return (
            <button
              key={option.id}
              type="button"
              className="model-btn"
              aria-pressed={selected}
              disabled={saving}
              onClick={() => {
                if (!selected) void select(activeProvider, option.id);
              }}
            >
              <strong>{option.label}</strong>
              <span className="note">{option.note}</span>
            </button>
          );
        })}
      </div>

      <div className="card">
        <h3>
          {isConnected ? `${meta.label} is connected` : `Connect ${meta.label}`}
        </h3>
        {agent ? (
          <form onSubmit={(event) => void submitKey(event)}>
            <p className="note">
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
            {keyError && (
              <p role="alert" className="error-text">
                {keyError}
              </p>
            )}
            <button type="submit" className="primary" disabled={!key.trim() || checkingKey}>
              {checkingKey ? "Checking…" : isConnected ? "Update key" : `Connect ${meta.label}`}
            </button>
          </form>
        ) : (
          <>
            {!isConnected ? (
              <>
                {activeProvider === "claude" && !windows && (
                  <>
                    <p className="note">In a terminal, sign in with Anthropic's CLI:</p>
                    <pre>
                      brew install anthropics/tap/ant{"\n"}
                      ant auth login
                    </pre>
                  </>
                )}
                <p className="note">
                  Create an API key at{" "}
                  <a href={meta.keyUrl} target="_blank" rel="noreferrer">
                    {meta.keyUrlLabel}
                  </a>{" "}
                  and add it to <code>.env</code> as <code>{meta.envVar}=...</code>, then restart the app:
                </p>
                <pre>
                  {windows ? "copy .env.example .env" : "cp .env.example .env"}
                  {"\n"}
                  {windows ? "notepad .env" : "open -e .env"}
                </pre>
              </>
            ) : (
              <p className="note">
                Using your saved <code>{meta.envVar}</code> credential. You can switch providers or models anytime above.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
