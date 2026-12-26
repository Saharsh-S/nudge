import { type FormEvent, useState } from "react";
import { api } from "./api.ts";
import { DataControls } from "./DataControls.tsx";

export function AboutMe({
  initial,
  active,
  onDataChanged,
}: {
  initial: string;
  active: boolean;
  onDataChanged: () => Promise<void>;
}) {
  const [text, setText] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const changed = text.trim() !== saved;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      await api("PUT", "/api/about-me", { text });
      setSaved(text.trim());
      setMessage("Saved.");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  return (
    <section>
      <h2>About you</h2>
      <form onSubmit={submit}>
        <p>
          <label htmlFor="about-me">True things I can mention in your messages.</label>
        </p>
        <textarea
          id="about-me"
          rows={8}
          value={text}
          placeholder={"School:\nWork and projects:\nInterests:\nWhat I want from coffee chats:"}
          onChange={(event) => {
            setText(event.target.value);
            setMessage("");
          }}
        />
        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="submit" className="primary" disabled={!changed}>
            Save
          </button>
          <span role="status" className="note">
            {changed ? "Not saved yet" : message}
          </span>
        </div>
      </form>
      <DataControls active={active} onDataChanged={onDataChanged} />
    </section>
  );
}
