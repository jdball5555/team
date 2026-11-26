// Axis Team: sends the push notifications the website schedules.
//
// The website writes /notifications/{id} when a leader promotes someone:
//   { type: 'promotion', store_id, member_id, promotion_id, title, body,
//     send_at: Timestamp, status: 'scheduled' }
// Every minute this finds the ones that are due and sends them to every phone
// saved on the team member (stores/{store_id}/users/{member_id}.fcm_tokens).
// Afterwards status is one of:
//   sent       delivered to at least one phone
//   no_device  they have no phone with notifications on (they'll still see
//              the congratulations screen when they open the app)
//   muted      they turned notifications off in the app
//   cancelled  the title was changed again before it went out
//   replaced   a newer promotion took its place
//   failed     every phone rejected it (see `error`)
// type 'promotion_test' (Settings → "Test the promotion") goes straight to
// the `tokens` on the doc, with fixed wording.
//
// Deploy (needs the Blaze plan): double-click deploy_notifications.command,
// or run: firebase deploy --only functions --project project-attendance-app

const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { setGlobalOptions, logger } = require("firebase-functions/v2");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { getAuth } = require("firebase-admin/auth");

initializeApp();
setGlobalOptions({ region: "us-central1", maxInstances: 1 });

const db = getFirestore();

// Tokens that will never work again (app uninstalled, signed out, ...).
const DEAD_TOKEN = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);

exports.sendDueNotifications = onSchedule(
  { schedule: "every 1 minutes", timeoutSeconds: 120, retryCount: 0 },
  async () => {
    const now = Timestamp.now().toMillis();
    // Single-field query (no index needed); the time check happens here.
    const snap = await db
      .collection("notifications")
      .where("status", "==", "scheduled")
      .limit(300)
      .get();
    const due = snap.docs.filter((d) => {
      const at = d.get("send_at");
      return !at || typeof at.toMillis !== "function" || at.toMillis() <= now;
    });
    for (const doc of due) {
      try {
        await sendOne(doc.ref);
      } catch (e) {
        logger.error("Notification failed", doc.id, e);
        await doc.ref
          .update({ status: "failed", error: String(e), updated_at: FieldValue.serverTimestamp() })
          .catch(() => {});
      }
    }
    if (due.length) logger.info(`Handled ${due.length} notification(s).`);
  },
);

async function sendOne(ref) {
  // Claim it so it's never sent twice.
  const data = await db.runTransaction(async (tx) => {
    const d = await tx.get(ref);
    if (!d.exists || d.get("status") !== "scheduled") return null;
    tx.update(ref, { status: "sending", claimed_at: FieldValue.serverTimestamp() });
    return d.data();
  });
  if (!data) return;

  const finish = (status, extra = {}) =>
    ref.update({ status, ...extra, updated_at: FieldValue.serverTimestamp() });

  // Settings → "Test the promotion": straight to the phone that asked.
  if (data.type === "promotion_test") {
    const tokens = (Array.isArray(data.tokens) ? data.tokens : [])
      .filter((t) => typeof t === "string" && t)
      .slice(0, 3);
    if (!tokens.length) return finish("no_device");
    const to = String(data.to || "Operator").slice(0, 40);
    const first = String(data.first_name || "").slice(0, 30);
    const res = await getMessaging().sendEachForMulticast({
      tokens,
      notification: {
        title: first ? `Congratulations, ${first}! 🎉` : "Congratulations! 🎉",
        body: `You've been promoted to ${to}. Tap to see your new title.`,
      },
      data: { type: "promotion_test", store_id: String(data.store_id || "") },
      android: { priority: "high", notification: { sound: "default", tag: ref.id } },
      apns: { payload: { aps: { sound: "default" } } },
    });
    const errors = res.responses.filter((r) => !r.success).map((r) => (r.error && r.error.code) || "error");
    return finish(res.successCount > 0 ? "sent" : "failed", {
      sent_at: FieldValue.serverTimestamp(),
      success_count: res.successCount,
      failure_count: res.failureCount,
      ...(errors.length ? { error: errors.join(", ") } : {}),
    });
  }

  if (!data.store_id || !data.member_id) return finish("failed", { error: "Missing store or member" });

  const memberRef = db
    .collection("stores")
    .doc(String(data.store_id))
    .collection("users")
    .doc(String(data.member_id));
  const member = await memberRef.get();
  if (!member.exists) return finish("failed", { error: "Team member not found" });

  if (data.type === "promotion") {
    const promo = member.get("promotion") || {};
    if (promo.id && data.promotion_id && promo.id !== data.promotion_id) return finish("replaced");
    if (promo.to && member.get("title") !== promo.to) return finish("cancelled");
  }
  if (member.get("notifications_enabled") === false) return finish("muted");

  const tokens = [...new Set((member.get("fcm_tokens") || []).filter((t) => typeof t === "string" && t))];
  if (!tokens.length) return finish("no_device");

  const res = await getMessaging().sendEachForMulticast({
    tokens,
    notification: { title: String(data.title || "Axis Team"), body: String(data.body || "") },
    data: {
      type: String(data.type || ""),
      promotion_id: String(data.promotion_id || ""),
      store_id: String(data.store_id || ""),
    },
    android: {
      priority: "high",
      notification: { sound: "default", tag: String(data.promotion_id || ref.id) },
    },
    apns: { payload: { aps: { sound: "default" } } },
  });

  const dead = [];
  const errors = [];
  res.responses.forEach((r, i) => {
    if (r.success) return;
    const code = r.error && r.error.code;
    errors.push(code || String(r.error));
    if (DEAD_TOKEN.has(code)) dead.push(tokens[i]);
  });
  if (dead.length) await memberRef.update({ fcm_tokens: FieldValue.arrayRemove(...dead) });

  return finish(res.successCount > 0 ? "sent" : "failed", {
    sent_at: FieldValue.serverTimestamp(),
    success_count: res.successCount,
    failure_count: res.failureCount,
    ...(errors.length ? { error: errors.join(", ") } : {}),
  });
}

