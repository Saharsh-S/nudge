import { useState } from "react";
import { CHANNEL_LABELS } from "../../server/channels.ts";
import { MIN_SAMPLES } from "../../server/profileTypes.ts";
import type { Sample } from "../../server/routes/samples.ts";
import { confirmed } from "./agent.ts";
import { api } from "./api.ts";
import { SampleForm } from "./SampleForm.tsx";

type Props = { samples: Sample[]; onChange: () => Promise<void> };

function guidance(count: number): string {
  if (count < MIN_SAMPLES) return `${count} of ${MIN_SAMPLES} to start. 10–20 is even better.`;
  if (count < 10) return `${count} saved. Enough to start, and 10–20 is even better.`;
  return `${count} saved. That's plenty.`;
}

export function Samples({ samples, onChange }: Props) {
  return (
    <section>
      <h2>How do you write?</h2>
      <p>Paste messages you really sent. Messy is fine.</p>
      {samples.length < MIN_SAMPLES && (
        <div className="progress" aria-hidden="true">
          {Array.from({ length: MIN_SAMPLES }, (_, index) => (
            <i key={index} data-done={index < samples.length} />
          ))}
        </div>
      )}
      <p role="status" className="note">
        {guidance(samples.length)}
      </p>
      <SampleForm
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
    if (!confirmed("Delete this sample? This can't be undone.")) return;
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
      <span className="note">{CHANNEL_LABELS[sample.channel]}</span>
      <p className="sample-text">{sample.text}</p>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="quiet" onClick={() => setEditing(true)}>
          Edit
        </button>
        <button type="button" className="quiet" onClick={() => void remove()}>
          Delete
        </button>
      </div>
    </li>
  );
}
