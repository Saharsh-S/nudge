import { useCallback, useEffect, useState } from "react";
import type { AgentStatus } from "../../server/ai/models.ts";
import type { Tab } from "../../server/nextStepTypes.ts";
import type { Setup } from "../../server/routes/samples.ts";
import { AboutMe } from "./AboutMe.tsx";
import { agent } from "./agent.ts";
import { AgentSettings } from "./AgentSettings.tsx";
import { api } from "./api.ts";
import { Person } from "./Person.tsx";
import { PrivacyNotice } from "./PrivacyNotice.tsx";
import { Results } from "./Results.tsx";
import { Samples } from "./Samples.tsx";
import { Today } from "./Today.tsx";
import { Tracker } from "./Tracker.tsx";
import { Trial } from "./Trial.tsx";
import { VoiceProfile } from "./VoiceProfile.tsx";

const TABS: Record<Tab, string> = {
  today: "Today",
  person: "Person",
  tracker: "Tracker",
  results: "Results",
  samples: "Samples",
  voice: "Voice",
  about: "You",
  trial: "Trial",
  agent: "Agent",
};

export function App() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("today");
  const [copied, setCopied] = useState<{ text: string; nonce: number } | null>(null);
  const [touched, setTouched] = useState<{ id: number; nonce: number } | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [trackerSelectedId, setTrackerSelectedId] = useState<number | null>(null);
  const [personRequest, setPersonRequest] = useState<{ id: number; nonce: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const [nextSetup, nextAgent] = await Promise.all([
        api<Setup>("GET", "/api/setup"),
        api<AgentStatus>("GET", "/api/agent"),
      ]);
      setSetup(nextSetup);
      setAgentStatus(nextAgent);
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);

  const reloadAll = useCallback(async () => {
    await load();
    setCopied(null);
    setTouched(null);
    setTrackerSelectedId(null);
    setPersonRequest(null);
    setDataVersion((v) => v + 1);
  }, [load]);

  const openInTracker = useCallback((id: number) => {
    setTrackerSelectedId(id);
    setTab("tracker");
  }, []);

  const openInPerson = useCallback((id: number) => {
    setPersonRequest((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }));
    setTab("person");
  }, []);

  // Also on switching tabs, because each one can change what the others need.
  useEffect(() => void load(), [load, tab]);
  useEffect(() => agent?.onOpenTab(setTab), []);
  const openCopied = useCallback((text: string) => {
    setCopied((was) => ({ text, nonce: (was?.nonce ?? 0) + 1 }));
    setTab("person");
  }, []);
  useEffect(() => agent?.onCopiedText(openCopied), [openCopied]);
  const touch = useCallback((id: number) => setTouched((was) => ({ id, nonce: (was?.nonce ?? 0) + 1 })), []);

  // So the shortcut doesn't mistake something copied from here for a new person.
  useEffect(() => {
    const note = () => agent?.copiedHere(String(getSelection()));
    document.addEventListener("copy", note);
    document.addEventListener("cut", note);
    return () => {
      document.removeEventListener("copy", note);
      document.removeEventListener("cut", note);
    };
  }, []);

  const ready = setup?.privacyAccepted === true;
  return (
    <>
      <header className="bar" data-movable={agent !== undefined}>
        {ready && (
          <nav>
            {(Object.keys(TABS) as Tab[]).map((key) => (
              <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>
                {TABS[key]}
              </button>
            ))}
          </nav>
        )}
        {agent && (
          <button type="button" className="close" aria-label="Hide" onClick={() => agent!.hidePanel()}>
            ×
          </button>
        )}
      </header>
      <main>
        {error && (
          <div role="alert" className="card">
            <p>{error}</p>
            <button type="button" onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}
        {setup && !ready && <PrivacyNotice onAccept={() => setSetup({ ...setup, privacyAccepted: true })} />}
        {setup && ready && (
          <div key={dataVersion}>
            {/* All stay loaded, so switching never loses unsaved typing. */}
            <div hidden={tab !== "today"}>
              <Today
                active={tab === "today"}
                setup={setup}
                onConnected={load}
                onOpenTab={setTab}
                onOpenTracker={openInTracker}
                onAdd={openCopied}
                onTouched={touch}
              />
            </div>
            <div hidden={tab !== "person"}>
              <Person
                copied={copied}
                touched={touched}
                setup={setup}
                openRequest={personRequest}
                onConnected={load}
                onOpenTab={setTab}
                onOpenTracker={openInTracker}
              />
            </div>
            <div hidden={tab !== "tracker"}>
              <Tracker
                active={tab === "tracker"}
                setup={setup}
                onConnected={load}
                onOpenTab={setTab}
                selectedId={trackerSelectedId}
                onSelectId={setTrackerSelectedId}
                onOpenPerson={openInPerson}
              />
            </div>
            <div hidden={tab !== "results"}>
              <Results active={tab === "results"} />
            </div>
            <div hidden={tab !== "samples"}>
              <Samples samples={setup.samples} onChange={load} />
            </div>
            <div hidden={tab !== "voice"}>
              <VoiceProfile samples={setup.samples} connected={setup.connected} onConnected={load} />
            </div>
            <div hidden={tab !== "about"}>
              <AboutMe initial={setup.aboutMe} active={tab === "about"} onDataChanged={reloadAll} />
            </div>
            <div hidden={tab !== "trial"}>
              <Trial active={tab === "trial"} />
            </div>
            <div hidden={tab !== "agent"}>
              <AgentSettings status={agentStatus} onChange={load} />
            </div>
          </div>
        )}
      </main>
    </>
  );
}
