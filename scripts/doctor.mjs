// Checks every part of the setup and says what to do next. Safe to run any
// time: it only reads. Run it with: npm run doctor

import { findRows, layout, quoteSheet } from "../src/destinations/sheets.mjs";
import { readFileSync } from "node:fs";
import { execute, trelloGet } from "../src/composio.mjs";
import { githubRepo, sh, tryConfig } from "./lib.mjs";

const results = [];
function check(label, fn) {
  let outcome;
  try {
    outcome = fn();
  } catch (error) {
    outcome = { ok: false, fix: error.message.split("\n").slice(0, 6).join("\n    ") };
  }
  const { ok, detail, fix, skip } = outcome;
  results.push({ label, ok, skip });
  const mark = skip ? "–" : ok ? "✓" : "✗";
  console.log(`${mark} ${label}${detail ? `: ${detail}` : ""}`);
  if (!ok && !skip && fix) console.log(`    → ${fix}`);
  return ok && !skip;
}
const skip = (why) => ({ skip: true, detail: why });

const nodeOk = check("Node.js 22 or newer", () => {
  const major = Number(process.versions.node.split(".")[0]);
  return { ok: major >= 22, detail: process.versions.node, fix: "Install Node.js 22 or newer from nodejs.org" };
});

const ghOk = check("GitHub CLI signed in", () => {
  const status = sh("gh", ["auth", "status"]);
  return { ok: status.ok, fix: "Run: gh auth login" };
});

const repo = ghOk ? githubRepo() : null;
check("This folder is a GitHub repository", () =>
  ghOk ? { ok: Boolean(repo), detail: repo, fix: "Create it from the template (see README), then open Claude Code in that folder" } : skip("needs GitHub CLI"),
);

const composioOk = check("Composio CLI signed in", () => {
  const who = sh("composio", ["whoami"]);
  const version = sh("composio", ["--version"]);
  return { ok: who.ok, detail: version.ok ? `version ${version.out}` : undefined, fix: "Install: curl -fsSL https://composio.dev/install | bash   then run: composio login" };
});

const { config, error } = await tryConfig();
const configOk = check("client.config.json is filled in and valid", () =>
  config ? { ok: true, detail: `${config.client}, ${config.destination.type}` } : { ok: false, fix: error?.message ?? "Run /granola-setup in Claude Code to create it" },
);

check("Granola connected through Composio", () => {
  if (!composioOk) return skip("needs Composio");
  const data = execute("GRANOLA_MCP_LIST_MEETING_FOLDERS", {});
  return { ok: Array.isArray(data.folders), detail: `${data.folders?.length ?? 0} folders`, fix: "Run: composio link granola_mcp" };
});

check("Task destination reachable", () => {
  if (!composioOk || !configOk) return skip("needs Composio and the config");
  const d = config.destination;
  if (d.type === "trello") {
    const board = trelloGet(`boards/${d.boardId}?fields=name`);
    return { ok: Boolean(board.name), detail: `Trello board "${board.name}"`, fix: "Run: composio link trello, and check boardId" };
  }
  const data = execute("GOOGLESHEETS_GET_SHEET_NAMES", { spreadsheet_id: d.spreadsheetId });
  const tabs = data.sheet_names ?? data.sheetNames ?? [];
  const fix = d.columns
    ? `Check sheetName and the column names in client.config.json against: node scripts/discover.mjs sheet ${d.spreadsheetId} "${d.sheetName}"`
    : `Run: node scripts/setup-sheet.mjs --id ${d.spreadsheetId} --tab "${d.sheetName}"`;
  if (!tabs.includes(d.sheetName)) return { ok: false, detail: `no "${d.sheetName}" tab; tabs are ${tabs.join(", ")}`, fix };
  // Row 1 only: checks every configured column is there.
  const header = findRows(execute("GOOGLESHEETS_VALUES_GET", { spreadsheet_id: d.spreadsheetId, range: `${quoteSheet(d.sheetName)}!1:1` }))?.[0] ?? [];
  try {
    layout(d, header);
    return { ok: true, detail: `Google Sheet tab "${d.sheetName}" has the columns` };
  } catch (error) {
    return { ok: false, detail: error.message, fix };
  }
});

check("GitHub secrets added", () => {
  if (!repo) return skip("needs the GitHub repository");
  const names = sh("gh", ["secret", "list", "--json", "name", "--jq", ".[].name"]).out.split("\n");
  const missing = ["ANTHROPIC_API_KEY", "COMPOSIO_USER_DATA"].filter((name) => !names.includes(name));
  return { ok: missing.length === 0, detail: missing.length ? `missing ${missing.join(", ")}` : "both set", fix: "See step 6 of the setup" };
});

check("Receiver configured for this repository", () => {
  const toml = readFileSync(new URL("../worker/wrangler.toml", import.meta.url), "utf8");
  const ok = repo && toml.includes(`GITHUB_REPO = "${repo}"`) && !toml.includes("CLIENT-granola-receiver");
  return { ok: Boolean(ok), fix: "Run: node scripts/configure-worker.mjs" };
});

check("Receiver deployed and answering", () => {
  if (!config?.receiverUrl) return { ok: false, fix: "Deploy it (step 7), then add receiverUrl to client.config.json" };
  const get = sh("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", config.receiverUrl]);
  const post = sh("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-X", "POST", "-d", "{}", config.receiverUrl]);
  const ok = get.out === "404" && post.out === "401";
  return { ok, detail: ok ? config.receiverUrl : `GET ${get.out}, unsigned POST ${post.out} (expected 404 and 401)`, fix: "Redeploy: cd worker && npx wrangler@4 deploy, and check GRANOLA_WEBHOOK_SECRET is set" };
});

check("Turned on (GO_LIVE_DATE)", () => {
  if (!repo) return skip("needs the GitHub repository");
  const value = sh("gh", ["variable", "get", "GO_LIVE_DATE"]);
  return { ok: value.ok, detail: value.ok ? `processing calls from ${value.out}` : "off", fix: "Last step, after the preview looks right" };
});

check("Latest cloud run", () => {
  if (!repo) return skip("needs the GitHub repository");
  const run = sh("gh", ["run", "list", "--workflow", "process-calls.yml", "--limit", "1", "--json", "conclusion,createdAt,event", "--jq", '.[0] | "\\(.conclusion) \\(.event) \\(.createdAt)"']);
  if (!run.ok || !run.out) return { ok: false, detail: "none yet", fix: "Runs appear after the GitHub secrets are added and a run is started" };
  return { ok: run.out.startsWith("success"), detail: run.out, fix: "Open it with: gh run view --log-failed" };
});

const failed = results.filter((r) => !r.ok && !r.skip);
console.log(failed.length ? `\nNext: ${failed[0].label}` : "\nEverything is set up.");
if (!nodeOk) process.exit(1);
