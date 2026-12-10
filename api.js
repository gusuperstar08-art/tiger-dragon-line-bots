// API สำหรับเว็บแอดมิน (/api/*)
// ล็อกอินผ่าน Supabase Auth (อีเมล+รหัสผ่าน) และต้องอยู่ในตาราง admin_users
import { createDb, safeFilter } from "./db.js";
import { DEFAULT_MESSAGES, MESSAGE_HINTS, fmt, render, loadMessages } from "./messages.js";
import { pushAdminGroup, pushMemberGroup } from "./handlers/context.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const fail = (status, error) => json({ error }, status);

async function authToken(env, path, body) {
  const res = await fetch(`${env.SUPABASE_URL.replace(/\/$/, "")}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: env.SUPABASE_ANON_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, data: await res.json().catch(() => ({})) };
}

async function verifyAdmin(env, db, request) {
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const res = await fetch(`${env.SUPABASE_URL.replace(/\/$/, "")}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const user = await res.json();
  const row = await db.one(`admin_users?user_id=eq.${user.id}&select=user_id`);
  return row ? { id: user.id, email: user.email } : null;
}

const num = (v, name, { min = 0, max = 1e9 } = {}) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `ค่า ${name} ไม่ถูกต้อง`);
  return n;
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, "").replace(/\/$/, "") || "/";
  const method = request.method;
  const db = createDb(env);

  try {
    // ---- ไม่ต้องล็อกอิน ----
    if (path === "/login" && method === "POST") {
      const { email, password } = await request.json();
      const r = await authToken(env, "token?grant_type=password", { email, password });
      if (!r.ok) return fail(401, "อีเมลหรือรหัสผ่านไม่ถูกต้อง");
      const admin = await db.one(`admin_users?user_id=eq.${r.data.user.id}&select=user_id`);
      if (!admin) return fail(403, "บัญชีนี้ยังไม่ได้รับสิทธิ์แอดมิน (ดูขั้นตอนใน README)");
      return json({ access_token: r.data.access_token, refresh_token: r.data.refresh_token, email: r.data.user.email });
    }
    if (path === "/refresh" && method === "POST") {
      const { refresh_token } = await request.json();
      const r = await authToken(env, "token?grant_type=refresh_token", { refresh_token });
      if (!r.ok) return fail(401, "หมดเวลา กรุณาล็อกอินใหม่");
      return json({ access_token: r.data.access_token, refresh_token: r.data.refresh_token });
    }
    if (path === "/slip2go/webhook" && method === "POST") {
      // เตรียมไว้ ยังไม่เชื่อม (ดู README หัวข้อ Slip2Go)
      return fail(503, "slip2go disabled");
    }

    const admin = await verifyAdmin(env, db, request);
    if (!admin) return fail(401, "unauthorized");
    const by = `web:${admin.email}`;
    let m;

    // ---- ภาพรวม ----
    if (path === "/me") return json({ email: admin.email });
    if (path === "/dashboard") {
      const stats = await db.rpc("dashboard_stats");
      const recent = await db.get("withdrawals?status=eq.pending&select=*,members(member_no,line_display_name,real_name)&order=id&limit=5");
      return json({ ...stats, pending: recent });
    }

    // ---- สมาชิก ----
    if (path === "/members" && method === "GET") {
      const q = safeFilter(url.searchParams.get("q"));
      const limit = Math.min(Number(url.searchParams.get("limit")) || 50, 200);
      const offset = Number(url.searchParams.get("offset")) || 0;
      let f = "";
      if (q) {
        f = `&or=(member_no.ilike.*${q}*,line_display_name.ilike.*${q}*,real_name.ilike.*${q}*,bank_account.ilike.*${q}*)`;
      }
      const rows = await db.get(`members?select=*&order=member_no${f}&limit=${limit}&offset=${offset}`);
      return json(rows.map(({ link_code, ...r }) => r));
    }
    if (path === "/members" && method === "POST") {
      const b = await request.json();
      const real_name = String(b.real_name || "").trim();
      const bank_name = String(b.bank_name || "").trim();
      const bank_account = String(b.bank_account || "").replace(/[\s-]/g, "");
      if (!real_name || !bank_name || !/^\d{6,20}$/.test(bank_account)) {
        return fail(400, "กรอกชื่อ ธนาคาร และเลขบัญชี (ตัวเลข 6-20 หลัก) ให้ครบ");
      }
      const [row] = await db.insert("members", {
        real_name, bank_name, bank_account,
        line_display_name: String(b.line_display_name || "").trim() || null,
      });
      return json(row, 201);
    }
    if ((m = path.match(/^\/members\/([0-9a-f-]{36})$/)) && method === "PATCH") {
      const b = await request.json();
      const patch = { updated_at: new Date().toISOString() };
      for (const k of ["real_name", "bank_name", "bank_account", "line_display_name"]) {
        if (k in b) patch[k] = String(b[k] ?? "").trim() || null;
      }
      if (patch.bank_account && !/^\d{6,20}$/.test(patch.bank_account.replace(/[\s-]/g, ""))) {
        return fail(400, "เลขบัญชีต้องเป็นตัวเลข 6-20 หลัก");
      }
      if (patch.bank_account) patch.bank_account = patch.bank_account.replace(/[\s-]/g, "");
      if ("is_admin" in b) patch.is_admin = !!b.is_admin;
      if ("status" in b) {
        if (!["active", "suspended"].includes(b.status)) return fail(400, "status ไม่ถูกต้อง");
        patch.status = b.status;
      }
      const [row] = await db.update(`members?id=eq.${m[1]}`, patch);
      return row ? json(row) : fail(404, "ไม่พบสมาชิก");
    }
    if ((m = path.match(/^\/members\/([0-9a-f-]{36})\/link-code$/)) && method === "POST") {
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
      const expires = new Date(Date.now() + 24 * 3600_000).toISOString();
      const [row] = await db.update(`members?id=eq.${m[1]}`, { link_code: code, link_code_expires: expires });
      return row ? json({ code, expires }) : fail(404, "ไม่พบสมาชิก");
    }
    if ((m = path.match(/^\/members\/([0-9a-f-]{36})\/credit$/)) && method === "POST") {
      const b = await request.json();
      const amount = num(b.amount, "จำนวน", { min: 0.01, max: 1e8 });
      const sign = b.op === "sub" ? "-" : "+";
      const mem = await db.one(`members?id=eq.${m[1]}&select=member_no`);
      if (!mem) return fail(404, "ไม่พบสมาชิก");
      const r = await db.rpc("adjust_credit", {
        p_member_no: mem.member_no, p_delta: sign === "+" ? amount : -amount,
        p_by: by, p_note: String(b.note || "").slice(0, 200) || null,
      });
      if (!r.ok) return fail(400, r.error === "no_credit" ? `เครดิตไม่พอ (คงเหลือ ${fmt(r.credit)})` : r.error);
      let notified = false;
      if (b.notify !== false) {
        const msgs = await loadMessages(db);
        const text = render(sign === "+" ? msgs.credit_added : msgs.credit_deducted, {
          name: r.name, id: r.member_no, amount: fmt(amount), credit: fmt(r.credit),
        });
        notified = await pushMemberGroup(env, db, r.last_group_id, text);
      }
      return json({ ...r, notified });
    }
    if ((m = path.match(/^\/members\/([0-9a-f-]{36})\/history$/)) && method === "GET") {
      const [tx, wd] = await Promise.all([
        db.get(`transactions?member_id=eq.${m[1]}&select=*&order=id.desc&limit=200`),
        db.get(`withdrawals?member_id=eq.${m[1]}&select=*&order=id.desc&limit=100`),
      ]);
      return json({ transactions: tx, withdrawals: wd });
    }

    // ---- ถอน ----
    if (path === "/withdrawals" && method === "GET") {
      const st = url.searchParams.get("status") || "pending";
      const f = ["pending", "done", "cancelled"].includes(st) ? `&status=eq.${st}` : "";
      const rows = await db.get(
        `withdrawals?select=*,members(member_no,line_display_name,real_name,bank_name,bank_account),groups(name)&order=id.desc&limit=200${f}`
      );
      return json(rows);
    }
    if ((m = path.match(/^\/withdrawals\/(\d+)\/resolve$/)) && method === "POST") {
      const { action } = await request.json();
      const r = await db.rpc("resolve_withdraw", { p_id: Number(m[1]), p_action: action, p_by: by });
      if (!r.ok) return fail(400, r.error === "already_resolved" ? "รายการนี้ดำเนินการไปแล้ว" : r.error);
      // แจ้งกลุ่มแอดมินเท่านั้น (ไม่ตอบในกลุ่มสมาชิก)
      const text = action === "confirm"
        ? `✅ ยืนยันถอนสำเร็จ #${r.id}\n${r.name} (ID ${r.member_no}) จำนวน ${fmt(r.amount)} 💰\nโดย ${admin.email} (เว็บ)`
        : `✅ ยกเลิกรายการถอนสำเร็จ #${r.id}\nคืนเครดิต ${fmt(r.amount)} 💰 ให้ ${r.name} (ID ${r.member_no})\nโดย ${admin.email} (เว็บ)`;
      ctx.waitUntil(pushAdminGroup(env, db, text));
      return json(r);
    }

    // ---- รอบ / เดิมพัน ----
    if (path === "/rounds" && method === "GET") {
      const gid = url.searchParams.get("group_id");
      const f = gid && /^[0-9a-f-]{36}$/.test(gid) ? `&group_id=eq.${gid}` : "";
      return json(await db.get(`rounds?select=*,groups(name)&order=opened_at.desc&limit=100${f}`));
    }
    if ((m = path.match(/^\/rounds\/([0-9a-f-]{36})$/)) && method === "GET") {
      const [round, bets] = await Promise.all([
        db.one(`rounds?id=eq.${m[1]}&select=*,groups(name)`),
        db.get(`bets?round_id=eq.${m[1]}&select=*,members(member_no,line_display_name,real_name)&order=created_at`),
      ]);
      return round ? json({ round, bets }) : fail(404, "ไม่พบรอบ");
    }

    // ---- กลุ่ม ----
    if (path === "/groups" && method === "GET") {
      return json(await db.get("groups?select=*&order=created_at"));
    }
    if (path === "/groups" && method === "POST") {
      const b = await request.json();
      const id = String(b.line_group_id || "").trim();
      if (!/^C[0-9a-f]{32}$/i.test(id)) return fail(400, "LINE Group ID ต้องขึ้นต้นด้วย C ตามด้วย 32 ตัวอักษร");
      const [row] = await db.insert("groups", {
        line_group_id: id, name: String(b.name || "").trim() || null,
        kind: b.kind === "admin" ? "admin" : "game", active: b.active !== false,
      });
      return json(row, 201);
    }
    if ((m = path.match(/^\/groups\/([0-9a-f-]{36})$/)) && method === "PATCH") {
      const b = await request.json();
      const patch = {};
      if ("name" in b) patch.name = String(b.name || "").trim() || null;
      if ("kind" in b) {
        if (!["game", "admin"].includes(b.kind)) return fail(400, "kind ไม่ถูกต้อง");
        patch.kind = b.kind;
      }
      if ("active" in b) patch.active = !!b.active;
      if ("overrides" in b) patch.overrides = cleanOverrides(b.overrides);
      const [row] = await db.update(`groups?id=eq.${m[1]}`, patch);
      return row ? json(row) : fail(404, "ไม่พบกลุ่ม");
    }

    // ---- ธุรกรรม ----
    if (path === "/transactions" && method === "GET") {
      const p = url.searchParams;
      let f = "";
      if (p.get("type") && /^[a-z_]+$/.test(p.get("type"))) f += `&type=eq.${p.get("type")}`;
      if (p.get("member_no") && /^\d+$/.test(p.get("member_no"))) {
        const mem = await db.one(`members?member_no=eq.${p.get("member_no")}&select=id`);
        if (!mem) return json([]);
        f += `&member_id=eq.${mem.id}`;
      }
      const before = Number(p.get("before"));
      if (before) f += `&id=lt.${before}`;
      return json(await db.get(
        `transactions?select=*,members(member_no,line_display_name,real_name)&order=id.desc&limit=100${f}`
      ));
    }

    // ---- ตั้งค่า ----
    if (path === "/settings" && method === "GET") {
      const rows = await db.get("settings?select=key,value");
      const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
      return json({
        rates: s.rates, limits: s.limits, slip2go: s.slip2go,
        messages: { ...DEFAULT_MESSAGES, ...(s.messages || {}) },
        message_defaults: DEFAULT_MESSAGES, message_hints: MESSAGE_HINTS,
      });
    }
    if (path === "/settings" && method === "PUT") {
      const b = await request.json();
      const rows = [];
      if (b.rates) {
        const rates = {};
        for (const k of ["tiger", "dragon", "pair", "tie"]) rates[k] = num(b.rates[k], `อัตราจ่าย ${k}`, { min: 0, max: 10000 });
        rows.push({ key: "rates", value: rates });
      }
      if (b.limits) {
        rows.push({ key: "limits", value: {
          min_bet: num(b.limits.min_bet, "เดิมพันขั้นต่ำ"),
          max_bet: num(b.limits.max_bet, "เดิมพันสูงสุด"),
          min_withdraw: num(b.limits.min_withdraw, "ถอนขั้นต่ำ", { min: 0.01 }),
        } });
      }
      if (b.messages) {
        const msgs = {};
        for (const [k, v] of Object.entries(b.messages)) {
          if (k in DEFAULT_MESSAGES && typeof v === "string" && v.trim() && v !== DEFAULT_MESSAGES[k]) {
            msgs[k] = v.slice(0, 1000);
          }
        }
        rows.push({ key: "messages", value: msgs });
      }
      if (b.slip2go) rows.push({ key: "slip2go", value: { enabled: false } }); // ยังไม่เปิดใช้
      if (rows.length) {
        await db.upsert("settings", rows.map((r) => ({ ...r, updated_at: new Date().toISOString() })), "key");
      }
      return json({ ok: true });
    }

    // ---- แจ้งเตือน ----
    if (path === "/notifications" && method === "GET") {
      const unread = url.searchParams.get("unread") === "1" ? "&is_read=eq.false" : "";
      const rows = await db.get(`notifications?select=*&order=id.desc&limit=30${unread}`);
      const cnt = await db.get("notifications?is_read=eq.false&select=id");
      return json({ items: rows, unread: cnt.length });
    }
    if (path === "/notifications/read" && method === "POST") {
      const { ids } = await request.json().catch(() => ({}));
      const f = Array.isArray(ids) && ids.length
        ? `id=in.(${ids.map(Number).filter(Number.isFinite).join(",")})`
        : "is_read=eq.false";
      await db.update(`notifications?${f}`, { is_read: true });
      return json({ ok: true });
    }

    return fail(404, "not found");
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message);
    console.error("api error", e?.message || e);
    const dup = String(e?.body || "").includes("23505");
    return fail(dup ? 409 : 500, dup ? "ข้อมูลซ้ำในระบบ" : "เกิดข้อผิดพลาดในระบบ");
  }
}

function cleanOverrides(o) {
  const out = {};
  if (!o || typeof o !== "object") return out;
  if (o.rates && typeof o.rates === "object") {
    const rates = {};
    for (const k of ["tiger", "dragon", "pair", "tie"]) {
      if (o.rates[k] !== "" && o.rates[k] != null) rates[k] = num(o.rates[k], `อัตราจ่าย ${k}`, { max: 10000 });
    }
    if (Object.keys(rates).length) out.rates = rates;
  }
  for (const k of ["min_bet", "max_bet"]) {
    if (o[k] !== "" && o[k] != null) out[k] = num(o[k], k);
  }
  return out;
}
