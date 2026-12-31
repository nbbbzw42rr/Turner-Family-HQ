import { withCalls } from "./calls-api.js";
import { withNotifications } from "./notify.js";
import { handleHub } from "./hub-api.js";
import { handleSos } from "./sos-api.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders }
  });

const uid = () => crypto.randomUUID();

async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)]
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

async function passwordHash(password, salt) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: enc.encode(salt),
      iterations: 100000,
      hash: "SHA-256"
    },
    key,
    256
  );

  return `${salt}:${[...new Uint8Array(bits)]
    .map(b => b.toString(16).padStart(2, "0"))
    .join("")}`;
}

async function verifyPassword(password, stored) {
  const [salt, expected] = (stored || "").split(":");
  if (!salt || !expected) return false;

  const actual = (await passwordHash(password, salt)).split(":")[1];
  return actual === expected;
}

async function body(request) {
  try {
    const data = await request.json();

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return {};
    }

    return data;
  } catch {
    return {};
  }
}

async function currentUser(request, env) {
  const token = (request.headers.get("Authorization") || "")
    .replace(/^Bearer\s+/i, "");

  if (!token) return null;

  const tokenHash = await digest(token);

  return await env.DB.prepare(`
    SELECT
      u.id,
      u.household_id,
      u.display_name,
      u.username,
      u.role,
      u.photo_key,
      u.points
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
      AND s.expires_at > ?
      AND u.active = 1
  `)
    .bind(tokenHash, Math.floor(Date.now() / 1000))
    .first();
}

async function requireUser(request, env) {
  return await currentUser(request, env);
}

async function requireDad(request, env) {
  const user = await requireUser(request, env);
  return user?.role === "dad" ? user : null;
}

