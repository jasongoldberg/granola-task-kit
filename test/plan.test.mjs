import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { config, parseConfig } from "../src/config.mjs";
import { sheetRow, sheetTarget, HEADER, findRows } from "../src/destinations/sheets.mjs";
import { boardTarget, cardDescription, dueTimestamp } from "../src/destinations/trello.mjs";
import { buildPlan } from "../src/plan.mjs";

const lists = [
  { id: "l1", name: "💰 Ads & Acquisition", pos: 0.5 },
  { id: "l2", name: "📧 E-Mail Marketing", pos: 1 },
  { id: "l3", name: "✍🏻 Misc", pos: 1.25 },
  { id: "l4", name: "🔮 Future Ideas", pos: 1.5 },
  { id: "l5", name: "🔧 In progress", pos: 2 },
  { id: "l6", name: "👀 Waiting for Review", pos: 3 },
  { id: "l7", name: "✅ Complete", pos: 4 },
];
const board = (extraCards = []) =>
  boardTarget(config.destination, lists, [
    { id: "c1", name: "Restart regular email campaigns", idList: "l2", desc: "" },
    ...extraCards,
  ]);

const meeting = { title: "Weekly", url: "https://notes.granola.ai/d/m1" };
const meetingDate = "2026-11-05";

const task = (overrides = {}) => ({
  kind: "commitment",
  title: "Draft reintroduction email",
  details: "Frame the silence as good news.",
  owner: "Sam",
  other_owner_name: null,
  due_date: null,
  group: "📧 E-Mail Marketing",
  new_group_name: null,
  duplicate_of_id: null,
  ...overrides,
});

const plan = (tasks, target = board()) => buildPlan({ tasks, meeting, meetingDate, target });

// Trello

test("creates a card with owner, list and date", () => {
  const [card] = plan([task({ due_date: "2026-11-09" })]).create;
  assert.equal(card.group, "📧 E-Mail Marketing");
  assert.equal(card.person.trelloMemberId, "5f0c1a2b3c4d5e6f7a8b9c0d");
  assert.equal(card.due, "2026-11-09");
  assert.ok(cardDescription(card, meeting).includes("https://notes.granola.ai/d/m1"));
});

test("ideas always go to the ideas list with no date", () => {
  const [card] = plan([task({ kind: "idea", due_date: "2026-11-09" })]).create;
  assert.equal(card.group, "🔮 Future Ideas");
  assert.equal(card.due, null);
});

test("never places a card in a status list", () => {
  for (const group of ["🔧 In progress", "👀 Waiting for Review", "✅ Complete"]) {
    assert.equal(plan([task({ group })]).create[0].group, "✍🏻 Misc", group);
  }
});

test("won't create a new list that is really a status list", () => {
  const result = plan([task({ group: null, new_group_name: "In Progress" })]);
  assert.deepEqual(result.newGroups, []);
  assert.equal(result.create[0].group, "✍🏻 Misc");
});

test("creates a new list once and shares it between cards", () => {
  const result = plan([
    task({ title: "A", group: null, new_group_name: "🧪 Product & Tech" }),
    task({ title: "B", group: null, new_group_name: "🧪 product & tech" }),
  ]);
  assert.deepEqual(result.newGroups, ["🧪 Product & Tech"]);
  assert.deepEqual(result.create.map((c) => c.group), ["🧪 Product & Tech", "🧪 Product & Tech"]);
});

test("reuses an existing list instead of making a near-copy", () => {
  const result = plan([task({ group: null, new_group_name: "Misc" })]);
  assert.deepEqual(result.newGroups, []);
  assert.equal(result.create[0].group, "✍🏻 Misc");
});

test("caps new lists per call and sends the rest to the fallback list", () => {
  const result = plan(["A", "B", "C"].map((n) => task({ title: n, group: null, new_group_name: `List ${n}` })));
  assert.equal(result.newGroups.length, 2);
  assert.equal(result.create[2].group, "✍🏻 Misc");
});

test("a person in the config but not on the board stays unassigned, named on the card", () => {
  const [card] = plan([task({ owner: "Priya" })]).create;
  assert.equal(card.person.trelloMemberId, undefined);
  assert.equal(card.ownerLabel, "Priya Shah");
});

test("someone not in the config stays unassigned, with their name on the card", () => {
  const [card] = plan([task({ owner: "Other", other_owner_name: "Austin" })]).create;
  assert.equal(card.person, null);
  assert.ok(cardDescription(card, meeting).includes("**Owner:** Austin"));
});

test("an unclear owner stays unassigned and says so", () => {
  const [card] = plan([task({ owner: "Unclear" })]).create;
  assert.equal(card.person, null);
  assert.ok(cardDescription(card, meeting).includes("not clear from the call"));
});

test("drops impossible, badly formatted or past dates", () => {
  for (const due_date of ["2026-11-31", "next Monday", "2026-11-01"]) {
    assert.equal(plan([task({ due_date })]).create[0].due, null, due_date);
  }
});

test("a duplicate becomes an update on the existing card", () => {
  const result = plan([task({ title: "Restart emails", duplicate_of_id: "c1" })]);
  assert.equal(result.create.length, 0);
  assert.equal(result.updates[0].itemId, "c1");
});

test("an exact title match is a duplicate even if Claude missed it, numbering aside", () => {
  const target = boardTarget(config.destination, lists, [{ id: "c9", name: "4. Restart regular email campaigns", idList: "l2", desc: "" }]);
  const result = plan([task({ title: "restart regular email campaigns!" })], target);
  assert.equal(result.create.length, 0);
  assert.equal(result.updates.length, 1);
});

