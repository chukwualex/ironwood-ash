/**
 * JSON-file persistence with an atomic write queue.
 *
 * Writes go to a temp file then rename over the target, so a crash mid-write
 * leaves the previous database intact rather than a truncated one. All writes
 * are serialised through a single promise chain — two concurrent orders cannot
 * interleave a read-modify-write.
 */

import { readFile, writeFile, mkdir, rename, access } from "node:fs/promises";
import path from "node:path";
import { SEED } from "./seed.js";

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "db.json");

let db = null;
let queue = Promise.resolve();

const exists = async (p) => {
  try { await access(p); return true; } catch { return false; }
};

export async function init() {
  await mkdir(DATA_DIR, { recursive: true });

  if (await exists(DB_PATH)) {
    /* Strip a UTF-8 BOM if an editor or a PowerShell write left one behind —
       JSON.parse rejects it and the service would refuse to boot. */
    const raw = (await readFile(DB_PATH, "utf8")).replace(/^\uFEFF/, "");
    db = JSON.parse(raw);
    if (!Array.isArray(db.products)) throw new Error("db.json has no products array");
    if (!Array.isArray(db.orders)) db.orders = [];
  } else {
    db = structuredClone(SEED);
    await persist();
  }

  /* Forward-compatible defaults: a database written by an older build is
     still valid, it just gains the newer collections empty. */
  for (const key of Object.keys(SEED)) {
    if (db[key] === undefined || db[key] === null) db[key] = structuredClone(SEED[key]);
  }
  if (!Array.isArray(db.accounts)) db.accounts = [];
  if (!Array.isArray(db.sessions)) db.sessions = [];

  return db;
}

export function data() {
  if (!db) throw new Error("store.init() was not awaited");
  return db;
}

/** Serialise every write. Returns when the bytes are on disk. */
export function persist() {
  queue = queue.then(async () => {
    const tmp = `${DB_PATH}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(db, null, 2), "utf8");
    await rename(tmp, DB_PATH);
  });
  return queue;
}

/** Read-modify-write as one atomic step. */
export function mutate(fn) {
  queue = queue.then(async () => {
    const result = await fn(db);
    const tmp = `${DB_PATH}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(db, null, 2), "utf8");
    await rename(tmp, DB_PATH);
    return result;
  });
  return queue;
}

export const paths = { DATA_DIR, DB_PATH };
