/**
 * Replaces the framework and cloud SDK modules that PortalGo's server code imports, so route
 * handlers and server actions can run under plain Node with in-memory fakes:
 *
 *   next/server                -> { after, NextResponse }   (`after` callbacks are collected)
 *   next/headers               -> { cookies, headers }      (`cookieStore`, and `requestHeaders`: a mutable Headers)
 *   next/navigation            -> { redirect }              (throws Redirect, like Next does)
 *   firebase-admin/*           -> the given FakeDb
 *   firebase-admin/auth        -> the given FakeAuth (tests/helpers/fake-auth.js)
 *   @supabase/supabase-js      -> the given fake Supabase
 *   workflow, workflow/api     -> the given `workflow` ({ start, sleep, experimental_lock }); by default
 *                                 start() only records, so nothing runs in the background
 *   "@/..." path alias         -> the compiled code in .test-build/
 *
 * Call once per test file, before requiring any module under test.
 */
const Module = require("node:module");
const path = require("node:path");
const { OUT } = require("./paths");

class Redirect extends Error {
  constructor(url) {
    super(`NEXT_REDIRECT ${url}`);
    this.url = url;
  }
}

function installMocks({ db, auth, supabase, afterTasks = [], cookieStore, requestHeaders = new Headers(), workflow } = {}) {
  const started = [];
  const workflowModule = {
    start: async (fn, args) => {
      started.push({ fn, args });
      return { runId: `run-${started.length}` };
    },
    ...workflow,
  };
  const original = Module._load;

  Module._load = function load(request, parent, isMain) {
    if (request === "next/server") {
      return {
        after: (fn) => afterTasks.push(typeof fn === "function" ? fn : () => fn),
        NextResponse: { json: (body, init) => Response.json(body, init) },
      };
    }
    if (request === "next/headers") {
      return { cookies: async () => cookieStore, headers: async () => requestHeaders };
    }
    if (request === "next/navigation") {
      return {
        redirect: (url) => {
          throw new Redirect(url);
        },
      };
    }
    if (db && request === "firebase-admin/app") {
      return { cert: () => ({}), getApps: () => [{}], initializeApp: () => ({}) };
    }
    if (db && request === "firebase-admin/firestore") {
      return { getFirestore: () => db, FieldValue: { increment: (n) => ({ __inc: n }) } };
    }
    if (auth && request === "firebase-admin/auth") {
      return { getAuth: () => auth };
    }
    if (supabase && request === "@supabase/supabase-js") {
      return supabase.module;
    }
    if (request === "workflow" || request === "workflow/api") {
      return workflowModule;
    }
    if (request.startsWith("@/")) {
      return original.call(this, path.join(OUT, request.slice(2)), parent, isMain);
    }
    return original.call(this, request, parent, isMain);
  };

  return { afterTasks, requestHeaders, started, restore: () => (Module._load = original) };
}

/** Fake Firebase credentials so `isFirebaseConfigured()` is true (the SDK itself is mocked). */
function setFakeFirebaseEnv() {
  process.env.FIREBASE_PROJECT_ID = "test-project";
  process.env.FIREBASE_CLIENT_EMAIL = "test@test.iam";
  process.env.FIREBASE_PRIVATE_KEY = "test-key";
}

module.exports = { installMocks, Redirect, setFakeFirebaseEnv };