test("ignores a duplicate ID that isn't open", () => {
  assert.equal(plan([task({ duplicate_of_id: "fake" })]).create.length, 1);
});

test("rerunning a call doesn't repeat cards it already made", () => {
  const target = board([{ id: "c2", name: "Draft reintroduction email", idList: "l2", desc: `From ${meeting.url}` }]);
  const result = plan([task()], target);
  assert.equal(result.create.length, 0);
  assert.equal(result.updates.length, 0);
});

test("the same task twice in one call makes one card", () => {
  assert.equal(plan([task(), task({ title: "Draft Reintroduction Email." })]).create.length, 1);
});

test("too many tasks fails loudly", () => {
  const many = Array.from({ length: 41 }, (_, i) => task({ title: `Task ${i}` }));
  assert.throws(() => plan(many), /above the limit/);
});

test("due timestamp is omitted when there is no date", () => {
  assert.equal(dueTimestamp(null), null);
  assert.equal(dueTimestamp("2026-11-09"), "2026-11-09T17:00:00.000Z");
});

// Google Sheets

const sheetsConfig = parseConfig(JSON.parse(readFileSync(new URL("./fixtures/sheets.config.json", import.meta.url))));
const rows = (...extra) => [
  HEADER,
  ["Launch spring email", "x", "Sam Rivera", "", "Marketing", "Commitment", "To do", "Old call", "2026-10-01", "2026-10-01", "", "https://notes.granola.ai/d/old"],
  ["Fix checkout bug", "x", "Alex Chen", "", "Product", "Commitment", "Done", "Old call", "2026-10-01", "2026-10-01", "", "https://notes.granola.ai/d/old"],
  ...extra,
];
const sheet = (...extra) => sheetTarget(sheetsConfig.destination, rows(...extra));
const sheetPlan = (tasks, target = sheet()) => buildPlan({ tasks, meeting, meetingDate, target, config: sheetsConfig });
const sheetTask = (o = {}) => task({ owner: "Alex", group: "Marketing", ...o });

test("sheet: open rows exclude finished ones, and rows know their sheet row", () => {
  const target = sheet();
  assert.deepEqual(target.items.map((i) => [i.id, i.row, i.name]), [["row2", 2, "Launch spring email"]]);
});

test("sheet: refuses a tab without the expected header", () => {
  assert.throws(() => sheetTarget(sheetsConfig.destination, [["Name", "Notes"]]), /missing the column/);
  assert.throws(() => sheetTarget(sheetsConfig.destination, []), /missing the column/);
});

test("sheet: a new row has every column in order, with the call link last", () => {
  const [item] = sheetPlan([sheetTask({ due_date: "2026-11-09" })]).create;
  const row = sheetRow(item, meeting, meetingDate, "2026-11-06");
  assert.equal(row.length, HEADER.length);
  assert.deepEqual(row, ["Draft reintroduction email", "Frame the silence as good news.", "Alex Chen", "2026-11-09", "Marketing", "Commitment", "To do", "Weekly", "2026-11-05", "2026-11-06", "", meeting.url]);
});

test("sheet: ideas go to the ideas category even though it isn't in the list", () => {
  const [item] = sheetPlan([sheetTask({ kind: "idea" })]).create;
  assert.equal(item.group, "Future Ideas");
  assert.equal(sheetRow(item, meeting, meetingDate, "x")[5], "Idea");
});

test("sheet: an unknown category falls back, and no new categories are made by default", () => {
  const result = sheetPlan([sheetTask({ group: null, new_group_name: "Finance" }), sheetTask({ title: "B", group: "marketing" })]);
  assert.deepEqual(result.newGroups, []);
  assert.deepEqual(result.create.map((i) => i.group), ["Other", "Marketing"]);
});

test("sheet: a status name can never become a category", () => {
  assert.equal(sheetPlan([sheetTask({ group: "Done" })]).create[0].group, "Other");
});

test("sheet: a duplicate of an open row becomes an update on that row", () => {
  const result = sheetPlan([sheetTask({ title: "Launch the spring email", duplicate_of_id: "row2" })]);
  assert.equal(result.create.length, 0);
  assert.equal(result.updates[0].item.row, 2);
});

test("sheet: a finished row is not treated as a duplicate", () => {
  assert.equal(sheetPlan([sheetTask({ title: "Fix checkout bug" })]).create.length, 1);
});

test("sheet: unclear owners say so in the Owner column", () => {
  const [item] = sheetPlan([sheetTask({ owner: "Unclear" })]).create;
  assert.equal(sheetRow(item, meeting, meetingDate, "x")[2], "Not clear");
});

test("sheet: finds rows wherever Composio puts them", () => {
  const values = [["a"], ["b"]];
  assert.deepEqual(findRows({ values }), values);
  assert.deepEqual(findRows({ data: { valueRanges: [{ values }] } }), values);
  assert.equal(findRows({ nothing: true }), null);
});

test("a call with no link is refused, never treated as already handled", () => {
  assert.throws(() => buildPlan({ tasks: [task()], meeting: { title: "W", url: "" }, meetingDate, target: board() }), /no link/);
});

test("rate-limit replies are recognised for retrying, other errors are not", async () => {
  const source = readFileSync(new URL("../src/composio.mjs", import.meta.url), "utf8");
  const pattern = new RegExp(source.match(/const RATE_LIMITED = \/(.+)\/i;/)[1], "i");
  assert.ok(pattern.test("Quota exceeded for quota metric 'Read requests'"));
  assert.ok(pattern.test("HTTP 429 Too Many Requests"));
  assert.ok(!pattern.test("Invalid board ID"));
});
