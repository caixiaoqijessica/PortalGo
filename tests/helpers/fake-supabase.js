/**
 * In-memory stand-in for the slice of supabase-js that PortalGo's server code uses:
 * from(table).insert(row) and from(table).update(patch).eq(column, value).
 *
 *   const supabase = createFakeSupabase({ seed: { feedback_events: [...] } });
 *   supabase.tables.feedback_events   // rows written so far
 *   supabase.calls                    // [["insert", table, row], ["update", table, patch, id], ...]
 *   supabase.fail = true              // make every write return an error
 */
const { randomUUID } = require("node:crypto");

function createFakeSupabase({ seed = {} } = {}) {
  const tables = { generation_runs: [], feedback_events: [], backlog_items: [], ...seed };
  const calls = [];
  const state = { fail: false };

  const client = {
    from: (table) => ({
      insert: async (row) => {
        calls.push(["insert", table, row]);
        if (state.fail) return { error: { code: "XX", message: "boom: secret internals" } };
        tables[table] = tables[table] ?? [];
        tables[table].push({ id: randomUUID(), ...row });
        return { error: null };
      },
      update: (patch) => ({
        eq: async (column, value) => {
          calls.push(["update", table, patch, value]);
          if (state.fail) return { error: { message: "boom" } };
          const target = (tables[table] ?? []).find((r) => r[column] === value);
          if (!target) return { error: { message: "not found" } };
          Object.assign(target, patch);
          return { error: null };
        },
      }),
    }),
  };

  return {
    tables,
    calls,
    get fail() {
      return state.fail;
    },
    set fail(value) {
      state.fail = Boolean(value);
    },
    /** What `require("@supabase/supabase-js")` should return. */
    module: { createClient: () => client },
  };
}

module.exports = { createFakeSupabase };
