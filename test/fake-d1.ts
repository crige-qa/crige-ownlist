// A stand-in for D1 over a real in-memory SQLite database, with the migrations applied.
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export function fakeD1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) db.exec(readFileSync(`migrations/${f}`, "utf8"));
  const prepare = (sql: string) => {
    let args: any[] = [];
    // D1 numbers "?1" parameters; node:sqlite takes those by name.
    const run = <T>(fn: (st: any, a: any[]) => T) => {
      const st = db.prepare(sql);
      return /\?\d/.test(sql) ? fn(st, [Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v]))]) : fn(st, args);
    };
    const s = {
      bind: (...a: any[]) => ((args = a), s),
      all: async () => ({ results: run((st, a) => st.all(...a)) }),
      first: async () => run((st, a) => st.all(...a))[0] ?? null,
      run: async () => ({ meta: run((st, a) => st.run(...a)) }),
    };
    return s;
  };
  return { db, DB: { prepare, batch: async (list: any[]) => { for (const s of list) await s.run(); } } };
}
