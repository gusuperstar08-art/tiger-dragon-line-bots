// แชทส่วนตัวกับ LINE OA: สมัคร / ผูกบัญชี / ดูเครดิต (ไม่รับเดิมพัน)
import { normalize, isRegistrationMessage, parseRegistration, parseLinkCode } from "../parse.js";
import { getProfile } from "../line.js";
import { render, fmt } from "../messages.js";
import { nameOf } from "./context.js";

export async function handleOaFollow(ctx) {
  const text = render(ctx.msgs.follow, { register_help: ctx.msgs.register_help });
  return ctx.send(text);
}

export async function handleOaText(ctx, text) {
  const { db, userId, msgs } = ctx;
  const member = await db.one(`members?line_user_id=eq.${encodeURIComponent(userId)}&select=*`);
  const t = normalize(text);

  // ผูกบัญชีไลน์กับสมาชิกที่แอดมินลงทะเบียนให้
  const code = parseLinkCode(t);
  if (code) {
    const p = await getProfile(ctx.env, userId);
    const r = await db.rpc("link_member", {
      p_code: code, p_line_user_id: userId,
      p_name: p?.displayName ?? null, p_picture: p?.pictureUrl ?? null,
    });
    if (r.ok) return ctx.say("link_ok", { id: r.member_no, credit: fmt(r.credit) });
    return ctx.say(r.error === "line_in_use" ? "link_in_use" : "link_bad");
  }

  // สมัครสมาชิก
  if (isRegistrationMessage(t)) {
    if (member) return ctx.say("register_exists", { id: member.member_no });
    const reg = parseRegistration(t);
    if (!reg) return ctx.say("register_bad");
    const p = await getProfile(ctx.env, userId);
    try {
      const [row] = await db.insert("members", {
        line_user_id: userId,
        line_display_name: p?.displayName ?? null,
        line_picture_url: p?.pictureUrl ?? null,
        profile_synced_at: new Date().toISOString(),
        real_name: reg.realName,
        bank_name: reg.bankName,
        bank_account: reg.bankAccount,
      });
      return ctx.say("register_ok", { name: nameOf(row), id: row.member_no });
    } catch (e) {
      // กดส่งซ้ำพร้อมกัน → line_user_id ชนกัน
      const again = await db.one(`members?line_user_id=eq.${encodeURIComponent(userId)}&select=member_no`);
      if (again) return ctx.say("register_exists", { id: again.member_no });
      throw e;
    }
  }

  if (!member) return ctx.say("register_help");

  // ดูข้อมูลตัวเอง (อ่านอย่างเดียว)
  if (t === "ช") {
    return ctx.say("profile", { name: nameOf(member), id: member.member_no, credit: fmt(member.credit) });
  }
  // ข้อความอื่นจากสมาชิก: เงียบ (OA ไม่รับคำสั่งเดิมพัน)
}
