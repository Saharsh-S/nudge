# CoffeeChat AI

A local app that helps one person write coffee-chat outreach faster, in their own voice.

## How to work here
- Build **one spec at a time**, in the order listed in `specs/README.md`. Read `specs/00-overview.md` first.
- Build only what the current spec asks for. Its "Not yet" section is a hard limit.
- When the spec's "Done when" checks pass, update its status in `specs/README.md`, tell the user how to try it, and **stop**. Start the next spec only when the user says so.
- Everything must work on both Mac and Windows: code, scripts, tests, wording and setup steps. Say so plainly when something has not been run on real Windows.
- If a spec turns out to be wrong, propose the change and edit the spec before building something different.

## Rules that never bend
- The user sends every message. The app never sends.
- Never read, change or automate LinkedIn pages. Text gets in and out by the user's own copy and paste.
- Never state a fact about a person that is not in the saved source text or the user's own "About me".
- Personal data stays in `data/`, which is never committed.
