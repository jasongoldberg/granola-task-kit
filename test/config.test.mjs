import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_NEVER_CARD, parseConfig } from "../src/config.mjs";
import { boardTarget } from "../src/destinations/trello.mjs";
import { buildUserMessage, extractionSchema, systemPrompt } from "../src/extract.mjs";
import { callSignal, parseMeetingList } from "../src/filter.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const base = () => fixture("trello.config.json");

test("both example configs are valid and fill in defaults", () => {
  const trello = parseConfig(base());
  assert.deepEqual(trello.neverCard, DEFAULT_NEVER_CARD);
  assert.equal(trello.destination.label.name, "From call");
  const sheets = parseConfig(fixture("sheets.config.json"));
  assert.equal(sheets.destination.sheetName, "Tasks");
  assert.equal(sheets.destination.allowNewCategories, false);
});

test("explains every problem in plain words", () => {
  const raw = base();
  raw.recorder = "Nobody";
  raw.timezone = "London";
  raw.people.push({ key: "Other", fullName: "X" });
  raw.calls = {};
  raw.destination.boardId = "abc";
  assert.throws(
    () => parseConfig(raw),
    (error) =>
      /recorder: must be the key/.test(error.message) &&
      /timezone: must be a time zone/.test(error.message) &&
      /"other" can't be a person's key/.test(error.message) &&
      /at least one title word/.test(error.message) &&
      /24-character ID/.test(error.message),
  );
});

test("a sheet needs at least one category", () => {
  const raw = fixture("sheets.config.json");
  raw.destination.categories = [];
  assert.throws(() => parseConfig(raw), /categories/);
});

const meeting = (title, extra = "", folders = "") => `<meeting id="abc" title="${title}" meeting_at="2026-11-05T17:00:00.000+00:00" url="https://notes.granola.ai/d/abc">
  <known_participants>
  Sam Rivera (note creator) (sam@samconsulting.com)${extra}
  </known_participants>${folders}
</meeting>`;
const one = (text) => parseMeetingList(text)[0];
const calls = parseConfig(base()).calls;

test("calls match on a whole title word, an attendee domain or a folder", () => {
  assert.equal(callSignal(one(meeting("Acme weekly")), calls), "title");
  assert.equal(callSignal(one(meeting("alexy &lt;&gt; Sam")), calls), "title");
  assert.equal(callSignal(one(meeting("Quick sync", ", Alex (alex@acme.com)")), calls), "attendee");
  assert.equal(callSignal(one(meeting("Catch-up", "", '<folders><folder id="folder-acme" /></folders>')), calls), "folder");
});

test("near-miss words, other calls and ignore words don't match", () => {
  for (const title of ["Acmeology review", "Alexander coaching", "Therapy", "Acme personal check-in"]) {
    assert.equal(callSignal(one(meeting(title)), calls), null, title);
  }
  assert.equal(callSignal(one(meeting("Sync", ", someone (x@notacme.com)")), calls), null);
});

test("the prompt names the client, people, recorder and never-card topics", () => {
  const config = parseConfig(base());
  const target = boardTarget(config.destination, [{ id: "l1", name: "Misc" }], []);
  const prompt = systemPrompt(target, config);
  assert.ok(prompt.includes("Acme, a skincare brand"));
  assert.ok(prompt.includes("Sam is Sam Rivera, also called SR: leads marketing."));
  assert.ok(prompt.includes(`"Microphone" is usually Sam Rivera's side`));
  assert.ok(prompt.includes("pay, compensation, bonuses or equity"));
  assert.ok(prompt.includes('"Sam", "Alex", "Priya"'));
  assert.ok(!prompt.includes("Riverside") && !prompt.includes("Guidance from"), "nothing from another config, and no guidance unless set");
});

test("the sheet prompt talks about rows and fixed categories", () => {
  const config = parseConfig(fixture("sheets.config.json"));
  const target = { noun: "row", groupNoun: "category", surface: "task sheet", groups: ["Marketing"], allowNew: false };
  const prompt = systemPrompt(target, config);
  assert.ok(prompt.includes("rows for its task sheet"));
  assert.ok(prompt.includes("always one from the list given"));
});

test("owners are limited to the configured people plus Other and Unclear", () => {
  const schema = extractionSchema(parseConfig(base()));
  const item = { kind: "idea", title: "t", details: "d", other_owner_name: null, due_date: null, group: null, new_group_name: null, duplicate_of_id: null };
  assert.ok(schema.safeParse({ tasks: [{ ...item, owner: "Priya" }] }).success);
  assert.ok(schema.safeParse({ tasks: [{ ...item, owner: "Unclear" }] }).success);
  assert.ok(!schema.safeParse({ tasks: [{ ...item, owner: "Nobody" }] }).success);
});

test("a retry lists what this call already made, separately from open items", () => {
  const config = parseConfig(base());
  const url = "https://notes.granola.ai/d/m1";
  const target = boardTarget(config.destination, [{ id: "l1", name: "✍🏻 Misc" }], [
    { id: "c1", name: "Older card", idList: "l1", desc: "" },
    { id: "c2", name: "Made earlier", idList: "l1", desc: `From ${url}` },
  ]);
  const message = buildUserMessage({ meeting: { title: "W", url, meetingAt: "2026-11-05T17:00:00Z" }, note: "n", transcript: "t", target, config });
  const [open, made] = message.split("Cards already made from this call");
  assert.ok(open.includes("c1 | ✍🏻 Misc | Older card"));
  assert.ok(!open.includes("Made earlier"));
  assert.ok(made.includes("- Made earlier"));
});

test("builds the call link from the ID when Granola leaves it out", () => {
  const m = one('<meeting id="1ab8" title="Acme weekly" meeting_at="2026-11-19T17:00:00+00:00" organizer="x@y.com"></meeting>');
  assert.equal(m.url, "https://notes.granola.ai/d/1ab8");
});

test("reads the next page cursor, and none on the last page", async () => {
  const { parsePagination } = await import("../src/filter.mjs");
  const more = `<pagination has_more="true" total_count="27" completion_status="more_available" next_cursor="fa8d-41" />\n<meetings_data>`;
  assert.deepEqual(parsePagination(more), { cursor: "fa8d-41", status: "more_available" });
  assert.equal(parsePagination(`<pagination has_more="false" completion_status="complete" />`).cursor, null);
  assert.equal(parsePagination("<meetings_data></meetings_data>").cursor, null);
});

test("a call handled under an old ID isn't read again after Granola changes IDs", async () => {
  const { handled } = await import("../src/ledger.mjs");
  const state = { processed: { "a1b2c3d4-old-style-id": { at: "x", meetingAt: "2026-11-09T17:00:00+00:00" } } };
  assert.ok(handled(state, { id: "not_newstyleid", meetingAt: "2026-11-09T17:00:00.000Z" }));
  assert.ok(!handled(state, { id: "not_other", meetingAt: "2026-12-07T17:00:00+00:00" }));
  assert.ok(handled({ processed: { a: { at: "x" } } }, { id: "a", meetingAt: "2026-12-07T17:00:00Z" }));
});

test("short not_ IDs parse, and their link is built", () => {
  const m = one('<meeting id="not_x1y2z3exampleid" title="Acme weekly" meeting_at="2026-11-09T17:00:00+00:00"></meeting>');
  assert.equal(m.id, "not_x1y2z3exampleid");
  assert.equal(m.url, "https://notes.granola.ai/d/not_x1y2z3exampleid");
});
