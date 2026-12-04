// The ledger, state/processed.json, records every call already handled.
//
// A call counts as handled if its ID is in the ledger, or if a call with the
// same start time is. Granola changed every note's ID format once (from long
// IDs to not_… IDs, December 2026), and matching on the start time stops a
// change like that from making old calls look new.
export function handled(state, meeting) {
  if (state.processed[meeting.id]) return true;
  const start = Date.parse(meeting.meetingAt);
  return Object.values(state.processed).some((entry) => entry.meetingAt && Date.parse(entry.meetingAt) === start);
}
