# 10b: Central agent selector

**Goal:** Let the user choose which central AI provider and model orchestrates CoffeeChat AI (Claude, ChatGPT, or Gemini).

**Needs:** 02, 10

## Build
- A dedicated **Agent** tab in the top bar
- Choose between **Claude (Anthropic)**, **ChatGPT (OpenAI)**, and **Gemini (Google)**, plus popular models from each provider in one central config file
- Official SDKs for all three providers (`@anthropic-ai/sdk`, `openai`, `@google/genai`), routed through the shared streaming and structured-output helpers so voice learning, angle finding, live drafting/rewriting, and fact checking all use the active selection
- Persisted provider and model choice in SQLite (`app_info`), surviving restarts
- Per-provider connection status and API key setup (encrypted via Electron `safeStorage` on Mac and Windows in the desktop app, or `.env` keys in browser/dev mode)
- Plain error messages and safe token-only logging across all three providers (never logging keys or message text)

## Not yet
- Different models for different tasks (one central agent orchestrates the whole app)
- Local/self-hosted model servers (Ollama, vLLM)
- Custom arbitrary model IDs outside the curated catalog

## Done when
- [x] Switching provider and model in the Agent tab persists across restarts
- [x] Streaming text + Stop works for Claude, ChatGPT (OpenAI), and Gemini
- [x] Structured JSON output (voice, angles, fact check) works for Claude, ChatGPT (OpenAI), and Gemini
- [x] Per-provider keys are validated, never logged, and stored encrypted in the desktop app
- [x] Invalid/missing keys show plain actionable errors for the selected provider
- [ ] Tried on real Mac and Windows desktop windows

## Try it
1. Open the **Agent** tab in the top bar.
2. Pick **Claude**, **ChatGPT**, or **Gemini**, choose a model, and connect its API key.
3. Draft a message and run a fact check using the chosen agent, then restart and confirm your choice is remembered.
