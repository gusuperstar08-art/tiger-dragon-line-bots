// src/line.js
async function verifySignature(bodyText, signature, secret) {
  if (!signature || !secret) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(bodyText)));
  let bin = "";
  for (const b of sig) bin += String.fromCharCode(b);
  const expected = btoa(bin);
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}
function toMessage(m) {
  return typeof m === "string" ? { type: "text", text: m.slice(0, 5e3) } : m;
}
function chunkText(text, max = 4500) {
  if (text.length <= max) return [text];
  const out = [];
  let cur = "";
  for (const line of text.split("\n")) {
    if ((cur + "\n" + line).length > max && cur) {
      out.push(cur);
      cur = line;
    } else {
      cur = cur ? cur + "\n" + line : line;
    }
  }
  if (cur) out.push(cur);
  return out;
}
async function call(env, path, body) {
  const res = await fetch(`https://api.line.me${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` },
    body: JSON.stringify(body)
  });
  if (!res.ok) console.error("LINE", path, res.status, (await res.text()).slice(0, 300));
  return res.ok;
}
async function reply(env, replyToken, messages, pushTo) {
  const list = (Array.isArray(messages) ? messages : [messages]).flatMap(
    (m) => typeof m === "string" ? chunkText(m) : [m]
  );
  const first = list.slice(0, 5).map(toMessage);
  const rest = list.slice(5).map(toMessage);
  await call(env, "/v2/bot/message/reply", { replyToken, messages: first });
  for (let i = 0; i < rest.length && pushTo; i += 5) {
    await call(env, "/v2/bot/message/push", { to: pushTo, messages: rest.slice(i, i + 5) });
  }
}
async function push(env, to, messages) {
  const list = (Array.isArray(messages) ? messages : [messages]).flatMap(
    (m) => typeof m === "string" ? chunkText(m) : [m]
  );
  for (let i = 0; i < list.length; i += 5) {
    await call(env, "/v2/bot/message/push", { to, messages: list.slice(i, i + 5).map(toMessage) });
  }
}
async function getJson(env, path) {
  try {
    const res = await fetch(`https://api.line.me${path}`, {
      headers: { Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` }
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
async function getProfile(env, userId, groupId) {
  const p = await getJson(env, `/v2/bot/profile/${encodeURIComponent(userId)}`);
  if (p || !groupId) return p;
  return getJson(env, `/v2/bot/group/${encodeURIComponent(groupId)}/member/${encodeURIComponent(userId)}`);
}

// src/parse.js
var THAI_DIGITS = "๐๑๒๓๔๕๖๗๘๙";
function normalize(raw) {
  let t = String(raw ?? "").normalize("NFKC").replace(/[​-‍﻿]/g, "").trim();
  t = t.replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)));
  return t;
}
function isRegistrationMessage(raw) {
  const t = normalize(raw);
  return /ชื่อ\s*:/.test(t) && /บัญชี\s*:/.test(t) && /ธนาคาร\s*:/.test(t);
}
function parseRegistration(raw) {
  const text = normalize(raw);
  const pick = (re) => {
    const m = text.match(re);
    return m ? m[1].trim() : "";
  };
  const realName = pick(/ชื่อ\s*:\s*([^\n]+)/);
  const bankAccount = pick(/(?:เลข)?บัญชี\s*:\s*([^\n]+)/).replace(/[\s-]/g, "");
  const bankName = pick(/ธนาคาร\s*:\s*([^\n]+)/);
  if (!realName || !bankAccount || !bankName) return null;
  if (!/^\d{6,20}$/.test(bankAccount)) return null;
  return { realName, bankAccount, bankName };
}
function parseLinkCode(raw) {
  const m = normalize(raw).match(/^ผูก\s*(\d{6})$/);
  return m ? m[1] : null;
}

// src/commands.js
var COMMAND_DEFS = [
  { id: "bet_tiger", cmd: "bet", extra: { type: "tiger" }, syntax: "amount", role: "member", label: "แทงเสือ", desc: "แทงเสือ ตามด้วย /จำนวน", defaults: ["ส"] },
  { id: "bet_dragon", cmd: "bet", extra: { type: "dragon" }, syntax: "amount", role: "member", label: "แทงมังกร", desc: "แทงมังกร ตามด้วย /จำนวน", defaults: ["ม"] },
  { id: "bet_pair", cmd: "bet", extra: { type: "pair" }, syntax: "amount", role: "member", label: "แทงคู่", desc: "แทงคู่ ตามด้วย /จำนวน", defaults: ["ค"] },
  { id: "bet_tie", cmd: "bet", extra: { type: "tie" }, syntax: "amount", role: "member", label: "แทงเสมอ", desc: "แทงเสมอ ตามด้วย /จำนวน", defaults: ["เสมอ"] },
  { id: "cancel", cmd: "cancel", syntax: "plain", role: "member", label: "ยกเลิกเดิมพัน", desc: "ยกเลิกเดิมพันของตัวเอง (ตอนรอบยังเปิด)", defaults: ["ย"] },
  { id: "me", cmd: "me", syntax: "plain", role: "member", label: "ดูข้อมูล/เครดิต", desc: "ดูเครดิตและเดิมพันรอบนี้", defaults: ["ช"] },
  { id: "withdraw", cmd: "withdraw", syntax: "amount", role: "member", label: "ถอนเครดิต", desc: "ขอถอน ตามด้วย /จำนวน (หักเครดิตทันที)", defaults: ["ถอน"] },
  { id: "bank", cmd: "bank", syntax: "plain", role: "member", label: "ดูบัญชีฝากเงิน", desc: "แสดงเลขบัญชีสำหรับโอนฝาก (ตั้งค่าในเว็บ)", defaults: ["บช"] },
  { id: "help", cmd: "help", syntax: "plain", role: "member", label: "ดูคำสั่งทั้งหมด", desc: "แสดงรายการคำสั่ง (ตามสิทธิ์ของผู้พิมพ์)", defaults: ["/help"] },
  { id: "open", cmd: "open", syntax: "plain", role: "admin", label: "เปิดรอบ", desc: "เปิดรอบใหม่ในกลุ่มนี้", defaults: ["O"] },
  { id: "close", cmd: "close", syntax: "plain", role: "admin", label: "ปิดรอบ", desc: "ปิดรับเดิมพัน", defaults: ["X"] },
  { id: "list", cmd: "list", syntax: "plain", role: "admin", label: "รายการเดิมพัน", desc: "ดูเดิมพันทั้งหมดในรอบ", defaults: ["A"] },
  { id: "res_mk", cmd: "result", extra: { result: "มค" }, syntax: "plain", role: "admin", label: "ผล: มังกร+คู่", desc: "ใส่ผล มังกรชนะ + คู่ (ต้องปิดรอบก่อน)", defaults: ["มค"] },
  { id: "res_sk", cmd: "result", extra: { result: "สค" }, syntax: "plain", role: "admin", label: "ผล: เสือ+คู่", desc: "ใส่ผล เสือชนะ + คู่", defaults: ["สค"] },
  { id: "res_tie", cmd: "result", extra: { result: "เสมอ" }, syntax: "plain", role: "admin", label: "ผล: เสมอ+คู่", desc: "ใส่ผล เสมอ + คู่", defaults: ["เสมอ"] },
  { id: "res_s", cmd: "result", extra: { result: "ส" }, syntax: "plain", role: "admin", label: "ผล: เสือล้วน", desc: "ใส่ผล เสือชนะอย่างเดียว (คู่/เสมอแพ้)", defaults: ["ส"] },
  { id: "res_m", cmd: "result", extra: { result: "ม" }, syntax: "plain", role: "admin", label: "ผล: มังกรล้วน", desc: "ใส่ผล มังกรชนะอย่างเดียว (คู่/เสมอแพ้)", defaults: ["ม"] },
  { id: "revert", cmd: "revert", syntax: "id", role: "admin", label: "ย้อนสรุปผลรอบเก่า", desc: "ย้อนสรุปผลรอบที่สรุปแล้ว เช่น Cc 7 (ดึงเงินคืน คืนทุน แล้วใส่ผลใหม่ + Y)", defaults: ["Cc"] },
  { id: "board", cmd: "board", syntax: "plain", role: "member", label: "กระดานผลย้อนหลัง", desc: "แสดงผลย้อนหลังเป็นกระดาน 60 ผล (แสดงอัตโนมัติหลังสรุปผลด้วย)", defaults: ["S"] },
  { id: "clear_round", cmd: "clear_round", syntax: "plain", role: "admin", label: "เริ่มนับรอบใหม่ (Clear Round)", desc: "ล้างเลขรอบ ให้รอบถัดไปเริ่มที่ #1 และเริ่มกระดานใหม่ (ทำได้เมื่อไม่มีรอบค้าง)", defaults: ["Cr"] },
  { id: "clear", cmd: "clear", syntax: "plain", role: "admin", label: "ล้างผล", desc: "ล้างผลที่ใส่ผิด แล้วใส่ใหม่", defaults: ["Cc"] },
  { id: "settle", cmd: "settle", syntax: "plain", role: "admin", label: "สรุปผล จ่ายเงิน", desc: "สรุปรอบและจ่ายเครดิต", defaults: ["Y"] },
  { id: "wd_list", cmd: "wd_list", syntax: "plain", role: "admin_group", label: "รายการถอนรอ", desc: "ดูรายการถอนที่รอดำเนินการ", defaults: ["ถอนรอ"] },
  { id: "wd_confirm", cmd: "wd_confirm", syntax: "id", role: "admin_group", label: "ยืนยันถอน", desc: "ยืนยันว่าโอนแล้ว ตามด้วยเลขรายการ", defaults: ["ยืนยันถอน"] },
  { id: "wd_cancel", cmd: "wd_cancel", syntax: "id", role: "admin_group", label: "ยกเลิกถอน", desc: "ยกเลิกและคืนเครดิต ตามด้วยเลขรายการ", defaults: ["ยกเลิกถอน"] }
];
var FIXED_COMMANDS = [
  { role: "admin", label: "เติมเครดิต", example: "001+500", desc: "เติมเครดิตให้ ID 001 (ใช้ได้ในกลุ่มเดิมพันและกลุ่มแอดมิน)" },
  { role: "admin", label: "หักเครดิต", example: "001-500", desc: "หักเครดิตจาก ID 001 (หักเกินยอดคงเหลือไม่ได้)" }
];
var MEMBER_COMMANDS = /* @__PURE__ */ new Set(["bet", "cancel", "me", "withdraw", "help", "bank", "board"]);
var ADMIN_COMMANDS = /* @__PURE__ */ new Set([
  "credit",
  "open",
  "close",
  "list",
  "settle",
  "clear",
  "revert",
  "clear_round",
  "result",
  "wd_list",
  "wd_confirm",
  "wd_cancel"
]);
var DEF_BY_ID = Object.fromEntries(COMMAND_DEFS.map((d) => [d.id, d]));
var lc = (s) => s.toLowerCase();
var memo = /* @__PURE__ */ new Map();
function compileCommands(overrides = {}) {
  const key = JSON.stringify(overrides || {});
  if (memo.has(key)) return memo.get(key);
  const byId = {};
  const maps = { plain: /* @__PURE__ */ new Map(), amount: /* @__PURE__ */ new Map(), id: /* @__PURE__ */ new Map() };
  for (const d of COMMAND_DEFS) {
    const aliases = (overrides?.[d.id] && overrides[d.id].length ? overrides[d.id] : d.defaults).map(normalize);
    byId[d.id] = aliases;
    for (const a of aliases) maps[d.syntax].set(lc(a), d);
  }
  const compiled = { ...maps, byId };
  if (memo.size > 20) memo.clear();
  memo.set(key, compiled);
  return compiled;
}
function commandsFromSettings(settings) {
  try {
    return compileCommands(settings?.commands || {});
  } catch {
    return compileCommands({});
  }
}
function parseCommand(raw, compiled = compileCommands({})) {
  const text = normalize(raw);
  if (!text || text.length > 60) return null;
  let m;
  if (m = text.match(/^(\S+?)\s*\/\s*(\d{1,9}(?:\.\d{1,2})?)$/)) {
    const d = compiled.amount.get(lc(m[1]));
    if (d) {
      if (d.cmd === "bet") return /^\d+$/.test(m[2]) ? { cmd: "bet", ...d.extra, amount: parseInt(m[2], 10) } : null;
      return { cmd: d.cmd, amount: parseFloat(m[2]) };
    }
  }
  if (m = text.match(/^(\d{3,})\s*([+\-])\s*(\d{1,9}(?:\.\d{1,2})?)$/)) {
    return { cmd: "credit", memberNo: m[1], sign: m[2], amount: parseFloat(m[3]) };
  }
  const p = compiled.plain.get(lc(text));
  if (p) return { cmd: p.cmd, ...p.extra || {} };
  if (m = text.match(/^(\S+?)\s*#?\s*(\d{1,9})$/)) {
    const d = compiled.id.get(lc(m[1]));
    if (d) return { cmd: d.cmd, id: parseInt(m[2], 10) };
  }
  return null;
}
function validateOverrides(input) {
  const out = {};
  const seen = { plain: /* @__PURE__ */ new Map(), amount: /* @__PURE__ */ new Map(), id: /* @__PURE__ */ new Map() };
  const finalAliases = {};
  for (const d of COMMAND_DEFS) {
    let list = input?.[d.id];
    if (typeof list === "string") list = list.split(/[,\n]/);
    if (Array.isArray(list)) {
      list = [...new Set(list.map((s) => normalize(s)).filter(Boolean))];
      if (!list.length) list = d.defaults.slice();
    } else {
      list = d.defaults.slice();
    }
    for (const a of list) {
      if (a.length > 20) return { ok: false, error: `"${a}" ยาวเกิน 20 ตัวอักษร (${d.label})` };
      if (/\s/.test(a)) return { ok: false, error: `"${a}" มีช่องว่าง ไม่ได้ (${d.label})` };
      if (d.syntax !== "plain" && /[\/#]/.test(a)) return { ok: false, error: `"${a}" ใส่ / หรือ # ไม่ได้ (${d.label})` };
      if (/^\d+$/.test(a)) return { ok: false, error: `"${a}" เป็นตัวเลขล้วน ใช้ไม่ได้ (${d.label}) เพราะชนกับรหัสสมาชิก/จำนวน` };
      if (/^\d{3,}[+\-]/.test(a)) return { ok: false, error: `"${a}" ชนกับรูปแบบเติมเครดิต (${d.label})` };
      const k = lc(a);
      const prev = seen[d.syntax].get(k);
      if (prev && prev !== d.id) {
        return { ok: false, error: `"${a}" ซ้ำกันระหว่าง "${DEF_BY_ID[prev].label}" กับ "${d.label}"` };
      }
      seen[d.syntax].set(k, d.id);
    }
    finalAliases[d.id] = list;
    const isDefault = list.length === d.defaults.length && list.every((a, i) => a === d.defaults[i]);
    if (!isDefault) out[d.id] = list;
  }
  return { ok: true, overrides: out };
}
var ROLE_TITLE = { member: "สมาชิก", admin: "แอดมิน (กลุ่มเดิมพัน)", admin_group: "แอดมิน (กลุ่มแอดมิน)" };
function exampleOf(d, aliases) {
  const a = aliases[0];
  return d.syntax === "amount" ? `${a}/100` : d.syntax === "id" ? `${a} 12` : a;
}
function helpText(compiled, { isAdmin, where }) {
  const roles = where === "admin" ? ["member", "admin_group"] : isAdmin ? ["member", "admin"] : ["member"];
  const lines = ["📖 คำสั่งทั้งหมด"];
  for (const role of roles) {
    const defs = COMMAND_DEFS.filter((d) => d.role === role && !(where === "admin" && role === "member" && !["me", "help"].includes(d.id)));
    lines.push("", `【${ROLE_TITLE[role]}】`);
    for (const d of defs) {
      const aliases = compiled.byId[d.id];
      const extra = aliases.length > 1 ? ` (หรือ ${aliases.slice(1).join(", ")})` : "";
      lines.push(`${exampleOf(d, aliases)}${extra} — ${d.label}`);
    }
    if (role === "admin" || role === "admin_group") {
      for (const f of FIXED_COMMANDS) lines.push(`${f.example} — ${f.label}`);
    }
  }
  return lines.join("\n");
}

// src/settings.js
var cache = { at: 0, value: {} };
async function loadSettings(db) {
  if (Date.now() - cache.at > 1e4) {
    try {
      const rows = await db.get("settings?select=key,value&key=not.like.img_*");
      cache = { at: Date.now(), value: Object.fromEntries(rows.map((r) => [r.key, r.value])) };
    } catch (e) {
      console.error("loadSettings", e.message);
      cache.at = Date.now();
    }
  }
  return cache.value;
}
function flexConfig(settings) {
  const f = settings?.flex || {};
  return { enabled: f.enabled !== false, off: Array.isArray(f.off) ? f.off : [] };
}

// src/db.js
var DbError = class extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
};
var cleanEnv = (v) => String(v ?? "").trim().replace(/^["'`]+|["'`]+$/g, "").trim();
function createDb(env) {
  const base = cleanEnv(env.SUPABASE_URL).replace(/\/$/, "");
  const key = cleanEnv(env.SUPABASE_SERVICE_ROLE_KEY);
  async function request(method, path, body, prefer) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        apikey: key,
        // คีย์แบบ JWT (service_role เดิม) ส่งเป็น Bearer ได้ ส่วนคีย์ใหม่ sb_secret_ ส่งเฉพาะ apikey
        ...key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {},
        "Content-Type": "application/json",
        ...prefer ? { Prefer: prefer } : {}
      },
      body: body === void 0 ? void 0 : JSON.stringify(body)
    });
    const text = await res.text();
    if (!res.ok) throw new DbError(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`, res.status, text);
    return text ? JSON.parse(text) : null;
  }
  return {
    get: (path) => request("GET", `/rest/v1/${path}`),
    insert: (table, row) => request("POST", `/rest/v1/${table}`, row, "return=representation"),
    upsert: (table, row, onConflict) => request(
      "POST",
      `/rest/v1/${table}?on_conflict=${onConflict}`,
      row,
      "return=representation,resolution=merge-duplicates"
    ),
    update: (path, patch) => request("PATCH", `/rest/v1/${path}`, patch, "return=representation"),
    remove: (path) => request("DELETE", `/rest/v1/${path}`, void 0, "return=representation"),
    rpc: (name, args = {}) => request("POST", `/rest/v1/rpc/${name}`, args),
    async one(path) {
      const rows = await this.get(path);
      return rows[0] || null;
    }
  };
}
function safeFilter(s) {
  return String(s ?? "").replace(/[,()*%\\"'`;]/g, " ").trim().slice(0, 60);
}

