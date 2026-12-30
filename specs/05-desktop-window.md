# 05: Floating desktop window

**Goal:** Turn the web page into an agent that waits in the background and appears over whatever you're doing.

**Needs:** 04

## Build
- A desktop app for Mac and Windows with one small window that stays on top of other apps, including full-screen ones on Mac
- A shortcut that works anywhere: Cmd+Shift+Space on Mac, Ctrl+Shift+Space on Windows. If another app already uses it, try a backup and show which one is active
- Pressing the shortcut opens the window with the text you just copied. Pressing it again, or Esc, hides the window
- Clicking another app hides the window too, so it never covers what you're doing. A draft being written carries on, and pop-up questions and save windows don't hide it
- The window appears on the screen you're using and never loses unsaved typing when hidden
- An icon in the menu bar (Mac) or system tray (Windows) with Open and Quit. Closing the window hides it
- Your existing screens inside the window, adjusted to fit its narrow width
- `npm start` opens the desktop app. `npm run web` keeps the browser version for testing
- Only one copy runs at a time

## Safety
- The clipboard is read only when you press the shortcut. It is never watched, saved or sent
- The window can show only this app. Links open in your normal browser
- The agent never reads the screen, or types or clicks in other apps

## Not yet
- Reasons to reach out, or drafts from the copied text (07 and 08)
- Installing without a terminal and starting at login (06)

## Done when
- [x] The shortcut opens the window over other apps with the copied text
- [x] Shortcut, Esc and close hide it, and unsaved typing is still there
- [x] Clicking another window hides it, but a pop-up question doesn't
- [x] Quit stops everything
- [x] The window cannot open other websites or use the computer directly
- [x] Samples and the voice profile work inside it
- [ ] Tried over other apps, including a full-screen one
- [ ] Checked on a real Windows computer

## Try it
1. Run `npm start` and look for the cup icon.
2. Copy some text in any app and press the shortcut.
3. Press Esc, then press the shortcut again.
