#!/usr/bin/env node
/**
 * One-shot deploy: GitHub repo -> Render web service.
 *
 *   set GITHUB_TOKEN=ghp_xxx
 *   set RENDER_API_KEY=rnd_xxx        (optional — without it you get the
 *                                      dashboard link and stop there)
 *   node deploy.mjs
 *
 * Optional overrides:
 *   REPO_NAME=ironwood-ash   GITHUB_OWNER=<user-or-org>   BRANCH=main
 *   RENDER_OWNER_ID=tea-xxx  RENDER_REGION=frankfurt      RENDER_PLAN=free
 *   GIT_BIN=C:\path\to\git.exe
 *
 * The token is never written to .git/config: pushes authenticate through a
 * one-shot http.extraheader, and the remote stays a clean https URL.
 */

import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const GIT = process.env.GIT_BIN || "git";

const REPO = process.env.REPO_NAME || "ironwood-ash";
const BRANCH = process.env.BRANCH || "main";
const REGION = process.env.RENDER_REGION || "frankfurt";
const PLAN = process.env.RENDER_PLAN || "free";
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "").trim();
const RENDER_KEY = (process.env.RENDER_API_KEY || "").trim();

const log = (m) => console.log(m);
const die = (m) => { console.error("\n  ✗ " + m); process.exit(1); };

function git(args, { quiet = false, allowFail = false } = {}) {
  const r = spawnSync(GIT, args, { cwd: ROOT, encoding: "utf8" });
  if (r.error) die(`cannot run git (${GIT}). Set GIT_BIN to git.exe. ${r.error.message}`);
  const out = `${r.stdout || ""}${r.stderr || ""}`.trim();
  if (r.status !== 0 && !allowFail) die(`git ${args[0]} failed:\n${out}`);
  if (!quiet && out) log("    " + out.split("\n").slice(0, 4).join("\n    "));
  return { ok: r.status === 0, out };
}

async function api(url, { method = "GET", token, body } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "ironwood-ash-deploy"
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { ok: res.ok, status: res.status, json, text };
}

/* ---------------------------------------------------------------- *
 *  0. preflight
 * ---------------------------------------------------------------- */

if (!GITHUB_TOKEN) {
  die(
    "GITHUB_TOKEN is not set.\n\n" +
    "    Create one: https://github.com/settings/tokens/new?scopes=repo&description=ironwood-ash\n" +
    "    Then:       $env:GITHUB_TOKEN = \"ghp_...\"\n" +
    "                node deploy.mjs"
  );
}

log("\n  IRONWOOD & ASH — deploy\n");

/* ---------------------------------------------------------------- *
 *  1. local commit
 * ---------------------------------------------------------------- */

log("  [1/4] committing working tree");
if (!existsSync(path.join(ROOT, ".git"))) {
  git(["init", "-q"]);
  git(["checkout", "-q", "-b", BRANCH], { allowFail: true });
}
git(["config", "user.name", "Ironwood Deploy"], { quiet: true });
git(["config", "user.email", "deploy@ironwood.local"], { quiet: true });
git(["add", "-A"], { quiet: true });

const staged = git(["diff", "--cached", "--name-only"], { quiet: true }).out;
if (staged) {
  git(["commit", "-q", "-m", `IRONWOOD & ASH — ${new Date().toISOString().slice(0, 16).replace("T", " ")}`], { quiet: true });
  log(`    committed ${staged.split("\n").length} file(s)`);
} else {
  log("    nothing new to commit");
}

/* ---------------------------------------------------------------- *
 *  2. github repo
 * ---------------------------------------------------------------- */

log("  [2/4] resolving GitHub account");
const me = await api("https://api.github.com/user", { token: GITHUB_TOKEN });
if (!me.ok) die(`GitHub rejected the token (${me.status}). ${me.json?.message || ""}`);

const owner = process.env.GITHUB_OWNER || me.json.login;
log(`    ${owner} (${me.json.login})`);

const repoUrl = `https://github.com/${owner}/${REPO}.git`;
const existing = await api(`https://api.github.com/repos/${owner}/${REPO}`, { token: GITHUB_TOKEN });

