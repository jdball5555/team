// Axis Team: fills the safe copies the database rules rely on, from the data
// as it is now (the functions keep them in step from then on):
//   stores/{storeId}/roster/{memberId}  names, titles and dates of the team
//   stores/{storeId}/logins/{uid}       the store's owner/ops/bot logins
// Same fields as ROSTER_FIELDS / LOGIN_FIELDS in functions/index.js.
//
//   node tools/rebuild_projections.js
//
// Safe to run again. Uses your Firebase CLI sign-in (`firebase login`) or
// gcloud's.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");

const PROJECT = "project-attendance-app";

const FIREBASE_CLI_CLIENT = {
  id: "563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com",
  secret: "j9iVZfS8kkCEFUPaAeJV0sAi",
};

async function accessToken() {
  try {
    const t = execSync("gcloud auth print-access-token", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    if (t) return t;
  } catch (_) {}
  const file = path.join(os.homedir(), ".config", "configstore", "firebase-tools.json");
  let refresh = "";
  try {
    refresh = JSON.parse(fs.readFileSync(file, "utf8")).tokens.refresh_token;
  } catch (_) {}
  if (!refresh) throw new Error("Not signed in. Run `firebase login` first.");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: FIREBASE_CLI_CLIENT.id,
      client_secret: FIREBASE_CLI_CLIENT.secret,
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("Couldn't use your Firebase CLI sign-in. Run `firebase login --reauth`.");
  return j.access_token;
}

let TOKEN = "";
async function api(url, { method = "GET", body } = {}) {
  const headers = { Authorization: `Bearer ${TOKEN}`, "x-goog-user-project": PROJECT };
  if (body) headers["Content-Type"] = "application/json";
  const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${url}: HTTP ${r.status} ${JSON.stringify(j.error || j)}`);
  return j;
}

const base = `projects/${PROJECT}/databases/(default)/documents`;
const fsUrl = (rest) => `https://firestore.googleapis.com/v1/${base}${rest}`;

const ROSTER_FIELDS = [
  "first_name", "last_name", "preferred_name", "title", "position", "designation",
  "additional_tags", "start_date", "end_date", "status", "store", "role", "is_ops_only",
  "certifications", "photo_url",
];
const LOGIN_FIELDS = [
  "first_name", "last_name", "email", "title", "role", "is_ops_only", "access_levels", "owned_stores",
];

async function list(path) {
  const out = [];
  let pageToken = "";
  do {
    const q = new URLSearchParams({ pageSize: "300", ...(pageToken ? { pageToken } : {}) });
    const res = await api(fsUrl(`/${path}?${q}`));
    out.push(...(res.documents || []));
    pageToken = res.nextPageToken || "";
  } while (pageToken);
  return out;
}

const idOf = (name) => name.split("/").pop();
function pick(fields, keys) {
  const out = {};
  for (const k of keys) if (fields[k] !== undefined) out[k] = fields[k];
  return out;
}

async function commit(writes) {
  for (let i = 0; i < writes.length; i += 400) {
    await api(fsUrl(":commit"), { method: "POST", body: { writes: writes.slice(i, i + 400) } });
  }
}

async function main() {
  TOKEN = await accessToken();
  const writes = [];

  const stores = await list("stores");
  for (const store of stores) {
    const sid = idOf(store.name);
    const members = await list(`stores/${sid}/users`);
    const ids = new Set();
    for (const m of members) {
      const mid = idOf(m.name);
      ids.add(mid);
      const f = m.fields || {};
      const entry = pick(f, ROSTER_FIELDS);
      const levels = f.access_levels && f.access_levels.mapValue && f.access_levels.mapValue.fields;
      if (levels && levels["Appear in Roster"]) {
        entry.access_levels = { mapValue: { fields: { "Appear in Roster": { booleanValue: levels["Appear in Roster"].booleanValue === true } } } };
      }
      writes.push({ update: { name: `${base}/stores/${sid}/roster/${mid}`, fields: entry } });
    }
    for (const r of await list(`stores/${sid}/roster`)) {
      if (!ids.has(idOf(r.name))) writes.push({ delete: r.name });
    }
    console.log(`${sid}: ${members.length} team record(s)`);
  }

  let logins = 0;
  for (const u of await list("users")) {
    const f = u.fields || {};
    const owned = ((f.owned_stores && f.owned_stores.arrayValue && f.owned_stores.arrayValue.values) || []).map((v) => v.stringValue);
    for (const sid of owned) {
      writes.push({ update: { name: `${base}/stores/${sid}/logins/${idOf(u.name)}`, fields: pick(f, LOGIN_FIELDS) } });
      logins++;
    }
  }

  await commit(writes);
  console.log(`\nRoster and login lists written (${writes.length} changes, ${logins} store login entries).`);
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
