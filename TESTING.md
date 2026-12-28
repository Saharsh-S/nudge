# Testing handoff

What's left before CoffeeChat AI can be called finished, written on 28 December 2026. Anyone testing on Windows can start here without other background.

## Where things stand

- All 19 specs are built.
- **It has never been run on a real Windows computer.** The code is written for Windows, but every check so far ran on one Mac.
- **The real AI has barely been tried.** Automated tests use a pretend Claude, so they show that the app works, not that the writing is good.
- On the Mac, all 139 tests and all 39 desktop checks pass.
- No Windows code changes are known to be needed. The risks below are places to look, not confirmed bugs.

**What the app does:** a floating blob opens a panel. You copy text about someone, it suggests reasons to reach out, and it drafts a message in your voice. You send every message yourself. It never sends, never touches LinkedIn pages, and keeps its data on your computer. [README.md](README.md) explains how to use it, and [specs/](specs/README.md) holds the full design.

## Before you start

1. **Get the right code.** Specs 15 to 19 are on the branch `specs-15-19`, which exists only on the Mac. It has to be pushed to GitHub before a Windows computer can get it. `main` stops at spec 14.
2. **Don't use the installer already in `release`.** It was built on 25 December, before this work. Build a new one.
3. **Back up existing data first.** In the version you use now, open **You**, then "Your data & backups", and press **Back up now**. The new version updates the data when it opens, and older versions can't read it after that. A new Windows computer starts empty, so this only matters where you already use the app.
4. **Have a Claude API key ready.** It needs a [Claude Console](https://platform.claude.com) account with credit. Real drafts and searches cost money.

## Set up on Windows

Install [Git](https://git-scm.com) and [Node 24](https://nodejs.org). Other Node versions are refused. Then use **Command Prompt**, not PowerShell:

```
git clone https://github.com/Saharsh-S/nudge.git
cd nudge
git switch specs-15-19
npm install
```

Run the automatic checks:

```
npm run typecheck
npm test
npm run test:desktop
```

- `npm test` should show 139 passing.
- `npm run test:desktop` should show **38** checks, not 39, because one is only for Mac. Don't type or click while it runs. It depends on keyboard focus, and on the Mac it sometimes failed for that reason and then passed. If it fails, run it again, and note whether it stops at the same step.

Then try the app with `npm start`. When that works, build the installer with `npm run make-app` and run the `.exe` from `release`. If something won't start, see "If something goes wrong on Windows" in [README.md](README.md).

## Windows checklist

### Install and start
- [ ] The installer runs. Windows may warn about an unknown publisher, because the app isn't signed: choose "More info", then "Run anyway"
- [ ] The app opens without a terminal
- [ ] The tray icon appears (it may be behind the `^` arrow), looks sharp, and its menu works
- [ ] "Start when I log in" works after a restart. It only shows in the installed app
- [ ] Opening the app a second time shows the first one instead of starting another
- [ ] Quit really stops it, and uninstalling works

### Blob and panel
- [ ] The blob has a clear background, with no box around it
- [ ] Clicks on the empty space around the blob reach the app behind it
- [ ] Clicking the blob opens the panel, and it can be dragged
- [ ] Both sit in the right place at 125% and 150% display scaling, on a second screen, and after unplugging that screen
- [ ] The panel stays on top of other apps. Try a full-screen browser too, and write down what happens
- [ ] Both look right in light and dark mode

### Keyboard and clipboard
- [ ] **Ctrl+Shift+Space** opens the panel with the copied text from a browser, Word and Outlook
- [ ] You can type in the panel straight away. Windows sometimes stops an app from taking the keyboard
- [ ] If another app owns that shortcut, the tray menu shows Ctrl+Alt+Shift+C instead, and it works
- [ ] After Esc, the keyboard goes back to the app you were using
- [ ] **Ctrl+Enter** copies the draft and hides the panel
- [ ] **Ctrl+.** stops a draft, **Ctrl+J** goes to the next person, **Ctrl+Shift+Enter** marks as sent
- [ ] Line breaks survive when you paste into Notepad, Gmail, Outlook and LinkedIn

### Keys and data
- [ ] Pasting an API key under Voice works, and it's still connected after a restart
- [ ] Data is saved in `%APPDATA%\CoffeeChat AI\data`
- [ ] Back up, restore and Export all work, with no "file in use" error
- [ ] "Delete all my data" really removes your data, backups and keys. Try this last, with test data only

### Newer features
- [ ] **Today:** a full round using only the keyboard, then close halfway and carry on
- [ ] **Tracker:** stages, follow-ups, snooze and undo
- [ ] **Results:** the numbers show, and both CSV files download and open in Excel
- [ ] **Find more:** links open in your normal browser, at the quote if the browser supports it
- [ ] The Gmail button opens a finished email with line breaks and emoji intact

## Check with the real AI, on either computer

These decide whether the app is any good, and only a person can judge them. Use your own samples.

**These keep specs 15, 17 and 19 marked "Building"**
- [ ] **15, follow-ups:** a follow-up sounds like you, adds something new and doesn't push
- [ ] **17, rules:** change the same kind of thing in at least three messages before sending them, press "Look for patterns" under Voice, and accept a rule. The next draft follows it
- [ ] **19, public research:** press Find more for someone who has given a public talk. Every link opens to a page containing the quote
- [ ] **19, common names:** try someone with a very common name. Two people are never mixed, and unsure matches ask you first

**Still unticked from earlier specs**
- [ ] The voice profile describes how you really write (04)
- [ ] Suggested reasons are specific and worth using (07)
- [ ] The first words of a draft appear quickly (08)
- [ ] Drafts sound like you and invent nothing (08)
- [ ] Three drafts for different people don't share the same wording (08)
- [ ] Stop, redirect and "change only this part" do what you asked (09)
- [ ] The app has been used for 20 real messages, which is the trial that decides if it's worth continuing (11)

**Untested models:** ChatGPT, Gemini, Claude Sonnet 4.6 and Claude Haiku 4.5 have only been tried with pretend replies. Start with the default, Claude Opus 5.6. Find more always uses Claude, even if you pick ChatGPT or Gemini.

**Costs:** what the app shows is an estimate. Compare it with your Claude Console bill after the first few uses, especially for Find more, which is limited to 9 searches per person.

## A first session

1. Get `npm start` working and tick off "Blob and panel" and "Keyboard and clipboard".
2. Connect a key, save a few of your real messages under Samples, and learn your voice.
3. Take three real people from copied text to a finished draft. Note where you hesitate or rewrite.
4. Mark them as sent, then check Tracker, Today and Results.
5. Try Find more on one of them.
6. Build the installer and go through "Install and start".

Follow-ups come due 5 business days after sending, and reply rates need 20 messages that are at least 14 days old. "Too early to tell" is normal at first.

## Reporting a problem

Write down:
- what you did, what you expected and what happened
- your Windows version, display scaling, and whether you used `npm start` or the installer
- a screenshot, and anything red in Command Prompt

Leave out API keys and other people's details. Don't put the `data` folder on GitHub or in a chat.

## When it's finished

- Tick the matching boxes in each file in [specs/](specs/README.md). Specs 01 to 12 each have an unticked box for Windows. Specs 13 to 19 have none, so record the result here.
- Mark 15, 17 and 19 as Done in [specs/README.md](specs/README.md) once their checks above pass, and remove the note there about Windows.
- Merge `specs-15-19` into `main`.

**Optional, later:** sign the app, so Windows and Mac stop warning people who install it. That only matters if you share it.
