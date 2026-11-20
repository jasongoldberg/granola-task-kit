import { requireLink } from "../link.mjs";
import { execute } from "../composio.mjs";

// What the kit can put in a column. A column takes one of these, a list of
// them (joined on separate lines in the one cell), or { "value": ... } for a
// fixed value such as false for a checkbox.
export const FIELDS = {
  task: "the task, starting with a verb",
  details: "one or two sentences of context",
  owner: "who does it: a person's full name, someone else's name, or Not clear",
  person: "who does it, only if they're one of the people in the config (for dropdowns); otherwise blank, with the name added to details",
  from: "the recorder's full name (who asked)",
  due: "due date",
  category: "category",
  type: "Commitment or Idea",
  call: "call title",
  callDate: "call date",
  added: "date the row was added",
  link: "link to the call's Granola notes",
  updates: "dated notes added when the same task comes up again",
};

// The layout scripts/setup-sheet.mjs creates in a new tab.
export const DEFAULT_COLUMNS = {
  Task: "task",
  Details: "details",
  Owner: "owner",
  Due: "due",
  Category: "category",
  Type: "type",
  Status: { value: "To do" },
  Call: "call",
  "Call date": "callDate",
  Added: "added",
  Updates: "updates",
  "Call link": "link",
};
export const HEADER = Object.keys(DEFAULT_COLUMNS);

export const quoteSheet = (name) => `'${name.replace(/'/g, "''")}'`;

export const columnLetter = (index) => {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
};

