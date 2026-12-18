// The server fetches video links and hands them to yt-dlp, so which links it accepts is a security
// boundary. These tests cover the allow-list itself (lib/url-utils), the redirect-checking fetch
// (lib/video-fetch) and the last guard in front of yt-dlp (lib/video-download).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { test, after } = require("node:test");
const { OUT } = require("../helpers/paths");

// Stand-in for the yt-dlp package: records what it is asked to download, then fails.
const ytdlp = { calls: [] };
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === "youtube-dl-exec") {
    return async (url) => {
      ytdlp.calls.push(String(url));
      throw new Error("yt-dlp stub: download failed");
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const realFetch = global.fetch;
after(() => {
  Module._load = originalLoad;
  global.fetch = realFetch;
});

const urlUtils = require(path.join(OUT, "lib/url-utils.js"));
const { fetchVideoPage } = require(path.join(OUT, "lib/video-fetch.js"));
const { downloadVideoMp4 } = require(path.join(OUT, "lib/video-download.js"));
const { DEMO_VIDEO_URLS, isDemoVideoUrl } = require(path.join(OUT, "lib/mock-data.js"));
const { isValidVideoUrl, safeVideoUrl, parseVideoUrl, normalizeVideoUrl, detectVideoPlatform } = urlUtils;

// ---------------------------------------------------------------- the allow-list

const ACCEPTED = [
  "https://www.tiktok.com/@baliwander/video/7987654321098765432",
  "https://vm.tiktok.com/ZMabc123/",
  "https://www.tiktok.com/t/ZT8abc/",
  "tiktok.com/@a/video/1", // scheme is optional
  "https://youtu.be/abcDEF12345?si=x",
  "https://www.youtube.com/shorts/abc123",
  "https://m.youtube.com/watch?v=abc",
  "https://www.instagram.com/reel/CODE/?igsh=x",
  "HTTPS://WWW.TIKTOK.COM/@a/video/1", // upper case
  "  https://www.tiktok.com/@a/video/1\n", // pasted with whitespace around it
  "http://www.tiktok.com/@a/video/1",
  "https://www.tiktok.com:443/@a/video/1", // the default port is not "an explicit port"
];

const REJECTED = {
  "empty": "",
  "blank": "   ",
  "another site": "https://evil.example/video",
  "site named in the query": "https://evil.example/?tiktok.com",
  "site named in the path": "https://evil.example/tiktok.com/@a/video/1",
  "site named in the fragment": "https://evil.example/watch?v=1#youtube.com",
  "site as a subdomain of another": "https://tiktok.com.evil.example/@a/video/1",
  "youtube as a subdomain of another": "https://youtube.com.evil.example/shorts/1",
  "site name as a suffix": "https://eviltiktok.com/x",
  "site name as a suffix 2": "https://nottiktok.com/",
  "credentials make the real host the other one": "https://www.tiktok.com@evil.example/x",
  "embedded credentials": "https://user:pass@www.tiktok.com/x",
  "explicit port": "https://www.tiktok.com:8080/x",
  "backslash (parsers disagree on the host)": "https://www.tiktok.com\\@evil.example/",
  "space inside": "https://www.tiktok.com/@a/video/1 && whoami",
  "newline inside": "https://www.tiktok.com/\n@evil",
  "tab inside": "https://www.tiktok.com/\t@evil",
  "NUL inside": "https://www.tiktok.com/\u0000",
  "loopback ip": "http://127.0.0.1/",
  "loopback with the site in the path": "http://127.0.0.1:9/instagram.com/reel/abc123",
  "localhost": "http://localhost:3000/",
  "ipv6 loopback": "http://[::1]/",
  "cloud metadata ip": "http://169.254.169.254/latest/meta-data/",
  "metadata ip with the site named": "https://169.254.169.254/latest/meta-data/?tiktok.com",
  "decimal ip for 127.0.0.1": "http://2130706433/",
  "file scheme": "file:///etc/passwd",
  "ftp scheme": "ftp://www.tiktok.com/x",
  "javascript scheme": "javascript:alert(1)//tiktok.com",
  "command-line option": "--exec=rm",
  "scheme-less lookalike": "httpfoo.com/x",
  "look-alike (Cyrillic o)": "https://tiktоk.com/@a/video/1",
  "punycode look-alike": "https://xn--tiktk-9ua.com/",
  "too long": `https://www.tiktok.com/${"a".repeat(3000)}`,
  "not a url": "not a url at all",
};

test("isValidVideoUrl accepts links on the supported sites", () => {
  for (const url of ACCEPTED) assert.equal(isValidVideoUrl(url), true, url);
});

test("isValidVideoUrl rejects everything else", () => {
  for (const [why, url] of Object.entries(REJECTED)) {
    assert.equal(isValidVideoUrl(url), false, `${why}: ${JSON.stringify(url.slice(0, 80))}`);
    assert.equal(safeVideoUrl(url), null, `${why}: safeVideoUrl`);
  }
});

test("a fullwidth look-alike host is normalised to the real one, and only the normalised form is used", () => {
  // The URL parser maps fullwidth letters to ASCII, so this really is www.tiktok.com. Callers get
  // the normalised href, so no other parser ever sees the exotic spelling.
  const safe = safeVideoUrl("https://ｗｗｗ.ｔｉｋｔｏｋ.ｃｏｍ/@a/video/1");
  assert.equal(safe, "https://www.tiktok.com/@a/video/1");
});

test("safeVideoUrl returns the normalised URL, which always starts with http(s)", () => {
  assert.equal(safeVideoUrl("tiktok.com/@a/video/1"), "https://tiktok.com/@a/video/1");
  assert.equal(
    safeVideoUrl("HTTPS://WWW.TIKTOK.COM/@a/video/1"),
    "https://www.tiktok.com/@a/video/1"
  );
  assert.equal(safeVideoUrl("  https://youtu.be/AbC123  "), "https://youtu.be/AbC123");
  for (const url of ACCEPTED) assert.match(safeVideoUrl(url), /^https?:\/\//, url);
});

test("parseVideoUrl never returns a host outside the allow-list", () => {
  for (const url of ACCEPTED) {
    assert.equal(urlUtils.isAllowedVideoHost(parseVideoUrl(url).hostname), true, url);
  }
  for (const host of ["tiktok.com.evil.example", "eviltiktok.com", "localhost", "127.0.0.1", "youtube.com.cn"]) {
    assert.equal(urlUtils.isAllowedVideoHost(host), false, host);
  }
  for (const host of ["tiktok.com", "vm.tiktok.com", "WWW.YOUTUBE.COM", "youtu.be", "m.instagram.com"]) {
    assert.equal(urlUtils.isAllowedVideoHost(host), true, host);
  }
});

test("every demo link survives normalisation unchanged, so demo runs still match", () => {
  for (const [city, url] of Object.entries(DEMO_VIDEO_URLS)) {
    assert.equal(safeVideoUrl(url), url, city);
    assert.equal(isDemoVideoUrl(safeVideoUrl(url)), true, city);
  }
});

test("normalizeVideoUrl only adds a missing scheme (and no longer mistakes 'httpfoo.com' for one)", () => {
  assert.equal(normalizeVideoUrl("tiktok.com/@a/video/1"), "https://tiktok.com/@a/video/1");
  assert.equal(normalizeVideoUrl("http://x.test/a"), "http://x.test/a");
  assert.equal(normalizeVideoUrl("HTTPS://x.test/a"), "HTTPS://x.test/a");
  assert.equal(normalizeVideoUrl("httpfoo.com/x"), "https://httpfoo.com/x");
});

// ---------------------------------------------------------------- platform detection

test("detectVideoPlatform decides from the host, never from a substring", () => {
  assert.equal(detectVideoPlatform("https://www.tiktok.com/@a/video/1"), "tiktok");
  assert.equal(detectVideoPlatform("https://vm.tiktok.com/ZMabc"), "tiktok");
  assert.equal(detectVideoPlatform("tiktok.com/@a/video/1"), "tiktok");
  assert.equal(detectVideoPlatform("https://youtu.be/abc"), "youtube");
  assert.equal(detectVideoPlatform("https://www.youtube.com/shorts/abc"), "youtube");
  assert.equal(detectVideoPlatform("https://www.instagram.com/reel/abc"), "instagram");

  for (const url of [
    "http://127.0.0.1:9/instagram.com/reel/abc123",
    "https://evil.example/?tiktok.com",
    "https://evil.example/youtube.com",
    "https://tiktok.com.evil.example/x",
    "https://eviltiktok.com/x",
    "",
    "not a url",
  ]) {
    assert.equal(detectVideoPlatform(url), "unknown", url);
  }
});

// ---------------------------------------------------------------- redirects

function stubFetch(handler) {
  const calls = [];
  global.fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return handler(String(input), calls.length);
  };
  return calls;
}
const redirect = (location, status = 302) =>
  new Response(null, { status, headers: { location } });
const ok = (body = "<html></html>") => new Response(body, { status: 200 });
const LIMITS = { timeoutMs: 1000 };

test("fetchVideoPage fetches an allowed page directly and asks fetch not to follow redirects itself", async () => {
  const calls = stubFetch(() => ok("hello"));
  const { response, finalUrl } = await fetchVideoPage(
    "https://www.tiktok.com/@a/video/1",
    { headers: { "User-Agent": "t" } },
    LIMITS
  );
  assert.equal(await response.text(), "hello");
  assert.equal(finalUrl, "https://www.tiktok.com/@a/video/1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.redirect, "manual");
  assert.deepEqual(calls[0].init.headers, { "User-Agent": "t" });
});

test("fetchVideoPage follows redirects that stay on allowed hosts, including relative ones", async () => {
  const calls = stubFetch((url) => {
    if (url === "https://vm.tiktok.com/ZMabc/") return redirect("https://www.tiktok.com/t/ZT8abc/", 301);
    if (url === "https://www.tiktok.com/t/ZT8abc/") return redirect("/@u/video/1?x=1");
    return ok("final page");
  });
  const { response, finalUrl } = await fetchVideoPage("https://vm.tiktok.com/ZMabc/", undefined, LIMITS);
  assert.equal(await response.text(), "final page");
  assert.equal(finalUrl, "https://www.tiktok.com/@u/video/1?x=1");
  assert.deepEqual(
    calls.map((c) => c.url),
    ["https://vm.tiktok.com/ZMabc/", "https://www.tiktok.com/t/ZT8abc/", "https://www.tiktok.com/@u/video/1?x=1"]
  );
});

test("fetchVideoPage refuses a redirect to another host BEFORE requesting it", async () => {
  for (const target of [
    "https://evil.example/landing",
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1:9/",
    "https://www.tiktok.com@evil.example/x",
    "https://www.tiktok.com:8443/x",
  ]) {
    const calls = stubFetch(() => redirect(target));
    await assert.rejects(
      () => fetchVideoPage("https://www.tiktok.com/@a/video/1", undefined, LIMITS),
      /not a supported video site/,
      target
    );
    assert.equal(calls.length, 1, `only the first hop may be requested; ${target} must not be`);
  }
});

test("fetchVideoPage refuses a redirect loop after a few hops", async () => {
  const calls = stubFetch(() => redirect("https://www.tiktok.com/again"));
  await assert.rejects(
    () => fetchVideoPage("https://www.tiktok.com/start", undefined, LIMITS),
    /too many redirects/
  );
  assert.equal(calls.length, 6, "the first request plus five redirects, then it gives up");
});

test("fetchVideoPage refuses a starting link that is not on an allowed host, without any request", async () => {
  const calls = stubFetch(() => ok());
  for (const url of ["https://evil.example/?tiktok.com", "http://127.0.0.1/", "not a url"]) {
    await assert.rejects(() => fetchVideoPage(url, undefined, LIMITS), /not a supported video site/, url);
  }
  assert.equal(calls.length, 0);
});

test("fetchVideoPage hands back a redirect that has no Location instead of guessing", async () => {
  stubFetch(() => new Response(null, { status: 302 }));
  const { response } = await fetchVideoPage("https://www.tiktok.com/@a/video/1", undefined, LIMITS);
  assert.equal(response.status, 302);
});

// ---------------------------------------------------------------- the last guard before yt-dlp

test("downloadVideoMp4 refuses anything off the allow-list without starting yt-dlp", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portalgo-test-"));
  try {
    ytdlp.calls = [];
    for (const url of [
      "http://127.0.0.1:9/instagram.com/reel/abc123",
      "https://evil.example/?tiktok.com",
      "http://169.254.169.254/latest/meta-data/",
      "--exec=rm",
      "https://www.tiktok.com\\@evil.example/",
    ]) {
      assert.equal(await downloadVideoMp4(url, dir), null, url);
    }
    assert.deepEqual(ytdlp.calls, [], "yt-dlp must never be started for these");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadVideoMp4 gives yt-dlp the normalised URL, not the raw string", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portalgo-test-"));
  try {
    ytdlp.calls = [];
    // The stub makes the download fail, so the result is null; what matters is what it was given.
    assert.equal(await downloadVideoMp4("HTTPS://WWW.TIKTOK.COM/@a/video/1", dir), null);
    assert.deepEqual(ytdlp.calls, ["https://www.tiktok.com/@a/video/1"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
