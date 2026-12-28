const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { generateKeyPairSync } = require("node:crypto");

// Vercel's function runtime refuses to require() an ES module, which plain Node 22+ allows. A dependency that does it
// passes every other check here and then fails every request to the routes that load it.
for (const name of ["firebase-admin/app", "firebase-admin/auth", "firebase-admin/firestore", "@supabase/supabase-js", "youtube-dl-exec"]) {
  test(`${name} loads without require() of ES modules, as on Vercel`, () => {
    const result = spawnSync(process.execPath, ["--no-experimental-require-module", "-e", `require(${JSON.stringify(name)})`], {
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
  });
}

test("the pinned jose still turns a published key into a signing key for jwks-rsa", async () => {
  const jwk = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "jwk" });
  const client = require("jwks-rsa")({
    jwksUri: "https://keys.invalid",
    fetcher: async () => ({ keys: [{ ...jwk, kid: "k1", use: "sig", alg: "RS256" }] }),
  });
  assert.match((await client.getSigningKey("k1")).getPublicKey(), /BEGIN PUBLIC KEY/);
});
