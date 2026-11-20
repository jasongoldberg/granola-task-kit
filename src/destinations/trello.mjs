import { requireLink } from "../link.mjs";
import { createdId, execute, trelloGet } from "../composio.mjs";

const lower = (text) => text.toLowerCase();
const matches = (name, part) => lower(name).includes(lower(part));

// 17:00 UTC falls on the same calendar day in London and across the US.
export const dueTimestamp = (date) => (date ? `${date}T17:00:00.000Z` : null);

export function cardDescription(card, meeting) {
  const lines = [card.details];
  if (!card.person) lines.push(card.ownerLabel ? `**Owner:** ${card.ownerLabel}` : "**Owner:** not clear from the call");
  lines.push(`---\nFrom [${meeting.title}](${meeting.url})`);
  return lines.join("\n\n");
}

// Builds the planning target from a board's lists and open cards.
export function boardTarget(settings, lists, cards) {
  const blocked = (name) => settings.statusLists.some((part) => matches(name, part));
  const usable = lists.filter((list) => !blocked(list.name));
  const ideas = usable.find((list) => matches(list.name, settings.ideasList));
  const fallback = usable.find((list) => matches(list.name, settings.fallbackList));
  const listName = Object.fromEntries(lists.map((list) => [list.id, list.name]));
  return {
    noun: "card",
    groupNoun: "list",
    surface: "project board",
    groups: usable.map((list) => list.name),
    ideasGroup: ideas?.name ?? null,
    fallbackGroup: fallback?.name ?? usable.find((list) => list !== ideas)?.name ?? null,
    blocked,
    allowNew: settings.allowNewLists,
    items: cards.map((card) => ({ id: card.id, name: card.name, group: listName[card.idList] ?? "?", source: card.desc ?? "" })),
  };
}

export function trelloDestination(settings) {
  let lists = [];
  let labels = [];

  const readLists = () => trelloGet(`boards/${settings.boardId}/lists?fields=name,pos`);

  function ensureLabel() {
    const existing = labels.find((label) => label.name === settings.label.name);
    if (existing) return existing.id;
    const data = execute("TRELLO_ADD_LABELS", { ...settings.label, idBoard: settings.boardId });
    const id = createdId(data);
    labels.push({ id, name: settings.label.name });
    return id;
  }

  // New lists go just before the ideas list, after the working lists.
  function createList(name) {
    const ideas = lists.find((list) => matches(list.name, settings.ideasList));
    const before = lists.filter((list) => ideas && list.pos < ideas.pos).at(-1);
    const pos = ideas && before ? (before.pos + ideas.pos) / 2 : "bottom";
    execute("TRELLO_ADD_LISTS", { name, idBoard: settings.boardId, pos: String(pos) });
    // Read the board back rather than relying on the shape of the tool's reply.
    lists = readLists();
    if (!lists.some((list) => list.name === name)) throw new Error("The new Trello list was not found on the board");
  }

  return {
    read() {
      lists = readLists();
      labels = trelloGet(`boards/${settings.boardId}/labels?limit=100`);
      const cards = trelloGet(`boards/${settings.boardId}/cards?fields=name,idList,desc`);
      return boardTarget(settings, lists, cards);
    },

    hasCall: (target, meeting) => requireLink(meeting) && target.items.some((item) => item.source.includes(meeting.url)),

    apply(plan, meeting) {
      const labelId = ensureLabel();
      for (const name of plan.newGroups) createList(name);
      const listId = (name) => lists.find((list) => list.name === name).id;

      for (const card of plan.create) {
        execute("TRELLO_ADD_CARDS", {
          name: card.name,
          desc: cardDescription(card, meeting),
          idList: listId(card.group),
          idLabels: labelId,
          pos: "bottom",
          ...(card.due ? { due: dueTimestamp(card.due) } : {}),
          ...(card.person?.trelloMemberId ? { idMembers: card.person.trelloMemberId } : {}),
        });
      }
      for (const { itemId, text } of plan.updates) {
        execute("TRELLO_ADD_CARDS_ACTIONS_COMMENTS_BY_ID_CARD", { idCard: itemId, text });
      }
    },
  };
}
