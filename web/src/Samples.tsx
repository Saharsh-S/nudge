import { useState } from "react";
import { CHANNEL_LABELS } from "../../server/channels.ts";
import type { Sample } from "../../server/routes/samples.ts";
import { api } from "./api.ts";
import { SampleForm } from "./SampleForm.tsx";

type Props = { samples: Sample[]; disabled: boolean; onChange: () => Promise<void> };

function guidance(count: number): string {
  if (count < 5) return `${count} of 5 samples needed to start. 10–20 is better.`;
  if (count < 10) return `${count} samples. That's enough to start, and 10–20 is better.`;
  return `${count} samples. That's plenty to learn from.`;
}

export function Samples({ samples, disabled, onChange }: Props) {
  return (
    <section>
      <h2>Writing samples</h2>
      <p>Add messages you actually sent. They don't need to be polished.</p>
      <p role="status">
        <strong>{guidance(samples.length)}</strong>
      </p>
      <SampleForm
        disabled={disabled}
        onSave={async (channel, texts) => {
          await api("POST", "/api/samples", { channel, texts });
          await onChange();
        }}
      />
      <ul className="samples">
        {samples.map((sample) => (
          <SampleItem key={sample.id} sample={sample} onChange={onChange} />
        ))}
      </ul>
    </section>
  );
}

function SampleItem({ sample, onChange }: { sample: Sample; onChange: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    if (!window.confirm("Delete this sample? This can't be undone.")) return;
    try {
      await api("DELETE", `/api/samples/${sample.id}`);
      await onChange();
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  if (editing) {
    return (
      <li>
        <SampleForm
          initial={sample}
          onCancel={() => setEditing(false)}
          onSave={async (channel, [text]) => {
            await api("PUT", `/api/samples/${sample.id}`, { channel, text });
            await onChange();
            setEditing(false);
          }}
        />
      </li>
    );
  }
  return (
    <li>
      <strong>{CHANNEL_LABELS[sample.channel]}</strong>
      <p className="sample-text">{sample.text}</p>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" onClick={() => setEditing(true)}>
          Edit
        </button>
        <button type="button" onClick={() => void remove()}>
          Delete
        </button>
      </div>
    </li>
  );
}
