import { config } from "../config.mjs";
import { sheetsDestination } from "./sheets.mjs";
import { trelloDestination } from "./trello.mjs";

export function openDestination({ today }) {
  const settings = config.destination;
  const recorderName = config.people.find((person) => person.key === config.recorder).fullName;
  return settings.type === "trello" ? trelloDestination(settings) : sheetsDestination(settings, { today, recorderName });
}
