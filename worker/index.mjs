// Receives Granola's webhook, checks it's genuine, and starts the GitHub job.
// It never reads note content: Granola only sends an event type and a note ID.

const MAX_AGE_SECONDS = 300;
const IGNORED_EVENTS = new Set(["note.edited"]);

const base64ToBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const bytesToBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

// Standard Webhooks signature check, against the raw body.
export async function isGenuine(headers, body, secret, nowSeconds = Date.now() / 1000) {
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  if (!id || !timestamp || !signatures) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_AGE_SECONDS) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    base64ToBytes(secret.replace(/^whsec_/, "")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  const expected = `v1,${bytesToBase64(signed)}`;
  return signatures.split(" ").some((signature) => safeEqual(signature, expected));
}

async function startJob(env, reason) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/process-calls.yml/dispatches`;
  return fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "granola-task-receiver",
    },
    body: JSON.stringify({ ref: env.GITHUB_BRANCH || "main", inputs: { reason } }),
  });
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("Not found", { status: 404 });

    const body = await request.text();
    if (!(await isGenuine(request.headers, body, env.GRANOLA_WEBHOOK_SECRET))) {
      return new Response("Invalid signature", { status: 401 });
    }

    let eventType = "unknown";
    try {
      eventType = String(JSON.parse(body).event_type ?? "unknown");
    } catch {
      return new Response("Invalid body", { status: 400 });
    }
    if (IGNORED_EVENTS.has(eventType)) return new Response("Ignored");

    // A 5xx makes Granola retry, so a GitHub outage doesn't lose the call.
    const response = await startJob(env, eventType.slice(0, 60));
    if (!response.ok) {
      console.error(`GitHub dispatch failed: ${response.status}`);
      return new Response("Could not start job", { status: 502 });
    }
    return new Response("OK");
  },
};
