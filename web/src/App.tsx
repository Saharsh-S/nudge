import { useCallback, useEffect, useState } from "react";
import type { Setup } from "../../server/routes/samples.ts";
import { AboutMe } from "./AboutMe.tsx";
import { api } from "./api.ts";
import { PrivacyNotice } from "./PrivacyNotice.tsx";
import { Samples } from "./Samples.tsx";
import { VoiceProfile } from "./VoiceProfile.tsx";

const TABS = { writing: "My writing", voice: "My voice" };
type Tab = keyof typeof TABS;

export function App() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("writing");

  const load = useCallback(async () => {
    try {
      setSetup(await api<Setup>("GET", "/api/setup"));
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const locked = !setup?.privacyAccepted;
  return (
    <main>
      <h1>CoffeeChat AI</h1>
      {error && (
        <div role="alert" className="error">
          <p>{error}</p>
          <button type="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {setup && (
        <>
          {locked && <PrivacyNotice onAccept={() => setSetup({ ...setup, privacyAccepted: true })} />}
          <nav className="actions">
            {(Object.keys(TABS) as Tab[]).map((key) => (
              <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>
                {TABS[key]}
              </button>
            ))}
          </nav>
          {/* Both stay loaded, so switching never loses unsaved typing. */}
          <div hidden={tab !== "writing"}>
            <Samples samples={setup.samples} disabled={locked} onChange={load} />
            <AboutMe initial={setup.aboutMe} disabled={locked} />
          </div>
          <div hidden={tab !== "voice"}>
            <VoiceProfile samples={setup.samples} disabled={locked} />
          </div>
        </>
      )}
    </main>
  );
}
