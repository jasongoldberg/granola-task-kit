# Granola call tasks

Turns the tasks from a client's Granola calls into Trello cards or Google Sheet rows, a few minutes after each call ends: each one in the right list or category, with an owner and a due date when the call set one, and "we should explore" ideas kept separate. It can also write into a sheet tab the client already uses, such as a clinic's Requests tab, keeping that tab's own columns, dropdowns, checkboxes and date formats.

## Set it up for a new client

You need the Claude desktop app (or Claude Code in a terminal), the GitHub CLI (`gh`, signed in with `gh auth login`) and Node.js 22 or newer.

1. **Make the client's own copy of this kit.** In Terminal, go to the folder you want it in, then run the second command with `acme` replaced by the client's name:

   ```bash
   cd ~/Documents
   ```

   ```bash
   gh repo create acme-granola-tasks --private --template jasongoldberg/granola-task-kit --clone
   ```

   This makes a private GitHub repository called `acme-granola-tasks` in your GitHub account, and downloads it to a new folder, here `~/Documents/acme-granola-tasks`. To put it in the client's GitHub organization instead, write `their-org/acme-granola-tasks`.

2. **Open that folder in Claude.** In the Claude desktop app, go to the Code tab, start a new session, and choose the `acme-granola-tasks` folder as its folder.

3. **Type `/granola-setup`** in that session's message box.

Claude walks you and the client through the rest in about 45 minutes, checking each step as you go: picking Trello, a new sheet or an existing sheet tab; connecting the apps; choosing which calls count; previewing a real call; then going live. Keys are typed into your terminal, never into the chat.

The folder on your computer is only a working copy for setup and later changes. The automation itself runs in the cloud (GitHub and Cloudflare), so it keeps working when your computer is off. Keep the folder for when you need to change something, such as adding a person; you can always download it again with `gh repo clone`.

To see where a setup stands at any point, run `npm run doctor`.

## What it costs to run

About $0.25 to $0.50 of Claude usage per call, on the client's Anthropic API key. GitHub, Cloudflare and Composio usually fit their free tiers. Granola webhooks need a Business or Enterprise plan.

## How it works

1. Granola finishes a call's notes and calls the webhook.
2. A Cloudflare Worker (`worker/`) checks the message really came from Granola and starts the GitHub job. It never sees the call's content.
3. The job (`src/`) finds new calls that count, reads each call's notes and full transcript through Composio, asks Claude for the tasks, and writes them through Composio.
4. The same job also runs on a schedule, which catches calls filed late and anything the webhook missed.

Every run does the same thing, "process anything new", so repeat runs are safe: `state/processed.json` and a check of the board or sheet stop a call from being processed twice.

## Rules every client gets

- Only calls that count are read: matched by title words, attendee domains or a Granola folder.
- Ideas go to an ideas list or category, with no due date. Commitments never go into status lists such as "In progress" or "Done".
- Topics in `neverCard` (pay, equity, hiring and firing, and performance, by default) never become tasks.
- A task that matches an open card or row adds a comment or an update instead of a duplicate.
- Owners not on the board stay unassigned, with their name on the card. Dates appear only when the call set one, unless the client picks a default, such as the next working day.
- In a tab the client already uses, only the mapped columns are written, starting at the first empty row under the last task. Columns the sheet fills itself are left alone.
- For sensitive calls, such as patient sessions, `privateLogs` keeps task text out of GitHub's logs.

## Files

| File | What it holds |
|---|---|
| `client.config.json` | Everything about one client. Made during setup. |
| `.claude/skills/granola-setup/SKILL.md` | The setup and troubleshooting guide Claude follows. |
| `src/` | The job: `filter.mjs` (which calls count), `extract.mjs` (the Claude prompt), `plan.mjs` (the rules), `destinations/` (Trello and Google Sheets). |
| `scripts/` | Setup helpers: `doctor`, `discover`, `setup-sheet`, `configure-worker`. |
| `worker/` | The Cloudflare receiver. |
| `test/` | Tests. Run them with `npm test`. |

## Everyday commands

Preview a call without writing anything:

```bash
gh workflow run process-calls.yml -f meeting_id=<granola-meeting-id> -f dry_run=true
```

Turn automatic processing off, and back on:

```bash
gh variable delete GO_LIVE_DATE
```

```bash
gh variable set GO_LIVE_DATE --body 2026-12-01
```
