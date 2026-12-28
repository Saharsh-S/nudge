# CoffeeChat AI

A small blob that lives on your screen and helps you write coffee-chat messages in your own voice. It tells you the next step, and you send every message yourself. Works on Mac and Windows.

## Make the app
You need [Node 24](https://nodejs.org) once, to build it. Open a terminal in this folder (on Windows, use Command Prompt) and run:

```
npm install
npm run make-app
```

The installer appears in the `release` folder. Build the Mac app on a Mac and the Windows app on Windows.

- **Mac:** open the `.dmg` and drag the app to Applications.
- **Windows:** run the `.exe`. Windows may warn that the publisher is unknown, because the app isn't signed. Choose "More info", then "Run anyway".

If you share the Mac app, other Macs will block it for the same reason until their owner allows it in System Settings, under Privacy & Security.

## Use it
- **Click the blob** to open the panel. Drag it anywhere. Right-click it for the menu.
- **Copy text in any app and press Cmd+Shift+Space** (Mac) or **Ctrl+Shift+Space** (Windows) to open the panel with that text. Press "Find reasons", then pick one or write your own. Choose email or LinkedIn and press "Write it". If another app uses that shortcut, the menu shows the backup.
- **Stop or redirect it any time.** Press Stop (**Cmd+.** or **Ctrl+.**), or just type what you want instead. Afterwards, use the quick buttons or select a sentence to change only that part. Anything you typed yourself stays as it is, and Undo and "Earlier versions" bring back older text.
- **Edit the draft however you like.** It saves as you type. Press **Cmd+Return** (Mac) or **Ctrl+Enter** (Windows) to copy it and hide the panel, then paste it where you want it.
- **Start your day under Today.** It lists replies to answer, follow-ups, then new people up to your daily goal. Press **Cmd+J** (Mac) or **Ctrl+J** (Windows) to start and to move to the next person, a number to pick a reason, and **Cmd+Shift+Return** or **Ctrl+Shift+Enter** to mark a message as sent. You can stop halfway and carry on later.
- **Save people for later.** Press "Save for later" instead of "Find reasons", and reasons will be waiting under Today.
- **Find more about one person.** Press Find more while picking a reason. Claude searches for talks, articles, papers, projects and company pages, never LinkedIn. Each finding has a link and an exact quote, and nothing is used until you approve it. It needs a Claude connection, and it shows what you've spent.
- **See what's working under Results.** It shows time spent, replies and chats by week, with reply rates only once there are enough messages to mean something. You can download it as CSV.
- **Stop repeating corrections.** Under Voice, press "Look for patterns" once you've changed at least three messages before sending them. Accept, edit or reject each rule it suggests, and turn rules off at any time.
- **Follow up from the Tracker.** People are ready for a follow-up 5 business days after your last message. You can change that, snooze or skip. Paste a reply there to draft an answer, or type what you talked about to draft a thank-you.
- **Press Esc** to hide the panel.
- The icon in the menu bar or system tray has "Hide the blob", "Start when I log in" and "Quit".

The app reads your clipboard only when you press the shortcut or "Use what I copied", and sends the text to Claude only when you press "Find reasons" or "Save for later". Drafting sends Claude your chosen reason, voice profile, About me, up to three samples and up to three recent drafts. If you type a change you want, it also sends what you saved about the person, in case your request needs it. Follow-ups and answers also send what you already sent that person, and answers send the reply you pasted. Thank-you notes send only their name and what you typed about the chat, not their profile. "Look for patterns" sends up to 40 of the messages you changed, with its first drafts of them. It never reads your screen, or types or clicks in other apps.

## Connect Claude
You need a [Claude Console](https://platform.claude.com) account with credit. It is separate from a claude.ai subscription. Create an [API key](https://platform.claude.com/keys/api-keys) and paste it under **Voice**. It is stored encrypted, using Keychain on Mac or Windows' own protection.

An `ant auth login` sign-in also works.

## If something goes wrong on Windows
- **"Running scripts is disabled on this system":** use Command Prompt instead of PowerShell, or type `npm.cmd` in place of `npm`.
- **The port is not available:** in Command Prompt, run `setx COFFEECHAT_PORT 4400`, then open the app again.

## Your data
Your data is on this computer only:
- **Mac:** `~/Library/Application Support/CoffeeChat AI/data`
- **Windows:** `%APPDATA%\CoffeeChat AI\data`

Earlier versions kept it in this project's `data` folder. The app copies it over the first time and leaves the old copy alone. Once you've checked everything is there, you can delete the old folder yourself.

## For development
- `npm start` runs the desktop app without building an installer. Use `nvm use 24` first if you have nvm
- `npm test` and `npm run typecheck`
- `npm run test:desktop` opens the real blob and panel briefly and checks them, using temporary data and a pretend clipboard. It takes about 10 seconds, and typing during it can make it fail
- `npm run web` runs the browser version at http://127.0.0.1:4317, and `npm run dev` does the same with live reloading