// Enable or disable dev store mode: stores/{store_id}.is_dev = true|false
exports.setDevStore = onCall(async (request) => {
  const { storeId, isDev } = request.data || {};
  if (!storeId) {
    throw new HttpsError("invalid-argument", "storeId is required");
  }
  const storeRef = db.collection("stores").doc(String(storeId));
  const doc = await storeRef.get();
  if (!doc.exists) {
    throw new HttpsError("not-found", `Store ${storeId} does not exist`);
  }
  await storeRef.set({ is_dev: Boolean(isDev) }, { merge: true });
  return { success: true, storeId, isDev: Boolean(isDev) };
});

// ---------------------------------------------------------------------------
// Safe copies the database rules rely on (see firestore.rules):
//   stores/{storeId}/roster/{memberId}  what every team member may see of a
//                                       coworker (no pay, notes, permits,
//                                       history, contact details)
//   stores/{storeId}/logins/{uid}       the logins (owners, ops, bots) of a
//                                       store, for that store's staff
// tools/rebuild_projections.js fills them for data written before this.
// ---------------------------------------------------------------------------
const ROSTER_FIELDS = [
  "first_name", "last_name", "preferred_name", "title", "position", "designation",
  "additional_tags", "start_date", "end_date", "status", "store", "role", "is_ops_only",
  "certifications", "photo_url",
];
const LOGIN_FIELDS = [
  "first_name", "last_name", "email", "title", "role", "is_ops_only", "access_levels", "owned_stores",
];

function pick(data, fields) {
  const out = {};
  for (const f of fields) if (data[f] !== undefined) out[f] = data[f];
  return out;
}

function rosterEntry(data) {
  const entry = pick(data, ROSTER_FIELDS);
  // Only whether they show on the roster, not their other access levels.
  const levels = data.access_levels || {};
  if (levels["Appear in Roster"] !== undefined) entry.access_levels = { "Appear in Roster": levels["Appear in Roster"] === true };
  entry.updated_at = FieldValue.serverTimestamp();
  return entry;
}

async function syncRoster(storeId, memberId, after) {
  const ref = db.collection("stores").doc(storeId).collection("roster").doc(memberId);
  if (!after) return ref.delete();
  return ref.set(rosterEntry(after));
}

async function syncLogins(uid, before, after) {
  const was = new Set(Array.isArray(before && before.owned_stores) ? before.owned_stores.map(String) : []);
  const now = new Set(Array.isArray(after && after.owned_stores) ? after.owned_stores.map(String) : []);
  const writes = [];
  for (const storeId of was) {
    if (!now.has(storeId)) writes.push(db.collection("stores").doc(storeId).collection("logins").doc(uid).delete());
  }
  for (const storeId of now) {
    writes.push(
      db.collection("stores").doc(storeId).collection("logins").doc(uid)
        .set({ ...pick(after, LOGIN_FIELDS), updated_at: FieldValue.serverTimestamp() }),
    );
  }
  await Promise.all(writes);
}

/**
 * Automatically synchronize user email changes from Firestore users/{userId}
 * into Firebase Authentication so that sign-in uses the updated email
 * while preserving the user's password.
 */