// src/messages.js
var DEFAULT_MESSAGES = {
  not_member: "คุณยังไม่ได้เป็นสมาชิก กรุณาติดต่อแอดมิน",
  suspended: "บัญชีของคุณถูกระงับ กรุณาติดต่อแอดมิน",
  round_open: "เปิดรอบที่ #{round} แล้ว\nสมาชิกวางเดิมพันได้",
  round_close: "ปิดรอบที่ #{round} แล้ว\nไม่รับเดิมพันเพิ่ม",
  round_exists: "มีรอบที่ #{round} ค้างอยู่ (สถานะ: {status})\nต้องสรุปด้วย Y ก่อน",
  no_open_round: "ตอนนี้ยังไม่เปิดรับเดิมพัน",
  bet_ok: "รับเดิมพันแล้ว\nคุณ {name}\n{type} +{amount}\n\nรายการของคุณ:\n{summary}\nหักเครดิต: {amount}\nคงเหลือ: {credit} 💰",
  bet_below_min: "เดิมพันขั้นต่ำ {min}",
  bet_over_max: "เกินสูงสุดต่อการแทง ({max})\nคุณแทง{type}ไปแล้ว {current}",
  bet_opposite: "ห้ามลงเสือและมังกรพร้อมกันในรอบเดียวกัน",
  no_credit: "เครดิตไม่พอ\nคงเหลือ: {credit} 💰",
  cancel_ok: "ยกเลิกเดิมพันแล้ว คืน {amount} 💰\nคงเหลือ: {credit} 💰",
  cancel_none: "คุณไม่มีรายการเดิมพันในรอบนี้",
  cancel_closed: "ไม่มีรอบที่เปิดอยู่ หรือปิดรอบแล้ว ยกเลิกไม่ได้",
  credit_added: "คุณ {name}\nID: {id}\nเติมเครดิต {amount}\nคงเหลือ: {credit} 💰",
  credit_deducted: "คุณ {name}\nID: {id}\nหักเครดิต {amount}\nคงเหลือ: {credit} 💰",
  withdraw_started: "กำลังดำเนินการถอน\nคุณ {name} ถอน {amount} 💰\nคงเหลือ: {credit} 💰",
  withdraw_busy: "คุณมีรายการถอนที่กำลังดำเนินการอยู่\nกรุณารอแอดมินดำเนินการก่อน",
  withdraw_below_min: "ถอนขั้นต่ำ {min}",
  profile: "คุณ: {name}\nID: {id}\nเครดิต: {credit} 💰",
  register_help: "สมัครสมาชิก พิมพ์แบบนี้:\nชื่อ: ชื่อจริง นามสกุล\nบัญชี: xxxxxxxxxx\nธนาคาร: ชื่อธนาคาร",
  register_ok: "ลงทะเบียนสำเร็จ\nคุณ {name}\nID: {id}\nเครดิต: 0\n\nเข้ากลุ่มเดิมพันแล้วพิมพ์คำสั่งได้เลย",
  register_exists: "คุณลงทะเบียนไปแล้ว\nID: {id}",
  register_bad: "รูปแบบไม่ถูกต้อง\n\nพิมพ์แบบนี้:\nชื่อ: ชื่อจริง นามสกุล\nบัญชี: xxxxxxxxxx (ตัวเลขเท่านั้น)\nธนาคาร: ชื่อธนาคาร",
  link_ok: "ผูกบัญชีไลน์สำเร็จ\nID: {id}\nเครดิต: {credit} 💰",
  link_bad: "รหัสผูกบัญชีไม่ถูกต้องหรือหมดอายุ กรุณาติดต่อแอดมิน",
  link_in_use: "บัญชีไลน์นี้ผูกกับสมาชิกอื่นอยู่แล้ว กรุณาติดต่อแอดมิน",
  follow: "ยินดีต้อนรับ\n\n{register_help}",
  welcome_back: "🤗 ยินดีต้อนรับเข้าสู่กลุ่มอีกครั้ง\n🧑‍💻 คุณ {name} 🖤\n🔖 รหัสสมาชิก: {id}\n💰 ยอดเครดิต: {credit} ฿.",
  reverting_cancel: "กำลังย้อนสรุปผลรอบที่ #{round}\n❌ ไม่สามารถยกเลิกได้",
  reverting_bet: "กำลังย้อนสรุปผลรอบที่ #{round}\n❌ ไม่สามารถเดิมพันได้",
  reverting_withdraw: "กำลังย้อนสรุปผลรอบที่ #{round}\n❌ ยังถอนไม่ได้ กรุณารอสรุปผลใหม่",
  clear_round_ok: "✅ Clear Round สำเร็จ\nรอบถัดไปเริ่มที่ #1",
  clear_round_active: "ยังมีรอบที่ #{round} ค้างอยู่ กรุณาสรุปผลก่อน จึงจะ Clear Round ได้",
  board_empty: "ยังไม่มีผลย้อนหลัง",
  revert_no_round: "ไม่พบรอบที่ #{round}",
  revert_not_settled: "รอบที่ #{round} ยังไม่ได้สรุปผล (ถ้าใส่ผลผิด ใช้คำสั่งล้างผลได้เลย)",
  revert_active: "ตอนนี้มีรอบที่ #{active} ยังไม่สรุป\nกรุณาสรุปรอบนั้นก่อน จึงจะย้อนรอบที่ #{round} ได้"
};
var MESSAGE_HINTS = {
  not_member: "ตอบเมื่อคนที่ยังไม่สมัครพิมพ์คำสั่ง",
  suspended: "ตอบเมื่อบัญชีถูกระงับ",
  round_open: "{round}",
  round_close: "{round}",
  round_exists: "{round} {status}",
  no_open_round: "",
  bet_ok: "{name} {type} {amount} {summary} {credit}",
  bet_below_min: "{min}",
  bet_over_max: "{max} {type} {current}",
  bet_opposite: "",
  no_credit: "{credit}",
  cancel_ok: "{amount} {credit}",
  cancel_none: "",
  cancel_closed: "",
  credit_added: "{name} {id} {amount} {credit}",
  credit_deducted: "{name} {id} {amount} {credit}",
  withdraw_started: "{name} {amount} {credit}",
  withdraw_busy: "",
  withdraw_below_min: "{min}",
  profile: "{name} {id} {credit}",
  register_help: "",
  register_ok: "{name} {id}",
  register_exists: "{id}",
  register_bad: "",
  link_ok: "{id} {credit}",
  link_bad: "",
  link_in_use: "",
  follow: "{register_help}",
  welcome_back: "{name} {id} {credit}  (บรรทัดแรกเป็นตัวหนาในการ์ด)",
  reverting_cancel: "{round}",
  reverting_bet: "{round}",
  reverting_withdraw: "{round}",
  clear_round_ok: "",
  clear_round_active: "{round}",
  board_empty: "",
  revert_no_round: "{round}",
  revert_not_settled: "{round}",
  revert_active: "{round} {active}"
};
function messagesFrom(settings) {
  return { ...DEFAULT_MESSAGES, ...settings?.messages || {} };
}
async function loadMessages(db) {
  return messagesFrom(await loadSettings(db));
}
function render(template, vars = {}) {
  return String(template).replace(/\{(\w+)\}/g, (_, k) => vars[k] === void 0 ? `{${k}}` : vars[k]);
}
function fmt(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n);
  const s = Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  const [i, d] = s.split(".");
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (d ? "." + d : "");
}
var TYPE_TH = { tiger: "เสือ", dragon: "มังกร", pair: "คู่", tie: "เสมอ" };
var RESULT_TH = {
  มค: "มังกรชนะ + คู่",
  สค: "เสือชนะ + คู่",
  เสมอ: "เสมอ + คู่",
  ส: "เสือชนะ",
  ม: "มังกรชนะ"
};
var STATUS_TH = { open: "เปิดรับเดิมพัน", closed: "ปิดรับแล้ว", settled: "สรุปแล้ว" };

// src/flex.js
var FLEX_KEYS = [
  ["bet_ok", "รับเดิมพันสำเร็จ"],
  ["round_open", "เปิดรอบ"],
  ["round_close", "ปิดรอบ"],
  ["settle", "สรุปผลรอบ"],
  ["list", "รายการเดิมพัน (A)"],
  ["credit", "เติม/หักเครดิต"],
  ["withdraw_started", "กำลังดำเนินการถอน"],
  ["profile", "ข้อมูลสมาชิก (ช)"],
  ["withdraw_notice", "แจ้งถอนในกลุ่มแอดมิน (มีปุ่มยืนยัน/ยกเลิก)"],
  ["bank", "บัญชีสำหรับฝาก (บช)"],
  ["result", "สรุปผลก่อนยืนยัน (ใส่ผล มค/สค/เสมอ/ส/ม)"],
  ["revert", "ย้อนสรุปผล (Cc เลขรอบ)"],
  ["welcome", "ต้อนรับสมาชิกกลับเข้ากลุ่ม"],
  ["board", "กระดานผลย้อนหลัง (S / หลัง Y)"]
];
var C = {
  tiger: "#E8590C",
  dragon: "#2F9E44",
  pair: "#7048E8",
  tie: "#495057",
  ok: "#2F9E44",
  bad: "#E03131",
  gold: "#B9842A",
  ink: "#212529",
  mute: "#868E96",
  dark: "#343A40"
};
var RESULT_COLOR = { มค: C.dragon, สค: C.tiger, เสมอ: C.tie, ส: C.tiger, ม: C.dragon };
var txt = (text, o = {}) => ({ type: "text", text: String(text ?? "").trim() || "-", wrap: true, ...o });
var kv = (k, v, o = {}) => ({
  type: "box",
  layout: "horizontal",
  spacing: "sm",
  contents: [
    txt(k, { size: "sm", color: C.mute, flex: 3 }),
    txt(v, { size: "sm", align: "end", flex: 5, color: o.color || C.ink, weight: o.bold ? "bold" : "regular" })
  ]
});
var carousel = (bubbles) => bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles };
var chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
var DEFAULT_THEME = { from: "#6A2C9E", to: "#12011F", gold: "#FFD76A", cream: "#FFF1C9" };
var P = { ...DEFAULT_THEME, white: "#FFFFFF" };
function setTheme(t) {
  const ok = (v) => typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v);
  for (const k of Object.keys(DEFAULT_THEME)) P[k] = ok(t?.[k]) ? t[k] : DEFAULT_THEME[k];
}
var STYLE_KEYS = [
  ["list", "รายการเดิมพัน (A)"],
  ["settle", "สรุปผล (Y)"],
  ["revert", "ย้อนสรุปผล (Cc เลขรอบ)"],
  ["credit", "เติม/หักเครดิต"],
  ["withdraw_started", "กำลังดำเนินการถอน"],
  ["withdraw_notice", "แจ้งถอน (กลุ่มแอดมิน)"],
  ["welcome", "ต้อนรับกลับเข้ากลุ่ม"],
  ["board", "กระดานผลย้อนหลัง (S)"],
  ["round", "เปิด/ปิดรอบ (กรณีไม่มีรูป)"]
];
var STYLE_FIELDS = ["headBg", "headText", "bodyBg", "text", "size", "pos", "neg"];
var STYLE_SIZES = ["xs", "sm", "md", "lg"];
var STY = {};
function setStyles(o) {
  STY = o && typeof o === "object" ? o : {};
}
function defaultStyle() {
  return { headBg: P.from, headText: P.gold, bodyBg: "#FFFFFF", text: "#212529", size: "sm", pos: "#2F9E44", neg: "#E03131" };
}
function cleanStyle(o) {
  const out = {};
  for (const k of STYLE_FIELDS) {
    const v = o?.[k];
    if (k === "size" ? STYLE_SIZES.includes(v) : typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v)) out[k] = v;
  }
  return out;
}
var S = (key) => ({ ...defaultStyle(), ...cleanStyle(STY[key]) });
var SIZE_UP = { xs: "sm", sm: "md", md: "lg", lg: "xl" };
function shell(key, { title, body, footer, hero }) {
  const st = S(key);
  const b = { type: "bubble", size: "mega" };
  if (title) b.header = {
    type: "box",
    layout: "vertical",
    backgroundColor: st.headBg,
    paddingAll: "md",
    contents: [txt(title, { size: SIZE_UP[st.size], weight: "bold", color: st.headText, align: "center" })]
  };
  if (hero) b.hero = hero;
  b.body = { type: "box", layout: "vertical", spacing: "sm", paddingAll: "md", backgroundColor: st.bodyBg, contents: body };
  if (footer?.length) b.footer = { type: "box", layout: "horizontal", spacing: "sm", contents: footer };
  return { b, st };
}
var bt = (st, text, o = {}) => txt(text, { size: st.size, color: st.text, ...o });
var rowSep = () => ({ type: "separator", margin: "sm", color: "#D9D9E3" });
var memberRow = (st, left, mid, right) => ({
  type: "box",
  layout: "horizontal",
  spacing: "sm",
  margin: "sm",
  contents: [left, ...mid ? [mid] : [], right]
});
var purple = () => ({ type: "linearGradient", angle: "180deg", startColor: P.from, endColor: P.to });
var pt = (text, o = {}) => txt(text, { color: P.cream, ...o });
var pkv = (k, v, o = {}) => ({
  type: "box",
  layout: "horizontal",
  spacing: "sm",
  contents: [pt(k, { size: "md", weight: "bold", color: o.kc || P.gold, flex: 5 }), pt(v, { size: "md", weight: "bold", align: "end", flex: 4, color: o.vc || P.white })]
});
var psep = () => ({ type: "separator", margin: "md", color: "#8E6BB8" });
function memberPanel(v) {
  const played = v.played ? `🎯เล่นวันนี้ ${fmt(v.played.rounds)} รอบ | รวม ${fmt(v.played.total)} เครดิต` : null;
  const info = {
    type: "box",
    layout: "vertical",
    spacing: "none",
    flex: 1,
    contents: [
      pt(`[${v.id || "-"}] ${v.name || ""}`, { size: "lg", weight: "bold", color: P.white }),
      pt(`💰เครดิต: ${fmt(v.credit)}`, { size: "sm", weight: "bold" }),
      ...played ? [pt(played, { size: "xs", weight: "bold" })] : []
    ]
  };
  const head = v.pic && /^https:\/\//.test(v.pic) ? { type: "box", layout: "horizontal", spacing: "md", alignItems: "center", contents: [
    {
      type: "box",
      layout: "vertical",
      width: "48px",
      height: "48px",
      cornerRadius: "24px",
      borderWidth: "2px",
      borderColor: P.gold,
      contents: [{ type: "image", url: v.pic, size: "full", aspectMode: "cover", aspectRatio: "1:1" }]
    },
    info
  ] } : info;
  const body = [head];
  if (v.bets?.length) {
    body.push(
      { type: "box", layout: "vertical", margin: "lg", paddingAll: "md", cornerRadius: "md", backgroundColor: "#00000033", spacing: "sm", contents: [
        pt(`[ ข้อมูลเดิมพันรอบที่ #${v.round} ]`, { size: "md", weight: "bold", align: "center", color: P.gold }),
        psep(),
        ...v.bets.map((b) => pkv(`เดิมพัน : ${TYPE_TH[b.type]} ${TYPE_EMOJI[b.type] || ""}`, `${fmt(b.amount)} ฿.`)),
        psep(),
        pkv("ยอดเดิมพันรวม", `${fmt(v.bets.reduce((s, b) => s + Number(b.amount), 0))} ฿.`, { kc: P.white })
      ] }
    );
  }
  return { type: "bubble", size: "mega", body: { type: "box", layout: "vertical", background: purple(), backgroundColor: P.to, paddingAll: "md", contents: body } };
}
var TYPE_EMOJI = { tiger: "🐯", dragon: "🐲", pair: "🃏", tie: "⚖️" };
function betCard(v) {
  return memberPanel({ id: v.id, name: v.name, credit: v.credit, played: v.played, round: v.round, bets: v.bets });
}
function roundCard(open, round, img) {
  const label = open ? `🟢 เปิดรอบที่ #${round}` : `🔴 ปิดรอบที่ #${round}`;
  if (img?.url && /^https:\/\//.test(img.url)) {
    const ratio = img.w && img.h && img.h <= img.w * 3 ? `${img.w}:${img.h}` : "20:13";
    return {
      type: "bubble",
      size: "mega",
      hero: { type: "image", url: img.url, size: "full", aspectRatio: ratio, aspectMode: "cover" },
      body: { type: "box", layout: "vertical", paddingAll: "md", contents: [txt(label, { size: "xl", weight: "bold", align: "center", color: C.ink })] }
    };
  }
  const { b, st } = shell("round", { title: label, body: [] });
  b.body.contents = [bt(st, open ? "สมาชิกวางเดิมพันได้" : "ไม่รับเดิมพันเพิ่ม", { align: "center" })];
  return b;
}
function bankCard(v) {
  return {
    type: "bubble",
    size: "mega",
    header: {
      type: "box",
      layout: "vertical",
      background: purple(),
      backgroundColor: P.from,
      paddingAll: "md",
      contents: [pt("🏦 บัญชีสำหรับฝาก", { size: "lg", weight: "bold", color: P.gold, align: "center" })]
    },
    body: { type: "box", layout: "vertical", spacing: "md", paddingAll: "lg", contents: [
      kv("ธนาคาร", `🟢 ${v.bank || "-"}`, { bold: true }),
      kv("ชื่อบัญชี", v.name || "-", { bold: true }),
      kv("เลขบัญชี", v.number || "-", { bold: true })
    ] },
    footer: { type: "box", layout: "vertical", contents: [
      {
        type: "button",
        style: "primary",
        color: P.from,
        height: "sm",
        action: { type: "clipboard", label: "คัดลอกเลขบัญชี", clipboardText: String(v.number || "").slice(0, 1e3) }
      }
    ] }
  };
}
var ROWS_PER_BUBBLE = 12;
var MAX_BUBBLES = 10;
var MAX_BYTES = 4e4;
var fits = (card) => new TextEncoder().encode(JSON.stringify(card)).length <= MAX_BYTES ? card : null;
var idName = (m) => `[${m.id || m.member_no || "-"}] ${m.name || ""}`;
function settleCard(r) {
  const pages = r.members.length ? chunk(r.members, ROWS_PER_BUBBLE) : [[]];
  if (pages.length > MAX_BUBBLES) return null;
  return fits(carousel(pages.map((rows, i) => {
    const { b, st } = shell("settle", { title: `สรุปผลเดิมพันรอบที่ #${r.round_number}`, body: [] });
    const body = [];
    if (!rows.length) body.push(bt(st, "ไม่มีรายการเดิมพัน", { align: "center", color: C.mute }));
    rows.forEach((m, j) => {
      body.push(rowSep());
      body.push(memberRow(
        st,
        bt(st, idName(m), { flex: 5, weight: "bold" }),
        bt(st, m.net >= 0 ? `+${fmt(m.net)}` : fmt(m.net), { flex: 3, align: "center", weight: "bold", color: m.net >= 0 ? st.pos : st.neg }),
        bt(st, fmt(m.credit), { flex: 3, align: "end" })
      ));
    });
    if (pages.length > 1) body.push(rowSep(), bt(st, `หน้า ${i + 1}/${pages.length}`, { size: "xs", align: "center", color: C.mute }));
    b.body.contents = body;
    return b;
  })));
}
var PER_MSG = 60;
var splitMsgs = (arr) => arr.length ? chunk(arr, PER_MSG) : [[]];
function settleCards(r) {
  const cards = splitMsgs(r.members).map((m) => settleCard({ ...r, members: m }));
  return cards.some((c) => !c) ? null : cards;
}
function listCards(v) {
  const cards = splitMsgs(v.members).map((m) => listCard({ ...v, members: m }));
  return cards.some((c) => !c) ? null : cards;
}
function revertCard(r) {
  const pages = r.members.length ? chunk(r.members, ROWS_PER_BUBBLE) : [[]];
  if (pages.length > MAX_BUBBLES) return null;
  return fits(carousel(pages.map((rows, i) => {
    const { b, st } = shell("revert", { title: `🛠️ กำลังย้อนสรุปผลรอบที่ #${r.round_number}`, body: [] });
    const body = [];
    if (!rows.length) body.push(bt(st, "ไม่มีรายการเดิมพัน", { align: "center", color: C.mute }));
    rows.forEach((m) => {
      body.push(rowSep());
      body.push(memberRow(
        st,
        bt(st, idName(m), { flex: 5, weight: "bold" }),
        bt(st, `ดึงคืน ${fmt(m.pulled)}`, { flex: 4, align: "center", weight: "bold", color: m.pulled > 0 ? st.pos : st.neg }),
        bt(st, fmt(m.credit), { flex: 3, align: "end" })
      ));
    });
    body.push(rowSep(), bt(st, i === pages.length - 1 ? "คืนทุนให้ก่อน — ใส่ผลใหม่ แล้วพิมพ์ Y เพื่อสรุป\nระหว่างนี้แทง/ยกเลิกไม่ได้" : " ", { size: "xs", align: "center", color: C.mute }));
    b.body.contents = body;
    return b;
  })));
}
function listCard(v) {
  const pages = chunk(v.members, ROWS_PER_BUBBLE);
  if (pages.length > MAX_BUBBLES) return null;
  return fits(carousel(pages.map((rows, i) => {
    const { b, st } = shell("list", { title: `รายการเดิมพันรอบที่ #${v.round_number}`, body: [] });
    const body = [];
    rows.forEach((m) => {
      body.push(rowSep());
      body.push(memberRow(st, bt(st, idName(m), { flex: 0, weight: "bold", wrap: false }), null, bt(st, m.items.join(" | "), { flex: 1, align: "end", wrap: false })));
    });
    if (pages.length > 1) body.push(rowSep(), bt(st, `หน้า ${i + 1}/${pages.length}`, { size: "xs", align: "center", color: C.mute }));
    b.body.contents = body;
    return b;
  })));
}
function creditCard(v) {
  const add = v.sign === "+";
  const { b, st } = shell("credit", { title: add ? "เติมเครดิต" : "หักเครดิต", body: [] });
  const k = (l, val, o = {}) => ({ type: "box", layout: "horizontal", contents: [bt(st, l, { flex: 3, color: C.mute }), bt(st, val, { flex: 5, align: "end", ...o })] });
  b.body.contents = [
    k("สมาชิก", `[${v.id}] ${v.name}`, { weight: "bold" }),
    k(add ? "เติม" : "หัก", `${add ? "+" : "-"}${fmt(v.amount)}`, { weight: "bold", color: add ? st.pos : st.neg }),
    rowSep(),
    k("คงเหลือ", `${fmt(v.credit)} 💰`, { weight: "bold" })
  ];
  return b;
}
function withdrawStartedCard(v) {
  const { b, st } = shell("withdraw_started", { title: "กำลังดำเนินการถอน", body: [] });
  const k = (l, val, o = {}) => ({ type: "box", layout: "horizontal", contents: [bt(st, l, { flex: 3, color: C.mute }), bt(st, val, { flex: 5, align: "end", ...o })] });
  b.body.contents = [k("สมาชิก", v.name, { weight: "bold" }), k("จำนวน", fmt(v.amount), { weight: "bold" }), k("คงเหลือ", `${fmt(v.credit)} 💰`), bt(st, "รอแอดมินโอนเงิน", { size: "xs", color: C.mute, align: "center" })];
  return b;
}
function welcomeCard({ text, img }) {
  const hasImg = img?.url && /^https:\/\//.test(img.url);
  const ratio = hasImg && img.w && img.h && img.h <= img.w * 3 ? `${img.w}:${img.h}` : "20:13";
  const { b, st } = shell("welcome", {
    body: [],
    hero: hasImg ? { type: "image", url: img.url, size: "full", aspectRatio: ratio, aspectMode: "cover" } : void 0
  });
  const lines = String(text).split("\n").filter((l) => l.trim());
  b.body.contents = lines.map((l, i) => bt(st, l, { weight: i === 0 ? "bold" : "regular" }));
  if (!b.body.contents.length) b.body.contents = [bt(st, "ยินดีต้อนรับ")];
  return b;
}
function profileCard(v) {
  return memberPanel({ id: v.id, name: v.name, credit: v.credit, played: v.played, round: v.round, bets: v.bets, pic: v.pic });
}
function withdrawNoticeCard(r, { confirmText, cancelText }) {
  const { b, st } = shell("withdraw_notice", { title: `🔔 รายการถอนใหม่ #${r.withdrawal_id}`, body: [] });
  const k = (l, val, o = {}) => ({ type: "box", layout: "horizontal", contents: [bt(st, l, { flex: 3, color: C.mute }), bt(st, val, { flex: 5, align: "end", ...o })] });
  const acct = String(r.bank_account || "");
  b.body.contents = [
    k("สมาชิก", `${r.name} (ID ${r.member_no})`),
    k("ชื่อจริง", r.real_name || "-"),
    k("ธนาคาร", r.bank_name || "-"),
    k("เลขบัญชี", acct || "-", { weight: "bold" }),
    ...acct ? [{
      type: "box",
      layout: "horizontal",
      justifyContent: "flex-end",
      contents: [{
        type: "box",
        layout: "vertical",
        flex: 0,
        paddingAll: "xs",
        paddingStart: "md",
        paddingEnd: "md",
        cornerRadius: "md",
        backgroundColor: "#EEF0F4",
        action: { type: "clipboard", label: "คัดลอกเลขบัญชี", clipboardText: acct.slice(0, 1e3) },
        contents: [txt("📋 คัดลอกเลขบัญชี", { size: "xs", color: "#495057", wrap: false })]
      }]
    }] : [],
    rowSep(),
    bt(st, `${fmt(r.amount)} 💰`, { size: "xl", weight: "bold", align: "center" })
  ];
  b.footer = { type: "box", layout: "horizontal", spacing: "sm", contents: [
    { type: "button", style: "primary", color: C.ok, height: "sm", action: { type: "message", label: "ยืนยันถอน", text: confirmText } },
    { type: "button", style: "secondary", height: "sm", action: { type: "message", label: "ยกเลิก", text: cancelText } }
  ] };
  return b;
}
var flexMessage = (altText, contents) => ({ type: "flex", altText: String(altText).slice(0, 380) || "ข้อความ", contents });
function resultCard({ round, result, resultText, img, confirmCmd, clearCmd }) {
  const body = [];
  const hasImg = img?.url && /^https:\/\//.test(img.url);
  if (!hasImg) body.push(txt(`ผล: ${result}`, { size: "xxl", weight: "bold", align: "center", color: C.ink }), txt(resultText, { size: "md", align: "center", color: C.sub }));
  body.push(
    { type: "separator", margin: "md" },
    txt(`✅หากผลลัพธ์ถูกต้องพิมพ์ ${confirmCmd} เพื่อยืนยัน`, { size: "sm", weight: "bold", color: "#1DB446", align: "center", margin: "md" }),
    txt(`❌หากผลลัพธ์ไม่ถูกต้องพิมพ์ ${clearCmd} เพื่อแก้ผลใหม่`, { size: "sm", weight: "bold", color: "#E03131", align: "center" })
  );
  const ratio = hasImg && img.w && img.h && img.h <= img.w * 3 ? `${img.w}:${img.h}` : "1:1";
  return {
    type: "bubble",
    size: "mega",
    header: {
      type: "box",
      layout: "vertical",
      background: purple(),
      backgroundColor: P.from,
      paddingAll: "md",
      contents: [pt(`สรุปผลเดิมพันรอบที่ #${round}`, { size: "lg", weight: "bold", color: P.gold, align: "center" })]
    },
    ...hasImg ? { hero: { type: "image", url: img.url, size: "full", aspectRatio: ratio, aspectMode: "cover" } } : {},
    body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "md", contents: body }
  };
}
var BOARD_SIZE = 60;
var BOARD_ROWS = 6;
var BOARD_COLORS = { dragon: "#E03131", tiger: "#1C7ED6", tie: "#2F9E44", empty: "#E9ECEF" };
function dot(result) {
  const base = { type: "box", layout: "vertical", width: "24px", height: "24px", cornerRadius: "12px", justifyContent: "center", alignItems: "center" };
  const filler = { type: "filler" };
  if (!result) return { ...base, backgroundColor: BOARD_COLORS.empty, contents: [filler] };
  const mark = (text, color, size) => ({ type: "text", text, color, size, weight: "bold", align: "center", wrap: false });
  switch (result) {
    case "ม":
      return { ...base, backgroundColor: BOARD_COLORS.dragon, contents: [filler] };
    case "ส":
      return { ...base, backgroundColor: BOARD_COLORS.tiger, contents: [filler] };
    case "มค":
      return { ...base, backgroundColor: BOARD_COLORS.dragon, contents: [mark("★★", "#000000", "xxs")] };
    case "สค":
      return { ...base, backgroundColor: BOARD_COLORS.tiger, contents: [mark("★★", "#000000", "xxs")] };
    case "เสมอ":
      return { ...base, backgroundColor: BOARD_COLORS.tie, contents: [mark("T", "#FFFFFF", "sm")] };
    default:
      return { ...base, backgroundColor: BOARD_COLORS.empty, contents: [filler] };
  }
}
function boardCard(results) {
  const n = results.length;
  const page = Math.max(1, Math.ceil(n / BOARD_SIZE));
  const from = (page - 1) * BOARD_SIZE;
  const shown = results.slice(from, from + BOARD_SIZE);
  const { b, st } = shell("board", { title: "◆ ผลลัพธ์ย้อนหลัง ◆", body: [] });
  const cols = BOARD_SIZE / BOARD_ROWS;
  const rows = [];
  for (let r = 0; r < BOARD_ROWS; r++) {
    const cells = [];
    for (let c = 0; c < cols; c++) cells.push(dot(shown[c * BOARD_ROWS + r]?.result));
    rows.push({ type: "box", layout: "horizontal", justifyContent: "space-between", margin: r ? "sm" : "none", contents: cells });
  }
  const label = shown.length ? `รอบ #${shown[0].round_number} - #${shown[shown.length - 1].round_number}` : "ยังไม่มีผล";
  b.body.contents = [bt(st, label, { align: "center", weight: "bold", size: "xs" }), ...rows];
  return b;
}

