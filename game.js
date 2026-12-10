// คำสั่งในกลุ่มเดิมพัน + กลุ่มแอดมิน
import { fmt, render, TYPE_TH, RESULT_TH, STATUS_TH } from "../messages.js";
import { nameOf, pushAdminGroup, creditMessage } from "./context.js";

// ---------- สมาชิก ----------
async function openRoundOf(ctx, group) {
  return ctx.db.one(`rounds?group_id=eq.${group.id}&status=eq.open&select=*&limit=1`);
}

async function cmdBet(ctx, group, member, c) {
  const round = await openRoundOf(ctx, group);
  if (!round) return ctx.say("no_open_round");
  const r = await ctx.db.rpc("place_bet", {
    p_round: round.id, p_member: member.id, p_type: c.type, p_amount: c.amount,
  });
  if (r.ok) {
    const summary = r.bets.map((b) => `${TYPE_TH[b.type]}=${fmt(b.amount)}`).join(" | ");
    return ctx.say("bet_ok", {
      name: nameOf(member), type: TYPE_TH[c.type], amount: fmt(c.amount), summary, credit: fmt(r.credit),
    });
  }
  switch (r.error) {
    case "no_credit": return ctx.say("no_credit", { credit: fmt(r.credit) });
    case "below_min": return ctx.say("bet_below_min", { min: fmt(r.min) });
    case "over_max": return ctx.say("bet_over_max", { max: fmt(r.max), type: TYPE_TH[c.type], current: fmt(r.current) });
    case "opposite_bet": return ctx.say("bet_opposite");
    case "round_closed": return ctx.say("no_open_round");
    case "suspended": return ctx.say("suspended");
    default: console.error("place_bet", r); return;
  }
}

async function cmdCancel(ctx, group, member) {
  const round = await openRoundOf(ctx, group);
  if (!round) return ctx.say("cancel_closed");
  const r = await ctx.db.rpc("cancel_bets", { p_round: round.id, p_member: member.id });
  if (r.ok) return ctx.say("cancel_ok", { amount: fmt(r.refund), credit: fmt(r.credit) });
  if (r.error === "no_bets") return ctx.say("cancel_none");
  if (r.error === "round_closed") return ctx.say("cancel_closed");
}

async function cmdMe(ctx, group, member) {
  const fresh = await ctx.db.one(`members?id=eq.${member.id}&select=credit,member_no,line_display_name,real_name`);
  const lines = [render(ctx.msgs.profile, { name: nameOf(fresh), id: fresh.member_no, credit: fmt(fresh.credit) })];
  if (group) {
    const round = await ctx.db.one(`rounds?group_id=eq.${group.id}&status=in.(open,closed)&select=id,round_number&limit=1`);
    if (round) {
      const bets = await ctx.db.get(`bets?round_id=eq.${round.id}&member_id=eq.${member.id}&status=eq.active&select=bet_type,amount&order=bet_type`);
      if (bets.length) {
        lines.push("", `รายการเดิมพัน รอบ #${round.round_number}`);
        let total = 0;
        for (const b of bets) {
          lines.push(`${TYPE_TH[b.bet_type]}          ${fmt(b.amount)} 💰`);
          total += Number(b.amount);
        }
        lines.push(`หักเครดิตล่วงหน้า    ${fmt(total)} 💰`);
      }
    }
  }
  return ctx.send(lines.join("\n"));
}

async function cmdWithdraw(ctx, group, member, c) {
  const r = await ctx.db.rpc("request_withdraw", { p_member: member.id, p_amount: c.amount, p_group: group.id });
  if (r.ok) {
    await ctx.say("withdraw_started", { name: nameOf(member), amount: fmt(c.amount), credit: fmt(r.credit) });
    await pushAdminGroup(ctx.env, ctx.db, withdrawNotice(r));
    return;
  }
  switch (r.error) {
    case "pending_exists": return ctx.say("withdraw_busy");
    case "no_credit": return ctx.say("no_credit", { credit: fmt(r.credit) });
    case "below_min_withdraw": return ctx.say("withdraw_below_min", { min: fmt(r.min) });
    case "suspended": return ctx.say("suspended");
  }
}

