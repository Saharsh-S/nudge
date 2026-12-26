import type { AiError } from "../../server/ai/events.ts";
import type { DraftIssue, FactClaim, TextHighlight } from "../../server/draftChecks.ts";
import { AiErrorNotice } from "./AiErrorNotice.tsx";

export type FactCheckState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "checked"; claims: FactClaim[]; outOfDate: boolean }
  | { status: "error"; error: AiError };

type Props = {
  issues: DraftIssue[];
  facts: FactCheckState;
  offline: boolean;
  writing: boolean;
  onHighlight: (highlight: TextHighlight) => void;
  onFix: (fixInstruction: string, highlight?: TextHighlight, wholeBody?: boolean) => void;
  onCheckFacts: () => void;
  onConnected: () => Promise<void>;
};

const ABOUT_LABEL: Record<FactClaim["about"], string> = {
  person: "About them",
  user: "About you",
  both: "Shared",
};

/** Shows instant checks and Claude's fact check beside the draft, with highlight and Fix this actions. */
export function DraftChecks({
  issues,
  facts,
  offline,
  writing,
  onHighlight,
  onFix,
  onCheckFacts,
  onConnected,
}: Props) {
  const unsupported = facts.status === "checked" ? facts.claims.filter((claim) => !claim.supported) : [];
  const supported = facts.status === "checked" ? facts.claims.filter((claim) => claim.supported) : [];
  const allClear =
    issues.length === 0 && facts.status === "checked" && !facts.outOfDate && unsupported.length === 0;

  if (allClear) {
    return (
      <aside className="checks" aria-label="Draft checks">
        <p role="status" className="check-ok">
          Looks good — no problems found.
        </p>
        {supported.length > 0 && (
          <details className="facts-details">
            <summary>
              {supported.length} {supported.length === 1 ? "fact" : "facts"} supported
            </summary>
            <ul className="check-list">
              {supported.map((claim) => (
                <li key={claim.id} className="check-item supported">
                  <button
                    type="button"
                    className="check-select"
                    disabled={!claim.highlight}
                    onClick={() => claim.highlight && onHighlight(claim.highlight)}
                  >
                    <span className="note">{ABOUT_LABEL[claim.about]}</span>
                    <mark>{claim.excerpt}</mark>
                    {claim.quote && <q className="note">{claim.quote}</q>}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </aside>
    );
  }

  return (
    <aside className="checks" aria-label="Draft checks">
      <div className="checks-head">
        <span className="note">Checks</span>
        {facts.status === "checking" ? (
          <span role="status" className="note">
            Checking facts…
          </span>
        ) : facts.status === "checked" && facts.outOfDate ? (
          <span role="status" className="note stale">
            Fact check out of date{" "}
            {!offline && (
              <button type="button" className="quiet link" disabled={writing} onClick={onCheckFacts}>
                Check again
              </button>
            )}
          </span>
        ) : facts.status === "idle" && !offline ? (
          <button type="button" className="quiet link" disabled={writing} onClick={onCheckFacts}>
            Check facts
          </button>
        ) : null}
      </div>

      {offline && (
        <p role="status" className="check-not-checked">
          Not checked — connect Claude to check facts.
        </p>
      )}

      {!offline && facts.status === "error" && (
        <div className="check-not-checked" role="status">
          <strong>Not checked</strong>
          <AiErrorNotice error={facts.error} onConnected={onConnected} onRetry={onCheckFacts} />
        </div>
      )}

      {issues.length > 0 && (
        <ul className="check-list">
          {issues.map((issue) => (
            <li key={issue.id} className="check-item warn">
              <div className="check-body">
                {issue.highlight ? (
                  <button type="button" className="check-select" onClick={() => onHighlight(issue.highlight!)}>
                    <span>{issue.message}</span>
                    {issue.highlight.text.trim() && <mark>{issue.highlight.text.trim().slice(0, 90)}</mark>}
                  </button>
                ) : (
                  <span>{issue.message}</span>
                )}
              </div>
              {issue.fixInstruction && !offline && (
                <button
                  type="button"
                  className="fix-btn"
                  disabled={writing}
                  onClick={() => onFix(issue.fixInstruction!, issue.highlight, issue.kind === "length")}
                >
                  Fix this
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {unsupported.length > 0 && (
        <ul className="check-list">
          {unsupported.map((claim) => (
            <li key={claim.id} className="check-item warn">
              <div className="check-body">
                {claim.highlight ? (
                  <button type="button" className="check-select" onClick={() => onHighlight(claim.highlight!)}>
                    <span className="note">Not supported · {ABOUT_LABEL[claim.about]}</span>
                    <mark>{claim.excerpt}</mark>
                    <span className="note">{claim.note}</span>
                  </button>
                ) : (
                  <>
                    <span className="note">Not supported · {ABOUT_LABEL[claim.about]}</span>
                    <mark>{claim.excerpt}</mark>
                    <span className="note">{claim.note}</span>
                  </>
                )}
              </div>
              {claim.fixInstruction && !offline && (
                <button
                  type="button"
                  className="fix-btn"
                  disabled={writing}
                  onClick={() => onFix(claim.fixInstruction!, claim.highlight, false)}
                >
                  Fix this
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {supported.length > 0 && (
        <details className="facts-details">
          <summary>
            {supported.length} {supported.length === 1 ? "fact" : "facts"} supported
          </summary>
          <ul className="check-list">
            {supported.map((claim) => (
              <li key={claim.id} className="check-item supported">
                <button
                  type="button"
                  className="check-select"
                  disabled={!claim.highlight}
                  onClick={() => claim.highlight && onHighlight(claim.highlight)}
                >
                  <span className="note">{ABOUT_LABEL[claim.about]}</span>
                  <mark>{claim.excerpt}</mark>
                  {claim.quote && <q className="note">{claim.quote}</q>}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </aside>
  );
}
