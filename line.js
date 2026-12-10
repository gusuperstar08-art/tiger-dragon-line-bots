// LINE Messaging API
// ข้อความเป็น string (ข้อความธรรมดา) หรือ object ของ LINE (เช่น Flex) ก็ได้
// อนาคตจะเปลี่ยนเป็น Flex: ส่ง { type:"flex", altText:"...", contents:{...} } แทน string

export async function verifySignature(bodyText, signature, secret) {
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
  return typeof m === "string" ? { type: "text", text: m.slice(0, 5000) } : m;
}

// แบ่งข้อความยาวเป็นหลายก้อน (แบ่งตามบรรทัด)
export function chunkText(text, max = 4500) {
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
    body: JSON.stringify(body),
  });
  if (!res.ok) console.error("LINE", path, res.status, (await res.text()).slice(0, 300));
  return res.ok;
}

// ตอบกลับ (ฟรี ใช้ replyToken ได้ครั้งเดียว ส่งได้สูงสุด 5 ก้อน ก้อนที่เกินใช้ push)
export async function reply(env, replyToken, messages, pushTo) {
  const list = (Array.isArray(messages) ? messages : [messages]).flatMap((m) =>
    typeof m === "string" ? chunkText(m) : [m]
  );
  const first = list.slice(0, 5).map(toMessage);
  const rest = list.slice(5).map(toMessage);
  await call(env, "/v2/bot/message/reply", { replyToken, messages: first });
  for (let i = 0; i < rest.length && pushTo; i += 5) {
    await call(env, "/v2/bot/message/push", { to: pushTo, messages: rest.slice(i, i + 5) });
  }
}

// ส่งข้อความเอง (นับโควตาข้อความของ OA)
export async function push(env, to, messages) {
  const list = (Array.isArray(messages) ? messages : [messages]).flatMap((m) =>
    typeof m === "string" ? chunkText(m) : [m]
  );
  for (let i = 0; i < list.length; i += 5) {
    await call(env, "/v2/bot/message/push", { to, messages: list.slice(i, i + 5).map(toMessage) });
  }
}

async function getJson(env, path) {
  try {
    const res = await fetch(`https://api.line.me${path}`, {
      headers: { Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` },
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// ดึงโปรไฟล์: ลองแบบเพื่อนก่อน ถ้าไม่ได้ลองแบบสมาชิกกลุ่ม
export async function getProfile(env, userId, groupId) {
  const p = await getJson(env, `/v2/bot/profile/${encodeURIComponent(userId)}`);
  if (p || !groupId) return p;
  return getJson(env, `/v2/bot/group/${encodeURIComponent(groupId)}/member/${encodeURIComponent(userId)}`);
}
