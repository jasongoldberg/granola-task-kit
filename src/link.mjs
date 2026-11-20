// Every check that a call was already handled relies on its link. A blank link
// would match everything and silently skip the call, so refuse it instead.
export function requireLink(meeting) {
  if (!/^https:\/\/\S+$/.test(meeting.url ?? "")) {
    throw new Error("This call has no link, so it can't be checked against existing items");
  }
  return true;
}
