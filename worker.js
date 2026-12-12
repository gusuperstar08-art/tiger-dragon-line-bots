// src/line.js
async function verifySignature(bodyText, signature, secret) {
  if (!signature || !secret) return false;
  const enc2 = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc2.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc2.encode(bodyText)));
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
async function broadcastAll(env, messages) {
  const list = (Array.isArray(messages) ? messages : [messages]).slice(0, 5).map(toMessage);
  return call(env, "/v2/bot/message/broadcast", { messages: list });
}
async function lineApi(env, method, url, body, headers = {}) {
  const isBin = body instanceof Uint8Array;
  const res = await fetch(url.startsWith("http") ? url : `https://api.line.me${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}`,
      ...body !== void 0 && !isBin ? { "Content-Type": "application/json" } : {},
      ...headers
    },
    body: body === void 0 ? void 0 : isBin ? body : JSON.stringify(body)
  });
  const text = await res.text();
  let json3 = null;
  try {
    json3 = text ? JSON.parse(text) : null;
  } catch {
  }
  return { ok: res.ok, status: res.status, json: json3, text };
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
  { id: "oa_me", cmd: "me", syntax: "plain", role: "oa", label: "ดูข้อมูลตัวเอง", desc: "ดูรหัสสมาชิกและเครดิต (อ่านอย่างเดียว)", defaults: ["ช"] },
  { id: "oa_bank", cmd: "bank", syntax: "plain", role: "oa", label: "ดูบัญชีฝากเงิน", desc: "แสดงเลขบัญชีสำหรับโอนฝาก", defaults: ["บช"] },
  { id: "oa_register", cmd: "register", syntax: "plain", role: "oa", label: "วิธีสมัครสมาชิก", desc: "แสดงวิธีสมัคร (ชื่อ:/บัญชี:/ธนาคาร:)", defaults: ["สมัคร"] },
  { id: "oa_help", cmd: "help", syntax: "plain", role: "oa", label: "ดูคำสั่งทั้งหมด", desc: "แสดงรายการคำสั่งที่ใช้ได้ในแชทนี้", defaults: ["/help"] },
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
  { id: "board", cmd: "board", syntax: "plain", role: "admin", label: "กระดานผลย้อนหลัง", desc: "แสดงผลย้อนหลังเป็นกระดาน 60 ผล (แสดงอัตโนมัติหลังสรุปผลด้วย)", defaults: ["S"] },
  { id: "clear_round", cmd: "clear_round", syntax: "plain", role: "admin", label: "เริ่มนับรอบใหม่ (Clear Round)", desc: "ล้างเลขรอบ ให้รอบถัดไปเริ่มที่ #1 และเริ่มกระดานใหม่ (ทำได้เมื่อไม่มีรอบค้าง)", defaults: ["Cr"] },
  { id: "podium", cmd: "podium", syntax: "plain", role: "admin", label: "จัดอันดับผู้ชนะ", desc: "แสดงอันดับ 6 คนที่ได้กำไรสูงสุดวันนี้ (หลัง 00:00 เวลาไทยเริ่มนับใหม่)", defaults: ["T"] },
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
var MEMBER_COMMANDS = /* @__PURE__ */ new Set(["bet", "cancel", "me", "withdraw", "help", "bank"]);
var ADMIN_COMMANDS = /* @__PURE__ */ new Set([
  "credit",
  "open",
  "close",
  "list",
  "settle",
  "clear",
  "revert",
  "clear_round",
  "podium",
  "result",
  "wd_list",
  "wd_confirm",
  "wd_cancel",
  "board"
]);
var DEF_BY_ID = Object.fromEntries(COMMAND_DEFS.map((d) => [d.id, d]));
var lc = (s) => s.toLowerCase();
var memo = /* @__PURE__ */ new Map();
function compileCommands(overrides = {}) {
  const key = JSON.stringify(overrides || {});
  if (memo.has(key)) return memo.get(key);
  const byId = {};
  const maps = { plain: /* @__PURE__ */ new Map(), amount: /* @__PURE__ */ new Map(), id: /* @__PURE__ */ new Map(), oa: /* @__PURE__ */ new Map() };
  for (const d of COMMAND_DEFS) {
    const aliases = (overrides?.[d.id] && overrides[d.id].length ? overrides[d.id] : d.defaults).map(normalize);
    byId[d.id] = aliases;
    for (const a of aliases) (d.role === "oa" ? maps.oa : maps[d.syntax]).set(lc(a), d);
  }
  const compiled = { ...maps, byId };
  if (memo.size > 20) memo.clear();
  memo.set(key, compiled);
  return compiled;
}
function parseOaCommand(raw, compiled = compileCommands({})) {
  const d = compiled.oa.get(lc(normalize(raw)));
  return d ? { cmd: d.cmd } : null;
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
  const seen = { plain: /* @__PURE__ */ new Map(), amount: /* @__PURE__ */ new Map(), id: /* @__PURE__ */ new Map(), oa: /* @__PURE__ */ new Map() };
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
      const scope = d.role === "oa" ? "oa" : d.syntax;
      const prev = seen[scope].get(k);
      if (prev && prev !== d.id) {
        return { ok: false, error: `"${a}" ซ้ำกันระหว่าง "${DEF_BY_ID[prev].label}" กับ "${d.label}"` };
      }
      seen[scope].set(k, d.id);
    }
    finalAliases[d.id] = list;
    const isDefault = list.length === d.defaults.length && list.every((a, i) => a === d.defaults[i]);
    if (!isDefault) out[d.id] = list;
  }
  return { ok: true, overrides: out };
}
var ROLE_TITLE = { oa: "แชทส่วนตัว (LINE OA)", member: "สมาชิก", admin: "แอดมิน (กลุ่มเดิมพัน)", admin_group: "แอดมิน (กลุ่มแอดมิน)" };
function exampleOf(d, aliases) {
  const a = aliases[0];
  return d.syntax === "amount" ? `${a}/100` : d.syntax === "id" ? `${a} 12` : a;
}
function helpText(compiled, { isAdmin, where }) {
  const roles = where === "oa" ? ["oa"] : where === "admin" ? ["member", "admin_group"] : isAdmin ? ["member", "admin"] : ["member"];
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
  revert_active: "ตอนนี้มีรอบที่ #{active} ยังไม่สรุป\nกรุณาสรุปรอบนั้นก่อน จึงจะย้อนรอบที่ #{round} ได้",
  bank_missing: "ยังไม่ได้ตั้งค่าบัญชีสำหรับฝาก กรุณาติดต่อแอดมิน",
  member_not_found: "ไม่พบสมาชิก ID: {id}",
  deduct_no_credit: "หักไม่ได้ เครดิตคงเหลือมีแค่ {credit} 💰",
  no_open_to_close: "ไม่มีรอบที่เปิดรับเดิมพันอยู่",
  no_current_round: "ไม่มีรอบปัจจุบัน",
  list_empty: "รายการเดิมพันรอบที่ #{round}\nยังไม่มีรายการ",
  settle_still_open: "ยังไม่ปิดรอบ กรุณาพิมพ์ {close} ก่อน",
  settle_no_round: "ไม่มีรอบที่รอประกาศผล",
  settle_no_closed: "ไม่มีรอบที่ปิดแล้วสำหรับสรุป\nต้องปิดรอบ แล้วใส่ผล แล้วค่อยสรุป",
  settle_no_result: "รอบ #{round} ยังไม่ได้ใส่ผล (มค / สค / เสมอ / ส / ม)",
  result_cleared: "ล้างผลรอบ #{round} แล้ว\nพิมพ์ผลใหม่ได้ (มค / สค / เสมอ / ส / ม)",
  result_clear_none: "ไม่มีผลรอบปัจจุบันให้แก้ (หรือสรุปไปแล้ว)",
  wd_none: "ไม่มีรายการถอนที่รอดำเนินการ",
  wd_confirmed: "✅ ยืนยันถอนสำเร็จ #{id}\n{name} (ID {member_no}) จำนวน {amount} 💰",
  wd_cancelled: "✅ ยกเลิกรายการถอนสำเร็จ #{id}\nคืนเครดิต {amount} 💰 ให้ {name} (ID {member_no})",
  wd_not_found: "ไม่พบรายการถอน #{id}",
  wd_already: "รายการ #{id} ดำเนินการไปแล้ว",
  wd_list_head: "รายการถอนรอดำเนินการ ({count})",
  help_text: "{help}",
  slip_ok: "✅ เติมเครดิตอัตโนมัติสำเร็จ\nจำนวน {amount} 💰\nเครดิตคงเหลือ {credit} 💰",
  slip_dup: "สลิปนี้เคยใช้เติมเครดิตแล้ว",
  slip_not_slip: "ไม่พบสลิปในรูปนี้ กรุณาส่งรูปสลิปโอนเงินที่เห็น QR ชัดเจน",
  slip_wrong_receiver: "บัญชีผู้รับในสลิปไม่ตรงกับบัญชีของเรา กรุณาตรวจสอบ หรือติดต่อแอดมิน",
  slip_amount_range: "ยอดในสลิป {amount} ไม่อยู่ในช่วงที่รับ ({min} - {max}) กรุณาติดต่อแอดมิน",
  slip_fail: "ตรวจสลิปไม่สำเร็จ กรุณาลองใหม่ หรือติดต่อแอดมิน",
  register_link: "ลงทะเบียนง่าย ๆ กรอกฟอร์มที่ลิงก์นี้ 👇\n{link}"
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
var MESSAGE_TITLES = {
  not_member: "ยังไม่ได้เป็นสมาชิก",
  suspended: "บัญชีถูกระงับ",
  round_exists: "มีรอบค้างอยู่",
  no_open_round: "ยังไม่เปิดรับเดิมพัน",
  bet_below_min: "ต่ำกว่าขั้นต่ำ",
  bet_over_max: "เกินวงเงินสูงสุด",
  bet_opposite: "แทงไม่ได้",
  no_credit: "เครดิตไม่พอ",
  cancel_ok: "ยกเลิกเดิมพันแล้ว",
  cancel_none: "ไม่มีเดิมพัน",
  cancel_closed: "ยกเลิกไม่ได้",
  withdraw_busy: "ถอนไม่ได้",
  withdraw_below_min: "ถอนไม่ได้",
  profile: "ข้อมูลสมาชิก",
  register_help: "วิธีสมัครสมาชิก",
  register_ok: "ลงทะเบียนสำเร็จ",
  register_exists: "ลงทะเบียนแล้ว",
  register_bad: "รูปแบบไม่ถูกต้อง",
  register_link: "ลงทะเบียนสมาชิก",
  link_ok: "ผูกบัญชีสำเร็จ",
  link_bad: "ผูกบัญชีไม่สำเร็จ",
  link_in_use: "ผูกบัญชีไม่สำเร็จ",
  follow: "ยินดีต้อนรับ",
  reverting_cancel: "ย้อนสรุปผลไม่ได้",
  reverting_bet: "ย้อนสรุปผลไม่ได้",
  reverting_withdraw: "ถอนไม่ได้ชั่วคราว",
  clear_round_ok: "Clear Round",
  clear_round_active: "Clear Round ไม่ได้",
  board_empty: "กระดานผล",
  revert_no_round: "ย้อนผลไม่ได้",
  revert_not_settled: "ย้อนผลไม่ได้",
  revert_active: "ย้อนผลไม่ได้",
  bank_missing: "บัญชีสำหรับฝาก",
  member_not_found: "ไม่พบสมาชิก",
  deduct_no_credit: "หักเครดิตไม่ได้",
  no_open_to_close: "ปิดรอบไม่ได้",
  no_current_round: "ไม่มีรอบ",
  list_empty: "รายการเดิมพัน",
  settle_still_open: "สรุปผลไม่ได้",
  settle_no_round: "สรุปผลไม่ได้",
  settle_no_closed: "สรุปผลไม่ได้",
  settle_no_result: "สรุปผลไม่ได้",
  result_cleared: "ล้างผลแล้ว",
  result_clear_none: "ล้างผลไม่ได้",
  wd_none: "รายการถอน",
  wd_confirmed: "ยืนยันถอนสำเร็จ",
  wd_cancelled: "ยกเลิกรายการถอน",
  wd_not_found: "ไม่พบรายการถอน",
  wd_already: "ดำเนินการไปแล้ว",
  wd_list_head: "รายการถอน",
  help_text: "คำสั่งที่ใช้ได้",
  slip_ok: "เติมเครดิตสำเร็จ",
  slip_dup: "สลิปซ้ำ",
  slip_not_slip: "ไม่พบสลิป",
  slip_wrong_receiver: "บัญชีผู้รับไม่ตรง",
  slip_amount_range: "ยอดไม่อยู่ในช่วง",
  slip_fail: "ตรวจสลิปไม่สำเร็จ",
  bet_error: "เดิมพันไม่สำเร็จ"
};
var DEDICATED_KEYS = /* @__PURE__ */ new Set(["bet_ok", "round_open", "round_close", "credit_added", "credit_deducted", "withdraw_started", "welcome_back"]);
var ERROR_KEYS = /* @__PURE__ */ new Set([
  "not_member",
  "suspended",
  "round_exists",
  "no_open_round",
  "bet_below_min",
  "bet_over_max",
  "bet_opposite",
  "no_credit",
  "cancel_none",
  "cancel_closed",
  "withdraw_busy",
  "withdraw_below_min",
  "register_bad",
  "link_bad",
  "link_in_use",
  "reverting_cancel",
  "reverting_bet",
  "reverting_withdraw",
  "clear_round_active",
  "revert_no_round",
  "revert_not_settled",
  "revert_active",
  "bank_missing",
  "member_not_found",
  "deduct_no_credit",
  "no_open_to_close",
  "no_current_round",
  "settle_still_open",
  "settle_no_round",
  "settle_no_closed",
  "settle_no_result",
  "result_clear_none",
  "wd_not_found",
  "wd_already",
  "bet_error",
  "slip_dup",
  "slip_not_slip",
  "slip_wrong_receiver",
  "slip_amount_range",
  "slip_fail"
]);
var SAMPLE_VARS = {
  name: "สมชาย ใจดี",
  id: "001",
  member_no: "001",
  credit: "1,000",
  amount: "100",
  min: "20",
  max: "15,000",
  round: "7",
  active: "8",
  type: "เสือ",
  current: "500",
  summary: "เสือ 100",
  status: "ปิดรับ",
  link: "https://…/register",
  help: "O เปิดรอบ\nX ปิดรอบ\n…",
  count: "2",
  close: "X",
  register_help: "…"
};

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
  ["board", "กระดานผลย้อนหลัง (S / หลัง Y)"],
  ["podium", "จัดอันดับผู้ชนะ (T)"]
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
var carousel = (bubbles) => bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles };
var chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
var DEFAULT_THEME = { from: "#6A2C9E", to: "#12011F", gold: "#FFD76A", cream: "#FFF1C9" };
var P = { ...DEFAULT_THEME, white: "#FFFFFF" };
function setTheme(t) {
  const ok = (v) => typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v);
  for (const k of Object.keys(DEFAULT_THEME)) P[k] = ok(t?.[k]) ? t[k] : DEFAULT_THEME[k];
}
var STYLE_KEYS = [
  ["bet_ok", "รับเดิมพันสำเร็จ"],
  ["profile", "ข้อมูลสมาชิก (ช)"],
  ["bank", "บัญชีสำหรับฝาก (บช)"],
  ["result", "สรุปผลก่อนยืนยัน (ใส่ผล)"],
  ["list", "รายการเดิมพัน (A)"],
  ["settle", "สรุปผล (Y)"],
  ["board", "กระดานผลย้อนหลัง (S)"],
  ["podium", "จัดอันดับผู้ชนะ (T)"],
  ["revert", "ย้อนสรุปผล (Cc เลขรอบ)"],
  ["credit", "เติม/หักเครดิต"],
  ["withdraw_started", "กำลังดำเนินการถอน"],
  ["withdraw_notice", "แจ้งถอน (กลุ่มแอดมิน)"],
  ["welcome", "ต้อนรับกลับเข้ากลุ่ม"],
  ["round", "เปิด/ปิดรอบ (กรณีไม่มีรูป)"],
  ["msg", "การ์ดข้อความตอบทั่วไป (ข้อความแจ้ง/ปฏิเสธ)"]
];
var STYLE_COLOR_FIELDS = ["headBg", "headText", "bodyBg", "text", "strong", "pos", "neg"];
var STYLE_FIELDS = [...STYLE_COLOR_FIELDS, "size", "bubble"];
var STYLE_SIZES = ["xs", "sm", "md", "lg"];
var BUBBLE_SIZES = ["kilo", "mega", "giga"];
var DARK_KEYS = /* @__PURE__ */ new Set(["bet_ok", "profile"]);
var STY = {};
function setStyles(o) {
  STY = o && typeof o === "object" ? o : {};
}
function defaultStyle(key) {
  const dark = DARK_KEYS.has(key);
  return {
    headBg: P.from,
    headText: P.gold,
    bodyBg: dark ? P.to : "#FFFFFF",
    text: dark ? P.cream : "#212529",
    strong: dark ? "#FFFFFF" : "#212529",
    size: "sm",
    bubble: "mega",
    pos: "#2F9E44",
    neg: "#E03131"
  };
}
function cleanStyle(o) {
  const out = {};
  for (const k of STYLE_FIELDS) {
    const v = o?.[k];
    const ok = k === "size" ? STYLE_SIZES.includes(v) : k === "bubble" ? BUBBLE_SIZES.includes(v) : typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v);
    if (ok) out[k] = v;
  }
  return out;
}
var S = (key) => ({ ...defaultStyle(key), ...cleanStyle(STY[key]) });
var SIZE_UP = { xs: "sm", sm: "md", md: "lg", lg: "xl" };
var FS = ["xxs", "xs", "sm", "md", "lg", "xl", "xxl", "3xl"];
var fz = (st, base) => FS[Math.min(FS.length - 1, Math.max(0, FS.indexOf(base) + FS.indexOf(st.size) - FS.indexOf("sm")))];
function shell(key, { title, body, footer, hero }) {
  const st = S(key);
  const b = { type: "bubble", size: st.bubble };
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
var bs = (st, text, o = {}) => bt(st, text, { weight: "bold", color: st.strong, ...o });
var rowSep = () => ({ type: "separator", margin: "sm", color: "#D9D9E3" });
var memberRow = (st, left, mid, right) => ({
  type: "box",
  layout: "horizontal",
  spacing: "sm",
  margin: "sm",
  contents: [left, ...mid ? [mid] : [], right]
});
var gradient = (st) => ({ type: "linearGradient", angle: "180deg", startColor: st.headBg, endColor: st.bodyBg });
var pt = (st, text, o = {}) => txt(text, { color: st.text, ...o });
var pkv = (st, k, v, o = {}) => ({
  type: "box",
  layout: "horizontal",
  spacing: "sm",
  contents: [pt(st, k, { size: fz(st, "md"), weight: "bold", color: o.kc || st.headText, flex: 5 }), pt(st, v, { size: fz(st, "md"), weight: "bold", align: "end", flex: 4, color: o.vc || st.strong })]
});
var psep = () => ({ type: "separator", margin: "md", color: "#8E6BB8" });
function memberPanel(key, v) {
  const st = S(key);
  const played = v.played ? `🎯เล่นวันนี้ ${fmt(v.played.rounds)} รอบ | รวม ${fmt(v.played.total)} เครดิต` : null;
  const info = {
    type: "box",
    layout: "vertical",
    spacing: "none",
    flex: 1,
    contents: [
      pt(st, `[${v.id || "-"}] ${v.name || ""}`, { size: fz(st, "lg"), weight: "bold", color: st.strong }),
      pt(st, `💰เครดิต: ${fmt(v.credit)}`, { size: fz(st, "sm"), weight: "bold" }),
      ...played ? [pt(st, played, { size: fz(st, "xs"), weight: "bold" })] : []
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
      borderColor: st.headText,
      contents: [{ type: "image", url: v.pic, size: "full", aspectMode: "cover", aspectRatio: "1:1" }]
    },
    info
  ] } : info;
  const body = [head];
  if (v.bets?.length) {
    body.push(
      { type: "box", layout: "vertical", margin: "lg", paddingAll: "md", cornerRadius: "md", backgroundColor: "#00000033", spacing: "sm", contents: [
        pt(st, `[ ข้อมูลเดิมพันรอบที่ #${v.round} ]`, { size: fz(st, "md"), weight: "bold", align: "center", color: st.headText }),
        psep(),
        ...v.bets.map((b) => pkv(st, `เดิมพัน : ${TYPE_TH[b.type]} ${TYPE_EMOJI[b.type] || ""}`, `${fmt(b.amount)} ฿.`)),
        psep(),
        pkv(st, "ยอดเดิมพันรวม", `${fmt(v.bets.reduce((s, b) => s + Number(b.amount), 0))} ฿.`, { kc: st.strong })
      ] }
    );
  }
  return { type: "bubble", size: st.bubble, body: { type: "box", layout: "vertical", background: gradient(st), backgroundColor: st.bodyBg, paddingAll: "md", contents: body } };
}
var TYPE_EMOJI = { tiger: "🐯", dragon: "🐲", pair: "🃏", tie: "⚖️" };
function betCard(v) {
  return memberPanel("bet_ok", { id: v.id, name: v.name, credit: v.credit, played: v.played, round: v.round, bets: v.bets });
}
function roundCard(open, round, img) {
  const label = open ? `🟢 เปิดรอบที่ #${round}` : `🔴 ปิดรอบที่ #${round}`;
  if (img?.url && /^https:\/\//.test(img.url)) {
    const ratio = img.w && img.h && img.h <= img.w * 3 ? `${img.w}:${img.h}` : "20:13";
    const rs = S("round");
    return {
      type: "bubble",
      size: rs.bubble,
      hero: { type: "image", url: img.url, size: "full", aspectRatio: ratio, aspectMode: "cover" },
      body: { type: "box", layout: "vertical", paddingAll: "md", backgroundColor: rs.bodyBg, contents: [txt(label, { size: fz(rs, "xl"), weight: "bold", align: "center", color: rs.strong })] }
    };
  }
  const { b, st } = shell("round", { title: label, body: [] });
  b.body.contents = [bt(st, open ? "สมาชิกวางเดิมพันได้" : "ไม่รับเดิมพันเพิ่ม", { align: "center" })];
  return b;
}
function bankCard(v) {
  const st = S("bank");
  const k = (l, val) => ({ type: "box", layout: "horizontal", contents: [bt(st, l, { size: fz(st, "sm"), flex: 3, color: C.mute }), bs(st, val, { size: fz(st, "md"), flex: 5, align: "end" })] });
  return {
    type: "bubble",
    size: st.bubble,
    header: {
      type: "box",
      layout: "vertical",
      background: gradient({ headBg: st.headBg, bodyBg: st.headBg }),
      backgroundColor: st.headBg,
      paddingAll: "md",
      contents: [txt("🏦 บัญชีสำหรับฝาก", { size: fz(st, "lg"), weight: "bold", color: st.headText, align: "center" })]
    },
    body: { type: "box", layout: "vertical", spacing: "md", paddingAll: "lg", backgroundColor: st.bodyBg, contents: [
      k("ธนาคาร", `🟢 ${v.bank || "-"}`),
      k("ชื่อบัญชี", v.name || "-"),
      k("เลขบัญชี", v.number || "-")
    ] },
    footer: { type: "box", layout: "vertical", backgroundColor: st.bodyBg, contents: [
      {
        type: "button",
        style: "primary",
        color: st.headBg,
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
        bs(st, idName(m), { flex: 5 }),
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
        bs(st, idName(m), { flex: 5 }),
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
      body.push(memberRow(st, bs(st, idName(m), { flex: 0, wrap: false }), null, bt(st, m.items.join(" | "), { flex: 1, align: "end", wrap: false })));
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
  return memberPanel("profile", { id: v.id, name: v.name, credit: v.credit, played: v.played, round: v.round, bets: v.bets, pic: v.pic });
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
function textCard(title, text, tone = "info") {
  const st = S("msg");
  const { b } = shell("msg", { title: title || "ข้อความ", body: [bt(st, String(text ?? ""))] });
  if (tone === "err") b.header.backgroundColor = st.neg;
  return fits(b);
}
var flexMessage = (altText, contents) => ({ type: "flex", altText: String(altText).slice(0, 380) || "ข้อความ", contents });
function resultCard({ round, result, resultText, img, confirmCmd, clearCmd }) {
  const st = S("result");
  const body = [];
  const hasImg = img?.url && /^https:\/\//.test(img.url);
  if (!hasImg) body.push(bs(st, `ผล: ${result}`, { size: fz(st, "xxl"), align: "center" }), bt(st, resultText, { size: fz(st, "md"), align: "center" }));
  body.push(
    { type: "separator", margin: "md" },
    txt(`✅หากผลลัพธ์ถูกต้องพิมพ์ ${confirmCmd} เพื่อยืนยัน`, { size: fz(st, "sm"), weight: "bold", color: st.pos, align: "center", margin: "md" }),
    txt(`❌หากผลลัพธ์ไม่ถูกต้องพิมพ์ ${clearCmd} เพื่อแก้ผลใหม่`, { size: fz(st, "sm"), weight: "bold", color: st.neg, align: "center" })
  );
  const ratio = hasImg && img.w && img.h && img.h <= img.w * 3 ? `${img.w}:${img.h}` : "1:1";
  return {
    type: "bubble",
    size: st.bubble,
    header: {
      type: "box",
      layout: "vertical",
      backgroundColor: st.headBg,
      paddingAll: "md",
      contents: [txt(`สรุปผลเดิมพันรอบที่ #${round}`, { size: fz(st, "lg"), weight: "bold", color: st.headText, align: "center" })]
    },
    ...hasImg ? { hero: { type: "image", url: img.url, size: "full", aspectRatio: ratio, aspectMode: "cover" } } : {},
    body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "md", backgroundColor: st.bodyBg, contents: body }
  };
}
var ORIGIN = "";
function setOrigin(o) {
  ORIGIN = o || "";
}
var asset = (name) => `${ORIGIN}/img/asset/${name}.png`;
var BOARD_SIZE = 60;
var BOARD_ROWS = 6;
var BOARD_COLORS = { dragon: "#E03131", tiger: "#1C7ED6", tie: "#2F9E44", empty: "#E9ECEF" };
function dot(result) {
  const base = { type: "box", layout: "vertical", width: "24px", height: "24px", cornerRadius: "12px", justifyContent: "center", alignItems: "center" };
  const filler = { type: "filler" };
  const paw = () => ORIGIN ? { type: "image", url: asset("paw_white"), size: "18px", aspectRatio: "2:1", aspectMode: "fit" } : { type: "text", text: "🐾", size: "xxs", align: "center", wrap: false };
  if (!result) return { ...base, backgroundColor: BOARD_COLORS.empty, contents: [filler] };
  const mark = (text, color, size) => ({ type: "text", text, color, size, weight: "bold", align: "center", wrap: false });
  switch (result) {
    case "ม":
      return { ...base, backgroundColor: BOARD_COLORS.dragon, contents: [filler] };
    case "ส":
      return { ...base, backgroundColor: BOARD_COLORS.tiger, contents: [filler] };
    case "มค":
      return { ...base, backgroundColor: BOARD_COLORS.dragon, contents: [paw()] };
    case "สค":
      return { ...base, backgroundColor: BOARD_COLORS.tiger, contents: [paw()] };
    case "เสมอ":
      return { ...base, backgroundColor: BOARD_COLORS.tie, contents: [mark("T", "#FFFFFF", "sm")] };
    default:
      return { ...base, backgroundColor: BOARD_COLORS.empty, contents: [filler] };
  }
}
function boardCard(results) {
  const n = results.length;
  const page2 = Math.max(1, Math.ceil(n / BOARD_SIZE));
  const from = (page2 - 1) * BOARD_SIZE;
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
var RANK_FRAME = { 1: "frame_gold", 2: "frame_silver", 3: "frame_bronze" };
function podiumCell(m, rank, big) {
  const withWings = rank <= 3;
  const fw = withWings ? { 1: 250, 2: 190, 3: 190 }[rank] : 84;
  const fh = withWings ? Math.round(fw * 220 / 300) : fw;
  const ringD = withWings ? Math.round(fw * (108 / 300)) : Math.round(fw * (108 / 140));
  const cx = fw / 2, cy = withWings ? fh * (150 / 220) : fh / 2;
  const pic = m.pic && /^https:\/\//.test(m.pic) ? m.pic : asset("avatar_default");
  const frame = {
    type: "box",
    layout: "vertical",
    width: `${fw}px`,
    height: `${fh}px`,
    contents: [
      {
        type: "box",
        layout: "vertical",
        position: "absolute",
        width: `${ringD}px`,
        height: `${ringD}px`,
        cornerRadius: `${Math.round(ringD / 2)}px`,
        offsetTop: `${Math.round(cy - ringD / 2)}px`,
        offsetStart: `${Math.round(cx - ringD / 2)}px`,
        contents: [{ type: "image", url: pic, size: "full", aspectMode: "cover", aspectRatio: "1:1" }]
      },
      { type: "image", url: asset(RANK_FRAME[rank] || "frame_white"), position: "absolute", size: `${fw}px`, aspectRatio: `${fw}:${fh}`, aspectMode: "fit", offsetTop: "0px", offsetStart: "0px" }
    ]
  };
  const gold = { 1: "#C99700", 2: "#6B7280", 3: "#A0561A" }[rank] || "#495057";
  return {
    type: "box",
    layout: "vertical",
    alignItems: "center",
    spacing: "xs",
    flex: 1,
    contents: [
      frame,
      txt(`อันดับ ${rank}`, { size: rank === 1 ? "md" : "sm", weight: "bold", color: gold, align: "center" }),
      txt(m.name || "-", { size: "xs", color: "#495057", align: "center", wrap: false }),
      txt(`+${fmt(m.net)}`, { size: rank === 1 ? "lg" : "md", weight: "bold", color: "#2F9E44", align: "center" })
    ]
  };
}
function podiumCard(list, title = "🏆 อันดับผู้ชนะวันนี้") {
  const { b, st } = shell("podium", { title, body: [] });
  const rows = [[1], [2, 3], [4, 5, 6]];
  const order = { 1: 0, 2: 0, 3: 1, 4: 0, 5: 1, 6: 2 };
  const body = [];
  for (const ranks of rows) {
    const present = ranks.filter((r) => list[r - 1]);
    if (!present.length) continue;
    const cells = ranks.map((r) => list[r - 1] ? podiumCell(list[r - 1], r) : { type: "filler" });
    body.push({ type: "box", layout: "horizontal", margin: body.length ? "md" : "none", justifyContent: "center", contents: ranks.length === 1 ? [{ type: "filler" }, cells[0], { type: "filler" }] : cells });
  }
  if (!body.length) body.push(bt(st, "ยังไม่มีผู้ได้กำไรวันนี้", { align: "center", color: C.mute }));
  b.body.contents = body;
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
    // ข้อความตอบ: เป็นการ์ด Flex (หัวการ์ดแก้ได้ในเว็บ) หรือข้อความธรรมดาถ้าปิด Flex ของข้อความนั้น
    textMsg(key, text) {
      if (!flex.enabled || flex.off.includes(`m_${key}`)) return text;
      const title = String(settings?.titles?.[key] ?? MESSAGE_TITLES[key] ?? "ข้อความ");
      const c = textCard(title, text, ERROR_KEYS.has(key) ? "err" : "info");
      return c ? flexMessage(text, c) : text;
    },
    // ตอบด้วยข้อความจากแม่แบบ
    say(key, vars) {
      return this.send(this.textMsg(key, render(msgs[key] ?? key, vars)));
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
var sayReverting = (ctx, key, rr) => ctx.say(key, { round: rr.round_number });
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
  if (errors.length) out.push(ctx.textMsg("bet_error", errors.join("\n")));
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
  if (t) return ctx.send(ctx.textMsg("bet_error", t));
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
  if (!d.number) return ctx.say("bank_missing");
  const text = ["🏦 บัญชีสำหรับฝาก", `ธนาคาร: ${d.bank || "-"}`, `ชื่อบัญชี: ${d.name || "-"}`, `เลขบัญชี: ${d.number}`].join("\n");
  return ctx.card("bank", () => bankCard(d), text);
}
async function cmdWithdraw(ctx, group, member, c) {
  const held = await ctx.db.one(`bets?member_id=eq.${member.id}&status=eq.active&select=id,rounds!inner(round_number,status,reverted)&rounds.reverted=eq.true&rounds.status=eq.closed&limit=1`).catch(() => null);
  if (held?.rounds?.reverted) return ctx.say("reverting_withdraw", { round: held.rounds?.round_number });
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
  if (r.error === "no_member") return ctx.say("member_not_found", { id: c.memberNo });
  if (r.error === "no_credit") return ctx.say("deduct_no_credit", { credit: fmt(r.credit) });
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
  return ctx.say("no_open_to_close");
}
async function cmdList(ctx, group) {
  const round = await ctx.db.one(`rounds?group_id=eq.${group.id}&status=in.(open,closed)&select=id,round_number&limit=1`);
  if (!round) return ctx.say("no_current_round");
  const bets = await ctx.db.get(
    `bets?round_id=eq.${round.id}&status=eq.active&select=bet_type,amount,member_id,members(member_no,line_display_name,real_name)&order=created_at`
  );
  if (!bets.length) return ctx.say("list_empty", { round: round.round_number });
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
  if (r.error === "still_open") return ctx.say("settle_still_open", { close: ctx.commands.byId.close[0] });
  if (r.error === "no_round") return ctx.say("settle_no_round");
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
  if (key) return ctx.say(key, { round: c.id, active: r.round_number });
}
async function cmdClear(ctx, group) {
  const r = await ctx.db.rpc("clear_result", { p_group: group.id });
  if (r.ok) return ctx.say("result_cleared", { round: r.round_number });
  return ctx.say("result_clear_none");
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
async function cmdPodium(ctx) {
  const startUtc = new Date(Math.floor((Date.now() + 7 * 36e5) / 864e5) * 864e5 - 7 * 36e5).toISOString();
  const rows = await ctx.db.get(
    `bets?status=in.(won,lost)&select=member_id,amount,payout,members(member_no,line_display_name,real_name,line_picture_url),rounds!inner(settled_at)&rounds.settled_at=gte.${startUtc}&limit=20000`
  );
  const by = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const e = by.get(r.member_id) || { name: r.members?.line_display_name || r.members?.real_name || r.members?.member_no, pic: r.members?.line_picture_url, net: 0 };
    e.net += Number(r.payout || 0) - Number(r.amount || 0);
    by.set(r.member_id, e);
  }
  const top = [...by.values()].filter((e) => e.net > 0).sort((a, b) => b.net - a.net).slice(0, 6);
  const text = top.length ? ["🏆 อันดับผู้ชนะวันนี้", ...top.map((e, i) => `${i + 1}. ${e.name}  +${fmt(e.net)}`)].join("\n") : "ยังไม่มีผู้ได้กำไรวันนี้";
  return ctx.card("podium", () => podiumCard(top), text);
}
async function cmdBoard(ctx, group) {
  const m = await boardMessage(ctx, group);
  return m ? ctx.send(m) : ctx.say("board_empty");
}
async function cmdClearRounds(ctx, group) {
  const r = await ctx.db.rpc("clear_rounds", { p_group: group.id });
  if (r.ok) return ctx.say("clear_round_ok");
  if (r.error === "active_round_exists") return ctx.say("clear_round_active", { round: r.round_number });
}
async function cmdSettle(ctx, group) {
  const r = await ctx.db.rpc("settle_round", { p_group: group.id });
  if (r.error === "no_closed_round") return ctx.say("settle_no_closed");
  if (r.error === "no_result") return ctx.say("settle_no_result", { round: r.round_number });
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
  if (!rows.length) return ctx.say("wd_none");
  const lines = [render(ctx.msgs.wd_list_head, { count: rows.length }), ""];
  for (const w of rows) {
    const s = w.snapshot || {};
    lines.push(
      `#${w.id} ${s.line_name || s.real_name || "-"} (ID ${s.member_no})`,
      `${s.bank_name || "-"} ${s.bank_account || "-"}`,
      `จำนวน ${fmt(w.amount)} 💰`,
      "────────────────"
    );
  }
  return ctx.send(ctx.textMsg("wd_list_head", lines.join("\n")));
}
async function cmdWdResolve(ctx, member, c, action) {
  const r = await ctx.db.rpc("resolve_withdraw", { p_id: c.id, p_action: action, p_by: `line:${member.member_no}` });
  if (r.ok) {
    return action === "confirm" ? ctx.say("wd_confirmed", { id: r.id, name: r.name, member_no: r.member_no, amount: fmt(r.amount) }) : ctx.say("wd_cancelled", { id: r.id, name: r.name, member_no: r.member_no, amount: fmt(r.amount) });
  }
  if (r.error === "not_found") return ctx.say("wd_not_found", { id: c.id });
  if (r.error === "already_resolved") return ctx.say("wd_already", { id: c.id });
}
async function dispatchGame(ctx, group, member, c) {
  const isAdminGroup = group.kind === "admin";
  if (c.cmd === "help") {
    return ctx.send(ctx.textMsg("help_text", helpText(ctx.commands, { isAdmin: !!member.is_admin, where: isAdminGroup ? "admin" : "game" })));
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
    case "podium":
      return cmdPodium(ctx);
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

// src/slip.js
var slipDefaults = { enabled: false, in_groups: false, verify_receiver: true, min: 20, max: 1e5 };
var slipConfig = (s) => ({ ...slipDefaults, ...s?.slip || {} });
var slipReady = (env) => ({ key: !!env.SLIPOK_API_KEY, branch: !!env.SLIPOK_BRANCH_ID });
function accountMatches(masked, full) {
  const f = String(full ?? "").replace(/\D/g, "");
  const m = String(masked ?? "").replace(/[\s-]/g, "");
  if (!f || !m) return false;
  if (m.length === f.length) return [...m].every((ch, i) => /[xX*•]/.test(ch) || ch === f[i]);
  const runs = m.match(/\d{3,}/g) || [];
  return runs.length > 0 && runs.every((r) => f.includes(r));
}
async function downloadImage(env, messageId) {
  const r = await fetch(`https://api-data.line.me/v2/bot/message/${encodeURIComponent(messageId)}/content`, {
    headers: { Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` }
  });
  if (!r.ok) throw new Error(`ดาวน์โหลดรูปไม่ได้ (${r.status})`);
  const buf = await r.arrayBuffer();
  if (buf.byteLength > 6e6) throw new Error("รูปใหญ่เกินไป");
  return { buf, type: r.headers.get("content-type") || "image/jpeg" };
}
async function verifyWithSlipOk(env, img) {
  const fd = new FormData();
  fd.append("files", new Blob([img.buf], { type: img.type }), "slip.jpg");
  fd.append("log", "true");
  const r = await fetch(`https://api.slipok.com/api/line/apikey/${encodeURIComponent(env.SLIPOK_BRANCH_ID)}`, {
    method: "POST",
    headers: { "x-authorization": env.SLIPOK_API_KEY },
    body: fd
  });
  const j = await r.json().catch(() => ({}));
  return { http: r.status, body: j };
}
async function handleSlip(ctx, member, messageId) {
  const { env, db } = ctx;
  const cfg = slipConfig(ctx.settings);
  const rdy = slipReady(env);
  if (!rdy.key || !rdy.branch) {
    await db.insert("notifications", { kind: "topup", title: "ตรวจสลิปไม่ได้", body: "ยังไม่ได้ตั้ง SLIPOK_API_KEY / SLIPOK_BRANCH_ID", data: {} }).catch(() => {
    });
    return ctx.say("slip_fail");
  }
  let img;
  try {
    img = await downloadImage(env, messageId);
  } catch (e) {
    console.error("slip download", e.message);
    return ctx.say("slip_fail");
  }
  let res;
  try {
    res = await verifyWithSlipOk(env, img);
  } catch (e) {
    console.error("slipok", e.message);
    return ctx.say("slip_fail");
  }
  const b = res.body || {};
  const d = b.data;
  if (!(res.http === 200 && b.success && d)) {
    const code = Number(b.code);
    if (code === 1012) return ctx.say("slip_dup");
    if ([1006, 1007, 1008, 1009, 1010].includes(code)) return ctx.say("slip_not_slip");
    console.error("slipok error", res.http, code, b.message);
    return ctx.say("slip_fail");
  }
  const amount = Number(d.amount);
  const ref = String(d.transRef || "").trim();
  if (!ref || !Number.isFinite(amount) || amount <= 0) return ctx.say("slip_fail");
  if (cfg.verify_receiver) {
    const dep = ctx.settings?.deposit?.number;
    const acc = d.receiver?.account?.value ?? d.receivingAccount?.value;
    if (!dep || !acc || !accountMatches(acc, dep)) return ctx.say("slip_wrong_receiver");
  }
  if (amount < cfg.min || cfg.max > 0 && amount > cfg.max) return ctx.say("slip_amount_range", { min: fmt(cfg.min), max: fmt(cfg.max), amount: fmt(amount) });
  const raw = {
    provider: "slipok",
    transRef: ref,
    transDate: d.transDate,
    transTime: d.transTime,
    amount,
    sendingBank: d.sendingBank,
    receivingBank: d.receivingBank,
    sender: d.sender?.displayName || d.sender?.name,
    receiver: d.receiver?.displayName || d.receiver?.name
  };
  const r = await db.rpc("topup_from_slip", { p_member_no: member.member_no, p_trans_ref: ref, p_amount: amount, p_raw: raw });
  if (r.error === "duplicate_slip") return ctx.say("slip_dup");
  if (!r.ok) return ctx.say("slip_fail");
  await db.insert("notifications", { kind: "topup", title: `เติมเครดิตจากสลิป ID ${member.member_no}`, body: `${fmt(amount)} บาท (${r.name})`, data: { member_no: member.member_no, amount } }).catch(() => {
  });
  return ctx.say("slip_ok", { amount: fmt(amount), credit: fmt(r.credit), name: r.name, id: r.member_no });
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
var registerLink = (ctx) => ctx.env.LINE_LOGIN_CHANNEL_ID && ctx.env.LINE_LOGIN_CHANNEL_SECRET && ctx.origin ? `${ctx.origin}/register` : "";
async function handleOaFollow(ctx) {
  const text = render(ctx.msgs.follow, { register_help: ctx.msgs.register_help });
  const link = registerLink(ctx);
  return ctx.send(link ? [ctx.textMsg("follow", text), ctx.textMsg("register_link", render(ctx.msgs.register_link, { link }))] : ctx.textMsg("follow", text));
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
  const c = parseOaCommand(t, ctx.commands);
  if (!c) return;
  switch (c.cmd) {
    case "register": {
      const link = registerLink(ctx);
      return link ? ctx.send([ctx.textMsg("register_help", ctx.msgs.register_help), ctx.textMsg("register_link", render(ctx.msgs.register_link, { link }))]) : ctx.say("register_help");
    }
    case "help":
      return ctx.send(ctx.textMsg("help_text", helpText(ctx.commands, { isAdmin: false, where: "oa" })));
    case "bank":
      return cmdBank(ctx);
    case "me":
      if (!member) return ctx.say("register_help");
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
    setOrigin(origin);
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
  if (event.type === "message" && event.message?.type === "image" && event.source?.userId) {
    const settings2 = await loadSettings(db);
    const cfg = slipConfig(settings2);
    if (!cfg.enabled) return;
    if (srcType === "group") {
      if (!cfg.in_groups) return;
      const g = await db.one(`groups?line_group_id=eq.${encodeURIComponent(event.source.groupId)}&select=id,kind,active`);
      if (!g?.active || g.kind !== "game") return;
    } else if (srcType !== "user") return;
    const ctx2 = makeCtx(env, db, event, settings2);
    const member2 = await db.one(`members?line_user_id=eq.${encodeURIComponent(event.source.userId)}&select=*`);
    if (!member2) return srcType === "user" ? ctx2.say("not_member") : void 0;
    if (member2.status !== "active") return ctx2.say("suspended");
    return handleSlip(ctx2, member2, event.message.id);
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
  setOrigin(origin);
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

// src/assets.generated.js
var ASSETS = { "avatar_default": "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", "frame_bronze": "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", "frame_gold": "iVBORw0KGgoAAAANSUhEUgAAASwAAADcCAYAAADKmJzYAAB3FklEQVR4Xu19CXwV1dn+e87M3H3JvhC2sK8iKuIOKIra1qWaiEurVQHX2s3Wr61Nou3Xf2v9WmtdAJdaa7WJ1tYurphQNxQQEYjsICQh+3Zv7jYz5/x/75k74QLZNwLM82sahOTeOzPnPOddnxfAggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFixYsGDBggULFoYBOADBr2HwUSxYsGChYxTngcQLCqjBVQQ4cMLz8iTrflmwYGFYwSAqAwt/BP7r7oNk87+RuIbVh7VwzMJaSBb6DSQrUlTEXrsx44LpsTHf9mruMwkQKUwj2/baa1ae96fdz6KLGF9svN9vaOGEhUVYFvoFk6zWLZ62ZAbPXWHX3QA6A0FLEgWwabCDfbly0pT1txWX55H8khK9X29o4YSGRVgW+gyMWeWXgP7P63PmX6zNKpUjTp0RTVCVeFHOGeWSDm7Ztg42/3TOi1/8AmNaxCItC31Ee9zBgoXeIg/y8FfIJDXrR7Lu4Qw0ToHIFAgRX4RKjDIZIpyN0tLvufFGSIKSYmZlEC30FRZhWegTREyq5GX98hvBn8Tcc7jOCJC4ZZUAAoQC0yGdeNK/xtNOIkB4SZ617iz0DRZhWegXwjKgMSV3F1ugQMHBma1fb2bhhIdFWBb6BIIRqoKf0ehIaA1DdAdQyoADO/zFOHAOhPJm1ta22R7eivVZeSVH/pwFCz2BRVgW+o7ycrK6CLQ9Su1jYNMoBco51ribIBwoBw0cirRfanzlvqfCFTzvagnJru9vauFEhkVYFvoMzPZhWcOCibv/hKULYJdkElMYhq3ElyozkBxKNatYt9q2+3uiuLSk5AgrzIKFnqK70IMFC92B8IICgoWj65ZMemICybqNVrl0YJSQ9CjZ76r+5BfyloteeBRa48WjlnVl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", "frame_silver": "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", "frame_white": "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", "paw_white": "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAYAAACinX6EAAAEuElEQVR4XsVZO6tVRxT+5voiRbwREQvBQNBA2hQhiZWFgo2FjQYlipAq6dLGoBhImZDWX2ChYKHiA6x8YIiFRAJWKogoMcQECx/3fvKNax3Wmbv3OWe7H/eDzZl9ZmbNt9bMrLVmdsIUkHwfwGfW7GZK6X+SSe8pJVbVT5PZBoPwITknJUl+S/KetDSo/J0roHJFvfqo71wbRSMG5UNyhQYneTQovkjmx/E9mR9HWX/UZGRZbTAoH581kltJviT5iuRCUFTl1+Fd5bJefdR3qxnhnVfCEHxG5GywVfa7G8Aqm7mogMpxVlUu6wX13V3IbISh+Kz0pZpSWgDwwt7XT2GrtsKkJb4hpbQYZKrtohznJNnmYOcKPht64xMc2iYAnwD4B4DKp2x2SyWllM96LDvcOLsA3AewGcBfKaWHTZYAOeLzAMCHAM7XGL0dH/OwP5JUeHP8QfI/e9Ge1l7X88L+U70eQf95vfa+8IjkBfMhwjOSv5FcaxFiZPgwAYocetRGbdVH0PiSJZmCxmjLR7r9SnJeBjheOLmIJ2Nvb3GX5Ef2qFxCfUrH6DhpSi7ZOvL2Vqc2jlJO13zOyeLa9yKkWfGl/cr++wnAYwB7tH8BXARwIqX0zHzFPIBvAOy0vqcBbARwBMBrIPsYydW+17uc45cppetS2PZ5Vl5lkl8AuAbk8cu+ej/eIR/ps0KDV8FD3eWqfVu3jM0ol01gDJe+lJUvHLN22QHHsuos39Cyj+iDj7DgJDRD5b7MHpzMRFUn56YVsuCe3Dx29u62YiRHK6rO00vOpFRZdUv8g9upFz4kH5upZXXNkJaiO7sD5WzVwQyl3/0mTzIkSzI9YdIYSxKkIuHx5Et9Sj77O+STM1sN/lXNNrhGco3n4bOEMGsrZ3a2RqZ8wyi9jQgp75GavpIp2TNnljPw+dn34A4yK/yU5H2SvygcGVkPTxp8pZMIwv0/b6dfGe4HkndI/k3yKsl9Jq9WgbAS9lkf9ZUMyZLMOEZbPntd+ZgOryP5XhGbZz7QeCgL/WWodVHetJXkR20zlvhEfjJAp3wyIRM6SlPtXU6HduYXic8BbAfwKYAPTJF/AdwCcAXADaW+poDkphDmcoj192lYNj5xiYVZO0zyds2+jFCbw+VsxxltCu9brIp++QQjrCfHsjLNbkyLPR316BGzPfXN+7Wp0iUG52POTXv3kmmk3DumpHVQGz8LqG92lB0YwB1u/3xCKDoUYnlTeA5xqC7kzYrB+disKaz9HhKYpvAERjIk651XwRB8xkKMXWDogPNxcThqAsnU3peM+RAZGkF7fwg+VbPzEsDzCfn8LFAIlQzJaote+YwMYPFex1IdSHT74gegptChSX3P2zcEyZx4DVaFZeET7t+3kHxec6ydBD+2qq9ktPo+sCx8guc9GK60PP7HbwMOP+35GV6/B9tGgJBQ+XeK4fgEI2wj+Wcx5X5E9aNuhNpu60r5CiMMxycYYTXJr0meISvv5HRPpzq1Wd218hVG6JTPxFRVe9BCUUa+RX0b3vTBVJDDvOt3hNZmrE+X6IPP1Fw9XntFY0RYsjN2XdYXuuYz1QCFovHm2DH1a09f8K9IhfxGfN4AUZNE+Ve4gUcAAAAASUVORK5CYII=" };

// src/images.js
var b64bin = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
var assetCache = /* @__PURE__ */ new Map();
var IMAGE_KEYS = [
  ["open", "รูปเปิดรอบ (พิม O)"],
  ["close", "รูปปิดรอบ (พิม X)"],
  ["res_mk", "รูปผล มค (มังกร+คู่)"],
  ["res_sk", "รูปผล สค (เสือ+คู่)"],
  ["res_tie", "รูปผล เสมอ (เสมอ+คู่)"],
  ["res_s", "รูปผล ส (เสือชนะ)"],
  ["res_m", "รูปผล ม (มังกรชนะ)"],
  ["welcome", "รูปต้อนรับกลับเข้ากลุ่ม"],
  ["richmenu", "รูป Rich Menu (เมนูด้านล่างแชต OA)"]
];
var isImageKey = (k) => IMAGE_KEYS.some(([x]) => x === k);
async function serveImage(request, env) {
  const a = new URL(request.url).pathname.match(/^\/img\/asset\/([a-z_]+)\.png$/);
  if (a) {
    if (!ASSETS[a[1]]) return new Response("not found", { status: 404 });
    if (!assetCache.has(a[1])) assetCache.set(a[1], b64bin(ASSETS[a[1]]));
    return new Response(assetCache.get(a[1]), { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
  }
  const bc = new URL(request.url).pathname.match(/^\/img\/bc\/(\d+)\.jpg$/);
  if (bc) {
    try {
      const row = await createDb(env).one(`broadcasts?id=eq.${bc[1]}&select=image_data,image_mime`);
      if (!row?.image_data) return new Response("not found", { status: 404 });
      return new Response(b64bin(row.image_data), { headers: { "content-type": row.image_mime || "image/jpeg", "cache-control": "public, max-age=3600" } });
    } catch {
      return new Response("error", { status: 500 });
    }
  }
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

// src/richmenu.js
var RM_LAYOUTS = {
  "1x2": { cols: 2, rows: 1 },
  "1x3": { cols: 3, rows: 1 },
  "2x2": { cols: 2, rows: 2 },
  "2x3": { cols: 3, rows: 2 }
};
var clip = (s, n) => String(s ?? "").trim().slice(0, n);
function cleanRichMenu(b) {
  const layout = RM_LAYOUTS[b?.layout] ? b.layout : "2x3";
  const { cols, rows } = RM_LAYOUTS[layout];
  const buttons = [];
  for (let i = 0; i < cols * rows; i++) {
    const x = b?.buttons?.[i] || {};
    const uri = clip(x.uri, 1e3);
    buttons.push({ label: clip(x.label, 20), type: x.type === "uri" ? "uri" : "message", text: clip(x.text, 300), uri: /^https?:\/\//i.test(uri) ? uri : "" });
  }
  return { layout, name: clip(b?.name, 300) || "เมนูหลัก", chat_bar: clip(b?.chat_bar, 14) || "เมนู", buttons };
}
var rmSize = (layout) => ({ width: 2500, height: RM_LAYOUTS[layout].rows === 1 ? 843 : 1686 });
function richMenuBody(cfg) {
  const { cols, rows } = RM_LAYOUTS[cfg.layout];
  const size = rmSize(cfg.layout);
  const cw = Math.floor(size.width / cols), ch = Math.floor(size.height / rows);
  const areas = [];
  cfg.buttons.forEach((b, i) => {
    const uri = b.type === "uri";
    if (uri ? !b.uri : !b.text) return;
    const c = i % cols, r = Math.floor(i / cols);
    areas.push({
      bounds: { x: c * cw, y: r * ch, width: c === cols - 1 ? size.width - c * cw : cw, height: r === rows - 1 ? size.height - r * ch : ch },
      action: uri ? { type: "uri", label: b.label || "เปิดลิงก์", uri: b.uri } : { type: "message", label: b.label || b.text.slice(0, 20), text: b.text }
    });
  });
  return { size, selected: true, name: cfg.name, chatBarText: cfg.chat_bar, areas };
}
async function applyRichMenu(env, cfg, image, oldId) {
  if (!image?.data) return { ok: false, error: "ยังไม่ได้อัปโหลดรูปเมนู" };
  if (!cfg.buttons.some((b) => b.type === "uri" ? b.uri : b.text)) return { ok: false, error: "ตั้งข้อความอย่างน้อย 1 ปุ่ม" };
  const c = await lineApi(env, "POST", "/v2/bot/richmenu", richMenuBody(cfg));
  if (!c.ok) return { ok: false, error: `สร้างเมนูไม่สำเร็จ: ${c.json?.message || c.status}` };
  const id = c.json.richMenuId;
  const bin = Uint8Array.from(atob(image.data), (ch) => ch.charCodeAt(0));
  const u = await lineApi(env, "POST", `https://api-data.line.me/v2/bot/richmenu/${id}/content`, bin, { "Content-Type": image.mime || "image/jpeg" });
  if (!u.ok) {
    await lineApi(env, "DELETE", `/v2/bot/richmenu/${id}`);
    return { ok: false, error: `อัปรูปไม่สำเร็จ: ${u.json?.message || u.status} (ต้องเป็นรูป ${rmSize(cfg.layout).width}x${rmSize(cfg.layout).height} และไม่เกิน 1MB)` };
  }
  const d = await lineApi(env, "POST", `/v2/bot/user/all/richmenu/${id}`);
  if (!d.ok) return { ok: false, error: `ตั้งเป็นเมนูหลักไม่สำเร็จ: ${d.json?.message || d.status}` };
  if (oldId && oldId !== id) await lineApi(env, "DELETE", `/v2/bot/richmenu/${oldId}`);
  return { ok: true, id };
}
async function removeRichMenu(env, oldId) {
  await lineApi(env, "DELETE", "/v2/bot/user/all/richmenu");
  if (oldId) await lineApi(env, "DELETE", `/v2/bot/richmenu/${oldId}`);
  return { ok: true };
}

// src/sheets.js
var SCOPE = "https://www.googleapis.com/auth/spreadsheets";
var b64url = (buf) => {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
var enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
function parseServiceAccount(env) {
  try {
    const sa = JSON.parse(String(env.GOOGLE_SERVICE_ACCOUNT || ""));
    if (sa.client_email && sa.private_key) return sa;
  } catch {
  }
  return null;
}
var sheetIdFrom = (v) => {
  const s = String(v || "").trim();
  const m = s.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  return m ? m[1] : /^[A-Za-z0-9_-]{20,}$/.test(s) ? s : "";
};
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1e3);
  const head = enc({ alg: "RS256", typ: "JWT" });
  const claim = enc({ iss: sa.client_email, scope: SCOPE, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3e3 });
  const pem = sa.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${b64url(sig)}` })
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`ขอสิทธิ์ Google ไม่สำเร็จ: ${j.error_description || j.error || res.status}`);
  return j.access_token;
}
var th = (iso) => iso ? new Date(Date.parse(iso) + 7 * 36e5).toISOString().replace("T", " ").slice(0, 19) : "";
var TYPE = {
  topup: "เติมเครดิต",
  deduct: "หักเครดิต",
  bet: "เดิมพัน",
  refund: "คืนเดิมพัน",
  win: "ได้รางวัล",
  withdraw: "ถอน",
  withdraw_refund: "คืนยอดถอน",
  slip_topup: "เติมจากสลิป",
  revert: "ย้อนสรุปผล"
};
var BET = { tiger: "เสือ", dragon: "มังกร", pair: "คู่", tie: "เสมอ" };
var BST = { active: "รอผล", won: "ชนะ", lost: "แพ้", cancelled: "ยกเลิก" };
var WST = { pending: "รอดำเนินการ", done: "สำเร็จ", cancelled: "ยกเลิก" };
var SHEET_TABS = [
  {
    title: "สมาชิก",
    table: "members",
    order: "created_at.asc",
    head: ["รหัสสมาชิก", "ชื่อไลน์", "ชื่อจริง", "ธนาคาร", "เลขบัญชี", "เครดิต", "แอดมิน", "สถานะ", "รู้จักเราผ่าน", "สมัครเมื่อ"],
    row: (r) => [r.member_no, r.line_display_name, r.real_name, r.bank_name, r.bank_account, Number(r.credit), r.is_admin ? "ใช่" : "", r.status === "active" ? "ปกติ" : "ระงับ", r.source, th(r.created_at)]
  },
  {
    title: "ถอนเงิน",
    table: "withdrawals",
    select: "*,members(member_no,line_display_name)",
    order: "id.asc",
    head: ["เลขที่", "รหัสสมาชิก", "ชื่อ", "จำนวน", "สถานะ", "ชื่อบัญชี", "ธนาคาร", "เลขบัญชี", "แจ้งเมื่อ", "ดำเนินการเมื่อ", "โดย"],
    row: (r) => [
      r.id,
      r.members?.member_no,
      r.members?.line_display_name,
      Number(r.amount),
      WST[r.status] || r.status,
      r.snapshot?.real_name || r.snapshot?.name,
      r.snapshot?.bank_name || r.snapshot?.bank,
      r.snapshot?.bank_account || r.snapshot?.number,
      th(r.created_at),
      th(r.resolved_at),
      r.resolved_by
    ]
  },
  {
    title: "ธุรกรรม",
    table: "transactions",
    select: "*,members(member_no,line_display_name)",
    order: "id.asc",
    head: ["เลขที่", "เวลา", "รหัสสมาชิก", "ชื่อ", "ประเภท", "จำนวน", "ยอดคงเหลือ", "หมายเหตุ", "ทำโดย"],
    row: (r) => [r.id, th(r.created_at), r.members?.member_no, r.members?.line_display_name, TYPE[r.type] || r.type, Number(r.amount), Number(r.balance_after), r.note, r.created_by]
  },
  {
    title: "รอบ",
    table: "rounds",
    select: "*,groups(name)",
    order: "opened_at.asc",
    head: ["กลุ่ม", "รอบที่", "สถานะ", "ผล", "เปิดเมื่อ", "ปิดเมื่อ", "สรุปผลเมื่อ", "ย้อนสรุปผล"],
    row: (r) => [r.groups?.name, r.round_number, { open: "เปิดรับ", closed: "ปิดรับ", settled: "สรุปแล้ว" }[r.status] || r.status, r.result, th(r.opened_at), th(r.closed_at), th(r.settled_at), r.reverted ? "ใช่" : ""]
  },
  {
    title: "เดิมพัน",
    table: "bets",
    select: "*,members(member_no,line_display_name),rounds(round_number,groups(name))",
    order: "created_at.asc",
    head: ["เวลา", "กลุ่ม", "รอบที่", "รหัสสมาชิก", "ชื่อ", "ประเภท", "จำนวน", "สถานะ", "จ่าย"],
    row: (r) => [th(r.created_at), r.rounds?.groups?.name, r.rounds?.round_number, r.members?.member_no, r.members?.line_display_name, BET[r.bet_type] || r.bet_type, Number(r.amount), BST[r.status] || r.status, Number(r.payout)]
  }
];
async function fetchAll(db, tab) {
  const rows = [];
  for (let off = 0; off < 1e5; off += 1e3) {
    const part = await db.get(`${tab.table}?select=${tab.select || "*"}&order=${tab.order}&limit=1000&offset=${off}`);
    rows.push(...part);
    if (part.length < 1e3) break;
  }
  return rows;
}
async function syncSheets(env, db, sheetId, fetchImpl = fetch) {
  const sa = parseServiceAccount(env);
  if (!sa) return { ok: false, error: "ยังไม่ได้ตั้ง Secret ชื่อ GOOGLE_SERVICE_ACCOUNT (ดูวิธีใน README)" };
  const id = sheetIdFrom(sheetId);
  if (!id) return { ok: false, error: "รหัส/ลิงก์ Google Sheet ไม่ถูกต้อง" };
  const tok = await accessToken(sa);
  const H = { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" };
  const api = async (method, path, body) => {
    const r = await fetchImpl(`https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, { method, headers: H, body: body ? JSON.stringify(body) : void 0 });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const hint = r.status === 403 || r.status === 404 ? ` — ตรวจว่าแชร์ชีตให้ ${sa.client_email} เป็นผู้แก้ไขแล้ว` : "";
      throw new Error(`Google Sheets ${r.status}: ${j.error?.message || ""}${hint}`);
    }
    return j;
  };
  const meta = await api("GET", "?fields=sheets.properties(title,sheetId)");
  const have = new Map((meta.sheets || []).map((s) => [s.properties.title, s.properties.sheetId]));
  const add = SHEET_TABS.filter((t) => !have.has(t.title)).map((t) => ({ addSheet: { properties: { title: t.title, gridProperties: { frozenRowCount: 1 } } } }));
  if (add.length) await api("POST", ":batchUpdate", { requests: add });
  const counts = {};
  for (const tab of SHEET_TABS) {
    const data = await fetchAll(db, tab);
    const values = [tab.head, ...data.map((r) => tab.row(r).map((v) => v == null ? "" : v))];
    const range = encodeURIComponent(`'${tab.title}'`);
    await api("POST", `/values/${range}:clear`, {});
    for (let i = 0; i < values.length; i += 4e3) {
      const r2 = encodeURIComponent(`'${tab.title}'!A${i + 1}`);
      await api("PUT", `/values/${r2}?valueInputOption=RAW`, { values: values.slice(i, i + 4e3) });
    }
    counts[tab.title] = data.length;
  }
  return { ok: true, counts, email: sa.client_email };
}

// src/banks.js
var BANKS = [
  "กสิกรไทย",
  "ไทยพาณิชย์",
  "กรุงเทพ",
  "กรุงไทย",
  "กรุงศรีอยุธยา",
  "ทหารไทยธนชาต (ttb)",
  "ออมสิน",
  "ธ.ก.ส.",
  "ยูโอบี",
  "ซีไอเอ็มบี ไทย",
  "แลนด์ แอนด์ เฮ้าส์",
  "เกียรตินาคินภัทร",
  "ทิสโก้",
  "อาคารสงเคราะห์ (ธอส.)",
  "อิสลามแห่งประเทศไทย",
  "ไอซีบีซี (ไทย)",
  "TrueMoney Wallet",
  "อื่น ๆ"
];
var DEFAULT_SOURCES = ["เพื่อนแนะนำ", "Facebook", "TikTok", "YouTube", "Google", "LINE", "อื่น ๆ"];

// src/broadcast.js
function broadcastMessage(row) {
  const text = String(row.body || "").trim();
  if (row.image_data && row.origin) {
    const ratio = row.image_w && row.image_h ? Math.max(0.2, Math.min(row.image_h / row.image_w, 3)) : 0.56;
    const bubble = {
      type: "bubble",
      size: "mega",
      hero: {
        type: "image",
        url: `${row.origin}/img/bc/${row.id}.jpg?v=${Date.parse(row.created_at) || 1}`,
        size: "full",
        aspectRatio: `1:${ratio.toFixed(3)}`,
        aspectMode: "fit"
      }
    };
    if (text) bubble.body = { type: "box", layout: "vertical", contents: [{ type: "text", text: text.slice(0, 2e3), wrap: true, size: "md" }] };
    return { type: "flex", altText: (text || row.title || "ประกาศ").slice(0, 380), contents: bubble };
  }
  return text || row.title;
}
async function sendBroadcast(env, db, row) {
  const msg = broadcastMessage(row);
  const t = row.targets || {};
  const notes = [];
  let ok = true;
  let gs = [];
  if (t.all_games) gs = await db.get("groups?kind=eq.game&active=eq.true&select=id,name,line_group_id");
  else if (Array.isArray(t.groups) && t.groups.length) {
    const ids = t.groups.filter((x) => /^[0-9a-f-]{36}$/.test(x));
    if (ids.length) gs = await db.get(`groups?id=in.(${ids.join(",")})&active=eq.true&select=id,name,line_group_id`);
  }
  for (const g of gs) {
    try {
      await push(env, g.line_group_id, msg);
      notes.push(`กลุ่ม ${g.name || ""} ✓`);
    } catch (e) {
      ok = false;
      notes.push(`กลุ่ม ${g.name || ""} ✗ ${e.message}`.slice(0, 80));
    }
  }
  if (t.oa_all) {
    const r = await broadcastAll(env, msg);
    if (!r) ok = false;
    notes.push(r ? "OA ทุกคน ✓" : "OA ทุกคน ✗");
  }
  if (!gs.length && !t.oa_all) {
    ok = false;
    notes.push("ไม่มีปลายทาง");
  }
  return { ok, result: notes.join(" | ").slice(0, 500) };
}
async function runDueBroadcasts(env, db) {
  const due = await db.get(`broadcasts?status=eq.scheduled&send_at=lte.${encodeURIComponent((/* @__PURE__ */ new Date()).toISOString())}&select=*&order=send_at.asc&limit=10`);
  let n = 0;
  for (const row of due) {
    const claimed = await db.update(`broadcasts?id=eq.${row.id}&status=eq.scheduled`, { status: "sending" });
    if (!claimed?.length) continue;
    let r;
    try {
      r = await sendBroadcast(env, db, row);
    } catch (e) {
      r = { ok: false, result: String(e.message).slice(0, 300) };
    }
    await db.update(`broadcasts?id=eq.${row.id}`, { status: r.ok ? "sent" : "failed", result: r.result, sent_at: (/* @__PURE__ */ new Date()).toISOString() });
    n++;
  }
  return n;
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
var TH = { tiger: "เสือ", dragon: "มังกร", pair: "คู่", tie: "เสมอ" };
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
        slip: slipConfig(s),
        slip_ready: slipReady(env),
        messages: { ...DEFAULT_MESSAGES, ...s.messages || {} },
        message_defaults: DEFAULT_MESSAGES,
        message_hints: MESSAGE_HINTS,
        titles: s.titles || {},
        title_defaults: MESSAGE_TITLES,
        error_keys: [...ERROR_KEYS],
        sample_vars: SAMPLE_VARS,
        dedicated_keys: [...DEDICATED_KEYS],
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
        style_defaults: (setTheme(s.theme), Object.fromEntries(STYLE_KEYS.map(([k]) => [k, defaultStyle(k)]))),
        images: s.images || {},
        image_keys: IMAGE_KEYS,
        register: { sources: Array.isArray(s.register?.sources) && s.register.sources.length ? s.register.sources : DEFAULT_SOURCES, enabled: !!(env.LINE_LOGIN_CHANNEL_ID && env.LINE_LOGIN_CHANNEL_SECRET) },
        richmenu: cleanRichMenu(s.richmenu),
        richmenu_state: s.richmenu_state || {},
        richmenu_sizes: Object.fromEntries(Object.keys(RM_LAYOUTS).map((k) => [k, rmSize(k)])),
        sheets: { sheet_id: s.sheets?.sheet_id || "", auto: s.sheets?.auto || "off" },
        sheets_state: s.sheets_state || {},
        sheets_ready: !!parseServiceAccount(env),
        sheets_email: parseServiceAccount(env)?.client_email || "",
        sheets_tabs: SHEET_TABS.map((t) => ({ title: t.title, head: t.head }))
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
        const per = {};
        for (const k of ["tiger", "dragon", "pair", "tie"]) {
          const x = b.limits.per_type?.[k] || {};
          per[k] = { min: num(x.min, `ขั้นต่ำ ${k}`), max: num(x.max, `สูงสุด ${k}`) };
          if (per[k].max > 0 && per[k].min > per[k].max) throw new HttpError(400, `${TH[k]}: ขั้นต่ำต้องไม่มากกว่าสูงสุด`);
        }
        rows.push({ key: "limits", value: {
          min_bet: per.tiger.min,
          max_bet: per.tiger.max,
          per_type: per,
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
        const valid = /* @__PURE__ */ new Set([...FLEX_KEYS.map(([k]) => k), ...Object.keys(DEFAULT_MESSAGES).filter((k) => !DEDICATED_KEYS.has(k)).map((k) => `m_${k}`)]);
        rows.push({ key: "flex", value: {
          enabled: b.flex.enabled !== false,
          off: (Array.isArray(b.flex.off) ? b.flex.off : []).filter((k) => valid.has(k))
        } });
      }
      if (b.deposit) {
        const cut = (v, n) => String(v ?? "").trim().slice(0, n);
        rows.push({ key: "deposit", value: { bank: cut(b.deposit.bank, 60), name: cut(b.deposit.name, 100), number: cut(b.deposit.number, 40) } });
      }
      if (b.register) {
        const list = (Array.isArray(b.register.sources) ? b.register.sources : []).map((x) => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 20);
        rows.push({ key: "register", value: { sources: [...new Set(list)] } });
      }
      if (b.titles && typeof b.titles === "object") {
        const t = {};
        for (const [k, v] of Object.entries(b.titles)) {
          const val = String(v ?? "").trim().slice(0, 60);
          if (k in DEFAULT_MESSAGES && val && val !== MESSAGE_TITLES[k]) t[k] = val;
        }
        rows.push({ key: "titles", value: t });
      }
      if (b.richmenu) rows.push({ key: "richmenu", value: cleanRichMenu(b.richmenu) });
      if (b.sheets) {
        const raw = String(b.sheets.sheet_id || "").trim();
        const id = raw ? sheetIdFrom(raw) : "";
        if (raw && !id) throw new HttpError(400, "รหัสหรือลิงก์ Google Sheet ไม่ถูกต้อง");
        rows.push({ key: "sheets", value: { sheet_id: id, auto: ["off", "hourly", "daily"].includes(b.sheets.auto) ? b.sheets.auto : "off" } });
      }
      if (b.slip) {
        const mn = num(b.slip.min, "ยอดเติมขั้นต่ำ"), mx = num(b.slip.max, "ยอดเติมสูงสุด");
        if (mx > 0 && mn > mx) throw new HttpError(400, "ยอดเติมขั้นต่ำต้องไม่มากกว่าสูงสุด");
        rows.push({ key: "slip", value: { enabled: !!b.slip.enabled, in_groups: !!b.slip.in_groups, verify_receiver: b.slip.verify_receiver !== false, min: mn, max: mx } });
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
    if (path === "/richmenu/apply" && method === "POST") {
      const rows = await db.get("settings?key=in.(richmenu,richmenu_state,img_richmenu)&select=key,value");
      const g = (k) => rows.find((r2) => r2.key === k)?.value;
      const r = await applyRichMenu(env, cleanRichMenu(g("richmenu")), g("img_richmenu"), g("richmenu_state")?.id);
      if (r.ok) await db.upsert("settings", [{ key: "richmenu_state", value: { id: r.id, at: (/* @__PURE__ */ new Date()).toISOString() }, updated_at: (/* @__PURE__ */ new Date()).toISOString() }], "key");
      return json(r, r.ok ? 200 : 400);
    }
    if (path === "/richmenu" && method === "DELETE") {
      const st = await db.one("settings?key=eq.richmenu_state&select=value");
      await removeRichMenu(env, st?.value?.id);
      await db.remove("settings?key=eq.richmenu_state");
      return json({ ok: true });
    }
    if (path === "/sheets/sync" && method === "POST") {
      const row = await db.one("settings?key=eq.sheets&select=value");
      let r;
      try {
        r = await syncSheets(env, db, row?.value?.sheet_id);
      } catch (e) {
        r = { ok: false, error: e.message };
      }
      await db.upsert("settings", [{ key: "sheets_state", value: { at: (/* @__PURE__ */ new Date()).toISOString(), ok: r.ok, error: r.error, counts: r.counts }, updated_at: (/* @__PURE__ */ new Date()).toISOString() }], "key");
      return json(r, r.ok ? 200 : 400);
    }
    if (path === "/broadcasts" && method === "GET") {
      return json(await db.get("broadcasts?select=id,title,body,image_w,image_h,targets,send_at,status,result,sent_at,created_at,image_mime&order=send_at.desc&limit=100"));
    }
    if (path === "/broadcasts" && method === "POST") {
      const b = await request.json();
      const title = String(b.title || "").trim().slice(0, 100);
      const body = String(b.body || "").trim().slice(0, 2e3);
      if (!title) throw new HttpError(400, "ใส่ชื่อรายการ");
      if (!body && !b.image) throw new HttpError(400, "ใส่ข้อความหรือรูปอย่างน้อยหนึ่งอย่าง");
      const when = b.send_now ? /* @__PURE__ */ new Date() : new Date(b.send_at);
      if (isNaN(+when)) throw new HttpError(400, "เวลาส่งไม่ถูกต้อง");
      const t = {
        oa_all: !!b.targets?.oa_all,
        all_games: !!b.targets?.all_games,
        groups: (Array.isArray(b.targets?.groups) ? b.targets.groups : []).filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 50)
      };
      if (!t.oa_all && !t.all_games && !t.groups.length) throw new HttpError(400, "เลือกปลายทางอย่างน้อยหนึ่งแห่ง");
      const row = { title, body, targets: t, send_at: when.toISOString(), origin: url.origin, created_by: admin.email };
      if (b.image) {
        const mm = String(b.image).match(/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/);
        if (!mm) throw new HttpError(400, "ไฟล์ต้องเป็นรูป JPG หรือ PNG");
        if (mm[2].length > 13e5) throw new HttpError(400, "รูปใหญ่เกินไป (ไม่เกินประมาณ 950KB)");
        row.image_data = mm[2];
        row.image_mime = mm[1];
        row.image_w = Math.round(Number(b.w)) || 1;
        row.image_h = Math.round(Number(b.h)) || 1;
      }
      const [ins] = await db.insert("broadcasts", row);
      if (b.send_now) ctx?.waitUntil?.(runDueBroadcasts(env, db).catch((e) => console.error(e.message)));
      return json({ ok: true, id: ins.id });
    }
    if ((m = path.match(/^\/broadcasts\/(\d+)$/)) && method === "DELETE") {
      const r = await db.update(`broadcasts?id=eq.${m[1]}&status=in.(scheduled,failed,cancelled)`, { status: "cancelled" });
      return json({ ok: true, changed: r?.length || 0 });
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

// src/scheduled.js
async function runScheduled(env, now = /* @__PURE__ */ new Date()) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  const db = createDb(env);
  try {
    await runDueBroadcasts(env, db);
  } catch (e) {
    console.error("broadcast cron", e.message);
  }
  try {
    await autoSheets(env, db, now);
  } catch (e) {
    console.error("sheets cron", e.message);
  }
}
async function autoSheets(env, db, now = /* @__PURE__ */ new Date()) {
  const rows = await db.get("settings?key=in.(sheets,sheets_state)&select=key,value");
  const s = rows.find((r2) => r2.key === "sheets")?.value;
  const st = rows.find((r2) => r2.key === "sheets_state")?.value || {};
  if (!s?.sheet_id || !["hourly", "daily"].includes(s.auto)) return false;
  const last = Date.parse(st.at || 0) || 0;
  const th2 = new Date(now.getTime() + 7 * 36e5);
  const due = s.auto === "hourly" ? now - last >= 36e5 : th2.getUTCHours() === 4 && now - last >= 20 * 36e5;
  if (!due) return false;
  const r = await syncSheets(env, db, s.sheet_id).catch((e) => ({ ok: false, error: e.message }));
  await db.upsert("settings", [{ key: "sheets_state", value: { at: now.toISOString(), ok: r.ok, error: r.error, counts: r.counts }, updated_at: now.toISOString() }], "key");
  return true;
}

// src/linelogin.js
var te = new TextEncoder();
var b64u = (buf) => {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
var fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function hmacKey(env) {
  return crypto.subtle.importKey("raw", te.encode("reg:" + String(env.LINE_LOGIN_CHANNEL_SECRET)), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function signToken(env, payload, ttlSec) {
  const body = b64u(te.encode(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1e3) + ttlSec })));
  return `${body}.${b64u(await crypto.subtle.sign("HMAC", await hmacKey(env), te.encode(body)))}`;
}
async function verifyToken(env, token) {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig) return null;
  try {
    if (!await crypto.subtle.verify("HMAC", await hmacKey(env), fromB64u(sig), te.encode(body))) return null;
    const p = JSON.parse(new TextDecoder().decode(fromB64u(body)));
    return p.exp > Date.now() / 1e3 ? p : null;
  } catch {
    return null;
  }
}
var loginConfigured = (env) => !!(env.LINE_LOGIN_CHANNEL_ID && env.LINE_LOGIN_CHANNEL_SECRET);
var json2 = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
var page = (msg, status = 400) => new Response(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><body style="font-family:sans-serif;padding:24px;text-align:center"><h3>${msg}</h3>`, { status, headers: { "content-type": "text/html; charset=utf-8" } });
var digits = (s) => String(s ?? "").replace(/[\s-]/g, "");
async function handleLineLogin(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/line/, "");
  if (!loginConfigured(env)) return path === "/info" ? json2({ error: "ยังไม่ได้เปิดใช้การลงทะเบียนผ่าน LINE Login" }, 503) : page("ยังไม่ได้เปิดใช้การลงทะเบียนผ่าน LINE Login", 503);
  const redirectUri = `${url.origin}/api/line/callback`;
  if (path === "/login") {
    const state = await signToken(env, { n: crypto.randomUUID() }, 600);
    const q = new URLSearchParams({ response_type: "code", client_id: String(env.LINE_LOGIN_CHANNEL_ID).trim(), redirect_uri: redirectUri, state, scope: "profile openid" });
    return new Response(null, { status: 302, headers: { location: `https://access.line.me/oauth2/v2.1/authorize?${q}`, "set-cookie": `ls=${state}; Path=/api/line; Max-Age=600; HttpOnly; Secure; SameSite=Lax`, "cache-control": "no-store" } });
  }
  if (path === "/callback") {
    const state = url.searchParams.get("state") || "";
    const cookie = (request.headers.get("cookie") || "").match(/(?:^|;\s*)ls=([^;]+)/)?.[1];
    if (url.searchParams.get("error")) return Response.redirect(`${url.origin}/register#cancel`, 302);
    if (!state || state !== cookie || !await verifyToken(env, state)) return page("เซสชันหมดอายุ กรุณากลับไปกดลงทะเบียนใหม่อีกครั้ง");
    const code = url.searchParams.get("code");
    if (!code) return page("ไม่ได้รับรหัสจาก LINE");
    const tr = await fetch("https://api.line.me/oauth2/v2.1/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: String(env.LINE_LOGIN_CHANNEL_ID).trim(), client_secret: String(env.LINE_LOGIN_CHANNEL_SECRET).trim() })
    });
    const tok = await tr.json().catch(() => ({}));
    if (!tr.ok || !tok.access_token) return page("ล็อกอิน LINE ไม่สำเร็จ กรุณาลองใหม่");
    const pr = await fetch("https://api.line.me/v2/profile", { headers: { authorization: `Bearer ${tok.access_token}` } });
    const prof = await pr.json().catch(() => ({}));
    if (!pr.ok || !prof.userId) return page("อ่านโปรไฟล์ LINE ไม่สำเร็จ");
    const t = await signToken(env, { u: prof.userId, n: prof.displayName || "", p: prof.pictureUrl || "" }, 1800);
    return new Response(null, { status: 302, headers: { location: `${url.origin}/register#t=${t}`, "set-cookie": "ls=; Path=/api/line; Max-Age=0", "cache-control": "no-store" } });
  }
  const db = createDb(env);
  if (path === "/info" && request.method === "GET") {
    const p = await verifyToken(env, url.searchParams.get("t"));
    if (!p) return json2({ error: "หมดอายุ กรุณาเข้าสู่ระบบ LINE ใหม่" }, 401);
    const s = await loadSettings(db);
    const sources = Array.isArray(s.register?.sources) && s.register.sources.length ? s.register.sources : DEFAULT_SOURCES;
    const m = await db.one(`members?line_user_id=eq.${encodeURIComponent(p.u)}&select=member_no`);
    return json2({ name: p.n, picture: p.p, banks: BANKS, sources, existing: m?.member_no || null });
  }
  if (path === "/register" && request.method === "POST") {
    const b = await request.json().catch(() => ({}));
    const p = await verifyToken(env, b.t);
    if (!p) return json2({ error: "หมดอายุ กรุณาเข้าสู่ระบบ LINE ใหม่" }, 401);
    const realName = String(b.real_name ?? "").trim().replace(/\s+/g, " ");
    const bank = String(b.bank ?? "").trim();
    const acct = digits(b.account);
    const src = String(b.source ?? "").trim();
    const s = await loadSettings(db);
    const sources = Array.isArray(s.register?.sources) && s.register.sources.length ? s.register.sources : DEFAULT_SOURCES;
    if (realName.length < 3 || realName.length > 100 || !realName.includes(" ")) return json2({ error: "กรอกชื่อและนามสกุล (เว้นวรรคระหว่างชื่อกับนามสกุล)" }, 400);
    if (!BANKS.includes(bank)) return json2({ error: "เลือกธนาคาร" }, 400);
    if (!/^\d{6,20}$/.test(acct)) return json2({ error: "เลขบัญชีต้องเป็นตัวเลข 6-20 หลัก" }, 400);
    if (src && !sources.includes(src)) return json2({ error: "ตัวเลือกไม่ถูกต้อง" }, 400);
    const ex = await db.one(`members?line_user_id=eq.${encodeURIComponent(p.u)}&select=member_no`);
    if (ex) return json2({ ok: true, existing: true, member_no: ex.member_no });
    let row;
    try {
      [row] = await db.insert("members", {
        line_user_id: p.u,
        line_display_name: p.n || null,
        line_picture_url: p.p || null,
        profile_synced_at: (/* @__PURE__ */ new Date()).toISOString(),
        real_name: realName,
        bank_name: bank,
        bank_account: acct,
        source: src || null
      });
    } catch (e) {
      const again = await db.one(`members?line_user_id=eq.${encodeURIComponent(p.u)}&select=member_no`);
      if (again) return json2({ ok: true, existing: true, member_no: again.member_no });
      throw e;
    }
    await db.insert("notifications", { kind: "member", title: `สมาชิกใหม่ ID ${row.member_no}`, body: `${realName} (${bank})${src ? ` · รู้จักผ่าน ${src}` : ""}`, data: { member_id: row.id } }).catch(() => {
    });
    try {
      await push(env, p.u, render(messagesFrom(s).register_ok, { name: p.n || realName, id: row.member_no }));
    } catch {
    }
    return json2({ ok: true, member_no: row.member_no });
  }
  return json2({ error: "not found" }, 404);
}

// src/web.generated.js
var WEB = { "/": { "type": "text/html; charset=utf-8", "body": '<!doctype html>\n<html lang="th">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="robots" content="noindex, nofollow">\n  <title>เสือมังกร แอดมิน</title>\n  <link rel="stylesheet" href="/style.css">\n</head>\n<body>\n  <div id="login" class="login hidden">\n    <form id="loginForm" class="card login-card">\n      <h1>🐯 เสือมังกร 🐉</h1>\n      <p class="muted">เข้าสู่ระบบแอดมิน</p>\n      <label>อีเมล<input name="email" type="email" autocomplete="username" required></label>\n      <label>รหัสผ่าน<input name="password" type="password" autocomplete="current-password" required></label>\n      <p id="loginError" class="error"></p>\n      <button class="btn primary" type="submit">เข้าสู่ระบบ</button>\n    </form>\n  </div>\n\n  <div id="app" class="app hidden">\n    <aside class="side">\n      <div class="brand">🐯 เสือมังกร 🐉</div>\n      <nav id="nav"></nav>\n      <div class="side-foot">\n        <span id="who" class="muted"></span>\n        <button id="logout" class="btn small">ออกจากระบบ</button>\n      </div>\n    </aside>\n    <main class="main">\n      <header class="top">\n        <h2 id="title"></h2>\n        <button id="mute" class="btn bell" title="เสียงแจ้งเตือน">🔊</button>\n        <button id="bell" class="btn bell" title="แจ้งเตือน">🔔<span id="bellCount" class="badge hidden">0</span></button>\n      </header>\n      <div id="soundHint" class="hint-bar hidden">🔇 เบราว์เซอร์ยังไม่อนุญาตให้เล่นเสียง — คลิกที่ไหนก็ได้ในหน้านี้หนึ่งครั้งเพื่อเปิดเสียงแจ้งเตือน</div>\n      <div id="notifPanel" class="notif hidden"></div>\n      <section id="view"></section>\n    </main>\n  </div>\n\n  <div id="modalRoot"></div>\n  <div id="toasts"></div>\n  <script src="/app.js" type="module"></script>\n</body>\n</html>\n' }, "/index.html": { "type": "text/html; charset=utf-8", "body": '<!doctype html>\n<html lang="th">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="robots" content="noindex, nofollow">\n  <title>เสือมังกร แอดมิน</title>\n  <link rel="stylesheet" href="/style.css">\n</head>\n<body>\n  <div id="login" class="login hidden">\n    <form id="loginForm" class="card login-card">\n      <h1>🐯 เสือมังกร 🐉</h1>\n      <p class="muted">เข้าสู่ระบบแอดมิน</p>\n      <label>อีเมล<input name="email" type="email" autocomplete="username" required></label>\n      <label>รหัสผ่าน<input name="password" type="password" autocomplete="current-password" required></label>\n      <p id="loginError" class="error"></p>\n      <button class="btn primary" type="submit">เข้าสู่ระบบ</button>\n    </form>\n  </div>\n\n  <div id="app" class="app hidden">\n    <aside class="side">\n      <div class="brand">🐯 เสือมังกร 🐉</div>\n      <nav id="nav"></nav>\n      <div class="side-foot">\n        <span id="who" class="muted"></span>\n        <button id="logout" class="btn small">ออกจากระบบ</button>\n      </div>\n    </aside>\n    <main class="main">\n      <header class="top">\n        <h2 id="title"></h2>\n        <button id="mute" class="btn bell" title="เสียงแจ้งเตือน">🔊</button>\n        <button id="bell" class="btn bell" title="แจ้งเตือน">🔔<span id="bellCount" class="badge hidden">0</span></button>\n      </header>\n      <div id="soundHint" class="hint-bar hidden">🔇 เบราว์เซอร์ยังไม่อนุญาตให้เล่นเสียง — คลิกที่ไหนก็ได้ในหน้านี้หนึ่งครั้งเพื่อเปิดเสียงแจ้งเตือน</div>\n      <div id="notifPanel" class="notif hidden"></div>\n      <section id="view"></section>\n    </main>\n  </div>\n\n  <div id="modalRoot"></div>\n  <div id="toasts"></div>\n  <script src="/app.js" type="module"></script>\n</body>\n</html>\n' }, "/style.css": { "type": "text/css; charset=utf-8", "body": ':root {\n  --bg: #f4f2ee; --panel: #ffffff; --ink: #1f1d1a; --muted: #77716a; --line: #e4dfd7;\n  --accent: #b3261e; --accent-ink: #ffffff; --gold: #b9842a;\n  --ok: #1f7a4d; --warn: #b9842a; --bad: #b3261e; --soft: #f0ece5;\n  --radius: 10px; --shadow: 0 1px 2px rgba(0,0,0,.06), 0 4px 14px rgba(0,0,0,.05);\n}\n@media (prefers-color-scheme: dark) {\n  :root {\n    --bg: #151412; --panel: #1f1d1a; --ink: #f0ece5; --muted: #a39c92; --line: #34312c;\n    --accent: #e0584f; --accent-ink: #1a0b0a; --gold: #d9a74a; --soft: #2a2723;\n    --ok: #4cc58a; --warn: #d9a74a; --bad: #ef7a72; --shadow: none;\n  }\n}\n* { box-sizing: border-box; }\nhtml, body { margin: 0; }\nbody { background: var(--bg); color: var(--ink); font: 15px/1.5 "Sarabun", "Noto Sans Thai", system-ui, -apple-system, "Segoe UI", sans-serif; }\n.hidden { display: none !important; }\n.muted { color: var(--muted); }\n.error { color: var(--bad); min-height: 1.2em; margin: 0; }\n.num { text-align: right; font-variant-numeric: tabular-nums; }\n\n/* layout */\n.app { display: grid; grid-template-columns: 220px 1fr; min-height: 100vh; }\n.side { background: var(--panel); border-right: 1px solid var(--line); padding: 16px 12px; display: flex; flex-direction: column; gap: 8px; position: sticky; top: 0; height: 100vh; }\n.brand { font-weight: 700; font-size: 18px; padding: 4px 8px 12px; }\n#nav { display: flex; flex-direction: column; gap: 2px; flex: 1; }\n#nav a { display: flex; align-items: center; gap: 8px; padding: 9px 10px; border-radius: 8px; color: var(--ink); text-decoration: none; }\n#nav a:hover { background: var(--soft); }\n#nav a.on { background: var(--accent); color: var(--accent-ink); }\n#nav .badge { margin-left: auto; }\n.side-foot { display: flex; flex-direction: column; gap: 6px; font-size: 13px; padding: 8px; }\n.main { padding: 20px 24px 60px; min-width: 0; }\n.top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }\n.top h2 { margin: 0; font-size: 22px; }\n\n/* components */\n.card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 16px; box-shadow: var(--shadow); }\n.grid { display: grid; gap: 12px; }\n.stats { grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); margin-bottom: 16px; }\n.stat .k { color: var(--muted); font-size: 13px; }\n.stat .v { font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; }\n.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }\n.row.between { justify-content: space-between; }\n.spacer { height: 12px; }\nh3 { margin: 0 0 10px; font-size: 16px; }\n\n.btn { font: inherit; border: 1px solid var(--line); background: var(--panel); color: var(--ink); padding: 8px 14px; border-radius: 8px; cursor: pointer; }\n.btn:hover { background: var(--soft); }\n.btn.primary { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }\n.btn.primary:hover { filter: brightness(1.08); }\n.btn.ok { background: var(--ok); color: #fff; border-color: var(--ok); }\n.btn.danger { color: var(--bad); border-color: var(--bad); }\n.btn.small { padding: 4px 10px; font-size: 13px; }\n.btn:disabled { opacity: .5; cursor: default; }\n.bell { position: relative; }\n.badge { background: var(--accent); color: var(--accent-ink); border-radius: 999px; font-size: 11px; padding: 1px 7px; font-weight: 700; }\n.bell .badge { position: absolute; top: -6px; right: -6px; }\n\ninput, select, textarea { font: inherit; color: var(--ink); background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; width: 100%; }\ntextarea { min-height: 84px; resize: vertical; }\ninput:focus, select:focus, textarea:focus { outline: 2px solid var(--gold); outline-offset: 0; }\nlabel { display: block; font-size: 13px; color: var(--muted); margin-bottom: 10px; }\nlabel input, label select, label textarea { margin-top: 4px; color: var(--ink); font-size: 15px; }\nlabel.check { display: flex; align-items: center; gap: 8px; color: var(--ink); }\nlabel.check input { width: auto; margin: 0; }\n\n.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); }\ntable { width: 100%; border-collapse: collapse; }\nth, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--line); vertical-align: top; }\nth { font-size: 12px; color: var(--muted); font-weight: 600; background: var(--soft); white-space: nowrap; }\ntr:last-child td { border-bottom: none; }\ntr.click { cursor: pointer; }\ntr.click:hover td { background: var(--soft); }\n.empty { padding: 28px; text-align: center; color: var(--muted); }\n\n.pill { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; background: var(--soft); }\n.pill.ok { background: color-mix(in srgb, var(--ok) 18%, transparent); color: var(--ok); }\n.pill.warn { background: color-mix(in srgb, var(--warn) 20%, transparent); color: var(--warn); }\n.pill.bad { background: color-mix(in srgb, var(--bad) 16%, transparent); color: var(--bad); }\n.pos { color: var(--ok); font-weight: 600; }\n.neg { color: var(--bad); font-weight: 600; }\n.tabs { display: flex; gap: 4px; margin-bottom: 12px; flex-wrap: wrap; }\n.tabs button { font: inherit; border: 1px solid var(--line); background: var(--panel); color: var(--ink); padding: 6px 14px; border-radius: 999px; cursor: pointer; }\n.tabs button.on { background: var(--ink); color: var(--bg); border-color: var(--ink); }\n.form-grid { display: grid; gap: 0 12px; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); }\n.hint { font-size: 12px; color: var(--muted); margin-top: 2px; }\n.copy { font-family: ui-monospace, Menlo, monospace; background: var(--soft); padding: 2px 6px; border-radius: 6px; user-select: all; }\n\n/* login */\n.login { min-height: 100vh; display: grid; place-items: center; padding: 16px; }\n.login-card { width: min(380px, 100%); }\n.login-card h1 { margin: 0 0 2px; font-size: 24px; }\n.login-card .btn { width: 100%; }\n\n/* modal / toast / notif */\n#modalRoot .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: grid; place-items: center; padding: 16px; z-index: 50; }\n.modal { width: min(560px, 100%); max-height: 92vh; overflow: auto; background: var(--panel); border-radius: 14px; padding: 20px; border: 1px solid var(--line); }\n.modal.wide { width: min(900px, 100%); }\n.modal h3 { font-size: 18px; }\n.modal .actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 8px; flex-wrap: wrap; }\n#toasts { position: fixed; right: 16px; bottom: 16px; display: flex; flex-direction: column; gap: 8px; z-index: 80; }\n.toast { background: var(--ink); color: var(--bg); padding: 10px 16px; border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,.25); max-width: 340px; }\n.toast.bad { background: var(--bad); color: #fff; }\n.notif { position: absolute; right: 24px; top: 64px; width: min(380px, calc(100vw - 32px)); z-index: 40; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,.2); max-height: 70vh; overflow: auto; }\n.notif .item { padding: 10px 14px; border-bottom: 1px solid var(--line); cursor: pointer; }\n.notif .item.unread { background: color-mix(in srgb, var(--gold) 12%, transparent); }\n.notif .item:hover { background: var(--soft); }\n.notif .head { padding: 10px 14px; display: flex; justify-content: space-between; align-items: center; font-weight: 600; }\n.main { position: relative; }\n\n@media (max-width: 760px) {\n  .app { grid-template-columns: 1fr; align-content: start; }\n  .side { position: static; height: auto; flex-direction: row; flex-wrap: wrap; align-items: center; padding: 8px; border-right: none; border-bottom: 1px solid var(--line); }\n  .brand { padding: 4px 8px; }\n  #nav { flex-direction: row; flex-wrap: wrap; flex: 1 1 100%; order: 3; }\n  #nav a { padding: 6px 10px; }\n  .side-foot { flex-direction: row; align-items: center; margin-left: auto; padding: 0; }\n  .main { padding: 14px 12px 60px; }\n  .notif { right: 12px; }\n}\n\n.check{display:flex;align-items:center;gap:8px;margin:6px 0;font-weight:400}\n.check input{width:auto}\n.hint-bar{background:#fff4d6;color:#7a5200;padding:8px 14px;font-size:13px;border-bottom:1px solid #f0d58a;cursor:pointer}\n@media (prefers-color-scheme: dark){.hint-bar{background:#4a3a10;color:#ffd77a;border-color:#6b5420}}\n.snd-row{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--line,#e5e7eb)}\n.snd-row .check{min-width:150px;margin:0}\n.snd-row .vol{display:flex;align-items:center;gap:6px;font-size:13px}\n.imgbox{display:flex;flex-direction:column;gap:8px}.imgbox img{max-width:100%;max-height:200px;object-fit:contain;border-radius:8px;border:1px solid var(--line,#e5e7eb)}\n.theme-prev{margin-top:10px;padding:14px;border-radius:12px;max-width:300px;line-height:1.6}input[type=color]{padding:0;height:36px;width:64px}\n.stylegrid{overflow-x:auto}.sg-head,.sg-row{display:grid;grid-template-columns:150px repeat(6,52px) 90px 90px;gap:8px;align-items:center;min-width:760px;padding:6px 0}.sg-head{font-size:12px;color:#888}.sg-row{border-top:1px solid var(--line,#e5e7eb)}\n.sg-head,.sg-row{grid-template-columns:150px repeat(7,52px) 90px 80px 90px!important;min-width:900px!important}\n.rm-grid{display:grid;gap:8px;margin:12px 0}.rm-cell{display:flex;flex-direction:column;gap:4px;border:1px solid var(--line,#e5e7eb);border-radius:8px;padding:8px}\n.hidden{display:none!important}h4{margin:14px 0 6px}\n.lim-row{display:grid;grid-template-columns:90px 1fr 1fr;gap:8px;align-items:center;padding:6px 0;min-width:300px}.lim-head{font-size:12px;color:#888}\n.msgbox{display:grid;grid-template-columns:1fr minmax(200px,300px);gap:14px;padding:12px 0;border-top:1px solid var(--line,#e5e7eb)}\n.msgedit{display:flex;flex-direction:column;gap:6px}.msgedit label{margin:0}.msgedit textarea{min-height:70px}\n.pv-card{border-radius:14px;overflow:hidden;box-shadow:0 1px 6px #0003;max-width:300px}.pv-head{padding:10px;text-align:center;font-weight:700}.pv-body{padding:12px;white-space:pre-wrap;word-break:break-word}\n.pv-text{background:#e9ecef;color:#212529;padding:10px 12px;border-radius:14px;max-width:300px;white-space:pre-wrap;word-break:break-word}\n@media(max-width:760px){.msgbox{grid-template-columns:1fr}}\n' }, "/app.js": { "type": "text/javascript; charset=utf-8", "body": '// เว็บแอดมิน (ไม่มี dependency) — เรียก /api/* ของ Worker\nconst $ = (s, el = document) => el.querySelector(s);\nconst esc = (s) => String(s ?? "").replace(/[&<>"\']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", \'"\': "&quot;", "\'": "&#39;" }[c]));\nconst fmt = (n) => {\n  const v = Number(n);\n  if (!Number.isFinite(v)) return "-";\n  return v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });\n};\nconst dt = (s) => (s ? new Date(s).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" }) : "-");\nconst nameOf = (m) => m?.line_display_name || m?.real_name || m?.member_no || "-";\n\nconst TX_TH = {\n  topup: "เติมเครดิต", slip_topup: "เติมจากสลิป", deduct: "หักเครดิต", bet: "เดิมพัน", refund: "คืนเดิมพัน",\n  win: "ชนะ", withdraw: "ถอน", withdraw_refund: "คืนเครดิตถอน",\n};\nconst TYPE_TH = { tiger: "เสือ", dragon: "มังกร", pair: "คู่", tie: "เสมอ" };\nconst RESULT_TH = { มค: "มังกร+คู่", สค: "เสือ+คู่", เสมอ: "เสมอ+คู่", ส: "เสือ", ม: "มังกร" };\nconst ROUND_TH = { open: "เปิดรับ", closed: "ปิดรับ", settled: "สรุปแล้ว" };\n\n// ---------- storage / auth ----------\nconst store = {\n  get(k) { try { return localStorage.getItem(k); } catch { return null; } },\n  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } },\n};\nlet auth = { access: store.get("at"), refresh: store.get("rt"), email: store.get("em") };\nconst saveAuth = (a) => { auth = a; store.set("at", a.access); store.set("rt", a.refresh); store.set("em", a.email); };\n\nasync function api(path, { method = "GET", body } = {}, retry = true) {\n  const res = await fetch("/api" + path, {\n    method,\n    headers: { "Content-Type": "application/json", ...(auth.access ? { Authorization: `Bearer ${auth.access}` } : {}) },\n    body: body === undefined ? undefined : JSON.stringify(body),\n  });\n  if (res.status === 401 && retry && auth.refresh) {\n    const r = await fetch("/api/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: auth.refresh }) });\n    if (r.ok) {\n      const d = await r.json();\n      saveAuth({ ...auth, access: d.access_token, refresh: d.refresh_token });\n      return api(path, { method, body }, false);\n    }\n  }\n  if (res.status === 401) { logout(); throw new Error("หมดเวลา กรุณาล็อกอินใหม่"); }\n  const data = await res.json().catch(() => ({}));\n  if (!res.ok) throw new Error(data.error || `error ${res.status}`);\n  return data;\n}\n\nfunction logout() {\n  saveAuth({ access: null, refresh: null, email: null });\n  stopTimers();\n  $("#app").classList.add("hidden");\n  $("#login").classList.remove("hidden");\n}\n\n// ---------- ui helpers ----------\nfunction toast(msg, bad = false) {\n  const el = document.createElement("div");\n  el.className = "toast" + (bad ? " bad" : "");\n  el.textContent = msg;\n  $("#toasts").append(el);\n  setTimeout(() => el.remove(), bad ? 6000 : 3500);\n}\nconst guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };\n\nfunction modal(html, { wide = false } = {}) {\n  const root = $("#modalRoot");\n  root.innerHTML = `<div class="backdrop"><div class="modal ${wide ? "wide" : ""}">${html}</div></div>`;\n  const close = () => { root.innerHTML = ""; };\n  $(".backdrop", root).addEventListener("mousedown", (e) => { if (e.target.classList.contains("backdrop")) close(); });\n  return { el: $(".modal", root), close };\n}\nconst confirmBox = (text) => window.confirm(text);\n\nfunction table(heads, rows, { empty = "ไม่มีข้อมูล", clickable = false } = {}) {\n  if (!rows.length) return `<div class="table-wrap"><div class="empty">${esc(empty)}</div></div>`;\n  return `<div class="table-wrap"><table><thead><tr>${heads.map((h) => `<th class="${h.num ? "num" : ""}">${esc(h.t ?? h)}</th>`).join("")}</tr></thead>\n  <tbody>${rows.map((r) => `<tr class="${clickable ? "click" : ""}" ${r.attrs || ""}>${r.cells.map((c, i) => `<td class="${heads[i]?.num ? "num" : ""}">${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;\n}\n\nconst pill = (t, kind = "") => `<span class="pill ${kind}">${esc(t)}</span>`;\nconst money = (n, signed = false) => {\n  const v = Number(n);\n  const cls = signed ? (v >= 0 ? "pos" : "neg") : "";\n  return `<span class="${cls}">${signed && v > 0 ? "+" : ""}${fmt(v)}</span>`;\n};\n\n// ---------- pages ----------\nconst PAGES = [\n  { id: "dashboard", t: "ภาพรวม", icon: "📊" },\n  { id: "members", t: "สมาชิก", icon: "👥" },\n  { id: "withdrawals", t: "รายการถอน", icon: "💸" },\n  { id: "rounds", t: "รอบและเดิมพัน", icon: "🎲" },\n  { id: "groups", t: "กลุ่ม", icon: "💬" },\n  { id: "transactions", t: "ธุรกรรม", icon: "🧾" },\n  { id: "notifications", t: "แจ้งเตือนและเสียง", icon: "🔔" },\n  { id: "settings", t: "ตั้งค่า", icon: "⚙️" },\n];\nlet timers = [];\nconst stopTimers = () => { timers.forEach(clearInterval); timers = []; };\n\nasync function pageDashboard(view) {\n  const render = async () => {\n    const d = await api("/dashboard");\n    view.innerHTML = `\n      <div class="grid stats">\n        <div class="card stat"><div class="k">สมาชิก</div><div class="v">${fmt(d.members)}</div></div>\n        <div class="card stat"><div class="k">เครดิตคงเหลือรวม</div><div class="v">${fmt(d.total_credit)}</div></div>\n        <div class="card stat"><div class="k">เติมวันนี้</div><div class="v">${fmt(d.today_topup)}</div></div>\n        <div class="card stat"><div class="k">ถอนสำเร็จวันนี้</div><div class="v">${fmt(d.today_withdraw)}</div></div>\n        <div class="card stat"><div class="k">ถอนรอดำเนินการ</div><div class="v">${fmt(d.pending_count)} <span class="muted" style="font-size:14px">(${fmt(d.pending_amount)})</span></div></div>\n      </div>\n      <h3>รอบที่กำลังเล่น</h3>\n      ${table(["กลุ่ม", "รอบ", "สถานะ", "ผล", { t: "ยอดเดิมพันรวม", num: true }],\n        d.active_rounds.map((r) => ({ cells: [esc(r.group || "-"), `#${r.round_number}`, pill(ROUND_TH[r.status], r.status === "open" ? "ok" : "warn"), esc(r.result || "-"), fmt(r.bet_total)] })),\n        { empty: "ไม่มีรอบที่เปิดอยู่" })}\n      <div class="spacer"></div>\n      <h3>รายการถอนรอดำเนินการ</h3>\n      ${table(["#", "เวลา", "สมาชิก", { t: "จำนวน", num: true }],\n        d.pending.map((w) => ({ cells: [w.id, dt(w.created_at), esc(nameOf(w.members)), fmt(w.amount)] })),\n        { empty: "ไม่มีรายการค้าง" })}\n      ${d.pending_count ? `<p><a href="#/withdrawals">ไปหน้ารายการถอน →</a></p>` : ""}`;\n  };\n  await render();\n  timers.push(setInterval(guard(render), 20000));\n}\n\n// ----- สมาชิก -----\nasync function pageMembers(view) {\n  view.innerHTML = `\n    <div class="row between" style="margin-bottom:12px">\n      <input id="q" placeholder="ค้นหา ID / ชื่อ / เลขบัญชี" style="max-width:320px">\n      <button class="btn primary" id="addMember">+ ลงทะเบียนสมาชิก</button>\n    </div>\n    <div id="list"></div>`;\n  const load = guard(async () => {\n    const q = $("#q").value.trim();\n    const rows = await api(`/members?q=${encodeURIComponent(q)}`);\n    $("#list").innerHTML = table(\n      ["ID", "ชื่อไลน์", "ชื่อจริง", "ธนาคาร / เลขบัญชี", { t: "เครดิต", num: true }, "สถานะ"],\n      rows.map((m) => ({\n        attrs: `data-id="${m.id}"`,\n        cells: [\n          `<b>${esc(m.member_no)}</b>`,\n          esc(m.line_display_name || "—") + (m.line_user_id ? "" : ` ${pill("ยังไม่ผูกไลน์", "warn")}`),\n          esc(m.real_name || "-"),\n          `${esc(m.bank_name || "-")}<br><span class="muted">${esc(m.bank_account || "-")}</span>`,\n          fmt(m.credit),\n          [m.is_admin ? pill("แอดมิน", "warn") : "", m.status === "suspended" ? pill("ระงับ", "bad") : ""].join(" "),\n        ],\n      })),\n      { clickable: true, empty: "ไม่พบสมาชิก" }\n    );\n    $("#list").onclick = (e) => {\n      const tr = e.target.closest("tr[data-id]");\n      if (tr) openMember(rows.find((r) => r.id === tr.dataset.id), load);\n    };\n  });\n  let t;\n  $("#q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(load, 250); });\n  $("#addMember").onclick = () => addMemberModal(load);\n  await load();\n}\n\nfunction addMemberModal(done) {\n  const { el, close } = modal(`\n    <h3>ลงทะเบียนสมาชิก</h3>\n    <form id="f">\n      <label>ชื่อจริง นามสกุล<input name="real_name" required></label>\n      <div class="form-grid">\n        <label>ธนาคาร<input name="bank_name" required></label>\n        <label>เลขบัญชี<input name="bank_account" inputmode="numeric" required></label>\n      </div>\n      <label>ชื่อไลน์ (ไม่บังคับ — ถ้าผูกไลน์แล้วจะอัปเดตเอง)<input name="line_display_name"></label>\n      <p class="hint">หลังสร้าง ให้กดสร้าง "รหัสผูกไลน์" ในหน้าสมาชิก แล้วให้ลูกค้าพิมพ์ <b>ผูก 123456</b> ในแชท OA</p>\n      <div class="actions"><button type="button" class="btn" id="cancel">ยกเลิก</button><button class="btn primary">บันทึก</button></div>\n    </form>`);\n  $("#cancel", el).onclick = close;\n  $("#f", el).onsubmit = guard(async (e) => {\n    e.preventDefault();\n    const body = Object.fromEntries(new FormData(e.target));\n    const m = await api("/members", { method: "POST", body });\n    toast(`สร้างสมาชิก ID ${m.member_no} แล้ว`);\n    close();\n    done();\n  });\n}\n\nfunction openMember(m, done) {\n  let tab = "info";\n  const { el, close } = modal(`<div id="mbody"></div>`, { wide: true });\n  const body = $("#mbody", el);\n\n  const draw = guard(async () => {\n    const tabs = [["info", "ข้อมูล"], ["credit", "เติม/หักเครดิต"], ["topups", "ประวัติเติม"], ["wd", "ประวัติถอน"], ["all", "ธุรกรรมทั้งหมด"]];\n    const head = `\n      <div class="row between"><h3>ID ${esc(m.member_no)} — ${esc(nameOf(m))}</h3><button class="btn small" id="x">ปิด</button></div>\n      <p class="muted">เครดิตคงเหลือ <b style="color:var(--ink);font-size:18px">${fmt(m.credit)}</b></p>\n      <div class="tabs">${tabs.map(([k, t]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${t}</button>`).join("")}</div>\n      <div id="tabbody"></div>`;\n    body.innerHTML = head;\n    $("#x", body).onclick = close;\n    body.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; draw(); }));\n    const tb = $("#tabbody", body);\n\n    if (tab === "info") {\n      tb.innerHTML = `\n        <form id="f">\n          <div class="form-grid">\n            <label>ชื่อจริง<input name="real_name" value="${esc(m.real_name)}"></label>\n            <label>ธนาคาร<input name="bank_name" value="${esc(m.bank_name)}"></label>\n            <label>เลขบัญชี<input name="bank_account" inputmode="numeric" value="${esc(m.bank_account)}"></label>\n            <label>ชื่อไลน์<input name="line_display_name" value="${esc(m.line_display_name)}"></label>\n          </div>\n          <div class="row" style="margin-bottom:12px">\n            <label class="check"><input type="checkbox" name="is_admin" ${m.is_admin ? "checked" : ""}> เป็นแอดมินในไลน์ (สั่ง O X ผล Y เติม/หักเครดิตได้)</label>\n            <label class="check"><input type="checkbox" name="suspended" ${m.status === "suspended" ? "checked" : ""}> ระงับบัญชี</label>\n          </div>\n          <div class="row"><button class="btn primary">บันทึก</button>\n            <button type="button" class="btn" id="code">สร้างรหัสผูกไลน์</button>\n            <span id="codeOut"></span></div>\n          <p class="hint">${m.line_user_id ? "ผูกไลน์แล้ว (สร้างรหัสใหม่ได้ถ้าสมาชิกเปลี่ยนบัญชีไลน์)" : "ยังไม่ได้ผูกไลน์"}</p>\n        </form>`;\n      $("#f", tb).onsubmit = guard(async (e) => {\n        e.preventDefault();\n        const f = new FormData(e.target);\n        const patch = {\n          real_name: f.get("real_name"), bank_name: f.get("bank_name"), bank_account: f.get("bank_account"),\n          line_display_name: f.get("line_display_name"), is_admin: f.get("is_admin") === "on",\n          status: f.get("suspended") === "on" ? "suspended" : "active",\n        };\n        Object.assign(m, await api(`/members/${m.id}`, { method: "PATCH", body: patch }));\n        toast("บันทึกแล้ว");\n        done();\n        draw();\n      });\n      $("#code", tb).onclick = guard(async () => {\n        const r = await api(`/members/${m.id}/link-code`, { method: "POST" });\n        $("#codeOut", tb).innerHTML = `ให้ลูกค้าพิมพ์ใน OA: <span class="copy">ผูก ${esc(r.code)}</span> (หมดอายุ ${dt(r.expires)})`;\n      });\n    }\n\n    if (tab === "credit") {\n      tb.innerHTML = `\n        <form id="f">\n          <div class="form-grid">\n            <label>การทำรายการ<select name="op"><option value="add">เติมเครดิต</option><option value="sub">หักเครดิต</option></select></label>\n            <label>จำนวน<input name="amount" type="number" min="0.01" step="0.01" required></label>\n          </div>\n          <label>หมายเหตุ (ไม่บังคับ)<input name="note" maxlength="200"></label>\n          <label class="check"><input type="checkbox" name="notify" checked> แจ้งในกลุ่มไลน์ที่สมาชิกใช้ล่าสุด</label>\n          <button class="btn primary">ยืนยัน</button>\n        </form>`;\n      $("#f", tb).onsubmit = guard(async (e) => {\n        e.preventDefault();\n        const f = new FormData(e.target);\n        if (!confirmBox(`ยืนยัน${f.get("op") === "add" ? "เติม" : "หัก"}เครดิต ${f.get("amount")} ให้ ${nameOf(m)} ?`)) return;\n        const r = await api(`/members/${m.id}/credit`, {\n          method: "POST",\n          body: { op: f.get("op"), amount: Number(f.get("amount")), note: f.get("note"), notify: f.get("notify") === "on" },\n        });\n        m.credit = r.credit;\n        toast(`สำเร็จ เครดิตคงเหลือ ${fmt(r.credit)}` + (f.get("notify") === "on" && !r.notified ? " (ยังไม่ได้แจ้งในไลน์: ไม่มีกลุ่มล่าสุด)" : ""));\n        done();\n        draw();\n      });\n    }\n\n    if (["topups", "wd", "all"].includes(tab)) {\n      tb.innerHTML = `<div class="empty">กำลังโหลด…</div>`;\n      const h = await api(`/members/${m.id}/history`);\n      if (tab === "topups") {\n        const rows = h.transactions.filter((t) => ["topup", "slip_topup", "deduct"].includes(t.type));\n        tb.innerHTML = table(["เวลา", "รายการ", { t: "จำนวน", num: true }, { t: "คงเหลือ", num: true }, "โดย", "หมายเหตุ"],\n          rows.map((t) => ({ cells: [dt(t.created_at), TX_TH[t.type], money(t.amount, true), fmt(t.balance_after), esc(t.created_by || "-"), esc(t.note || "")] })), { empty: "ยังไม่มีประวัติเติม" });\n      } else if (tab === "wd") {\n        tb.innerHTML = table(["#", "เวลา", { t: "จำนวน", num: true }, "สถานะ", "ดำเนินการเมื่อ", "โดย"],\n          h.withdrawals.map((w) => ({ cells: [w.id, dt(w.created_at), fmt(w.amount), wdPill(w.status), dt(w.resolved_at), esc(w.resolved_by || "-")] })), { empty: "ยังไม่มีประวัติถอน" });\n      } else {\n        tb.innerHTML = table(["เวลา", "รายการ", { t: "จำนวน", num: true }, { t: "คงเหลือ", num: true }, "หมายเหตุ"],\n          h.transactions.map((t) => ({ cells: [dt(t.created_at), TX_TH[t.type] || t.type, money(t.amount, true), fmt(t.balance_after), esc(t.note || "")] })), { empty: "ไม่มีธุรกรรม" });\n      }\n    }\n  });\n  draw();\n}\n\n// ----- ถอน -----\nconst wdPill = (s) => (s === "pending" ? pill("รอดำเนินการ", "warn") : s === "done" ? pill("ยืนยันแล้ว", "ok") : pill("ยกเลิก", "bad"));\n\nasync function pageWithdrawals(view) {\n  let status = "pending";\n  view.innerHTML = `<div class="tabs" id="tabs"></div><div id="list"></div>`;\n  const load = guard(async () => {\n    $("#tabs").innerHTML = [["pending", "รอดำเนินการ"], ["done", "ยืนยันแล้ว"], ["cancelled", "ยกเลิก"], ["all", "ทั้งหมด"]]\n      .map(([k, t]) => `<button data-s="${k}" class="${k === status ? "on" : ""}">${t}</button>`).join("");\n    $("#tabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { status = b.dataset.s; load(); }));\n    const rows = await api(`/withdrawals?status=${status}`);\n    $("#list").innerHTML = table(\n      ["#", "เวลา", "สมาชิก", "ชื่อจริง", "ธนาคาร", "เลขบัญชี", { t: "จำนวน", num: true }, "สถานะ", ""],\n      rows.map((w) => {\n        const s = w.snapshot || {};\n        const m = w.members || {};\n        return { cells: [\n          w.id, dt(w.created_at),\n          `${esc(m.line_display_name || s.line_name || "-")}<br><span class="muted">ID ${esc(m.member_no || s.member_no)}</span>`,\n          esc(s.real_name || m.real_name || "-"), esc(s.bank_name || m.bank_name || "-"),\n          `<span class="copy">${esc(s.bank_account || m.bank_account || "-")}</span>`,\n          `<b>${fmt(w.amount)}</b>`, wdPill(w.status),\n          w.status === "pending"\n            ? `<div class="row"><button class="btn ok small" data-act="confirm" data-id="${w.id}">ยืนยัน</button><button class="btn danger small" data-act="cancel" data-id="${w.id}">ยกเลิก</button></div>`\n            : `<span class="muted">${esc(w.resolved_by || "")}<br>${dt(w.resolved_at)}</span>`,\n        ] };\n      }),\n      { empty: "ไม่มีรายการ" }\n    );\n    $("#list").onclick = guard(async (e) => {\n      const b = e.target.closest("button[data-act]");\n      if (!b) return;\n      const txt = b.dataset.act === "confirm" ? "ยืนยันว่าโอนเงินให้สมาชิกแล้ว?" : "ยกเลิกรายการนี้และคืนเครดิตให้สมาชิก?";\n      if (!confirmBox(txt)) return;\n      b.disabled = true;\n      await api(`/withdrawals/${b.dataset.id}/resolve`, { method: "POST", body: { action: b.dataset.act } });\n      toast(b.dataset.act === "confirm" ? "ยืนยันถอนสำเร็จ" : "ยกเลิกรายการสำเร็จ");\n      load();\n      pollNotifications();\n    });\n  });\n  await load();\n  timers.push(setInterval(load, 15000));\n}\n\n// ----- รอบ -----\nasync function pageRounds(view) {\n  const groups = await api("/groups");\n  view.innerHTML = `<div class="row" style="margin-bottom:12px"><select id="g" style="max-width:260px"><option value="">ทุกกลุ่ม</option>${groups.map((g) => `<option value="${g.id}">${esc(g.name || g.line_group_id)}</option>`).join("")}</select></div><div id="list"></div>`;\n  const load = guard(async () => {\n    const rows = await api(`/rounds?group_id=${$("#g").value}`);\n    $("#list").innerHTML = table(["กลุ่ม", "รอบ", "สถานะ", "ผล", "อัตราจ่าย (เสือ/มังกร/คู่/เสมอ)", "ขั้นต่ำ–สูงสุด", "เปิดเมื่อ"],\n      rows.map((r) => ({ attrs: `data-id="${r.id}"`, cells: [\n        esc(r.groups?.name || "-"), `#${r.round_number}`, pill(ROUND_TH[r.status], r.status === "open" ? "ok" : r.status === "closed" ? "warn" : ""),\n        r.result ? `${esc(r.result)} <span class="muted">${RESULT_TH[r.result]}</span>` : "-",\n        [r.rates.tiger, r.rates.dragon, r.rates.pair, r.rates.tie].join(" / "),\n        (r.limits ? ["tiger", "dragon", "pair", "tie"].map((k) => `${TYPE_TH[k]} ${fmt(r.limits[k]?.min)}–${Number(r.limits[k]?.max) ? fmt(r.limits[k].max) : "ไม่จำกัด"}`).join("<br>") : `${fmt(r.min_bet)} – ${Number(r.max_bet) ? fmt(r.max_bet) : "ไม่จำกัด"}`), dt(r.opened_at),\n      ] })), { clickable: true, empty: "ยังไม่มีรอบ" });\n    $("#list").onclick = guard(async (e) => {\n      const tr = e.target.closest("tr[data-id]");\n      if (!tr) return;\n      const d = await api(`/rounds/${tr.dataset.id}`);\n      const total = d.bets.reduce((s, b) => s + Number(b.amount), 0);\n      const { el, close } = modal(`\n        <div class="row between"><h3>รอบ #${d.round.round_number} — ${esc(d.round.groups?.name || "")}</h3><button class="btn small" id="x">ปิด</button></div>\n        <p class="muted">ผล: ${d.round.result ? `<b>${esc(d.round.result)}</b> (${RESULT_TH[d.round.result]})` : "ยังไม่มี"} · ยอดรวม ${fmt(total)}</p>\n        ${table(["สมาชิก", "ประเภท", { t: "ยอดแทง", num: true }, "ผล", { t: "จ่ายคืน", num: true }],\n          d.bets.map((b) => ({ cells: [`${esc(nameOf(b.members))} <span class="muted">${esc(b.members?.member_no)}</span>`, TYPE_TH[b.bet_type], fmt(b.amount),\n            b.status === "won" ? pill("ชนะ", "ok") : b.status === "lost" ? pill("แพ้", "bad") : b.status === "cancelled" ? pill("ยกเลิก") : pill("รอผล", "warn"), fmt(b.payout)] })),\n          { empty: "ไม่มีเดิมพัน" })}`, { wide: true });\n      $("#x", el).onclick = close;\n    });\n  });\n  $("#g").onchange = load;\n  await load();\n}\n\n// ----- กลุ่ม -----\nasync function pageGroups(view) {\n  const load = guard(async () => {\n    const rows = await api("/groups");\n    view.innerHTML = `\n      <div class="row between" style="margin-bottom:12px"><p class="muted" style="margin:0">เชิญบอทเข้ากลุ่มแล้วกลุ่มจะขึ้นที่นี่ (ยังไม่เปิดใช้งาน) กดแก้ไขเพื่อตั้งชื่อและเปิดใช้งาน</p><button class="btn primary" id="add">+ เพิ่มกลุ่มด้วย Group ID</button></div>\n      ${table(["ชื่อ", "ประเภท", "สถานะ", "ตั้งค่าเฉพาะกลุ่ม", "LINE Group ID", ""],\n        rows.map((g) => ({ cells: [\n          esc(g.name || "(ยังไม่ตั้งชื่อ)"), g.kind === "admin" ? pill("กลุ่มแอดมิน", "warn") : pill("กลุ่มเดิมพัน"),\n          g.active ? pill("เปิดใช้งาน", "ok") : pill("ยังไม่เปิด", "bad"),\n          Object.keys(g.overrides || {}).length ? esc(JSON.stringify(g.overrides)) : \'<span class="muted">ใช้ค่ากลาง</span>\',\n          `<span class="copy" style="font-size:11px">${esc(g.line_group_id)}</span>`,\n          `<button class="btn small" data-id="${g.id}">แก้ไข</button>`,\n        ] })), { empty: "ยังไม่มีกลุ่ม" })}`;\n    $("#add").onclick = () => groupModal(null, load);\n    view.querySelectorAll("button[data-id]").forEach((b) => (b.onclick = () => groupModal(rows.find((g) => g.id === b.dataset.id), load)));\n  });\n  await load();\n}\n\nfunction groupModal(g, done) {\n  const o = g?.overrides || {};\n  const r = o.rates || {};\n  const { el, close } = modal(`\n    <h3>${g ? "แก้ไขกลุ่ม" : "เพิ่มกลุ่ม"}</h3>\n    <form id="f">\n      ${g ? "" : `<label>LINE Group ID (ขึ้นต้นด้วย C)<input name="line_group_id" required placeholder="Cxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"></label>`}\n      <div class="form-grid">\n        <label>ชื่อกลุ่ม<input name="name" value="${esc(g?.name || "")}"></label>\n        <label>ประเภท<select name="kind"><option value="game" ${g?.kind !== "admin" ? "selected" : ""}>กลุ่มเดิมพัน</option><option value="admin" ${g?.kind === "admin" ? "selected" : ""}>กลุ่มแอดมิน (แจ้งเตือนถอน, มีได้ 1 กลุ่ม)</option></select></label>\n      </div>\n      <label class="check"><input type="checkbox" name="active" ${!g || g.active ? "checked" : ""}> เปิดใช้งาน</label>\n      <h3 style="margin-top:14px">ตั้งค่าเฉพาะกลุ่มนี้ (เว้นว่าง = ใช้ค่ากลาง)</h3>\n      <div class="form-grid">\n        <label>เสือ<input name="r_tiger" type="number" step="any" min="0" value="${r.tiger ?? ""}"></label>\n        <label>มังกร<input name="r_dragon" type="number" step="any" min="0" value="${r.dragon ?? ""}"></label>\n        <label>คู่<input name="r_pair" type="number" step="any" min="0" value="${r.pair ?? ""}"></label>\n        <label>เสมอ<input name="r_tie" type="number" step="any" min="0" value="${r.tie ?? ""}"></label>\n        <label>เดิมพันขั้นต่ำ<input name="min_bet" type="number" step="any" min="0" value="${o.min_bet ?? ""}"></label>\n        <label>เดิมพันสูงสุด (0 = ไม่จำกัด)<input name="max_bet" type="number" step="any" min="0" value="${o.max_bet ?? ""}"></label>\n      </div>\n      <p class="hint">การเปลี่ยนอัตราจ่ายมีผลกับรอบที่เปิดใหม่ รอบที่เปิดอยู่แล้วใช้อัตราเดิมที่ล็อกไว้</p>\n      <div class="actions"><button type="button" class="btn" id="cancel">ยกเลิก</button><button class="btn primary">บันทึก</button></div>\n    </form>`);\n  $("#cancel", el).onclick = close;\n  $("#f", el).onsubmit = guard(async (e) => {\n    e.preventDefault();\n    const f = new FormData(e.target);\n    const overrides = {\n      rates: { tiger: f.get("r_tiger"), dragon: f.get("r_dragon"), pair: f.get("r_pair"), tie: f.get("r_tie") },\n      min_bet: f.get("min_bet"), max_bet: f.get("max_bet"),\n    };\n    const body = { name: f.get("name"), kind: f.get("kind"), active: f.get("active") === "on", overrides };\n    if (g) await api(`/groups/${g.id}`, { method: "PATCH", body });\n    else await api("/groups", { method: "POST", body: { ...body, line_group_id: f.get("line_group_id") } });\n    toast("บันทึกแล้ว");\n    close();\n    done();\n  });\n}\n\n// ----- ธุรกรรม -----\nasync function pageTransactions(view) {\n  view.innerHTML = `\n    <div class="row" style="margin-bottom:12px">\n      <select id="type" style="max-width:200px"><option value="">ทุกประเภท</option>${Object.entries(TX_TH).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>\n      <input id="mno" placeholder="ID สมาชิก เช่น 001" style="max-width:200px" inputmode="numeric">\n      <button class="btn" id="go">ค้นหา</button>\n    </div><div id="list"></div><div class="spacer"></div><button class="btn hidden" id="more">โหลดเพิ่ม</button>`;\n  let rows = [];\n  const draw = () => {\n    $("#list").innerHTML = table(["#", "เวลา", "สมาชิก", "รายการ", { t: "จำนวน", num: true }, { t: "คงเหลือ", num: true }, "โดย", "หมายเหตุ"],\n      rows.map((t) => ({ cells: [t.id, dt(t.created_at), `${esc(nameOf(t.members))} <span class="muted">${esc(t.members?.member_no)}</span>`, TX_TH[t.type] || t.type, money(t.amount, true), fmt(t.balance_after), esc(t.created_by || "-"), esc(t.note || "")] })),\n      { empty: "ไม่มีธุรกรรม" });\n  };\n  const fetchPage = async (reset) => {\n    const before = reset || !rows.length ? "" : `&before=${rows[rows.length - 1].id}`;\n    const got = await api(`/transactions?type=${$("#type").value}&member_no=${encodeURIComponent($("#mno").value.trim())}${before}`);\n    rows = reset ? got : rows.concat(got);\n    draw();\n    $("#more").classList.toggle("hidden", got.length < 100);\n  };\n  $("#go").onclick = guard(() => fetchPage(true));\n  $("#type").onchange = guard(() => fetchPage(true));\n  $("#more").onclick = guard(() => fetchPage(false));\n  await guard(() => fetchPage(true))();\n}\n\n// ----- ตั้งค่า -----\n// ---------- หน้า: คำสั่งบอท ----------\n// ---------- หน้า: แจ้งเตือนและเสียง ----------\nasync function pageNotifications(view) {\n  const d = await api("/notifications?limit=100");\n  const KIND = { withdraw: "ถอนเงิน", member: "สมาชิกใหม่", group: "กลุ่มใหม่" };\n  const cfg = sndCfg();\n  const rowFor = ([k, label]) => {\n    const c = cfg.kinds[k];\n    return `<div class="snd-row" data-k="${k}">\n      <label class="check"><input type="checkbox" data-f="on" ${c.on ? "checked" : ""}> <b>${esc(label)}</b></label>\n      <select data-f="sound">\n        ${Object.entries(PRESETS).map(([v, t]) => `<option value="${v}" ${c.sound === v ? "selected" : ""}>${t}</option>`).join("")}\n        <option value="custom" ${c.sound === "custom" ? "selected" : ""}>ไฟล์เสียงของฉัน${store.get("sndc_" + k) ? "" : " (ยังไม่ได้เลือก)"}</option>\n      </select>\n      <input type="file" accept="audio/*" data-f="file" class="hidden">\n      <button class="btn small" data-f="pick">เลือกไฟล์เสียง</button>\n      <label class="vol">ดัง <input type="range" min="0" max="1" step="0.05" data-f="vol" value="${c.vol}"></label>\n      <button class="btn small" data-f="test">▶ ทดสอบ</button>\n    </div>`;\n  };\n  view.innerHTML = `\n    <div class="card">\n      <h3>เสียงแจ้งเตือน</h3>\n      <label class="check"><input type="checkbox" id="master" ${cfg.master ? "checked" : ""}> เปิดเสียงแจ้งเตือน (ทั้งหมด)</label>\n      <p class="hint">ตั้งเสียงแยกตามประเภทแจ้งเตือน · เลือกเสียงสำเร็จรูป หรืออัปโหลดไฟล์เสียงเอง (ไม่เกิน 400KB เช่น mp3 สั้น ๆ) · ค่านี้เก็บไว้ในเบราว์เซอร์/เครื่องนี้เท่านั้น</p>\n      ${SOUND_KINDS.map(rowFor).join("")}\n    </div>\n    <div class="card"><div class="row between"><h3 style="margin:0">ประวัติแจ้งเตือน</h3><button class="btn small" id="readAll">อ่านทั้งหมดแล้ว</button></div>\n      ${table(["เวลา", "ประเภท", "เรื่อง", "รายละเอียด", ""], d.items.map((n) => ({ cells: [dt(n.created_at), esc(KIND[n.kind] || n.kind), esc(n.title), esc(n.body || ""), n.is_read ? "" : pill("ใหม่", "warn")] })), { empty: "ยังไม่มีแจ้งเตือน" })}\n    </div>`;\n  const save = () => saveSnd(cfg);\n  $("#master").onchange = (e) => { cfg.master = e.target.checked; save(); updateSoundHint(); };\n  view.querySelectorAll(".snd-row").forEach((row) => {\n    const k = row.dataset.k, c = cfg.kinds[k], q = (f) => row.querySelector(`[data-f="${f}"]`);\n    q("on").onchange = (e) => { c.on = e.target.checked; save(); };\n    q("vol").oninput = (e) => { c.vol = Number(e.target.value); save(); };\n    q("sound").onchange = (e) => {\n      c.sound = e.target.value; save();\n      if (c.sound === "custom" && !store.get("sndc_" + k)) q("file").click(); else playSound(k, { force: true });\n    };\n    q("pick").onclick = () => q("file").click();\n    q("test").onclick = () => playSound(k, { force: true });\n    q("file").onchange = (e) => {\n      const f = e.target.files[0];\n      if (!f) return;\n      if (f.size > 400 * 1024) { toast("ไฟล์ใหญ่เกิน 400KB", true); return; }\n      const r = new FileReader();\n      r.onload = () => {\n        store.set("sndc_" + k, r.result);\n        if (store.get("sndc_" + k) !== r.result) { toast("เบราว์เซอร์เก็บไฟล์นี้ไม่ได้ (พื้นที่ไม่พอ)", true); return; }\n        c.sound = "custom"; save(); toast("ตั้งเสียงแล้ว"); pageNotifications(view); playSound(k, { force: true });\n      };\n      r.readAsDataURL(f);\n    };\n  });\n  $("#readAll").onclick = guard(async () => {\n    await api("/notifications/read", { method: "POST", body: { ids: d.items.filter((n) => !n.is_read).map((n) => n.id) } });\n    pollNotifications(); pageNotifications(view);\n  });\n}\n\n\nconst THEMES = [\n  { name: "ม่วง-ทอง", from: "#6A2C9E", to: "#12011F", gold: "#FFD76A", cream: "#FFF1C9" },\n  { name: "น้ำเงิน", from: "#1E5AA8", to: "#06142E", gold: "#7DD3FC", cream: "#E0F2FE" },\n  { name: "แดง-ทอง", from: "#B91C1C", to: "#2A0505", gold: "#FFD76A", cream: "#FFE9D6" },\n  { name: "เขียว", from: "#15803D", to: "#042112", gold: "#BEF264", cream: "#ECFCCB" },\n  { name: "ดำ-ทอง", from: "#3F3F46", to: "#09090B", gold: "#FACC15", cream: "#FEF9C3" },\n];\n\n// ---------- หน้า: ตั้งค่า (แยกเป็นแท็บ) ----------\nconst ADMIN_MSG = new Set(["member_not_found", "deduct_no_credit", "no_open_to_close", "no_current_round", "list_empty", "settle_still_open", "settle_no_round", "settle_no_closed", "settle_no_result", "result_cleared", "result_clear_none", "wd_none", "wd_confirmed", "wd_cancelled", "wd_not_found", "wd_already", "wd_list_head","round_open", "round_close", "round_exists", "credit_added", "credit_deducted", "clear_round_ok", "clear_round_active",\n  "revert_no_round", "revert_not_settled", "revert_active", "reverting_cancel", "reverting_bet", "reverting_withdraw"]);\nconst ADMIN_FLEX = new Set(["round_open", "round_close", "settle", "list", "credit", "withdraw_notice", "result", "revert", "podium"]);\nconst ADMIN_STYLE = new Set(["settle", "list", "result", "podium", "revert", "credit", "withdraw_notice", "round"]);\nconst KEY_TITLE = {\n  not_member: "ยังไม่เป็นสมาชิก", suspended: "บัญชีถูกระงับ", round_open: "เปิดรอบ", round_close: "ปิดรอบ", round_exists: "มีรอบค้างอยู่",\n  no_open_round: "ยังไม่เปิดรับเดิมพัน", bet_ok: "รับเดิมพันสำเร็จ", bet_below_min: "ต่ำกว่าขั้นต่ำ", bet_over_max: "เกินสูงสุดต่อการแทง",\n  bet_opposite: "แทงเสือ+มังกรพร้อมกัน", no_credit: "เครดิตไม่พอ", cancel_ok: "ยกเลิกเดิมพันสำเร็จ", cancel_none: "ไม่มีเดิมพันให้ยกเลิก",\n  cancel_closed: "ยกเลิกไม่ได้ (ปิดรอบแล้ว)", credit_added: "เติมเครดิต", credit_deducted: "หักเครดิต", withdraw_started: "กำลังดำเนินการถอน",\n  withdraw_busy: "ถอนซ้ำขณะมีรายการค้าง", withdraw_below_min: "ถอนต่ำกว่าขั้นต่ำ", profile: "ดูข้อมูลตัวเอง (ช)", register_help: "วิธีสมัคร",\n  register_link: "ลิงก์ลงทะเบียน", register_ok: "สมัครสำเร็จ", register_exists: "สมัครแล้ว", register_bad: "รูปแบบสมัครไม่ถูกต้อง", link_ok: "ผูกไลน์สำเร็จ",\n  slip_ok: "เติมเครดิตจากสลิปสำเร็จ", slip_dup: "สลิปซ้ำ", slip_not_slip: "ไม่พบสลิปในรูป", slip_wrong_receiver: "บัญชีผู้รับไม่ตรง", slip_amount_range: "ยอดสลิปไม่อยู่ในช่วง", slip_fail: "ตรวจสลิปไม่สำเร็จ",\n  link_bad: "รหัสผูกไม่ถูกต้อง", link_in_use: "ไลน์นี้ผูกกับคนอื่นแล้ว", follow: "ข้อความต้อนรับ (เพิ่มเพื่อน)", welcome_back: "ต้อนรับกลับเข้ากลุ่ม",\n  reverting_cancel: "ย้อนผล: มีเดิมพันที่ยกเลิก", reverting_bet: "ย้อนผล: มีเดิมพันรอบถัดไป", reverting_withdraw: "ย้อนผล: มีรายการถอน",\n  clear_round_ok: "Clear Round สำเร็จ", clear_round_active: "Clear Round ไม่ได้ (มีรอบค้าง)", board_empty: "กระดานผลยังว่าง",\n  bank_missing: "ยังไม่ได้ตั้งบัญชีฝาก (บช)", member_not_found: "ไม่พบสมาชิก (เติม/หักเครดิต)", deduct_no_credit: "หักเครดิตไม่ได้ (ไม่พอ)",\n  no_open_to_close: "ปิดรอบไม่ได้ (ไม่มีรอบเปิด)", no_current_round: "ไม่มีรอบปัจจุบัน", list_empty: "รายการเดิมพันว่าง (A)",\n  settle_still_open: "สรุปผลไม่ได้ (ยังไม่ปิดรอบ)", settle_no_round: "ไม่มีรอบรอสรุปผล", settle_no_closed: "ไม่มีรอบที่ปิดแล้ว", settle_no_result: "ยังไม่ได้ใส่ผล",\n  result_cleared: "ล้างผลสำเร็จ", result_clear_none: "ไม่มีผลให้ล้าง", wd_none: "ไม่มีรายการถอนค้าง", wd_confirmed: "ยืนยันถอนสำเร็จ", wd_cancelled: "ยกเลิกถอนสำเร็จ",\n  wd_not_found: "ไม่พบรายการถอน", wd_already: "รายการถอนดำเนินการแล้ว", wd_list_head: "รายการถอนที่รอ (หัวรายการ)", help_text: "รายการคำสั่ง (/help)", register_link: "ลิงก์ลงทะเบียน",\n  revert_no_round: "ย้อนผล: ไม่พบรอบ", revert_not_settled: "ย้อนผล: รอบยังไม่สรุป", revert_active: "ย้อนผล: มีรอบเปิดอยู่",\n};\nconst TABS = [["general", "ทั่วไป"], ["commands", "คำสั่ง"], ["messages", "ข้อความ"], ["colors", "สีและ Flex"], ["images", "รูปภาพ"],\n  ["oa", "LINE OA / Rich Menu"], ["broadcast", "บอร์ดแคสต์"], ["sheets", "Google Sheets"]];\nlet settingsTab = "general";\nconst SZ_TH = { xs: "เล็กมาก", sm: "เล็ก", md: "กลาง", lg: "ใหญ่" };\nconst BUBBLE_TH = { kilo: "เล็ก", mega: "กลาง", giga: "ใหญ่" };\n\n// ย่อรูปในเบราว์เซอร์ก่อนส่ง (exact = ครอบตัดให้ได้ขนาดตรงเป๊ะ)\nfunction resizeImage(file, { maxW = 1040, exact = null } = {}) {\n  return new Promise((res, rej) => {\n    const url = URL.createObjectURL(file), img = new Image();\n    img.onload = () => {\n      let w, h, sx = 0, sy = 0, sw = img.width, sh = img.height;\n      if (exact) {\n        w = exact.width; h = exact.height;\n        const k = Math.max(w / img.width, h / img.height);\n        sw = w / k; sh = h / k; sx = (img.width - sw) / 2; sy = (img.height - sh) / 2;\n      } else { const k = Math.min(1, maxW / img.width); w = Math.round(img.width * k); h = Math.round(img.height * k); }\n      const cv = document.createElement("canvas"); cv.width = w; cv.height = h;\n      const g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);\n      URL.revokeObjectURL(url);\n      let q = 0.88, data = cv.toDataURL("image/jpeg", q);\n      while (data.length > 1_250_000 && q > 0.3) { q -= 0.1; data = cv.toDataURL("image/jpeg", q); }\n      res({ data, w, h });\n    };\n    img.onerror = () => rej(new Error("เปิดไฟล์รูปไม่ได้"));\n    img.src = url;\n  });\n}\n\nasync function pageSettings(view) {\n  const s = await api("/settings");\n  const groups = await api("/groups").catch(() => []);\n  const bcs = await api("/broadcasts").catch(() => []);\n  const { defs, fixed, overrides } = s.commands;\n  const ex = (def, a) => (def.syntax === "amount" ? `${a}/100` : def.syntax === "id" ? `${a} 12` : a);\n  const ROLE = { member: "👤 คำสั่งสมาชิก (ในกลุ่มเดิมพัน)", admin: "🛡️ คำสั่งแอดมิน (กลุ่มเดิมพัน/กลุ่มแอดมิน)", admin_group: "🛡️ คำสั่งแอดมิน (เฉพาะกลุ่มแอดมิน)", oa: "💚 คำสั่งในแชต LINE OA (OA รับเฉพาะคำสั่งนี้ ไม่รับเดิมพัน)" };\n  const cmdBlock = (role) => {\n    const list = defs.filter((x) => x.role === role);\n    if (!list.length) return "";\n    return `<div class="card"><h3>${ROLE[role]}</h3>${table(["คำสั่ง", "ใช้ทำอะไร", "ชื่อคำสั่ง (คั่นด้วย , ได้หลายชื่อ)", ""],\n      list.map((x) => {\n        const cur = overrides[x.id] ?? x.defaults;\n        return { cells: [`<b>${esc(x.label)}</b><div class="muted" style="font-size:12px">ตัวอย่าง: ${esc(ex(x, cur[0] || x.defaults[0]))}</div>`, esc(x.desc),\n          `<input data-cmd="${x.id}" value="${esc(cur.join(", "))}" style="width:100%;min-width:140px">`,\n          `<button type="button" class="btn small" data-creset="${x.id}" title="คืนค่าเริ่มต้น: ${esc(x.defaults.join(", "))}">คืนค่า</button>`] };\n      }), { empty: "-" })}</div>`;\n  };\n  const textKey = (k) => !s.dedicated_keys.includes(k);\n  const msgBlock = (title, admin) => `<div class="card"><h3>${title}</h3>\n    <div class="row"><button type="button" class="btn small" data-allflex="1">ติ๊ก Flex ทั้งหมดในกลุ่มนี้</button><button type="button" class="btn small" data-allflex="0">ตอบข้อความธรรมดาทั้งหมดในกลุ่มนี้</button></div>\n    ${Object.keys(s.message_defaults).filter((k) => ADMIN_MSG.has(k) === admin).map((k) => `\n      <div class="msgbox" data-mk="${k}">\n        <div class="msgedit">\n          <b>${esc(KEY_TITLE[k] || k)}</b> <span class="muted">${esc(s.message_hints[k] || "")}</span>\n          ${textKey(k) ? `<label>ส่วนหัวการ์ด<input name="ttl_${k}" maxlength="60" value="${esc(s.titles[k] ?? s.title_defaults[k] ?? "ข้อความ")}"></label>` : \'<div class="muted" style="font-size:12px">ข้อความนี้ใช้กับการ์ดเฉพาะ (ตั้ง Flex/ข้อความธรรมดาที่แท็บ “สีและ Flex”)</div>\'}\n          <label>ข้อความ<textarea name="msg_${k}">${esc(s.messages[k])}</textarea></label>\n          <div class="row">\n            ${textKey(k) ? `<label class="check"><input type="checkbox" name="flex_m_${k}" ${s.flex.off.includes("m_" + k) ? "" : "checked"}> ตอบเป็นการ์ด Flex <span class="muted">(ไม่ติ๊ก = ข้อความธรรมดา)</span></label>` : ""}\n            <button type="button" class="btn small" data-reset="${k}">คืนค่าเริ่มต้น</button>\n          </div>\n        </div>\n        <div class="pv-wrap"><div class="muted" style="font-size:12px">ตัวอย่าง</div><div class="pv" data-pv="${k}"></div></div>\n      </div>`).join("")}</div>`;\n  const flexRow = (k, t) => `<label class="check"><input type="checkbox" name="flex_${k}" ${s.flex.off.includes(k) ? "" : "checked"}> ${esc(t)} <span class="muted">(ติ๊ก = การ์ด Flex · ไม่ติ๊ก = ข้อความธรรมดา)</span></label>`;\n  const styleRow = ([k, t]) => { const v = { ...s.style_defaults[k], ...(s.styles[k] || {}) }; return `<div class="sg-row" data-sk="${k}">\n      <b>${esc(t)}</b>\n      ${["headBg", "headText", "bodyBg", "text", "strong", "pos", "neg"].map((f) => `<input type="color" data-f="${f}" value="${v[f]}">`).join("")}\n      <select data-f="size">${["xs", "sm", "md", "lg"].map((z) => `<option value="${z}" ${v.size === z ? "selected" : ""}>${SZ_TH[z]}</option>`).join("")}</select>\n      <select data-f="bubble">${["kilo", "mega", "giga"].map((z) => `<option value="${z}" ${v.bubble === z ? "selected" : ""}>${BUBBLE_TH[z]}</option>`).join("")}</select>\n      <button type="button" class="btn small" data-sreset="${k}">ค่าเริ่มต้น</button></div>`; };\n  const styleHead = `<div class="sg-head"><span>การ์ด</span><span>สีหัว</span><span>ตัวอักษรหัว</span><span>สีพื้น</span><span>ตัวอักษร</span><span>ตัวเน้น</span><span>+ ได้</span><span>- เสีย</span><span>ขนาดตัวอักษร</span><span>ขนาดการ์ด</span><span></span></div>`;\n  const rm = s.richmenu, rmSz = s.richmenu_sizes[rm.layout];\n  const cols = Number(rm.layout.split("x")[1]);\n  const fmtT = (x) => (x ? new Date(x).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" }) : "-");\n  const BST = { scheduled: pill("รอส่ง", "warn"), sending: pill("กำลังส่ง", "warn"), sent: pill("ส่งแล้ว", "ok"), failed: pill("ส่งไม่สำเร็จ", "bad"), cancelled: pill("ยกเลิก", "") };\n  const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000 + 3600_000).toISOString().slice(0, 16);\n\n  view.innerHTML = `\n    <div class="tabs" id="stabs">${TABS.map(([id, t]) => `<button type="button" data-t="${id}" class="${id === settingsTab ? "on" : ""}">${t}</button>`).join("")}</div>\n    <form id="f" class="grid">\n    <div data-pane="general" class="grid">\n      <div class="card">\n        <h3>อัตราจ่ายกลาง (กำไรเท่าตัว ไม่รวมทุน)</h3>\n        <div class="form-grid">\n          ${["tiger", "dragon", "pair", "tie"].map((k) => `<label>${TYPE_TH[k]}<input name="rate_${k}" type="number" step="any" min="0" value="${s.rates[k]}" required></label>`).join("")}\n        </div>\n        <p class="hint">เช่น เสือ 1 = แทง 100 ชนะได้กำไร 100 (ได้คืนรวม 200) · อัตราจะถูกล็อกไว้กับรอบตอนพิมพ์ O เปิดรอบ</p>\n      </div>\n      <div class="card">\n        <h3>ขั้นต่ำ / สูงสุด แยกตามประเภท</h3>\n        <div class="stylegrid"><div class="lim-row lim-head"><span>ประเภท</span><span>แทงขั้นต่ำ</span><span>แทงสูงสุด (0 = ไม่จำกัด)</span></div>\n        ${["tiger", "dragon", "pair", "tie"].map((k) => { const x = s.limits.per_type?.[k] || { min: s.limits.min_bet, max: s.limits.max_bet }; return `<div class="lim-row"><b>${TYPE_TH[k]}</b>\n          <input name="lmin_${k}" type="number" step="any" min="0" value="${x.min}" required><input name="lmax_${k}" type="number" step="any" min="0" value="${x.max}" required></div>`; }).join("")}</div>\n        <div class="form-grid"><label>ถอนขั้นต่ำ<input name="min_withdraw" type="number" step="any" min="0.01" value="${s.limits.min_withdraw}" required></label></div>\n        <p class="hint">ต่ำกว่าขั้นต่ำ = ไม่รับเดิมพัน · สูงสุดนับยอดรวมของแต่ละประเภทต่อสมาชิกต่อรอบ · ค่าถูกล็อกไว้ในรอบตอนพิมพ์ O เปิดรอบ (แก้แล้วมีผลกับรอบถัดไป)</p>\n      </div>\n      <div class="card">\n        <h3>🏦 บัญชีสำหรับฝาก (สมาชิกพิมพ์ <b>บช</b> เพื่อดู)</h3>\n        <div class="form-grid">\n          <label>ธนาคาร<input name="dep_bank" value="${esc(s.deposit.bank)}" placeholder="กสิกรไทย"></label>\n          <label>ชื่อบัญชี<input name="dep_name" value="${esc(s.deposit.name)}"></label>\n          <label>เลขบัญชี<input name="dep_number" value="${esc(s.deposit.number)}" inputmode="numeric"></label>\n        </div>\n      </div>\n      <div class="card"><h3>เติมเครดิตอัตโนมัติ (Slip2Go) — เก็บไว้ใช้ภายหลัง</h3>\n        <p class="muted" style="margin:0">เตรียมโครงฐานข้อมูลและจุดรับ webhook ไว้แล้ว <b>ยังปิดอยู่และยังไม่เชื่อม</b> ตอนนี้ใช้ SlipOK ด้านบนแทน</p></div>\n      <div class="card">\n        <h3>📝 ลงทะเบียนผ่าน LINE Login</h3>\n        <p>สถานะ: ${s.register.enabled ? pill("เปิดใช้งาน", "ok") : pill("ยังไม่ได้ตั้งค่า", "warn")} · ลิงก์ลงทะเบียน: <code>${esc(location.origin)}/register</code>\n          <button type="button" class="btn small" id="copyReg">คัดลอกลิงก์</button></p>\n        <label>ตัวเลือก “รู้จักเราผ่าน” (บรรทัดละ 1 ตัวเลือก)<textarea name="reg_sources" rows="6">${esc(s.register.sources.join("\\n"))}</textarea></label>\n        <p class="hint">ลิงก์นี้ส่งให้ผู้สมัคร หรือใส่ปุ่ม “เปิดลิงก์” ใน Rich Menu ได้ · พิมพ์ “สมัคร” ในแชต OA บอทจะส่งลิงก์ให้อัตโนมัติ · ต้องตั้ง LINE Login ตาม README ก่อน</p>\n      </div>\n      <div class="card">\n        <h3>💳 เติมเครดิตอัตโนมัติจากสลิป (SlipOK)</h3>\n        <label class="check"><input type="checkbox" name="slip_enabled" ${s.slip.enabled ? "checked" : ""}> เปิดใช้งาน (สมาชิกส่งรูปสลิปในแชต OA แล้วระบบตรวจและเติมเครดิตให้เอง)</label>\n        <label class="check"><input type="checkbox" name="slip_groups" ${s.slip.in_groups ? "checked" : ""}> รับสลิปในกลุ่มเดิมพันด้วย</label>\n        <label class="check"><input type="checkbox" name="slip_verify" ${s.slip.verify_receiver ? "checked" : ""}> ตรวจว่าบัญชีผู้รับตรงกับ “บัญชีสำหรับฝาก” ด้านบน (แนะนำให้เปิด)</label>\n        <div class="form-grid">\n          <label>ยอดเติมขั้นต่ำ<input name="slip_min" type="number" step="any" min="0" value="${s.slip.min}" required></label>\n          <label>ยอดเติมสูงสุดต่อสลิป (0 = ไม่จำกัด)<input name="slip_max" type="number" step="any" min="0" value="${s.slip.max}" required></label>\n        </div>\n        <p>คีย์: ${s.slip_ready.key ? pill("SLIPOK_API_KEY ตั้งแล้ว", "ok") : pill("ยังไม่ตั้ง SLIPOK_API_KEY", "warn")} ${s.slip_ready.branch ? pill("SLIPOK_BRANCH_ID ตั้งแล้ว", "ok") : pill("ยังไม่ตั้ง SLIPOK_BRANCH_ID", "warn")}</p>\n        <p class="hint">เครดิตที่เติม = ยอดในสลิป · สลิปซ้ำเติมไม่ได้ · ตั้งคีย์ใน Cloudflare ตาม README · Slip2Go: เตรียมไว้ ยังไม่เชื่อม</p>\n      </div>\n    </div>\n\n    <div data-pane="commands" class="grid hidden">\n      <p class="muted">พิมพ์ <b>/help</b> เพื่อดูคำสั่ง (สมาชิกเห็นเฉพาะคำสั่งสมาชิก · แอดมินเห็นเพิ่ม) · ไม่แยกตัวพิมพ์เล็ก/ใหญ่ · 1 คำสั่งมีได้หลายชื่อ · ห้ามเว้นวรรค ยาวไม่เกิน 20 ตัว · ชื่อซ้ำกันในกลุ่มเดียวกันไม่ได้</p>\n      ${cmdBlock("member")}${cmdBlock("admin")}${cmdBlock("admin_group")}${cmdBlock("oa")}\n      <div class="card"><h3>คำสั่งคงที่ (แก้ไม่ได้)</h3>${table(["รูปแบบ", "ใช้ทำอะไร"], fixed.map((f) => ({ cells: [`<code>${esc(f.example)}</code>`, esc(f.desc)] })), { empty: "-" })}</div>\n    </div>\n\n    <div data-pane="messages" class="grid hidden">\n      <p class="muted">ใช้ {ตัวแปร} แทนค่าจริง · แต่ละข้อความตั้งส่วนหัวการ์ดและติ๊กเลือกได้ว่าตอบเป็นการ์ด Flex หรือข้อความธรรมดา · มีตัวอย่างให้ดูด้านขวา (สีตั้งที่แท็บ “สีและ Flex” แถว “การ์ดข้อความตอบทั่วไป”)</p>\n      ${msgBlock("👤 ข้อความถึงสมาชิก (รวมข้อความ “ยังไม่เปิดรับเดิมพัน” ฯลฯ)", false)}\n      ${msgBlock("🛡️ ข้อความฝั่งแอดมิน", true)}\n    </div>\n\n    <div data-pane="colors" class="grid hidden">\n      <div class="card">\n        <h3>🎨 โทนสีหลักของการ์ด</h3>\n        <div class="row" id="presets">\n          ${THEMES.map((t, i) => `<button type="button" class="btn small" data-preset="${i}" style="background:linear-gradient(180deg,${t.from},${t.to});color:${t.gold};border:0">${t.name}</button>`).join("")}\n        </div>\n        <div class="form-grid">\n          <label>สีหัว/พื้นบน<input type="color" name="th_from" value="${s.theme.from}"></label>\n          <label>สีพื้นล่าง<input type="color" name="th_to" value="${s.theme.to}"></label>\n          <label>สีหัวข้อ/ตัวเน้น<input type="color" name="th_gold" value="${s.theme.gold}"></label>\n          <label>สีตัวอักษรรอง<input type="color" name="th_cream" value="${s.theme.cream}"></label>\n        </div>\n        <div id="themePrev" class="theme-prev"><b>[001] ตัวอย่าง</b><br><span>💰เครดิต: 1,000</span></div>\n      </div>\n      <div class="card">\n        <h3>↔️ เลือกว่าแต่ละคำตอบ ตอบเป็น Flex หรือข้อความธรรมดา</h3>\n        <label class="check"><input type="checkbox" name="flex_enabled" ${s.flex.enabled ? "checked" : ""}> เปิดใช้ Flex (ปิด = ตอบข้อความธรรมดาทั้งหมด)</label>\n        <h4>👤 สมาชิก</h4><div class="form-grid">${s.flex_keys.filter(([k]) => !ADMIN_FLEX.has(k)).map(([k, t]) => flexRow(k, t)).join("")}</div>\n        <h4>🛡️ แอดมิน</h4><div class="form-grid">${s.flex_keys.filter(([k]) => ADMIN_FLEX.has(k)).map(([k, t]) => flexRow(k, t)).join("")}</div>\n      </div>\n      <div class="card">\n        <h3>🧩 สี / ขนาดตัวอักษร / ขนาดการ์ด (Bubble) — การ์ดสมาชิก</h3>\n        <p class="hint">ขนาดตัวอักษรลดได้ที่ “เล็ก/เล็กมาก” · ขนาดการ์ด เล็ก=kilo กลาง=mega ใหญ่=giga · ค่าเริ่มต้นเปลี่ยนตามโทนสีด้านบน</p>\n        <div class="stylegrid">${styleHead}${s.style_keys.filter(([k]) => !ADMIN_STYLE.has(k)).map(styleRow).join("")}</div>\n      </div>\n      <div class="card">\n        <h3>🧩 สี / ขนาดตัวอักษร / ขนาดการ์ด — การ์ดแอดมิน</h3>\n        <div class="stylegrid">${styleHead}${s.style_keys.filter(([k]) => ADMIN_STYLE.has(k)).map(styleRow).join("")}</div>\n      </div>\n    </div>\n\n    <div data-pane="images" class="grid hidden">\n      <div class="card">\n        <h3>🖼️ รูปหัวการ์ด</h3>\n        <div class="form-grid">\n          ${s.image_keys.filter(([k]) => k !== "richmenu").map(([k, t]) => `<div class="imgbox" data-k="${k}"><b>${esc(t)}</b>\n            ${s.images[k] ? `<img src="/img/${k}.${s.images[k].mime === "image/png" ? "png" : "jpg"}?v=${s.images[k].v}" alt="">` : \'<div class="muted">ยังไม่มีรูป (ใช้การ์ดสีธรรมดา)</div>\'}\n            <div class="row"><button type="button" class="btn small" data-up="${k}">อัปโหลดรูป</button>${s.images[k] ? `<button type="button" class="btn small" data-del="${k}">ลบรูป</button>` : ""}<input type="file" accept="image/jpeg,image/png,image/webp" class="hidden" data-file="${k}"></div></div>`).join("")}\n        </div>\n        <p class="hint">ระบบย่อให้พอดี (กว้างสูงสุด 1040px) · อัปโหลด/ลบมีผลทันที ไม่ต้องกดบันทึก</p>\n      </div>\n    </div>\n\n    <div data-pane="oa" class="grid hidden">\n      <div class="card">\n        <h3>💚 แชต LINE OA</h3>\n        <p class="muted" style="margin:0">OA ไม่รับเดิมพัน และไม่ตอบข้อความอื่น ๆ — รับเฉพาะคำสั่งที่ตั้งไว้ในแท็บ “คำสั่ง” หมวด LINE OA (และรหัสผูกบัญชี/ข้อความสมัคร)</p>\n      </div>\n      <div class="card">\n        <h3>📱 Rich Menu (เมนูด้านล่างแชต OA)</h3>\n        <div class="form-grid">\n          <label>ชื่อเมนู (แอดมินเห็น)<input name="rm_name" value="${esc(rm.name)}" maxlength="300"></label>\n          <label>ข้อความบนแถบเปิดเมนู (≤14 ตัว)<input name="rm_bar" value="${esc(rm.chat_bar)}" maxlength="14"></label>\n          <label>รูปแบบช่อง<select name="rm_layout">${Object.keys(s.richmenu_sizes).map((k) => `<option value="${k}" ${k === rm.layout ? "selected" : ""}>${k.split("x")[0]} แถว × ${k.split("x")[1]} ช่อง</option>`).join("")}</select></label>\n        </div>\n        <div id="rmGrid" class="rm-grid" style="grid-template-columns:repeat(${cols},1fr)"></div>\n        <p class="hint" id="rmHint"></p>\n        <div class="imgbox" data-k="richmenu">\n          ${s.images.richmenu ? `<img src="/img/richmenu.jpg?v=${s.images.richmenu.v}" alt="">` : \'<div class="muted">ยังไม่มีรูปเมนู</div>\'}\n          <div class="row"><button type="button" class="btn small" id="rmUp">${s.images.richmenu ? "เปลี่ยนรูปเมนู" : "อัปโหลดรูปเมนู"}</button>\n            ${s.images.richmenu ? \'<button type="button" class="btn small" id="rmDelImg">ลบรูป</button>\' : ""}\n            <input type="file" accept="image/jpeg,image/png,image/webp" class="hidden" id="rmFile"></div>\n        </div>\n        <div class="row" style="margin-top:12px">\n          <button type="button" class="btn primary" id="rmApply">บันทึกและใช้งาน Rich Menu</button>\n          <button type="button" class="btn" id="rmOff">ปิด/ลบ Rich Menu</button>\n          <span class="muted">${s.richmenu_state.id ? `ใช้งานอยู่ (ตั้งเมื่อ ${fmtT(s.richmenu_state.at)})` : "ยังไม่ได้ใช้งาน"}</span>\n        </div>\n        <p class="hint">ปุ่มเลือกได้ว่า “ส่งข้อความ” หรือ “เปิดลิงก์” (ต้องขึ้นต้น https://) · ช่องที่ไม่ได้ใส่ = กดแล้วไม่ทำอะไร · ส่งข้อความเช่น <b>ช</b> <b>บช</b> <b>/help</b> (ต้องเป็นคำสั่งที่เปิดไว้สำหรับ OA) · รูปจะถูกครอบ/ย่อเป็นขนาดที่ LINE กำหนดโดยอัตโนมัติ</p>\n      </div>\n    </div>\n\n    <div data-pane="broadcast" class="grid hidden">\n      <div class="card">\n        <h3>📢 สร้างบอร์ดแคสต์</h3>\n        <div class="form-grid">\n          <label>ชื่อรายการ (แอดมินเห็น)<input id="bc_title" maxlength="100"></label>\n          <label>เวลาส่ง (ตั้งล่วงหน้าได้)<input id="bc_at" type="datetime-local" value="${nowLocal}"></label>\n        </div>\n        <label>ข้อความ<textarea id="bc_body" maxlength="2000" placeholder="ข้อความประกาศ"></textarea></label>\n        <div class="imgbox"><div id="bc_prev" class="muted">ยังไม่มีรูป (ไม่บังคับ)</div>\n          <div class="row"><button type="button" class="btn small" id="bc_up">เลือกรูป</button><button type="button" class="btn small hidden" id="bc_clr">ล้างรูป</button>\n          <input type="file" id="bc_file" accept="image/jpeg,image/png,image/webp" class="hidden"></div></div>\n        <h4>ส่งไปที่</h4>\n        <div class="form-grid">\n          <label class="check"><input type="checkbox" id="bc_games"> ทุกกลุ่มเดิมพัน</label>\n          ${groups.filter((g) => g.active).map((g) => `<label class="check"><input type="checkbox" class="bc_g" value="${g.id}"> ${esc(g.name || g.line_group_id)} ${g.kind === "admin" ? "(กลุ่มแอดมิน)" : ""}</label>`).join("")}\n          <label class="check"><input type="checkbox" id="bc_oa"> ผู้ติดตาม OA ทุกคน <span class="muted">(นับโควตาข้อความตามจำนวนเพื่อน — ระวังค่าใช้จ่าย)</span></label>\n        </div>\n        <div class="row" style="margin-top:12px"><button type="button" class="btn primary" id="bc_sched">ตั้งเวลาส่ง</button><button type="button" class="btn" id="bc_now">ส่งเลย</button></div>\n        <p class="hint">ระบบตรวจทุกนาที จึงส่งตามเวลาที่ตั้งโดยคลาดเคลื่อนไม่เกินประมาณ 1 นาที · เวลาเป็นเวลาในเครื่องที่ใช้เปิดหน้านี้</p>\n      </div>\n      <div class="card"><h3>รายการบอร์ดแคสต์</h3>${table(["ชื่อ", "เวลาส่ง", "สถานะ", "ผล", ""], bcs.map((b) => ({ cells: [\n        `<b>${esc(b.title)}</b><div class="muted" style="font-size:12px">${esc((b.body || "").slice(0, 60))}${b.image_mime ? " 🖼️" : ""}</div>`,\n        fmtT(b.send_at), BST[b.status] || b.status, `<span class="muted" style="font-size:12px">${esc(b.result || "")}</span>`,\n        ["scheduled", "failed"].includes(b.status) ? `<button type="button" class="btn small" data-bcdel="${b.id}">ยกเลิก</button>` : ""] })), { empty: "ยังไม่มีรายการ" })}</div>\n    </div>\n\n    <div data-pane="sheets" class="grid hidden">\n      <div class="card">\n        <h3>📊 สำรองข้อมูลลง Google Sheets</h3>\n        <div class="form-grid">\n          <label>ลิงก์หรือรหัส Google Sheet<input name="sh_id" value="${esc(s.sheets.sheet_id)}" placeholder="https://docs.google.com/spreadsheets/d/…"></label>\n          <label>สำรองอัตโนมัติ<select name="sh_auto">${[["off", "ปิด (กดเอง)"], ["hourly", "ทุกชั่วโมง"], ["daily", "วันละครั้ง (ตี 4)"]].map(([v, t]) => `<option value="${v}" ${s.sheets.auto === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>\n        </div>\n        <p>สถานะคีย์ Google: ${s.sheets_ready ? `${pill("ตั้งแล้ว", "ok")} แชร์ชีตให้ <code>${esc(s.sheets_email)}</code> เป็น “ผู้แก้ไข”` : `${pill("ยังไม่ได้ตั้ง", "warn")} ต้องใส่ Secret ชื่อ <code>GOOGLE_SERVICE_ACCOUNT</code> ใน Cloudflare (ดู README)`}</p>\n        <div class="row"><button type="button" class="btn primary" id="shNow">บันทึกและสำรองตอนนี้</button>\n          <span class="muted">${s.sheets_state.at ? `ล่าสุด ${fmtT(s.sheets_state.at)} — ${s.sheets_state.ok ? "สำเร็จ " + Object.entries(s.sheets_state.counts || {}).map(([k, v]) => `${k} ${v}`).join(" · ") : esc(s.sheets_state.error || "ล้มเหลว")}` : "ยังไม่เคยสำรอง"}</span></div>\n        <p class="hint">ระบบสร้างแท็บและหัวคอลัมน์ภาษาไทยให้เองอัตโนมัติ และเขียนทับข้อมูลในแท็บเหล่านี้ทุกครั้ง (อย่าพิมพ์ในแท็บที่ระบบสร้าง): ${s.sheets_tabs.map((t) => `<b>${esc(t.title)}</b>`).join(" · ")}</p>\n      </div>\n    </div>\n    <div class="row" id="saveRow"><button class="btn primary">บันทึกการตั้งค่า</button></div>\n    </form>`;\n\n  const showTab = (id) => {\n    settingsTab = id;\n    view.querySelectorAll("[data-pane]").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== id));\n    view.querySelectorAll("#stabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === id));\n    $("#saveRow").classList.toggle("hidden", id === "images" || id === "broadcast");\n  };\n  view.querySelectorAll("#stabs button").forEach((b) => (b.onclick = () => showTab(b.dataset.t)));\n  showTab(settingsTab);\n\n  view.querySelectorAll("button[data-reset]").forEach((b) => (b.onclick = () => { $(`[name=msg_${b.dataset.reset}]`).value = s.message_defaults[b.dataset.reset]; }));\n  view.querySelectorAll("button[data-creset]").forEach((b) => (b.onclick = () => {\n    const x = defs.find((q) => q.id === b.dataset.creset);\n    view.querySelector(`input[data-cmd="${x.id}"]`).value = x.defaults.join(", ");\n  }));\n\n  // ตัวอย่างข้อความตอบ (จำลองหน้าตาการ์ดคร่าว ๆ จากสีที่ตั้งไว้)\n  const sample = (t) => String(t).replace(/\\{(\\w+)\\}/g, (_, k) => s.sample_vars[k] ?? "…");\n  const styleOf = () => {\n    const o = {};\n    view.querySelectorAll(\'.sg-row[data-sk="msg"] [data-f]\').forEach((i) => (o[i.dataset.f] = i.value));\n    return o;\n  };\n  const SZ_PX = { xs: 12, sm: 14, md: 16, lg: 18 };\n  const paintPv = (k) => {\n    const el = view.querySelector(`[data-pv="${k}"]`); if (!el) return;\n    const box = el.closest(".msgbox"), st = styleOf();\n    const text = sample(box.querySelector(`[name="msg_${k}"]`).value);\n    const flexOn = view.querySelector(\'[name=flex_enabled]\').checked && (!box.querySelector(`[name="flex_m_${k}"]`) || box.querySelector(`[name="flex_m_${k}"]`).checked);\n    if (!flexOn || !box.querySelector(`[name="ttl_${k}"]`)) { el.innerHTML = `<div class="pv-text"></div>`; el.firstChild.textContent = text; return; }\n    const err = s.error_keys.includes(k);\n    el.innerHTML = `<div class="pv-card" style="background:${st.bodyBg};color:${st.text};font-size:${SZ_PX[st.size] || 14}px"><div class="pv-head" style="background:${err ? st.neg : st.headBg};color:${st.headText}"></div><div class="pv-body"></div></div>`;\n    el.querySelector(".pv-head").textContent = box.querySelector(`[name="ttl_${k}"]`).value;\n    el.querySelector(".pv-body").textContent = text;\n  };\n  const paintAllPv = () => view.querySelectorAll("[data-pv]").forEach((e) => paintPv(e.dataset.pv));\n  view.addEventListener("input", (e) => { if (e.target.closest(".msgbox") || e.target.closest(\'.sg-row[data-sk="msg"]\')) paintAllPv(); });\n  view.addEventListener("change", (e) => { if (e.target.closest(".msgbox") || e.target.name === "flex_enabled") paintAllPv(); });\n  view.querySelectorAll("[data-allflex]").forEach((b) => (b.onclick = () => {\n    b.closest(".card").querySelectorAll(\'[name^="flex_m_"]\').forEach((c) => (c.checked = b.dataset.allflex === "1"));\n    paintAllPv();\n  }));\n  view.querySelectorAll("button[data-reset]").forEach((b) => b.addEventListener("click", () => { const t = view.querySelector(`[name="ttl_${b.dataset.reset}"]`); if (t) t.value = s.title_defaults[b.dataset.reset] ?? "ข้อความ"; paintAllPv(); }));\n  paintAllPv();\n\n  // รูปหัวการ์ด\n  view.querySelectorAll("[data-up]").forEach((b) => (b.onclick = () => view.querySelector(`[data-file="${b.dataset.up}"]`).click()));\n  view.querySelectorAll("[data-file]").forEach((i) => (i.onchange = guard(async () => {\n    if (!i.files[0]) return;\n    await api(`/image/${i.dataset.file}`, { method: "POST", body: await resizeImage(i.files[0]) });\n    toast("อัปโหลดรูปแล้ว"); pageSettings(view);\n  })));\n  view.querySelectorAll("[data-del]").forEach((b) => (b.onclick = guard(async () => {\n    await api(`/image/${b.dataset.del}`, { method: "DELETE" }); toast("ลบรูปแล้ว"); pageSettings(view);\n  })));\n\n  // โทนสี\n  const thIn = (k) => view.querySelector(`[name="th_${k}"]`);\n  const paintTheme = () => {\n    const p = $("#themePrev");\n    p.style.background = `linear-gradient(180deg,${thIn("from").value},${thIn("to").value})`;\n    p.style.color = thIn("cream").value;\n    p.querySelector("b").style.color = thIn("gold").value;\n  };\n  ["from", "to", "gold", "cream"].forEach((k) => (thIn(k).oninput = paintTheme));\n  view.querySelectorAll("[data-preset]").forEach((b) => (b.onclick = () => {\n    const t = THEMES[b.dataset.preset];\n    ["from", "to", "gold", "cream"].forEach((k) => (thIn(k).value = t[k]));\n    paintTheme();\n  }));\n  paintTheme();\n  view.querySelectorAll("[data-sreset]").forEach((b) => (b.onclick = () => {\n    view.querySelectorAll(`.sg-row[data-sk="${b.dataset.sreset}"] [data-f]`).forEach((i) => (i.value = s.style_defaults[b.dataset.sreset][i.dataset.f]));\n  }));\n\n  // Rich Menu: ช่องปุ่มตามรูปแบบที่เลือก\n  const rmBtns = rm.buttons.map((b) => ({ ...b }));\n  const drawRm = () => {\n    const layout = $("[name=rm_layout]").value, [rows, c] = layout.split("x").map(Number), sz = s.richmenu_sizes[layout];\n    $("#rmGrid").style.gridTemplateColumns = `repeat(${c},1fr)`;\n    $("#rmGrid").innerHTML = Array.from({ length: rows * c }, (_, i) => {\n      const b = rmBtns[i] || (rmBtns[i] = { label: "", text: "" });\n      const isUri = b.type === "uri";\n      return `<div class="rm-cell"><b>ช่อง ${i + 1}</b><input data-rm="${i}" data-k="label" placeholder="ชื่อปุ่ม" value="${esc(b.label)}" maxlength="20">\n        <select data-rm="${i}" data-k="type"><option value="message" ${isUri ? "" : "selected"}>ส่งข้อความ</option><option value="uri" ${isUri ? "selected" : ""}>เปิดลิงก์</option></select>\n        ${isUri ? `<input data-rm="${i}" data-k="uri" placeholder="https://..." value="${esc(b.uri || "")}" maxlength="1000">` : `<input data-rm="${i}" data-k="text" placeholder="ข้อความที่ส่ง เช่น ช" value="${esc(b.text)}" maxlength="300">`}</div>`;\n    }).join("");\n    $("#rmHint").textContent = `ขนาดรูปที่ LINE ต้องการ ${sz.width}×${sz.height}px (ระบบครอบ/ย่อให้อัตโนมัติ)`;\n    $("#rmGrid").querySelectorAll("input,select").forEach((i) => {\n      i.oninput = () => { rmBtns[i.dataset.rm][i.dataset.k] = i.value; };\n      if (i.tagName === "SELECT") i.onchange = () => { rmBtns[i.dataset.rm].type = i.value; drawRm(); };\n    });\n  };\n  $("[name=rm_layout]").onchange = drawRm; drawRm();\n  $("#rmUp").onclick = () => $("#rmFile").click();\n  $("#rmFile").onchange = guard(async (e) => {\n    if (!e.target.files[0]) return;\n    const r = await resizeImage(e.target.files[0], { exact: s.richmenu_sizes[$("[name=rm_layout]").value] });\n    await api("/image/richmenu", { method: "POST", body: r });\n    toast("อัปโหลดรูปเมนูแล้ว (กด “บันทึกและใช้งาน” เพื่อให้มีผล)"); await save(true); pageSettings(view);\n  });\n  if ($("#rmDelImg")) $("#rmDelImg").onclick = guard(async () => { await api("/image/richmenu", { method: "DELETE" }); pageSettings(view); });\n\n  // รวบรวมค่าทั้งหมดแล้วบันทึก\n  const collect = () => {\n    const f = new FormData($("#f"));\n    const messages = {};\n    for (const k of Object.keys(s.message_defaults)) messages[k] = f.get(`msg_${k}`);\n    const cmds = {};\n    view.querySelectorAll("input[data-cmd]").forEach((i) => {\n      const x = defs.find((q) => q.id === i.dataset.cmd);\n      const list = i.value.split(/[,，]/).map((t) => t.trim()).filter(Boolean);\n      if (list.join("\\u0001") !== x.defaults.join("\\u0001")) cmds[x.id] = list;\n    });\n    return {\n      rates: Object.fromEntries(["tiger", "dragon", "pair", "tie"].map((k) => [k, Number(f.get(`rate_${k}`))])),\n      limits: { per_type: Object.fromEntries(["tiger", "dragon", "pair", "tie"].map((k) => [k, { min: Number(f.get(`lmin_${k}`)), max: Number(f.get(`lmax_${k}`)) }])), min_withdraw: Number(f.get("min_withdraw")) },\n      slip: { enabled: f.get("slip_enabled") === "on", in_groups: f.get("slip_groups") === "on", verify_receiver: f.get("slip_verify") === "on", min: Number(f.get("slip_min")), max: Number(f.get("slip_max")) },\n      messages, commands: cmds,\n      titles: Object.fromEntries(Object.keys(s.message_defaults).filter(textKey).map((k) => [k, f.get(`ttl_${k}`)])),\n      deposit: { bank: f.get("dep_bank"), name: f.get("dep_name"), number: f.get("dep_number") },\n      styles: Object.fromEntries([...view.querySelectorAll(".sg-row")].map((row) => {\n        const o = {};\n        row.querySelectorAll("[data-f]").forEach((i) => { if (i.value !== s.style_defaults[row.dataset.sk][i.dataset.f]) o[i.dataset.f] = i.value; });\n        return [row.dataset.sk, o];\n      })),\n      theme: { from: f.get("th_from"), to: f.get("th_to"), gold: f.get("th_gold"), cream: f.get("th_cream") },\n      flex: { enabled: f.get("flex_enabled") === "on", off: [...s.flex_keys.map(([k]) => k).filter((k) => f.get(`flex_${k}`) !== "on"), ...Object.keys(s.message_defaults).filter(textKey).filter((k) => f.get(`flex_m_${k}`) !== "on").map((k) => `m_${k}`)] },\n      richmenu: { layout: f.get("rm_layout"), name: f.get("rm_name"), chat_bar: f.get("rm_bar"), buttons: rmBtns },\n      sheets: { sheet_id: f.get("sh_id"), auto: f.get("sh_auto") },\n      register: { sources: String(f.get("reg_sources") || "").split("\\n") },\n    };\n  };\n  const save = async (quiet) => { await api("/settings", { method: "PUT", body: collect() }); if (quiet !== true) toast("บันทึกการตั้งค่าแล้ว (มีผลภายใน ~10 วินาที)"); };\n  $("#f").onsubmit = guard(async (e) => { e.preventDefault(); await save(); });\n\n  $("#copyReg").onclick = () => navigator.clipboard?.writeText(`${location.origin}/register`).then(() => toast("คัดลอกลิงก์แล้ว"));\n  $("#rmApply").onclick = guard(async () => {\n    await save(true);\n    await api("/richmenu/apply", { method: "POST" });\n    toast("ใช้งาน Rich Menu แล้ว"); pageSettings(view);\n  });\n  $("#rmOff").onclick = guard(async () => {\n    if (!confirmBox("ปิดและลบ Rich Menu ที่ใช้งานอยู่?")) return;\n    await api("/richmenu", { method: "DELETE" }); toast("ลบ Rich Menu แล้ว"); pageSettings(view);\n  });\n  $("#shNow").onclick = guard(async () => {\n    await save(true);\n    try { await api("/sheets/sync", { method: "POST" }); toast("สำรองลง Google Sheets แล้ว"); }\n    finally { pageSettings(view); }\n  });\n\n  // บอร์ดแคสต์\n  let bcImg = null;\n  $("#bc_up").onclick = () => $("#bc_file").click();\n  $("#bc_file").onchange = guard(async (e) => {\n    if (!e.target.files[0]) return;\n    bcImg = await resizeImage(e.target.files[0]);\n    $("#bc_prev").innerHTML = `<img src="${bcImg.data}" style="max-width:100%;max-height:200px;border-radius:8px">`;\n    $("#bc_clr").classList.remove("hidden");\n  });\n  $("#bc_clr").onclick = () => { bcImg = null; $("#bc_prev").textContent = "ยังไม่มีรูป (ไม่บังคับ)"; $("#bc_clr").classList.add("hidden"); };\n  const sendBc = (now) => guard(async () => {\n    const at = $("#bc_at").value;\n    if (!now && !at) throw new Error("เลือกเวลาส่ง");\n    const targets = { all_games: $("#bc_games").checked, oa_all: $("#bc_oa").checked, groups: [...view.querySelectorAll(".bc_g:checked")].map((i) => i.value) };\n    if (targets.oa_all && !confirmBox("จะส่งถึงผู้ติดตาม OA ทุกคน (นับโควตาข้อความตามจำนวนเพื่อน) ยืนยัน?")) return;\n    if (now && !confirmBox("ส่งทันทีเลย?")) return;\n    await api("/broadcasts", { method: "POST", body: { title: $("#bc_title").value, body: $("#bc_body").value, targets,\n      send_now: now, send_at: at ? new Date(at).toISOString() : undefined, ...(bcImg ? { image: bcImg.data, w: bcImg.w, h: bcImg.h } : {}) } });\n    toast(now ? "สั่งส่งแล้ว" : "ตั้งเวลาส่งแล้ว"); settingsTab = "broadcast"; pageSettings(view);\n  });\n  $("#bc_sched").onclick = sendBc(false);\n  $("#bc_now").onclick = sendBc(true);\n  view.querySelectorAll("[data-bcdel]").forEach((b) => (b.onclick = guard(async () => {\n    await api(`/broadcasts/${b.dataset.bcdel}`, { method: "DELETE" }); toast("ยกเลิกแล้ว"); pageSettings(view);\n  })));\n}\n\n// ---------- เสียงแจ้งเตือน (ตั้งไว้เฉพาะเบราว์เซอร์/เครื่องนี้) ----------\nconst SOUND_KINDS = [["withdraw", "มีรายการถอนใหม่"], ["member", "สมาชิกใหม่สมัคร"], ["group", "บอทเข้ากลุ่มใหม่"], ["other", "แจ้งเตือนอื่น ๆ"]];\nconst PRESETS = { ding: "ติ๊ง", chime: "ระฆังคู่", bell: "กระดิ่ง", coin: "เหรียญ", alert: "เตือน 3 จังหวะ", siren: "ไซเรน", knock: "เคาะ", none: "ไม่มีเสียง" };\nconst SND_DEFAULT = {\n  master: true,\n  kinds: {\n    withdraw: { on: true, sound: "alert", vol: 0.8 }, member: { on: true, sound: "chime", vol: 0.7 },\n    group: { on: true, sound: "ding", vol: 0.7 }, other: { on: true, sound: "ding", vol: 0.6 },\n  },\n};\nfunction sndCfg() {\n  try {\n    const c = JSON.parse(store.get("snd") || "null");\n    if (c && c.kinds) return { master: c.master !== false, kinds: { ...SND_DEFAULT.kinds, ...c.kinds } };\n  } catch { /* ใช้ค่าเริ่มต้น */ }\n  return structuredClone(SND_DEFAULT);\n}\nconst saveSnd = (c) => store.set("snd", JSON.stringify(c));\n\nlet actx = null;\nfunction audioCtx() {\n  if (!actx) { const C = window.AudioContext || window.webkitAudioContext; if (C) actx = new C(); }\n  return actx;\n}\n// เบราว์เซอร์ห้ามเล่นเสียงก่อนผู้ใช้กดอะไรสักครั้ง → ปลดล็อกเมื่อมีการคลิก/กดแป้น\nfor (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, () => { audioCtx()?.resume?.(); updateSoundHint(); }, { passive: true });\n\nfunction tone(a, vol, { f, f2, t = 0, d = 0.25, type = "sine", g = 0.3 }) {\n  const o = a.createOscillator(), gn = a.createGain();\n  const s0 = a.currentTime + t;\n  o.type = type;\n  o.frequency.setValueAtTime(f, s0);\n  if (f2) o.frequency.linearRampToValueAtTime(f2, s0 + d);\n  gn.gain.setValueAtTime(0.0001, s0);\n  gn.gain.exponentialRampToValueAtTime(Math.max(0.0001, g * vol), s0 + 0.02);\n  gn.gain.exponentialRampToValueAtTime(0.0001, s0 + d);\n  o.connect(gn); gn.connect(a.destination);\n  o.start(s0); o.stop(s0 + d + 0.05);\n}\nconst PLAY = {\n  ding: (a, v) => tone(a, v, { f: 880, d: 0.35 }),\n  chime: (a, v) => { tone(a, v, { f: 659, d: 0.3 }); tone(a, v, { f: 988, t: 0.18, d: 0.5 }); },\n  bell: (a, v) => [523, 1047, 1568].forEach((f, i) => tone(a, v, { f, d: 1.4, g: 0.22 / (i + 1) })),\n  coin: (a, v) => { tone(a, v, { f: 988, d: 0.1, type: "square", g: 0.12 }); tone(a, v, { f: 1319, t: 0.09, d: 0.4, type: "square", g: 0.12 }); },\n  alert: (a, v) => { for (let i = 0; i < 3; i++) tone(a, v, { f: i % 2 ? 660 : 880, t: i * 0.22, d: 0.2, type: "triangle", g: 0.35 }); },\n  siren: (a, v) => { for (let i = 0; i < 2; i++) tone(a, v, { f: 600, f2: 900, t: i * 0.5, d: 0.48, type: "sawtooth", g: 0.12 }); },\n  knock: (a, v) => { tone(a, v, { f: 180, d: 0.12, g: 0.6 }); tone(a, v, { f: 180, t: 0.2, d: 0.12, g: 0.6 }); },\n};\n\nfunction playSound(kind, { force = false } = {}) {\n  const c = sndCfg();\n  const k = c.kinds[kind] || c.kinds.other;\n  if (!force && (!c.master || !k.on)) return;\n  if (k.sound === "none") return;\n  const vol = Math.min(1, Math.max(0, Number(k.vol) || 0));\n  try {\n    if (k.sound === "custom") {\n      const url = store.get(`sndc_${kind}`);\n      if (url) { const au = new Audio(url); au.volume = vol; au.play().catch(updateSoundHint); return; }\n    }\n    const a = audioCtx();\n    if (!a) return;\n    if (a.state !== "running") { a.resume?.(); updateSoundHint(); }\n    (PLAY[k.sound] || PLAY.ding)(a, vol);\n  } catch (e) { console.warn("sound", e); }\n}\n\nfunction updateSoundHint() {\n  const el = $("#soundHint");\n  if (!el) return;\n  const need = sndCfg().master && (!actx || actx.state !== "running");\n  el.classList.toggle("hidden", !need);\n  const m = $("#mute");\n  if (m) { m.textContent = sndCfg().master ? "🔊" : "🔇"; m.title = sndCfg().master ? "ปิดเสียงแจ้งเตือน" : "เปิดเสียงแจ้งเตือน"; }\n}\n\n// ---------- notifications ----------\nlet seenNotif = new Set();\nlet firstPoll = true;\nconst guardQuiet = async (fn) => { try { await fn(); } catch { /* ignore */ } };\nconst NOTIF_PAGE = { withdraw: "#/withdrawals", group: "#/groups", member: "#/members" };\n\nasync function pollNotifications() {\n  await guardQuiet(async () => {\n    const d = await api("/notifications");\n    const unread = d.items.filter((n) => !n.is_read);\n    $("#bellCount").textContent = d.unread;\n    $("#bellCount").classList.toggle("hidden", !d.unread);\n    if (!firstPoll) {\n      const fresh = unread.filter((n) => !seenNotif.has(n.id));\n      fresh.slice(0, 3).forEach((n) => toast(`🔔 ${n.title}${n.body ? " — " + n.body : ""}`));\n      // เสียงแยกตามประเภท: ประเภทละ 1 ครั้งต่อรอบ\n      [...new Set(fresh.map((n) => (SOUND_KINDS.some(([k]) => k === n.kind) ? n.kind : "other")))].forEach((k, i) => setTimeout(() => playSound(k), i * 900));\n    }\n    unread.forEach((n) => seenNotif.add(n.id));\n    firstPoll = false;\n    const w = d.items.filter((n) => n.kind === "withdraw" && !n.is_read).length;\n    const link = $(\'#nav a[data-p="withdrawals"]\');\n    if (link) link.querySelector(".badge")?.remove();\n    if (link && w) link.insertAdjacentHTML("beforeend", `<span class="badge">${w}</span>`);\n    window._notifItems = d.items;\n    updateSoundHint();\n  });\n}\n\nfunction showNotifPanel() {\n  const p = $("#notifPanel");\n  if (!p.classList.contains("hidden")) return p.classList.add("hidden");\n  const items = window._notifItems || [];\n  p.innerHTML = `<div class="head">แจ้งเตือน<button class="btn small" id="readAll">อ่านทั้งหมด</button></div>` +\n    (items.length ? items.map((n) => `<div class="item ${n.is_read ? "" : "unread"}" data-id="${n.id}" data-kind="${n.kind}"><b>${esc(n.title)}</b><div class="muted">${esc(n.body || "")} · ${dt(n.created_at)}</div></div>`).join("") : `<div class="empty">ไม่มีแจ้งเตือน</div>`);\n  p.classList.remove("hidden");\n  $("#readAll", p).onclick = guard(async () => { await api("/notifications/read", { method: "POST", body: {} }); p.classList.add("hidden"); pollNotifications(); });\n  p.querySelectorAll(".item").forEach((el) => (el.onclick = guard(async () => {\n    await api("/notifications/read", { method: "POST", body: { ids: [Number(el.dataset.id)] } });\n    p.classList.add("hidden");\n    location.hash = NOTIF_PAGE[el.dataset.kind] || "#/dashboard";\n    pollNotifications();\n  })));\n}\n\n// ---------- router ----------\nconst ROUTES = { dashboard: pageDashboard, members: pageMembers, withdrawals: pageWithdrawals, rounds: pageRounds, groups: pageGroups, transactions: pageTransactions, notifications: pageNotifications, settings: pageSettings };\n\nasync function route() {\n  if (!auth.access) return;\n  stopTimers();\n  const id = (location.hash.replace(/^#\\//, "") || "dashboard").split("?")[0];\n  const page = PAGES.find((p) => p.id === id) || PAGES[0];\n  $("#title").textContent = page.t;\n  document.title = `${page.t} · เสือมังกร`;\n  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.p === page.id));\n  $("#notifPanel").classList.add("hidden");\n  const view = $("#view");\n  view.innerHTML = `<div class="empty">กำลังโหลด…</div>`;\n  try {\n    await ROUTES[page.id](view);\n  } catch (e) {\n    view.innerHTML = `<div class="card"><p class="error">${esc(e.message)}</p></div>`;\n  }\n}\n\nfunction enterApp() {\n  $("#login").classList.add("hidden");\n  $("#app").classList.remove("hidden");\n  $("#who").textContent = auth.email || "";\n  $("#nav").innerHTML = PAGES.map((p) => `<a href="#/${p.id}" data-p="${p.id}"><span>${p.icon}</span>${p.t}</a>`).join("");\n  firstPoll = true;\n  seenNotif = new Set();\n  pollNotifications();\n  window._notifTimer && clearInterval(window._notifTimer);\n  window._notifTimer = setInterval(pollNotifications, 8000);\n  route();\n}\n\n$("#loginForm").onsubmit = async (e) => {\n  e.preventDefault();\n  $("#loginError").textContent = "";\n  const f = new FormData(e.target);\n  try {\n    const res = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: f.get("email"), password: f.get("password") }) });\n    const d = await res.json();\n    if (!res.ok) throw new Error(d.error || "เข้าสู่ระบบไม่สำเร็จ");\n    saveAuth({ access: d.access_token, refresh: d.refresh_token, email: d.email });\n    e.target.reset();\n    enterApp();\n  } catch (err) {\n    $("#loginError").textContent = err.message;\n  }\n};\n$("#logout").onclick = logout;\n$("#bell").onclick = showNotifPanel;\n$("#mute").onclick = () => { const c = sndCfg(); c.master = !c.master; saveSnd(c); updateSoundHint(); if (c.master) playSound("ding", { force: true }); };\nwindow.addEventListener("hashchange", route);\n\nif (auth.access) enterApp();\nelse $("#login").classList.remove("hidden");\n' }, "/register": { "type": "text/html; charset=utf-8", "body": '<!doctype html>\n<html lang="th">\n<head>\n<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="robots" content="noindex, nofollow"><title>ลงทะเบียนสมาชิก</title>\n<style>\n:root{--bg:#f4f1fa;--card:#fff;--ink:#1f1633;--mute:#6b6480;--line:#ddd6ee;--main:#6A2C9E;--gold:#FFD76A}\n@media(prefers-color-scheme:dark){:root{--bg:#120a1f;--card:#1c1230;--ink:#f3ecff;--mute:#a79cc2;--line:#3a2b57}}\n*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,"Noto Sans Thai",sans-serif;min-height:100vh;display:flex;justify-content:center;padding:16px}\n.box{width:100%;max-width:440px;background:var(--card);border-radius:18px;padding:22px 18px;box-shadow:0 6px 30px #0002;align-self:flex-start}\nh1{margin:0 0 4px;font-size:22px;text-align:center}.sub{color:var(--mute);text-align:center;margin:0 0 16px;font-size:14px}\nlabel{display:block;font-weight:600;margin:14px 0 6px}label i{color:#d33;font-style:normal}label small{font-weight:400;color:var(--mute)}\ninput,select{width:100%;font:inherit;padding:12px;border:1px solid var(--line);border-radius:10px;background:transparent;color:var(--ink)}\n.btn{display:block;width:100%;font:inherit;font-weight:700;border:0;border-radius:12px;padding:13px;cursor:pointer;margin-top:10px}\n.main{background:var(--main);color:var(--gold)}.line{background:#06C755;color:#fff}.ghost{background:transparent;color:var(--mute);border:1px solid var(--line)}\n.me{display:flex;align-items:center;gap:10px;background:var(--bg);border-radius:12px;padding:10px;margin-bottom:6px}.me img{width:44px;height:44px;border-radius:50%;object-fit:cover}\n.err{color:#d33;margin:10px 0 0;min-height:1.2em;font-size:14px}.hidden{display:none}.ok{text-align:center}.ok b{font-size:34px;color:var(--main);display:block;margin:8px 0}\n</style></head>\n<body><div class="box">\n<h1>🐯 ลงทะเบียนสมาชิก 🐉</h1>\n<div id="v-login"><p class="sub">เข้าสู่ระบบด้วย LINE เพื่อลงทะเบียน</p><a class="btn line" id="loginBtn" href="/api/line/login" style="text-align:center;text-decoration:none">เข้าสู่ระบบด้วย LINE</a><p class="err" id="e0"></p></div>\n<form id="v-form" class="hidden" autocomplete="off">\n  <div class="me"><img id="pic" alt=""><div><div id="dn" style="font-weight:700"></div><div class="sub" style="margin:0;text-align:left">บัญชี LINE ของคุณ</div></div></div>\n  <label>ชื่อ-นามสกุล <i>*</i><input id="name" required maxlength="100" placeholder="ชื่อ นามสกุล (ตรงกับบัญชีธนาคาร)"></label>\n  <label>ธนาคาร <i>*</i><select id="bank" required><option value="">-- เลือกธนาคาร --</option></select></label>\n  <label>เลขบัญชี <i>*</i><input id="acct" required inputmode="numeric" maxlength="24" placeholder="ตัวเลขเท่านั้น"></label>\n  <label>รู้จักเราผ่าน <small>(ไม่บังคับ)</small><select id="src"><option value="">-- ไม่เลือกก็ได้ --</option></select></label>\n  <p class="err" id="e1"></p>\n  <button class="btn main" type="submit" id="go">ลงทะเบียน</button>\n  <button class="btn ghost" type="button" id="cancel">ยกเลิก</button>\n</form>\n<div id="v-done" class="ok hidden"><div style="font-size:48px">✅</div><h3 id="doneT">ลงทะเบียนสำเร็จ</h3><div>ID สมาชิกของคุณ</div><b id="mno"></b><p class="sub">กลับไปที่ LINE แล้วเข้ากลุ่มเดิมพันได้เลย</p></div>\n<div id="v-cancel" class="ok hidden"><div style="font-size:48px">👋</div><h3>ยกเลิกการลงทะเบียนแล้ว</h3><p class="sub">ปิดหน้านี้เพื่อกลับไปที่ LINE</p></div>\n</div>\n<script>\nconst $=s=>document.querySelector(s);\nconst show=id=>["v-login","v-form","v-done","v-cancel"].forEach(x=>$("#"+x).classList.toggle("hidden",x!==id));\nconst hash=new URLSearchParams(location.hash.slice(1));let T=hash.get("t");\nif(hash.has("cancel")){show("v-cancel")}\nelse if(T){history.replaceState(null,"","/register");init()}\nasync function init(){\n  try{\n    const r=await fetch("/api/line/info?t="+encodeURIComponent(T));const d=await r.json();\n    if(!r.ok){show("v-login");$("#e0").textContent=d.error||"เกิดข้อผิดพลาด";return}\n    if(d.existing){$("#mno").textContent=d.existing;$("#doneT").textContent="คุณลงทะเบียนไว้แล้ว";show("v-done");return}\n    $("#dn").textContent=d.name;if(d.picture)$("#pic").src=d.picture;else $("#pic").remove();\n    for(const b of d.banks){const o=document.createElement("option");o.value=o.textContent=b;$("#bank").append(o)}\n    for(const b of d.sources){const o=document.createElement("option");o.value=o.textContent=b;$("#src").append(o)}\n    show("v-form");\n  }catch{show("v-login");$("#e0").textContent="เชื่อมต่อไม่ได้ กรุณาลองใหม่"}\n}\n$("#v-form").onsubmit=async e=>{\n  e.preventDefault();$("#e1").textContent="";$("#go").disabled=true;\n  try{\n    const r=await fetch("/api/line/register",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({t:T,real_name:$("#name").value,bank:$("#bank").value,account:$("#acct").value,source:$("#src").value})});\n    const d=await r.json();\n    if(!r.ok){$("#e1").textContent=d.error||"เกิดข้อผิดพลาด";if(r.status===401){show("v-login");$("#e0").textContent=d.error}return}\n    $("#mno").textContent=d.member_no;if(d.existing)$("#doneT").textContent="คุณลงทะเบียนไว้แล้ว";show("v-done");\n  }catch{$("#e1").textContent="เชื่อมต่อไม่ได้ กรุณาลองใหม่"}finally{$("#go").disabled=false}\n};\n$("#cancel").onclick=()=>{$("#v-form").reset();show("v-cancel");try{window.close()}catch{}};\n</script></body></html>\n' } };

// src/index.flat.js
var index_flat_default = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/webhook" && request.method === "POST") return handleWebhook(request, env, ctx);
    if (url.pathname.startsWith("/api/line/")) return handleLineLogin(request, env);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, ctx);
    if (url.pathname.startsWith("/img/") && request.method === "GET") return serveImage(request, env);
    if (url.pathname === "/health") return new Response("ok");
    const page2 = (request.method === "GET" || request.method === "HEAD") && WEB[url.pathname];
    if (page2) {
      return new Response(request.method === "HEAD" ? null : page2.body, {
        headers: { "content-type": page2.type, "cache-control": "no-cache", "x-robots-tag": "noindex, nofollow" }
      });
    }
    return new Response("Not found", { status: 404 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  }
};
export {
  index_flat_default as default
};
