// All /api/sos/ routes. The tables are created automatically on first use.
import { createVapidKeys, sendPush } from "./push.js";

const TABLES = [
  `CREATE TABLE IF NOT EXISTS app_keys (id INTEGER PRIMARY KEY CHECK(id = 1), public_key TEXT NOT NULL, private_key TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, p256dh TEXT NOT NULL, auth TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sos_settings (household_id TEXT PRIMARY KEY, dad_phone TEXT NOT NULL DEFAULT '', emergency_number TEXT NOT NULL DEFAULT '999')`,
  `CREATE TABLE IF NOT EXISTS sos_alerts (id TEXT PRIMARY KEY, household_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, latitude REAL, longitude REAL, accuracy REAL, created_at INTEGER NOT NULL, seen_at INTEGER, notified INTEGER NOT NULL DEFAULT 0)`
];

const now = () => Math.floor(Date.now() / 1000);

async function vapidKeys(env) {
  const read = () => env.DB.prepare(
    "SELECT public_key AS publicKey, private_key AS privateKey FROM app_keys WHERE id = 1").first();
  let keys = await read();
  if (keys) return keys;
  const made = await createVapidKeys();
  await env.DB.prepare("INSERT OR IGNORE INTO app_keys (id, public_key, private_key) VALUES (1, ?, ?)")
    .bind(made.publicKey, made.privateKey).run();
  return read();
}

// Returns how many of Dad's devices the push service accepted.
async function notifyDad(env, householdId, payload, subject) {
  const { results } = await env.DB.prepare(`
    SELECT p.* FROM push_subscriptions p JOIN users u ON u.id = p.user_id
    WHERE u.household_id = ? AND u.role = 'dad' AND u.active = 1
  `).bind(householdId).all();
  if (!results.length) return 0;
  const keys = await vapidKeys(env);
  const sent = await Promise.all(results.map(async sub => {
    try {
      const res = await sendPush(sub, payload, keys, subject);
      if (res.status === 404 || res.status === 410) {
        await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(sub.endpoint).run();
      }
      return res.ok ? 1 : 0;
    } catch {
      return 0;
    }
  }));
  return sent.reduce((a, b) => a + b, 0);
}

function readLocation(b) {
  const { latitude, longitude, accuracy } = b || {};
  if (typeof latitude !== "number" || typeof longitude !== "number" ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude, accuracy: typeof accuracy === "number" ? accuracy : null };
}

