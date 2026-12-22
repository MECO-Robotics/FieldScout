const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
export const token = role => "fs_" + role + "_" + hex(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async value =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));

const reply = (data, status = 200) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store" }
});
const fail = (status, error) => reply({ error }, status);
const fields = ["teamNumber", "matches", "projectedEPA", "averageOffense", "averageAuto",
  "averageTeleop", "averageEndgame", "averageDefense", "breakdownRate"];

function validTeams(teams) {
  const ids = new Set();
  return Array.isArray(teams) && teams.length <= 1000 && teams.every(t => {
    if (!t || Object.keys(t).length !== fields.length ||
        !fields.every(k => Number.isFinite(t[k])) || ids.has(t.teamNumber)) return false;
    ids.add(t.teamNumber);
    return Number.isSafeInteger(t.teamNumber) && t.teamNumber > 0 &&
      Number.isSafeInteger(t.matches) && t.matches > 0 &&
      t.breakdownRate >= 0 && t.breakdownRate <= 1;
  });
}

async function handle(request, db) {
  const { pathname } = new URL(request.url);
  const { method } = request;
  const auth = /^Bearer (fs_(publish|read)_[a-f0-9]{64})$/.exec(request.headers.get("Authorization"));
  if (!auth) return fail(401, "Invalid credential");
  const publisher = auth[2] === "publish";
  const hash = await digest(auth[1]);
  const actor = publisher
    ? await db.prepare("SELECT owner FROM publishers WHERE digest=?").bind(hash).first()
    : await db.prepare("UPDATE readers SET lastUsedAt=? WHERE digest=? RETURNING owner,event")
      .bind(new Date().toISOString(), hash).first();
  if (!actor) return fail(401, "Invalid credential");
  const { owner } = actor;
  if (pathname === "/v1/events" && method === "GET") {
    const { results } = await db.prepare(
      "SELECT event,revision,updatedAt FROM snapshots WHERE owner=? AND (? IS NULL OR event=?) ORDER BY event"
    ).bind(owner, actor.event ?? null, actor.event ?? null).all();
    return reply({ owner, events: results });
  }
  const route = /^\/v1\/events\/([a-z0-9_-]{1,48})\/(teams|keys|snapshot)(?:\/([a-z0-9-]+))?$/.exec(pathname);
  if (!route) return fail(404, "Unknown route");
  const [, event, resource, id] = route;
  if (!publisher && (event !== actor.event || resource !== "teams" || method !== "GET"))
    return fail(403, "Read access limited to one event");
  const query = sql => db.prepare(sql).bind(owner, event);
  const get = () => query("SELECT revision,updatedAt,payload FROM snapshots WHERE owner=? AND event=?").first();
  if (resource === "teams" && method === "GET") {
    const record = await get();
    if (!record) return fail(404, "No snapshot");
    const { revision, updatedAt, payload } = record;
    const teams = JSON.parse(payload);
    const meta = { owner, event, revision, updatedAt };
    if (!id) return reply({ ...meta, teams });
    const team = teams.find(t => String(t.teamNumber) === id);
    return team ? reply({ ...meta, team }) : fail(404, "Unknown team");
  }
  if (resource === "keys" && !id && method === "GET") {
    const { results } = await query(
      "SELECT id,name,createdAt,lastUsedAt FROM readers WHERE owner=? AND event=? ORDER BY createdAt DESC"
    ).all();
    return reply({ keys: results });
  }
  if (resource === "keys" && id && method === "DELETE") {
    const deleted = await db.prepare("DELETE FROM readers WHERE owner=? AND event=? AND id=? RETURNING id")
      .bind(owner, event, id).first();
    return deleted ? reply(deleted) : fail(404, "Unknown key");
  }
  if (method !== "POST" && method !== "PUT") return fail(405, "Unsupported method");
  const raw = await request.text();
  if (raw.length > 500000) return fail(413, "Payload too large");
  let body;
  try { body = JSON.parse(raw); } catch { return fail(400, "Invalid JSON"); }
  if (resource === "keys" && method === "POST") {
    const key = token("read");
    const created = new Date().toISOString();
    const keyHash = await digest(key);
    if (id) {
      const changed = await db.prepare(
        "UPDATE readers SET digest=?,createdAt=?,lastUsedAt=NULL WHERE owner=? AND event=? AND id=? RETURNING id"
      ).bind(keyHash, created, owner, event, id).first();
      if (!changed) return fail(404, "Unknown key");
    } else {
      if (typeof body?.name !== "string" || !body.name.trim() || body.name.length > 64)
        return fail(400, "Use a name of 1–64 characters");
      await db.prepare("INSERT INTO readers(id,owner,event,name,digest,createdAt) VALUES(?,?,?,?,?,?)")
        .bind(crypto.randomUUID(), owner, event, body.name.trim(), keyHash, created).run();
    }
    return reply({ key });
  }
  if (resource === "snapshot" && !id && method === "PUT") {
    if (!validTeams(body?.teams) || !Number.isSafeInteger(body.revision) || body.revision < 0)
      return fail(400, "Invalid snapshot");
    const payload = JSON.stringify(body.teams.sort((a,b) => a.teamNumber - b.teamNumber), fields);
    const current = await get();
    if (current?.payload === payload)
      return reply({ revision: current.revision, updatedAt: current.updatedAt });
    if ((current?.revision ?? 0) !== body.revision) return fail(409, "Event changed");
    const now = new Date().toISOString();
    const saved = await db.prepare(
      "INSERT INTO snapshots(owner,event,revision,updatedAt,payload) VALUES(?,?,?,?,?) " +
      "ON CONFLICT(owner,event) DO UPDATE SET revision=excluded.revision,updatedAt=excluded.updatedAt,payload=excluded.payload " +
      "WHERE snapshots.revision=? RETURNING revision,updatedAt"
    ).bind(owner,event,body.revision + 1,now,payload,body.revision).first();
    return saved ? reply(saved) : fail(409, "Event changed");
  }
  return fail(405, "Unsupported method");
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env.DB); }
    catch { return fail(500, "Service unavailable"); }
  }
};
