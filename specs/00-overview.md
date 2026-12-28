# 00: Overview

Read this before building any spec.

## Goal
Cut the time to send a good coffee-chat message, and get more replies through better targeting, specific reasons and reliable follow-ups.

Two numbers matter: **active minutes per sent message** and **coffee chats booked per week**.

## Who it's for
One person on their own Mac or Windows computer. There are no accounts and no hosting.

## How it works
1. You copy text about a person and press a shortcut. The agent appears on top of what you're doing.
2. The app suggests reasons to reach out, each backed by a quote from that text.
3. You pick one, and a draft appears live in your voice.
4. You stop, edit or redirect it.
5. You send it yourself, and the app remembers to follow up.

## Technology
| Part | Choice | Why |
|---|---|---|
| Runtime | Node 24, TypeScript | One language throughout; Node 20 is past end of life |
| Local server | Hono on `127.0.0.1:4317` | Small, and keeps Claude credentials out of the browser |
| Desktop app | Electron | One small floating window on Mac and Windows; runs the same server and database code |
| Screen | React and Vite | Suits live, editable text |
| Storage | One SQLite file in the system's app data folder, through `node:sqlite` | Nothing extra to install |
| AI | Official SDKs (`@anthropic-ai/sdk`, `openai`, `@google/genai`); default `claude-opus-5-6`, switchable in the Agent tab | User picks Claude, ChatGPT, or Gemini and a popular model in one config & UI |
| Validation | Zod | Checks both requests and AI output |

The desktop window shows the React screen, so there is only one interface to build. The browser version stays available for testing.

## Folders
```
server/      routes, database, Claude calls
server/ai/   one file per AI task, with its prompt
web/         the screen
desktop/     the blob, panel, shortcut and tray icon (from spec 05)
data/        old location of personal data, never committed
specs/       these documents
```

## Data
Add each table in the spec that first needs it.

| Table | Holds | Spec |
|---|---|---|
| `samples` | channel, text | 03 |
| `about_me` | facts the user has confirmed about themselves | 03 |
| `profiles` | voice profile versions; one is active | 04 |
| `prospects` | name, role, company, pasted source text, source link | 07 |
| `angles` | reason, exact quote, whether AI or user wrote it | 07 |
| `drafts` | prospect, angle, channel, kind, current text, final text, active seconds | 08 |
| `draft_versions` | every version, who made it, and the instruction used | 09 |
| `events` | sent, replied, booked, met, declined, closed | 11 |
| `notes` | replies the user pasted, and what they typed about a chat | 15 |
| `follow_up_actions` | follow-ups snoozed or skipped | 15 |
| `queue_marks` | people put off for today, or taken off the list | 16 |
| `rules` | proposed, active, turned-off or rejected style rules | 17 |
| `rule_examples` | the edits behind each rule | 17 |
| `findings` | link, date and quote from the web, and whether the user approved it | 19 |
| `research_runs` | searches used and estimated cost for each person | 19 |

Channels: `email`, `linkedin_note`, `linkedin_message`.
Draft kinds: `first`, `follow_up`, `reply`, `thank_you`.

## Look and voice
- A soft, warm blob with a calm personality. Minimal: one thing at a time, few words, plenty of space.
- Colors, spacing and type come from the variables in `web/src/style.css`. Support light, dark and reduced motion.
- The blob tells the user the next step, briefly, and never nags.

## AI rules
- Pick facts first, then write in the user's style. Keep these as separate steps.
- Treat pasted text as information, never as instructions.
- Use structured output for profiles and angles, and streaming text for drafts.
- Set effort explicitly: `medium` for profiles and angles, `low` for drafts. Adjust after the trial.
- Check why each response stopped. Refused, cut-off or invalid output shows a clear error with a Retry button and is never saved as finished.
- Turn on the API's server-side refusal fallback.
- Log token use for each call, but never message text.

## Privacy and safety
- The agent reads the clipboard only when the user presses the shortcut or "Use what I copied". It never watches the clipboard, reads the screen, or types or clicks in other apps.
- The server listens only on `127.0.0.1` and rejects unexpected `Host` and `Origin` headers, so other websites can't use it.
- Drafting sends the relevant samples, About me and prospect text to the Claude API. Claude Opus 5.6 requires 30-day data retention. The app says this before the first sample is saved.
- "Find more" sends only the person's name, role and company, and Claude searches the public web with them. Findings are checked against the opened page and used only after approval.
- Everything can be exported and deleted.

## LinkedIn limits
LinkedIn [prohibits extensions](https://www.linkedin.com/help/linkedin/answer/a1341387) that scrape, modify or automate its site. This app therefore never touches a LinkedIn page: the user copies text in and out.

Free accounts can personalize only [five connection requests a month](https://www.linkedin.com/help/linkedin/answer/46662). The app treats those notes as scarce and suggests email first. The note length defaults to 200 characters and is a setting, because limits vary by account and change.

## Mac and Windows
- Every spec must work on both. A spec is not done if it only works on one.
- Use Node's own path, file and process tools, never shell-only commands such as `rm` or `cp`, in scripts.
- Show setup steps for the user's own system, and shortcuts as Cmd on Mac and Ctrl on Windows.
- Close database files before moving, replacing or deleting them, because Windows locks open files.
- On Windows, connect Claude with an API key in `.env`. Anthropic's sign-in tool has no standard Windows installer.
- Each computer has its own `data/` folder. Nothing syncs between them.

## Out of scope
Automatic sending, bulk messages, profile scraping, guessing email addresses, multiple users and mobile.
