// Runs the REAL /api/generate route (compiled from the repo) against an in-memory fake Firestore
// and a network that fails the test if anything touches it. A link that is not on a supported
// video site must be turned away before ANY work: no outbound request, no quota used, no run.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, before, after } = require("node:test");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { createFakeSupabase } = require("../helpers/fake-supabase");
const { installMocks } = require("../helpers/mocks");

const db = new FakeDb();
const supabase = createFakeSupabase();
const afterTasks = [];
installMocks({ db, supabase, afterTasks });

process.env.FIREBASE_PROJECT_ID = "x";
process.env.FIREBASE_CLIENT_EMAIL = "y@z";
process.env.FIREBASE_PRIVATE_KEY = "k";
process.env.DAILY_RUNS_PER_USER = "50";
process.env.HOURLY_RUNS_PER_IP = "100";
process.env.DAILY_RUN_BUDGET = "100";
process.env.RUN_LOG_HASH_SALT = "harness-salt";
// No AI key: valid links are served the labelled demo output, so no model or yt-dlp is involved.
delete process.env.ZHIPU_API_KEY;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
delete process.env.GOOGLE_PLACES_API_KEY;

const generate = require(path.join(out, "app/api/generate/route.js"));

const realFetch = global.fetch;
let fetchCalls = [];
before(() => {
  global.fetch = async (input) => {
    fetchCalls.push(String(input));
    throw new Error(`unexpected network call: ${input}`);
  };
});
after(() => {
  global.fetch = realFetch;
});

const EMAIL = "traveller@example.com";
const BAD_LINK_MESSAGE = /doesn't look like a video link/;

async function post(body) {
  fetchCalls = [];
  afterTasks.length = 0;
  const res = await generate.POST(
    new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9" },
      body: JSON.stringify(body),
    })
  );
  const isStream = (res.headers.get("content-type") ?? "").includes("ndjson");
  const text = await res.text();
  await Promise.all(afterTasks.map((t) => t()));
  return {
    status: res.status,
    json: isStream ? null : JSON.parse(text),
    lines: isStream ? text.trim().split("\n").map((l) => JSON.parse(l)) : null,
    calls: [...fetchCalls],
  };
}

const quotaDocs = () => [...db.docs.keys()].filter((k) => k.startsWith("usage_counters/"));

const BAD_LINKS = [
  "https://evil.example/video",
  "https://evil.example/?tiktok.com",
  "http://127.0.0.1:9/instagram.com/reel/abc123",
  "http://localhost:3000/api/health",
  "http://169.254.169.254/latest/meta-data/",
  "https://tiktok.com.evil.example/@a/video/1",
  "https://www.tiktok.com@evil.example/x",
  "https://www.tiktok.com\\@evil.example/",
  "https://www.tiktok.com:8080/x",
  "file:///etc/passwd",
  "--exec=rm",
];

test("a link that is not on a supported video site is refused with 400 before any work", async () => {
  for (const videoUrl of BAD_LINKS) {
    const r = await post({ videoUrl, email: EMAIL });
    assert.equal(r.status, 400, videoUrl);
    assert.match(r.json.error, BAD_LINK_MESSAGE, videoUrl);
    assert.deepEqual(r.calls, [], `no outbound request for ${videoUrl}`);
  }
  assert.deepEqual(quotaDocs(), [], "no quota may be reserved for refused links");
});

test("the bad-link check does not depend on the email being valid, and runs for anonymous visitors too", async () => {
  const noEmail = await post({ videoUrl: "https://evil.example/x" });
  assert.equal(noEmail.status, 400);
  assert.match(noEmail.json.error, BAD_LINK_MESSAGE);
  assert.deepEqual(quotaDocs(), []);
});

test("a missing or non-string videoUrl is still 'videoUrl is required'", async () => {
  for (const videoUrl of [undefined, "", 42, { href: "https://www.tiktok.com/x" }]) {
    const r = await post({ videoUrl, email: EMAIL });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "videoUrl is required");
  }
});

test("supported links are accepted, and the run uses the normalised URL", async () => {
  const cases = [
    ["https://www.youtube.com/shorts/AbC123", "https://www.youtube.com/shorts/AbC123"],
    ["HTTPS://WWW.YOUTUBE.COM/shorts/AbC123", "https://www.youtube.com/shorts/AbC123"],
    ["tiktok.com/@a/video/1", "https://tiktok.com/@a/video/1"],
    ["  https://vm.tiktok.com/ZMabc123/  ", "https://vm.tiktok.com/ZMabc123/"],
    ["https://www.instagram.com/reel/CODE/?igsh=x", "https://www.instagram.com/reel/CODE/?igsh=x"],
  ];
  for (const [videoUrl, expected] of cases) {
    const r = await post({ videoUrl, email: EMAIL });
    assert.equal(r.status, 200, videoUrl);
    const complete = r.lines.at(-1);
    assert.equal(complete.type, "complete", videoUrl);
    assert.equal(complete.itinerary.videoUrl, expected, videoUrl);
    assert.deepEqual(r.calls, [], "mock mode makes no outbound request");
  }
});