// Google Sheets counts days from 30 December 1899. A number in a date-formatted
// cell shows in the sheet's own format, such as "Mon, Nov 23".
export const dateSerial = (iso) => (Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;

const fieldsOf = (spec) => (Array.isArray(spec) ? spec : typeof spec === "string" ? [spec] : []);

// The column layout in use, matched against the tab's real header row.
export function layout(settings, header) {
  const columns = settings.columns ?? DEFAULT_COLUMNS;
  const names = header.map((cell) => String(cell ?? "").trim().toLowerCase());
  const missing = [];
  const mapped = Object.entries(columns).map(([name, spec]) => {
    const index = names.indexOf(name.trim().toLowerCase());
    if (index < 0) missing.push(name);
    return { name, spec, index, fields: fieldsOf(spec) };
  });
  const doneName = settings.doneColumn ?? (settings.columns ? null : "Status");
  if (doneName && !names.includes(doneName.trim().toLowerCase()) && !missing.includes(doneName)) missing.push(doneName);
  if (missing.length) {
    const has = header.filter((cell) => String(cell ?? "").trim()).join(", ") || "nothing";
    const fix = settings.columns ? "Check the column names in client.config.json." : "Run: node scripts/setup-sheet.mjs";
    throw new Error(`The "${settings.sheetName}" tab is missing the column(s) ${missing.join(", ")}. Row 1 has: ${has}. ${fix}`);
  }
  const withField = (field) => mapped.filter((column) => column.fields.includes(field));
  const taskColumn = withField("task")[0];
  if (!taskColumn) throw new Error("One column must hold the task");
  return {
    mapped,
    task: taskColumn,
    linkColumns: withField("link"),
    updates: withField("updates")[0] ?? withField("details")[0] ?? null,
    category: withField("category")[0] ?? null,
    done: doneName ? { name: doneName, index: names.indexOf(doneName.trim().toLowerCase()) } : null,
    usesIdeasColumn: withField("type").length > 0 || withField("category").length > 0,
    personOnly: withField("person").length > 0 && withField("owner").length === 0,
  };
}

// Composio returns the cell values in slightly different places by tool
// version, so this finds the first array of rows wherever it is.
export function findRows(data) {
  if (Array.isArray(data) && data.every(Array.isArray)) return data;
  if (!data || typeof data !== "object") return null;
  if (Array.isArray(data.values)) return data.values;
  for (const child of Object.values(data)) {
    const rows = findRows(child);
    if (rows) return rows;
  }
  return null;
}

// Builds the planning target from the tab's rows (header included).
export function sheetTarget(settings, rows) {
  const columns = layout(settings, rows[0] ?? []);
  const done = new Set(settings.doneStatuses.map((s) => s.toLowerCase()));
  const text = (row, column) => (column && column.index >= 0 ? String(row[column.index] ?? "").trim() : "");

  const all = [];
  let lastTaskRow = 1;
  rows.slice(1).forEach((row, i) => {
    const name = text(row, columns.task);
    if (!name) return;
    lastTaskRow = i + 2;
    const link = columns.linkColumns.map((column) => text(row, column)).join("\n");
    const updates = text(row, columns.updates);
    all.push({
      id: `row${i + 2}`,
      row: i + 2,
      name,
      group: text(row, columns.category),
      status: text(row, columns.done),
      link,
      updates,
      source: `${link}\n${updates}`,
    });
  });

  const blockedWords = new Set([...done, "in progress", "to do", "todo"]);
  return {
    noun: "row",
    groupNoun: "category",
    surface: "task sheet",
    groups: columns.category ? [...settings.categories] : [],
    ideasGroup: columns.category ? settings.ideasCategory : null,
    fallbackGroup: columns.category ? settings.fallbackCategory : null,
    blocked: (name) => blockedWords.has(name.trim().toLowerCase()),
    allowNew: columns.category ? settings.allowNewCategories : false,
    includeIdeas: settings.includeIdeas,
    items: all.filter((item) => !done.has(item.status.toLowerCase())),
    allRows: all,
    columns,
    // New rows go straight after the last task, so pre-formatted empty rows
    // (with checkboxes or dropdowns already in them) get used.
    nextRow: lastTaskRow + 1,
    dataRows: rows.length,
  };
}

// The cell values for one new row, keyed by column index.
export function rowCells(item, { meeting, meetingDate, today, settings, columns, recorderName }) {
  const date = (iso) => (!iso ? "" : settings.dates === "date" ? dateSerial(iso) : iso);
  let details = item.details;
  if (columns.personOnly && !item.person) {
    details += item.ownerLabel ? ` (For: ${item.ownerLabel})` : " (Who does this wasn't clear from the call.)";
  }
  const values = {
    task: item.name,
    details,
    owner: item.ownerLabel ?? "Not clear",
    person: item.person?.fullName ?? "",
    from: recorderName,
    due: date(item.due),
    category: item.group ?? "",
    type: item.kind === "idea" ? "Idea" : "Commitment",
    call: meeting.title,
    callDate: date(meetingDate),
    added: date(today),
    link: meeting.url,
    updates: "",
  };
  const cells = new Map();
  for (const column of columns.mapped) {
    if (column.spec && typeof column.spec === "object" && !Array.isArray(column.spec)) {
      cells.set(column.index, column.spec.value);
      continue;
    }
    const parts = column.fields.map((field) => values[field]);
    cells.set(column.index, parts.length === 1 ? parts[0] : parts.filter((part) => part !== "").join("\n"));
  }
  return cells;
}

// The default layout as a plain row, in header order. Used by the tests.
export function sheetRow(item, meeting, meetingDate, today, settings = { dates: "text" }) {
  const columns = layout({ ...settings, sheetName: "Tasks" }, HEADER);
  const cells = rowCells(item, { meeting, meetingDate, today, settings, columns, recorderName: "" });
  return HEADER.map((_, i) => cells.get(i));
}

// Splits a row's cells into runs of neighbouring columns, so columns the kit
// doesn't own (formulas, "Emailed" flags) are never written to.
export function cellRanges(sheetName, rowNumber, cells) {
  const indexes = [...cells.keys()].sort((a, b) => a - b);
  const ranges = [];
  for (const index of indexes) {
    const last = ranges.at(-1);
    if (last && last.end === index - 1) {
      last.end = index;
      last.values.push(cells.get(index));
    } else {
      ranges.push({ start: index, end: index, values: [cells.get(index)] });
    }
  }
  return ranges.map((run) => ({
    range: `${quoteSheet(sheetName)}!${columnLetter(run.start)}${rowNumber}:${columnLetter(run.end)}${rowNumber}`,
    values: [run.values],
  }));
}

export function sheetsDestination(settings, { today, recorderName }) {
  const tab = quoteSheet(settings.sheetName);

  return {
    read() {
      const data = execute("GOOGLESHEETS_VALUES_GET", { spreadsheet_id: settings.spreadsheetId, range: tab });
      return sheetTarget(settings, findRows(data) ?? []);
    },

    hasCall: (target, meeting) => requireLink(meeting) && target.allRows.some((row) => row.link.includes(meeting.url)),

    apply(plan, meeting, meetingDate, target) {
      const { columns } = target;
      const context = { meeting, meetingDate, today, settings, columns, recorderName };
      const data = [];
      const overflow = [];
      plan.create.forEach((item, i) => {
        const rowNumber = target.nextRow + i;
        const cells = rowCells(item, context);
        // Rows that already exist are filled in place. Past the end of the
        // data, rows are appended instead.
        if (rowNumber <= target.dataRows) data.push(...cellRanges(settings.sheetName, rowNumber, cells));
        else overflow.push(cells);
      });
      for (const update of plan.updates) {
        if (!columns.updates) break;
        const line = `${meetingDate}, ${meeting.title}: ${update.details} (${meeting.url})`;
        const previous = update.item.updates;
        data.push({
          range: `${tab}!${columnLetter(columns.updates.index)}${update.item.row}`,
          values: [[previous ? `${previous}\n${line}` : line]],
        });
      }

      // RAW stores text exactly, so call content can never run as a formula.
      if (data.length) {
        execute("GOOGLESHEETS_UPDATE_VALUES_BATCH", { spreadsheet_id: settings.spreadsheetId, valueInputOption: "RAW", data });
      }
      if (overflow.length) {
        const width = Math.max(...columns.mapped.map((column) => column.index)) + 1;
        execute("GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND", {
          spreadsheetId: settings.spreadsheetId,
          range: `${tab}!A1:${columnLetter(width - 1)}`,
          valueInputOption: "RAW",
          insertDataOption: "INSERT_ROWS",
          majorDimension: "ROWS",
          values: overflow.map((cells) => Array.from({ length: width }, (_, i) => cells.get(i) ?? "")),
        });
      }
    },
  };
}