// src/handlers/context.js
function makeCtx(env, db, event, settings = {}) {
  setTheme(settings.theme);
  setStyles(settings.styles);
  const msgs = messagesFrom(settings);
  const flex = flexConfig(settings);
  const src = event.source || {};
  const ctx = {
    env,
    db,
    event,
    userId: src.userId,
    groupId: src.type === "group" ? src.groupId : src.type === "room" ? src.roomId : null,
    replyToken: event.replyToken,
    msgs,
    settings,
    commands: commandsFromSettings(settings),
    flexOn: (key) => flex.enabled && !flex.off.includes(key),
    // ตอบเป็น Flex (ถ้าเปิดไว้ และสร้างการ์ดได้) ไม่งั้นตอบข้อความธรรมดา
    cardMsg(key, build, altText) {
      const contents = flex.enabled && !flex.off.includes(key) ? build() : null;
      return contents ? flexMessage(altText, contents) : altText;
    },
    card(key, build, altText) {
      return this.send(this.cardMsg(key, build, altText));
    },
    // ตอบด้วยข้อความจากแม่แบบ
    say(key, vars) {
      return this.send(render(msgs[key] ?? key, vars));
    },
    send(messages) {
      return reply(env, this.replyToken, messages, this.groupId || this.userId);
    }
  };
  return ctx;
}
var nameOf = (m) => m?.line_display_name || m?.real_name || m?.member_no || "-";
async function pushAdminGroup(env, db, text) {
  try {
    const g = await db.one("groups?kind=eq.admin&active=eq.true&select=line_group_id&limit=1");
    if (!g) return false;
    await push(env, g.line_group_id, text);
    return true;
  } catch (e) {
    console.error("pushAdminGroup", e.message);
    return false;
  }
}
async function pushMemberGroup(env, db, groupUuid, text) {
  if (!groupUuid) return false;
  try {
    const g = await db.one(`groups?id=eq.${groupUuid}&active=eq.true&select=line_group_id`);
    if (!g) return false;
    await push(env, g.line_group_id, text);
    return true;
  } catch (e) {
    console.error("pushMemberGroup", e.message);
    return false;
  }
}
async function syncProfile(ctx, member) {
  const stale = !member.profile_synced_at || Date.now() - Date.parse(member.profile_synced_at) > 864e5;
  if (!stale) return;
  const p = await getProfile(ctx.env, ctx.userId, ctx.groupId);
  const patch = { profile_synced_at: (/* @__PURE__ */ new Date()).toISOString() };
  if (p?.displayName) patch.line_display_name = p.displayName;
  if (p?.pictureUrl) patch.line_picture_url = p.pictureUrl;
  await ctx.db.update(`members?id=eq.${member.id}`, patch);
}
function creditMessage(msgs, r, { sign, amount }) {
  return render(sign === "+" ? msgs.credit_added : msgs.credit_deducted, {
    name: r.name,
    id: r.member_no,
    amount: fmt(amount),
    credit: fmt(r.credit)
  });
}

// src/handlers/game.js
async function playedToday(ctx, memberId) {
  try {
    const startUtc = new Date(Math.floor((Date.now() + 7 * 36e5) / 864e5) * 864e5 - 7 * 36e5).toISOString();
    const rows = await ctx.db.get(
      `bets?member_id=eq.${memberId}&status=in.(won,lost)&select=round_id,amount,rounds!inner(settled_at)&rounds.settled_at=gte.${startUtc}`
    );
    return { rounds: new Set(rows.map((r) => r.round_id)).size, total: rows.reduce((s, r) => s + Number(r.amount || 0), 0) };
  } catch (e) {
    console.error("playedToday", e.message);
    return null;
  }
}
function imageOf(ctx, key) {
  const m = ctx.settings?.images?.[key];
  if (!m || !ctx.origin) return null;
  return { url: `${ctx.origin}/img/${key}.${m.mime === "image/png" ? "png" : "jpg"}?v=${m.v}`, w: m.w, h: m.h };
}
async function openRoundOf(ctx, group) {
  return ctx.db.one(`rounds?group_id=eq.${group.id}&status=eq.open&select=*&limit=1`);
}
async function revertingRound(ctx, group) {
  if (!group) return null;
  try {
    const rr = await ctx.db.one(`rounds?group_id=eq.${group.id}&status=eq.closed&reverted=eq.true&select=round_number,reverted&limit=1`);
    return rr?.reverted === true ? rr : null;
  } catch {
    return null;
  }
}
var sayReverting = (ctx, key, rr) => ctx.send(render(ctx.msgs[key], { round: rr.round_number }));
function betError(ctx, r, c) {
  const say = (key, vars) => render(ctx.msgs[key] ?? key, vars);
  switch (r.error) {
    case "no_credit":
      return say("no_credit", { credit: fmt(r.credit) });
    case "below_min":
      return say("bet_below_min", { min: fmt(r.min) });
    case "over_max":
      return say("bet_over_max", { max: fmt(r.max), type: TYPE_TH[c.type], current: fmt(r.current) });
    case "opposite_bet":
      return say("bet_opposite");
    case "round_closed":
      return say("no_open_round");
    case "suspended":
      return say("suspended");
    default:
      console.error("place_bet", r);
      return null;
  }
}
async function betCardMsg(ctx, member, round, c, r) {
  const summary = r.bets.map((b) => `${TYPE_TH[b.type]}=${fmt(b.amount)}`).join(" | ");
  const vars = { name: nameOf(member), type: TYPE_TH[c.type], amount: fmt(c.amount), summary, credit: fmt(r.credit) };
  const played = ctx.flexOn("bet_ok") ? await playedToday(ctx, member.id) : null;
  return ctx.cardMsg(
    "bet_ok",
    () => betCard({ name: vars.name, id: member.member_no, type: c.type, amount: c.amount, bets: r.bets, credit: r.credit, played, round: round.round_number }),
    render(ctx.msgs.bet_ok, vars)
  );
}
async function cmdBets(ctx, group, member, list) {
  const round = await openRoundOf(ctx, group);
  if (!round) {
    const rr = await revertingRound(ctx, group);
    return rr ? sayReverting(ctx, "reverting_bet", rr) : ctx.say("no_open_round");
  }
  let last = null, lastCmd = null;
  const errors = [];
  for (const c of list) {
    const r = await ctx.db.rpc("place_bet", { p_round: round.id, p_member: member.id, p_type: c.type, p_amount: c.amount });
    if (r.ok) {
      last = r;
      lastCmd = c;
      continue;
    }
    const t = betError(ctx, r, c);
    if (t) errors.push(`❌ ${TYPE_TH[c.type]}/${fmt(c.amount)}: ${t}`);
  }
  const out = [];
  if (last) out.push(await betCardMsg(ctx, member, round, lastCmd, last));
  if (errors.length) out.push(errors.join("\n"));
  if (out.length) return ctx.send(out);
}
async function cmdBet(ctx, group, member, c) {
  const round = await openRoundOf(ctx, group);
  if (!round) {
    const rr = await revertingRound(ctx, group);
    return rr ? sayReverting(ctx, "reverting_bet", rr) : ctx.say("no_open_round");
  }
  const r = await ctx.db.rpc("place_bet", {
    p_round: round.id,
    p_member: member.id,
    p_type: c.type,
    p_amount: c.amount
  });
  if (r.ok) return ctx.send(await betCardMsg(ctx, member, round, c, r));
  const t = betError(ctx, r, c);
  if (t) return ctx.send(t);
}
async function cmdCancel(ctx, group, member) {
  const round = await openRoundOf(ctx, group);
  if (!round) {
    const rr = await revertingRound(ctx, group);
    return rr ? sayReverting(ctx, "reverting_cancel", rr) : ctx.say("cancel_closed");
  }
  const r = await ctx.db.rpc("cancel_bets", { p_round: round.id, p_member: member.id });
  if (r.ok) return ctx.say("cancel_ok", { amount: fmt(r.refund), credit: fmt(r.credit) });
  if (r.error === "no_bets") return ctx.say("cancel_none");
  if (r.error === "round_closed") return ctx.say("cancel_closed");
}
async function cmdMe(ctx, group, member) {
  const fresh = await ctx.db.one(`members?id=eq.${member.id}&select=credit,member_no,line_display_name,real_name,line_picture_url`);
  if (!fresh.line_picture_url) {
    try {
      const p = await getProfile(ctx.env, ctx.userId, ctx.groupId);
      if (p?.pictureUrl) {
        fresh.line_picture_url = p.pictureUrl;
        await ctx.db.update(`members?id=eq.${member.id}`, { line_picture_url: p.pictureUrl });
      }
    } catch (e) {
      console.error("profile pic", e.message);
    }
  }
  const name = nameOf(fresh);
  const lines = [render(ctx.msgs.profile, { name, id: fresh.member_no, credit: fmt(fresh.credit) })];
  let bets = [];
  let roundNo = null;
  let locked = 0;
  if (group) {
    const round = await ctx.db.one(`rounds?group_id=eq.${group.id}&status=in.(open,closed)&select=id,round_number&limit=1`);
    if (round) {
      bets = await ctx.db.get(`bets?round_id=eq.${round.id}&member_id=eq.${member.id}&status=eq.active&select=bet_type,amount&order=bet_type`);
      if (bets.length) {
        roundNo = round.round_number;
        lines.push("", `รายการเดิมพัน รอบ #${roundNo}`);
        for (const b of bets) {
          lines.push(`${TYPE_TH[b.bet_type]}          ${fmt(b.amount)} 💰`);
          locked += Number(b.amount);
        }
        lines.push(`หักเครดิตล่วงหน้า    ${fmt(locked)} 💰`);
      }
    }
  }
  const played = ctx.flexOn("profile") ? await playedToday(ctx, member.id) : null;
  return ctx.card(
    "profile",
    () => profileCard({
      name,
      id: fresh.member_no,
      credit: fresh.credit,
      round: roundNo,
      locked,
      played,
      pic: fresh.line_picture_url,
      bets: bets.map((b) => ({ type: b.bet_type, amount: b.amount }))
    }),
    lines.join("\n")
  );
}
async function cmdBank(ctx) {
  const d = ctx.settings?.deposit || {};
  if (!d.number) return ctx.send("ยังไม่ได้ตั้งค่าบัญชีสำหรับฝาก กรุณาติดต่อแอดมิน");
  const text = ["🏦 บัญชีสำหรับฝาก", `ธนาคาร: ${d.bank || "-"}`, `ชื่อบัญชี: ${d.name || "-"}`, `เลขบัญชี: ${d.number}`].join("\n");
  return ctx.card("bank", () => bankCard(d), text);
}
async function cmdWithdraw(ctx, group, member, c) {
  const held = await ctx.db.one(`bets?member_id=eq.${member.id}&status=eq.active&select=id,rounds!inner(round_number,status,reverted)&rounds.reverted=eq.true&rounds.status=eq.closed&limit=1`).catch(() => null);
  if (held?.rounds?.reverted) return ctx.send(render(ctx.msgs.reverting_withdraw, { round: held.rounds?.round_number }));
  const r = await ctx.db.rpc("request_withdraw", { p_member: member.id, p_amount: c.amount, p_group: group.id });
  if (r.ok) {
    const alt = render(ctx.msgs.withdraw_started, { name: nameOf(member), amount: fmt(c.amount), credit: fmt(r.credit) });
    await ctx.card("withdraw_started", () => withdrawStartedCard({ name: nameOf(member), amount: c.amount, credit: r.credit }), alt);
    await pushAdminGroup(ctx.env, ctx.db, withdrawNoticeMessage(ctx, r));
    return;
  }
  switch (r.error) {
    case "pending_exists":
      return ctx.say("withdraw_busy");
    case "no_credit":
      return ctx.say("no_credit", { credit: fmt(r.credit) });
    case "below_min_withdraw":
      return ctx.say("withdraw_below_min", { min: fmt(r.min) });
    case "suspended":
      return ctx.say("suspended");
  }
}
function withdrawNoticeMessage(ctx, r) {
  const confirmWord = ctx.commands.byId.wd_confirm[0];
  const cancelWord = ctx.commands.byId.wd_cancel[0];
  const confirmText = `${confirmWord} ${r.withdrawal_id}`;
  const cancelText = `${cancelWord} ${r.withdrawal_id}`;
  const text = [
    `🔔 รายการถอนใหม่ #${r.withdrawal_id}`,
    `สมาชิก: ${r.name} (ID ${r.member_no})`,
    `ชื่อจริง: ${r.real_name || "-"}`,
    `ธนาคาร: ${r.bank_name || "-"}`,
    `เลขบัญชี: ${r.bank_account || "-"}`,
    `จำนวน: ${fmt(r.amount)} 💰`,
    "",
    `ยืนยันโอนแล้วพิมพ์: ${confirmText}`,
    `ยกเลิก (คืนเครดิต): ${cancelText}`
  ].join("\n");
  return ctx.flexOn("withdraw_notice") ? flexMessage(text, withdrawNoticeCard(r, { confirmText, cancelText })) : text;
}
async function cmdCredit(ctx, member, c) {
  const delta = c.sign === "+" ? c.amount : -c.amount;
  const r = await ctx.db.rpc("adjust_credit", {
    p_member_no: c.memberNo,
    p_delta: delta,
    p_by: `line:${member.member_no}`,
    p_note: null
  });
  if (r.ok) {
    return ctx.card(
      "credit",
      () => creditCard({ name: r.name, id: r.member_no, amount: c.amount, credit: r.credit, sign: c.sign }),
      creditMessage(ctx.msgs, r, c)
    );
  }
  if (r.error === "no_member") return ctx.send(`ไม่พบสมาชิก ID: ${c.memberNo}`);
  if (r.error === "no_credit") return ctx.send(`หักไม่ได้ เครดิตคงเหลือมีแค่ ${fmt(r.credit)} 💰`);
}
async function cmdOpen(ctx, group) {
  const r = await ctx.db.rpc("open_round", { p_group: group.id });
  if (r.ok) {
    return ctx.card("round_open", () => roundCard(true, r.round_number, imageOf(ctx, "open")), render(ctx.msgs.round_open, { round: r.round_number }));
  }
  if (r.error === "round_exists") {
    return ctx.say("round_exists", { round: r.round_number, status: STATUS_TH[r.status] || r.status });
  }
}
async function cmdClose(ctx, group) {
  const r = await ctx.db.rpc("close_round", { p_group: group.id });
  if (r.ok) {
    return ctx.card("round_close", () => roundCard(false, r.round_number, imageOf(ctx, "close")), render(ctx.msgs.round_close, { round: r.round_number }));
  }
  return ctx.send("ไม่มีรอบที่เปิดรับเดิมพันอยู่");
}
async function cmdList(ctx, group) {
  const round = await ctx.db.one(`rounds?group_id=eq.${group.id}&status=in.(open,closed)&select=id,round_number&limit=1`);
  if (!round) return ctx.send("ไม่มีรอบปัจจุบัน");
  const bets = await ctx.db.get(
    `bets?round_id=eq.${round.id}&status=eq.active&select=bet_type,amount,member_id,members(member_no,line_display_name,real_name)&order=created_at`
  );
  if (!bets.length) return ctx.send(`รายการเดิมพันรอบที่ #${round.round_number}
ยังไม่มีรายการ`);
  const by = /* @__PURE__ */ new Map();
  const totals = { tiger: 0, dragon: 0, pair: 0, tie: 0 };
  for (const b of bets) {
    if (!by.has(b.member_id)) by.set(b.member_id, { id: b.members?.member_no, name: b.members?.line_display_name || b.members?.real_name || b.members?.member_no, items: [] });
    by.get(b.member_id).items.push(`${TYPE_TH[b.bet_type]}=${fmt(b.amount)}`);
    totals[b.bet_type] += Number(b.amount);
  }
  const lines = [`รายการเดิมพันรอบที่ #${round.round_number}`, ""];
  for (const v of by.values()) lines.push(`[${v.id}] ${v.name}`, v.items.join(" | "), "────────────────");
  lines.push(
    `รวม: เสือ=${fmt(totals.tiger)} | มังกร=${fmt(totals.dragon)} | คู่=${fmt(totals.pair)} | เสมอ=${fmt(totals.tie)}`
  );
  const text = lines.join("\n");
  const cards = ctx.flexOn("list") ? listCards({ round_number: round.round_number, members: [...by.values()], totals }) : null;
  return ctx.send(cards ? cards.map((c, i) => flexMessage(i ? `รายการเดิมพันรอบที่ #${round.round_number} (ต่อ)` : text, c)) : text);
}
async function cmdResult(ctx, group, c) {
  const r = await ctx.db.rpc("set_result", { p_group: group.id, p_result: c.result });
  const s = ctx.commands.byId.settle[0];
  const cl = ctx.commands.byId.clear[0];
  if (r.ok) {
    const key = { มค: "res_mk", สค: "res_sk", เสมอ: "res_tie", ส: "res_s", ม: "res_m" }[c.result];
    const text = `บันทึกผลรอบ #${r.round_number}: ${c.result} (${RESULT_TH[c.result]})
พิมพ์ ${s} เพื่อสรุปจ่ายเงิน
(ถ้าผิด พิมพ์ ${cl} แล้วพิมพ์ผลใหม่)`;
    return ctx.card("result", () => resultCard({
      round: r.round_number,
      result: c.result,
      resultText: RESULT_TH[c.result],
      img: imageOf(ctx, key),
      confirmCmd: s,
      clearCmd: cl
    }), text);
  }
  if (r.error === "still_open") return ctx.send(`ยังไม่ปิดรอบ กรุณาพิมพ์ ${ctx.commands.byId.close[0]} ก่อน`);
  if (r.error === "no_round") return ctx.send("ไม่มีรอบที่รอประกาศผล");
}
async function cmdRevert(ctx, group, c) {
  const r = await ctx.db.rpc("revert_round", { p_group: group.id, p_round_number: c.id });
  if (r.ok) {
    const text = [
      `🛠️ กำลังย้อนสรุปผลรอบที่ #${r.round_number}`,
      "",
      ...r.members.map((m) => `[${m.member_no}] ${m.name}  ดึงคืน ${fmt(m.pulled)}  เครดิต ${fmt(m.credit)}`),
      "",
      `ใส่ผลใหม่ แล้วพิมพ์ ${ctx.commands.byId.settle[0]} เพื่อสรุป`
    ].join("\n");
    const card = ctx.flexOn("revert") ? revertCard(r) : null;
    return ctx.send(card ? flexMessage(text, card) : text);
  }
  const key = { no_round: "revert_no_round", not_settled: "revert_not_settled", active_round_exists: "revert_active" }[r.error];
  if (key) return ctx.send(render(ctx.msgs[key], { round: c.id, active: r.round_number }));
}
async function cmdClear(ctx, group) {
  const r = await ctx.db.rpc("clear_result", { p_group: group.id });
  if (r.ok) return ctx.send(`ล้างผลรอบ #${r.round_number} แล้ว
พิมพ์ผลใหม่ได้ (มค / สค / เสมอ / ส / ม)`);
  return ctx.send("ไม่มีผลรอบปัจจุบันให้แก้ (หรือสรุปไปแล้ว)");
}
async function boardMessage(ctx, group) {
  if (!ctx.flexOn("board")) return null;
  try {
    const g = await ctx.db.one(`groups?id=eq.${group.id}&select=round_epoch`);
    const rows = await ctx.db.get(
      `rounds?group_id=eq.${group.id}&epoch=eq.${g?.round_epoch ?? 0}&status=eq.settled&result=not.is.null&select=round_number,result&order=round_number.asc&limit=5000`
    );
    const results = rows.filter((x) => x.result);
    if (!results.length) return null;
    return flexMessage("กระดานผลย้อนหลัง", boardCard(results));
  } catch (e) {
    console.error("board", e.message);
    return null;
  }
}
async function cmdBoard(ctx, group) {
  const m = await boardMessage(ctx, group);
  return ctx.send(m || ctx.msgs.board_empty);
}
async function cmdClearRounds(ctx, group) {
  const r = await ctx.db.rpc("clear_rounds", { p_group: group.id });
  if (r.ok) return ctx.say("clear_round_ok");
  if (r.error === "active_round_exists") return ctx.say("clear_round_active", { round: r.round_number });
}
async function cmdSettle(ctx, group) {
  const r = await ctx.db.rpc("settle_round", { p_group: group.id });
  if (r.error === "no_closed_round") return ctx.send("ไม่มีรอบที่ปิดแล้วสำหรับสรุป\nต้องปิดรอบ แล้วใส่ผล แล้วค่อยสรุป");
  if (r.error === "no_result") return ctx.send(`รอบ #${r.round_number} ยังไม่ได้ใส่ผล (มค / สค / เสมอ / ส / ม)`);
  if (!r.ok) return;
  const lines = [`สรุปผลเดิมพัน รอบที่ #${r.round_number}`, `ผล: ${r.result} (${RESULT_TH[r.result]})`, ""];
  if (!r.members.length) lines.push("ไม่มีรายการเดิมพัน");
  for (const s of r.members) {
    const sign = s.net >= 0 ? `+${fmt(s.net)}` : `${fmt(s.net)}`;
    lines.push(`คุณ ${s.name}`, `${sign}          ${fmt(s.credit)} 💰`, "────────────────");
  }
  const text = lines.join("\n");
  const cards = ctx.flexOn("settle") ? settleCards(r) : null;
  const out = cards ? cards.map((c, i) => flexMessage(i ? `สรุปผลเดิมพันรอบที่ #${r.round_number} (ต่อ)` : text, c)) : [text];
  const board = await boardMessage(ctx, group);
  if (board) out.push(board);
  return ctx.send(out);
}
async function cmdWdList(ctx) {
  const rows = await ctx.db.get("withdrawals?status=eq.pending&select=id,amount,snapshot,created_at&order=id");
  if (!rows.length) return ctx.send("ไม่มีรายการถอนที่รอดำเนินการ");
  const lines = [`รายการถอนรอดำเนินการ (${rows.length})`, ""];
  for (const w of rows) {
    const s = w.snapshot || {};
    lines.push(
      `#${w.id} ${s.line_name || s.real_name || "-"} (ID ${s.member_no})`,
      `${s.bank_name || "-"} ${s.bank_account || "-"}`,
      `จำนวน ${fmt(w.amount)} 💰`,
      "────────────────"
    );
  }
  return ctx.send(lines.join("\n"));
}
async function cmdWdResolve(ctx, member, c, action) {
  const r = await ctx.db.rpc("resolve_withdraw", { p_id: c.id, p_action: action, p_by: `line:${member.member_no}` });
  if (r.ok) {
    return ctx.send(
      action === "confirm" ? `✅ ยืนยันถอนสำเร็จ #${r.id}
${r.name} (ID ${r.member_no}) จำนวน ${fmt(r.amount)} 💰` : `✅ ยกเลิกรายการถอนสำเร็จ #${r.id}
คืนเครดิต ${fmt(r.amount)} 💰 ให้ ${r.name} (ID ${r.member_no})`
    );
  }
  if (r.error === "not_found") return ctx.send(`ไม่พบรายการถอน #${c.id}`);
  if (r.error === "already_resolved") return ctx.send(`รายการ #${c.id} ดำเนินการไปแล้ว`);
}
async function dispatchGame(ctx, group, member, c) {
  const isAdminGroup = group.kind === "admin";
  if (c.cmd === "help") {
    return ctx.send(helpText(ctx.commands, { isAdmin: !!member.is_admin, where: isAdminGroup ? "admin" : "game" }));
  }
  if (isAdminGroup) {
    switch (c.cmd) {
      case "me":
        return cmdMe(ctx, null, member);
      case "credit":
        return cmdCredit(ctx, member, c);
      case "wd_list":
        return cmdWdList(ctx);
      case "wd_confirm":
        return cmdWdResolve(ctx, member, c, "confirm");
      case "wd_cancel":
        return cmdWdResolve(ctx, member, c, "cancel");
      default:
        return;
    }
  }
  switch (c.cmd) {
    case "bet":
      return cmdBet(ctx, group, member, c);
    case "cancel":
      return cmdCancel(ctx, group, member);
    case "me":
      return cmdMe(ctx, group, member);
    case "withdraw":
      return cmdWithdraw(ctx, group, member, c);
    case "bank":
      return cmdBank(ctx);
    case "revert":
      return cmdRevert(ctx, group, c);
    case "board":
      return cmdBoard(ctx, group);
    case "clear_round":
      return cmdClearRounds(ctx, group);
    case "credit":
      return cmdCredit(ctx, member, c);
    case "open":
      return cmdOpen(ctx, group);
    case "close":
      return cmdClose(ctx, group);
    case "list":
      return cmdList(ctx, group);
    case "result":
      return cmdResult(ctx, group, c);
    case "clear":
      return cmdClear(ctx, group);
    case "settle":
      return cmdSettle(ctx, group);
    default:
      return;
  }
}
async function welcomeBack(ctx, member) {
  const text = render(ctx.msgs.welcome_back, { name: nameOf(member), id: member.member_no, credit: fmt(member.credit) });
  return ctx.cardMsg("welcome", () => welcomeCard({ text, img: imageOf(ctx, "welcome") }), text);
}

