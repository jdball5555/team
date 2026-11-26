// Axis Team: account audit, and removal of passwords stored in the database.
//
//   node tools/security_check.js                     read-only report
//   node tools/security_check.js --remove-passwords  also deletes every
//                                                    users/{id}.password field
//
// The report says, for every login document in users/, whether its id is a
// real sign-in (Firebase Auth uid), its role, and which stores it's tied to.
// The database rules rely on users/{uid} matching the sign-in, so any
// "NOT A SIGN-IN ID" rows need fixing before the rules go live.
// Nothing here prints passwords or emails.
//
// Uses your Firebase CLI sign-in (`firebase login`) or gcloud's.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");

const PROJECT = "project-attendance-app";
const removePasswords = process.argv.includes("--remove-passwords");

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

async function listUsers() {
  const out = [];
  let pageToken = "";
  do {
    const q = new URLSearchParams({ pageSize: "300", ...(pageToken ? { pageToken } : {}) });
    const res = await api(fsUrl(`/users?${q}`));
    out.push(...(res.documents || []));
    pageToken = res.nextPageToken || "";
  } while (pageToken);
  return out;
}

async function authIds(ids) {
  const found = new Set();
  for (let i = 0; i < ids.length; i += 100) {
    const res = await api(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`, {
      method: "POST",
      body: { localId: ids.slice(i, i + 100) },
    });
    for (const u of res.users || []) found.add(u.localId);
  }
  return found;
}

const str = (f, k) => (f[k] && f[k].stringValue) || "";
const arr = (f, k) => ((f[k] && f[k].arrayValue && f[k].arrayValue.values) || []).map((v) => v.stringValue);

async function main() {
  TOKEN = await accessToken();
  const docs = await listUsers();
  const ids = docs.map((d) => d.name.split("/").pop());
  const signIns = await authIds(ids);

  let withPassword = 0;
  let notSignIn = 0;
  const roles = {};
  console.log("id (first 6) | sign-in? | role | stores | flags");
  for (const d of docs) {
    const id = d.name.split("/").pop();
    const f = d.fields || {};
    const role = str(f, "role") || (f.is_ops_only ? "ops" : "(none)");
    roles[role] = (roles[role] || 0) + 1;
    const stores = [...arr(f, "owned_stores"), str(f, "storeId")].filter(Boolean);
    const flags = [];
    if (f.password) {
      withPassword++;
      flags.push("PASSWORD STORED");
    }
    if (f.needs_password_reset && f.needs_password_reset.booleanValue) flags.push("must set password");
    if (f.developer && f.developer.booleanValue) flags.push("developer:true");
    const isSignIn = signIns.has(id);
    if (!isSignIn) notSignIn++;
    console.log(`${id.slice(0, 6)} | ${isSignIn ? "yes" : "NOT A SIGN-IN ID"} | ${role} | ${stores.length} | ${flags.join(", ")}`);
  }
  console.log(`\n${docs.length} login documents. Roles: ${JSON.stringify(roles)}`);
  console.log(`Passwords stored: ${withPassword}. Not a sign-in id: ${notSignIn}.`);

  if (removePasswords && withPassword) {
    const writes = docs
      .filter((d) => (d.fields || {}).password)
      .map((d) => ({
        update: { name: d.name, fields: Object.fromEntries(Object.entries(d.fields).filter(([k]) => k !== "password")) },
        updateMask: { fieldPaths: ["password"] },
      }));
    // updateMask with the field left out of `fields` deletes just that field.
    for (let i = 0; i < writes.length; i += 400) {
      await api(fsUrl(":commit"), { method: "POST", body: { writes: writes.slice(i, i + 400) } });
    }
    console.log(`Removed the stored password from ${writes.length} login document(s).`);
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
