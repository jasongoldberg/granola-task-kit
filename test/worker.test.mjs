import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { afterEach, test } from "node:test";
import worker, { isGenuine } from "../worker/index.mjs";

const rawSecret = Buffer.from("test-signing-key-not-a-real-secret");
const secret = `whsec_${rawSecret.toString("base64")}`;
const now = 1_800_000_000;

const sign = (id, timestamp, body, key = rawSecret) =>
  `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;

const headers = (body, { id = "evt_1", timestamp = now, signature } = {}) =>
  new Headers({
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signature ?? sign(id, timestamp, body),
  });

test("accepts a correctly signed message", async () => {
  const body = '{"event_type":"note.generated"}';
  assert.equal(await isGenuine(headers(body), body, secret, now), true);
});

test("accepts when one of several signatures matches", async () => {
  const body = "{}";
  const signature = `v1,d3Jvbmc= ${sign("evt_1", now, body)}`;
  assert.equal(await isGenuine(headers(body, { signature }), body, secret, now), true);
});

test("rejects a tampered body", async () => {
  assert.equal(await isGenuine(headers('{"a":1}'), '{"a":2}', secret, now), false);
});

test("rejects the wrong key", async () => {
  const body = "{}";
  const signature = sign("evt_1", now, body, Buffer.from("other"));
  assert.equal(await isGenuine(headers(body, { signature }), body, secret, now), false);
});

test("rejects an old message", async () => {
  const body = "{}";
  assert.equal(await isGenuine(headers(body), body, secret, now + 301), false);
});

test("rejects missing headers", async () => {
  assert.equal(await isGenuine(new Headers(), "{}", secret, now), false);
});

const env = { GRANOLA_WEBHOOK_SECRET: secret, GITHUB_TOKEN: "t", GITHUB_REPO: "o/r" };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function delivery(body) {
  const timestamp = Math.floor(Date.now() / 1000);
  return new Request("https://x.workers.dev/", {
    method: "POST",
    headers: headers(body, { timestamp }),
    body,
  });
}

test("a new note starts the job", async () => {
  let called;
  globalThis.fetch = async (url, init) => {
    called = { url, body: JSON.parse(init.body) };
    return new Response(null, { status: 204 });
  };
  const response = await worker.fetch(delivery('{"event_type":"note.generated"}'), env);
  assert.equal(response.status, 200);
  assert.match(called.url, /repos\/o\/r\/actions\/workflows\/process-calls\.yml\/dispatches/);
  assert.deepEqual(called.body, { ref: "main", inputs: { reason: "note.generated" } });
});

test("a summary edit doesn't start the job", async () => {
  globalThis.fetch = async () => assert.fail("should not call GitHub");
  const response = await worker.fetch(delivery('{"event_type":"note.edited"}'), env);
  assert.equal(response.status, 200);
});

test("a GitHub failure returns 502 so Granola retries", async () => {
  globalThis.fetch = async () => new Response("no", { status: 500 });
  const response = await worker.fetch(delivery('{"event_type":"note.generated"}'), env);
  assert.equal(response.status, 502);
});

test("a bad signature is refused without starting the job", async () => {
  globalThis.fetch = async () => assert.fail("should not call GitHub");
  const request = new Request("https://x.workers.dev/", { method: "POST", body: "{}" });
  assert.equal((await worker.fetch(request, env)).status, 401);
});

test("anything but POST is refused", async () => {
  const response = await worker.fetch(new Request("https://x.workers.dev/"), env);
  assert.equal(response.status, 404);
});
