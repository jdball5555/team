// Tests for firestore.rules: what Axis Team and Console do must be allowed,
// and the attacks below must be blocked. Run with `npm test` in this folder
// (needs Java for the Firestore emulator).
const fs = require("fs");
const path = require("path");
const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
const firebase = require("firebase/compat/app");
require("firebase/compat/firestore");
const FV = firebase.firestore.FieldValue;

const RULES = path.resolve(process.argv[2] || path.join(__dirname, "..", "firestore.rules"));
let env;
const results = [];

async function check(name, expectOk, fn) {
  try {
    if (expectOk) await assertSucceeds(fn());
    else await assertFails(fn());
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", name + "  ->  " + (e.message || e).toString().split("\n")[0]]);
  }
}

const as = (uid, claims = {}) =>
  env.authenticatedContext(uid, { email: `${uid}@test.com`, email_verified: true, ...claims }).firestore();

async function seed() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc("stores/s1").set({ name: "Store One" });
    await db.doc("stores/s2").set({ name: "Store Two" });
    await db.doc("stores/s1/settings/global_config").set({ schedule: true });
    await db.doc("stores/s2/settings/global_config").set({ schedule: true });
    await db.doc("stores/s1/users/m1").set({ first_name: "Tia", email: "tm1@test.com", title: "Team Member", pay: 15 });
    await db.doc("stores/s1/users/m2").set({ first_name: "Max", email: "newbie@test.com", title: "Team Member", pay: 15 });
    await db.doc("stores/s1/time_off_requests/t1").set({ user_id: "m1", status: "pending" });
    await db.doc("stores/s1/time_off_requests/t2").set({ user_id: "m2", status: "pending" });
    await db.doc("stores/s1/time_off_requests/t3").set({ user_id: "m1", status: "approved" });
    await db.doc("stores/s1/time_off_requests/t4").set({ user_id: "m2", status: "pending" });
    await db.doc("stores/s1/schedule_days/d1/shifts/sh1").set({ user_id: "m1", store_id: "s1" });
    await db.doc("stores/s2/schedule_days/d1/shifts/sh2").set({ user_id: "x9", store_id: "s2" });
    await db.doc("users/dev").set({ role: "developer", email: "dev@test.com" });
    await db.doc("users/owner1").set({ role: "owner", owned_stores: ["s1"], email: "owner1@test.com" });
    await db.doc("users/owner2").set({ role: "owner", owned_stores: ["s2"], email: "owner2@test.com" });
    await db.doc("users/ops1").set({ owned_stores: ["s1"], is_ops_only: true, email: "ops1@test.com", access_levels: {} });
    await db.doc("users/tm1").set({ role: "team_member", storeId: "s1", userId: "m1", email: "tm1@test.com", needs_password_reset: true });
    await db.doc("users/owner1/dashboards/all").set({ items: [] });
    // Leaders: team members with access levels on their record.
    await db.doc("stores/s1/users/m3").set({ first_name: "Lee", email: "lead1@test.com", pay: 20, access_levels: { "Access Schedule": true, "Access Team Members": true } });
    await db.doc("users/lead1").set({ role: "team_member", storeId: "s1", userId: "m3", email: "lead1@test.com" });
    await db.doc("stores/s1/users/m4").set({ first_name: "Bo", email: "board1@test.com", access_levels: { "Access Shift Board": true } });
    await db.doc("users/board1").set({ role: "team_member", storeId: "s1", userId: "m4", email: "board1@test.com" });
    await db.doc("stores/s1/users/m5").set({ first_name: "Mo", email: "mgmt1@test.com", access_levels: { "Access Management": true } });
    await db.doc("users/mgmt1").set({ role: "team_member", storeId: "s1", userId: "m5", email: "mgmt1@test.com" });
    await db.doc("users/bot1").set({ role: "bot", owned_stores: ["s1"], email: "bot1@test.com" });
    // Safe copies the functions keep in step.
    await db.doc("stores/s1/roster/m1").set({ first_name: "Tia", title: "Team Member" });
    await db.doc("stores/s1/roster/m2").set({ first_name: "Max", title: "Team Member" });
    await db.doc("stores/s1/logins/owner1").set({ role: "owner", owned_stores: ["s1"] });
    await db.doc("stores/s1/logins/ops1").set({ owned_stores: ["s1"], is_ops_only: true });
    await db.doc("stores/s2/logins/owner2").set({ role: "owner", owned_stores: ["s2"] });
    // HR and private things.
    await db.doc("stores/s1/employee_infractions/e1").set({ user_id: "m2", note: "late" });
    await db.doc("stores/s1/training_progress/m2").set({ step: 1 });
    await db.doc("stores/s1/active_availability/m2").set({ mon: [] });
    await db.doc("stores/s1/schedule_boards/b1/days/d1/shifts/x1").set({ user_id: "m2", store_id: "s1" });
    await db.doc("stores/s1/portal_links/p1").set({ url: "https://example.com" });
  });
}

