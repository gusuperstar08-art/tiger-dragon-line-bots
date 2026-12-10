// ข้อความตอบของบอท — แก้ได้จากหน้าเว็บ (ตั้งค่า > ข้อความบอท)
// ใช้ {ตัวแปร} แทนค่า เช่น {name} {credit}

export const DEFAULT_MESSAGES = {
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
  register_help:
    "สมัครสมาชิก พิมพ์แบบนี้:\nชื่อ: ชื่อจริง นามสกุล\nบัญชี: xxxxxxxxxx\nธนาคาร: ชื่อธนาคาร",
  register_ok: "ลงทะเบียนสำเร็จ\nคุณ {name}\nID: {id}\nเครดิต: 0\n\nเข้ากลุ่มเดิมพันแล้วพิมพ์คำสั่งได้เลย",
  register_exists: "คุณลงทะเบียนไปแล้ว\nID: {id}",
  register_bad: "รูปแบบไม่ถูกต้อง\n\nพิมพ์แบบนี้:\nชื่อ: ชื่อจริง นามสกุล\nบัญชี: xxxxxxxxxx (ตัวเลขเท่านั้น)\nธนาคาร: ชื่อธนาคาร",
  link_ok: "ผูกบัญชีไลน์สำเร็จ\nID: {id}\nเครดิต: {credit} 💰",
  link_bad: "รหัสผูกบัญชีไม่ถูกต้องหรือหมดอายุ กรุณาติดต่อแอดมิน",
  link_in_use: "บัญชีไลน์นี้ผูกกับสมาชิกอื่นอยู่แล้ว กรุณาติดต่อแอดมิน",
  follow: "ยินดีต้อนรับ\n\n{register_help}",
};

// คำอธิบายตัวแปรที่ใช้ได้ (แสดงในหน้าเว็บ)
export const MESSAGE_HINTS = {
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
};

let cache = { at: 0, value: {} };

export async function loadMessages(db) {
  if (Date.now() - cache.at > 10_000) {
    try {
      const row = await db.one("settings?key=eq.messages&select=value");
      cache = { at: Date.now(), value: row?.value || {} };
    } catch (e) {
      console.error("loadMessages", e.message);
      cache.at = Date.now();
    }
  }
  return { ...DEFAULT_MESSAGES, ...cache.value };
}

export function render(template, vars = {}) {
  return String(template).replace(/\{(\w+)\}/g, (_, k) => (vars[k] === undefined ? `{${k}}` : vars[k]));
}

// เลขเงิน: ตัด .00 ออก, ใส่ , คั่นหลักพัน
export function fmt(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n);
  const s = Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  const [i, d] = s.split(".");
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (d ? "." + d : "");
}

export const TYPE_TH = { tiger: "เสือ", dragon: "มังกร", pair: "คู่", tie: "เสมอ" };
export const RESULT_TH = {
  มค: "มังกรชนะ + คู่",
  สค: "เสือชนะ + คู่",
  เสมอ: "เสมอ + คู่",
  ส: "เสือชนะ",
  ม: "มังกรชนะ",
};
export const STATUS_TH = { open: "เปิดรับเดิมพัน", closed: "ปิดรับแล้ว", settled: "สรุปแล้ว" };
