// ทดสอบบอททั้งเส้นด้วย fetch จำลอง (Supabase + LINE) — ไม่ต้องมีเน็ต
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker from "../src/index.js";

const env = {
  SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "svc",
  LINE_CHANNEL_SECRET: "secret", LINE_CHANNEL_ACCESS_TOKEN: "tok",
};
const GAME = { id: "g-game", line_group_id: "Cgame", kind: "game", active: true };
const ADMINGRP = { id: "g-adm", line_group_id: "Cadm", kind: "admin", active: true };
const member = (o = {}) => ({ id: "m1", member_no: "001", line_user_id: "U1", line_display_name: "สมชาย", status: "active", is_admin: false, credit: 1000, last_group_id: "g-game", profile_synced_at: new Date().toISOString(), ...o });

let calls, db;
function setup(overrides = {}) {
  calls = { line: [], rpc: [], inserts: [], updates: [] };
  db = { groups: [GAME, ADMINGRP], member: member(), rounds: [], rpc: {}, ...overrides };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s });
    if (u.host === "api.line.me") { calls.line.push({ path: u.pathname, body }); return json({}); }
    const p = u.pathname.replace("/rest/v1/", "");
    const q = decodeURIComponent(u.search);
    if (p.startsWith("rpc/")) { const n = p.slice(4); calls.rpc.push({ n, body }); const r = db.rpc[n]; return json(typeof r === "function" ? r(body) : r ?? { ok: true }); }
    if (init.method === "POST") { calls.inserts.push({ table: p, body }); return json([{ ...body, id: "new", member_no: "007" }]); }
    if (init.method === "PATCH") { calls.updates.push({ path: p + q, body }); return json([{}]); }
    if (p === "groups") {
      if (q.includes("line_group_id=eq.")) return json(db.groups.filter((g) => q.includes(`eq.${g.line_group_id}`)));
      if (q.includes("kind=eq.admin")) return json([ADMINGRP]);
    }
    if (p === "members") return json(q.includes("line_user_id=eq.") ? (db.member ? [db.member] : []) : [db.member]);
    if (p === "rounds") return json(db.rounds);
    if (p === "settings") return json([]);
    return json([]);
  };
}

