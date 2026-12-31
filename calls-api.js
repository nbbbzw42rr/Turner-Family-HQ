// Audio and video calls, up to 4 people. The server only passes setup messages; audio and video are not stored.
import { sendPush } from "./push.js";

export function withCalls(app, digest) {
  return { async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/call/")) return app.fetch(request, env, ctx);
    const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);
    const all = async (sql, ...a) => (await q(sql, ...a).all()).results;
    const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const me = await q("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1", await digest(token), Math.floor(Date.now() / 1000)).first();
    if (!me) return Response.json({ error: "Please log in" }, { status: 401 });
    await env.DB.batch([
      "CREATE TABLE IF NOT EXISTS call_rooms (id TEXT PRIMARY KEY, household_id TEXT NOT NULL, video INTEGER NOT NULL, caller TEXT NOT NULL, created_at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS call_people (room_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, state TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY(room_id, user_id))",
      "CREATE TABLE IF NOT EXISTS call_signals (seq INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL, data TEXT NOT NULL)"
    ].map(s => env.DB.prepare(s)));
    const b = await request.json().catch(() => ({}));
    const route = url.pathname.slice(10), now = Date.now();
    const bad = m => Response.json({ error: m }, { status: 400 });

    if (route === "people") {
      // Custom groups are the named group chats in Family Hub.
      const groups = await all(`SELECT c.name, group_concat(m.user_id) AS ids FROM hub_chats c JOIN hub_members m ON m.chat_id = c.id JOIN users u ON u.id = m.user_id
        WHERE c.name != '' AND u.active = 1 AND c.id IN (SELECT chat_id FROM hub_members WHERE user_id = ?) GROUP BY c.id`, me.id).catch(() => []);
      return Response.json({ groups: groups.map(g => ({ name: g.name, ids: g.ids.split(",").filter(i => i !== me.id) })),
        people: await all("SELECT id, display_name AS name FROM users WHERE household_id = ? AND active = 1 AND id != ?", me.household_id, me.id) });
    }

    if (route === "ice") {
      let iceServers = [{ urls: "stun:stun.cloudflare.com:3478" }];
      if (env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN) {
        const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
          method: "POST", headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, "Content-Type": "application/json" }, body: '{"ttl":14400}' }).catch(() => null);
        if (r?.ok) iceServers = [(await r.json()).iceServers].flat();
      }
      return Response.json({ iceServers });
    }

    if (route === "start") {
      const ids = [];
      for (const id of new Set(Array.isArray(b.members) ? b.members : [])) {
        if (id !== me.id && await q("SELECT 1 FROM users WHERE id = ? AND household_id = ? AND active = 1", id, me.household_id).first()) ids.push(id);
      }
      if (!ids.length) return bad("Pick someone to call");
      if (ids.length > (b.video ? 3 : 7)) return bad("Video calls hold 4 people, audio calls 8");
      const room = crypto.randomUUID();
      await env.DB.batch([q("INSERT INTO call_rooms VALUES (?, ?, ?, ?, ?)", room, me.household_id, b.video ? 1 : 0, me.id, now),
        q("INSERT INTO call_people VALUES (?, ?, 'in', ?)", room, me.id, now),
        ...ids.map(id => q("INSERT INTO call_people VALUES (?, ?, 'invited', 0)", room, id))]);
      const ring = async () => {
        const vapid = await q("SELECT public_key AS publicKey, private_key AS privateKey FROM app_keys WHERE id = 1").first();
        if (!vapid) return;
        const subs = await all(`SELECT * FROM notify_subs WHERE calls = 1 AND user_id IN (${ids.map(() => "?").join()})`, ...ids);
        // Buzz again every 7 seconds until they answer or the caller hangs up.
        for (let n = 0; n < 4; n++) {
          if (n) await new Promise(done => setTimeout(done, 7000));
          if (!await q("SELECT 1 FROM call_people WHERE room_id = ? AND user_id = ? AND state = 'in'", room, me.id).first()) return;
          const waiting = (await all("SELECT user_id FROM call_people WHERE room_id = ? AND state = 'invited'", room)).map(r => r.user_id);
          await Promise.all(subs.filter(s => waiting.includes(s.user_id)).map(s => sendPush(s, { title: `📞 ${me.display_name} is calling`, body: "Tap to answer.", tag: room, url: "call.html?room=" + room }, vapid, url.origin))).catch(() => {});
        }
      };
      const job = ring().catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(job); else await job;
      return Response.json({ room });
    }

    if (route === "incoming") {
      return Response.json({ call: await q(`SELECT r.id, r.video, u.display_name AS name FROM call_people p JOIN call_rooms r ON r.id = p.room_id JOIN users u ON u.id = r.caller
        WHERE p.user_id = ? AND p.state = 'invited' AND r.created_at > ? AND EXISTS(SELECT 1 FROM call_people c WHERE c.room_id = r.id AND c.state = 'in' AND c.seen_at > ?)
        ORDER BY r.created_at DESC LIMIT 1`, me.id, now - 60000, now - 15000).first() });
    }

    // Everything below needs an invitation to this call.
    const room = await q("SELECT r.* FROM call_rooms r JOIN call_people p ON p.room_id = r.id WHERE r.id = ? AND p.user_id = ? AND r.household_id = ?", String(b.room), me.id, me.household_id).first();
    if (!room) return bad("Call not found");
    if (route === "leave") {
      await q("UPDATE call_people SET state = 'left' WHERE room_id = ? AND user_id = ?", room.id, me.id).run();
      await q("DELETE FROM call_signals WHERE room_id = ? AND (from_id = ? OR to_id = ?)", room.id, me.id, me.id).run();
    } else if (route === "signal") {
      if (!await q("SELECT 1 FROM call_people WHERE room_id = ? AND user_id = ?", room.id, String(b.to)).first()) return bad("Not in this call");
      await q("INSERT INTO call_signals (room_id, from_id, to_id, data) VALUES (?, ?, ?, ?)", room.id, me.id, b.to, JSON.stringify(b.data).slice(0, 60000)).run();
    } else if (route === "poll") {
      await q("UPDATE call_people SET state = 'in', seen_at = ? WHERE room_id = ? AND user_id = ?", now, room.id, me.id).run();
      const people = await all("SELECT p.user_id AS id, u.display_name AS name, CASE WHEN p.state = 'in' AND p.seen_at < ? THEN 'left' ELSE p.state END AS state FROM call_people p JOIN users u ON u.id = p.user_id WHERE p.room_id = ?", now - 15000, room.id);
      const signals = await all("SELECT seq, from_id AS sender, data FROM call_signals WHERE room_id = ? AND to_id = ? AND seq > ? ORDER BY seq", room.id, me.id, Number(b.after) || 0);
      return Response.json({ me: me.id, video: !!room.video, age: now - room.created_at, people, signals });
    } else return bad("Route not found");
    return Response.json({ ok: true });
  } };
}
