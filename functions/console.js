// Console integration: lets Console, Axis Optic's developer app (Firebase
// project axis-optic-ce4f2), see and manage Axis Team.
//
//   consoleAdmin  Console's user admin (real sign-in accounts only, never the
//                 sample team), and Console's own sign-in to Axis Team: a
//                 custom token with the claim developer: true, which the
//                 database rules (firestore.rules) treat as every store.
//
// Only Axis Optic's Cloud Functions account can call it (Cloud Run invoker
// list plus the Google-signed token check below), so there are no secrets:
//   axis-optic-ce4f2's consoleService -> consoleAdmin (here)
// New logins and stores are reported the other way, in index.js
// (reportToConsole).
//
// Creating custom tokens needs this project's Cloud Functions account to
// have "Service Account Token Creator" on itself.

const { onRequest } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions/v2");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { OAuth2Client } = require("google-auth-library");

const oidc = new OAuth2Client();
const ADMIN_URL = "https://us-central1-project-attendance-app.cloudfunctions.net/consoleAdmin";

// Axis Optic's Cloud Functions accounts (where Console's consoleService runs).
const CONSOLE_SERVICE_ACCOUNTS = [
  "139844049918-compute@developer.gserviceaccount.com",
  "axis-optic-ce4f2@appspot.gserviceaccount.com",
];

// The sign-in Console uses inside Axis Team. Not a person: hidden from lists.
const CONSOLE_UID = "axis-optic-console";

const db = () => getFirestore();
const auth = () => getAuth();

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const iso = (t) => (t ? new Date(t).toISOString() : null);

async function allAuthUsers() {
  const users = [];
  let pageToken;
  do {
    const page = await auth().listUsers(1000, pageToken);
    users.push(...page.users.filter((u) => u.uid !== CONSOLE_UID));
    pageToken = page.pageToken;
  } while (pageToken);
  return users;
}

function nameOf(d, u) {
  const name = [d.first_name, d.last_name].filter((s) => s && String(s).trim()).join(" ");
  return name || (u && u.displayName) || "";
}

function roleOf(d) {
  if (d.role === "developer") return "Developer";
  if (d.role === "bot") return "Bot";
  if (d.is_ops_only) return "Ops leader";
  if (d.role === "owner") return "Owner";
  if (d.role === "team_member") return "Team member";
  return d.role ? String(d.role) : "—";
}

async function storeNames(ids) {
  const out = [];
  for (const id of ids) {
    const s = await db().collection("stores").doc(String(id)).get();
    out.push((s.exists && s.get("name")) || String(id));
  }
  return out;
}

