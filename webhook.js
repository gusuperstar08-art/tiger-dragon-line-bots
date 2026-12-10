import { verifySignature } from "../line.js";
import { parseCommand, MEMBER_COMMANDS, ADMIN_COMMANDS } from "../parse.js";
import { createDb } from "../db.js";
import { makeCtx, syncProfile } from "./context.js";
import { dispatchGame } from "./game.js";
import { handleOaFollow, handleOaText } from "./oa.js";

export async function handleWebhook(request, env, ctx) {
  const bodyText = await request.text();
  const ok = await verifySignature(bodyText, request.headers.get("x-line-signature") || "", env.LINE_CHANNEL_SECRET);
  if (!ok) return new Response("Invalid signature", { status: 401 });

  let body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  // ตอบ LINE ทันที แล้วค่อยประมวลผลต่อเบื้องหลัง
  ctx.waitUntil(processEvents(body.events || [], env));
  return new Response("OK");
}

async function processEvents(events, env) {
  const db = createDb(env);
  for (const event of events) {
    try {
      // ข้ามเหตุการณ์ที่ LINE ส่งซ้ำ กันหักเครดิตซ้ำ
      if (event.deliveryContext?.isRedelivery) continue;
      await processEvent(event, env, db);
    } catch (err) {
      console.error("event error:", err?.message || err);
    }
  }
}

async function processEvent(event, env, db) {
  const srcType = event.source?.type;

  // บอทถูกเชิญเข้ากลุ่ม → บันทึกไว้ให้แอดมินไปกดเปิดใช้งานในเว็บ (ยังไม่ตอบอะไร)
  if (event.type === "join" && srcType === "group") {
    await registerGroup(db, event.source.groupId);
    return;
  }

  if (event.type === "follow" && srcType === "user") {
    return handleOaFollow(await makeCtx(env, db, event));
  }

  if (event.type !== "message" || event.message?.type !== "text") return;
  const text = event.message.text || "";

  // ----- แชทส่วนตัว (OA) -----
  if (srcType === "user") {
    return handleOaText(await makeCtx(env, db, event), text);
  }

  // ----- กลุ่ม -----
  if (srcType !== "group") return;
  const c = parseCommand(text);
  if (!c) return; // ข้อความคุยกันเอง → เงียบ

  const group = await registerGroup(db, event.source.groupId);
  if (!group?.active) return; // กลุ่มที่ยังไม่เปิดใช้งาน → เงียบ

  const userId = event.source.userId;
  if (!userId) return;
  const member = await db.one(`members?line_user_id=eq.${encodeURIComponent(userId)}&select=*`);
  const ctx = await makeCtx(env, db, event);

  if (!member) {
    if (MEMBER_COMMANDS.has(c.cmd)) await ctx.say("not_member");
    return;
  }
  if (member.status === "suspended") {
    if (MEMBER_COMMANDS.has(c.cmd)) await ctx.say("suspended");
    return;
  }
  if (ADMIN_COMMANDS.has(c.cmd) && !member.is_admin) return; // ไม่ใช่แอดมิน → เงียบ

  await dispatchGame(ctx, group, member, c);

  // จำกลุ่มล่าสุดของสมาชิก (ใช้แจ้งเติมเครดิตจากเว็บ) + อัปเดตโปรไฟล์วันละครั้ง
  try {
    if (group.kind === "game" && member.last_group_id !== group.id) {
      await db.update(`members?id=eq.${member.id}`, { last_group_id: group.id });
    }
    await syncProfile(ctx, member);
  } catch (e) {
    console.error("post-command", e.message);
  }
}

// หาแถวกลุ่ม ถ้ายังไม่มีให้สร้างแบบ "ยังไม่เปิดใช้งาน"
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
      data: { group_id: row.id },
    });
    return row;
  } catch {
    return db.one(q); // สร้างซ้อนพร้อมกัน
  }
}
