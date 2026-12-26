# 02: Connect Claude

**Goal:** Prove that text can stream from Claude to the page and be stopped.

**Needs:** 01, plus a Claude Console account with billing. This is separate from a claude.ai subscription.

## Build
- One shared Claude client that finds credentials automatically: an `ant auth login` sign-in or `ANTHROPIC_API_KEY` in `.env`
- Setup steps that match the user's system: sign-in or key on Mac, key on Windows
- One config file for model and effort
- A streaming route, and a temporary test box on the page
- A Stop button that also cancels the request to Claude
- Plain error messages for missing credentials, no credit, rate limits, no connection and refused requests
- Token use logged for each call

## Not yet
- Prompts, saved conversations or drafting

## Done when
- [x] Words appear as they are generated
- [x] Stop ends the text and the Claude request
- [x] Missing credentials show setup steps, not a crash
- [x] No credential appears in browser code, logs or git
- [x] Error cases are tested without paid calls
- [ ] Checked on a real Windows computer

## Try it
1. Ask for a 200-word story.
2. Press Stop halfway through.
3. Turn off Wi-Fi and try again to see the error.
