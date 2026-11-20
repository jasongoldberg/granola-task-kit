// Prepares the Google Sheet the tasks go into.
//
//   node scripts/setup-sheet.mjs --create "Acme call tasks"   new spreadsheet
//   node scripts/setup-sheet.mjs --id <spreadsheetId>         existing spreadsheet
//   add --tab <name> to use a tab other than "Tasks"
//
// Adds the tab if it's missing and writes the header row. It never overwrites
// a tab that already holds something else.

import { parseArgs } from "node:util";
import { execute } from "../src/composio.mjs";
import { findRows, HEADER, quoteSheet } from "../src/destinations/sheets.mjs";
import { tryConfig } from "./lib.mjs";

const { values: args } = parseArgs({ options: { create: { type: "string" }, id: { type: "string" }, tab: { type: "string" } } });
await tryConfig();
const tab = args.tab ?? "Tasks";

function findSpreadsheetId(value) {
  if (!value || typeof value !== "object") return null;
  for (const key of ["spreadsheetId", "spreadsheet_id", "id"]) {
    if (typeof value[key] === "string" && /^[A-Za-z0-9_-]{20,}$/.test(value[key])) return value[key];
  }
  for (const child of Object.values(value)) {
    const id = findSpreadsheetId(child);
    if (id) return id;
  }
  return null;
}

let id = args.id;
if (args.create) {
  id = findSpreadsheetId(execute("GOOGLESHEETS_CREATE_GOOGLE_SHEET1", { title: args.create }));
  if (!id) throw new Error("Google didn't return the new spreadsheet's ID");
  console.log(`Created "${args.create}" (ID ${id}). If anything below fails, rerun with --id ${id}`);
}
if (!id) {
  console.error('Use --create "Name" or --id <spreadsheetId>');
  process.exit(1);
}

const tabs = execute("GOOGLESHEETS_GET_SHEET_NAMES", { spreadsheet_id: id });
const names = tabs.sheet_names ?? tabs.sheetNames ?? [];
if (!names.includes(tab)) {
  execute("GOOGLESHEETS_ADD_SHEET", { spreadsheet_id: id, title: tab, force_unique: false });
  console.log(`Added the "${tab}" tab`);
}

const firstRow = findRows(execute("GOOGLESHEETS_VALUES_GET", { spreadsheet_id: id, range: `${quoteSheet(tab)}!A1:L1` }))?.[0] ?? [];
const matches = HEADER.every((name, i) => String(firstRow[i] ?? "").trim() === name);
if (!matches && firstRow.some((cell) => String(cell).trim())) {
  throw new Error(`The "${tab}" tab already has something in row 1. Pick an empty tab with --tab, or clear row 1 first.`);
}
if (!matches) {
  execute("GOOGLESHEETS_VALUES_UPDATE", {
    spreadsheet_id: id,
    range: `${quoteSheet(tab)}!A1:L1`,
    value_input_option: "RAW",
    values: [HEADER],
  });
  console.log("Wrote the header row");
}

console.log(`\nSpreadsheet ID: ${id}\nTab: ${tab}\nLink: https://docs.google.com/spreadsheets/d/${id}/edit`);
