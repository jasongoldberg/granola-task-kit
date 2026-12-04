const unescapeXml = (text) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");

const attr = (tag, name) => {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match ? unescapeXml(match[1]) : "";
};

// Turns Granola's meeting listing into plain objects. Metadata only: the
// listing holds no note text, so nothing private is read at this stage.
export function parseMeetingList(text) {
  const blocks = text.match(/<meeting id="[\s\S]*?<\/meeting>/g) ?? [];
  return blocks.map((block) => {
    const openTag = block.slice(0, block.indexOf(">") + 1);
    const participants = block.match(/<known_participants[\s\S]*?<\/known_participants>/)?.[0] ?? "";
    const id = attr(openTag, "id");
    return {
      id,
      title: attr(openTag, "title").trim(),
      meetingAt: attr(openTag, "meeting_at"),
      // Granola stopped listing the link in November 2026, so build it from the ID.
      url: attr(openTag, "url") || (id ? `https://notes.granola.ai/d/${id}` : ""),
      participants: unescapeXml(participants).toLowerCase(),
      folderIds: [...block.matchAll(/<folder id="([^"]+)"/g)].map((m) => m[1]),
    };
  });
}

// Reads the <pagination> tag at the top of a meeting listing. No cursor means
// this was the last page.
export function parsePagination(text) {
  const tag = text.match(/<pagination\b[^>]*>/)?.[0] ?? "";
  return {
    cursor: attr(tag, "next_cursor") || null,
    status: attr(tag, "completion_status"),
  };
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Whole words only, so "Acme" doesn't match "Acmeology".
const wordPattern = (words) =>
  words.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${words.map(escapeRegex).join("|")})(?![\\p{L}\\p{N}])`, "iu") : null;

// Any one signal is enough. Returns which signal matched, or null.
export function callSignal(meeting, calls) {
  const ignore = wordPattern(calls.ignoreTitleWords);
  if (ignore?.test(meeting.title)) return null;

  if (wordPattern(calls.titleWords)?.test(meeting.title)) return "title";
  const domains = calls.attendeeDomains.map((d) => `@${d.replace(/^@/, "").toLowerCase()}`);
  if (domains.some((domain) => meeting.participants.includes(domain))) return "attendee";
  if (meeting.folderIds.some((id) => calls.folderIds.includes(id))) return "folder";
  if (calls.everyCall) return "every call";
  return null;
}