export async function handleSos(request, env, user, path, b, json) {
  await env.DB.batch(TABLES.map(sql => env.DB.prepare(sql)));
  const method = request.method;
  const isDad = user.role === "dad";
  const subject = new URL(request.url).origin;

  if (path === "/api/sos/settings" && method === "GET") {
    const row = await env.DB.prepare("SELECT dad_phone, emergency_number FROM sos_settings WHERE household_id = ?")
      .bind(user.household_id).first();
    return json(row || { dad_phone: "", emergency_number: "999" });
  }

  if (path === "/api/sos/settings" && method === "POST") {
    if (!isDad) return json({ error: "Dad account required" }, 403);
    const clean = v => String(v || "").replace(/[^\d+]/g, "").slice(0, 20);
    await env.DB.prepare(`
      INSERT INTO sos_settings (household_id, dad_phone, emergency_number) VALUES (?, ?, ?)
      ON CONFLICT(household_id) DO UPDATE SET dad_phone = excluded.dad_phone, emergency_number = excluded.emergency_number
    `).bind(user.household_id, clean(b.dadPhone), clean(b.emergencyNumber) || "999").run();
    return json({ ok: true });
  }

  if (path === "/api/sos/key" && method === "GET") {
    return json({ publicKey: (await vapidKeys(env)).publicKey });
  }

  if (path === "/api/sos/subscribe" && method === "POST") {
    if (!isDad) return json({ error: "Dad account required" }, 403);
    const { endpoint, keys } = b;
    if (!String(endpoint).startsWith("https://") || !keys?.p256dh || !keys?.auth) {
      return json({ error: "Invalid subscription" }, 400);
    }
    await env.DB.prepare("INSERT OR REPLACE INTO push_subscriptions (endpoint, user_id, p256dh, auth) VALUES (?, ?, ?, ?)")
      .bind(endpoint, user.id, keys.p256dh, keys.auth).run();
    return json({ ok: true });
  }

  if (path === "/api/sos/unsubscribe" && method === "POST") {
    await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?")
      .bind(String(b.endpoint || ""), user.id).run();
    return json({ ok: true });
  }

  if (path === "/api/sos/test" && method === "POST") {
    if (!isDad) return json({ error: "Dad account required" }, 403);
    const notified = await notifyDad(env, user.household_id,
      { title: "Test alert", body: "SOS notifications are working on this device." }, subject);
    return json({ notified });
  }

  // Child sends an SOS. Retrying with the same id never creates a duplicate.
  if (path === "/api/sos/alerts" && method === "POST") {
    if (isDad) return json({ error: "SOS is for child accounts" }, 403);
    const id = String(b.id || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Invalid alert" }, 400);
    const loc = readLocation(b.location);
    await env.DB.prepare(`
      INSERT OR IGNORE INTO sos_alerts (id, household_id, user_id, latitude, longitude, accuracy, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(id, user.household_id, user.id, loc?.latitude ?? null, loc?.longitude ?? null, loc?.accuracy ?? null, now()).run();
    const alert = await env.DB.prepare("SELECT * FROM sos_alerts WHERE id = ? AND user_id = ?").bind(id, user.id).first();
    if (!alert) return json({ error: "Invalid alert" }, 400);
    let notified = alert.notified;
    if (!notified) {
      notified = await notifyDad(env, user.household_id, {
        title: `SOS from ${user.display_name}`,
        body: alert.latitude === null ? "Open the app now. Location not received yet." : "Open the app now to see their location.",
        tag: id
      }, subject);
      await env.DB.prepare("UPDATE sos_alerts SET notified = ? WHERE id = ?").bind(notified, id).run();
    }
    return json({ ok: true, notified }, 201);
  }

  const match = path.match(/^\/api\/sos\/alerts\/([^/]+)(\/location|\/seen)?$/);

  // The single location ping, when it arrives after the alert.
  if (match && match[2] === "/location" && method === "POST") {
    const loc = readLocation(b);
    if (!loc) return json({ error: "Invalid location" }, 400);
    const result = await env.DB.prepare(`
      UPDATE sos_alerts SET latitude = ?, longitude = ?, accuracy = ?
      WHERE id = ? AND user_id = ? AND latitude IS NULL
    `).bind(loc.latitude, loc.longitude, loc.accuracy, match[1], user.id).run();
    if (result.meta.changes) {
      await notifyDad(env, user.household_id,
        { title: `Location for ${user.display_name}'s SOS`, body: "Open the app to see the map.", tag: match[1] }, subject);
    }
    return json({ ok: true });
  }

  if (match && match[2] === "/seen" && method === "POST") {
    if (!isDad) return json({ error: "Dad account required" }, 403);
    await env.DB.prepare("UPDATE sos_alerts SET seen_at = ? WHERE id = ? AND household_id = ? AND seen_at IS NULL")
      .bind(now(), match[1], user.household_id).run();
    return json({ ok: true });
  }

  if (match && !match[2] && method === "GET") {
    const row = await env.DB.prepare("SELECT seen_at FROM sos_alerts WHERE id = ? AND user_id = ?")
      .bind(match[1], user.id).first();
    return row ? json({ seen: row.seen_at !== null }) : json({ error: "Not found" }, 404);
  }

  if (path === "/api/sos/alerts" && method === "GET") {
    if (!isDad) return json({ error: "Dad account required" }, 403);
    const { results } = await env.DB.prepare(`
      SELECT a.id, a.latitude, a.longitude, a.accuracy, a.created_at, u.display_name
      FROM sos_alerts a JOIN users u ON u.id = a.user_id
      WHERE a.household_id = ? AND a.seen_at IS NULL ORDER BY a.created_at DESC
    `).bind(user.household_id).all();
    return json({ alerts: results });
  }

  return json({ error: "Route not found" }, 404);
}