const app = {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // Health check
      if (path === "/api/health" && request.method === "GET") {
        return json({ ok: true, app: "TURNER HQ" });
      }

      // Initial household and Dad account setup
      if (path === "/api/setup" && request.method === "POST") {
        const b = await body(request);

        // Check that Cloudflare has supplied the setup secret.
        const configuredKey = String(env.SETUP_KEY || "").trim();

        if (!configuredKey) {
          return json({
            error: "SETUP_KEY is missing from Worker configuration"
          }, 500);
        }

        // Check that the request contains a setup key.
        const suppliedKey = String(b.setupKey || "").trim();

        if (!suppliedKey) {
          return json({
            error: "setupKey is missing from the request body"
          }, 400);
        }

        // Check that the supplied key matches the Cloudflare secret.
        if (suppliedKey !== configuredKey) {
          return json({
            error: "setupKey does not match the Worker secret"
          }, 401);
        }

        const existing = await env.DB
          .prepare("SELECT id FROM households LIMIT 1")
          .first();

        if (existing) {
          return json({
            error: "Initial setup has already been completed"
          }, 409);
        }

        if (
          typeof b.householdName !== "string" ||
          !b.householdName.trim() ||
          typeof b.dadName !== "string" ||
          !b.dadName.trim() ||
          typeof b.username !== "string" ||
          !b.username.trim() ||
          typeof b.password !== "string" ||
          b.password.length < 12
        ) {
          return json({
            error: "Provide householdName, dadName, username and a password of at least 12 characters"
          }, 400);
        }

        const householdId = uid();
        const userId = uid();
        const salt = uid();
        const hash = await passwordHash(b.password, salt);

        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO households (id, name) VALUES (?, ?)"
          ).bind(householdId, b.householdName.trim()),

          env.DB.prepare(`
            INSERT INTO users
              (id, household_id, display_name, username, password_hash, role)
            VALUES (?, ?, ?, ?, ?, 'dad')
          `).bind(
            userId,
            householdId,
            b.dadName.trim(),
            b.username.trim().toLowerCase(),
            hash
          )
        ]);

        return json({
          ok: true,
          message: "TURNER HQ household created. Log in as Dad."
        }, 201);
      }

      // Login
      if (path === "/api/login" && request.method === "POST") {
        const b = await body(request);

        const user = await env.DB.prepare(
          "SELECT * FROM users WHERE username = ? AND active = 1"
        )
          .bind(String(b.username || "").trim().toLowerCase())
          .first();

        if (
          !user ||
          !(await verifyPassword(String(b.password || ""), user.password_hash))
        ) {
          return json({
            error: "Username or password not recognised"
          }, 401);
        }

        const token = [...crypto.getRandomValues(new Uint8Array(32))]
          .map(x => x.toString(16).padStart(2, "0"))
          .join("");

        await env.DB.prepare(`
          INSERT INTO sessions (token_hash, user_id, expires_at)
          VALUES (?, ?, ?)
        `)
          .bind(
            await digest(token),
            user.id,
            Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 14
          )
          .run();

        return json({
          token,
          user: {
            id: user.id,
            name: user.display_name,
            role: user.role
          }
        });
      }

      // Logout
      if (path === "/api/logout" && request.method === "POST") {
        const token = (request.headers.get("Authorization") || "")
          .replace(/^Bearer\s+/i, "");

        if (token) {
          await env.DB.prepare(
            "DELETE FROM sessions WHERE token_hash = ?"
          )
            .bind(await digest(token))
            .run();
        }

        return json({ ok: true });
      }

      // Serve website files
      if (!path.startsWith("/api/")) {
        if (!env.ASSETS) {
          return json({
            error: "Static assets are not configured"
          }, 500);
        }

        return env.ASSETS.fetch(request);
      }

      // All remaining API routes require login
      const user = await requireUser(request, env);

      if (!user) {
        return json({ error: "Please log in" }, 401);
      }

      if (path.startsWith("/api/hub/")) {
        return await handleHub(request, env, user, path, await body(request), json);
      }

      // SOS button and Dad's alerts
      if (path.startsWith("/api/sos/")) {
        return await handleSos(request, env, user, path, await body(request), json);
      }

      // Current user and household
      if (path === "/api/me" && request.method === "GET") {
        // Each visit keeps this login alive for another 90 days.
        const token = request.headers.get("Authorization").replace(/^Bearer\s+/i, "");
        await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
          .bind(Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 90, await digest(token))
          .run();

        const household = await env.DB.prepare(
          "SELECT name FROM households WHERE id = ?"
        )
          .bind(user.household_id)
          .first();

        return json({ user, household });
      }

      // List family members
      // Mum is a second "dad" role account, listed in co_admins. Only the first Dad manages her.
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS co_admins (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE)").run();
      const isCoAdmin = async uidToCheck =>
        !!(await env.DB.prepare("SELECT 1 FROM co_admins WHERE user_id = ?").bind(uidToCheck).first());

      if (path === "/api/members" && request.method === "GET") {
        const rows = await env.DB.prepare(`
          SELECT
            id,
            display_name,
            username,
            role,
            photo_key,
            points,
            active,
            EXISTS(SELECT 1 FROM co_admins a WHERE a.user_id = users.id) AS co
          FROM users
          WHERE household_id = ?
          ORDER BY role, display_name
        `)
          .bind(user.household_id)
          .all();

        return json({ members: rows.results });
      }

      // Add a family member - Dad only
      if (path === "/api/members" && request.method === "POST") {
        if (user.role !== "dad") {
          return json({ error: "Dad account required" }, 403);
        }

        const b = await body(request);

        if (
          typeof b.name !== "string" ||
          !b.name.trim() ||
          typeof b.username !== "string" ||
          !b.username.trim() ||
          typeof b.password !== "string" ||
          b.password.length < 12
        ) {
          return json({
            error: "Name, username and password (12+ characters) are required"
          }, 400);
        }

        if (b.admin && await isCoAdmin(user.id)) {
          return json({ error: "Only Dad can create a Mum account" }, 403);
        }

        const id = uid();
        const salt = uid();
        const hash = await passwordHash(b.password, salt);

        try {
          await env.DB.prepare(`
            INSERT INTO users
              (id, household_id, display_name, username, password_hash, role)
            VALUES (?, ?, ?, ?, ?, ?)
          `)
            .bind(
              id,
              user.household_id,
              b.name.trim(),
              b.username.trim().toLowerCase(),
              hash,
              b.admin ? "dad" : "member"
            )
            .run();
          if (b.admin) await env.DB.prepare("INSERT INTO co_admins (user_id) VALUES (?)").bind(id).run();
        } catch {
          return json({
            error: "That username may already be in use"
          }, 409);
        }

        return json({ ok: true, id }, 201);
      }

      // Remove a family member for good - Dad only
      if (path.startsWith("/api/members/") && request.method === "DELETE") {
        if (user.role !== "dad") {
          return json({ error: "Dad account required" }, 403);
        }

        const id = path.split("/").pop();
        const target = await env.DB.prepare(
          "SELECT photo_key, role FROM users WHERE id = ? AND household_id = ? AND (role = 'member' OR id IN (SELECT user_id FROM co_admins))"
        )
          .bind(id, user.household_id)
          .first();

        if (!target) {
          return json({ error: "Family member not found" }, 404);
        }

        if (target.role === "dad" && await isCoAdmin(user.id)) {
          return json({ error: "Only Dad can remove a Mum account" }, 403);
        }

        // Their chores stay, as unassigned. Their logins and SOS history are deleted.
        await env.DB.batch([
          env.DB.prepare("UPDATE chores SET assigned_to = NULL WHERE assigned_to = ?").bind(id),
          env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
          env.DB.prepare("DELETE FROM users WHERE id = ? AND household_id = ?").bind(id, user.household_id)
        ]);

        if (target.photo_key) await env.PHOTOS.delete(target.photo_key);

        return json({ ok: true });
      }

      // Edit or deactivate a family member - Dad only
      if (
        path.startsWith("/api/members/") &&
        request.method === "PATCH"
      ) {
        if (user.role !== "dad") {
          return json({ error: "Dad account required" }, 403);
        }

        const id = path.split("/").pop();
        const b = await body(request);

        const target = await env.DB.prepare(`
          SELECT id
          FROM users
          WHERE id = ?
            AND household_id = ?
            AND role = 'member'
        `)
          .bind(id, user.household_id)
          .first();

        if (!target) {
          return json({ error: "Family member not found" }, 404);
        }

        if (
          b.name !== undefined &&
          (typeof b.name !== "string" || !b.name.trim())
        ) {
          return json({ error: "Enter a valid name" }, 400);
        }

        if (
          b.active !== undefined &&
          typeof b.active !== "boolean"
        ) {
          return json({ error: "Active must be true or false" }, 400);
        }

        await env.DB.prepare(`
          UPDATE users
          SET
            display_name = COALESCE(?, display_name),
            active = COALESCE(?, active)
          WHERE id = ?
            AND household_id = ?
        `)
          .bind(
            b.name === undefined ? null : b.name.trim(),
            b.active === undefined ? null : (b.active ? 1 : 0),
            id,
            user.household_id
          )
          .run();

        return json({ ok: true });
      }

      // Upload a family member photo - Dad only
      if (
        path.startsWith("/api/members/") &&
        path.endsWith("/photo") &&
        request.method === "POST"
      ) {
        if (user.role !== "dad") {
          return json({ error: "Dad account required" }, 403);
        }

        const id = path.split("/")[3];

        const target = await env.DB.prepare(`
          SELECT id
          FROM users
          WHERE id = ?
            AND household_id = ?
        `)
          .bind(id, user.household_id)
          .first();

        if (!target) {
          return json({ error: "Family member not found" }, 404);
        }

        const type = request.headers.get("Content-Type") || "";

        if (!["image/jpeg", "image/png", "image/webp"].includes(type)) {
          return json({ error: "Use JPG, PNG or WebP" }, 400);
        }

        const bytes = await request.arrayBuffer();

        if (bytes.byteLength > 3 * 1024 * 1024) {
          return json({ error: "Photo must be 3 MB or smaller" }, 400);
        }

        const key = `${user.household_id}/${id}/${uid()}`;

        await env.PHOTOS.put(key, bytes, {
          httpMetadata: { contentType: type }
        });

        await env.DB.prepare(
          "UPDATE users SET photo_key = ? WHERE id = ? AND household_id = ?"
        )
          .bind(key, id, user.household_id)
          .run();

        return json({
          ok: true,
          photoUrl: `/api/photos/${encodeURIComponent(key)}`
        });
      }

      // Retrieve a photo belonging to this household
      if (path.startsWith("/api/photos/") && request.method === "GET") {
        const key = decodeURIComponent(
          path.slice("/api/photos/".length)
        );

        const allowed = await env.DB.prepare(`
          SELECT id
          FROM users
          WHERE household_id = ?
            AND photo_key = ?
        `)
          .bind(user.household_id, key)
          .first();

        if (!allowed) {
          return json({ error: "Photo not found" }, 404);
        }

        const object = await env.PHOTOS.get(key);

        if (!object) {
          return json({ error: "Photo not found" }, 404);
        }

        return new Response(object.body, {
          headers: {
            ...corsHeaders,
            "Content-Type": object.httpMetadata?.contentType || "image/jpeg",
            "Cache-Control": "private, max-age=300"
          }
        });
      }

      // List chores
      if (path === "/api/chores" && request.method === "GET") {
        const sql = user.role === "dad"
          ? `
            SELECT c.*, u.display_name AS assigned_name
            FROM chores c
            LEFT JOIN users u ON u.id = c.assigned_to
            WHERE c.household_id = ?
            ORDER BY c.created_at DESC
          `
          : `
            SELECT c.*, u.display_name AS assigned_name
            FROM chores c
            LEFT JOIN users u ON u.id = c.assigned_to
            WHERE c.household_id = ?
              AND c.assigned_to = ?
            ORDER BY c.created_at DESC
          `;

        const rows = user.role === "dad"
          ? await env.DB.prepare(sql).bind(user.household_id).all()
          : await env.DB.prepare(sql).bind(user.household_id, user.id).all();

        return json({ chores: rows.results });
      }

      // Create a chore - Dad only
      if (path === "/api/chores" && request.method === "POST") {
        if (user.role !== "dad") {
          return json({ error: "Dad account required" }, 403);
        }

        const b = await body(request);

        if (
          typeof b.title !== "string" ||
          !b.title.trim() ||
          typeof b.assignedTo !== "string" ||
          !b.assignedTo
        ) {
          return json({
            error: "Chore title and family member are required"
          }, 400);
        }

        const member = await env.DB.prepare(`
          SELECT id
          FROM users
          WHERE id = ?
            AND household_id = ?
            AND role IN ('dad', 'member')
            AND active = 1
        `)
          .bind(b.assignedTo, user.household_id)
          .first();

        if (!member) {
          return json({
            error: "Choose an active family member"
          }, 400);
        }

        const points = b.points === undefined ? 5 : Number(b.points);

        if (!Number.isInteger(points) || points < 0 || points > 100) {
          return json({
            error: "Points must be a whole number from 0 to 100"
          }, 400);
        }

        const id = uid();

        await env.DB.prepare(`
          INSERT INTO chores
            (id, household_id, title, description, points, assigned_to, due_date)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
          .bind(
            id,
            user.household_id,
            b.title.trim(),
            String(b.description || ""),
            points,
            b.assignedTo,
            b.dueDate || null
          )
          .run();

        return json({ ok: true, id }, 201);
      }

      // Mark a chore as completed
      if (
        path.startsWith("/api/chores/") &&
        path.endsWith("/complete") &&
        request.method === "POST"
      ) {
        const id = path.split("/")[3];

        const chore = await env.DB.prepare(`
          SELECT *
          FROM chores
          WHERE id = ?
            AND household_id = ?
        `)
          .bind(id, user.household_id)
          .first();

        if (!chore) {
          return json({ error: "Chore not found" }, 404);
        }

        if (user.role !== "dad" && chore.assigned_to !== user.id) {
          return json({
            error: "This chore is not assigned to you"
          }, 403);
        }

        if (chore.status !== "assigned") {
          return json({
            error: "This chore has already been submitted"
          }, 409);
        }

        // Dad completing a chore approves it immediately.
        if (user.role === "dad") {
          const completed = await env.DB.prepare(`
            UPDATE chores
            SET
              status = 'approved',
              completed_at = CURRENT_TIMESTAMP,
              approved_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND household_id = ?
              AND status = 'assigned'
            RETURNING points, assigned_to
          `)
            .bind(id, user.household_id)
            .first();

          if (!completed) {
            return json({
              error: "This chore has already been submitted"
            }, 409);
          }

          await env.DB.prepare(`
            UPDATE users
            SET points = points + ?
            WHERE id = ?
              AND household_id = ?
          `)
            .bind(
              completed.points,
              completed.assigned_to,
              user.household_id
            )
            .run();

          return json({
            ok: true,
            message: "Completed and approved"
          });
        }

        // A family member's chore waits for Dad's approval.
        const submitted = await env.DB.prepare(`
          UPDATE chores
          SET
            status = 'completed',
            completed_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND household_id = ?
            AND assigned_to = ?
            AND status = 'assigned'
        `)
          .bind(id, user.household_id, user.id)
          .run();

        if (!submitted.meta.changes) {
          return json({
            error: "This chore has already been submitted"
          }, 409);
        }

        return json({
          ok: true,
          message: "Sent to Dad for approval"
        });
      }

      // Dad approves a completed chore and awards its points
      if (
        path.startsWith("/api/chores/") &&
        path.endsWith("/approve") &&
        request.method === "POST"
      ) {
        if (user.role !== "dad") {
          return json({ error: "Dad account required" }, 403);
        }

        const id = path.split("/")[3];

        const approved = await env.DB.prepare(`
          UPDATE chores
          SET
            status = 'approved',
            approved_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND household_id = ?
            AND status = 'completed'
          RETURNING assigned_to, points
        `)
          .bind(id, user.household_id)
          .first();

        if (!approved) {
          return json({
            error: "No completed chore waiting for approval"
          }, 404);
        }

        await env.DB.prepare(`
          UPDATE users
          SET points = points + ?
          WHERE id = ?
            AND household_id = ?
        `)
          .bind(
            approved.points,
            approved.assigned_to,
            user.household_id
          )
          .run();

        return json({ ok: true });
      }

      // Edit a chore - Dad only
      if (
        path.startsWith("/api/chores/") &&
        request.method === "PATCH"
      ) {
        if (user.role !== "dad") {
          return json({ error: "Dad account required" }, 403);
        }

        const id = path.split("/").pop();
        const b = await body(request);

        const chore = await env.DB.prepare(`
          SELECT id
          FROM chores
          WHERE id = ?
            AND household_id = ?
        `)
          .bind(id, user.household_id)
          .first();

        if (!chore) {
          return json({ error: "Chore not found" }, 404);
        }

        if (
          b.title !== undefined &&
          (typeof b.title !== "string" || !b.title.trim())
        ) {
          return json({ error: "Enter a valid chore title" }, 400);
        }

        if (
          b.description !== undefined &&
          typeof b.description !== "string"
        ) {
          return json({ error: "Description must be text" }, 400);
        }

        if (b.points !== undefined) {
          const points = Number(b.points);

          if (!Number.isInteger(points) || points < 0 || points > 100) {
            return json({
              error: "Points must be a whole number from 0 to 100"
            }, 400);
          }
        }

        // Confirm any new assignee belongs to this household.
        if (b.assignedTo !== undefined) {
          if (
            typeof b.assignedTo !== "string" ||
            !b.assignedTo
          ) {
            return json({
              error: "Choose a valid family member"
            }, 400);
          }

          const member = await env.DB.prepare(`
            SELECT id
            FROM users
            WHERE id = ?
              AND household_id = ?
              AND active = 1
          `)
            .bind(b.assignedTo, user.household_id)
            .first();

          if (!member) {
            return json({
              error: "Choose an active family member from this household"
            }, 400);
          }
        }

        await env.DB.prepare(`
          UPDATE chores
          SET
            title = COALESCE(?, title),
            description = COALESCE(?, description),
            points = COALESCE(?, points),
            assigned_to = COALESCE(?, assigned_to),
            due_date = COALESCE(?, due_date)
          WHERE id = ?
            AND household_id = ?
        `)
          .bind(
            b.title === undefined ? null : b.title.trim(),
            b.description === undefined ? null : b.description,
            b.points === undefined ? null : Number(b.points),
            b.assignedTo === undefined ? null : b.assignedTo,
            b.dueDate === undefined ? null : b.dueDate,
            id,
            user.household_id
          )
          .run();

        return json({ ok: true });
      }

      // Delete a chore - Dad only
      if (
        path.startsWith("/api/chores/") &&
        request.method === "DELETE"
      ) {
        if (user.role !== "dad") {
          return json({ error: "Dad account required" }, 403);
        }

        const id = path.split("/").pop();

        await env.DB.prepare(`
          DELETE FROM chores
          WHERE id = ?
            AND household_id = ?
        `)
          .bind(id, user.household_id)
          .run();

        return json({ ok: true });
      }

      return json({ error: "Route not found" }, 404);

    } catch (err) {
      return json({
        error: "Server error",
        detail: String(err?.message || err)
      }, 500);
    }
  }
};

export default withCalls(withNotifications(app, digest), digest);
