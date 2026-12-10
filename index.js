import { handleWebhook } from "./handlers/webhook.js";
import { handleApi } from "./api.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/webhook" && request.method === "POST") {
      return handleWebhook(request, env, ctx);
    }
    if (url.pathname.startsWith("/api/")) {
      return handleApi(request, env, ctx);
    }
    if (url.pathname === "/health") {
      return new Response("ok");
    }
    // หน้าเว็บแอดมิน (ไฟล์ในโฟลเดอร์ public/)
    return env.ASSETS.fetch(request);
  },
};