async function main() {
  env = await initializeTestEnvironment({
    projectId: "demo-axis-team",
    firestore: { rules: fs.readFileSync(RULES, "utf8") },
  });
  await seed();

  const anon = env.unauthenticatedContext().firestore();
  const stranger = as("stranger");
  const C = as("console-dev", { developer: true });
  const D = as("dev");
  const O1 = as("owner1");
  const O2 = as("owner2");
  const OPS = as("ops1");
  const TM = as("tm1");
  const NEW = as("newbie");
  const LEAD = as("lead1");
  const BOARD = as("board1");
  const MGMT = as("mgmt1");
  const BOT = as("bot1");

  // ------------------------------------------------------------ allowed
  // Console (Axis Optic) and the developer login
  await check("console lists all stores", true, () => C.collection("stores").get());
  await check("console reads a store's settings", true, () => C.doc("stores/s2/settings/global_config").get());
  await check("console creates a store", true, () => C.doc("stores/s3").set({ name: "New" }));
  await check("console creates an owner login for a store", true, () => C.doc("users/owner3").set({ role: "owner", owned_stores: ["s3"], email: "o3@test.com" }));
  await check("console counts logins", true, () => C.collection("users").get());
  await check("developer login lists all stores", true, () => D.collection("stores").get());
  await check("developer login writes any store", true, () => D.doc("stores/s2/settings/global_config").set({ schedule: false }, { merge: true }));

  // Owner of s1
  await check("owner reads own store", true, () => O1.doc("stores/s1").get());
  await check("owner renames own store", true, () => O1.doc("stores/s1").set({ name: "Renamed" }, { merge: true }));
  await check("owner reads own store's team", true, () => O1.collection("stores/s1/users").get());
  await check("owner changes settings", true, () => O1.doc("stores/s1/settings/global_config").set({ schedule: false }, { merge: true }));
  await check("owner writes a shift", true, () => O1.doc("stores/s1/schedule_days/d1/shifts/sh9").set({ user_id: "m2", store_id: "s1" }));
  await check("owner approves time off", true, () => O1.doc("stores/s1/time_off_requests/t4").update({ status: "approved" }));
  await check("owner lists the store's logins", true, () => O1.collection("stores/s1/logins").get());
  await check("owner reads a login of their store", true, () => O1.doc("users/ops1").get());
  await check("owner sets an ops user's access", true, () => O1.doc("users/ops1").update({ "access_levels.Schedule": true }));
  await check("owner sets own 'Appear in Roster'", true, () => O1.doc("users/owner1").update({ "access_levels.Appear in Roster": true }));
  await check("owner creates a team member login", true, () => O1.doc("users/tmNew").set({ role: "team_member", storeId: "s1", userId: "m2", email: "x@test.com", needs_password_reset: true }));
  await check("owner creates an ops login", true, () => O1.doc("users/opsNew").set({ owned_stores: ["s1"], is_ops_only: true, email: "y@test.com", needs_password_reset: true }));
  await check("owner creates a bot", true, () => O1.doc("users/botNew").set({ role: "bot", owned_stores: ["s1"], email: "z@test.com" }));
  await check("owner saves own dashboard", true, () => O1.doc("users/owner1/dashboards/s1").set({ items: [] }));
  await check("owner reads own dashboard", true, () => O1.doc("users/owner1/dashboards/all").get());
  await check("owner looks up a member's shifts", true, () => O1.collectionGroup("shifts").where("user_id", "==", "m1").get());
  await check("owner schedules a promotion push", true, () => O1.collection("notifications").add({ type: "promotion", store_id: "s1", member_id: "m1" }));
  await check("owner changes own name", true, () => O1.doc("users/owner1").set({ first_name: "Dave" }, { merge: true }));
  await check("sign-in finds a login by its email", true, () => O1.collection("users").where("email", "==", "owner1@test.com").get());
  await check("ops leader works in their store", true, () => OPS.doc("stores/s1/settings/global_config").get());
  await check("owner gives a team member access levels", true, () => O1.doc("stores/s1/users/m2").update({ "access_levels.Access Schedule": true, "access_levels.Appear in Roster": true }));
  await check("ops leader gives a team member access levels", true, () => OPS.doc("stores/s1/users/m1").update({ "access_levels.Access Shift Board": true }));
  await check("owner creates a login for a team member", true, () => O1.doc("users/tmNew2").set({ role: "team_member", storeId: "s1", userId: "m1", email: "tm1b@test.com", needs_password_reset: true }));

  // Team member m1 of s1 (login tm1)
  await check("member reads own store", true, () => TM.doc("stores/s1").get());
  await check("member reads the roster", true, () => TM.collection("stores/s1/roster").get());
  await check("member reads own full record", true, () => TM.doc("stores/s1/users/m1").get());
  await check("member reads store settings", true, () => TM.doc("stores/s1/settings/global_config").get());
  await check("member reads portal links", true, () => TM.collection("stores/s1/portal_links").get());
  await check("member lists own time off", true, () => TM.collection("stores/s1/time_off_requests").where("user_id", "==", "m1").get());
  await check("member reads a shift board", true, () => TM.doc("stores/s1/schedule_boards/b1/days/d1/shifts/x1").get());
  await check("member reads the schedule", true, () => TM.doc("stores/s1/schedule_days/d1/shifts/sh1").get());
  await check("member asks for time off", true, () => TM.collection("stores/s1/time_off_requests").add({ user_id: "m1", status: "pending", start_date: "x" }));
  await check("member takes back a pending request", true, () => TM.doc("stores/s1/time_off_requests/t1").delete());
  await check("member saves phone for pushes", true, () => TM.doc("stores/s1/users/m1").update({ fcm_tokens: FV.arrayUnion("tok"), notifications_enabled: true }));
  await check("member sets availability", true, () => TM.doc("stores/s1/active_availability/m1").set({ mon: [] }));
  await check("member saves availability on their record", true, () => TM.doc("stores/s1/users/m1").update({ active_availability: { mon: [] } }));
  await check("member marks promotion seen", true, () => TM.doc("stores/s1/users/m1").update({ "promotion.seen": true }));
  await check("member finds own shifts", true, () => TM.collectionGroup("shifts").where("user_id", "==", "m1").get());
  await check("member reads own login", true, () => TM.doc("users/tm1").get());
  await check("member finishes setting password", true, () => TM.doc("users/tm1").update({ needs_password_reset: false }));
  await check("member changes own name", true, () => TM.doc("users/tm1").set({ first_name: "T" }, { merge: true }));
  await check("invited member creates own login", true, () => NEW.doc("users/newbie").set({ role: "team_member", storeId: "s1", userId: "m2", email: "newbie@test.com", first_name: "Max", last_name: "M" }));

  // Leaders (team members with access levels)
  await check("team leader reads full team records", true, () => LEAD.collection("stores/s1/users").get());
  await check("team leader reads a coworker's pay", true, () => LEAD.doc("stores/s1/users/m2").get());
  await check("team leader edits a coworker's record", true, () => LEAD.doc("stores/s1/users/m2").update({ title: "Trainer" }));
  await check("team leader reads HR records", true, () => LEAD.collection("stores/s1/employee_infractions").get());
  await check("schedule leader writes a shift", true, () => LEAD.doc("stores/s1/schedule_days/d1/shifts/sh5").set({ user_id: "m2", store_id: "s1" }));
  await check("schedule leader saves schedule requests", true, () => LEAD.doc("stores/s1/settings/schedule_requests").set({ weeks: {} }, { merge: true }));
  await check("schedule leader answers time off", true, () => LEAD.doc("stores/s1/time_off_requests/t2").update({ status: "approved" }));
  await check("schedule leader lists all time off", true, () => LEAD.collection("stores/s1/time_off_requests").get());
  await check("schedule leader sets someone's availability", true, () => LEAD.doc("stores/s1/active_availability/m2").set({ tue: [] }));
  await check("shift board leader edits the board", true, () => BOARD.doc("stores/s1/schedule_boards/b1/days/d1/shifts/x2").set({ user_id: "m1" }));
  await check("management leader changes settings", true, () => MGMT.doc("stores/s1/settings/global_config").set({ schedule: true }, { merge: true }));
  await check("management leader adds a portal link", true, () => MGMT.collection("stores/s1/portal_links").add({ url: "https://x.test" }));
  await check("bot reads its store", true, () => BOT.doc("stores/s1/settings/global_config").get());
  await check("bot reads the team", true, () => BOT.collection("stores/s1/users").get());

  // ------------------------------------------------------------ blocked
  await check("BLOCK signed-out read of a store", false, () => anon.doc("stores/s1").get());
  await check("BLOCK signed-out read of the team", false, () => anon.collection("stores/s1/users").get());
  await check("BLOCK signed-out read of logins", false, () => anon.collection("users").get());
  await check("BLOCK signed-out write", false, () => anon.doc("stores/s1/settings/global_config").set({ x: 1 }));
  await check("BLOCK stranger reads a store", false, () => stranger.doc("stores/s1").get());
  await check("BLOCK stranger lists stores", false, () => stranger.collection("stores").get());
  await check("BLOCK stranger lists logins", false, () => stranger.collection("users").get());
  await check("BLOCK stranger makes self an owner", false, () => stranger.doc("users/stranger").set({ role: "owner", owned_stores: ["s1"] }));
  await check("BLOCK stranger claims someone's team record", false, () => stranger.doc("users/stranger").set({ role: "team_member", storeId: "s1", userId: "m1", email: "stranger@test.com" }));
  await check("BLOCK owner reads another owner's store", false, () => O1.doc("stores/s2").get());
  await check("BLOCK owner reads another store's settings", false, () => O1.doc("stores/s2/settings/global_config").get());
  await check("BLOCK owner writes another store", false, () => O1.doc("stores/s2/settings/global_config").set({ x: 1 }));
  await check("BLOCK owner lists every store", false, () => O1.collection("stores").get());
  await check("BLOCK owner creates a store", false, () => O1.doc("stores/s9").set({ name: "x" }));
  await check("BLOCK owner gives self another store", false, () => O1.doc("users/owner1").update({ owned_stores: ["s1", "s2"] }));
  await check("BLOCK owner makes a login for another store", false, () => O1.doc("users/evil").set({ owned_stores: ["s2"] }));
  await check("BLOCK owner makes a developer", false, () => O1.doc("users/evil2").set({ role: "developer", owned_stores: ["s1"] }));
  await check("BLOCK owner edits another store's owner", false, () => O1.doc("users/owner2").update({ first_name: "x" }));
  await check("BLOCK owner deletes another store's owner", false, () => O1.doc("users/owner2").delete());
  await check("BLOCK owner reads someone else's dashboard", false, () => O1.doc("users/owner2/dashboards/all").get());
  await check("BLOCK ops leader lists every store", false, () => OPS.collection("stores").get());
  await check("BLOCK member changes settings", false, () => TM.doc("stores/s1/settings/global_config").set({ x: 1 }));
  await check("BLOCK member changes own title or pay", false, () => TM.doc("stores/s1/users/m1").update({ title: "Director", pay: 99 }));
  await check("BLOCK member edits a coworker", false, () => TM.doc("stores/s1/users/m2").update({ fcm_tokens: ["x"] }));
  await check("BLOCK member asks time off for a coworker", false, () => TM.collection("stores/s1/time_off_requests").add({ user_id: "m2", status: "pending" }));
  await check("BLOCK member approves own time off", false, () => TM.collection("stores/s1/time_off_requests").add({ user_id: "m1", status: "approved" }));
  await check("BLOCK member deletes a coworker's request", false, () => TM.doc("stores/s1/time_off_requests/t2").delete());
  await check("BLOCK member deletes an answered request", false, () => TM.doc("stores/s1/time_off_requests/t3").delete());
  await check("BLOCK member sets a coworker's availability", false, () => TM.doc("stores/s1/active_availability/m2").set({}));
  await check("BLOCK member reads another store", false, () => TM.doc("stores/s2").get());
  await check("BLOCK member lists coworkers' shifts everywhere", false, () => TM.collectionGroup("shifts").where("user_id", "==", "m2").get());
  await check("BLOCK member lists logins", false, () => TM.collection("users").get());
  await check("BLOCK member reads the owner's login", false, () => TM.doc("users/owner1").get());
  await check("BLOCK member promotes self", false, () => TM.doc("users/tm1").update({ role: "owner", owned_stores: ["s1"] }));
  await check("BLOCK member moves to another store", false, () => TM.doc("users/tm1").update({ storeId: "s2" }));
  await check("BLOCK member stores a password", false, () => TM.doc("users/tm1").update({ password: "hunter2" }));
  await check("BLOCK member schedules pushes", false, () => TM.collection("notifications").add({ type: "promotion" }));
  await check("BLOCK reading scheduled pushes", false, () => O1.collection("notifications").get());
  await check("BLOCK member reads full team records", false, () => TM.collection("stores/s1/users").get());
  await check("BLOCK member reads a coworker's pay", false, () => TM.doc("stores/s1/users/m2").get());
  await check("BLOCK member reads HR records", false, () => TM.collection("stores/s1/employee_infractions").get());
  await check("BLOCK member reads training reviews", false, () => TM.doc("stores/s1/training_progress/m2").get());
  await check("BLOCK member lists everyone's time off", false, () => TM.collection("stores/s1/time_off_requests").get());
  await check("BLOCK member reads a coworker's availability", false, () => TM.doc("stores/s1/active_availability/m2").get());
  await check("BLOCK member reads the store's logins", false, () => TM.collection("stores/s1/logins").get());
  await check("BLOCK member writes a shift", false, () => TM.doc("stores/s1/schedule_days/d1/shifts/sh6").set({ user_id: "m1" }));
  await check("BLOCK member edits the roster copy", false, () => TM.doc("stores/s1/roster/m1").update({ title: "Director" }));
  await check("BLOCK member adds a portal link", false, () => TM.collection("stores/s1/portal_links").add({ url: "x" }));
  await check("BLOCK member gives self access levels", false, () => TM.doc("stores/s1/users/m1").update({ access_levels: { "Access Team Members": true } }));
  await check("BLOCK leader raises own access", false, () => LEAD.doc("stores/s1/users/m3").update({ access_levels: { "Access Management": true } }));
  await check("BLOCK leader hands out access levels", false, () => LEAD.doc("stores/s1/users/m2").update({ access_levels: { "Access Schedule": true } }));
  await check("BLOCK leader changes store settings", false, () => LEAD.doc("stores/s1/settings/global_config").set({ x: 1 }, { merge: true }));
  await check("BLOCK shift board leader writes the schedule", false, () => BOARD.doc("stores/s1/schedule_days/d1/shifts/sh7").set({ user_id: "m1" }));
  await check("BLOCK shift board leader reads pay", false, () => BOARD.doc("stores/s1/users/m2").get());
  await check("BLOCK management leader reads pay", false, () => MGMT.doc("stores/s1/users/m2").get());
  await check("BLOCK owner gives access in another store", false, () => O1.doc("stores/s2/users/x").set({ access_levels: { "Access Team Members": true } }));
  await check("BLOCK bot gives access levels", false, () => BOT.doc("stores/s1/users/m2").update({ "access_levels.Access Team Members": true }));
  await check("BLOCK bot changes anything", false, () => BOT.doc("stores/s1/settings/global_config").set({ x: 1 }, { merge: true }));
  await check("BLOCK bot creates a login", false, () => BOT.doc("users/botmade").set({ owned_stores: ["s1"] }));
  await check("BLOCK owner lists every login", false, () => O1.collection("users").get());
  await check("BLOCK owner lists logins by store", false, () => O1.collection("users").where("owned_stores", "array-contains", "s1").get());
  await check("BLOCK owner reads another store's owner login", false, () => O1.doc("users/owner2").get());
  await check("BLOCK owner reads another store's login list", false, () => O1.collection("stores/s2/logins").get());
  await check("BLOCK unknown collection", false, () => O1.collection("anything").add({ a: 1 }));
  await check("BLOCK fake console token without the claim", false, () => as("console-dev").collection("stores").get());

  await env.cleanup();
  const fails = results.filter((r) => r[0] === "FAIL");
  for (const r of results) console.log(r[0], r[1]);
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
  process.exit(fails.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
