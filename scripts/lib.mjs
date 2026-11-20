// Small helpers shared by the setup scripts.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { useAccounts } from "../src/composio.mjs";

export const ROOT = new URL("../", import.meta.url);
export const CONFIG_PATH = new URL("../client.config.json", import.meta.url);

// Runs a command and returns { ok, out } instead of throwing.
export function sh(command, args, { input } = {}) {
  try {
    const out = execFileSync(command, args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], cwd: ROOT });
    return { ok: true, out: out.trim() };
  } catch (error) {
    return { ok: false, out: `${error.stdout ?? ""}${error.stderr ?? ""}`.trim() || error.message };
  }
}

// Loads client.config.json if it exists and is valid, else returns null or
// the error. Also points Composio at the configured accounts.
export async function tryConfig() {
  if (!existsSync(CONFIG_PATH)) return { config: null, error: null };
  try {
    process.env.KIT_CONFIG = fileURLToPath(CONFIG_PATH);
    const { loadConfig } = await import("../src/config.mjs");
    const config = loadConfig(CONFIG_PATH);
    useAccounts(config.composioAccounts);
    return { config, error: null };
  } catch (error) {
    return { config: null, error };
  }
}

export function githubRepo() {
  const result = sh("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  return result.ok && /^[\w.-]+\/[\w.-]+$/.test(result.out) ? result.out : null;
}

export const table = (rows) => {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => String(row[i] ?? "").length)));
  return rows.map((row) => row.map((cell, i) => String(cell ?? "").padEnd(widths[i])).join("  ")).join("\n");
};
