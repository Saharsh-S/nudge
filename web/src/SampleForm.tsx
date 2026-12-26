import { type FormEvent, useId, useState } from "react";
import { CHANNEL_LABELS, CHANNELS, type Channel } from "../../server/channels.ts";
import { findContactDetails, removeContactDetails, splitSamples } from "./sampleText.ts";

type Props = {
  /** Set when editing an existing sample. */
  initial?: { channel: Channel; text: string };
  /** Receives one text when editing, or one or more when adding. */
  onSave: (channel: Channel, texts: string[]) => Promise<void>;
  onCancel?: () => void;
};

export function SampleForm({ initial, onSave, onCancel }: Props) {
  const id = useId();
  const [channel, setChannel] = useState<Channel>(initial?.channel ?? "email");
  const [text, setText] = useState(initial?.text ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const texts = initial ? [text.trim()].filter(Boolean) : splitSamples(text);
  const contacts = findContactDetails(text);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await onSave(channel, texts);
      if (!initial) setText("");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const label = initial ? "Save changes" : texts.length > 1 ? `Save ${texts.length} samples` : "Save sample";
  return (
    <form onSubmit={submit}>
      <textarea
        id={`${id}-text`}
        aria-label={initial ? "Message" : "Paste a message you sent"}
        placeholder={"Paste a message here.\n\nFor several, put --- on its own line between them."}
        rows={initial ? 6 : 7}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {contacts.length > 0 && (
        <div role="status" className="card">
          <p>This looks like it includes contact details: {contacts.join(", ")}</p>
          <button type="button" onClick={() => setText(removeContactDetails(text))}>
            Remove them
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      <div className="actions">
        <select
          aria-label="Where you sent it"
          value={channel}
          onChange={(event) => setChannel(event.target.value as Channel)}
        >
          {CHANNELS.map((value) => (
            <option key={value} value={value}>
              {CHANNEL_LABELS[value]}
            </option>
          ))}
        </select>
        <button type="submit" className="primary push" disabled={saving || texts.length === 0}>
          {contacts.length > 0 ? `${label} anyway` : label}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
