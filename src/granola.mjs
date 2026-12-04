import { execute } from "./composio.mjs";
import { parseMeetingList, parsePagination } from "./filter.mjs";

const isoDate = (date) => date.toISOString().slice(0, 10);
const MAX_PAGES = 20;

// Granola replaced custom_start/custom_end with from_date/to_date in November
// 2026 and now returns results in pages, so this follows next_cursor until the
// whole range is read.
export function listMeetings(from, to) {
  const filters = { from_date: isoDate(from), to_date: isoDate(to), limit: 100 };
  const meetings = [];
  const seen = new Set();
  let cursor;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = execute("GRANOLA_MCP_LIST_MEETINGS", cursor ? { ...filters, cursor } : filters);
    const text = typeof data === "string" ? data : (data.data ?? JSON.stringify(data));
    for (const meeting of parseMeetingList(text)) {
      if (!seen.has(meeting.id)) {
        seen.add(meeting.id);
        meetings.push(meeting);
      }
    }

    const next = parsePagination(text);
    if (next.status === "incomplete") {
      throw new Error("Granola could not list the whole date range; lower lookbackDays in client.config.json");
    }
    if (!next.cursor) return meetings;
    cursor = next.cursor;
  }
  throw new Error(`Granola meeting list ran past ${MAX_PAGES} pages`);
}

// Returns the note text, or null if Granola hasn't written the summary yet.
export function getNote(meetingId) {
  const data = execute("GRANOLA_MCP_GET_MEETINGS", { meeting_ids: [meetingId] });
  const text = typeof data === "string" ? data : data.data;
  const start = text.indexOf("<meetings_data");
  const note = start >= 0 ? text.slice(start) : text;
  return /<summary>\s*\S/.test(note) ? note : null;
}

// Fetches the whole transcript, page by page. Composio's tool schema only
// lists meeting_id, but Granola honours offset, which is why the parameter
// check is skipped. Without paging a long call loses most of its transcript.
export function getTranscript(meetingId) {
  let text = "";
  let offset = 0;

  for (;;) {
    let page = execute(
      "GRANOLA_MCP_GET_MEETING_TRANSCRIPT",
      { meeting_id: meetingId, offset },
      { skipParamCheck: true },
    );
    if (typeof page?.data === "string") page = JSON.parse(page.data);

    if (page.transcript == null) {
      const reason = JSON.stringify(page.transcript_unavailable ?? "");
      const pending = /transcript_pending|not_happened_yet/.test(reason);
      return { status: pending ? "pending" : "none", text: "" };
    }

    text += page.transcript;
    if (!page.truncated) {
      if (page.total_chars && text.length < page.total_chars * 0.98) {
        throw new Error(`Transcript incomplete: got ${text.length} of ${page.total_chars} characters`);
      }
      return { status: "ok", text };
    }
    if (!(page.next_offset > offset)) throw new Error("Transcript paging stopped advancing");
    offset = page.next_offset;
  }
}
