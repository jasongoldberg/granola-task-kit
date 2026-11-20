// Fills in worker/wrangler.toml from client.config.json and this repo's
// GitHub address, so the receiver starts this repo's job.

import { readFileSync, writeFileSync } from "node:fs";
import { githubRepo, tryConfig } from "./lib.mjs";

const { config, error } = await tryConfig();
if (!config) throw error ?? new Error("Write client.config.json first.");
const repo = githubRepo();
if (!repo) throw new Error("This folder isn't a GitHub repository yet, or gh isn't signed in.");

const slug = config.client.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "client";
const name = `${slug}-granola-receiver`;
const path = new URL("../worker/wrangler.toml", import.meta.url);
const toml = readFileSync(path, "utf8")
  .replace(/^name = ".*"$/m, `name = "${name}"`)
  .replace(/^GITHUB_REPO = ".*"$/m, `GITHUB_REPO = "${repo}"`);
writeFileSync(path, toml);
console.log(`Receiver name: ${name}\nStarts the job in: ${repo}`);