exports.onUserWritten = onDocumentWritten(
  {
    document: "users/{userId}",
    region: "us-central1",
    maxInstances: 10,
  },
  async (event) => {
    if (!event.data) return;
    const before = event.data.before && event.data.before.exists ? event.data.before.data() : null;
    const after = event.data.after && event.data.after.exists ? event.data.after.data() : null;
    const userId = event.params.userId;

    try {
      await syncLogins(userId, before, after);
    } catch (e) {
      logger.error(`Login list sync failed for ${userId}`, e);
    }
    if (!after) return;

    const newEmail = (after.email || "").trim();
    const oldEmail = (before ? before.email || "" : "").trim();

    if (!newEmail || newEmail.toLowerCase() === oldEmail.toLowerCase()) return;

    logger.info(`Detected email change for user ${userId}: "${oldEmail}" -> "${newEmail}"`);

    const auth = getAuth();
    let authUser = null;

    // 1. Try finding by userId as Auth localId
    try {
      authUser = await auth.getUser(userId);
    } catch (err) {
      if (err.code !== "auth/user-not-found") {
        logger.error(`Error fetching user ${userId} from Auth:`, err);
      }
    }

    // 2. If not found by uid, try finding by oldEmail
    if (!authUser && oldEmail) {
      try {
        authUser = await auth.getUserByEmail(oldEmail);
      } catch (err) {
        if (err.code !== "auth/user-not-found") {
          logger.error(`Error fetching user by old email ${oldEmail}:`, err);
        }
      }
    }

    // 3. Update Firebase Auth user's email if found (password is preserved)
    if (authUser) {
      try {
        await auth.updateUser(authUser.uid, { email: newEmail });
        logger.info(`Successfully updated Firebase Auth email for UID ${authUser.uid} to ${newEmail} (password preserved)`);
      } catch (err) {
        logger.error(`Failed to update Auth email for UID ${authUser.uid}:`, err);
      }
    } else {
      logger.warn(`No Firebase Auth user found matching UID ${userId} or email ${oldEmail}`);
    }

    // 4. Also synchronize store-level user documents if owned_stores is present
    const ownedStores = Array.isArray(after.owned_stores) ? after.owned_stores : [];
    for (const storeId of ownedStores) {
      try {
        const storeUserRef = db.collection("stores").doc(String(storeId)).collection("users").doc(userId);
        const storeUserSnap = await storeUserRef.get();
        if (storeUserSnap.exists && storeUserSnap.get("email") !== newEmail) {
          await storeUserRef.update({ email: newEmail });
        }
      } catch (err) {
        logger.warn(`Failed to sync email to store ${storeId}/users/${userId}:`, err);
      }
    }
  }
);

/**
 * Automatically synchronize store user email changes from
 * stores/{storeId}/users/{memberId} into root users and Firebase Auth.
 */
exports.onStoreUserWritten = onDocumentWritten(
  {
    document: "stores/{storeId}/users/{memberId}",
    region: "us-central1",
    maxInstances: 10,
  },
  async (event) => {
    if (!event.data) return;
    const before = event.data.before && event.data.before.exists ? event.data.before.data() : null;
    const after = event.data.after && event.data.after.exists ? event.data.after.data() : null;
    const { storeId, memberId } = event.params;

    try {
      await syncRoster(storeId, memberId, after);
    } catch (e) {
      logger.error(`Roster sync failed for stores/${storeId}/users/${memberId}`, e);
    }
    if (!after) return;

    const newEmail = (after.email || "").trim();
    const oldEmail = (before ? before.email || "" : "").trim();

    if (!newEmail || newEmail.toLowerCase() === oldEmail.toLowerCase()) return;

    logger.info(`Detected store user email change in stores/${storeId}/users/${memberId}: "${oldEmail}" -> "${newEmail}"`);

    // Check if root users document exists with memberId
    const rootUserRef = db.collection("users").doc(memberId);
    const rootSnap = await rootUserRef.get();
    if (rootSnap.exists) {
      if (rootSnap.get("email") !== newEmail) {
        await rootUserRef.update({ email: newEmail, updated_at: FieldValue.serverTimestamp() });
      }
    } else {
      const querySnap = await db.collection("users")
        .where("storeId", "==", storeId)
        .where("userId", "==", memberId)
        .limit(1)
        .get();
      if (!querySnap.empty) {
        const targetDoc = querySnap.docs[0];
        if (targetDoc.get("email") !== newEmail) {
          await targetDoc.ref.update({ email: newEmail, updated_at: FieldValue.serverTimestamp() });
        }
      }
    }
  }
);

/**
 * HTTP endpoint allowing an authenticated user to change their account email.
 * Updates both Firebase Authentication and Firestore documents, keeping password intact.
 */