if (existing.ok) {
  log(`    repo exists: ${existing.json.html_url}`);
} else {
  log(`    creating ${owner}/${REPO}`);
  const isOrg = owner.toLowerCase() !== me.json.login.toLowerCase();
  const created = await api(
    isOrg ? `https://api.github.com/orgs/${owner}/repos` : "https://api.github.com/user/repos",
    {
      method: "POST",
      token: GITHUB_TOKEN,
      body: {
        name: REPO,
        description: "IRONWOOD & ASH — market storefront. Node/Express, live review aggregates, naira pricing.",
        private: false,
        has_issues: true,
        has_wiki: false,
        auto_init: false
      }
    }
  );
  if (!created.ok) die(`could not create repo (${created.status}). ${created.json?.message || created.text}`);
  log(`    ${created.json.html_url}`);
}

/* ---------------------------------------------------------------- *
 *  3. push
 * ---------------------------------------------------------------- */

log("  [3/4] pushing");
git(["remote", "remove", "origin"], { quiet: true, allowFail: true });
git(["remote", "add", "origin", repoUrl], { quiet: true });

const basic = Buffer.from(`x-access-token:${GITHUB_TOKEN}`).toString("base64");
const push = git(
  ["-c", `http.extraheader=AUTHORIZATION: basic ${basic}`, "push", "--set-upstream", "origin", `${BRANCH}:${BRANCH}`],
  { allowFail: true }
);
if (!push.ok) die(`push failed:\n${push.out}`);
log(`    ${BRANCH} -> ${repoUrl}`);

/* ---------------------------------------------------------------- *
 *  4. render
 * ---------------------------------------------------------------- */

const dashboard =
  `https://dashboard.render.com/blueprint/new?repo=${encodeURIComponent(`https://github.com/${owner}/${REPO}`)}`;

if (!RENDER_KEY) {
  log("\n  [4/4] Render — skipped, no RENDER_API_KEY\n");
  log("    Two clicks and it is live:");
  log(`    ${dashboard}\n`);
  log("    Or set a key and rerun:");
  log("      https://dashboard.render.com/u/settings#api-keys");
  log('      $env:RENDER_API_KEY = "rnd_..."; node deploy.mjs\n');
  process.exit(0);
}

log("  [4/4] creating Render service");

const owners = await api("https://api.render.com/v1/owners?limit=20", { token: RENDER_KEY });
if (!owners.ok) die(`Render rejected the key (${owners.status}). ${owners.text.slice(0, 200)}`);
const ownerId = process.env.RENDER_OWNER_ID || owners.json?.[0]?.owner?.id;
if (!ownerId) die("no Render workspace found for this key");

const services = await api(`https://api.render.com/v1/services?limit=100&name=${encodeURIComponent("ironwood-ash")}`, { token: RENDER_KEY });
const already = (services.json || []).find((s) => s.service?.name === "ironwood-ash");

let service = already?.service;

if (service) {
  log(`    service exists: ${service.id}`);
  const deploy = await api(`https://api.render.com/v1/services/${service.id}/deploys`, {
    method: "POST",
    token: RENDER_KEY,
    body: { clearCache: "do_not_clear" }
  });
  if (!deploy.ok) log(`    trigger deploy failed (${deploy.status}) — the repo push already triggers one`);
} else {
  const created = await api("https://api.render.com/v1/services", {
    method: "POST",
    token: RENDER_KEY,
    body: {
      type: "web_service",
      name: "ironwood-ash",
      ownerId,
      repo: `https://github.com/${owner}/${REPO}`,
      branch: BRANCH,
      autoDeploy: "yes",
      serviceDetails: {
        env: "node",
        plan: PLAN,
        region: REGION,
        envSpecificDetails: {
          buildCommand: "npm install --omit=dev",
          startCommand: "npm start"
        },
        healthCheckPath: "/api/health",
        envVars: [{ key: "NODE_ENV", value: "production" }]
      }
    }
  });
  if (!created.ok) die(`service create failed (${created.status}):\n${created.text.slice(0, 600)}`);
  service = created.json.service;
  log(`    created ${service.id}`);
}

const url = service.serviceDetails?.url || service.url || `https://${service.name}.onrender.com`;
log(`\n    live at ${url}`);
log("    first build takes 2–4 minutes; health check is /api/health\n");

/* stash the resolved values so a rerun is a no-op */
const envFile = path.join(ROOT, ".deploy.json");
writeFileSync(
  envFile,
  JSON.stringify({ owner, repo: REPO, branch: BRANCH, serviceId: service.id, url }, null, 2),
  "utf8"
);
log(`    wrote ${path.basename(envFile)}\n`);