// src/handlers/register.js
async function registerFromText(ctx, t, existing) {
  const { db, userId } = ctx;
  if (existing) return ctx.say("register_exists", { id: existing.member_no });
  const reg = parseRegistration(t);
  if (!reg) return ctx.say("register_bad");
  const p = await getProfile(ctx.env, userId, ctx.groupId);
  try {
    const [row] = await db.insert("members", {
      line_user_id: userId,
      line_display_name: p?.displayName ?? null,
      line_picture_url: p?.pictureUrl ?? null,
      profile_synced_at: (/* @__PURE__ */ new Date()).toISOString(),
      real_name: reg.realName,
      bank_name: reg.bankName,
      bank_account: reg.bankAccount
    });
    await db.insert("notifications", {
      kind: "member",
      title: `สมาชิกใหม่ ID ${row.member_no}`,
      body: `${reg.realName} (${reg.bankName})`,
      data: { member_id: row.id }
    }).catch(() => {
    });
    return ctx.say("register_ok", { name: nameOf(row), id: row.member_no });
  } catch (e) {
    const again = await db.one(`members?line_user_id=eq.${encodeURIComponent(userId)}&select=member_no`);
    if (again) return ctx.say("register_exists", { id: again.member_no });
    throw e;
  }
}

// src/handlers/oa.js
async function handleOaFollow(ctx) {
  const text = render(ctx.msgs.follow, { register_help: ctx.msgs.register_help });
  return ctx.send(text);
}
async function handleOaText(ctx, text) {
  const { db, userId, msgs } = ctx;
  const member = await db.one(`members?line_user_id=eq.${encodeURIComponent(userId)}&select=*`);
  const t = normalize(text);
  const code = parseLinkCode(t);
  if (code) {
    const p = await getProfile(ctx.env, userId);
    const r = await db.rpc("link_member", {
      p_code: code,
      p_line_user_id: userId,
      p_name: p?.displayName ?? null,
      p_picture: p?.pictureUrl ?? null
    });
    if (r.ok) return ctx.say("link_ok", { id: r.member_no, credit: fmt(r.credit) });
    return ctx.say(r.error === "line_in_use" ? "link_in_use" : "link_bad");
  }
  if (isRegistrationMessage(t)) return registerFromText(ctx, t, member);
  if (!member) return ctx.say("register_help");
  if (t === "ช") {
    return ctx.say("profile", { name: nameOf(member), id: member.member_no, credit: fmt(member.credit) });
  }
}

// src/handlers/webhook.js
async function handleWebhook(request, env, ctx) {
  const bodyText = await request.text();
  const ok = await verifySignature(bodyText, request.headers.get("x-line-signature") || "", env.LINE_CHANNEL_SECRET);
  if (!ok) return new Response("Invalid signature", { status: 401 });
  let body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  ctx.waitUntil(processEvents(body.events || [], env, new URL(request.url).origin));
  return new Response("OK");
}
async function processEvents(events, env, origin) {
  const db = createDb(env);
  for (const event of events) {
    try {
      if (event.deliveryContext?.isRedelivery) continue;
      await processEvent(event, env, db, origin);
    } catch (err) {
      console.error("event error:", err?.message || err);
    }
  }
}
async function processEvent(event, env, db, origin) {
  const srcType = event.source?.type;
  if (event.type === "join" && srcType === "group") {
    await registerGroup(db, event.source.groupId);
    return;
  }
  if (event.type === "memberJoined" && srcType === "group") {
    const group2 = await db.one(`groups?line_group_id=eq.${encodeURIComponent(event.source.groupId)}&select=id,kind,active`);
    if (!group2?.active || group2.kind !== "game") return;
    const settings2 = await loadSettings(db);
    const ctx2 = makeCtx(env, db, event, settings2);
    ctx2.origin = origin;
    const out = [];
    for (const u of (event.joined?.members || []).slice(0, 5)) {
      if (u.type !== "user" || !u.userId) continue;
      const m = await db.one(`members?line_user_id=eq.${encodeURIComponent(u.userId)}&select=*`);
      if (m && m.status !== "suspended") out.push(await welcomeBack(ctx2, m));
    }
    if (out.length) await ctx2.send(out);
    return;
  }
  if (event.type === "follow" && srcType === "user") {
    return handleOaFollow(makeCtx(env, db, event, await loadSettings(db)));
  }
  if (event.type !== "message" || event.message?.type !== "text") return;
  const text = event.message.text || "";
  const settings = await loadSettings(db);
  if (srcType === "user") {
    return handleOaText(makeCtx(env, db, event, settings), text);
  }
  if (srcType !== "group") return;
  if (isRegistrationMessage(normalize(text)) && event.source.userId) {
    const g = await registerGroup(db, event.source.groupId);
    if (!g?.active || g.kind !== "game") return;
    const rctx = makeCtx(env, db, event, settings);
    const ex = await db.one(`members?line_user_id=eq.${encodeURIComponent(event.source.userId)}&select=member_no`);
    return registerFromText(rctx, normalize(text), ex);
  }
  const compiled = commandsFromSettings(settings);
  let c = parseCommand(text, compiled);
  let multi = null;
  if (!c) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > 1 && lines.length <= 10) {
      const ps = lines.map((l) => parseCommand(l, compiled));
      if (ps.every((p) => p?.cmd === "bet")) {
        multi = ps;
        c = ps[0];
      }
    }
  }
  if (!c) return;
  const group = await registerGroup(db, event.source.groupId);
  if (!group?.active) return;
  const userId = event.source.userId;
  if (!userId) return;
  const member = await db.one(`members?line_user_id=eq.${encodeURIComponent(userId)}&select=*`);
  const ctx = makeCtx(env, db, event, settings);
  ctx.origin = origin;
  if (!member) {
    if (MEMBER_COMMANDS.has(c.cmd)) await ctx.say("not_member");
    return;
  }
  if (member.status === "suspended") {
    if (MEMBER_COMMANDS.has(c.cmd)) await ctx.say("suspended");
    return;
  }
  if (ADMIN_COMMANDS.has(c.cmd) && !member.is_admin) return;
  if (multi) await cmdBets(ctx, group, member, multi);
  else await dispatchGame(ctx, group, member, c);
  try {
    if (group.kind === "game" && member.last_group_id !== group.id) {
      await db.update(`members?id=eq.${member.id}`, { last_group_id: group.id });
    }
    await syncProfile(ctx, member);
  } catch (e) {
    console.error("post-command", e.message);
  }
}
async function registerGroup(db, lineGroupId) {
  const q = `groups?line_group_id=eq.${encodeURIComponent(lineGroupId)}&select=*`;
  const found = await db.one(q);
  if (found) return found;
  try {
    const [row] = await db.insert("groups", { line_group_id: lineGroupId, name: null, active: false });
    await db.insert("notifications", {
      kind: "group",
      title: "บอทเข้ากลุ่มใหม่",
      body: "ไปที่หน้า กลุ่ม เพื่อตั้งชื่อและเปิดใช้งาน",
      data: { group_id: row.id }
    });
    return row;
  } catch {
    return db.one(q);
  }
}

// src/images.js
var IMAGE_KEYS = [
  ["open", "รูปเปิดรอบ (พิม O)"],
  ["close", "รูปปิดรอบ (พิม X)"],
  ["res_mk", "รูปผล มค (มังกร+คู่)"],
  ["res_sk", "รูปผล สค (เสือ+คู่)"],
  ["res_tie", "รูปผล เสมอ (เสมอ+คู่)"],
  ["res_s", "รูปผล ส (เสือชนะ)"],
  ["res_m", "รูปผล ม (มังกรชนะ)"],
  ["welcome", "รูปต้อนรับกลับเข้ากลุ่ม"]
];
var isImageKey = (k) => IMAGE_KEYS.some(([x]) => x === k);
async function serveImage(request, env) {
  const m = new URL(request.url).pathname.match(/^\/img\/([a-z_]+)\.(jpg|png)$/);
  if (!m || !isImageKey(m[1])) return new Response("not found", { status: 404 });
  try {
    const row = await createDb(env).one(`settings?key=eq.img_${m[1]}&select=value`);
    if (!row?.value?.data) return new Response("not found", { status: 404 });
    const bin = Uint8Array.from(atob(row.value.data), (c) => c.charCodeAt(0));
    return new Response(bin, { headers: { "content-type": row.value.mime || "image/jpeg", "cache-control": "public, max-age=3600" } });
  } catch (e) {
    console.error("serveImage", e.message);
    return new Response("error", { status: 500 });
  }
}

