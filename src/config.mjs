// Loads and checks client.config.json. Everything specific to one client lives
// in that file, so the code is the same for every client.

import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

export const DEFAULT_NEVER_CARD = [
  "pay, compensation, bonuses or equity",
  "payroll",
  "hiring, firing or someone's role changing",
  "a person's performance",
];

const RESERVED_OWNERS = new Set(["other", "unclear"]);

const Person = z.object({
  // Short name Claude uses to assign tasks, such as "Sam".
  key: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,29}$/, "use one short word, letters and numbers only"),
  fullName: z.string().min(1),
  role: z.string().optional(),
  aliases: z.array(z.string()).default([]),
  // Trello only. Leave out for anyone who isn't on the board.
  trelloMemberId: z.string().regex(/^[a-f0-9]{24}$/i, "must be a 24-character Trello member ID").optional(),
});

const Calls = z
  .object({
    // A call counts if any one of these matches.
    titleWords: z.array(z.string().min(1)).default([]),
    attendeeDomains: z.array(z.string().min(1)).default([]),
    folderIds: z.array(z.string().min(1)).default([]),
    // Skips a call whose title has one of these words, even if something else matched.
    ignoreTitleWords: z.array(z.string().min(1)).default([]),
    // Set to true only when every call this Granola account records should count.
    everyCall: z.boolean().default(false),
  })
  .refine((c) => c.everyCall || c.titleWords.length + c.attendeeDomains.length + c.folderIds.length > 0, {
    message: "give at least one title word, attendee domain or folder (or set everyCall to true)",
  });

const Trello = z.object({
  type: z.literal("trello"),
  boardId: z.string().regex(/^[a-f0-9]{24}$/i, "must be the board's 24-character ID"),
  // Matched as parts of list names, ignoring case, so emoji and renames are safe.
  statusLists: z.array(z.string()).default(["in progress", "waiting for review", "review", "complete", "done"]),
  ideasList: z.string().default("future ideas"),
  fallbackList: z.string().default("misc"),
  allowNewLists: z.boolean().default(true),
  label: z.object({ name: z.string(), color: z.string() }).default({ name: "From call", color: "sky" }),
});

// What the kit can put in a sheet column. See FIELDS in src/destinations/sheets.mjs.
export const SHEET_FIELDS = ["task", "details", "owner", "person", "from", "due", "category", "type", "call", "callDate", "added", "link", "updates"];
const Field = z.enum(SHEET_FIELDS);
const Column = z.union([
  Field,
  z.array(Field).min(1),
  z.object({ value: z.union([z.string(), z.number(), z.boolean()]) }),
]);

const Sheets = z.object({
  type: z.literal("sheets"),
  spreadsheetId: z.string().regex(/^[A-Za-z0-9_-]{20,}$/, "must be the ID from the sheet's URL"),
  sheetName: z.string().min(1).default("Tasks"),
  // Only for a tab that already exists with its own columns: maps each column
  // name in row 1 to what goes in it. Leave out to use the kit's own layout.
  columns: z.record(z.string().min(1), Column).optional(),
  // The column that says a row is finished (a status or a checkbox).
  doneColumn: z.string().optional(),
  // "date" writes real dates, so date-formatted columns show them their own
  // way. "text" writes 2026-11-23.
  dates: z.enum(["text", "date"]).default("text"),
  includeIdeas: z.boolean().default(true),
  categories: z.array(z.string().min(1)).default([]),
  ideasCategory: z.string().default("Future Ideas"),
  fallbackCategory: z.string().default("Other"),
  allowNewCategories: z.boolean().default(false),
  // Rows with one of these statuses count as finished.
  doneStatuses: z.array(z.string()).default(["done", "complete", "completed", "cancelled", "canceled", "true", "yes"]),
});

const ConfigSchema = z
  .object({
    client: z.string().min(1),
    // One line Claude reads first, such as "Acme, a B2B software company".
    about: z.string().min(1),
    timezone: z.string().refine(
      (zone) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      },
      { message: "must be a time zone such as Europe/London or America/New_York" },
    ),
    // Key of the person whose Granola account records the calls.
    recorder: z.string(),
    people: z.array(Person).min(1),
    calls: Calls,
    destination: z.discriminatedUnion("type", [Trello, Sheets]),
    neverCard: z.array(z.string().min(1)).default(DEFAULT_NEVER_CARD),
    // Extra guidance for Claude in this client's own words, such as how the
    // recorder hands out work or what a good task looks like.
    instructions: z.string().optional(),
    // When a task has no deadline: due this many working days (Mon to Fri)
    // after the call. 0 is the day of the call. Leave out for no date.
    defaultDueWorkingDays: z.number().int().min(0).max(30).optional(),
    // Keeps task text out of GitHub's run logs, for sensitive calls such as
    // patient sessions. Previews then only work on your own computer.
    privateLogs: z.boolean().default(false),
    // Composio account aliases, only needed when one Composio login holds
    // several accounts for the same app, such as two clients' Trello.
    composioAccounts: z
      .object({ granola: z.string().optional(), trello: z.string().optional(), googlesheets: z.string().optional() })
      .default({}),
    // The Cloudflare receiver's address, filled in during setup. Only used by
    // scripts/doctor.mjs to check that it's up.
    receiverUrl: z.string().url().optional(),
    model: z.string().default("claude-opus-5-5"),
    lookbackDays: z.number().int().min(1).max(90).default(45),
    transcriptWaitHours: z.number().min(0).max(48).default(6),
    maxTasksPerCall: z.number().int().min(1).max(100).default(40),
    maxNewGroupsPerCall: z.number().int().min(0).max(10).default(2),
  })
  .superRefine((config, ctx) => {
    const keys = config.people.map((p) => p.key.toLowerCase());
    if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", path: ["people"], message: "two people share a key" });
    for (const key of keys) {
      if (RESERVED_OWNERS.has(key)) ctx.addIssue({ code: "custom", path: ["people"], message: `"${key}" can't be a person's key` });
    }
    if (!config.people.some((p) => p.key === config.recorder)) {
      ctx.addIssue({ code: "custom", path: ["recorder"], message: "must be the key of one of the people" });
    }
    const d = config.destination;
    if (d.type === "sheets") {
      const fields = d.columns ? Object.values(d.columns).flatMap((spec) => (typeof spec === "string" ? [spec] : Array.isArray(spec) ? spec : [])) : ["task", "category", "link"];
      if (!fields.includes("task")) ctx.addIssue({ code: "custom", path: ["destination", "columns"], message: 'one column must be "task"' });
      // The call link is how a rerun knows a call is already in the sheet.
      if (!fields.includes("link")) {
        ctx.addIssue({ code: "custom", path: ["destination", "columns"], message: 'one column must include "link", such as "Notes": ["details", "link"]' });
      }
      if (fields.includes("category") && d.categories.length === 0) {
        ctx.addIssue({ code: "custom", path: ["destination", "categories"], message: "list at least one category" });
      }
    }
  });

export function parseConfig(raw) {
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `- ${issue.path.join(".") || "config"}: ${issue.message}`);
    throw new Error(`client.config.json has problems:\n${problems.join("\n")}`);
  }
  return result.data;
}

export function loadConfig(path = process.env.KIT_CONFIG ?? new URL("../client.config.json", import.meta.url)) {
  if (!existsSync(path)) throw new Error("No client.config.json yet. Run /granola-setup in Claude Code first.");
  return parseConfig(JSON.parse(readFileSync(path, "utf8")));
}

export const config = loadConfig();