export function withdrawNotice(r) {
  return [
    `🔔 รายการถอนใหม่ #${r.withdrawal_id}`,
    `สมาชิก: ${r.name} (ID ${r.member_no})`,
    `ชื่อจริง: ${r.real_name || "-"}`,
    `ธนาคาร: ${r.bank_name || "-"}`,
    `เลขบัญชี: ${r.bank_account || "-"}`,
    `จำนวน: ${fmt(r.amount)} 💰`,
    "",
    `ยืนยันโอนแล้วพิมพ์: ยืนยันถอน ${r.withdrawal_id}`,
    `ยกเลิก (คืนเครดิต): ยกเลิกถอน ${r.withdrawal_id}`,
  ].join("\n");
}

// ---------- แอดมินในกลุ่มเดิมพัน ----------
async function cmdCredit(ctx, member, c) {
  const delta = c.sign === "+" ? c.amount : -c.amount;
  const r = await ctx.db.rpc("adjust_credit", {
    p_member_no: c.memberNo, p_delta: delta, p_by: `line:${member.member_no}`, p_note: null,
  });
  if (r.ok) return ctx.send(creditMessage(ctx.msgs, r, c));
  if (r.error === "no_member") return ctx.send(`ไม่พบสมาชิก ID: ${c.memberNo}`);
  if (r.error === "no_credit") return ctx.send(`หักไม่ได้ เครดิตคงเหลือมีแค่ ${fmt(r.credit)} 💰`);
}

async function cmdOpen(ctx, group) {
  const r = await ctx.db.rpc("open_round", { p_group: group.id });
  if (r.ok) return ctx.say("round_open", { round: r.round_number });
  if (r.error === "round_exists") {
    return ctx.say("round_exists", { round: r.round_number, status: STATUS_TH[r.status] || r.status });
  }
}

async function cmdClose(ctx, group) {
  const r = await ctx.db.rpc("close_round", { p_group: group.id });
  if (r.ok) return ctx.say("round_close", { round: r.round_number });
  return ctx.send("ไม่มีรอบที่เปิดรับเดิมพันอยู่");
}

async function cmdList(ctx, group) {
  const round = await ctx.db.one(`rounds?group_id=eq.${group.id}&status=in.(open,closed)&select=id,round_number&limit=1`);
  if (!round) return ctx.send("ไม่มีรอบปัจจุบัน");
  const bets = await ctx.db.get(
    `bets?round_id=eq.${round.id}&status=eq.active&select=bet_type,amount,member_id,members(member_no,line_display_name,real_name)&order=created_at`
  );
  if (!bets.length) return ctx.send(`รายการเดิมพันรอบที่ #${round.round_number}\nยังไม่มีรายการ`);

  const by = new Map();
  const totals = { tiger: 0, dragon: 0, pair: 0, tie: 0 };
  for (const b of bets) {
    if (!by.has(b.member_id)) by.set(b.member_id, { name: nameOf(b.members), items: [] });
    by.get(b.member_id).items.push(`${TYPE_TH[b.bet_type]}=${fmt(b.amount)}`);
    totals[b.bet_type] += Number(b.amount);
  }
  const lines = [`รายการเดิมพันรอบที่ #${round.round_number}`, ""];
  for (const v of by.values()) lines.push(`คุณ ${v.name}`, v.items.join(" | "), "────────────────");
  lines.push(
    `รวม: เสือ=${fmt(totals.tiger)} | มังกร=${fmt(totals.dragon)} | คู่=${fmt(totals.pair)} | เสมอ=${fmt(totals.tie)}`
  );
  return ctx.send(lines.join("\n"));
}

async function cmdResult(ctx, group, c) {
  const r = await ctx.db.rpc("set_result", { p_group: group.id, p_result: c.result });
  if (r.ok) {
    return ctx.send(
      `บันทึกผลรอบ #${r.round_number}: ${c.result} (${RESULT_TH[c.result]})\nพิมพ์ Y เพื่อสรุปจ่ายเงิน\n(ถ้าผิด พิมพ์ Cc แล้วพิมพ์ผลใหม่)`
    );
  }
  if (r.error === "still_open") return ctx.send("ยังไม่ปิดรอบ กรุณาพิมพ์ X ก่อน");
  if (r.error === "no_round") return ctx.send("ไม่มีรอบที่รอประกาศผล");
}

