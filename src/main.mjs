import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { useAccounts } from "./composio.mjs";
import { config } from "./config.mjs";
import { openDestination } from "./destinations/index.mjs";
import { extractTasks } from "./extract.mjs";
import { callSignal } from "./filter.mjs";
import { getNote, getTranscript, listMeetings } from "./granola.mjs";
import { handled } from "./ledger.mjs";
import { buildPlan } from "./plan.mjs";

const STATE_FILE = new URL("../state/processed.json", import.meta.url);
const DAY_MS = 86_400_000;

const { values: args } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    meeting: { type: "string" },
    "tasks-file": { type: "string" }, // Offline testing: skips the Claude call.
  },
});
const dryRun = args["dry-run"];
// With privateLogs on, runs in GitHub never print task text or call titles.
const hideDetails = config.privateLogs && Boolean(process.env.GITHUB_ACTIONS);
const onlyMeeting = args.meeting?.trim() || null;
const goLive = process.env.GO_LIVE_DATE?.trim() || null;

const localDate = (iso) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: config.timezone, dateStyle: "short" }).format(new Date(iso));
useAccounts(config.composioAccounts);
const today = localDate(new Date().toISOString());
const destination = openDestination({ today });

function report(markdown) {
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

function previewPlan(meeting, plan, target) {
  const cell = (text) => String(text ?? "").replace(/\s+/g, " ").replace(/\|/g, "/");
  const group = target.groupNoun[0].toUpperCase() + target.groupNoun.slice(1);
  const row = (item) =>
    `| ${cell(item.name)} | ${cell(item.group)} | ${cell(item.ownerLabel ?? "Not clear")} | ${item.due ?? "None"} | ${item.kind} | ${cell(item.details)} |`;
  report(
    [
      `### ${meeting.title} (${localDate(meeting.meetingAt)})`,
      "",
      `| Task | ${group} | Owner | Due | Kind | Details |`,
      "|---|---|---|---|---|---|",
      ...plan.create.map(row),
      "",
      `New ${target.groupNoun}s: ${plan.newGroups.join(", ") || "none"}`,
      "",
      ...plan.updates.map((u) => `- Update on existing ${target.noun} "${u.itemName}": ${u.details}`),
      "",
    ].join("\n"),
  );
}

function record(state, meeting, entry) {
  if (dryRun) return;
  state.processed[meeting.id] = { at: new Date().toISOString(), meetingAt: meeting.meetingAt, ...entry };
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

async function processMeeting(meeting, state) {
  // A run started for one call by hand may add to its items, for example after
  // a partial failure. Automatic runs never touch a call that already has items.
  const target = destination.read();
  if (!onlyMeeting && destination.hasCall(target, meeting)) {
    record(state, meeting, { skipped: "items already exist for this call" });
    return "skipped: items for this call already exist";
  }

  const note = getNote(meeting.id);
  if (!note) return "notes not ready";

  const transcript = getTranscript(meeting.id);
  const ageHours = (Date.now() - new Date(meeting.meetingAt).getTime()) / 3_600_000;
  if (transcript.status === "pending" && ageHours < config.transcriptWaitHours) return "transcript not ready";

  const tasks = args["tasks-file"]
    ? JSON.parse(readFileSync(args["tasks-file"], "utf8")).tasks
    : await extractTasks({ meeting, note, transcript: transcript.text, target });

  const meetingDate = localDate(meeting.meetingAt);
  const plan = buildPlan({ tasks, meeting, meetingDate, target });

  if (dryRun) {
    console.log(`Transcript: ${transcript.status}, ${transcript.text.length} characters`);
    if (hideDetails) {
      report(`Preview hidden: privateLogs is on, so task text stays out of GitHub's logs. Run the preview on your own computer instead: npm start -- --dry-run --meeting ${meeting.id}`);
      return `previewed ${plan.create.length} new, ${plan.updates.length} updates`;
    }
    previewPlan(meeting, plan, target);
    return `previewed ${plan.create.length} new, ${plan.updates.length} updates`;
  }

  destination.apply(plan, meeting, meetingDate, target);
  record(state, meeting, { created: plan.create.length, updates: plan.updates.length });
  return `created ${plan.create.length}, updated ${plan.updates.length}`;
}

async function main() {
  if (!goLive && !onlyMeeting) {
    console.log("Not live yet: set the GO_LIVE_DATE repository variable to turn this on.");
    return;
  }

  const state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  const now = new Date();
  const meetings = listMeetings(new Date(now.getTime() - config.lookbackDays * DAY_MS), now);

  const queue = onlyMeeting
    ? meetings.filter((m) => m.id === onlyMeeting)
    : meetings
        .filter((m) => callSignal(m, config.calls) && !handled(state, m))
        .filter((m) => localDate(m.meetingAt) >= goLive)
        .sort((a, b) => a.meetingAt.localeCompare(b.meetingAt));

  if (onlyMeeting && queue.length === 0) throw new Error(`Meeting ${onlyMeeting} not found in the last ${config.lookbackDays} days`);
  console.log(`${meetings.length} recent notes, ${queue.length} to process`);

  let failures = 0;
  for (const meeting of queue) {
    try {
      console.log(`${meeting.id}: ${await processMeeting(meeting, state)}`);
    } catch (error) {
      failures += 1;
      console.error(`${meeting.id}: failed: ${error.message}`);
    }
  }
  if (failures) throw new Error(`${failures} of ${queue.length} calls failed`);
}

await main();
