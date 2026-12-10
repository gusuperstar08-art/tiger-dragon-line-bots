// ตัวช่วยกลางที่ handler ใช้ร่วมกัน
import { loadMessages, render, fmt } from "../messages.js";
import { reply, push, getProfile } from "../line.js";

export async function makeCtx(env, db, event) {
  const msgs = await loadMessages(db);
  const src = event.source || {};
  const ctx = {
    env,
    db,
    event,
    userId: src.userId,
    groupId: src.type === "group" ? src.groupId : src.type === "room" ? src.roomId : null,
    replyToken: event.replyToken,
    msgs,
    // ตอบด้วยข้อความจากแม่แบบ
    say(key, vars) {
      return this.send(render(msgs[key] ?? key, vars));
    },
    send(messages) {
      return reply(env, this.replyToken, messages, this.groupId || this.userId);
    },
  };
  return ctx;
}

export const nameOf = (m) => m?.line_display_name || m?.real_name || m?.member_no || "-";

// ส่งข้อความเข้ากลุ่มแอดมิน (ใช้ push นับโควตา)
export async function pushAdminGroup(env, db, text) {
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

// ส่งข้อความเข้ากลุ่มที่สมาชิกใช้งานล่าสุด (ใช้ตอนเติมเครดิตจากเว็บ)
export async function pushMemberGroup(env, db, groupUuid, text) {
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

// อัปเดตชื่อ/รูปไลน์ไม่เกินวันละครั้ง
export async function syncProfile(ctx, member) {
  const stale = !member.profile_synced_at || Date.now() - Date.parse(member.profile_synced_at) > 86_400_000;
  if (!stale) return;
  const p = await getProfile(ctx.env, ctx.userId, ctx.groupId);
  const patch = { profile_synced_at: new Date().toISOString() };
  if (p?.displayName) patch.line_display_name = p.displayName;
  if (p?.pictureUrl) patch.line_picture_url = p.pictureUrl;
  await ctx.db.update(`members?id=eq.${member.id}`, patch);
}

export function creditMessage(msgs, r, { sign, amount }) {
  return render(sign === "+" ? msgs.credit_added : msgs.credit_deducted, {
    name: r.name,
    id: r.member_no,
    amount: fmt(amount),
    credit: fmt(r.credit),
  });
}
