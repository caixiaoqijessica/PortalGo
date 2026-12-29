// The browser's calls to the account routes (fetch is stubbed): chunking, merged answers, and
// failures as values (never exceptions), including "your session is gone".
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, afterEach } = require("node:test");
const out = require("../helpers/paths").OUT;

const client = require(path.join(out, "lib/accounts/client.js"));
const { MAX_CLAIM_IDS } = require(path.join(out, "lib/accounts/limits.js"));

global.window = new EventTarget(); // the client tells the page which lists were saved
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ids = (n, prefix = "id") => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

test("claimLists sends at most 50 ids per request, de-duplicated, and merges the answers", async () => {
  const sent = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body.ids);
    return json({ saved: body.ids.filter((i) => i.startsWith("ok")), alreadySaved: [], rejectedFull: [], notFound: body.ids.filter((i) => !i.startsWith("ok")) });
  };
  const all = [...ids(60, "ok"), ...ids(45, "gone"), "ok-0", "ok-1"]; // 107 given, 105 unique
  const r = await client.claimLists(all);
  assert.equal(r.ok, true);
  assert.deepEqual(sent.map((s) => s.length), [MAX_CLAIM_IDS, MAX_CLAIM_IDS, 5]);
  assert.equal(r.result.saved.length, 60);
  assert.equal(r.result.notFound.length, 45);
});

test("a day plan made before the list was saved goes to the account with it", async () => {
  const plan = { options: { days: 1, pace: "normal", startDate: null }, days: [["a"]], notes: [null], updatedAt: "2026-12-01T00:00:00.000Z" };
  const localStorage = Object.getOwnPropertyDescriptor(global, "localStorage");
  Object.defineProperty(global, "localStorage", {
    configurable: true, value: { getItem: (k) => (k === "portalgo:plan:one" ? JSON.stringify(plan) : null) },
  });
  const puts = []; const events = [];
  const onSaved = (e) => events.push(e.detail);
  window.addEventListener(client.LIST_SAVED_EVENT, onSaved);
  global.fetch = async (url, init) => {
    if (init.method === "PUT") { puts.push([url, JSON.parse(init.body)]); return json({ plan: null }); }
    return json({ saved: ["one", "two"], alreadySaved: [], rejectedFull: [], notFound: [] });
  };
  try {
    await client.claimLists(["one", "two"]);
  } finally {
    window.removeEventListener(client.LIST_SAVED_EVENT, onSaved);
    if (localStorage) Object.defineProperty(global, "localStorage", localStorage); else delete global.localStorage;
  }
  assert.deepEqual(puts.map(([url]) => url), ["/api/account/lists/one/plan"]);
  assert.deepEqual(puts[0][1].days, [["a"]]);
  assert.ok(puts[0][1].updatedAt > plan.updatedAt, "dated now, so it wins over a plan copied from a link");
  assert.deepEqual(events, ["one", "two"]);
});

test("claimLists with nothing to claim makes no request", async () => {
  global.fetch = async () => { throw new Error("should not be called"); };
  const r = await client.claimLists([]);
  assert.deepEqual(r, { ok: true, result: { saved: [], alreadySaved: [], rejectedFull: [], notFound: [] } });
});

test("claimLists stops at the first failure and reports it", async () => {
  let calls = 0;
  global.fetch = async () => { calls++; return calls === 1 ? json({ saved: [], alreadySaved: [], rejectedFull: [], notFound: [] }) : json({ error: "Please sign in." }, 401); };
  const r = await client.claimLists(ids(120));
  assert.equal(r.ok, false);
  assert.equal(r.unauthenticated, true);
  assert.equal(calls, 2, "did not keep going after the session ended");
});

test("a lost session is flagged so the page can sign out of the UI; other failures are not", async () => {
  global.fetch = async () => json({ error: "Please sign in.", code: "NOT_SIGNED_IN" }, 401);
  assert.deepEqual(await client.fetchMyLists(), { ok: false, status: 401, message: "Please sign in.", unauthenticated: true });
  global.fetch = async () => json({ error: "We couldn't load your lists right now." }, 503);
  const r = await client.fetchMyLists();
  assert.equal(r.unauthenticated, false);
  assert.equal(r.status, 503);
  global.fetch = async () => new Response("<html>", { status: 502 });
  assert.match((await client.fetchMyLists()).message, /Something went wrong/);
});

test("network failures become a readable value, never an exception", async () => {
  global.fetch = async () => { throw new TypeError("fetch failed"); };
  for (const call of [() => client.fetchMyLists(), () => client.claimLists(["a"]), () => client.removeList("a"), () => client.deleteAccount("DELETE")]) {
    const r = await call();
    assert.equal(r.ok, false);
    assert.equal(r.status, 0);
    assert.match(r.message, /couldn't reach PortalGo/);
  }
});

test("removeList and deleteAccount use DELETE with the right target and body", async () => {
  const calls = [];
  global.fetch = async (url, init) => { calls.push([url, init.method, init.body]); return json({ ok: true }); };
  assert.equal((await client.removeList("a/b c")).ok, true);
  assert.equal((await client.deleteAccount("DELETE")).ok, true);
  assert.deepEqual(calls[0].slice(0, 2), ["/api/account/lists/a%2Fb%20c", "DELETE"], "the id is encoded, so it cannot change the path");
  assert.deepEqual(calls[1], ["/api/account", "DELETE", JSON.stringify({ confirm: "DELETE" })]);
});

test("saveProfile sends a PATCH and returns the field's code on a refusal", async () => {
  const sent = [];
  global.fetch = async (url, init) => {
    sent.push([url, init.method, JSON.parse(init.body)]);
    return json({ handle: "sam", bio: null, public: true, displayName: "Sam", path: "/u/sam" });
  };
  const ok = await client.saveProfile({ handle: "sam", public: true });
  assert.deepEqual(sent, [["/api/account/profile", "PATCH", { handle: "sam", public: true }]]);
  assert.deepEqual(ok, { ok: true, profile: { handle: "sam", bio: null, public: true, displayName: "Sam", path: "/u/sam" } });

  global.fetch = async () => json({ error: "That handle is taken.", code: "HANDLE_TAKEN" }, 409);
  assert.deepEqual(await client.saveProfile({ handle: "sam" }), {
    ok: false, status: 409, message: "That handle is taken.", unauthenticated: false, code: "HANDLE_TAKEN",
  });
  global.fetch = async () => { throw new TypeError("offline"); };
  const offline = await client.saveProfile({ bio: null });
  assert.equal(offline.ok, false);
  assert.equal(offline.status, 0);
});

test("setListOnProfile sends a PUT to the list's profile route", async () => {
  let seen;
  global.fetch = async (url, init) => {
    seen = [url, init.method, JSON.parse(init.body)];
    return json({ onProfile: true, shareId: "s".repeat(22), path: `/s/${"s".repeat(22)}` });
  };
  const r = await client.setListOnProfile("a b", true);
  assert.deepEqual(seen, ["/api/account/lists/a%20b/profile", "PUT", { onProfile: true }]);
  assert.deepEqual(r, { ok: true, onProfile: true, shareId: "s".repeat(22) });
});
