# 06: The blob, a new look and an installable app

**Goal:** Make it feel like a small companion on your computer instead of a web page.

**Needs:** 05

## Build
- A soft, animated blob that floats on the screen. Drag it anywhere and it remembers its place
- A speech bubble that tells you the next step: add samples, connect Claude, learn your voice, review it, or copy someone's profile. It fades after a few seconds and returns when you hover
- The blob shows when it's thinking
- Clicking the blob opens the panel beside it. The shortcut still works
- The panel is small, and can be dragged by the strip at its top. It stays where you leave it until you move the blob
- A redesigned panel: one thing at a time, few words, no window frame, light and dark
- An installable app: a `.dmg` for Mac and a `.exe` installer for Windows
- "Start when I log in" in the menu, off until you turn it on
- A place to paste a Claude API key, checked for free and stored with the system's secure storage
- Data in the system's normal app folder. Existing data is copied and checked on first start, and the old copy is left alone

## Safety
- The blob gives directions based only on what's in this app. It doesn't read the screen or type or click in other apps
- The installer contains no personal data or keys

## Not yet
- Reasons to reach out and drafts (07 and 08)
- App stores, paid code signing or automatic updates

## Done when
- [x] The blob's advice changes as each step is finished
- [x] It can be dragged, clicked, hidden and brought back
- [ ] Empty space around the blob doesn't block clicks on other apps
- [x] The panel comes back where it was dragged
- [x] The installed app starts without a terminal and has the existing data
- [x] The key is never stored as plain text, shown again or logged
- [x] The installer holds no personal data
- [ ] Tried by hand: the shortcut, a real key, starting at login and a full-screen app
- [ ] Checked on a real Windows computer

## Try it
1. Open the `.dmg` and drag the app to Applications.
2. Open it and follow what the blob says.
