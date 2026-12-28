import { useEffect, useRef, useState } from "react";
import type { AiError } from "../../server/ai/events.ts";
import type { Prospect } from "../../server/prospectTypes.ts";
import { type Finding, FINDING_LABELS, linkToQuote, type ResearchReply } from "../../server/researchTypes.ts";
import { AiErrorNotice } from "./AiErrorNotice.tsx";
import { api } from "./api.ts";

type Props = {
  prospect: Prospect;
  onBusy: (busy: boolean) => void;
  /** Shows what's saved now. */
  onChanged: () => Promise<unknown>;
  onFindReasons: () => void;
  onConnected: () => Promise<void>;
};

const money = (dollars: number) => (dollars < 0.01 ? "less than $0.01" : `about $${dollars.toFixed(2)}`);

/** Looks for one person on the public web. Nothing it finds is used until the user approves it. */
export function FindMore({ prospect, onBusy, onChanged, onFindReasons, onConnected }: Props) {
  const { id, name, role, company, research } = prospect;
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState<AiError | null>(null);
  const [added, setAdded] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function look() {
    const controller = new AbortController();
    request.current = controller;
    setWorking(true);
    onBusy(true);
    setMessage("");
    setError("");
    setAiError(null);
    try {
      const reply = await api<ResearchReply | AiError>("POST", `/api/prospects/${id}/research`, undefined, controller.signal);
      if (reply.type === "error") setAiError(reply);
      else setMessage(describe(reply, name));
    } catch (cause) {
      if (controller.signal.aborted) setMessage("Stopped. Those searches still count, because they may have run.");
      else setError((cause as Error).message);
    } finally {
      setWorking(false);
      onBusy(false);
    }
    await onChanged();
  }

  async function answer(finding: Finding, action: "approve" | "reject") {
    setError("");
    try {
      await api("POST", `/api/findings/${finding.id}/${action}`, action === "approve" ? { samePerson: true } : undefined);
      if (action === "approve") setAdded(true);
    } catch (cause) {
      setError((cause as Error).message);
    }
    await onChanged();
  }

  const waiting = prospect.findings.filter(({ status }) => status === "waiting");
  const known = name !== "" && (company !== "" || role !== "");
  return (
    <section className="find-more" aria-label="Find more online">
      <h3>Find more online</h3>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {aiError && <AiErrorNotice error={aiError} onConnected={onConnected} onRetry={() => void look()} />}
      {message && <p role="status">{message}</p>}
      {waiting.map((finding) => (
        <article key={finding.id} className="card">
          <p className="note">
            {FINDING_LABELS[finding.kind]} · {finding.date || "No date given"}
          </p>
          <blockquote>{finding.quote}</blockquote>
          <p>
            <a href={linkToQuote(finding)} target="_blank" rel="noopener noreferrer">
              {finding.title}
            </a>{" "}
            <span className="note">{new URL(finding.url).hostname}</span>
          </p>
          {finding.sure ? (
            <p className="note">Matches their name and company: “{finding.identityQuote}”</p>
          ) : (
            <p>
              <strong>This may be a different {name}.</strong>{" "}
              {finding.identityQuote ? (
                <>The page says “{finding.identityQuote}”.</>
              ) : (
                "The page doesn't clearly say who they are."
              )}{" "}
              Check before you use it.
            </p>
          )}
          <div className="actions">
            <button type="button" onClick={() => void answer(finding, "approve")}>
              {finding.sure ? "Use this" : "It's them, use this"}
            </button>
            <button type="button" className="quiet" onClick={() => void answer(finding, "reject")}>
              {finding.sure ? "Leave out" : "Not them"}
            </button>
          </div>
        </article>
      ))}
      {added && !working && (
        <div className="card" role="status">
          <p>Added to what you saved about {name}.</p>
          <button type="button" className="primary" onClick={onFindReasons}>
            Look for reasons again
          </button>
        </div>
      )}
      {working ? (
        <div role="status" className="actions">
          <span>Searching and reading. This can take a few minutes.</span>
          <button type="button" onClick={() => request.current?.abort()}>
            Stop
          </button>
        </div>
      ) : !known ? (
        <p className="note">Add their name and company under Edit, so I can tell them apart from others.</p>
      ) : research.left === 0 ? (
        <p className="note">You've used all the searches for {name}.</p>
      ) : (
        <>
          <button type="button" onClick={() => void look()}>
            Find more
          </button>
          <p className="note">
            Sends their name, role and company to Claude, which searches for talks, articles, papers, projects and
            company pages. Never LinkedIn. Each search costs $0.01, plus the cost of reading pages.
          </p>
        </>
      )}
      <p className="note">
        {research.left} {research.left === 1 ? "search" : "searches"} left for this person.
        {(research.dollars > 0 || research.stopped) &&
          ` Spent so far: ${money(research.dollars)}${research.stopped ? ", not counting what you stopped" : ""}.`}
      </p>
    </section>
  );
}

function describe({ added, unproven }: ResearchReply, name: string): string {
  const left = unproven > 0 ? ` I left out ${unproven}, because the page didn't back ${unproven === 1 ? "it" : "them"} up.` : "";
  if (added === 0) return `I found nothing new I can prove about ${name}.${left}`;
  return `I found ${added === 1 ? "one thing" : `${added} things`}. Nothing is used until you say so.${left}`;
}
