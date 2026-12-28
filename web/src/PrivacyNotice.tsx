import { useState } from "react";
import { api } from "./api.ts";
import { Blob } from "./Blob.tsx";

export function PrivacyNotice({ onAccept }: { onAccept: () => void }) {
  const [error, setError] = useState("");

  async function accept() {
    try {
      await api("POST", "/api/privacy");
      onAccept();
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  return (
    <section className="empty">
      <Blob size={96} />
      <h2>Hi, I help you write like you</h2>
      <p>What you save is stored on this computer.</p>
      <p>
        When I learn your voice or write a draft, I send the text I need to Anthropic's Claude API: your samples,
        what you tell me about yourself, and what you paste about someone or from them. Anthropic keeps it for 30 days with the
        model I use. Leave out anything confidential.
      </p>
      <p>If you press Find more, I also send that person's name, role and company, to search the public web.</p>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      <button type="button" className="primary" onClick={() => void accept()}>
        I understand
      </button>
    </section>
  );
}