async function send(events) {
  const body = JSON.stringify({ events });
  const sig = createHmac("sha256", env.LINE_CHANNEL_SECRET).update(body).digest("base64");
  const waits = [];
  const res = await worker.fetch(new Request("https://w/webhook", { method: "POST", body, headers: { "x-line-signature": sig } }), env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  return res;
}
const grp = (text, groupId = "Cgame", userId = "U1") => ({ type: "message", replyToken: "rt", source: { type: "group", groupId, userId }, message: { type: "text", text } });
const texts = () => calls.line.filter((c) => c.path.endsWith("reply")).flatMap((c) => c.body.messages.map((m) => m.text));

test("ลายเซ็นผิด → 401 / ถูก → 200", async () => {
  setup();
  const bad = await worker.fetch(new Request("https://w/webhook", { method: "POST", body: "{}", headers: { "x-line-signature": "nope" } }), env, { waitUntil() {} });
  assert.equal(bad.status, 401);
  assert.equal((await send([])).status, 200);
});

test("คุยกันในกลุ่ม → เงียบสนิท ไม่แตะฐานข้อมูล/ไลน์", async () => {
  setup();
  let touched = 0;
  const f = globalThis.fetch; globalThis.fetch = (...a) => { touched++; return f(...a); };
  await send([grp("สวัสดีทุกคน"), grp("555"), grp("วันนี้เอาเสือ")]);
  assert.equal(touched, 0);
});

test("ยังไม่เป็นสมาชิก พิมพ์ ส/100 → ตอบให้ติดต่อแอดมิน", async () => {
  setup({ member: null });
  await send([grp("ส/100")]);
  assert.deepEqual(texts(), ["คุณยังไม่ได้เป็นสมาชิก กรุณาติดต่อแอดมิน"]);
  calls = { ...calls, line: [] };
});

test("คนไม่ใช่สมาชิกพิมพ์ O → เงียบ", async () => {
  setup({ member: null });
  await send([grp("O")]);
  assert.deepEqual(texts(), []);
});

test("กลุ่มที่ยังไม่เปิดใช้งาน → เงียบ", async () => {
  setup({ groups: [{ ...GAME, active: false }] });
  await send([grp("ส/100")]);
  assert.deepEqual(texts(), []);
});

test("แทงสำเร็จ / เครดิตไม่พอ / เกินสูงสุด", async () => {
  setup({ rounds: [{ id: "r1", round_number: 3 }], rpc: { place_bet: { ok: true, credit: 900, bets: [{ type: "tiger", amount: 100 }] } } });
  await send([grp("ส/100")]);
  assert.deepEqual(calls.rpc[0], { n: "place_bet", body: { p_round: "r1", p_member: "m1", p_type: "tiger", p_amount: 100 } });
  assert.match(texts()[0], /รับเดิมพันแล้ว[\s\S]*เสือ \+100[\s\S]*เสือ=100[\s\S]*คงเหลือ: 900/);

  setup({ rounds: [{ id: "r1", round_number: 3 }], rpc: { place_bet: { ok: false, error: "over_max", max: 500, current: 500 } } });
  await send([grp("ส/50")]);
  assert.match(texts()[0], /เกินสูงสุดต่อการแทง \(500\)/);

  setup({ rounds: [], });
  await send([grp("ม/50")]);
  assert.equal(texts()[0], "ตอนนี้ยังไม่เปิดรับเดิมพัน");
});

test("แอดมิน: ใส่ผล ส / ม และสรุปผล", async () => {
  setup({ member: member({ is_admin: true }), rpc: {
    set_result: (b) => ({ ok: true, round_number: 5, result: b.p_result }),
    settle_round: { ok: true, round_number: 5, result: "ส", members: [{ name: "สมชาย", net: 380, credit: 1280 }, { name: "สมหญิง", net: -400, credit: 600 }] },
  } });
  await send([grp("ส"), grp("ม"), grp("y")]);
  assert.deepEqual(calls.rpc.map((c) => c.body?.p_result ?? c.n), ["ส", "ม", "settle_round"]);
  assert.match(texts()[0], /บันทึกผลรอบ #5: ส \(เสือชนะ\)/);
  assert.match(texts()[1], /ม \(มังกรชนะ\)/);
  assert.match(texts()[2], /ผล: ส \(เสือชนะ\)[\s\S]*\+380\s+1,280[\s\S]*-400\s+600/);
});

test("สมาชิกทั่วไปพิมพ์คำสั่งแอดมิน → เงียบ และไม่เรียก RPC", async () => {
  setup();
  await send([grp("O"), grp("y"), grp("ส"), grp("001+500")]);
  assert.deepEqual(texts(), []);
  assert.equal(calls.rpc.length, 0);
});

test("แอดมินเติมเครดิต 001+500", async () => {
  setup({ member: member({ is_admin: true }), rpc: { adjust_credit: { ok: true, name: "สมชาย", member_no: "001", credit: 1500, delta: 500 } } });
  await send([grp("001+500")]);
  assert.deepEqual(calls.rpc[0].body, { p_member_no: "001", p_delta: 500, p_by: "line:001", p_note: null });
  assert.equal(texts()[0], "คุณ สมชาย\nID: 001\nเติมเครดิต 500\nคงเหลือ: 1,500 💰");
});

test("ถอน: ตอบกลุ่ม + แจ้งกลุ่มแอดมิน / ซ้ำ → ปฏิเสธ", async () => {
  const wd = { ok: true, withdrawal_id: 9, credit: 700, name: "สมชาย", member_no: "001", real_name: "สมชาย ใจดี", bank_name: "กสิกร", bank_account: "1234567890", amount: 300 };
  setup({ rpc: { request_withdraw: wd } });
  await send([grp("ถอน/300")]);
  assert.match(texts()[0], /กำลังดำเนินการถอน[\s\S]*300/);
  const pushed = calls.line.find((c) => c.path.endsWith("push"));
  assert.equal(pushed.body.to, "Cadm");
  assert.match(pushed.body.messages[0].text, /รายการถอนใหม่ #9[\s\S]*1234567890[\s\S]*ยืนยันถอน 9/);

  setup({ rpc: { request_withdraw: { ok: false, error: "pending_exists" } } });
  await send([grp("ถอน/100")]);
  assert.match(texts()[0], /กำลังดำเนินการอยู่/);
  assert.equal(calls.line.filter((c) => c.path.endsWith("push")).length, 0);
});

test("กลุ่มแอดมิน: ยืนยัน/ยกเลิกถอน (เฉพาะแอดมิน และเฉพาะกลุ่มแอดมิน)", async () => {
  setup({ member: member({ is_admin: true }), rpc: { resolve_withdraw: (b) => ({ ok: true, id: b.p_id, action: b.p_action, amount: 300, name: "สมชาย", member_no: "001", credit: 700 }) } });
  await send([grp("ยืนยันถอน 9", "Cadm"), grp("ยกเลิกถอน 10", "Cadm")]);
  assert.match(texts()[0], /ยืนยันถอนสำเร็จ #9/);
  assert.match(texts()[1], /ยกเลิกรายการถอนสำเร็จ #10[\s\S]*คืนเครดิต 300/);
  // ในกลุ่มเดิมพัน ต้องไม่ทำงาน (กันข้อมูลบัญชีหลุด)
  setup({ member: member({ is_admin: true }) });
  await send([grp("ยืนยันถอน 9", "Cgame")]);
  assert.equal(calls.rpc.length, 0);
  // สมาชิกธรรมดาในกลุ่มแอดมิน → เงียบ
  setup();
  await send([grp("ยืนยันถอน 9", "Cadm")]);
  assert.equal(calls.rpc.length, 0);
});

test("OA: ลงทะเบียน / ผูกบัญชี / ช / ข้อความอื่นเงียบ", async () => {
  const dm = (text) => ({ type: "message", replyToken: "rt", source: { type: "user", userId: "U9" }, message: { type: "text", text } });
  setup({ member: null });
  await send([dm("ชื่อ: สมชาย ใจดี\nบัญชี: 1234567890\nธนาคาร: กสิกร")]);
  const ins = calls.inserts.find((i) => i.table === "members");
  assert.equal(ins.body.real_name, "สมชาย ใจดี");
  assert.equal(ins.body.bank_account, "1234567890");
  assert.match(texts()[0], /ลงทะเบียนสำเร็จ[\s\S]*ID: 007/);

  setup({ member: null, rpc: { link_member: { ok: true, member_no: "003", credit: 50 } } });
  await send([dm("ผูก 123456")]);
  assert.equal(calls.rpc[0].n, "link_member");
  assert.match(texts()[0], /ผูกบัญชีไลน์สำเร็จ[\s\S]*003/);

  setup();
  await send([dm("ช"), dm("ส/100"), dm("สวัสดี")]);
  assert.equal(texts().length, 1);
  assert.match(texts()[0], /เครดิต: 1,000/);
  assert.equal(calls.rpc.length, 0); // OA ไม่รับเดิมพัน
});

test("บอทเข้ากลุ่มใหม่ → บันทึกแบบยังไม่เปิดใช้ ไม่ตอบ", async () => {
  setup({ groups: [] });
  await send([{ type: "join", replyToken: "rt", source: { type: "group", groupId: "Cnew" } }]);
  const g = calls.inserts.find((i) => i.table === "groups");
  assert.deepEqual(g.body, { line_group_id: "Cnew", name: null, active: false });
  assert.deepEqual(texts(), []);
});

test("เหตุการณ์ที่ LINE ส่งซ้ำ ถูกข้าม", async () => {
  setup({ member: member({ is_admin: true }) });
  await send([{ ...grp("O"), deliveryContext: { isRedelivery: true } }]);
  assert.equal(calls.rpc.length, 0);
});
