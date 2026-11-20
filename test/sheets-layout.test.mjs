// A tab that already exists with its own columns, such as a clinic's
// Requests tab with dropdowns, checkboxes and date-formatted cells.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseConfig } from "../src/config.mjs";
import { cellRanges, dateSerial, rowCells, sheetTarget } from "../src/destinations/sheets.mjs";
import { buildUserMessage, systemPrompt } from "../src/extract.mjs";
import { addWorkingDays, buildPlan } from "../src/plan.mjs";

const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/requests.config.json", import.meta.url)));
const config = parseConfig(fixture());
const settings = config.destination;
const header = ["From", "For", "Task", "Due", "Done?", "Done on", "Notes", "Added", "Emailed (auto)"];
const meeting = { id: "m1", title: "Session", url: "https://notes.granola.ai/d/m1", meetingAt: "2026-11-20T15:00:00Z" };
const meetingDate = "2026-11-20"; // a Friday

// Rows 2-3 hold requests (row 3 is done), rows 4-6 are empty but pre-filled
// with unticked checkboxes, as in a real pre-formatted tab.
const rows = () => [
  header,
  ["Dr. Lee", "Sam", "Order lipid panel for A. Patient", "", "FALSE", "", "Older note", "Nov 18", ""],
  ["Dr. Lee", "Jo", "Book follow-up for B. Patient", "", "TRUE", "Nov 19", "", "Nov 18", "Yes"],
  ["", "", "", "", "FALSE"],
  ["", "", "", "", "FALSE"],
  ["", "", "", "", "FALSE"],
];
const target = (extra = []) => sheetTarget(settings, [...rows().slice(0, 3), ...extra, ...rows().slice(3)]);

const task = (o = {}) => ({
  kind: "commitment",
  title: "Order thyroid panel for C. Patient",
  details: "Check TSH before the next visit.",
  owner: "Sam",
  other_owner_name: null,
  due_date: null,
  group: null,
  new_group_name: null,
  duplicate_of_id: null,
  ...o,
});
const plan = (tasks, t = target()) => buildPlan({ tasks, meeting, meetingDate, target: t, config });
const cellsFor = (item, t = target()) =>
  rowCells(item, { meeting, meetingDate, today: meetingDate, settings, columns: t.columns, recorderName: "Dr. Lee" });

test("a clinic config is valid without categories", () => {
  assert.equal(settings.dates, "date");
  assert.deepEqual(settings.categories, []);
});

test("reads the tab's own columns, skips ticked rows, and finds the first empty row", () => {
  const t = target();
  assert.deepEqual(t.items.map((i) => i.row), [2]);
  assert.equal(t.nextRow, 4);
  assert.equal(t.dataRows, 6);
  assert.deepEqual(t.groups, []);
});

test("a missing column is named, with what row 1 has", () => {
  assert.throws(() => sheetTarget(settings, [["From", "Task"]]), /missing the column\(s\) For, Due, Done\?, Notes, Added\. Row 1 has: From, Task/);
});

test("a new request fills From, For, Task, Due, the checkbox, Notes and Added", () => {
  const [item] = plan([task()]).create;
  const cells = cellsFor(item);
  assert.equal(cells.get(0), "Dr. Lee");
  assert.equal(cells.get(1), "Sam");
  assert.equal(cells.get(2), "Order thyroid panel for C. Patient");
  assert.equal(cells.get(3), dateSerial("2026-11-23"), "no date said: next working day after a Friday is Monday");
  assert.equal(cells.get(4), false);
  assert.equal(cells.get(6), `Check TSH before the next visit.\n${meeting.url}`);
  assert.equal(cells.get(7), dateSerial("2026-11-20"));
  assert.ok(!cells.has(5) && !cells.has(8), "Done on and Emailed are never written");
});

test("writes skip the columns the kit doesn't own", () => {
  const [item] = plan([task()]).create;
  const ranges = cellRanges("Requests", 4, cellsFor(item));
  assert.deepEqual(ranges.map((r) => r.range), ["'Requests'!A4:E4", "'Requests'!G4:H4"]);
});

test("a date that was said wins over the default", () => {
  const [item] = plan([task({ due_date: "2026-11-20" })]).create;
  assert.equal(item.due, "2026-11-20");
});

test("someone outside the dropdown leaves For blank and is named in Notes", () => {
  const [other] = plan([task({ owner: "Other", other_owner_name: "the lab" })]).create;
  assert.equal(cellsFor(other).get(1), "");
  assert.ok(cellsFor(other).get(6).includes("(For: the lab)"));
  const [unclear] = plan([task({ owner: "Unclear" })]).create;
  assert.ok(cellsFor(unclear).get(6).includes("wasn't clear"));
});

test("ideas are dropped when the sheet only takes requests", () => {
  assert.equal(plan([task({ kind: "idea", title: "Look into a new lab" })]).create.length, 0);
});

test("a call already in Notes counts as handled, and its rows aren't repeated", () => {
  const t = target([["Dr. Lee", "Sam", "Order thyroid panel for C. Patient", "", "FALSE", "", `x\n${meeting.url}`, "", ""]]);
  assert.ok(t.allRows.some((row) => row.link.includes(meeting.url)));
  assert.equal(t.nextRow, 5);
  assert.equal(plan([task()], t).create.length, 0);
});

test("working days skip weekends", () => {
  assert.equal(addWorkingDays("2026-11-20", 0), "2026-11-20");
  assert.equal(addWorkingDays("2026-11-20", 1), "2026-11-23");
  assert.equal(addWorkingDays("2026-11-18", 3), "2026-11-23");
});

test("the prompt carries the clinic's guidance and asks for requests only", () => {
  const t = target();
  const prompt = systemPrompt(t, config);
  assert.ok(prompt.includes("Guidance from Riverside Clinic"));
  assert.ok(prompt.includes('Only "commitment" items'));
  assert.ok(prompt.includes("- group: always null."));
  const message = buildUserMessage({ meeting, note: "n", transcript: "t", target: t, config });
  assert.ok(!message.includes("you can use"));
});

test("a layout without a task column is refused", () => {
  const raw = fixture();
  delete raw.destination.columns.Task;
  assert.throws(() => parseConfig(raw), /one column must be "task"/);
});
