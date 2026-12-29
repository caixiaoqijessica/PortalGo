// The pure parts of planning together: adding up votes, the order of the three views, invite tokens,
// dates in words, the texts around added videos, and when the site links to trips.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const out = require("../helpers/paths").OUT;
const load = (p) => require(path.join(out, `lib/trips/${p}.js`));

const { tally, placeOrder, withVote } = load("votes");
const { isInviteToken, invitePath } = load("invite-link");
const { tripDates } = load("dates");
const { addedMessage, memberName, sourceProblem, tripPlaceMapUrl } = load("words");
const { tripsLinked } = load("client-config");

const place = (id, seenIn = 1) => ({ id, name: id, googlePlaceId: null, lat: null, lng: null, details: {}, seenIn });

test("a score is wants minus skips; maybe and no vote count for nothing", () => {
  const votes = { a: { me: "want", x: "want", y: "skip", z: "maybe" } };
  assert.deepEqual(tally(votes, "a"), { want: 2, maybe: 1, skip: 1, score: 1 });
  assert.deepEqual(tally(votes, "nobody-voted"), { want: 0, maybe: 0, skip: 0, score: 0 });
});

test("all: most-seen first, then as found, whatever the votes say", () => {
  const places = [place("a"), place("b", 3), place("c")];
  assert.deepEqual(placeOrder(places, {}, "all", "me"), ["b", "a", "c"]);
  assert.deepEqual(placeOrder(places, { c: { me: "want" }, b: { me: "skip" } }, "all", "me"), ["b", "a", "c"]);
  assert.deepEqual(places.map((p) => p.id), ["a", "b", "c"], "the trip's own list isn't reordered");
});

test("to vote on: only the places I haven't voted on, whoever else has", () => {
  const votes = { a: { me: "maybe" }, b: { friend: "want" } };
  assert.deepEqual(placeOrder([place("a"), place("b"), place("c")], votes, "todo", "me"), ["b", "c"]);
});

test("top picks: more wants than skips, best score first, then more wants", () => {
  const votes = {
    tie: { a: "want", b: "skip" },
    one: { a: "want" },
    two: { a: "want", b: "want" },
    split: { a: "want", b: "want", c: "skip" },
    maybe: { a: "maybe" },
  };
  const places = ["tie", "one", "two", "split", "maybe"].map((id) => place(id));
  assert.deepEqual(placeOrder(places, votes, "top", "me"), ["two", "split", "one"]);
});

test("changing a vote leaves the old votes object alone; null clears", () => {
  const votes = { a: { me: "want", x: "skip" } };
  assert.deepEqual(withVote(votes, "a", "me", null), { a: { x: "skip" } });
  assert.deepEqual(withVote(votes, "b", "me", "maybe"), { ...votes, b: { me: "maybe" } });
  assert.deepEqual(votes, { a: { me: "want", x: "skip" } });
});

test("invite tokens are 22 url-safe characters", () => {
  assert.equal(isInviteToken("AbC-_0123456789abcdefg"), true);
  for (const bad of ["", "short", "a".repeat(23), "AbC/_0123456789abcdefg", null, 5]) assert.equal(isInviteToken(bad), false);
  assert.equal(invitePath("x"), "/join/x");
});

test("dates in words", () => {
  assert.equal(tripDates(null, null, "en-GB"), null);
  assert.equal(tripDates(null, 1, "en-GB"), "1 day");
  assert.equal(tripDates("2027-05-01", null, "en-GB"), "1 May 2027");
  assert.equal(tripDates("2027-05-01", 4, "en-GB"), "1 May – 4 May 2027");
  assert.equal(tripDates("2027-12-30", 4, "en-GB"), "30 Dec 2027 – 2 Jan 2028");
});

test("a batch of links is summed up in one line", () => {
  const none = { added: [], retried: [], alreadyAdded: [], repeated: [], invalid: [] };
  assert.equal(addedMessage({ ...none, added: [1, 2], alreadyAdded: ["u"] }), "Added 2 videos. 1 video already on this trip.");
  assert.equal(addedMessage({ ...none, retried: [1] }), "Trying 1 video again.");
  assert.match(addedMessage({ ...none, invalid: ["hello"] }), /^"hello" isn't a TikTok/);
  assert.match(addedMessage({ ...none, invalid: ["a", "b"] }), /^2 pieces of text/);
});

test("names, problems and map links", () => {
  assert.equal(memberName({ name: "Ana", you: true }), "You");
  assert.equal(memberName({ name: "Ana", you: false }), "Ana");
  assert.equal(memberName({ name: null, you: false }), "Someone");
  assert.match(sourceProblem({ errorCode: "NO_PLACES_FOUND" }), /place names/);
  assert.match(sourceProblem({ errorCode: "from_the_future" }), /Something went wrong/);
  const url = new URL(tripPlaceMapUrl({ ...place("Café & Co"), googlePlaceId: "ChIJ1" }, "Paris"));
  assert.deepEqual([url.searchParams.get("query"), url.searchParams.get("query_place_id")], ["Café & Co, Paris", "ChIJ1"]);
});

test("the site links to trips only when they are fully on", () => {
  assert.deepEqual(["true", "ON", "preview", "false", undefined].map((v) => tripsLinked(v ?? "")), [true, true, false, false, false]);
});