async function cmdClear(ctx, group) {
  const r = await ctx.db.rpc("clear_result", { p_group: group.id });
  if (r.ok) return ctx.send(`ล้างผลรอบ #${r.round_number} แล้ว\nพิมพ์ผลใหม่ได้ (มค / สค / เสมอ / ส / ม)`);
  return ctx.send("ไม่มีผลรอบปัจจุบันให้แก้ (หรือสรุปไปแล้ว)");
}

async function cmdSettle(ctx, group) {
  const r = await ctx.db.rpc("settle_round", { p_group: group.id });
  if (r.error === "no_closed_round") return ctx.send("ไม่มีรอบที่ปิดแล้วสำหรับสรุป\nต้อง X แล้วใส่ผล แล้วค่อย Y");
  if (r.error === "no_result") return ctx.send(`รอบ #${r.round_number} ยังไม่ได้ใส่ผล (มค / สค / เสมอ / ส / ม)`);
  if (!r.ok) return;
  const lines = [`สรุปผลเดิมพัน รอบที่ #${r.round_number}`, `ผล: ${r.result} (${RESULT_TH[r.result]})`, ""];
  if (!r.members.length) lines.push("ไม่มีรายการเดิมพัน");
  for (const s of r.members) {
    const sign = s.net >= 0 ? `+${fmt(s.net)}` : `${fmt(s.net)}`;
    lines.push(`คุณ ${s.name}`, `${sign}          ${fmt(s.credit)} 💰`, "────────────────");
  }
  return ctx.send(lines.join("\n"));
}

// ---------- กลุ่มแอดมิน: ถอน ----------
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
      action === "confirm"
        ? `✅ ยืนยันถอนสำเร็จ #${r.id}\n${r.name} (ID ${r.member_no}) จำนวน ${fmt(r.amount)} 💰`
        : `✅ ยกเลิกรายการถอนสำเร็จ #${r.id}\nคืนเครดิต ${fmt(r.amount)} 💰 ให้ ${r.name} (ID ${r.member_no})`
    );
  }
  if (r.error === "not_found") return ctx.send(`ไม่พบรายการถอน #${c.id}`);
  if (r.error === "already_resolved") return ctx.send(`รายการ #${c.id} ดำเนินการไปแล้ว`);
}

// ---------- ตัวแจกคำสั่ง ----------
export async function dispatchGame(ctx, group, member, c) {
  if (group.kind === "admin") {
    switch (c.cmd) {
      case "me": return cmdMe(ctx, null, member);
      case "credit": return cmdCredit(ctx, member, c);
      case "wd_list": return cmdWdList(ctx);
      case "wd_confirm": return cmdWdResolve(ctx, member, c, "confirm");
      case "wd_cancel": return cmdWdResolve(ctx, member, c, "cancel");
      default: return; // กลุ่มแอดมินไม่รับเดิมพัน/คำสั่งรอบ
    }
  }
  switch (c.cmd) {
    case "bet": return cmdBet(ctx, group, member, c);
    case "cancel": return cmdCancel(ctx, group, member);
    case "me": return cmdMe(ctx, group, member);
    case "withdraw": return cmdWithdraw(ctx, group, member, c);
    case "credit": return cmdCredit(ctx, member, c);
    case "open": return cmdOpen(ctx, group);
    case "close": return cmdClose(ctx, group);
    case "list": return cmdList(ctx, group);
    case "result": return cmdResult(ctx, group, c);
    case "clear": return cmdClear(ctx, group);
    case "settle": return cmdSettle(ctx, group);
    default: return; // wd_* ใช้ได้เฉพาะกลุ่มแอดมิน (กันเลขบัญชีหลุดในกลุ่มเดิมพัน)
  }
}
