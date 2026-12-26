import { type FormEvent, useId, useState } from "react";
import { CHANNEL_LABELS, CHANNELS, type Channel } from "../../server/channels.ts";
import { findContactDetails, removeContactDetails, splitSamples } from "./sampleText.ts";

type Props = {
  /** Set when editing an existing sample. */
  initial?: { channel: Channel; text: string };
  disabled?: boolean;
  /** Receives one text when editing, or one or more when adding. */
  onSave: (channel: Channel, texts: string[]) => Promise<void>;
  onCancel?: () => void;
};

export function SampleForm({ initial, disabled = false, onSave, onCancel }: Props) {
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
      <label htmlFor={`${id}-channel`}>Where you sent it</label>
      <select id={`${id}-channel`} value={channel} onChange={(event) => setChannel(event.target.value as Channel)}>
        {CHANNELS.map((value) => (
          <option key={value} value={value}>
            {CHANNEL_LABELS[value]}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-text`}>{initial ? "Message" : "Paste a message you sent"}</label>
      <textarea id={`${id}-text`} rows={8} value={text} onChange={(event) => setText(event.target.value)} />
      {!initial && (
        <p className="note">
          Adding several from the same place? Put a line with only <code>---</code> between them.
        </p>
      )}
      {contacts.length > 0 && (
        <div role="status" className="warning">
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
        <button type="submit" disabled={disabled || saving || texts.length === 0}>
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
