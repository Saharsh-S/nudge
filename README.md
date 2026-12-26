# CoffeeChat AI

A private app that helps you write coffee-chat messages in your own voice. It runs on your own Mac or Windows computer, and you send every message yourself.

## Start it
You need [Node 24](https://nodejs.org). Open a terminal in this folder (on Windows, use Command Prompt) and run:

```
npm install
npm start
```

Then open http://127.0.0.1:4317. Press Ctrl+C in the terminal to stop.

If you use nvm, run `nvm install 24` once and `nvm use 24` before starting.

## Connect Claude
You need a [Claude Console](https://platform.claude.com) account with credit. It is separate from a claude.ai subscription.

**Mac:** sign in with Anthropic's tool, or use an API key as shown for Windows (with `cp` instead of `copy`).
```
brew install anthropics/tap/ant
ant auth login
```

**Windows:** create an [API key](https://platform.claude.com/keys/api-keys), then run these and paste the key after `ANTHROPIC_API_KEY=`:
```
copy .env.example .env
notepad .env
```

Restart the app afterwards. Git ignores `.env`; never share it.

## If something goes wrong on Windows
- **"Running scripts is disabled on this system":** use Command Prompt instead of PowerShell, or type `npm.cmd` in place of `npm`.
- **The port is not available:** in Command Prompt, run `set COFFEECHAT_PORT=4400`, then `npm start`, and open http://127.0.0.1:4400.

## Your data
Everything you save is in the `data` folder. Git ignores it. Keep this project inside your own user folder so other people who use the computer can't open it.

When moving to another computer, copy the project without `node_modules` and run `npm install` there. To bring your saved data, stop the app first, then copy the `data` folder too.

## For development
`npm run dev`, `npm test` and `npm run typecheck`.
