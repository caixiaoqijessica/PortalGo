// What is read from YouTube and Instagram (lib/youtube-content, lib/video-context) before the AI sees it,
// and what happens when a site tells us nothing. No network: fetch and yt-dlp are stand-ins.
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { test, after, beforeEach } = require("node:test");
const { OUT } = require("../helpers/paths");

const ytdlp = { calls: [], answer: null };
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === "youtube-dl-exec") {
    return async (url, flags) => {
      ytdlp.calls.push({ url: String(url), flags });
      if (!ytdlp.answer) throw new Error("login required");
      return ytdlp.answer;
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const realFetch = global.fetch;
let pages = {};
const fetched = [];
global.fetch = async (url) => {
  fetched.push(String(url));
  const key = Object.keys(pages).find((k) => String(url).includes(k));
  return key ? new Response(pages[key], { status: 200 }) : new Response("no", { status: 404 });
};
after(() => {
  Module._load = originalLoad;
  global.fetch = realFetch;
});
beforeEach(() => {
  pages = {};
  fetched.length = 0;
  ytdlp.calls.length = 0;
  ytdlp.answer = null;
});

const yt = require(path.join(OUT, "lib/youtube-content.js"));
const { needsVisionFallback } = require(path.join(OUT, "lib/vision-fallback.js"));
const { fetchVideoContext } = require(path.join(OUT, "lib/video-context.js"));
const { extractPlacesFromVideo } = require(path.join(OUT, "lib/extract-places.js"));

const ID = "nNvRVa-JUUE";
const LIST = "3 cafes 🍰\n\n1️⃣📍Cafe Kreams, 32 Maxwell Rd\n2️⃣📍\"Dopa\", 29 Duxton\n3️⃣📍Tiong Bahru Bakery";
const watchPage = (over = {}) =>
  `<html><script>var x = {"title":"not this","videoDetails":${JSON.stringify({
    videoId: ID, title: "3 Cafes in Singapore", lengthSeconds: "35", shortDescription: LIST, author: "Eats", ...over,
  })}};</script></html>`;

test("the video id is found in every YouTube link shape, and nothing else passes for one", () => {
  for (const link of [
    `https://www.youtube.com/shorts/${ID}?feature=share`, `https://youtu.be/${ID}?t=3`, `https://m.youtube.com/watch?v=${ID}&list=x`,
    `https://www.youtube.com/live/${ID}`, `https://www.youtube.com/embed/${ID}`,
  ]) assert.equal(yt.youTubeVideoId(link), ID, link);
  for (const link of ["https://www.youtube.com/@eats", "https://www.youtube.com/playlist?list=abc", `https://evil.example/watch?v=${ID}`, "https://youtu.be/../../x", ""]) {
    assert.equal(yt.youTubeVideoId(link), null, link);
  }
});

test("the watch page gives the title, channel, length and whole description", () => {
  assert.deepEqual(yt.parseWatchPage(watchPage()), { title: "3 Cafes in Singapore", author: "Eats", description: LIST, lengthSeconds: 35 });
  assert.deepEqual(yt.parseWatchPage(watchPage({ shortDescription: "" })).description, undefined);
  const guarded = `{"attributedDescription":{"content":${JSON.stringify(LIST)}}}`;
  assert.equal(yt.parseWatchPage(guarded).description, LIST, "without videoDetails, the page's own text is used");
  assert.deepEqual(Object.values(yt.parseWatchPage("<html>consent</html>")).filter(Boolean), []);
});

test("on-screen text is read for short YouTube videos without a list, never long ones", () => {
  assert.equal(needsVisionFallback("youtube", "Follow for more!", 35), true);
  assert.equal(needsVisionFallback("youtube", LIST, 35), false);
  assert.equal(needsVisionFallback("youtube", "0:00 Intro\n1:10 Fushimi Inari\n5:20 Nishiki", 170), false);
  assert.equal(needsVisionFallback("youtube", "Follow for more!", 900), false);
  assert.equal(needsVisionFallback("youtube", "Follow for more!"), false, "length unknown");
});

test("a YouTube link brings the description, from the watch page only", async () => {
  pages = { "watch?v=": watchPage() };
  const context = await fetchVideoContext(`https://youtube.com/shorts/${ID}`);
  assert.match(context.sourceText, /Cafe Kreams, 32 Maxwell Rd/);
  assert.equal(context.title, "3 Cafes in Singapore");
  assert.equal(context.unreadable, false);
  assert.deepEqual(fetched, [`https://www.youtube.com/watch?v=${ID}&hl=en`]);
  assert.equal(ytdlp.calls.length, 0);
});

test("when the watch page is refused, YouTube's title answer is still used", async () => {
  pages = { "oembed?url=": JSON.stringify({ title: "3 Cafes in Singapore", author_name: "Eats" }) };
  const context = await fetchVideoContext(`https://youtube.com/shorts/${ID}`);
  assert.equal(context.title, "3 Cafes in Singapore");
  assert.equal(context.unreadable, false);
});

test("an Instagram link brings the caption without downloading the video", async () => {
  ytdlp.answer = { description: LIST, channel: "eats", uploader: "Eats" };
  const context = await fetchVideoContext("https://www.instagram.com/reel/CDUMkliABpa/");
  assert.match(context.sourceText, /Tiong Bahru Bakery/);
  assert.equal(context.author, "eats");
  assert.equal(ytdlp.calls.length, 1);
  assert.equal(ytdlp.calls[0].flags.skipDownload, true);
});

test("a video no site will show us fails as unreadable, not as a video without places", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  const context = await fetchVideoContext("https://www.instagram.com/reel/private/");
  await assert.rejects(extractPlacesFromVideo(context, "places"), (error) => error.code === "VIDEO_UNREADABLE");
});
