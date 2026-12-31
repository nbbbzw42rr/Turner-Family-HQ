// Optional notifications for messages, posts and chores. SOS alerts are separate and unaffected.
import { sendPush, createVapidKeys } from "./push.js";

export function withNotifications(app, digest) {
  return {
    async fetch(request, env, ctx) {
      const path = new URL(request.url).pathname;
      const mine = path.startsWith("/api/notify/");
      const watched = /^\/api\/(hub\/(post|message|comment|react)|chores|chores\/[^/]+\/complete)$/.test(path);
      if (request.method !== "POST" || !(mine || watched)) return app.fetch(request, env, ctx);

      const b = await request.clone().json().catch(() => ({}));
      const response = mine ? null : await app.fetch(request, env, ctx);
      try {
        if (response && !response.ok) return response;
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const user = await env.DB.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`).bind(await digest(token), Math.floor(Date.now() / 1000)).first();
        if (!user) return response || Response.json({ error: "Please log in" }, { status: 401 });
        await env.DB.batch([
          env.DB.prepare("CREATE TABLE IF NOT EXISTS notify_subs (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, messages INTEGER NOT NULL, posts INTEGER NOT NULL, chores INTEGER NOT NULL)"),
          env.DB.prepare("CREATE TABLE IF NOT EXISTS app_keys (id INTEGER PRIMARY KEY CHECK(id = 1), public_key TEXT NOT NULL, private_key TEXT NOT NULL)")
        ]);
        await env.DB.prepare("ALTER TABLE notify_subs ADD COLUMN calls INTEGER NOT NULL DEFAULT 1").run().catch(() => {});
        if (mine) return await settings(env, user, path, b);
        const job = send(env, user, path, b, new URL(request.url).origin).catch(() => {});
        if (ctx?.waitUntil) ctx.waitUntil(job); else await job;
      } catch {
        // A notification problem must never stop the message or chore being saved.
        if (mine) return Response.json({ error: "Notifications are not available right now" }, { status: 500 });
      }
      return response;
    }
  };
}

async function keys(env) {
  const read = () => env.DB.prepare("SELECT public_key AS publicKey, private_key AS privateKey FROM app_keys WHERE id = 1").first();
  let k = await read();
  if (k) return k;
  const made = await createVapidKeys();
  await env.DB.prepare("INSERT OR IGNORE INTO app_keys (id, public_key, private_key) VALUES (1, ?, ?)").bind(made.publicKey, made.privateKey).run();
  return read();
}

async function settings(env, user, path, b) {
  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);
  if (path === "/api/notify/key") return Response.json({ publicKey: (await keys(env)).publicKey });
  const endpoint = String(b.endpoint || "");
  if (path === "/api/notify/get") {
    return Response.json(await q("SELECT messages, posts, chores, calls FROM notify_subs WHERE endpoint = ? AND user_id = ?", endpoint, user.id).first() || {});
  }
  if (path === "/api/notify/set") {
    if (!b.messages && !b.posts && !b.chores && !b.calls) await q("DELETE FROM notify_subs WHERE endpoint = ?", endpoint).run();
    else {
      if (!endpoint.startsWith("https://") || !b.keys?.p256dh || !b.keys?.auth) return Response.json({ error: "Turn notifications on again" }, { status: 400 });
      await q("INSERT OR REPLACE INTO notify_subs (endpoint, user_id, p256dh, auth, messages, posts, chores, calls) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", endpoint, user.id, b.keys.p256dh, b.keys.auth, b.messages ? 1 : 0, b.posts ? 1 : 0, b.chores ? 1 : 0, b.calls ? 1 : 0).run();
    }
    return Response.json({ ok: true });
  }
  return Response.json({ error: "Route not found" }, { status: 404 });
}

async function send(env, user, path, b, origin) {
  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);
  const list = async (sql, ...a) => (await q(sql, ...a).all()).results.map(r => r.id);
  const everyone = () => list("SELECT id FROM users WHERE household_id = ?", user.household_id);
  const name = user.display_name;
  let type = "posts", to = [], title, url = "hub.html";

  if (path === "/api/hub/message") {
    type = "messages"; title = `New message from ${name}`;
    to = await list("SELECT user_id AS id FROM hub_members WHERE chat_id = ?", String(b.chat));
  } else if (path === "/api/hub/post") {
    title = `${name} shared a new post`; to = await everyone();
  } else if (path === "/api/hub/comment" || path === "/api/hub/react") {
    const react = path.endsWith("react");
    if (react && !await q("SELECT 1 FROM hub_reactions WHERE item_id = ? AND user_id = ?", String(b.postId), user.id).first()) return;
    title = `${name} ${react ? "reacted to" : "commented on"} your post`;
    to = await list("SELECT user_id AS id FROM hub_items WHERE id = ? AND household_id = ?", String(b.postId), user.household_id);
  } else {
    type = "chores"; url = "./";
    if (path === "/api/chores") { title = "You have a new chore"; to = [b.assignedTo]; }
    else { title = `${name} completed a chore`; to = await list("SELECT id FROM users WHERE household_id = ? AND role = 'dad'", user.household_id); }
  }

  const allowed = new Set(to.filter(id => id && id !== user.id));
  const { results } = await q(`SELECT n.* FROM notify_subs n JOIN users u ON u.id = n.user_id
    WHERE u.household_id = ? AND u.active = 1 AND n.${type} = 1`, user.household_id).all();
  const vapid = await keys(env);
  await Promise.all(results.filter(s => allowed.has(s.user_id)).map(async s => {
    // No message text is sent, so nothing private shows on a lock screen.
    const res = await sendPush(s, { title, body: "Tap to open.", tag: type, url, quiet: true }, vapid, origin);
    if (res.status === 404 || res.status === 410) await q("DELETE FROM notify_subs WHERE endpoint = ?", s.endpoint).run();
  }));
}
