import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const MAX_OUTPUT = 64 * 1024 * 1024;

// The toolkit each tool belongs to, so the right connected account is used.
const toolkitOf = (slug) =>
  slug.startsWith("GRANOLA") ? "granola" : slug.startsWith("GOOGLESHEETS") ? "googlesheets" : "trello";

// Set from client.config.json's composioAccounts. Only needed when one
// Composio login holds several accounts for the same app.
let accounts = {};
export function useAccounts(aliases = {}) {
  accounts = aliases;
}

const accountArgs = (toolkit) => (accounts[toolkit] ? ["--account", accounts[toolkit]] : []);

function run(args, input) {
  return execFileSync("composio", args, {
    input,
    encoding: "utf8",
    maxBuffer: MAX_OUTPUT,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

// Composio's shared Google and Trello apps have per-minute limits that every
// Composio user shares, so a "quota exceeded" reply usually clears in a minute.
const RATE_LIMITED = /quota exceeded|rate limit|too many requests|\b429\b/i;
const RETRY_WAITS_SECONDS = [20, 40, 60];
const sleep = (seconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);

// Runs a Composio tool and returns its data, waiting and retrying when the app
// is briefly rate limited.
export function execute(slug, data = {}, options = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return executeOnce(slug, data, options);
    } catch (error) {
      const wait = RETRY_WAITS_SECONDS[attempt];
      if (!wait || !RATE_LIMITED.test(error.message)) throw error;
      console.error(`${slug} was rate limited; trying again in ${wait} seconds`);
      sleep(wait);
    }
  }
}

// Large results come back as a file path, so this reads the file when needed.
// The tool's arguments go in on stdin, so errors can quote Composio's reason
// without exposing note content.
function executeOnce(slug, data, { skipParamCheck = false } = {}) {
  const args = ["execute", slug, "-d", "-", ...accountArgs(toolkitOf(slug))];
  if (skipParamCheck) args.push("--skip-tool-params-check");

  let result;
  try {
    result = JSON.parse(run(args, JSON.stringify(data)));
  } catch (error) {
    const reason = `${error.stderr ?? ""} ${error.stdout ?? ""}`.replace(/\s+/g, " ").trim();
    throw new Error(`Composio call ${slug} failed to run: ${reason.slice(0, 300) || error.message}`);
  }
  if (result.storedInFile) {
    result = JSON.parse(readFileSync(result.outputFilePath, "utf8"));
  }
  if (!result.successful) {
    const reason = String(result.error ?? result.data?.message ?? "no reason given").slice(0, 300);
    throw new Error(`Composio call ${slug} was rejected: ${reason}`);
  }
  return result.data;
}

// Read-only Trello request through the connected account.
export function trelloGet(path) {
  const output = run(
    ["proxy", `https://api.trello.com/1/${path}`, "--toolkit", "trello", "--method", "GET", ...accountArgs("trello")],
    "",
  );
  return JSON.parse(output);
}

const TRELLO_ID = /^[a-f0-9]{24}$/i;

// Trello tools return the new object in different places, so this searches for
// a real Trello ID rather than trusting any one shape.
export function createdId(data) {
  const id = findId(data);
  if (!id) throw new Error("Trello did not return an ID for the new item");
  return id;
}

function findId(value) {
  if (!value || typeof value !== "object") return null;
  if (TRELLO_ID.test(value.id ?? "")) return value.id;
  for (const child of Object.values(value)) {
    const id = findId(child);
    if (id) return id;
  }
  return null;
}
