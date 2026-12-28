import { type RefObject, useState } from "react";
import { type Draft, FINISH, MAX_INSTRUCTION_LENGTH, QUICK, type Selection, type Version } from "../../server/draftTypes.ts";
import { hasOwnWords } from "../../server/ownWords.ts";

export type Change = { instruction: string; keep: boolean };
type Props = {
  draft: Draft | undefined;
  writing: boolean;
  selection: Selection | null;
  input: RefObject<HTMLInputElement | null>;
  onClearSelection: () => void;
  onTyping: (typing: boolean) => void;
  onChange: (change: Change) => void;
  /** Missing when the reason can't change. */
  onDifferentReason?: () => void;
};

/** Asks for changes to the whole message, or only to the selected part. Also works while it's being written. */
export function Revise({ draft, writing, selection, input, onClearSelection, onTyping, onChange, onDifferentReason }: Props) {
  const [text, setText] = useState("");
  const [keep, setKeep] = useState(true);
  const base = draft?.versions.find(({ id }) => id === draft.versionId);
  const own = draft !== undefined && base !== undefined && !writing && !selection && hasOwnWords(draft, base);

  const type = (next: string) => {
    setText(next);
    onTyping(next.trim() !== "");
  };
  const send = (instruction: string) => {
    onChange({ instruction, keep });
    setKeep(true);
  };

  return (
    <div className="revise">
      {selection && (
        <p className="selected">
          <span>
            Only this part: <q>{selection.text}</q>
          </span>
          <button type="button" className="quiet" onClick={onClearSelection}>
            Whole message
          </button>
        </p>
      )}
      <form
        className="ask"
        onSubmit={(event) => {
          event.preventDefault();
          if (!text.trim()) return;
          send(text.trim());
          type("");
        }}
      >
        <input
          ref={input}
          id="instruction"
          aria-label="What should I change?"
          placeholder={writing ? "Not that? Tell me what to do instead" : "What should I change?"}
          maxLength={MAX_INSTRUCTION_LENGTH}
          value={text}
          onChange={(event) => type(event.target.value)}
        />
        <button type="submit" disabled={!text.trim()}>
          {writing ? "Redirect" : "Change"}
        </button>
      </form>
      {!writing && (
        <div className="quick" role="group" aria-label="Quick changes">
          {base?.stopped && !selection && (
            <button type="button" className="finish" onClick={() => send(FINISH)}>
              {FINISH}
            </button>
          )}
          {Object.keys(QUICK).map((label) => (
            <button key={label} type="button" onClick={() => send(label)}>
              {label}
            </button>
          ))}
          {!selection && onDifferentReason && (
            <button type="button" onClick={onDifferentReason}>
              Different angle
            </button>
          )}
        </div>
      )}
      {own && (
        <label className="keep note">
          <input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
          Keep what I typed
        </label>
      )}
    </div>
  );
}

function describe({ author, instruction, stopped }: Version, first: boolean): string {
  const what = author === "user" ? "Your edits" : instruction || (first ? "First draft" : "Written again");
  return stopped && author === "ai" ? `${what} (stopped)` : what;
}

type HistoryProps = { draft: Draft; edited: boolean; onRestore: (versionId: number) => void };

export function History({ draft, edited, onRestore }: HistoryProps) {
  if (draft.versions.length < 2) return null;
  return (
    <details>
      <summary>Earlier versions ({draft.versions.length})</summary>
      <ul className="history">
        {draft.versions.toReversed().map((version) => {
          const current = version.id === draft.versionId;
          return (
            <li key={version.id}>
              <button type="button" disabled={current && !edited} onClick={() => onRestore(version.id)}>
                <strong>{describe(version, version.id === draft.versions[0]!.id)}</strong>
                <span className="note">{current && !edited ? "Showing now" : version.body}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
