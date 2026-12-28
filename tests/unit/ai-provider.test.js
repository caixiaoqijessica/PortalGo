const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { installMocks } = require("../helpers/mocks");
const { FakeDb } = require("../helpers/fake-firestore");
const { OUT } = require("../helpers/paths");

installMocks({ db: new FakeDb() });
const { aiProvider } = require(path.join(OUT, "lib/ai-provider.js"));
const { isZhipuConfigured, zhipuChatCompletion } = require(path.join(OUT, "lib/zhipu.js"));
const { extractOnScreenTextFromFrames } = require(path.join(OUT, "lib/zhipu-vision.js"));

const KEYS = ["AI_API_KEY", "AI_BASE_URL", "AI_MODEL", "AI_VISION_MODEL", "ZHIPU_API_KEY", "ZHIPU_MODEL", "ZHIPU_VISION_MODEL"];
const CUSTOM = { AI_API_KEY: "custom-key", AI_BASE_URL: "https://ai.example/v1/", AI_MODEL: "org/chat-model" };

const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const realFetch = global.fetch;
let calls = [];
function use(env, answer) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  };
}
const says = (content) => ({ body: { choices: [{ message: { content } }] } });
test.after(() => {
  global.fetch = realFetch;
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

test("Zhipu stays the default, with its own models", () => {
  const p = aiProvider({ ZHIPU_API_KEY: "z" });
  assert.equal(p.chatUrl, "https://open.bigmodel.cn/api/paas/v4/chat/completions");
  assert.equal(p.model, "glm-4-flash");
  assert.equal(p.visionModels[0], "glm-4v");
  assert.equal(aiProvider({}), null);
});

test("a custom service wins over Zhipu and never gets Zhipu's model names", () => {
  const p = aiProvider({ ...CUSTOM, ZHIPU_API_KEY: "z", ZHIPU_MODEL: "glm-x" });
  assert.deepEqual(p, {
    apiKey: "custom-key",
    chatUrl: "https://ai.example/v1/chat/completions",
    model: "org/chat-model",
    visionModels: ["org/chat-model"],
  });
  assert.deepEqual(aiProvider({ ...CUSTOM, AI_VISION_MODEL: "org/sees" }).visionModels, ["org/sees"]);
});

test("a half-finished or unsafe setup is not configured, even with a Zhipu key", () => {
  for (const change of [
    { AI_BASE_URL: "" },
    { AI_MODEL: " " },
    { AI_BASE_URL: "ai.example/v1" },
    { AI_BASE_URL: "http://ai.example/v1" },
    { AI_BASE_URL: "https://user:pass@ai.example/v1" },
  ]) {
    assert.equal(aiProvider({ ...CUSTOM, ZHIPU_API_KEY: "z", ...change }), null, JSON.stringify(change));
  }
});

test("text calls go to the custom service, and a model's thinking is left out", async () => {
  use(CUSTOM, says('<think>{"no": 1}</think>\n{"places": []}'));
  assert.equal(isZhipuConfigured(), true);
  assert.equal((await zhipuChatCompletion([{ role: "user", content: "hi" }])).trim(), '{"places": []}');
  assert.deepEqual([calls[0].url, calls[0].auth, calls[0].body.model], [
    "https://ai.example/v1/chat/completions", "Bearer custom-key", "org/chat-model",
  ]);
});

test("an error given as plain text is reported", async () => {
  use(CUSTOM, { status: 401, body: { error: "missing bearer token" } });
  await assert.rejects(zhipuChatCompletion([{ role: "user", content: "hi" }]), /HTTP 401: missing bearer token/);
});

test("video frames go to the custom vision model only", async () => {
  use({ ...CUSTOM, AI_VISION_MODEL: "org/sees" }, says('{"lines": ["Cafe A"]}'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portalgo-ai-"));
  try {
    fs.writeFileSync(path.join(dir, "f.jpg"), "x");
    assert.equal(await extractOnScreenTextFromFrames([path.join(dir, "f.jpg")]), "Cafe A");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(calls.map((c) => [c.url, c.body.model]), [["https://ai.example/v1/chat/completions", "org/sees"]]);
});
