import { execute } from "./composio.mjs";
import { parseMeetingList } from "./filter.mjs";

const isoDate = (date) => date.toISOString().slice(0, 10);

export function listMeetings(from, to) {
  const data = execute("GRANOLA_MCP_LIST_MEETINGS", {
    time_range: "custom",
    custom_start: isoDate(from),
    custom_end: isoDate(to),
  });
  return parseMeetingList(typeof data === "string" ? data : data.data);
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
