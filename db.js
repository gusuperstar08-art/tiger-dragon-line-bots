// ตัวเรียก Supabase (PostgREST + RPC) ด้วย service role key
// ใช้ได้เฉพาะฝั่ง Worker เท่านั้น ห้ามส่งไปเบราว์เซอร์

export class DbError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export function createDb(env) {
  const base = env.SUPABASE_URL.replace(/\/$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY;

  async function request(method, path, body, prefer) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        apikey: key,
        // คีย์แบบ JWT (service_role เดิม) ส่งเป็น Bearer ได้ ส่วนคีย์ใหม่ sb_secret_ ส่งเฉพาะ apikey
        ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}),
        "Content-Type": "application/json",
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new DbError(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`, res.status, text);
    return text ? JSON.parse(text) : null;
  }

  return {
    get: (path) => request("GET", `/rest/v1/${path}`),
    insert: (table, row) => request("POST", `/rest/v1/${table}`, row, "return=representation"),
    upsert: (table, row, onConflict) =>
      request("POST", `/rest/v1/${table}?on_conflict=${onConflict}`, row,
        "return=representation,resolution=merge-duplicates"),
    update: (path, patch) => request("PATCH", `/rest/v1/${path}`, patch, "return=representation"),
    remove: (path) => request("DELETE", `/rest/v1/${path}`, undefined, "return=representation"),
    rpc: (name, args = {}) => request("POST", `/rest/v1/rpc/${name}`, args),
    async one(path) {
      const rows = await this.get(path);
      return rows[0] || null;
    },
  };
}

// ตัดอักขระที่ทำให้ filter ของ PostgREST เพี้ยน
export function safeFilter(s) {
  return String(s ?? "").replace(/[,()*%\\"'`;]/g, " ").trim().slice(0, 60);
}
