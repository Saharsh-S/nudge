# 01: Project setup

**Goal:** One command opens a working, empty app on your Mac or Windows computer.

**Needs:** Node 24. With nvm, run `nvm install 24` and `nvm use 24`. Otherwise, install it from nodejs.org.

## Build
- `.nvmrc` set to 24, and a clear message if the Node version is wrong, with steps that work on both systems
- Hono server on `127.0.0.1:4317` that also serves the React screen
- `npm run dev` for building and `npm start` for normal use
- SQLite file created on first start, with numbered migrations
- `Host` and `Origin` checks from the overview
- A page with the app name and a "Server and database are working" status
- `.gitignore` covering `data/`, `.env`, `node_modules/` and build output
- A `README.md` with setup steps for Mac and Windows
- `npm test` and `npm run typecheck`

## Not yet
- Claude, styling beyond clean defaults, or any real feature

## Done when
- [x] `npm install && npm start` serves the page
- [x] The page shows both the server and database working
- [x] Restarting keeps the database
- [x] A request with a foreign `Origin` or `Host` is rejected, proven by a test
- [x] The server cannot be reached from another device
- [x] Tests and type checks pass
- [ ] Checked on a real Windows computer

## Try it
1. Run `npm start`.
2. Open `http://127.0.0.1:4317`.
3. Check that the status is green.
