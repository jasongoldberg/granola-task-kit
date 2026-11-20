// Turns what Claude extracted into exact changes. The rules are enforced here
// in code, so a bad extraction can't break them. It works the same for a
// Trello board (groups are lists) and a Google Sheet (groups are categories).
//
// A target, built by a destination's read(), looks like:
//   { groups, ideasGroup, fallbackGroup, blocked(name), allowNew,
//     items: [{ id, name, group, source }] }
// items are the open cards or rows; source is text that links them to calls.

import { config as defaultConfig } from "./config.mjs";
import { requireLink } from "./link.mjs";

// Ignores case, punctuation and "4." style numbering.
export const normalize = (text) =>
  text
    .toLowerCase()
    .replace(/^\s*\d+[.)]\s*/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function validDue(value, meetingDate) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return value >= meetingDate ? value : null;
}

// Counts forward over Monday to Friday. 0 days is the date itself.
export function addWorkingDays(iso, days) {
  const date = new Date(`${iso}T12:00:00Z`);
  for (let left = days; left > 0; ) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) left -= 1;
  }
  return date.toISOString().slice(0, 10);
}

function chooseGroup(task, target, newGroups, maxNew) {
  if (task.kind === "idea" && target.ideasGroup) return target.ideasGroup;

  const named = target.groups.find((name) => name === task.group);
  if (named) return named;

  const wanted = task.new_group_name?.trim() || task.group?.trim();
  if (wanted && !target.blocked(wanted)) {
    const same = (name) => normalize(name) === normalize(wanted);
    const existing = target.groups.find(same);
    if (existing) return existing;
    const planned = newGroups.find(same);
    if (planned) return planned;
    if (target.allowNew && task.new_group_name && newGroups.length < maxNew) {
      newGroups.push(wanted);
      return wanted;
    }
  }
  return target.fallbackGroup ?? target.groups[0];
}

function owner(task, people) {
  const person = people.find((p) => p.key === task.owner) ?? null;
  if (person) return { person, ownerLabel: person.fullName };
  if (task.owner === "Other" && task.other_owner_name?.trim()) {
    return { person: null, ownerLabel: task.other_owner_name.trim() };
  }
  return { person: null, ownerLabel: null };
}

export function buildPlan({ tasks, meeting, meetingDate, target, config = defaultConfig }) {
  requireLink(meeting);
  if (tasks.length > config.maxTasksPerCall) {
    throw new Error(`Extraction returned ${tasks.length} tasks, above the limit of ${config.maxTasksPerCall}`);
  }

  const byId = new Map(target.items.map((item) => [item.id, item]));
  const byTitle = new Map(target.items.map((item) => [normalize(item.name), item]));
  const seen = new Set();
  const newGroups = [];
  const create = [];
  const updates = [];

  for (const task of tasks) {
    if (task.kind === "idea" && target.includeIdeas === false) continue;
    const name = task.title.trim();
    const key = normalize(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const existing = byId.get(task.duplicate_of_id) ?? byTitle.get(key);
    if (existing) {
      // A rerun of the same call must not add the same update or item again.
      if (existing.source?.includes(meeting.url)) continue;
      updates.push({
        itemId: existing.id,
        itemName: existing.name,
        item: existing,
        details: task.details.trim(),
        text: `Came up again in [${meeting.title}](${meeting.url}): ${task.details.trim()}`,
      });
      continue;
    }

    const idea = task.kind === "idea";
    let due = idea ? null : validDue(task.due_date, meetingDate);
    if (!idea && !due && config.defaultDueWorkingDays !== undefined) due = addWorkingDays(meetingDate, config.defaultDueWorkingDays);
    create.push({
      name,
      details: task.details.trim(),
      group: chooseGroup(task, target, newGroups, config.maxNewGroupsPerCall),
      ...owner(task, config.people),
      due,
      kind: task.kind,
    });
  }

  return { create, updates, newGroups };
}
