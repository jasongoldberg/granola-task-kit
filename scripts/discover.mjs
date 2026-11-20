// Looks up the IDs the setup needs. Reads only; changes nothing.
//
//   node scripts/discover.mjs folders            Granola folders
//   node scripts/discover.mjs boards             Trello boards you can see
//   node scripts/discover.mjs board <boardId>    A board's lists and members
//   node scripts/discover.mjs sheet <sheetId>    A spreadsheet's tabs
//   node scripts/discover.mjs sheet <sheetId> <tab>   A tab's column names (row 1 only)
//   node scripts/discover.mjs calls [days]       Recent calls, and which would count
//
// "calls" shows titles, dates and attendee domains only, never note text.

import { execute, trelloGet } from "../src/composio.mjs";
import { columnLetter, findRows, quoteSheet } from "../src/destinations/sheets.mjs";
import { callSignal } from "../src/filter.mjs";
import { listMeetings } from "../src/granola.mjs";
import { table, tryConfig } from "./lib.mjs";

const [what, arg, extra] = process.argv.slice(2);
const { config } = await tryConfig();

function folders() {
  const data = execute("GRANOLA_MCP_LIST_MEETING_FOLDERS", {});
  const list = data.folders ?? data.data?.folders ?? [];
  console.log(table([["Folder ID", "Name", "Notes"], ...list.map((f) => [f.id, f.title, f.note_count])]));
}

function boards() {
  const list = trelloGet("members/me/boards?fields=name,closed&filter=open");
  console.log(table([["Board ID", "Name"], ...list.map((b) => [b.id, b.name])]));
}

function board(id) {
  if (!/^[a-zA-Z0-9]{8,24}$/.test(id ?? "")) throw new Error("Give the board ID: node scripts/discover.mjs board <boardId>");
  const info = trelloGet(`boards/${id}?fields=name`);
  const lists = trelloGet(`boards/${id}/lists?fields=name`);
  const members = trelloGet(`boards/${id}/members?fields=fullName,username,initials`);
  console.log(`Board: ${info.name} (ID ${info.id})\n`);
  console.log(table([["List", "List ID"], ...lists.map((l) => [l.name, l.id])]));
  console.log("");
  console.log(table([["Member", "Username", "Initials", "Member ID"], ...members.map((m) => [m.fullName, m.username, m.initials, m.id])]));
}

function sheet(id, tab) {
  if (!id) throw new Error("Give the spreadsheet ID: node scripts/discover.mjs sheet <spreadsheetId>");
  const data = execute("GOOGLESHEETS_GET_SHEET_NAMES", { spreadsheet_id: id });
  console.log(`Tabs: ${(data.sheet_names ?? data.sheetNames ?? []).join(", ") || JSON.stringify(data)}`);
  if (!tab) return;
  // Row 1 only, so no row content (which may be private) is shown.
  const header = findRows(execute("GOOGLESHEETS_VALUES_GET", { spreadsheet_id: id, range: `${quoteSheet(tab)}!1:1` }))?.[0] ?? [];
  console.log(`\nColumns in "${tab}":`);
  console.log(table([["Column", "Name"], ...header.map((name, i) => [columnLetter(i), name])]));
}

function calls(days = 30) {
  const now = new Date();
  const meetings = listMeetings(new Date(now.getTime() - Number(days) * 86_400_000), now);
  const domains = (m) => [...new Set(m.participants.match(/@[a-z0-9.-]+/g) ?? [])].join(" ");
  const rows = meetings
    .sort((a, b) => b.meetingAt.localeCompare(a.meetingAt))
    .map((m) => [m.meetingAt.slice(0, 10), m.title.slice(0, 50), config ? callSignal(m, config.calls) ?? "-" : "", domains(m), m.id]);
  console.log(table([["Date", "Title", config ? "Counts because" : "", "Attendee domains", "Meeting ID"], ...rows]));
  if (config) {
    const matched = rows.filter((row) => row[2] !== "-").length;
    console.log(`\n${matched} of ${rows.length} calls in the last ${days} days would count.`);
  }
}

const commands = { folders, boards, board, sheet, calls };
if (!commands[what]) {
  console.log("Use one of: folders, boards, board <id>, sheet <id>, calls [days]");
  process.exit(1);
}
try {
  commands[what](arg, extra);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