// src/api.js
var json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
var fail = (status, error) => json({ error }, status);
async function authToken(env, path, body) {
  const res = await fetch(`${cleanEnv(env.SUPABASE_URL).replace(/\/$/, "")}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: cleanEnv(env.SUPABASE_ANON_KEY), "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return { ok: res.ok, data: await res.json().catch(() => ({})) };
}
async function verifyAdmin(env, db, request) {
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const res = await fetch(`${cleanEnv(env.SUPABASE_URL).replace(/\/$/, "")}/auth/v1/user`, {
    headers: { apikey: cleanEnv(env.SUPABASE_ANON_KEY), Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return null;
  const user = await res.json();
  const row = await db.one(`admin_users?user_id=eq.${user.id}&select=user_id`);
  return row ? { id: user.id, email: user.email } : null;
}
var num = (v, name, { min = 0, max = 1e9 } = {}) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `ค่า ${name} ไม่ถูกต้อง`);
  return n;
};
var HttpError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, "").replace(/\/$/, "") || "/";
  const method = request.method;
  const missing = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"].filter((k) => !env[k]);
  if (missing.length) {
    return fail(500, `ยังไม่ได้ตั้งค่า ${missing.join(", ")} ใน Cloudflare (Worker > Settings > Variables and Secrets)`);
  }
  const db = createDb(env);
  try {
    if (path === "/login" && method === "POST") {
      const { email, password } = await request.json();
      const r = await authToken(env, "token?grant_type=password", { email, password });
      if (!r.ok) return fail(401, "อีเมลหรือรหัสผ่านไม่ถูกต้อง");
      const admin2 = await db.one(`admin_users?user_id=eq.${r.data.user.id}&select=user_id`);
      if (!admin2) return fail(403, "บัญชีนี้ยังไม่ได้รับสิทธิ์แอดมิน (ดูขั้นตอนใน README)");
      return json({ access_token: r.data.access_token, refresh_token: r.data.refresh_token, email: r.data.user.email });
    }
    if (path === "/refresh" && method === "POST") {
      const { refresh_token } = await request.json();
      const r = await authToken(env, "token?grant_type=refresh_token", { refresh_token });
      if (!r.ok) return fail(401, "หมดเวลา กรุณาล็อกอินใหม่");
      return json({ access_token: r.data.access_token, refresh_token: r.data.refresh_token });
    }
    if (path === "/slip2go/webhook" && method === "POST") {
      return fail(503, "slip2go disabled");
    }
    const admin = await verifyAdmin(env, db, request);
    if (!admin) return fail(401, "unauthorized");
    const by = `web:${admin.email}`;
    let m;
    if (path === "/me") return json({ email: admin.email });
    if (path === "/dashboard") {
      const stats = await db.rpc("dashboard_stats");
      const recent = await db.get("withdrawals?status=eq.pending&select=*,members(member_no,line_display_name,real_name)&order=id&limit=5");
      return json({ ...stats, pending: recent });
    }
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
        real_name,
        bank_name,
        bank_account,
        line_display_name: String(b.line_display_name || "").trim() || null
      });
      return json(row, 201);
    }
    if ((m = path.match(/^\/members\/([0-9a-f-]{36})$/)) && method === "PATCH") {
      const b = await request.json();
      const patch = { updated_at: (/* @__PURE__ */ new Date()).toISOString() };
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
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, "0");
      const expires = new Date(Date.now() + 24 * 36e5).toISOString();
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
        p_member_no: mem.member_no,
        p_delta: sign === "+" ? amount : -amount,
        p_by: by,
        p_note: String(b.note || "").slice(0, 200) || null
      });
      if (!r.ok) return fail(400, r.error === "no_credit" ? `เครดิตไม่พอ (คงเหลือ ${fmt(r.credit)})` : r.error);
      let notified = false;
      if (b.notify !== false) {
        const msgs = await loadMessages(db);
        const text = render(sign === "+" ? msgs.credit_added : msgs.credit_deducted, {
          name: r.name,
          id: r.member_no,
          amount: fmt(amount),
          credit: fmt(r.credit)
        });
        notified = await pushMemberGroup(env, db, r.last_group_id, text);
      }
      return json({ ...r, notified });
    }
    if ((m = path.match(/^\/members\/([0-9a-f-]{36})\/history$/)) && method === "GET") {
      const [tx, wd] = await Promise.all([
        db.get(`transactions?member_id=eq.${m[1]}&select=*&order=id.desc&limit=200`),
        db.get(`withdrawals?member_id=eq.${m[1]}&select=*&order=id.desc&limit=100`)
      ]);
      return json({ transactions: tx, withdrawals: wd });
    }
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
      const text = action === "confirm" ? `✅ ยืนยันถอนสำเร็จ #${r.id}
${r.name} (ID ${r.member_no}) จำนวน ${fmt(r.amount)} 💰
โดย ${admin.email} (เว็บ)` : `✅ ยกเลิกรายการถอนสำเร็จ #${r.id}
คืนเครดิต ${fmt(r.amount)} 💰 ให้ ${r.name} (ID ${r.member_no})
โดย ${admin.email} (เว็บ)`;
      ctx.waitUntil(pushAdminGroup(env, db, text));
      return json(r);
    }
    if (path === "/rounds" && method === "GET") {
      const gid = url.searchParams.get("group_id");
      const f = gid && /^[0-9a-f-]{36}$/.test(gid) ? `&group_id=eq.${gid}` : "";
      return json(await db.get(`rounds?select=*,groups(name)&order=opened_at.desc&limit=100${f}`));
    }
    if ((m = path.match(/^\/rounds\/([0-9a-f-]{36})$/)) && method === "GET") {
      const [round, bets] = await Promise.all([
        db.one(`rounds?id=eq.${m[1]}&select=*,groups(name)`),
        db.get(`bets?round_id=eq.${m[1]}&select=*,members(member_no,line_display_name,real_name)&order=created_at`)
      ]);
      return round ? json({ round, bets }) : fail(404, "ไม่พบรอบ");
    }
    if (path === "/groups" && method === "GET") {
      return json(await db.get("groups?select=*&order=created_at"));
    }
    if (path === "/groups" && method === "POST") {
      const b = await request.json();
      const id = String(b.line_group_id || "").trim();
      if (!/^C[0-9a-f]{32}$/i.test(id)) return fail(400, "LINE Group ID ต้องขึ้นต้นด้วย C ตามด้วย 32 ตัวอักษร");
      const [row] = await db.insert("groups", {
        line_group_id: id,
        name: String(b.name || "").trim() || null,
        kind: b.kind === "admin" ? "admin" : "game",
        active: b.active !== false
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
    if (path === "/settings" && method === "GET") {
      const rows = await db.get("settings?select=key,value&key=not.like.img_*");
      const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
      return json({
        rates: s.rates,
        limits: s.limits,
        slip2go: s.slip2go,
        messages: { ...DEFAULT_MESSAGES, ...s.messages || {} },
        message_defaults: DEFAULT_MESSAGES,
        message_hints: MESSAGE_HINTS,
        commands: {
          defs: COMMAND_DEFS.map(({ id, label, desc, role, syntax, defaults }) => ({ id, label, desc, role, syntax, defaults })),
          fixed: FIXED_COMMANDS,
          overrides: s.commands || {}
        },
        flex: flexConfig(s),
        flex_keys: FLEX_KEYS,
        deposit: s.deposit || { bank: "", name: "", number: "" },
        theme: { ...DEFAULT_THEME, ...s.theme || {} },
        styles: s.styles || {},
        style_keys: STYLE_KEYS,
        style_defaults: (setTheme(s.theme), defaultStyle()),
        images: s.images || {},
        image_keys: IMAGE_KEYS
      });
    }
    if (path === "/settings" && method === "PUT") {
      const b = await request.json();
      const rows = [];
      if (b.rates) {
        const rates = {};
        for (const k of ["tiger", "dragon", "pair", "tie"]) rates[k] = num(b.rates[k], `อัตราจ่าย ${k}`, { min: 0, max: 1e4 });
        rows.push({ key: "rates", value: rates });
      }
      if (b.limits) {
        rows.push({ key: "limits", value: {
          min_bet: num(b.limits.min_bet, "เดิมพันขั้นต่ำ"),
          max_bet: num(b.limits.max_bet, "เดิมพันสูงสุด"),
          min_withdraw: num(b.limits.min_withdraw, "ถอนขั้นต่ำ", { min: 0.01 })
        } });
      }
      if (b.messages) {
        const msgs = {};
        for (const [k, v] of Object.entries(b.messages)) {
          if (k in DEFAULT_MESSAGES && typeof v === "string" && v.trim() && v !== DEFAULT_MESSAGES[k]) {
            msgs[k] = v.slice(0, 1e3);
          }
        }
        rows.push({ key: "messages", value: msgs });
      }
      if (b.commands) {
        const v = validateOverrides(b.commands);
        if (!v.ok) throw new HttpError(400, v.error);
        rows.push({ key: "commands", value: v.overrides });
      }
      if (b.styles && typeof b.styles === "object") {
        const valid = new Set(STYLE_KEYS.map(([k]) => k));
        const st = {};
        for (const [k, v] of Object.entries(b.styles)) {
          const c = valid.has(k) ? cleanStyle(v) : {};
          if (Object.keys(c).length) st[k] = c;
        }
        rows.push({ key: "styles", value: st });
      }
      if (b.theme) {
        const hex = /^#[0-9A-Fa-f]{6}$/;
        const t = {};
        for (const k of Object.keys(DEFAULT_THEME)) {
          if (!hex.test(b.theme[k] || "")) throw new HttpError(400, "สีไม่ถูกต้อง");
          t[k] = b.theme[k].toUpperCase();
        }
        rows.push({ key: "theme", value: t });
      }
      if (b.flex) {
        const valid = new Set(FLEX_KEYS.map(([k]) => k));
        rows.push({ key: "flex", value: {
          enabled: b.flex.enabled !== false,
          off: (Array.isArray(b.flex.off) ? b.flex.off : []).filter((k) => valid.has(k))
        } });
      }
      if (b.deposit) {
        const cut = (v, n) => String(v ?? "").trim().slice(0, n);
        rows.push({ key: "deposit", value: { bank: cut(b.deposit.bank, 60), name: cut(b.deposit.name, 100), number: cut(b.deposit.number, 40) } });
      }
      if (b.slip2go) rows.push({ key: "slip2go", value: { enabled: false } });
      if (rows.length) {
        await db.upsert("settings", rows.map((r) => ({ ...r, updated_at: (/* @__PURE__ */ new Date()).toISOString() })), "key");
      }
      return json({ ok: true });
    }
    const im = path.match(/^\/image\/([a-z_]+)$/);
    if (im && isImageKey(im[1])) {
      const key = im[1];
      const metaRow = await db.one("settings?key=eq.images&select=value");
      const meta = { ...metaRow?.value || {} };
      const now = (/* @__PURE__ */ new Date()).toISOString();
      if (method === "POST") {
        const b = await request.json();
        const mm = String(b.data || "").match(/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/);
        if (!mm) throw new HttpError(400, "ไฟล์ต้องเป็นรูป JPG หรือ PNG");
        if (mm[2].length > 13e5) throw new HttpError(400, "รูปใหญ่เกินไป (ไม่เกินประมาณ 950KB)");
        const w = Math.round(Number(b.w)), h = Math.round(Number(b.h));
        if (!(w > 0 && h > 0 && w <= 4e3 && h <= 12e3)) throw new HttpError(400, "ขนาดรูปไม่ถูกต้อง");
        meta[key] = { v: Date.now(), w, h, mime: mm[1] };
        await db.upsert("settings", [
          { key: `img_${key}`, value: { mime: mm[1], data: mm[2] }, updated_at: now },
          { key: "images", value: meta, updated_at: now }
        ], "key");
        return json({ ok: true, image: meta[key] });
      }
      if (method === "DELETE") {
        delete meta[key];
        await db.upsert("settings", [{ key: "images", value: meta, updated_at: now }], "key");
        await db.remove(`settings?key=eq.img_${key}`);
        return json({ ok: true });
      }
    }
    if (path === "/notifications" && method === "GET") {
      const unread = url.searchParams.get("unread") === "1" ? "&is_read=eq.false" : "";
      const limit = Math.min(Number(url.searchParams.get("limit")) || 30, 200);
      const rows = await db.get(`notifications?select=*&order=id.desc&limit=${limit}${unread}`);
      const cnt = await db.get("notifications?is_read=eq.false&select=id");
      return json({ items: rows, unread: cnt.length });
    }
    if (path === "/notifications/read" && method === "POST") {
      const { ids } = await request.json().catch(() => ({}));
      const f = Array.isArray(ids) && ids.length ? `id=in.(${ids.map(Number).filter(Number.isFinite).join(",")})` : "is_read=eq.false";
      await db.update(`notifications?${f}`, { is_read: true });
      return json({ ok: true });
    }
    return fail(404, "not found");
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message);
    console.error("api error", e?.message || e);
    if (e?.status === 401 || e?.status === 403) {
      return fail(500, "คีย์ SUPABASE_SERVICE_ROLE_KEY ไม่ถูกต้องหรือไม่มีสิทธิ์ (ตรวจว่าคัดลอกคีย์ service_role/secret ครบและไม่มีช่องว่าง)");
    }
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
      if (o.rates[k] !== "" && o.rates[k] != null) rates[k] = num(o.rates[k], `อัตราจ่าย ${k}`, { max: 1e4 });
    }
    if (Object.keys(rates).length) out.rates = rates;
  }
  for (const k of ["min_bet", "max_bet"]) {
    if (o[k] !== "" && o[k] != null) out[k] = num(o[k], k);
  }
  return out;
}

// src/web.generated.js
var WEB = { "/": { "type": "text/html; charset=utf-8", "body": '<!doctype html>\n<html lang="th">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="robots" content="noindex, nofollow">\n  <title>เสือมังกร แอดมิน</title>\n  <link rel="stylesheet" href="/style.css">\n</head>\n<body>\n  <div id="login" class="login hidden">\n    <form id="loginForm" class="card login-card">\n      <h1>🐯 เสือมังกร 🐉</h1>\n      <p class="muted">เข้าสู่ระบบแอดมิน</p>\n      <label>อีเมล<input name="email" type="email" autocomplete="username" required></label>\n      <label>รหัสผ่าน<input name="password" type="password" autocomplete="current-password" required></label>\n      <p id="loginError" class="error"></p>\n      <button class="btn primary" type="submit">เข้าสู่ระบบ</button>\n    </form>\n  </div>\n\n  <div id="app" class="app hidden">\n    <aside class="side">\n      <div class="brand">🐯 เสือมังกร 🐉</div>\n      <nav id="nav"></nav>\n      <div class="side-foot">\n        <span id="who" class="muted"></span>\n        <button id="logout" class="btn small">ออกจากระบบ</button>\n      </div>\n    </aside>\n    <main class="main">\n      <header class="top">\n        <h2 id="title"></h2>\n        <button id="mute" class="btn bell" title="เสียงแจ้งเตือน">🔊</button>\n        <button id="bell" class="btn bell" title="แจ้งเตือน">🔔<span id="bellCount" class="badge hidden">0</span></button>\n      </header>\n      <div id="soundHint" class="hint-bar hidden">🔇 เบราว์เซอร์ยังไม่อนุญาตให้เล่นเสียง — คลิกที่ไหนก็ได้ในหน้านี้หนึ่งครั้งเพื่อเปิดเสียงแจ้งเตือน</div>\n      <div id="notifPanel" class="notif hidden"></div>\n      <section id="view"></section>\n    </main>\n  </div>\n\n  <div id="modalRoot"></div>\n  <div id="toasts"></div>\n  <script src="/app.js" type="module"></script>\n</body>\n</html>\n' }, "/index.html": { "type": "text/html; charset=utf-8", "body": '<!doctype html>\n<html lang="th">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="robots" content="noindex, nofollow">\n  <title>เสือมังกร แอดมิน</title>\n  <link rel="stylesheet" href="/style.css">\n</head>\n<body>\n  <div id="login" class="login hidden">\n    <form id="loginForm" class="card login-card">\n      <h1>🐯 เสือมังกร 🐉</h1>\n      <p class="muted">เข้าสู่ระบบแอดมิน</p>\n      <label>อีเมล<input name="email" type="email" autocomplete="username" required></label>\n      <label>รหัสผ่าน<input name="password" type="password" autocomplete="current-password" required></label>\n      <p id="loginError" class="error"></p>\n      <button class="btn primary" type="submit">เข้าสู่ระบบ</button>\n    </form>\n  </div>\n\n  <div id="app" class="app hidden">\n    <aside class="side">\n      <div class="brand">🐯 เสือมังกร 🐉</div>\n      <nav id="nav"></nav>\n      <div class="side-foot">\n        <span id="who" class="muted"></span>\n        <button id="logout" class="btn small">ออกจากระบบ</button>\n      </div>\n    </aside>\n    <main class="main">\n      <header class="top">\n        <h2 id="title"></h2>\n        <button id="mute" class="btn bell" title="เสียงแจ้งเตือน">🔊</button>\n        <button id="bell" class="btn bell" title="แจ้งเตือน">🔔<span id="bellCount" class="badge hidden">0</span></button>\n      </header>\n      <div id="soundHint" class="hint-bar hidden">🔇 เบราว์เซอร์ยังไม่อนุญาตให้เล่นเสียง — คลิกที่ไหนก็ได้ในหน้านี้หนึ่งครั้งเพื่อเปิดเสียงแจ้งเตือน</div>\n      <div id="notifPanel" class="notif hidden"></div>\n      <section id="view"></section>\n    </main>\n  </div>\n\n  <div id="modalRoot"></div>\n  <div id="toasts"></div>\n  <script src="/app.js" type="module"></script>\n</body>\n</html>\n' }, "/style.css": { "type": "text/css; charset=utf-8", "body": ':root {\n  --bg: #f4f2ee; --panel: #ffffff; --ink: #1f1d1a; --muted: #77716a; --line: #e4dfd7;\n  --accent: #b3261e; --accent-ink: #ffffff; --gold: #b9842a;\n  --ok: #1f7a4d; --warn: #b9842a; --bad: #b3261e; --soft: #f0ece5;\n  --radius: 10px; --shadow: 0 1px 2px rgba(0,0,0,.06), 0 4px 14px rgba(0,0,0,.05);\n}\n@media (prefers-color-scheme: dark) {\n  :root {\n    --bg: #151412; --panel: #1f1d1a; --ink: #f0ece5; --muted: #a39c92; --line: #34312c;\n    --accent: #e0584f; --accent-ink: #1a0b0a; --gold: #d9a74a; --soft: #2a2723;\n    --ok: #4cc58a; --warn: #d9a74a; --bad: #ef7a72; --shadow: none;\n  }\n}\n* { box-sizing: border-box; }\nhtml, body { margin: 0; }\nbody { background: var(--bg); color: var(--ink); font: 15px/1.5 "Sarabun", "Noto Sans Thai", system-ui, -apple-system, "Segoe UI", sans-serif; }\n.hidden { display: none !important; }\n.muted { color: var(--muted); }\n.error { color: var(--bad); min-height: 1.2em; margin: 0; }\n.num { text-align: right; font-variant-numeric: tabular-nums; }\n\n/* layout */\n.app { display: grid; grid-template-columns: 220px 1fr; min-height: 100vh; }\n.side { background: var(--panel); border-right: 1px solid var(--line); padding: 16px 12px; display: flex; flex-direction: column; gap: 8px; position: sticky; top: 0; height: 100vh; }\n.brand { font-weight: 700; font-size: 18px; padding: 4px 8px 12px; }\n#nav { display: flex; flex-direction: column; gap: 2px; flex: 1; }\n#nav a { display: flex; align-items: center; gap: 8px; padding: 9px 10px; border-radius: 8px; color: var(--ink); text-decoration: none; }\n#nav a:hover { background: var(--soft); }\n#nav a.on { background: var(--accent); color: var(--accent-ink); }\n#nav .badge { margin-left: auto; }\n.side-foot { display: flex; flex-direction: column; gap: 6px; font-size: 13px; padding: 8px; }\n.main { padding: 20px 24px 60px; min-width: 0; }\n.top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }\n.top h2 { margin: 0; font-size: 22px; }\n\n/* components */\n.card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 16px; box-shadow: var(--shadow); }\n.grid { display: grid; gap: 12px; }\n.stats { grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); margin-bottom: 16px; }\n.stat .k { color: var(--muted); font-size: 13px; }\n.stat .v { font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; }\n.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }\n.row.between { justify-content: space-between; }\n.spacer { height: 12px; }\nh3 { margin: 0 0 10px; font-size: 16px; }\n\n.btn { font: inherit; border: 1px solid var(--line); background: var(--panel); color: var(--ink); padding: 8px 14px; border-radius: 8px; cursor: pointer; }\n.btn:hover { background: var(--soft); }\n.btn.primary { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }\n.btn.primary:hover { filter: brightness(1.08); }\n.btn.ok { background: var(--ok); color: #fff; border-color: var(--ok); }\n.btn.danger { color: var(--bad); border-color: var(--bad); }\n.btn.small { padding: 4px 10px; font-size: 13px; }\n.btn:disabled { opacity: .5; cursor: default; }\n.bell { position: relative; }\n.badge { background: var(--accent); color: var(--accent-ink); border-radius: 999px; font-size: 11px; padding: 1px 7px; font-weight: 700; }\n.bell .badge { position: absolute; top: -6px; right: -6px; }\n\ninput, select, textarea { font: inherit; color: var(--ink); background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; width: 100%; }\ntextarea { min-height: 84px; resize: vertical; }\ninput:focus, select:focus, textarea:focus { outline: 2px solid var(--gold); outline-offset: 0; }\nlabel { display: block; font-size: 13px; color: var(--muted); margin-bottom: 10px; }\nlabel input, label select, label textarea { margin-top: 4px; color: var(--ink); font-size: 15px; }\nlabel.check { display: flex; align-items: center; gap: 8px; color: var(--ink); }\nlabel.check input { width: auto; margin: 0; }\n\n.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); }\ntable { width: 100%; border-collapse: collapse; }\nth, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--line); vertical-align: top; }\nth { font-size: 12px; color: var(--muted); font-weight: 600; background: var(--soft); white-space: nowrap; }\ntr:last-child td { border-bottom: none; }\ntr.click { cursor: pointer; }\ntr.click:hover td { background: var(--soft); }\n.empty { padding: 28px; text-align: center; color: var(--muted); }\n\n.pill { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; background: var(--soft); }\n.pill.ok { background: color-mix(in srgb, var(--ok) 18%, transparent); color: var(--ok); }\n.pill.warn { background: color-mix(in srgb, var(--warn) 20%, transparent); color: var(--warn); }\n.pill.bad { background: color-mix(in srgb, var(--bad) 16%, transparent); color: var(--bad); }\n.pos { color: var(--ok); font-weight: 600; }\n.neg { color: var(--bad); font-weight: 600; }\n.tabs { display: flex; gap: 4px; margin-bottom: 12px; flex-wrap: wrap; }\n.tabs button { font: inherit; border: 1px solid var(--line); background: var(--panel); color: var(--ink); padding: 6px 14px; border-radius: 999px; cursor: pointer; }\n.tabs button.on { background: var(--ink); color: var(--bg); border-color: var(--ink); }\n.form-grid { display: grid; gap: 0 12px; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); }\n.hint { font-size: 12px; color: var(--muted); margin-top: 2px; }\n.copy { font-family: ui-monospace, Menlo, monospace; background: var(--soft); padding: 2px 6px; border-radius: 6px; user-select: all; }\n\n/* login */\n.login { min-height: 100vh; display: grid; place-items: center; padding: 16px; }\n.login-card { width: min(380px, 100%); }\n.login-card h1 { margin: 0 0 2px; font-size: 24px; }\n.login-card .btn { width: 100%; }\n\n/* modal / toast / notif */\n#modalRoot .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: grid; place-items: center; padding: 16px; z-index: 50; }\n.modal { width: min(560px, 100%); max-height: 92vh; overflow: auto; background: var(--panel); border-radius: 14px; padding: 20px; border: 1px solid var(--line); }\n.modal.wide { width: min(900px, 100%); }\n.modal h3 { font-size: 18px; }\n.modal .actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 8px; flex-wrap: wrap; }\n#toasts { position: fixed; right: 16px; bottom: 16px; display: flex; flex-direction: column; gap: 8px; z-index: 80; }\n.toast { background: var(--ink); color: var(--bg); padding: 10px 16px; border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,.25); max-width: 340px; }\n.toast.bad { background: var(--bad); color: #fff; }\n.notif { position: absolute; right: 24px; top: 64px; width: min(380px, calc(100vw - 32px)); z-index: 40; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,.2); max-height: 70vh; overflow: auto; }\n.notif .item { padding: 10px 14px; border-bottom: 1px solid var(--line); cursor: pointer; }\n.notif .item.unread { background: color-mix(in srgb, var(--gold) 12%, transparent); }\n.notif .item:hover { background: var(--soft); }\n.notif .head { padding: 10px 14px; display: flex; justify-content: space-between; align-items: center; font-weight: 600; }\n.main { position: relative; }\n\n@media (max-width: 760px) {\n  .app { grid-template-columns: 1fr; align-content: start; }\n  .side { position: static; height: auto; flex-direction: row; flex-wrap: wrap; align-items: center; padding: 8px; border-right: none; border-bottom: 1px solid var(--line); }\n  .brand { padding: 4px 8px; }\n  #nav { flex-direction: row; flex-wrap: wrap; flex: 1 1 100%; order: 3; }\n  #nav a { padding: 6px 10px; }\n  .side-foot { flex-direction: row; align-items: center; margin-left: auto; padding: 0; }\n  .main { padding: 14px 12px 60px; }\n  .notif { right: 12px; }\n}\n\n.check{display:flex;align-items:center;gap:8px;margin:6px 0;font-weight:400}\n.check input{width:auto}\n.hint-bar{background:#fff4d6;color:#7a5200;padding:8px 14px;font-size:13px;border-bottom:1px solid #f0d58a;cursor:pointer}\n@media (prefers-color-scheme: dark){.hint-bar{background:#4a3a10;color:#ffd77a;border-color:#6b5420}}\n.snd-row{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--line,#e5e7eb)}\n.snd-row .check{min-width:150px;margin:0}\n.snd-row .vol{display:flex;align-items:center;gap:6px;font-size:13px}\n.imgbox{display:flex;flex-direction:column;gap:8px}.imgbox img{max-width:100%;max-height:200px;object-fit:contain;border-radius:8px;border:1px solid var(--line,#e5e7eb)}\n.theme-prev{margin-top:10px;padding:14px;border-radius:12px;max-width:300px;line-height:1.6}input[type=color]{padding:0;height:36px;width:64px}\n.stylegrid{overflow-x:auto}.sg-head,.sg-row{display:grid;grid-template-columns:150px repeat(6,52px) 90px 90px;gap:8px;align-items:center;min-width:760px;padding:6px 0}.sg-head{font-size:12px;color:#888}.sg-row{border-top:1px solid var(--line,#e5e7eb)}\n' }, "/app.js": { "type": "text/javascript; charset=utf-8", "body": '// เว็บแอดมิน (ไม่มี dependency) — เรียก /api/* ของ Worker\nconst $ = (s, el = document) => el.querySelector(s);\nconst esc = (s) => String(s ?? "").replace(/[&<>"\']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", \'"\': "&quot;", "\'": "&#39;" }[c]));\nconst fmt = (n) => {\n  const v = Number(n);\n  if (!Number.isFinite(v)) return "-";\n  return v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });\n};\nconst dt = (s) => (s ? new Date(s).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" }) : "-");\nconst nameOf = (m) => m?.line_display_name || m?.real_name || m?.member_no || "-";\n\nconst TX_TH = {\n  topup: "เติมเครดิต", slip_topup: "เติมจากสลิป", deduct: "หักเครดิต", bet: "เดิมพัน", refund: "คืนเดิมพัน",\n  win: "ชนะ", withdraw: "ถอน", withdraw_refund: "คืนเครดิตถอน",\n};\nconst TYPE_TH = { tiger: "เสือ", dragon: "มังกร", pair: "คู่", tie: "เสมอ" };\nconst RESULT_TH = { มค: "มังกร+คู่", สค: "เสือ+คู่", เสมอ: "เสมอ+คู่", ส: "เสือ", ม: "มังกร" };\nconst ROUND_TH = { open: "เปิดรับ", closed: "ปิดรับ", settled: "สรุปแล้ว" };\n\n// ---------- storage / auth ----------\nconst store = {\n  get(k) { try { return localStorage.getItem(k); } catch { return null; } },\n  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } },\n};\nlet auth = { access: store.get("at"), refresh: store.get("rt"), email: store.get("em") };\nconst saveAuth = (a) => { auth = a; store.set("at", a.access); store.set("rt", a.refresh); store.set("em", a.email); };\n\nasync function api(path, { method = "GET", body } = {}, retry = true) {\n  const res = await fetch("/api" + path, {\n    method,\n    headers: { "Content-Type": "application/json", ...(auth.access ? { Authorization: `Bearer ${auth.access}` } : {}) },\n    body: body === undefined ? undefined : JSON.stringify(body),\n  });\n  if (res.status === 401 && retry && auth.refresh) {\n    const r = await fetch("/api/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: auth.refresh }) });\n    if (r.ok) {\n      const d = await r.json();\n      saveAuth({ ...auth, access: d.access_token, refresh: d.refresh_token });\n      return api(path, { method, body }, false);\n    }\n  }\n  if (res.status === 401) { logout(); throw new Error("หมดเวลา กรุณาล็อกอินใหม่"); }\n  const data = await res.json().catch(() => ({}));\n  if (!res.ok) throw new Error(data.error || `error ${res.status}`);\n  return data;\n}\n\nfunction logout() {\n  saveAuth({ access: null, refresh: null, email: null });\n  stopTimers();\n  $("#app").classList.add("hidden");\n  $("#login").classList.remove("hidden");\n}\n\n// ---------- ui helpers ----------\nfunction toast(msg, bad = false) {\n  const el = document.createElement("div");\n  el.className = "toast" + (bad ? " bad" : "");\n  el.textContent = msg;\n  $("#toasts").append(el);\n  setTimeout(() => el.remove(), bad ? 6000 : 3500);\n}\nconst guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };\n\nfunction modal(html, { wide = false } = {}) {\n  const root = $("#modalRoot");\n  root.innerHTML = `<div class="backdrop"><div class="modal ${wide ? "wide" : ""}">${html}</div></div>`;\n  const close = () => { root.innerHTML = ""; };\n  $(".backdrop", root).addEventListener("mousedown", (e) => { if (e.target.classList.contains("backdrop")) close(); });\n  return { el: $(".modal", root), close };\n}\nconst confirmBox = (text) => window.confirm(text);\n\nfunction table(heads, rows, { empty = "ไม่มีข้อมูล", clickable = false } = {}) {\n  if (!rows.length) return `<div class="table-wrap"><div class="empty">${esc(empty)}</div></div>`;\n  return `<div class="table-wrap"><table><thead><tr>${heads.map((h) => `<th class="${h.num ? "num" : ""}">${esc(h.t ?? h)}</th>`).join("")}</tr></thead>\n  <tbody>${rows.map((r) => `<tr class="${clickable ? "click" : ""}" ${r.attrs || ""}>${r.cells.map((c, i) => `<td class="${heads[i]?.num ? "num" : ""}">${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;\n}\n\nconst pill = (t, kind = "") => `<span class="pill ${kind}">${esc(t)}</span>`;\nconst money = (n, signed = false) => {\n  const v = Number(n);\n  const cls = signed ? (v >= 0 ? "pos" : "neg") : "";\n  return `<span class="${cls}">${signed && v > 0 ? "+" : ""}${fmt(v)}</span>`;\n};\n\n// ---------- pages ----------\nconst PAGES = [\n  { id: "dashboard", t: "ภาพรวม", icon: "📊" },\n  { id: "members", t: "สมาชิก", icon: "👥" },\n  { id: "withdrawals", t: "รายการถอน", icon: "💸" },\n  { id: "rounds", t: "รอบและเดิมพัน", icon: "🎲" },\n  { id: "groups", t: "กลุ่ม", icon: "💬" },\n  { id: "transactions", t: "ธุรกรรม", icon: "🧾" },\n  { id: "commands", t: "คำสั่งบอท", icon: "⌨️" },\n  { id: "notifications", t: "แจ้งเตือนและเสียง", icon: "🔔" },\n  { id: "settings", t: "ตั้งค่า", icon: "⚙️" },\n];\nlet timers = [];\nconst stopTimers = () => { timers.forEach(clearInterval); timers = []; };\n\nasync function pageDashboard(view) {\n  const render = async () => {\n    const d = await api("/dashboard");\n    view.innerHTML = `\n      <div class="grid stats">\n        <div class="card stat"><div class="k">สมาชิก</div><div class="v">${fmt(d.members)}</div></div>\n        <div class="card stat"><div class="k">เครดิตคงเหลือรวม</div><div class="v">${fmt(d.total_credit)}</div></div>\n        <div class="card stat"><div class="k">เติมวันนี้</div><div class="v">${fmt(d.today_topup)}</div></div>\n        <div class="card stat"><div class="k">ถอนสำเร็จวันนี้</div><div class="v">${fmt(d.today_withdraw)}</div></div>\n        <div class="card stat"><div class="k">ถอนรอดำเนินการ</div><div class="v">${fmt(d.pending_count)} <span class="muted" style="font-size:14px">(${fmt(d.pending_amount)})</span></div></div>\n      </div>\n      <h3>รอบที่กำลังเล่น</h3>\n      ${table(["กลุ่ม", "รอบ", "สถานะ", "ผล", { t: "ยอดเดิมพันรวม", num: true }],\n        d.active_rounds.map((r) => ({ cells: [esc(r.group || "-"), `#${r.round_number}`, pill(ROUND_TH[r.status], r.status === "open" ? "ok" : "warn"), esc(r.result || "-"), fmt(r.bet_total)] })),\n        { empty: "ไม่มีรอบที่เปิดอยู่" })}\n      <div class="spacer"></div>\n      <h3>รายการถอนรอดำเนินการ</h3>\n      ${table(["#", "เวลา", "สมาชิก", { t: "จำนวน", num: true }],\n        d.pending.map((w) => ({ cells: [w.id, dt(w.created_at), esc(nameOf(w.members)), fmt(w.amount)] })),\n        { empty: "ไม่มีรายการค้าง" })}\n      ${d.pending_count ? `<p><a href="#/withdrawals">ไปหน้ารายการถอน →</a></p>` : ""}`;\n  };\n  await render();\n  timers.push(setInterval(guard(render), 20000));\n}\n\n// ----- สมาชิก -----\nasync function pageMembers(view) {\n  view.innerHTML = `\n    <div class="row between" style="margin-bottom:12px">\n      <input id="q" placeholder="ค้นหา ID / ชื่อ / เลขบัญชี" style="max-width:320px">\n      <button class="btn primary" id="addMember">+ ลงทะเบียนสมาชิก</button>\n    </div>\n    <div id="list"></div>`;\n  const load = guard(async () => {\n    const q = $("#q").value.trim();\n    const rows = await api(`/members?q=${encodeURIComponent(q)}`);\n    $("#list").innerHTML = table(\n      ["ID", "ชื่อไลน์", "ชื่อจริง", "ธนาคาร / เลขบัญชี", { t: "เครดิต", num: true }, "สถานะ"],\n      rows.map((m) => ({\n        attrs: `data-id="${m.id}"`,\n        cells: [\n          `<b>${esc(m.member_no)}</b>`,\n          esc(m.line_display_name || "—") + (m.line_user_id ? "" : ` ${pill("ยังไม่ผูกไลน์", "warn")}`),\n          esc(m.real_name || "-"),\n          `${esc(m.bank_name || "-")}<br><span class="muted">${esc(m.bank_account || "-")}</span>`,\n          fmt(m.credit),\n          [m.is_admin ? pill("แอดมิน", "warn") : "", m.status === "suspended" ? pill("ระงับ", "bad") : ""].join(" "),\n        ],\n      })),\n      { clickable: true, empty: "ไม่พบสมาชิก" }\n    );\n    $("#list").onclick = (e) => {\n      const tr = e.target.closest("tr[data-id]");\n      if (tr) openMember(rows.find((r) => r.id === tr.dataset.id), load);\n    };\n  });\n  let t;\n  $("#q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(load, 250); });\n  $("#addMember").onclick = () => addMemberModal(load);\n  await load();\n}\n\nfunction addMemberModal(done) {\n  const { el, close } = modal(`\n    <h3>ลงทะเบียนสมาชิก</h3>\n    <form id="f">\n      <label>ชื่อจริง นามสกุล<input name="real_name" required></label>\n      <div class="form-grid">\n        <label>ธนาคาร<input name="bank_name" required></label>\n        <label>เลขบัญชี<input name="bank_account" inputmode="numeric" required></label>\n      </div>\n      <label>ชื่อไลน์ (ไม่บังคับ — ถ้าผูกไลน์แล้วจะอัปเดตเอง)<input name="line_display_name"></label>\n      <p class="hint">หลังสร้าง ให้กดสร้าง "รหัสผูกไลน์" ในหน้าสมาชิก แล้วให้ลูกค้าพิมพ์ <b>ผูก 123456</b> ในแชท OA</p>\n      <div class="actions"><button type="button" class="btn" id="cancel">ยกเลิก</button><button class="btn primary">บันทึก</button></div>\n    </form>`);\n  $("#cancel", el).onclick = close;\n  $("#f", el).onsubmit = guard(async (e) => {\n    e.preventDefault();\n    const body = Object.fromEntries(new FormData(e.target));\n    const m = await api("/members", { method: "POST", body });\n    toast(`สร้างสมาชิก ID ${m.member_no} แล้ว`);\n    close();\n    done();\n  });\n}\n\nfunction openMember(m, done) {\n  let tab = "info";\n  const { el, close } = modal(`<div id="mbody"></div>`, { wide: true });\n  const body = $("#mbody", el);\n\n  const draw = guard(async () => {\n    const tabs = [["info", "ข้อมูล"], ["credit", "เติม/หักเครดิต"], ["topups", "ประวัติเติม"], ["wd", "ประวัติถอน"], ["all", "ธุรกรรมทั้งหมด"]];\n    const head = `\n      <div class="row between"><h3>ID ${esc(m.member_no)} — ${esc(nameOf(m))}</h3><button class="btn small" id="x">ปิด</button></div>\n      <p class="muted">เครดิตคงเหลือ <b style="color:var(--ink);font-size:18px">${fmt(m.credit)}</b></p>\n      <div class="tabs">${tabs.map(([k, t]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${t}</button>`).join("")}</div>\n      <div id="tabbody"></div>`;\n    body.innerHTML = head;\n    $("#x", body).onclick = close;\n    body.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; draw(); }));\n    const tb = $("#tabbody", body);\n\n    if (tab === "info") {\n      tb.innerHTML = `\n        <form id="f">\n          <div class="form-grid">\n            <label>ชื่อจริง<input name="real_name" value="${esc(m.real_name)}"></label>\n            <label>ธนาคาร<input name="bank_name" value="${esc(m.bank_name)}"></label>\n            <label>เลขบัญชี<input name="bank_account" inputmode="numeric" value="${esc(m.bank_account)}"></label>\n            <label>ชื่อไลน์<input name="line_display_name" value="${esc(m.line_display_name)}"></label>\n          </div>\n          <div class="row" style="margin-bottom:12px">\n            <label class="check"><input type="checkbox" name="is_admin" ${m.is_admin ? "checked" : ""}> เป็นแอดมินในไลน์ (สั่ง O X ผล Y เติม/หักเครดิตได้)</label>\n            <label class="check"><input type="checkbox" name="suspended" ${m.status === "suspended" ? "checked" : ""}> ระงับบัญชี</label>\n          </div>\n          <div class="row"><button class="btn primary">บันทึก</button>\n            <button type="button" class="btn" id="code">สร้างรหัสผูกไลน์</button>\n            <span id="codeOut"></span></div>\n          <p class="hint">${m.line_user_id ? "ผูกไลน์แล้ว (สร้างรหัสใหม่ได้ถ้าสมาชิกเปลี่ยนบัญชีไลน์)" : "ยังไม่ได้ผูกไลน์"}</p>\n        </form>`;\n      $("#f", tb).onsubmit = guard(async (e) => {\n        e.preventDefault();\n        const f = new FormData(e.target);\n        const patch = {\n          real_name: f.get("real_name"), bank_name: f.get("bank_name"), bank_account: f.get("bank_account"),\n          line_display_name: f.get("line_display_name"), is_admin: f.get("is_admin") === "on",\n          status: f.get("suspended") === "on" ? "suspended" : "active",\n        };\n        Object.assign(m, await api(`/members/${m.id}`, { method: "PATCH", body: patch }));\n        toast("บันทึกแล้ว");\n        done();\n        draw();\n      });\n      $("#code", tb).onclick = guard(async () => {\n        const r = await api(`/members/${m.id}/link-code`, { method: "POST" });\n        $("#codeOut", tb).innerHTML = `ให้ลูกค้าพิมพ์ใน OA: <span class="copy">ผูก ${esc(r.code)}</span> (หมดอายุ ${dt(r.expires)})`;\n      });\n    }\n\n    if (tab === "credit") {\n      tb.innerHTML = `\n        <form id="f">\n          <div class="form-grid">\n            <label>การทำรายการ<select name="op"><option value="add">เติมเครดิต</option><option value="sub">หักเครดิต</option></select></label>\n            <label>จำนวน<input name="amount" type="number" min="0.01" step="0.01" required></label>\n          </div>\n          <label>หมายเหตุ (ไม่บังคับ)<input name="note" maxlength="200"></label>\n          <label class="check"><input type="checkbox" name="notify" checked> แจ้งในกลุ่มไลน์ที่สมาชิกใช้ล่าสุด</label>\n          <button class="btn primary">ยืนยัน</button>\n        </form>`;\n      $("#f", tb).onsubmit = guard(async (e) => {\n        e.preventDefault();\n        const f = new FormData(e.target);\n        if (!confirmBox(`ยืนยัน${f.get("op") === "add" ? "เติม" : "หัก"}เครดิต ${f.get("amount")} ให้ ${nameOf(m)} ?`)) return;\n        const r = await api(`/members/${m.id}/credit`, {\n          method: "POST",\n          body: { op: f.get("op"), amount: Number(f.get("amount")), note: f.get("note"), notify: f.get("notify") === "on" },\n        });\n        m.credit = r.credit;\n        toast(`สำเร็จ เครดิตคงเหลือ ${fmt(r.credit)}` + (f.get("notify") === "on" && !r.notified ? " (ยังไม่ได้แจ้งในไลน์: ไม่มีกลุ่มล่าสุด)" : ""));\n        done();\n        draw();\n      });\n    }\n\n    if (["topups", "wd", "all"].includes(tab)) {\n      tb.innerHTML = `<div class="empty">กำลังโหลด…</div>`;\n      const h = await api(`/members/${m.id}/history`);\n      if (tab === "topups") {\n        const rows = h.transactions.filter((t) => ["topup", "slip_topup", "deduct"].includes(t.type));\n        tb.innerHTML = table(["เวลา", "รายการ", { t: "จำนวน", num: true }, { t: "คงเหลือ", num: true }, "โดย", "หมายเหตุ"],\n          rows.map((t) => ({ cells: [dt(t.created_at), TX_TH[t.type], money(t.amount, true), fmt(t.balance_after), esc(t.created_by || "-"), esc(t.note || "")] })), { empty: "ยังไม่มีประวัติเติม" });\n      } else if (tab === "wd") {\n        tb.innerHTML = table(["#", "เวลา", { t: "จำนวน", num: true }, "สถานะ", "ดำเนินการเมื่อ", "โดย"],\n          h.withdrawals.map((w) => ({ cells: [w.id, dt(w.created_at), fmt(w.amount), wdPill(w.status), dt(w.resolved_at), esc(w.resolved_by || "-")] })), { empty: "ยังไม่มีประวัติถอน" });\n      } else {\n        tb.innerHTML = table(["เวลา", "รายการ", { t: "จำนวน", num: true }, { t: "คงเหลือ", num: true }, "หมายเหตุ"],\n          h.transactions.map((t) => ({ cells: [dt(t.created_at), TX_TH[t.type] || t.type, money(t.amount, true), fmt(t.balance_after), esc(t.note || "")] })), { empty: "ไม่มีธุรกรรม" });\n      }\n    }\n  });\n  draw();\n}\n\n// ----- ถอน -----\nconst wdPill = (s) => (s === "pending" ? pill("รอดำเนินการ", "warn") : s === "done" ? pill("ยืนยันแล้ว", "ok") : pill("ยกเลิก", "bad"));\n\nasync function pageWithdrawals(view) {\n  let status = "pending";\n  view.innerHTML = `<div class="tabs" id="tabs"></div><div id="list"></div>`;\n  const load = guard(async () => {\n    $("#tabs").innerHTML = [["pending", "รอดำเนินการ"], ["done", "ยืนยันแล้ว"], ["cancelled", "ยกเลิก"], ["all", "ทั้งหมด"]]\n      .map(([k, t]) => `<button data-s="${k}" class="${k === status ? "on" : ""}">${t}</button>`).join("");\n    $("#tabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { status = b.dataset.s; load(); }));\n    const rows = await api(`/withdrawals?status=${status}`);\n    $("#list").innerHTML = table(\n      ["#", "เวลา", "สมาชิก", "ชื่อจริง", "ธนาคาร", "เลขบัญชี", { t: "จำนวน", num: true }, "สถานะ", ""],\n      rows.map((w) => {\n        const s = w.snapshot || {};\n        const m = w.members || {};\n        return { cells: [\n          w.id, dt(w.created_at),\n          `${esc(m.line_display_name || s.line_name || "-")}<br><span class="muted">ID ${esc(m.member_no || s.member_no)}</span>`,\n          esc(s.real_name || m.real_name || "-"), esc(s.bank_name || m.bank_name || "-"),\n          `<span class="copy">${esc(s.bank_account || m.bank_account || "-")}</span>`,\n          `<b>${fmt(w.amount)}</b>`, wdPill(w.status),\n          w.status === "pending"\n            ? `<div class="row"><button class="btn ok small" data-act="confirm" data-id="${w.id}">ยืนยัน</button><button class="btn danger small" data-act="cancel" data-id="${w.id}">ยกเลิก</button></div>`\n            : `<span class="muted">${esc(w.resolved_by || "")}<br>${dt(w.resolved_at)}</span>`,\n        ] };\n      }),\n      { empty: "ไม่มีรายการ" }\n    );\n    $("#list").onclick = guard(async (e) => {\n      const b = e.target.closest("button[data-act]");\n      if (!b) return;\n      const txt = b.dataset.act === "confirm" ? "ยืนยันว่าโอนเงินให้สมาชิกแล้ว?" : "ยกเลิกรายการนี้และคืนเครดิตให้สมาชิก?";\n      if (!confirmBox(txt)) return;\n      b.disabled = true;\n      await api(`/withdrawals/${b.dataset.id}/resolve`, { method: "POST", body: { action: b.dataset.act } });\n      toast(b.dataset.act === "confirm" ? "ยืนยันถอนสำเร็จ" : "ยกเลิกรายการสำเร็จ");\n      load();\n      pollNotifications();\n    });\n  });\n  await load();\n  timers.push(setInterval(load, 15000));\n}\n\n// ----- รอบ -----\nasync function pageRounds(view) {\n  const groups = await api("/groups");\n  view.innerHTML = `<div class="row" style="margin-bottom:12px"><select id="g" style="max-width:260px"><option value="">ทุกกลุ่ม</option>${groups.map((g) => `<option value="${g.id}">${esc(g.name || g.line_group_id)}</option>`).join("")}</select></div><div id="list"></div>`;\n  const load = guard(async () => {\n    const rows = await api(`/rounds?group_id=${$("#g").value}`);\n    $("#list").innerHTML = table(["กลุ่ม", "รอบ", "สถานะ", "ผล", "อัตราจ่าย (เสือ/มังกร/คู่/เสมอ)", "ขั้นต่ำ–สูงสุด", "เปิดเมื่อ"],\n      rows.map((r) => ({ attrs: `data-id="${r.id}"`, cells: [\n        esc(r.groups?.name || "-"), `#${r.round_number}`, pill(ROUND_TH[r.status], r.status === "open" ? "ok" : r.status === "closed" ? "warn" : ""),\n        r.result ? `${esc(r.result)} <span class="muted">${RESULT_TH[r.result]}</span>` : "-",\n        [r.rates.tiger, r.rates.dragon, r.rates.pair, r.rates.tie].join(" / "),\n        `${fmt(r.min_bet)} – ${Number(r.max_bet) ? fmt(r.max_bet) : "ไม่จำกัด"}`, dt(r.opened_at),\n      ] })), { clickable: true, empty: "ยังไม่มีรอบ" });\n    $("#list").onclick = guard(async (e) => {\n      const tr = e.target.closest("tr[data-id]");\n      if (!tr) return;\n      const d = await api(`/rounds/${tr.dataset.id}`);\n      const total = d.bets.reduce((s, b) => s + Number(b.amount), 0);\n      const { el, close } = modal(`\n        <div class="row between"><h3>รอบ #${d.round.round_number} — ${esc(d.round.groups?.name || "")}</h3><button class="btn small" id="x">ปิด</button></div>\n        <p class="muted">ผล: ${d.round.result ? `<b>${esc(d.round.result)}</b> (${RESULT_TH[d.round.result]})` : "ยังไม่มี"} · ยอดรวม ${fmt(total)}</p>\n        ${table(["สมาชิก", "ประเภท", { t: "ยอดแทง", num: true }, "ผล", { t: "จ่ายคืน", num: true }],\n          d.bets.map((b) => ({ cells: [`${esc(nameOf(b.members))} <span class="muted">${esc(b.members?.member_no)}</span>`, TYPE_TH[b.bet_type], fmt(b.amount),\n            b.status === "won" ? pill("ชนะ", "ok") : b.status === "lost" ? pill("แพ้", "bad") : b.status === "cancelled" ? pill("ยกเลิก") : pill("รอผล", "warn"), fmt(b.payout)] })),\n          { empty: "ไม่มีเดิมพัน" })}`, { wide: true });\n      $("#x", el).onclick = close;\n    });\n  });\n  $("#g").onchange = load;\n  await load();\n}\n\n// ----- กลุ่ม -----\nasync function pageGroups(view) {\n  const load = guard(async () => {\n    const rows = await api("/groups");\n    view.innerHTML = `\n      <div class="row between" style="margin-bottom:12px"><p class="muted" style="margin:0">เชิญบอทเข้ากลุ่มแล้วกลุ่มจะขึ้นที่นี่ (ยังไม่เปิดใช้งาน) กดแก้ไขเพื่อตั้งชื่อและเปิดใช้งาน</p><button class="btn primary" id="add">+ เพิ่มกลุ่มด้วย Group ID</button></div>\n      ${table(["ชื่อ", "ประเภท", "สถานะ", "ตั้งค่าเฉพาะกลุ่ม", "LINE Group ID", ""],\n        rows.map((g) => ({ cells: [\n          esc(g.name || "(ยังไม่ตั้งชื่อ)"), g.kind === "admin" ? pill("กลุ่มแอดมิน", "warn") : pill("กลุ่มเดิมพัน"),\n          g.active ? pill("เปิดใช้งาน", "ok") : pill("ยังไม่เปิด", "bad"),\n          Object.keys(g.overrides || {}).length ? esc(JSON.stringify(g.overrides)) : \'<span class="muted">ใช้ค่ากลาง</span>\',\n          `<span class="copy" style="font-size:11px">${esc(g.line_group_id)}</span>`,\n          `<button class="btn small" data-id="${g.id}">แก้ไข</button>`,\n        ] })), { empty: "ยังไม่มีกลุ่ม" })}`;\n    $("#add").onclick = () => groupModal(null, load);\n    view.querySelectorAll("button[data-id]").forEach((b) => (b.onclick = () => groupModal(rows.find((g) => g.id === b.dataset.id), load)));\n  });\n  await load();\n}\n\nfunction groupModal(g, done) {\n  const o = g?.overrides || {};\n  const r = o.rates || {};\n  const { el, close } = modal(`\n    <h3>${g ? "แก้ไขกลุ่ม" : "เพิ่มกลุ่ม"}</h3>\n    <form id="f">\n      ${g ? "" : `<label>LINE Group ID (ขึ้นต้นด้วย C)<input name="line_group_id" required placeholder="Cxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"></label>`}\n      <div class="form-grid">\n        <label>ชื่อกลุ่ม<input name="name" value="${esc(g?.name || "")}"></label>\n        <label>ประเภท<select name="kind"><option value="game" ${g?.kind !== "admin" ? "selected" : ""}>กลุ่มเดิมพัน</option><option value="admin" ${g?.kind === "admin" ? "selected" : ""}>กลุ่มแอดมิน (แจ้งเตือนถอน, มีได้ 1 กลุ่ม)</option></select></label>\n      </div>\n      <label class="check"><input type="checkbox" name="active" ${!g || g.active ? "checked" : ""}> เปิดใช้งาน</label>\n      <h3 style="margin-top:14px">ตั้งค่าเฉพาะกลุ่มนี้ (เว้นว่าง = ใช้ค่ากลาง)</h3>\n      <div class="form-grid">\n        <label>เสือ<input name="r_tiger" type="number" step="any" min="0" value="${r.tiger ?? ""}"></label>\n        <label>มังกร<input name="r_dragon" type="number" step="any" min="0" value="${r.dragon ?? ""}"></label>\n        <label>คู่<input name="r_pair" type="number" step="any" min="0" value="${r.pair ?? ""}"></label>\n        <label>เสมอ<input name="r_tie" type="number" step="any" min="0" value="${r.tie ?? ""}"></label>\n        <label>เดิมพันขั้นต่ำ<input name="min_bet" type="number" step="any" min="0" value="${o.min_bet ?? ""}"></label>\n        <label>เดิมพันสูงสุด (0 = ไม่จำกัด)<input name="max_bet" type="number" step="any" min="0" value="${o.max_bet ?? ""}"></label>\n      </div>\n      <p class="hint">การเปลี่ยนอัตราจ่ายมีผลกับรอบที่เปิดใหม่ รอบที่เปิดอยู่แล้วใช้อัตราเดิมที่ล็อกไว้</p>\n      <div class="actions"><button type="button" class="btn" id="cancel">ยกเลิก</button><button class="btn primary">บันทึก</button></div>\n    </form>`);\n  $("#cancel", el).onclick = close;\n  $("#f", el).onsubmit = guard(async (e) => {\n    e.preventDefault();\n    const f = new FormData(e.target);\n    const overrides = {\n      rates: { tiger: f.get("r_tiger"), dragon: f.get("r_dragon"), pair: f.get("r_pair"), tie: f.get("r_tie") },\n      min_bet: f.get("min_bet"), max_bet: f.get("max_bet"),\n    };\n    const body = { name: f.get("name"), kind: f.get("kind"), active: f.get("active") === "on", overrides };\n    if (g) await api(`/groups/${g.id}`, { method: "PATCH", body });\n    else await api("/groups", { method: "POST", body: { ...body, line_group_id: f.get("line_group_id") } });\n    toast("บันทึกแล้ว");\n    close();\n    done();\n  });\n}\n\n// ----- ธุรกรรม -----\nasync function pageTransactions(view) {\n  view.innerHTML = `\n    <div class="row" style="margin-bottom:12px">\n      <select id="type" style="max-width:200px"><option value="">ทุกประเภท</option>${Object.entries(TX_TH).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>\n      <input id="mno" placeholder="ID สมาชิก เช่น 001" style="max-width:200px" inputmode="numeric">\n      <button class="btn" id="go">ค้นหา</button>\n    </div><div id="list"></div><div class="spacer"></div><button class="btn hidden" id="more">โหลดเพิ่ม</button>`;\n  let rows = [];\n  const draw = () => {\n    $("#list").innerHTML = table(["#", "เวลา", "สมาชิก", "รายการ", { t: "จำนวน", num: true }, { t: "คงเหลือ", num: true }, "โดย", "หมายเหตุ"],\n      rows.map((t) => ({ cells: [t.id, dt(t.created_at), `${esc(nameOf(t.members))} <span class="muted">${esc(t.members?.member_no)}</span>`, TX_TH[t.type] || t.type, money(t.amount, true), fmt(t.balance_after), esc(t.created_by || "-"), esc(t.note || "")] })),\n      { empty: "ไม่มีธุรกรรม" });\n  };\n  const fetchPage = async (reset) => {\n    const before = reset || !rows.length ? "" : `&before=${rows[rows.length - 1].id}`;\n    const got = await api(`/transactions?type=${$("#type").value}&member_no=${encodeURIComponent($("#mno").value.trim())}${before}`);\n    rows = reset ? got : rows.concat(got);\n    draw();\n    $("#more").classList.toggle("hidden", got.length < 100);\n  };\n  $("#go").onclick = guard(() => fetchPage(true));\n  $("#type").onchange = guard(() => fetchPage(true));\n  $("#more").onclick = guard(() => fetchPage(false));\n  await guard(() => fetchPage(true))();\n}\n\n// ----- ตั้งค่า -----\n// ---------- หน้า: คำสั่งบอท ----------\nasync function pageCommands(view) {\n  const d = await api("/settings");\n  const { defs, fixed, overrides } = d.commands;\n  const ROLE = { member: "สมาชิก (ในกลุ่มเดิมพัน)", admin: "แอดมิน (กลุ่มเดิมพัน/กลุ่มแอดมิน)", admin_group: "แอดมิน (เฉพาะกลุ่มแอดมิน)" };\n  const ex = (def, a) => (def.syntax === "amount" ? `${a}/100` : def.syntax === "id" ? `${a} 12` : a);\n  const block = (role) => {\n    const list = defs.filter((x) => x.role === role);\n    if (!list.length) return "";\n    return `<div class="card"><h3>${ROLE[role]}</h3>${table(["คำสั่ง", "ใช้ทำอะไร", "ชื่อคำสั่ง (คั่นด้วย , ได้หลายชื่อ)", ""],\n      list.map((x) => {\n        const cur = overrides[x.id] ?? x.defaults;\n        return { cells: [`<b>${esc(x.label)}</b><div class="muted" style="font-size:12px">ตัวอย่าง: ${esc(ex(x, cur[0] || x.defaults[0]))}</div>`, esc(x.desc),\n          `<input data-cmd="${x.id}" value="${esc(cur.join(", "))}" style="width:100%;min-width:140px">`,\n          `<button class="btn small" data-reset="${x.id}" title="คืนค่าเริ่มต้น: ${esc(x.defaults.join(", "))}">คืนค่า</button>`] };\n      }), { empty: "-" })}</div>`;\n  };\n  view.innerHTML = `\n    <p class="muted">พิมพ์ <b>/help</b> ในกลุ่มเพื่อดูคำสั่ง (สมาชิกเห็นเฉพาะคำสั่งสมาชิก · แอดมินเห็นเพิ่ม) · ชื่อคำสั่งแก้ได้ ไม่ต้องแยกตัวพิมพ์เล็ก/ใหญ่ · 1 คำสั่งมีได้หลายชื่อ</p>\n    ${block("member")}${block("admin")}${block("admin_group")}\n    <div class="card"><h3>คำสั่งคงที่ (แก้ไม่ได้)</h3>${table(["รูปแบบ", "ใช้ทำอะไร"], fixed.map((f) => ({ cells: [`<code>${esc(f.example)}</code>`, esc(f.desc)] })), { empty: "-" })}</div>\n    <div class="row"><button class="btn primary" id="save">บันทึกชื่อคำสั่ง</button><span class="muted">ชื่อซ้ำกันในรูปแบบเดียวกันไม่ได้ · ห้ามเว้นวรรค ยาวไม่เกิน 20 ตัวอักษร</span></div>`;\n  view.querySelectorAll("button[data-reset]").forEach((b) => (b.onclick = () => {\n    const x = defs.find((q) => q.id === b.dataset.reset);\n    view.querySelector(`input[data-cmd="${x.id}"]`).value = x.defaults.join(", ");\n  }));\n  $("#save").onclick = guard(async () => {\n    const out = {};\n    view.querySelectorAll("input[data-cmd]").forEach((i) => {\n      const x = defs.find((q) => q.id === i.dataset.cmd);\n      const list = i.value.split(/[,，]/).map((t) => t.trim()).filter(Boolean);\n      if (list.join("\\u0001") !== x.defaults.join("\\u0001")) out[x.id] = list;\n    });\n    await api("/settings", { method: "PUT", body: { commands: out } });\n    toast("บันทึกแล้ว (มีผลภายใน ~10 วินาที)");\n    pageCommands(view);\n  });\n}\n\n// ---------- หน้า: แจ้งเตือนและเสียง ----------\nasync function pageNotifications(view) {\n  const d = await api("/notifications?limit=100");\n  const KIND = { withdraw: "ถอนเงิน", member: "สมาชิกใหม่", group: "กลุ่มใหม่" };\n  const cfg = sndCfg();\n  const rowFor = ([k, label]) => {\n    const c = cfg.kinds[k];\n    return `<div class="snd-row" data-k="${k}">\n      <label class="check"><input type="checkbox" data-f="on" ${c.on ? "checked" : ""}> <b>${esc(label)}</b></label>\n      <select data-f="sound">\n        ${Object.entries(PRESETS).map(([v, t]) => `<option value="${v}" ${c.sound === v ? "selected" : ""}>${t}</option>`).join("")}\n        <option value="custom" ${c.sound === "custom" ? "selected" : ""}>ไฟล์เสียงของฉัน${store.get("sndc_" + k) ? "" : " (ยังไม่ได้เลือก)"}</option>\n      </select>\n      <input type="file" accept="audio/*" data-f="file" class="hidden">\n      <button class="btn small" data-f="pick">เลือกไฟล์เสียง</button>\n      <label class="vol">ดัง <input type="range" min="0" max="1" step="0.05" data-f="vol" value="${c.vol}"></label>\n      <button class="btn small" data-f="test">▶ ทดสอบ</button>\n    </div>`;\n  };\n  view.innerHTML = `\n    <div class="card">\n      <h3>เสียงแจ้งเตือน</h3>\n      <label class="check"><input type="checkbox" id="master" ${cfg.master ? "checked" : ""}> เปิดเสียงแจ้งเตือน (ทั้งหมด)</label>\n      <p class="hint">ตั้งเสียงแยกตามประเภทแจ้งเตือน · เลือกเสียงสำเร็จรูป หรืออัปโหลดไฟล์เสียงเอง (ไม่เกิน 400KB เช่น mp3 สั้น ๆ) · ค่านี้เก็บไว้ในเบราว์เซอร์/เครื่องนี้เท่านั้น</p>\n      ${SOUND_KINDS.map(rowFor).join("")}\n    </div>\n    <div class="card"><div class="row between"><h3 style="margin:0">ประวัติแจ้งเตือน</h3><button class="btn small" id="readAll">อ่านทั้งหมดแล้ว</button></div>\n      ${table(["เวลา", "ประเภท", "เรื่อง", "รายละเอียด", ""], d.items.map((n) => ({ cells: [dt(n.created_at), esc(KIND[n.kind] || n.kind), esc(n.title), esc(n.body || ""), n.is_read ? "" : pill("ใหม่", "warn")] })), { empty: "ยังไม่มีแจ้งเตือน" })}\n    </div>`;\n  const save = () => saveSnd(cfg);\n  $("#master").onchange = (e) => { cfg.master = e.target.checked; save(); updateSoundHint(); };\n  view.querySelectorAll(".snd-row").forEach((row) => {\n    const k = row.dataset.k, c = cfg.kinds[k], q = (f) => row.querySelector(`[data-f="${f}"]`);\n    q("on").onchange = (e) => { c.on = e.target.checked; save(); };\n    q("vol").oninput = (e) => { c.vol = Number(e.target.value); save(); };\n    q("sound").onchange = (e) => {\n      c.sound = e.target.value; save();\n      if (c.sound === "custom" && !store.get("sndc_" + k)) q("file").click(); else playSound(k, { force: true });\n    };\n    q("pick").onclick = () => q("file").click();\n    q("test").onclick = () => playSound(k, { force: true });\n    q("file").onchange = (e) => {\n      const f = e.target.files[0];\n      if (!f) return;\n      if (f.size > 400 * 1024) { toast("ไฟล์ใหญ่เกิน 400KB", true); return; }\n      const r = new FileReader();\n      r.onload = () => {\n        store.set("sndc_" + k, r.result);\n        if (store.get("sndc_" + k) !== r.result) { toast("เบราว์เซอร์เก็บไฟล์นี้ไม่ได้ (พื้นที่ไม่พอ)", true); return; }\n        c.sound = "custom"; save(); toast("ตั้งเสียงแล้ว"); pageNotifications(view); playSound(k, { force: true });\n      };\n      r.readAsDataURL(f);\n    };\n  });\n  $("#readAll").onclick = guard(async () => {\n    await api("/notifications/read", { method: "POST", body: { ids: d.items.filter((n) => !n.is_read).map((n) => n.id) } });\n    pollNotifications(); pageNotifications(view);\n  });\n}\n\n\nconst THEMES = [\n  { name: "ม่วง-ทอง", from: "#6A2C9E", to: "#12011F", gold: "#FFD76A", cream: "#FFF1C9" },\n  { name: "น้ำเงิน", from: "#1E5AA8", to: "#06142E", gold: "#7DD3FC", cream: "#E0F2FE" },\n  { name: "แดง-ทอง", from: "#B91C1C", to: "#2A0505", gold: "#FFD76A", cream: "#FFE9D6" },\n  { name: "เขียว", from: "#15803D", to: "#042112", gold: "#BEF264", cream: "#ECFCCB" },\n  { name: "ดำ-ทอง", from: "#3F3F46", to: "#09090B", gold: "#FACC15", cream: "#FEF9C3" },\n];\n\nasync function pageSettings(view) {\n  const s = await api("/settings");\n  const keyTitle = {\n    not_member: "ยังไม่เป็นสมาชิก", suspended: "บัญชีถูกระงับ", round_open: "เปิดรอบ", round_close: "ปิดรอบ", round_exists: "มีรอบค้างอยู่",\n    no_open_round: "ยังไม่เปิดรับเดิมพัน", bet_ok: "รับเดิมพันสำเร็จ", bet_below_min: "ต่ำกว่าขั้นต่ำ", bet_over_max: "เกินสูงสุดต่อการแทง",\n    bet_opposite: "แทงเสือ+มังกรพร้อมกัน", no_credit: "เครดิตไม่พอ", cancel_ok: "ยกเลิกเดิมพันสำเร็จ", cancel_none: "ไม่มีเดิมพันให้ยกเลิก",\n    cancel_closed: "ยกเลิกไม่ได้ (ปิดรอบแล้ว)", credit_added: "เติมเครดิต", credit_deducted: "หักเครดิต", withdraw_started: "กำลังดำเนินการถอน",\n    withdraw_busy: "ถอนซ้ำขณะมีรายการค้าง", withdraw_below_min: "ถอนต่ำกว่าขั้นต่ำ", profile: "ดูข้อมูลตัวเอง (ช)", register_help: "วิธีสมัคร",\n    register_ok: "สมัครสำเร็จ", register_exists: "สมัครแล้ว", register_bad: "รูปแบบสมัครไม่ถูกต้อง", link_ok: "ผูกไลน์สำเร็จ",\n    link_bad: "รหัสผูกไม่ถูกต้อง", link_in_use: "ไลน์นี้ผูกกับคนอื่นแล้ว", follow: "ข้อความต้อนรับ (เพิ่มเพื่อน)",\n  };\n  view.innerHTML = `\n    <form id="f" class="grid">\n      <div class="card">\n        <h3>อัตราจ่ายกลาง (กำไรเท่าตัว ไม่รวมทุน)</h3>\n        <div class="form-grid">\n          ${["tiger", "dragon", "pair", "tie"].map((k) => `<label>${TYPE_TH[k]}<input name="rate_${k}" type="number" step="any" min="0" value="${s.rates[k]}" required></label>`).join("")}\n        </div>\n        <p class="hint">เช่น เสือ 1 = แทง 100 ชนะได้กำไร 100 (ได้คืนรวม 200) · อัตราจะถูกล็อกไว้กับรอบตอนพิมพ์ O เปิดรอบ</p>\n      </div>\n      <div class="card">\n        <h3>ขั้นต่ำ / สูงสุด</h3>\n        <div class="form-grid">\n          <label>เดิมพันขั้นต่ำต่อครั้ง<input name="min_bet" type="number" step="any" min="0" value="${s.limits.min_bet}" required></label>\n          <label>เดิมพันสูงสุดต่อประเภทต่อรอบ (0 = ไม่จำกัด)<input name="max_bet" type="number" step="any" min="0" value="${s.limits.max_bet}" required></label>\n          <label>ถอนขั้นต่ำ<input name="min_withdraw" type="number" step="any" min="0.01" value="${s.limits.min_withdraw}" required></label>\n        </div>\n        <p class="hint">ต่ำกว่าขั้นต่ำ = ไม่รับเดิมพัน · สูงสุด 500: แทง ส/500 แล้ว ส/50 ซ้ำไม่ได้ (นับยอดรวมของแต่ละประเภทในรอบ)</p>\n      </div>\n      <div class="card">\n        <h3>🏦 บัญชีสำหรับฝาก (สมาชิกพิมพ์ <b>บช</b> ในกลุ่มเพื่อดู)</h3>\n        <div class="form-grid">\n          <label>ธนาคาร<input name="dep_bank" value="${esc(s.deposit.bank)}" placeholder="กสิกรไทย"></label>\n          <label>ชื่อบัญชี<input name="dep_name" value="${esc(s.deposit.name)}"></label>\n          <label>เลขบัญชี<input name="dep_number" value="${esc(s.deposit.number)}" inputmode="numeric"></label>\n        </div>\n        <p class="hint">การ์ดจะมีปุ่ม "คัดลอกเลขบัญชี" · ถ้ายังไม่กรอกเลขบัญชี บอทจะตอบว่ายังไม่ได้ตั้งค่า</p>\n      </div>\n      <div class="card">\n        <h3>🖼️ รูปหัวการ์ดเปิด/ปิดรอบ</h3>\n        <div class="form-grid">\n          ${s.image_keys.map(([k, t]) => `<div class="imgbox" data-k="${k}"><b>${esc(t)}</b>\n            ${s.images[k] ? `<img src="/img/${k}.${s.images[k].mime === "image/png" ? "png" : "jpg"}?v=${s.images[k].v}" alt="">` : \'<div class="muted">ยังไม่มีรูป (ใช้การ์ดสีธรรมดา)</div>\'}\n            <div class="row"><button type="button" class="btn small" data-up="${k}">อัปโหลดรูป</button>${s.images[k] ? `<button type="button" class="btn small" data-del="${k}">ลบรูป</button>` : ""}<input type="file" accept="image/jpeg,image/png,image/webp" class="hidden" data-file="${k}"></div></div>`).join("")}\n        </div>\n        <p class="hint">เลือกรูปได้เลย ระบบย่อให้พอดี (กว้างสูงสุด 1040px) และเก็บไว้ให้ LINE ดึงไปแสดง · อัปโหลด/ลบมีผลทันที ไม่ต้องกดบันทึก</p>\n      </div>\n      <div class="card">\n        <h3>🎨 โทนสีการ์ด Flex</h3>\n        <div class="row" id="presets">\n          ${THEMES.map((t, i) => `<button type="button" class="btn small" data-preset="${i}" style="background:linear-gradient(180deg,${t.from},${t.to});color:${t.gold};border:0">${t.name}</button>`).join("")}\n        </div>\n        <div class="form-grid">\n          <label>สีหัว/พื้นบน<input type="color" name="th_from" value="${s.theme.from}"></label>\n          <label>สีพื้นล่าง<input type="color" name="th_to" value="${s.theme.to}"></label>\n          <label>สีหัวข้อ/ตัวเน้น<input type="color" name="th_gold" value="${s.theme.gold}"></label>\n          <label>สีตัวอักษรรอง<input type="color" name="th_cream" value="${s.theme.cream}"></label>\n        </div>\n        <div id="themePrev" class="theme-prev"><b>[001] ตัวอย่าง</b><br><span>💰เครดิต: 1,000</span></div>\n        <p class="hint">ใช้กับการ์ดสไตล์ม่วง-ทอง (ข้อมูลสมาชิก, การ์ดแทง, บัญชีฝาก, หัวการ์ดสรุปผล) · กดบันทึกเพื่อใช้งาน</p>\n      </div>\n      <div class="card">\n        <h3>🧩 ปรับแต่งการ์ดรายใบ</h3>\n        <p class="hint">ตั้งสีหัวการ์ด สีตัวอักษรหัว สีพื้น สีตัวอักษร และขนาดตัวอักษรของแต่ละการ์ด (สีเขียว/แดง = ยอดได้/เสีย) · กด "ค่าเริ่มต้น" เพื่อคืนค่า · ค่าเริ่มต้นเปลี่ยนตามโทนสีด้านบน</p>\n        <div class="stylegrid">\n          <div class="sg-head"><span>การ์ด</span><span>สีหัว</span><span>ตัวอักษรหัว</span><span>สีพื้น</span><span>ตัวอักษร</span><span>+ ได้</span><span>- เสีย</span><span>ขนาด</span><span></span></div>\n          ${s.style_keys.map(([k, t]) => { const v = { ...s.style_defaults, ...(s.styles[k] || {}) }; return `<div class="sg-row" data-sk="${k}">\n            <b>${esc(t)}</b>\n            <input type="color" data-f="headBg" value="${v.headBg}"><input type="color" data-f="headText" value="${v.headText}">\n            <input type="color" data-f="bodyBg" value="${v.bodyBg}"><input type="color" data-f="text" value="${v.text}">\n            <input type="color" data-f="pos" value="${v.pos}"><input type="color" data-f="neg" value="${v.neg}">\n            <select data-f="size">${["xs", "sm", "md", "lg"].map((z) => `<option value="${z}" ${v.size === z ? "selected" : ""}>${{ xs: "เล็กมาก", sm: "เล็ก", md: "กลาง", lg: "ใหญ่" }[z]}</option>`).join("")}</select>\n            <button type="button" class="btn small" data-sreset="${k}">ค่าเริ่มต้น</button></div>`; }).join("")}\n        </div>\n      </div>\n      <div class="card">\n        <h3>รูปแบบการตอบ (Flex Message)</h3>\n        <label class="check"><input type="checkbox" name="flex_enabled" ${s.flex.enabled ? "checked" : ""}> ตอบเป็นการ์ด Flex (ปิด = บอทตอบเป็นข้อความธรรมดาทั้งหมด)</label>\n        <div class="form-grid">\n          ${s.flex_keys.map(([k, t]) => `<label class="check"><input type="checkbox" name="flex_${k}" ${s.flex.off.includes(k) ? "" : "checked"}> ${esc(t)}</label>`).join("")}\n        </div>\n        <p class="hint">เลือกได้ทีละรายการ · เมื่อรายการนั้นเป็นการ์ด ข้อความด้านล่างจะใช้เป็น "ข้อความสำรอง" (แสดงในแจ้งเตือนมือถือ) · หน้าตาการ์ดแก้ที่โค้ด src/flex.js</p>\n      </div>\n      <div class="card">\n        <h3>ข้อความตอบของบอท</h3>\n        <p class="hint" style="margin-bottom:12px">ใช้ {ตัวแปร} แทนค่าจริง เว้นให้เหมือนค่าเริ่มต้นถ้าไม่ต้องการแก้</p>\n        ${Object.keys(s.message_defaults).map((k) => `\n          <label>${esc(keyTitle[k] || k)} <span class="muted">${esc(s.message_hints[k] || "")}</span>\n            <textarea name="msg_${k}">${esc(s.messages[k])}</textarea></label>\n          <button type="button" class="btn small" data-reset="${k}" style="margin:-4px 0 10px">คืนค่าเริ่มต้น</button>`).join("")}\n      </div>\n      <div class="card">\n        <h3>เติมเครดิตอัตโนมัติ (Slip2Go)</h3>\n        <p class="muted" style="margin:0">เตรียมโครงฐานข้อมูลไว้แล้ว <b>ยังปิดอยู่และยังไม่เชื่อม</b> — ตอนพร้อมค่อยเปิดใช้</p>\n      </div>\n      <div><button class="btn primary">บันทึกการตั้งค่า</button></div>\n    </form>`;\n  view.querySelectorAll("button[data-reset]").forEach((b) => (b.onclick = () => { $(`[name=msg_${b.dataset.reset}]`).value = s.message_defaults[b.dataset.reset]; }));\n  // อัปโหลด/ลบรูปหัวการ์ด (ย่อรูปในเบราว์เซอร์ก่อนส่ง)\n  const resize = (file) => new Promise((res, rej) => {\n    const url = URL.createObjectURL(file), img = new Image();\n    img.onload = () => {\n      const k = Math.min(1, 1040 / img.width), w = Math.round(img.width * k), h = Math.round(img.height * k);\n      const cv = document.createElement("canvas"); cv.width = w; cv.height = h;\n      const g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);\n      URL.revokeObjectURL(url);\n      res({ data: cv.toDataURL("image/jpeg", 0.85), w, h });\n    };\n    img.onerror = () => rej(new Error("เปิดไฟล์รูปไม่ได้"));\n    img.src = url;\n  });\n  view.querySelectorAll("[data-up]").forEach((b) => (b.onclick = () => view.querySelector(`[data-file="${b.dataset.up}"]`).click()));\n  view.querySelectorAll("[data-file]").forEach((i) => (i.onchange = guard(async () => {\n    if (!i.files[0]) return;\n    const r = await resize(i.files[0]);\n    await api(`/image/${i.dataset.file}`, { method: "POST", body: r });\n    toast("อัปโหลดรูปแล้ว"); pageSettings(view);\n  })));\n  view.querySelectorAll("[data-del]").forEach((b) => (b.onclick = guard(async () => {\n    await api(`/image/${b.dataset.del}`, { method: "DELETE" }); toast("ลบรูปแล้ว"); pageSettings(view);\n  })));\n  const thIn = (k) => view.querySelector(`[name="th_${k}"]`);\n  const paintTheme = () => {\n    const p = $("#themePrev");\n    p.style.background = `linear-gradient(180deg,${thIn("from").value},${thIn("to").value})`;\n    p.style.color = thIn("cream").value;\n    p.querySelector("b").style.color = thIn("gold").value;\n  };\n  ["from", "to", "gold", "cream"].forEach((k) => (thIn(k).oninput = paintTheme));\n  view.querySelectorAll("[data-preset]").forEach((b) => (b.onclick = () => {\n    const t = THEMES[b.dataset.preset];\n    ["from", "to", "gold", "cream"].forEach((k) => (thIn(k).value = t[k]));\n    paintTheme();\n  }));\n  paintTheme();\n  view.querySelectorAll("[data-sreset]").forEach((b) => (b.onclick = () => {\n    view.querySelectorAll(`.sg-row[data-sk="${b.dataset.sreset}"] [data-f]`).forEach((i) => (i.value = s.style_defaults[i.dataset.f]));\n  }));\n  $("#f").onsubmit = guard(async (e) => {\n    e.preventDefault();\n    const f = new FormData(e.target);\n    const messages = {};\n    for (const k of Object.keys(s.message_defaults)) messages[k] = f.get(`msg_${k}`);\n    await api("/settings", { method: "PUT", body: {\n      rates: Object.fromEntries(["tiger", "dragon", "pair", "tie"].map((k) => [k, Number(f.get(`rate_${k}`))])),\n      limits: { min_bet: Number(f.get("min_bet")), max_bet: Number(f.get("max_bet")), min_withdraw: Number(f.get("min_withdraw")) },\n      messages,\n      deposit: { bank: f.get("dep_bank"), name: f.get("dep_name"), number: f.get("dep_number") },\n      styles: Object.fromEntries([...view.querySelectorAll(".sg-row")].map((row) => {\n        const o = {};\n        row.querySelectorAll("[data-f]").forEach((i) => { if (i.value !== s.style_defaults[i.dataset.f]) o[i.dataset.f] = i.value; });\n        return [row.dataset.sk, o];\n      })),\n      theme: { from: f.get("th_from"), to: f.get("th_to"), gold: f.get("th_gold"), cream: f.get("th_cream") },\n      flex: { enabled: f.get("flex_enabled") === "on", off: s.flex_keys.map(([k]) => k).filter((k) => f.get(`flex_${k}`) !== "on") },\n    } });\n    toast("บันทึกการตั้งค่าแล้ว (ข้อความบอทมีผลภายใน ~10 วินาที)");\n  });\n}\n\n// ---------- เสียงแจ้งเตือน (ตั้งไว้เฉพาะเบราว์เซอร์/เครื่องนี้) ----------\nconst SOUND_KINDS = [["withdraw", "มีรายการถอนใหม่"], ["member", "สมาชิกใหม่สมัคร"], ["group", "บอทเข้ากลุ่มใหม่"], ["other", "แจ้งเตือนอื่น ๆ"]];\nconst PRESETS = { ding: "ติ๊ง", chime: "ระฆังคู่", bell: "กระดิ่ง", coin: "เหรียญ", alert: "เตือน 3 จังหวะ", siren: "ไซเรน", knock: "เคาะ", none: "ไม่มีเสียง" };\nconst SND_DEFAULT = {\n  master: true,\n  kinds: {\n    withdraw: { on: true, sound: "alert", vol: 0.8 }, member: { on: true, sound: "chime", vol: 0.7 },\n    group: { on: true, sound: "ding", vol: 0.7 }, other: { on: true, sound: "ding", vol: 0.6 },\n  },\n};\nfunction sndCfg() {\n  try {\n    const c = JSON.parse(store.get("snd") || "null");\n    if (c && c.kinds) return { master: c.master !== false, kinds: { ...SND_DEFAULT.kinds, ...c.kinds } };\n  } catch { /* ใช้ค่าเริ่มต้น */ }\n  return structuredClone(SND_DEFAULT);\n}\nconst saveSnd = (c) => store.set("snd", JSON.stringify(c));\n\nlet actx = null;\nfunction audioCtx() {\n  if (!actx) { const C = window.AudioContext || window.webkitAudioContext; if (C) actx = new C(); }\n  return actx;\n}\n// เบราว์เซอร์ห้ามเล่นเสียงก่อนผู้ใช้กดอะไรสักครั้ง → ปลดล็อกเมื่อมีการคลิก/กดแป้น\nfor (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, () => { audioCtx()?.resume?.(); updateSoundHint(); }, { passive: true });\n\nfunction tone(a, vol, { f, f2, t = 0, d = 0.25, type = "sine", g = 0.3 }) {\n  const o = a.createOscillator(), gn = a.createGain();\n  const s0 = a.currentTime + t;\n  o.type = type;\n  o.frequency.setValueAtTime(f, s0);\n  if (f2) o.frequency.linearRampToValueAtTime(f2, s0 + d);\n  gn.gain.setValueAtTime(0.0001, s0);\n  gn.gain.exponentialRampToValueAtTime(Math.max(0.0001, g * vol), s0 + 0.02);\n  gn.gain.exponentialRampToValueAtTime(0.0001, s0 + d);\n  o.connect(gn); gn.connect(a.destination);\n  o.start(s0); o.stop(s0 + d + 0.05);\n}\nconst PLAY = {\n  ding: (a, v) => tone(a, v, { f: 880, d: 0.35 }),\n  chime: (a, v) => { tone(a, v, { f: 659, d: 0.3 }); tone(a, v, { f: 988, t: 0.18, d: 0.5 }); },\n  bell: (a, v) => [523, 1047, 1568].forEach((f, i) => tone(a, v, { f, d: 1.4, g: 0.22 / (i + 1) })),\n  coin: (a, v) => { tone(a, v, { f: 988, d: 0.1, type: "square", g: 0.12 }); tone(a, v, { f: 1319, t: 0.09, d: 0.4, type: "square", g: 0.12 }); },\n  alert: (a, v) => { for (let i = 0; i < 3; i++) tone(a, v, { f: i % 2 ? 660 : 880, t: i * 0.22, d: 0.2, type: "triangle", g: 0.35 }); },\n  siren: (a, v) => { for (let i = 0; i < 2; i++) tone(a, v, { f: 600, f2: 900, t: i * 0.5, d: 0.48, type: "sawtooth", g: 0.12 }); },\n  knock: (a, v) => { tone(a, v, { f: 180, d: 0.12, g: 0.6 }); tone(a, v, { f: 180, t: 0.2, d: 0.12, g: 0.6 }); },\n};\n\nfunction playSound(kind, { force = false } = {}) {\n  const c = sndCfg();\n  const k = c.kinds[kind] || c.kinds.other;\n  if (!force && (!c.master || !k.on)) return;\n  if (k.sound === "none") return;\n  const vol = Math.min(1, Math.max(0, Number(k.vol) || 0));\n  try {\n    if (k.sound === "custom") {\n      const url = store.get(`sndc_${kind}`);\n      if (url) { const au = new Audio(url); au.volume = vol; au.play().catch(updateSoundHint); return; }\n    }\n    const a = audioCtx();\n    if (!a) return;\n    if (a.state !== "running") { a.resume?.(); updateSoundHint(); }\n    (PLAY[k.sound] || PLAY.ding)(a, vol);\n  } catch (e) { console.warn("sound", e); }\n}\n\nfunction updateSoundHint() {\n  const el = $("#soundHint");\n  if (!el) return;\n  const need = sndCfg().master && (!actx || actx.state !== "running");\n  el.classList.toggle("hidden", !need);\n  const m = $("#mute");\n  if (m) { m.textContent = sndCfg().master ? "🔊" : "🔇"; m.title = sndCfg().master ? "ปิดเสียงแจ้งเตือน" : "เปิดเสียงแจ้งเตือน"; }\n}\n\n// ---------- notifications ----------\nlet seenNotif = new Set();\nlet firstPoll = true;\nconst guardQuiet = async (fn) => { try { await fn(); } catch { /* ignore */ } };\nconst NOTIF_PAGE = { withdraw: "#/withdrawals", group: "#/groups", member: "#/members" };\n\nasync function pollNotifications() {\n  await guardQuiet(async () => {\n    const d = await api("/notifications");\n    const unread = d.items.filter((n) => !n.is_read);\n    $("#bellCount").textContent = d.unread;\n    $("#bellCount").classList.toggle("hidden", !d.unread);\n    if (!firstPoll) {\n      const fresh = unread.filter((n) => !seenNotif.has(n.id));\n      fresh.slice(0, 3).forEach((n) => toast(`🔔 ${n.title}${n.body ? " — " + n.body : ""}`));\n      // เสียงแยกตามประเภท: ประเภทละ 1 ครั้งต่อรอบ\n      [...new Set(fresh.map((n) => (SOUND_KINDS.some(([k]) => k === n.kind) ? n.kind : "other")))].forEach((k, i) => setTimeout(() => playSound(k), i * 900));\n    }\n    unread.forEach((n) => seenNotif.add(n.id));\n    firstPoll = false;\n    const w = d.items.filter((n) => n.kind === "withdraw" && !n.is_read).length;\n    const link = $(\'#nav a[data-p="withdrawals"]\');\n    if (link) link.querySelector(".badge")?.remove();\n    if (link && w) link.insertAdjacentHTML("beforeend", `<span class="badge">${w}</span>`);\n    window._notifItems = d.items;\n    updateSoundHint();\n  });\n}\n\nfunction showNotifPanel() {\n  const p = $("#notifPanel");\n  if (!p.classList.contains("hidden")) return p.classList.add("hidden");\n  const items = window._notifItems || [];\n  p.innerHTML = `<div class="head">แจ้งเตือน<button class="btn small" id="readAll">อ่านทั้งหมด</button></div>` +\n    (items.length ? items.map((n) => `<div class="item ${n.is_read ? "" : "unread"}" data-id="${n.id}" data-kind="${n.kind}"><b>${esc(n.title)}</b><div class="muted">${esc(n.body || "")} · ${dt(n.created_at)}</div></div>`).join("") : `<div class="empty">ไม่มีแจ้งเตือน</div>`);\n  p.classList.remove("hidden");\n  $("#readAll", p).onclick = guard(async () => { await api("/notifications/read", { method: "POST", body: {} }); p.classList.add("hidden"); pollNotifications(); });\n  p.querySelectorAll(".item").forEach((el) => (el.onclick = guard(async () => {\n    await api("/notifications/read", { method: "POST", body: { ids: [Number(el.dataset.id)] } });\n    p.classList.add("hidden");\n    location.hash = NOTIF_PAGE[el.dataset.kind] || "#/dashboard";\n    pollNotifications();\n  })));\n}\n\n// ---------- router ----------\nconst ROUTES = { dashboard: pageDashboard, members: pageMembers, withdrawals: pageWithdrawals, rounds: pageRounds, groups: pageGroups, transactions: pageTransactions, commands: pageCommands, notifications: pageNotifications, settings: pageSettings };\n\nasync function route() {\n  if (!auth.access) return;\n  stopTimers();\n  const id = (location.hash.replace(/^#\\//, "") || "dashboard").split("?")[0];\n  const page = PAGES.find((p) => p.id === id) || PAGES[0];\n  $("#title").textContent = page.t;\n  document.title = `${page.t} · เสือมังกร`;\n  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.p === page.id));\n  $("#notifPanel").classList.add("hidden");\n  const view = $("#view");\n  view.innerHTML = `<div class="empty">กำลังโหลด…</div>`;\n  try {\n    await ROUTES[page.id](view);\n  } catch (e) {\n    view.innerHTML = `<div class="card"><p class="error">${esc(e.message)}</p></div>`;\n  }\n}\n\nfunction enterApp() {\n  $("#login").classList.add("hidden");\n  $("#app").classList.remove("hidden");\n  $("#who").textContent = auth.email || "";\n  $("#nav").innerHTML = PAGES.map((p) => `<a href="#/${p.id}" data-p="${p.id}"><span>${p.icon}</span>${p.t}</a>`).join("");\n  firstPoll = true;\n  seenNotif = new Set();\n  pollNotifications();\n  window._notifTimer && clearInterval(window._notifTimer);\n  window._notifTimer = setInterval(pollNotifications, 8000);\n  route();\n}\n\n$("#loginForm").onsubmit = async (e) => {\n  e.preventDefault();\n  $("#loginError").textContent = "";\n  const f = new FormData(e.target);\n  try {\n    const res = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: f.get("email"), password: f.get("password") }) });\n    const d = await res.json();\n    if (!res.ok) throw new Error(d.error || "เข้าสู่ระบบไม่สำเร็จ");\n    saveAuth({ access: d.access_token, refresh: d.refresh_token, email: d.email });\n    e.target.reset();\n    enterApp();\n  } catch (err) {\n    $("#loginError").textContent = err.message;\n  }\n};\n$("#logout").onclick = logout;\n$("#bell").onclick = showNotifPanel;\n$("#mute").onclick = () => { const c = sndCfg(); c.master = !c.master; saveSnd(c); updateSoundHint(); if (c.master) playSound("ding", { force: true }); };\nwindow.addEventListener("hashchange", route);\n\nif (auth.access) enterApp();\nelse $("#login").classList.remove("hidden");\n' } };

// src/index.flat.js
var index_flat_default = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/webhook" && request.method === "POST") return handleWebhook(request, env, ctx);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, ctx);
    if (url.pathname.startsWith("/img/") && request.method === "GET") return serveImage(request, env);
    if (url.pathname === "/health") return new Response("ok");
    const page = (request.method === "GET" || request.method === "HEAD") && WEB[url.pathname];
    if (page) {
      return new Response(request.method === "HEAD" ? null : page.body, {
        headers: { "content-type": page.type, "cache-control": "no-cache", "x-robots-tag": "noindex, nofollow" }
      });
    }
    return new Response("Not found", { status: 404 });
  }
};
export {
  index_flat_default as default
};
