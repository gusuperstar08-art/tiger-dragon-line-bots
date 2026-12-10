import test from "node:test";
import assert from "node:assert/strict";
import { parseCommand, parseRegistration, isRegistrationMessage, parseLinkCode, normalize } from "../src/parse.js";
import { fmt, render } from "../src/messages.js";
import { chunkText } from "../src/line.js";

test("เดิมพัน 4 แบบ", () => {
  assert.deepEqual(parseCommand("ส/100"), { cmd: "bet", type: "tiger", amount: 100 });
  assert.deepEqual(parseCommand("ม/50"), { cmd: "bet", type: "dragon", amount: 50 });
  assert.deepEqual(parseCommand("ค/20"), { cmd: "bet", type: "pair", amount: 20 });
  assert.deepEqual(parseCommand("เสมอ/10"), { cmd: "bet", type: "tie", amount: 10 });
  assert.deepEqual(parseCommand(" ส / 100 "), { cmd: "bet", type: "tiger", amount: 100 });
  assert.deepEqual(parseCommand("ส／１００"), { cmd: "bet", type: "tiger", amount: 100 }); // เต็มความกว้าง
  assert.deepEqual(parseCommand("ส/๑๐๐"), { cmd: "bet", type: "tiger", amount: 100 }); // เลขไทย
});

test("ผล 5 แบบ และไม่ชนกับเดิมพัน", () => {
  for (const r of ["มค", "สค", "เสมอ", "ส", "ม"]) assert.deepEqual(parseCommand(r), { cmd: "result", result: r });
  assert.equal(parseCommand("เสมอ/20").cmd, "bet");
});

test("คำสั่งสมาชิก/แอดมิน", () => {
  assert.equal(parseCommand("ย").cmd, "cancel");
  assert.equal(parseCommand("ช").cmd, "me");
  assert.deepEqual(parseCommand("ถอน/500"), { cmd: "withdraw", amount: 500 });
  assert.deepEqual(parseCommand("001+500"), { cmd: "credit", memberNo: "001", sign: "+", amount: 500 });
  assert.deepEqual(parseCommand("012-30.5"), { cmd: "credit", memberNo: "012", sign: "-", amount: 30.5 });
  for (const [t, c] of [["O", "open"], ["x", "close"], ["A", "list"], ["y", "settle"], ["Cc", "clear"], ["CC", "clear"]]) {
    assert.equal(parseCommand(t).cmd, c);
  }
  assert.deepEqual(parseCommand("ยืนยันถอน 12"), { cmd: "wd_confirm", id: 12 });
  assert.deepEqual(parseCommand("ยกเลิกถอน #7"), { cmd: "wd_cancel", id: 7 });
  assert.equal(parseCommand("ถอนรอ").cmd, "wd_list");
});

test("ข้อความคุยกัน → null (บอทเงียบ)", () => {
  for (const t of ["สวัสดี", "555", "ส่วนผมเอาเสือ", "ม้า", "ส/", "ส/abc", "ถอน/", "ถอน/0abc", "ใครแทงบ้าง", "ok", "ค", "", "ส/100 นะ", "x2", "oo"]) {
    assert.equal(parseCommand(t), null, t);
  }
});

test("ลงทะเบียน", () => {
  const t = "ชื่อ: สมชาย ใจดี\nบัญชี: 123-4-56789-0\nธนาคาร: กสิกร";
  assert.ok(isRegistrationMessage(t));
  assert.deepEqual(parseRegistration(t), { realName: "สมชาย ใจดี", bankAccount: "1234567890", bankName: "กสิกร" });
  assert.ok(parseRegistration("ชื่อ: ก\nเลขบัญชี: 1234567890\nธนาคาร: ไทยพาณิชย์"));
  assert.equal(parseRegistration("ชื่อ: ก\nบัญชี: abc\nธนาคาร: x"), null);
  assert.equal(isRegistrationMessage("สวัสดี"), false);
  assert.equal(parseLinkCode("ผูก 123456"), "123456");
  assert.equal(parseLinkCode("ผูก 12345"), null);
});

test("fmt / render / chunk", () => {
  assert.equal(fmt(1000), "1,000");
  assert.equal(fmt("1280.00"), "1,280");
  assert.equal(fmt(12.5), "12.5");
  assert.equal(fmt(-400), "-400");
  assert.equal(render("a {x} {y}", { x: 1 }), "a 1 {y}");
  const long = Array.from({ length: 2000 }, (_, i) => "line " + i).join("\n");
  const parts = chunkText(long);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 4500));
  assert.equal(parts.join("\n"), long);
  assert.equal(normalize("  ๑๒๓ "), "123");
});