const actions = {
  async signInToken() {
    const token = await auth().createCustomToken(CONSOLE_UID, { developer: true });
    return { token };
  },

  async summary() {
    const [users, stores] = await Promise.all([allAuthUsers(), db().collection("stores").get()]);
    const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
    return {
      stats: [
        { label: "Logins", value: users.length },
        { label: "New this week", value: users.filter((u) => new Date(u.metadata.creationTime).getTime() > weekAgo).length },
        { label: "Stores", value: stores.docs.filter((s) => !s.get("is_dev")).length },
      ],
    };
  },

  async listUsers() {
    const authUsers = await allAuthUsers();
    const docs = await Promise.all(authUsers.map((u) => db().collection("users").doc(u.uid).get()));
    const users = authUsers.map((u, i) => {
      const d = docs[i].data() || {};
      return {
        uid: u.uid,
        name: nameOf(d, u),
        email: u.email || d.email || "",
        created: iso(u.metadata.creationTime),
        lastActive: iso(u.metadata.lastRefreshTime || u.metadata.lastSignInTime),
        disabled: u.disabled,
        tags: [roleOf(d), ...(d.needs_password_reset ? ["Must set password"] : [])],
      };
    });
    users.sort((a, b) => String(b.created).localeCompare(String(a.created)));
    return { users };
  },

  async getUser({ uid }) {
    if (!uid || uid === CONSOLE_UID) throw httpError(400, "uid is required");
    let u;
    try {
      u = await auth().getUser(uid);
    } catch (e) {
      throw httpError(404, "That login doesn't exist anymore.");
    }
    const d = (await db().collection("users").doc(uid).get()).data() || {};
    const stores = Array.isArray(d.owned_stores) ? d.owned_stores : d.storeId ? [d.storeId] : [];
    const user = {
      uid,
      name: nameOf(d, u),
      email: u.email || d.email || "",
      created: iso(u.metadata.creationTime),
      lastActive: iso(u.metadata.lastRefreshTime || u.metadata.lastSignInTime),
      disabled: u.disabled,
      tags: [roleOf(d)],
    };
    return {
      user,
      sections: [
        {
          title: "Account",
          fields: [
            { key: "first_name", type: "text", label: "First name", value: d.first_name || "" },
            { key: "last_name", type: "text", label: "Last name", value: d.last_name || "" },
            { key: "email", type: "text", label: "Email", value: user.email, hint: "Changes their sign-in email too." },
            {
              key: "disabled",
              type: "bool",
              label: "Block sign-in",
              value: u.disabled,
              hint: "Disables the login and signs them out everywhere.",
              danger: true,
            },
            { type: "info", label: "Role", value: roleOf(d) },
            { type: "info", label: "Stores", value: (await storeNames(stores)).join(", ") || "—" },
            { type: "info", label: "Must set a password", value: d.needs_password_reset ? "Yes" : "No" },
            { type: "info", label: "Joined", value: user.created, format: "date" },
            { type: "info", label: "Last active", value: user.lastActive, format: "date" },
            { type: "info", label: "User ID", value: uid, copy: true },
          ],
        },
      ],
      actions: [
        { id: "revoke_sessions", label: "Sign out everywhere", icon: "logout", confirm: "They'll have to sign in again on every device." },
        ...(u.providerData.some((p) => p.providerId === "password")
          ? [{ id: "password_reset_link", label: "Get a password reset link", icon: "key" }]
          : []),
      ],
    };
  },

  async updateUser({ uid, changes, by }) {
    if (!uid || uid === CONSOLE_UID || !changes || typeof changes !== "object") {
      throw httpError(400, "uid and changes are required");
    }
    const authUpdate = {};
    const docUpdate = {};
    for (const [key, value] of Object.entries(changes)) {
      if (key === "first_name" || key === "last_name") {
        docUpdate[key] = String(value || "").trim().slice(0, 60);
      } else if (key === "email") {
        const email = String(value || "").trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw httpError(400, "That isn't a valid email.");
        authUpdate.email = email;
        docUpdate.email = email;
      } else if (key === "disabled") {
        authUpdate.disabled = value === true;
      } else {
        throw httpError(400, `Unknown setting "${key}".`);
      }
    }
    try {
      if (Object.keys(authUpdate).length) await auth().updateUser(uid, authUpdate);
    } catch (e) {
      if (e.code === "auth/email-already-exists") throw httpError(400, "Another login already uses that email.");
      if (e.code === "auth/user-not-found") throw httpError(404, "That login doesn't exist anymore.");
      throw e;
    }
    if (authUpdate.disabled === true) await auth().revokeRefreshTokens(uid);
    if (Object.keys(docUpdate).length) await db().collection("users").doc(uid).set(docUpdate, { merge: true });
    logger.info(`Console (${by}) updated ${uid}`, Object.keys(changes));
    return { ok: true };
  },

  async userAction({ uid, id, by }) {
    if (!uid || !id || uid === CONSOLE_UID) throw httpError(400, "uid and id are required");
    logger.info(`Console (${by}) ran ${id} on ${uid}`);
    if (id === "revoke_sessions") {
      await auth().revokeRefreshTokens(uid);
      return { message: "Signed out on every device." };
    }
    if (id === "password_reset_link") {
      const u = await auth().getUser(uid);
      if (!u.email) throw httpError(400, "They have no email.");
      return { message: "Reset link copied. Send it to them.", copy: await auth().generatePasswordResetLink(u.email) };
    }
    throw httpError(400, `Unknown action "${id}".`);
  },
};

exports.consoleAdmin = onRequest(
  { region: "us-central1", maxInstances: 2, invoker: CONSOLE_SERVICE_ACCOUNTS },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
    const token = String(req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    try {
      const ticket = await oidc.verifyIdToken({ idToken: token, audience: ADMIN_URL });
      const p = ticket.getPayload() || {};
      if (!p.email_verified || !CONSOLE_SERVICE_ACCOUNTS.includes(String(p.email).toLowerCase())) {
        throw new Error(`untrusted caller ${p.email || p.sub}`);
      }
    } catch (e) {
      logger.warn("consoleAdmin: rejected", e.message);
      return res.status(403).json({ error: "Not allowed" });
    }

    const body = req.body || {};
    const handler = Object.prototype.hasOwnProperty.call(actions, body.action) && actions[body.action];
    if (!handler) return res.status(400).json({ error: `Unknown action "${body.action}"` });
    try {
      return res.status(200).json(await handler(body));
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message });
      logger.error(`consoleAdmin ${body.action} failed`, e);
      return res.status(500).json({ error: "Something went wrong in Axis Team." });
    }
  },
);
