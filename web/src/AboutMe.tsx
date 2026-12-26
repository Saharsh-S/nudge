import { type FormEvent, useState } from "react";
import { api } from "./api.ts";

export function AboutMe({ initial, disabled }: { initial: string; disabled: boolean }) {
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
      <h2>About me</h2>
      <form onSubmit={submit}>
        <label htmlFor="about-me">
          True facts you'd be happy to see in a message: school, work, interests, and what you want from coffee
          chats.
        </label>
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
          <button type="submit" disabled={disabled || !changed}>
            Save About me
          </button>
          <span role="status" className="note">
            {changed ? "Not saved yet" : message}
          </span>
        </div>
      </form>
    </section>
  );
}
