// ตัวจับคำสั่ง (ฟังก์ชันล้วน ไม่แตะฐานข้อมูล ทดสอบง่าย)
// เพิ่มคำสั่งใหม่: เติม pattern ที่นี่ แล้วไปเพิ่ม handler ใน handlers/game.js

const THAI_DIGITS = "๐๑๒๓๔๕๖๗๘๙";

export function normalize(raw) {
  let t = String(raw ?? "")
    .normalize("NFKC") // ตัวเลข/สัญลักษณ์เต็มความกว้าง → ปกติ
    .replace(/[​-‍﻿]/g, "")
    .trim();
  t = t.replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)));
  return t;
}

const BET_TYPES = { ส: "tiger", ม: "dragon", ค: "pair", เสมอ: "tie" };
const RESULTS = new Set(["มค", "สค", "เสมอ", "ส", "ม"]);

/**
 * คืน null ถ้าไม่ใช่คำสั่ง (บอทจะเงียบ)
 * คืน { cmd, ... } ถ้าเป็นคำสั่งที่รู้จัก
 */
export function parseCommand(raw) {
  const text = normalize(raw);
  if (!text || text.length > 60) return null;
  let m;

  // ----- สมาชิก -----
  if ((m = text.match(/^(ส|ม|ค|เสมอ)\s*\/\s*(\d{1,9})$/))) {
    return { cmd: "bet", type: BET_TYPES[m[1]], amount: parseInt(m[2], 10) };
  }
  if (text === "ย") return { cmd: "cancel" };
  if (text === "ช") return { cmd: "me" };
  if ((m = text.match(/^ถอน\s*\/\s*(\d{1,9}(?:\.\d{1,2})?)$/))) {
    return { cmd: "withdraw", amount: parseFloat(m[1]) };
  }

  // ----- แอดมิน: เครดิต 001+500 / 001-500 -----
  if ((m = text.match(/^(\d{3,})\s*([+\-])\s*(\d{1,9}(?:\.\d{1,2})?)$/))) {
    return { cmd: "credit", memberNo: m[1], sign: m[2], amount: parseFloat(m[3]) };
  }

  // ----- แอดมิน: ควบคุมรอบ -----
  if (/^o$/i.test(text)) return { cmd: "open" };
  if (/^x$/i.test(text)) return { cmd: "close" };
  if (/^a$/i.test(text)) return { cmd: "list" };
  if (/^y$/i.test(text)) return { cmd: "settle" };
  if (/^cc$/i.test(text)) return { cmd: "clear" };
  if (RESULTS.has(text)) return { cmd: "result", result: text };

  // ----- กลุ่มแอดมิน: ถอน -----
  if (text === "ถอนรอ") return { cmd: "wd_list" };
  if ((m = text.match(/^ยืนยันถอน\s*#?\s*(\d{1,9})$/))) return { cmd: "wd_confirm", id: parseInt(m[1], 10) };
  if ((m = text.match(/^ยกเลิกถอน\s*#?\s*(\d{1,9})$/))) return { cmd: "wd_cancel", id: parseInt(m[1], 10) };

  return null;
}

// คำสั่งที่ "คนยังไม่เป็นสมาชิก" พิมพ์แล้วบอทจะตอบว่า "ยังไม่ได้เป็นสมาชิก"
export const MEMBER_COMMANDS = new Set(["bet", "cancel", "me", "withdraw"]);

// คำสั่งที่ต้องเป็นแอดมินไลน์
export const ADMIN_COMMANDS = new Set([
  "credit", "open", "close", "list", "settle", "clear", "result",
  "wd_list", "wd_confirm", "wd_cancel",
]);

// ----- ลงทะเบียนผ่าน OA -----
export function isRegistrationMessage(raw) {
  const t = normalize(raw);
  return /ชื่อ\s*:/.test(t) && /บัญชี\s*:/.test(t) && /ธนาคาร\s*:/.test(t);
}

export function parseRegistration(raw) {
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

export function parseLinkCode(raw) {
  const m = normalize(raw).match(/^ผูก\s*(\d{6})$/);
  return m ? m[1] : null;
}
