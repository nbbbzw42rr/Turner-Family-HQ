// Family Hub: feed and chats. Tables are created on first use.
const T = [
 "CREATE TABLE IF NOT EXISTS hub_items (id TEXT PRIMARY KEY, household_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, chat_id TEXT, text TEXT NOT NULL, image_key TEXT, created_at INTEGER NOT NULL)",
 "CREATE TABLE IF NOT EXISTS hub_reactions (item_id TEXT NOT NULL REFERENCES hub_items(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, emoji TEXT NOT NULL, PRIMARY KEY(item_id, user_id))",
 "CREATE TABLE IF NOT EXISTS hub_comments (id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES hub_items(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, text TEXT NOT NULL, created_at INTEGER NOT NULL)",
 "CREATE TABLE IF NOT EXISTS hub_chats (id TEXT PRIMARY KEY, household_id TEXT NOT NULL, name TEXT NOT NULL, member_key TEXT NOT NULL)",
 "CREATE TABLE IF NOT EXISTS hub_members (chat_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(chat_id, user_id))"
];

export async function handleHub(request, env, user, path, b, json) {
  await env.DB.batch(T.map(s => env.DB.prepare(s)));
  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);
  const all = async (sql, ...a) => (await q(sql, ...a).all()).results;
  const url = new URL(request.url), route = path.slice("/api/hub/".length);
  const h = user.household_id, id = crypto.randomUUID(), now = Date.now();
  const text = String(b.text || "").trim().slice(0, 2000);
  const inChat = chat => q("SELECT 1 FROM hub_members m JOIN hub_chats c ON c.id = m.chat_id WHERE m.chat_id = ? AND m.user_id = ? AND c.household_id = ?", chat, user.id, h).first();
  const post = postId => q("SELECT * FROM hub_items WHERE id = ? AND household_id = ? AND chat_id IS NULL", postId, h).first();
  const missing = () => json({ error: "Not found" }, 404);

  async function addItem(chat) {
    let key = null;
    if (b.image) {
      const data = String(b.image).split(",")[1] || "";
      if (!String(b.image).startsWith("data:image/jpeg;base64,") || data.length > 3e6) return json({ error: "Photo too large" }, 400);
      key = `hub/${h}/${id}`;
      await env.PHOTOS.put(key, Uint8Array.from(atob(data), c => c.charCodeAt(0)));
    }
    if (!text && !key) return json({ error: "Write something or add a photo" }, 400);
    await q("INSERT INTO hub_items VALUES (?, ?, ?, ?, ?, ?, ?)", id, h, user.id, chat, text, key, now).run();
    return json({ ok: true }, 201);
  }

  if (route === "feed") {
    const posts = await all("SELECT i.*, u.display_name AS name, u.photo_key AS avatar FROM hub_items i JOIN users u ON u.id = i.user_id WHERE i.household_id = ? AND i.chat_id IS NULL ORDER BY i.created_at DESC LIMIT 30", h);
    for (const p of posts) {
      p.reactions = await all("SELECT r.user_id, r.emoji, u.display_name AS name, u.photo_key AS avatar FROM hub_reactions r JOIN users u ON u.id = r.user_id WHERE r.item_id = ?", p.id);
      p.comments = await all("SELECT c.text, u.display_name AS name, u.photo_key AS avatar FROM hub_comments c JOIN users u ON u.id = c.user_id WHERE c.item_id = ? ORDER BY c.created_at", p.id);
    }
    return json({ posts, me: user.id, dad: user.role === "dad" });
  }
  if (route === "post") return addItem(null);
  if (route === "react") {
    if (!await post(b.postId) || !["👍", "❤️", "😂"].includes(b.emoji)) return missing();
    const off = await q("DELETE FROM hub_reactions WHERE item_id = ? AND user_id = ? AND emoji = ?", b.postId, user.id, b.emoji).run();
    if (!off.meta.changes) await q("INSERT OR REPLACE INTO hub_reactions VALUES (?, ?, ?)", b.postId, user.id, b.emoji).run();
    return json({ ok: true });
  }
  if (route === "comment") {
    if (!text || !await post(b.postId)) return missing();
    await q("INSERT INTO hub_comments VALUES (?, ?, ?, ?, ?)", id, b.postId, user.id, text, now).run();
    return json({ ok: true });
  }
  if (route === "delete") {
    const p = await post(b.postId);
    if (!p || (p.user_id !== user.id && user.role !== "dad")) return missing();
    await q("DELETE FROM hub_items WHERE id = ?", p.id).run();
    if (p.image_key) await env.PHOTOS.delete(p.image_key);
    return json({ ok: true });
  }
  if (route === "chats") {
    const chats = await all("SELECT c.id, c.name, (SELECT group_concat(u.display_name, ', ') FROM hub_members x JOIN users u ON u.id = x.user_id WHERE x.chat_id = c.id AND u.id != ?) AS others FROM hub_chats c JOIN hub_members m ON m.chat_id = c.id WHERE m.user_id = ?", user.id, user.id);
    const people = await all("SELECT id, display_name AS name FROM users WHERE household_id = ? AND active = 1 AND id != ?", h, user.id);
    return json({ chats, people });
  }
  if (route === "chat") {
    const picked = [];
    for (const m of new Set(Array.isArray(b.members) ? b.members : [])) {
      if (await q("SELECT 1 FROM users WHERE id = ? AND household_id = ? AND active = 1", m, h).first()) picked.push(m);
    }
    const members = [...new Set([user.id, ...picked])].sort();
    if (members.length < 2) return json({ error: "Pick someone" }, 400);
    const name = String(b.name || "").trim().slice(0, 40), key = members.join();
    const old = await q("SELECT id FROM hub_chats WHERE member_key = ? AND name = ?", key, name).first();
    if (old) return json({ id: old.id });
    await env.DB.batch([q("INSERT INTO hub_chats VALUES (?, ?, ?, ?)", id, h, name, key),
      ...members.map(m => q("INSERT INTO hub_members VALUES (?, ?)", id, m))]);
    return json({ id });
  }
  if (route === "messages") {
    const chat = url.searchParams.get("chat");
    if (!await inChat(chat)) return missing();
    const messages = await all("SELECT i.*, u.display_name AS name, u.photo_key AS avatar FROM hub_items i JOIN users u ON u.id = i.user_id WHERE i.chat_id = ? ORDER BY i.created_at DESC LIMIT 100", chat);
    return json({ messages: messages.reverse(), me: user.id });
  }
  if (route === "message") return await inChat(b.chat) ? addItem(b.chat) : missing();
  if (route === "photo") {
    const item = await q("SELECT * FROM hub_items WHERE id = ? AND household_id = ?", url.searchParams.get("id"), h).first();
    if (!item?.image_key || (item.chat_id && !await inChat(item.chat_id))) return missing();
    const file = await env.PHOTOS.get(item.image_key);
    return file ? new Response(file.body, { headers: { "Content-Type": "image/jpeg" } }) : missing();
  }
  return missing();
}
