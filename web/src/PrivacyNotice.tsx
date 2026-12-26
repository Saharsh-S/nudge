import { useState } from "react";
import { api } from "./api.ts";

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
    <section className="warning" aria-labelledby="privacy-title">
      <h2 id="privacy-title">Before you save anything</h2>
      <p>What you save is stored on this computer. Saving it doesn't send it anywhere.</p>
      <p>
        When you ask the app to learn your voice or write a draft, it sends the text it needs to Anthropic's Claude
        API. That can include your samples, About me and what you paste about someone. Anthropic keeps that data for
        30 days with the model this app uses.
      </p>
      <p>Leave out anything confidential. You can delete samples at any time.</p>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      <button type="button" onClick={() => void accept()}>
        I understand
      </button>
    </section>
  );
}