exports.changeUserEmail = onRequest({ cors: true, region: "us-central1" }, async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized: Missing bearer token" });
  }
  const idToken = authHeader.split("Bearer ")[1];
  let decoded;
  try {
    decoded = await getAuth().verifyIdToken(idToken);
  } catch (err) {
    return res.status(401).json({ error: "Unauthorized: Invalid token" });
  }

  const { newEmail } = req.body || {};
  if (!newEmail || typeof newEmail !== "string" || !newEmail.includes("@")) {
    return res.status(400).json({ error: "A valid email address is required" });
  }
  const cleanEmail = newEmail.trim().toLowerCase();
  const uid = decoded.uid;

  try {
    const auth = getAuth();
    await auth.updateUser(uid, { email: cleanEmail });

    // Update root users/{uid}
    const userRef = db.collection("users").doc(uid);
    await userRef.set(
      { email: cleanEmail, updated_at: FieldValue.serverTimestamp() },
      { merge: true }
    );

    // Update store documents
    const userDoc = await userRef.get();
    const ownedStores = userDoc.exists ? (userDoc.get("owned_stores") || []) : [];
    for (const sid of ownedStores) {
      try {
        const storeUserRef = db.collection("stores").doc(String(sid)).collection("users").doc(uid);
        const storeUserSnap = await storeUserRef.get();
        if (storeUserSnap.exists) {
          await storeUserRef.update({ email: cleanEmail });
        }
      } catch (_) {}
    }

    const storeId = userDoc.exists ? userDoc.get("storeId") : null;
    const memberId = userDoc.exists ? (userDoc.get("userId") || uid) : uid;
    if (storeId) {
      try {
        const storeUserRef = db.collection("stores").doc(String(storeId)).collection("users").doc(String(memberId));
        const storeUserSnap = await storeUserRef.get();
        if (storeUserSnap.exists) {
          await storeUserRef.update({ email: cleanEmail });
        }
      } catch (_) {}
    }

    return res.status(200).json({ success: true, email: cleanEmail });
  } catch (err) {
    logger.error(`changeUserEmail error for ${uid}:`, err);
    if (err.code === "auth/email-already-exists") {
      return res.status(409).json({ error: "This email address is already in use by another account." });
    }
    return res.status(500).json({ error: err.message || "Failed to update email address" });
  }
});

// ---------------------------------------------------------------------------
// Axis Optic: Axis Team's events go to Console (the developer app).
//
// Feedback isn't stored in this project: the Feedback page sends it to Axis
// Optic's `feedback` function. New logins and stores are reported to Axis
// Optic's reportAppEvent with a Google-signed identity token from this
// project's Cloud Functions service account (no shared secrets), and Console
// decides whether to push them (its Alerts settings).
// ---------------------------------------------------------------------------
const { onDocumentCreated } = require("firebase-functions/v2/firestore");

const REPORT_EVENT_URL = "https://us-central1-axis-optic-ce4f2.cloudfunctions.net/reportAppEvent";

/** A Google identity token from this function's service account, for `audience`. */
async function googleIdentityToken(audience) {
  const url =
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity" +
    `?format=full&audience=${encodeURIComponent(audience)}`;
  const r = await fetch(url, { headers: { "Metadata-Flavor": "Google" } });
  if (!r.ok) throw new Error(`metadata identity token: HTTP ${r.status}`);
  return r.text();
}

/** Sends an alert to Console. Never throws: a missed alert isn't worth failing over. */
async function reportToConsole(event, { title, body, data = {}, color = "#FF4C52" }) {
  try {
    const token = await googleIdentityToken(REPORT_EVENT_URL);
    const res = await fetch(REPORT_EVENT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ event, title, body, data, color }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) logger.warn(`Console event ${event}: HTTP ${res.status}`, await res.text());
  } catch (e) {
    logger.warn(`Console event ${event} not sent`, e);
  }
}

// Axis Team: a new login (/users/{uid}) was created.
exports.onAxisUserCreated = onDocumentCreated(
  { document: "users/{userId}", region: "us-central1", maxInstances: 2 },
  async (event) => {
    const userId = event.params.userId;
    const d = (event.data && event.data.data()) || {};
    const name = [d.first_name, d.last_name].filter((s) => s && String(s).trim()).join(" ");
    const who = name || d.email || "Someone";
    const role = d.role ? ` · ${d.role}` : "";
    await reportToConsole("new_user", {
      title: "🆕 New Axis Team login",
      body: `${who}${d.email && name ? ` (${d.email})` : ""}${role}`,
      data: { uid: userId },
    });
  },
);

// Axis Team: a new store was created.
exports.onAxisStoreCreated = onDocumentCreated(
  { document: "stores/{storeId}", region: "us-central1", maxInstances: 2 },
  async (event) => {
    const d = (event.data && event.data.data()) || {};
    await reportToConsole("new_store", {
      title: "🏪 New Axis Team store",
      body: `${d.name || event.params.storeId}${d.is_dev ? " (dev store)" : ""}`,
      data: { store_id: event.params.storeId },
    });
  },
);

// Console (Axis Optic's developer app): user admin and its sign-in (console.js).
Object.assign(exports, require("./console"));
