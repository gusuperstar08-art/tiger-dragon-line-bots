// เว็บแอดมิน (ไม่มี dependency) — เรียก /api/* ของ Worker
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return "-";
  return v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
};
const dt = (s) => (s ? new Date(s).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" }) : "-");
const nameOf = (m) => m?.line_display_name || m?.real_name || m?.member_no || "-";

const TX_TH = {
  topup: "เติมเครดิต", slip_topup: "เติมจากสลิป", deduct: "หักเครดิต", bet: "เดิมพัน", refund: "คืนเดิมพัน",
  win: "ชนะ", withdraw: "ถอน", withdraw_refund: "คืนเครดิตถอน",
};
const TYPE_TH = { tiger: "เสือ", dragon: "มังกร", pair: "คู่", tie: "เสมอ" };
const RESULT_TH = { มค: "มังกร+คู่", สค: "เสือ+คู่", เสมอ: "เสมอ+คู่", ส: "เสือ", ม: "มังกร" };
const ROUND_TH = { open: "เปิดรับ", closed: "ปิดรับ", settled: "สรุปแล้ว" };

// ---------- storage / auth ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } },
};
let auth = { access: store.get("at"), refresh: store.get("rt"), email: store.get("em") };
const saveAuth = (a) => { auth = a; store.set("at", a.access); store.set("rt", a.refresh); store.set("em", a.email); };

async function api(path, { method = "GET", body } = {}, retry = true) {
  const res = await fetch("/api" + path, {
    method,
    headers: { "Content-Type": "application/json", ...(auth.access ? { Authorization: `Bearer ${auth.access}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && retry && auth.refresh) {
    const r = await fetch("/api/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: auth.refresh }) });
    if (r.ok) {
      const d = await r.json();
      saveAuth({ ...auth, access: d.access_token, refresh: d.refresh_token });
      return api(path, { method, body }, false);
    }
  }
  if (res.status === 401) { logout(); throw new Error("หมดเวลา กรุณาล็อกอินใหม่"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `error ${res.status}`);
  return data;
}

function logout() {
  saveAuth({ access: null, refresh: null, email: null });
  stopTimers();
  $("#app").classList.add("hidden");
  $("#login").classList.remove("hidden");
}

// ---------- ui helpers ----------
function toast(msg, bad = false) {
  const el = document.createElement("div");
  el.className = "toast" + (bad ? " bad" : "");
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), bad ? 6000 : 3500);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };

function modal(html, { wide = false } = {}) {
  const root = $("#modalRoot");
  root.innerHTML = `<div class="backdrop"><div class="modal ${wide ? "wide" : ""}">${html}</div></div>`;
  const close = () => { root.innerHTML = ""; };
  $(".backdrop", root).addEventListener("mousedown", (e) => { if (e.target.classList.contains("backdrop")) close(); });
  return { el: $(".modal", root), close };
}
const confirmBox = (text) => window.confirm(text);

function table(heads, rows, { empty = "ไม่มีข้อมูล", clickable = false } = {}) {
  if (!rows.length) return `<div class="table-wrap"><div class="empty">${esc(empty)}</div></div>`;
  return `<div class="table-wrap"><table><thead><tr>${heads.map((h) => `<th class="${h.num ? "num" : ""}">${esc(h.t ?? h)}</th>`).join("")}</tr></thead>
  <tbody>${rows.map((r) => `<tr class="${clickable ? "click" : ""}" ${r.attrs || ""}>${r.cells.map((c, i) => `<td class="${heads[i]?.num ? "num" : ""}">${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

const pill = (t, kind = "") => `<span class="pill ${kind}">${esc(t)}</span>`;
const money = (n, signed = false) => {
  const v = Number(n);
  const cls = signed ? (v >= 0 ? "pos" : "neg") : "";
  return `<span class="${cls}">${signed && v > 0 ? "+" : ""}${fmt(v)}</span>`;
};

// ---------- pages ----------
const PAGES = [
  { id: "dashboard", t: "ภาพรวม", icon: "📊" },
  { id: "members", t: "สมาชิก", icon: "👥" },
  { id: "withdrawals", t: "รายการถอน", icon: "💸" },
  { id: "rounds", t: "รอบและเดิมพัน", icon: "🎲" },
  { id: "groups", t: "กลุ่ม", icon: "💬" },
  { id: "transactions", t: "ธุรกรรม", icon: "🧾" },
  { id: "settings", t: "ตั้งค่า", icon: "⚙️" },
];
let timers = [];
const stopTimers = () => { timers.forEach(clearInterval); timers = []; };

async function pageDashboard(view) {
  const render = async () => {
    const d = await api("/dashboard");
    view.innerHTML = `
      <div class="grid stats">
        <div class="card stat"><div class="k">สมาชิก</div><div class="v">${fmt(d.members)}</div></div>
        <div class="card stat"><div class="k">เครดิตคงเหลือรวม</div><div class="v">${fmt(d.total_credit)}</div></div>
        <div class="card stat"><div class="k">เติมวันนี้</div><div class="v">${fmt(d.today_topup)}</div></div>
        <div class="card stat"><div class="k">ถอนสำเร็จวันนี้</div><div class="v">${fmt(d.today_withdraw)}</div></div>
        <div class="card stat"><div class="k">ถอนรอดำเนินการ</div><div class="v">${fmt(d.pending_count)} <span class="muted" style="font-size:14px">(${fmt(d.pending_amount)})</span></div></div>
      </div>
      <h3>รอบที่กำลังเล่น</h3>
      ${table(["กลุ่ม", "รอบ", "สถานะ", "ผล", { t: "ยอดเดิมพันรวม", num: true }],
        d.active_rounds.map((r) => ({ cells: [esc(r.group || "-"), `#${r.round_number}`, pill(ROUND_TH[r.status], r.status === "open" ? "ok" : "warn"), esc(r.result || "-"), fmt(r.bet_total)] })),
        { empty: "ไม่มีรอบที่เปิดอยู่" })}
      <div class="spacer"></div>
      <h3>รายการถอนรอดำเนินการ</h3>
      ${table(["#", "เวลา", "สมาชิก", { t: "จำนวน", num: true }],
        d.pending.map((w) => ({ cells: [w.id, dt(w.created_at), esc(nameOf(w.members)), fmt(w.amount)] })),
        { empty: "ไม่มีรายการค้าง" })}
      ${d.pending_count ? `<p><a href="#/withdrawals">ไปหน้ารายการถอน →</a></p>` : ""}`;
  };
  await render();
  timers.push(setInterval(guard(render), 20000));
}

// ----- สมาชิก -----
async function pageMembers(view) {
  view.innerHTML = `
    <div class="row between" style="margin-bottom:12px">
      <input id="q" placeholder="ค้นหา ID / ชื่อ / เลขบัญชี" style="max-width:320px">
      <button class="btn primary" id="addMember">+ ลงทะเบียนสมาชิก</button>
    </div>
    <div id="list"></div>`;
  const load = guard(async () => {
    const q = $("#q").value.trim();
    const rows = await api(`/members?q=${encodeURIComponent(q)}`);
    $("#list").innerHTML = table(
      ["ID", "ชื่อไลน์", "ชื่อจริง", "ธนาคาร / เลขบัญชี", { t: "เครดิต", num: true }, "สถานะ"],
      rows.map((m) => ({
        attrs: `data-id="${m.id}"`,
        cells: [
          `<b>${esc(m.member_no)}</b>`,
          esc(m.line_display_name || "—") + (m.line_user_id ? "" : ` ${pill("ยังไม่ผูกไลน์", "warn")}`),
          esc(m.real_name || "-"),
          `${esc(m.bank_name || "-")}<br><span class="muted">${esc(m.bank_account || "-")}</span>`,
          fmt(m.credit),
          [m.is_admin ? pill("แอดมิน", "warn") : "", m.status === "suspended" ? pill("ระงับ", "bad") : ""].join(" "),
        ],
      })),
      { clickable: true, empty: "ไม่พบสมาชิก" }
    );
    $("#list").onclick = (e) => {
      const tr = e.target.closest("tr[data-id]");
      if (tr) openMember(rows.find((r) => r.id === tr.dataset.id), load);
    };
  });
  let t;
  $("#q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(load, 250); });
  $("#addMember").onclick = () => addMemberModal(load);
  await load();
}

function addMemberModal(done) {
  const { el, close } = modal(`
    <h3>ลงทะเบียนสมาชิก</h3>
    <form id="f">
      <label>ชื่อจริง นามสกุล<input name="real_name" required></label>
      <div class="form-grid">
        <label>ธนาคาร<input name="bank_name" required></label>
        <label>เลขบัญชี<input name="bank_account" inputmode="numeric" required></label>
      </div>
      <label>ชื่อไลน์ (ไม่บังคับ — ถ้าผูกไลน์แล้วจะอัปเดตเอง)<input name="line_display_name"></label>
      <p class="hint">หลังสร้าง ให้กดสร้าง "รหัสผูกไลน์" ในหน้าสมาชิก แล้วให้ลูกค้าพิมพ์ <b>ผูก 123456</b> ในแชท OA</p>
      <div class="actions"><button type="button" class="btn" id="cancel">ยกเลิก</button><button class="btn primary">บันทึก</button></div>
    </form>`);
  $("#cancel", el).onclick = close;
  $("#f", el).onsubmit = guard(async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    const m = await api("/members", { method: "POST", body });
    toast(`สร้างสมาชิก ID ${m.member_no} แล้ว`);
    close();
    done();
  });
}

function openMember(m, done) {
  let tab = "info";
  const { el, close } = modal(`<div id="mbody"></div>`, { wide: true });
  const body = $("#mbody", el);

  const draw = guard(async () => {
    const tabs = [["info", "ข้อมูล"], ["credit", "เติม/หักเครดิต"], ["topups", "ประวัติเติม"], ["wd", "ประวัติถอน"], ["all", "ธุรกรรมทั้งหมด"]];
    const head = `
      <div class="row between"><h3>ID ${esc(m.member_no)} — ${esc(nameOf(m))}</h3><button class="btn small" id="x">ปิด</button></div>
      <p class="muted">เครดิตคงเหลือ <b style="color:var(--ink);font-size:18px">${fmt(m.credit)}</b></p>
      <div class="tabs">${tabs.map(([k, t]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${t}</button>`).join("")}</div>
      <div id="tabbody"></div>`;
    body.innerHTML = head;
    $("#x", body).onclick = close;
    body.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; draw(); }));
    const tb = $("#tabbody", body);

    if (tab === "info") {
      tb.innerHTML = `
        <form id="f">
          <div class="form-grid">
            <label>ชื่อจริง<input name="real_name" value="${esc(m.real_name)}"></label>
            <label>ธนาคาร<input name="bank_name" value="${esc(m.bank_name)}"></label>
            <label>เลขบัญชี<input name="bank_account" inputmode="numeric" value="${esc(m.bank_account)}"></label>
            <label>ชื่อไลน์<input name="line_display_name" value="${esc(m.line_display_name)}"></label>
          </div>
          <div class="row" style="margin-bottom:12px">
            <label class="check"><input type="checkbox" name="is_admin" ${m.is_admin ? "checked" : ""}> เป็นแอดมินในไลน์ (สั่ง O X ผล Y เติม/หักเครดิตได้)</label>
            <label class="check"><input type="checkbox" name="suspended" ${m.status === "suspended" ? "checked" : ""}> ระงับบัญชี</label>
          </div>
          <div class="row"><button class="btn primary">บันทึก</button>
            <button type="button" class="btn" id="code">สร้างรหัสผูกไลน์</button>
            <span id="codeOut"></span></div>
          <p class="hint">${m.line_user_id ? "ผูกไลน์แล้ว (สร้างรหัสใหม่ได้ถ้าสมาชิกเปลี่ยนบัญชีไลน์)" : "ยังไม่ได้ผูกไลน์"}</p>
        </form>`;
      $("#f", tb).onsubmit = guard(async (e) => {
        e.preventDefault();
        const f = new FormData(e.target);
        const patch = {
          real_name: f.get("real_name"), bank_name: f.get("bank_name"), bank_account: f.get("bank_account"),
          line_display_name: f.get("line_display_name"), is_admin: f.get("is_admin") === "on",
          status: f.get("suspended") === "on" ? "suspended" : "active",
        };
        Object.assign(m, await api(`/members/${m.id}`, { method: "PATCH", body: patch }));
        toast("บันทึกแล้ว");
        done();
        draw();
      });
      $("#code", tb).onclick = guard(async () => {
        const r = await api(`/members/${m.id}/link-code`, { method: "POST" });
        $("#codeOut", tb).innerHTML = `ให้ลูกค้าพิมพ์ใน OA: <span class="copy">ผูก ${esc(r.code)}</span> (หมดอายุ ${dt(r.expires)})`;
      });
    }

    if (tab === "credit") {
      tb.innerHTML = `
        <form id="f">
          <div class="form-grid">
            <label>การทำรายการ<select name="op"><option value="add">เติมเครดิต</option><option value="sub">หักเครดิต</option></select></label>
            <label>จำนวน<input name="amount" type="number" min="0.01" step="0.01" required></label>
          </div>
          <label>หมายเหตุ (ไม่บังคับ)<input name="note" maxlength="200"></label>
          <label class="check"><input type="checkbox" name="notify" checked> แจ้งในกลุ่มไลน์ที่สมาชิกใช้ล่าสุด</label>
          <button class="btn primary">ยืนยัน</button>
        </form>`;
      $("#f", tb).onsubmit = guard(async (e) => {
        e.preventDefault();
        const f = new FormData(e.target);
        if (!confirmBox(`ยืนยัน${f.get("op") === "add" ? "เติม" : "หัก"}เครดิต ${f.get("amount")} ให้ ${nameOf(m)} ?`)) return;
        const r = await api(`/members/${m.id}/credit`, {
          method: "POST",
          body: { op: f.get("op"), amount: Number(f.get("amount")), note: f.get("note"), notify: f.get("notify") === "on" },
        });
        m.credit = r.credit;
        toast(`สำเร็จ เครดิตคงเหลือ ${fmt(r.credit)}` + (f.get("notify") === "on" && !r.notified ? " (ยังไม่ได้แจ้งในไลน์: ไม่มีกลุ่มล่าสุด)" : ""));
        done();
        draw();
      });
    }

    if (["topups", "wd", "all"].includes(tab)) {
      tb.innerHTML = `<div class="empty">กำลังโหลด…</div>`;
      const h = await api(`/members/${m.id}/history`);
      if (tab === "topups") {
        const rows = h.transactions.filter((t) => ["topup", "slip_topup", "deduct"].includes(t.type));
        tb.innerHTML = table(["เวลา", "รายการ", { t: "จำนวน", num: true }, { t: "คงเหลือ", num: true }, "โดย", "หมายเหตุ"],
          rows.map((t) => ({ cells: [dt(t.created_at), TX_TH[t.type], money(t.amount, true), fmt(t.balance_after), esc(t.created_by || "-"), esc(t.note || "")] })), { empty: "ยังไม่มีประวัติเติม" });
      } else if (tab === "wd") {
        tb.innerHTML = table(["#", "เวลา", { t: "จำนวน", num: true }, "สถานะ", "ดำเนินการเมื่อ", "โดย"],
          h.withdrawals.map((w) => ({ cells: [w.id, dt(w.created_at), fmt(w.amount), wdPill(w.status), dt(w.resolved_at), esc(w.resolved_by || "-")] })), { empty: "ยังไม่มีประวัติถอน" });
      } else {
        tb.innerHTML = table(["เวลา", "รายการ", { t: "จำนวน", num: true }, { t: "คงเหลือ", num: true }, "หมายเหตุ"],
          h.transactions.map((t) => ({ cells: [dt(t.created_at), TX_TH[t.type] || t.type, money(t.amount, true), fmt(t.balance_after), esc(t.note || "")] })), { empty: "ไม่มีธุรกรรม" });
      }
    }
  });
  draw();
}

// ----- ถอน -----
const wdPill = (s) => (s === "pending" ? pill("รอดำเนินการ", "warn") : s === "done" ? pill("ยืนยันแล้ว", "ok") : pill("ยกเลิก", "bad"));

async function pageWithdrawals(view) {
  let status = "pending";
  view.innerHTML = `<div class="tabs" id="tabs"></div><div id="list"></div>`;
  const load = guard(async () => {
    $("#tabs").innerHTML = [["pending", "รอดำเนินการ"], ["done", "ยืนยันแล้ว"], ["cancelled", "ยกเลิก"], ["all", "ทั้งหมด"]]
      .map(([k, t]) => `<button data-s="${k}" class="${k === status ? "on" : ""}">${t}</button>`).join("");
    $("#tabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { status = b.dataset.s; load(); }));
    const rows = await api(`/withdrawals?status=${status}`);
    $("#list").innerHTML = table(
      ["#", "เวลา", "สมาชิก", "ชื่อจริง", "ธนาคาร", "เลขบัญชี", { t: "จำนวน", num: true }, "สถานะ", ""],
      rows.map((w) => {
        const s = w.snapshot || {};
        const m = w.members || {};
        return { cells: [
          w.id, dt(w.created_at),
          `${esc(m.line_display_name || s.line_name || "-")}<br><span class="muted">ID ${esc(m.member_no || s.member_no)}</span>`,
          esc(s.real_name || m.real_name || "-"), esc(s.bank_name || m.bank_name || "-"),
          `<span class="copy">${esc(s.bank_account || m.bank_account || "-")}</span>`,
          `<b>${fmt(w.amount)}</b>`, wdPill(w.status),
          w.status === "pending"
            ? `<div class="row"><button class="btn ok small" data-act="confirm" data-id="${w.id}">ยืนยัน</button><button class="btn danger small" data-act="cancel" data-id="${w.id}">ยกเลิก</button></div>`
            : `<span class="muted">${esc(w.resolved_by || "")}<br>${dt(w.resolved_at)}</span>`,
        ] };
      }),
      { empty: "ไม่มีรายการ" }
    );
    $("#list").onclick = guard(async (e) => {
      const b = e.target.closest("button[data-act]");
      if (!b) return;
      const txt = b.dataset.act === "confirm" ? "ยืนยันว่าโอนเงินให้สมาชิกแล้ว?" : "ยกเลิกรายการนี้และคืนเครดิตให้สมาชิก?";
      if (!confirmBox(txt)) return;
      b.disabled = true;
      await api(`/withdrawals/${b.dataset.id}/resolve`, { method: "POST", body: { action: b.dataset.act } });
      toast(b.dataset.act === "confirm" ? "ยืนยันถอนสำเร็จ" : "ยกเลิกรายการสำเร็จ");
      load();
      pollNotifications();
    });
  });
  await load();
  timers.push(setInterval(load, 15000));
}

// ----- รอบ -----
async function pageRounds(view) {
  const groups = await api("/groups");
  view.innerHTML = `<div class="row" style="margin-bottom:12px"><select id="g" style="max-width:260px"><option value="">ทุกกลุ่ม</option>${groups.map((g) => `<option value="${g.id}">${esc(g.name || g.line_group_id)}</option>`).join("")}</select></div><div id="list"></div>`;
  const load = guard(async () => {
    const rows = await api(`/rounds?group_id=${$("#g").value}`);
    $("#list").innerHTML = table(["กลุ่ม", "รอบ", "สถานะ", "ผล", "อัตราจ่าย (เสือ/มังกร/คู่/เสมอ)", "ขั้นต่ำ–สูงสุด", "เปิดเมื่อ"],
      rows.map((r) => ({ attrs: `data-id="${r.id}"`, cells: [
        esc(r.groups?.name || "-"), `#${r.round_number}`, pill(ROUND_TH[r.status], r.status === "open" ? "ok" : r.status === "closed" ? "warn" : ""),
        r.result ? `${esc(r.result)} <span class="muted">${RESULT_TH[r.result]}</span>` : "-",
        [r.rates.tiger, r.rates.dragon, r.rates.pair, r.rates.tie].join(" / "),
        `${fmt(r.min_bet)} – ${Number(r.max_bet) ? fmt(r.max_bet) : "ไม่จำกัด"}`, dt(r.opened_at),
      ] })), { clickable: true, empty: "ยังไม่มีรอบ" });
    $("#list").onclick = guard(async (e) => {
      const tr = e.target.closest("tr[data-id]");
      if (!tr) return;
      const d = await api(`/rounds/${tr.dataset.id}`);
      const total = d.bets.reduce((s, b) => s + Number(b.amount), 0);
      const { el, close } = modal(`
        <div class="row between"><h3>รอบ #${d.round.round_number} — ${esc(d.round.groups?.name || "")}</h3><button class="btn small" id="x">ปิด</button></div>
        <p class="muted">ผล: ${d.round.result ? `<b>${esc(d.round.result)}</b> (${RESULT_TH[d.round.result]})` : "ยังไม่มี"} · ยอดรวม ${fmt(total)}</p>
        ${table(["สมาชิก", "ประเภท", { t: "ยอดแทง", num: true }, "ผล", { t: "จ่ายคืน", num: true }],
          d.bets.map((b) => ({ cells: [`${esc(nameOf(b.members))} <span class="muted">${esc(b.members?.member_no)}</span>`, TYPE_TH[b.bet_type], fmt(b.amount),
            b.status === "won" ? pill("ชนะ", "ok") : b.status === "lost" ? pill("แพ้", "bad") : b.status === "cancelled" ? pill("ยกเลิก") : pill("รอผล", "warn"), fmt(b.payout)] })),
          { empty: "ไม่มีเดิมพัน" })}`, { wide: true });
      $("#x", el).onclick = close;
    });
  });
  $("#g").onchange = load;
  await load();
}

// ----- กลุ่ม -----
async function pageGroups(view) {
  const load = guard(async () => {
    const rows = await api("/groups");
    view.innerHTML = `
      <div class="row between" style="margin-bottom:12px"><p class="muted" style="margin:0">เชิญบอทเข้ากลุ่มแล้วกลุ่มจะขึ้นที่นี่ (ยังไม่เปิดใช้งาน) กดแก้ไขเพื่อตั้งชื่อและเปิดใช้งาน</p><button class="btn primary" id="add">+ เพิ่มกลุ่มด้วย Group ID</button></div>
      ${table(["ชื่อ", "ประเภท", "สถานะ", "ตั้งค่าเฉพาะกลุ่ม", "LINE Group ID", ""],
        rows.map((g) => ({ cells: [
          esc(g.name || "(ยังไม่ตั้งชื่อ)"), g.kind === "admin" ? pill("กลุ่มแอดมิน", "warn") : pill("กลุ่มเดิมพัน"),
          g.active ? pill("เปิดใช้งาน", "ok") : pill("ยังไม่เปิด", "bad"),
          Object.keys(g.overrides || {}).length ? esc(JSON.stringify(g.overrides)) : '<span class="muted">ใช้ค่ากลาง</span>',
          `<span class="copy" style="font-size:11px">${esc(g.line_group_id)}</span>`,
          `<button class="btn small" data-id="${g.id}">แก้ไข</button>`,
        ] })), { empty: "ยังไม่มีกลุ่ม" })}`;
    $("#add").onclick = () => groupModal(null, load);
    view.querySelectorAll("button[data-id]").forEach((b) => (b.onclick = () => groupModal(rows.find((g) => g.id === b.dataset.id), load)));
  });
  await load();
}

function groupModal(g, done) {
  const o = g?.overrides || {};
  const r = o.rates || {};
  const { el, close } = modal(`
    <h3>${g ? "แก้ไขกลุ่ม" : "เพิ่มกลุ่ม"}</h3>
    <form id="f">
      ${g ? "" : `<label>LINE Group ID (ขึ้นต้นด้วย C)<input name="line_group_id" required placeholder="Cxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"></label>`}
      <div class="form-grid">
        <label>ชื่อกลุ่ม<input name="name" value="${esc(g?.name || "")}"></label>
        <label>ประเภท<select name="kind"><option value="game" ${g?.kind !== "admin" ? "selected" : ""}>กลุ่มเดิมพัน</option><option value="admin" ${g?.kind === "admin" ? "selected" : ""}>กลุ่มแอดมิน (แจ้งเตือนถอน, มีได้ 1 กลุ่ม)</option></select></label>
      </div>
      <label class="check"><input type="checkbox" name="active" ${!g || g.active ? "checked" : ""}> เปิดใช้งาน</label>
      <h3 style="margin-top:14px">ตั้งค่าเฉพาะกลุ่มนี้ (เว้นว่าง = ใช้ค่ากลาง)</h3>
      <div class="form-grid">
        <label>เสือ<input name="r_tiger" type="number" step="any" min="0" value="${r.tiger ?? ""}"></label>
        <label>มังกร<input name="r_dragon" type="number" step="any" min="0" value="${r.dragon ?? ""}"></label>
        <label>คู่<input name="r_pair" type="number" step="any" min="0" value="${r.pair ?? ""}"></label>
        <label>เสมอ<input name="r_tie" type="number" step="any" min="0" value="${r.tie ?? ""}"></label>
        <label>เดิมพันขั้นต่ำ<input name="min_bet" type="number" step="any" min="0" value="${o.min_bet ?? ""}"></label>
        <label>เดิมพันสูงสุด (0 = ไม่จำกัด)<input name="max_bet" type="number" step="any" min="0" value="${o.max_bet ?? ""}"></label>
      </div>
      <p class="hint">การเปลี่ยนอัตราจ่ายมีผลกับรอบที่เปิดใหม่ รอบที่เปิดอยู่แล้วใช้อัตราเดิมที่ล็อกไว้</p>
      <div class="actions"><button type="button" class="btn" id="cancel">ยกเลิก</button><button class="btn primary">บันทึก</button></div>
    </form>`);
  $("#cancel", el).onclick = close;
  $("#f", el).onsubmit = guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const overrides = {
      rates: { tiger: f.get("r_tiger"), dragon: f.get("r_dragon"), pair: f.get("r_pair"), tie: f.get("r_tie") },
      min_bet: f.get("min_bet"), max_bet: f.get("max_bet"),
    };
    const body = { name: f.get("name"), kind: f.get("kind"), active: f.get("active") === "on", overrides };
    if (g) await api(`/groups/${g.id}`, { method: "PATCH", body });
    else await api("/groups", { method: "POST", body: { ...body, line_group_id: f.get("line_group_id") } });
    toast("บันทึกแล้ว");
    close();
    done();
  });
}

// ----- ธุรกรรม -----
async function pageTransactions(view) {
  view.innerHTML = `
    <div class="row" style="margin-bottom:12px">
      <select id="type" style="max-width:200px"><option value="">ทุกประเภท</option>${Object.entries(TX_TH).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
      <input id="mno" placeholder="ID สมาชิก เช่น 001" style="max-width:200px" inputmode="numeric">
      <button class="btn" id="go">ค้นหา</button>
    </div><div id="list"></div><div class="spacer"></div><button class="btn hidden" id="more">โหลดเพิ่ม</button>`;
  let rows = [];
  const draw = () => {
    $("#list").innerHTML = table(["#", "เวลา", "สมาชิก", "รายการ", { t: "จำนวน", num: true }, { t: "คงเหลือ", num: true }, "โดย", "หมายเหตุ"],
      rows.map((t) => ({ cells: [t.id, dt(t.created_at), `${esc(nameOf(t.members))} <span class="muted">${esc(t.members?.member_no)}</span>`, TX_TH[t.type] || t.type, money(t.amount, true), fmt(t.balance_after), esc(t.created_by || "-"), esc(t.note || "")] })),
      { empty: "ไม่มีธุรกรรม" });
  };
  const fetchPage = async (reset) => {
    const before = reset || !rows.length ? "" : `&before=${rows[rows.length - 1].id}`;
    const got = await api(`/transactions?type=${$("#type").value}&member_no=${encodeURIComponent($("#mno").value.trim())}${before}`);
    rows = reset ? got : rows.concat(got);
    draw();
    $("#more").classList.toggle("hidden", got.length < 100);
  };
  $("#go").onclick = guard(() => fetchPage(true));
  $("#type").onchange = guard(() => fetchPage(true));
  $("#more").onclick = guard(() => fetchPage(false));
  await guard(() => fetchPage(true))();
}

// ----- ตั้งค่า -----
async function pageSettings(view) {
  const s = await api("/settings");
  const keyTitle = {
    not_member: "ยังไม่เป็นสมาชิก", suspended: "บัญชีถูกระงับ", round_open: "เปิดรอบ", round_close: "ปิดรอบ", round_exists: "มีรอบค้างอยู่",
    no_open_round: "ยังไม่เปิดรับเดิมพัน", bet_ok: "รับเดิมพันสำเร็จ", bet_below_min: "ต่ำกว่าขั้นต่ำ", bet_over_max: "เกินสูงสุดต่อการแทง",
    bet_opposite: "แทงเสือ+มังกรพร้อมกัน", no_credit: "เครดิตไม่พอ", cancel_ok: "ยกเลิกเดิมพันสำเร็จ", cancel_none: "ไม่มีเดิมพันให้ยกเลิก",
    cancel_closed: "ยกเลิกไม่ได้ (ปิดรอบแล้ว)", credit_added: "เติมเครดิต", credit_deducted: "หักเครดิต", withdraw_started: "กำลังดำเนินการถอน",
    withdraw_busy: "ถอนซ้ำขณะมีรายการค้าง", withdraw_below_min: "ถอนต่ำกว่าขั้นต่ำ", profile: "ดูข้อมูลตัวเอง (ช)", register_help: "วิธีสมัคร",
    register_ok: "สมัครสำเร็จ", register_exists: "สมัครแล้ว", register_bad: "รูปแบบสมัครไม่ถูกต้อง", link_ok: "ผูกไลน์สำเร็จ",
    link_bad: "รหัสผูกไม่ถูกต้อง", link_in_use: "ไลน์นี้ผูกกับคนอื่นแล้ว", follow: "ข้อความต้อนรับ (เพิ่มเพื่อน)",
  };
  view.innerHTML = `
    <form id="f" class="grid">
      <div class="card">
        <h3>อัตราจ่ายกลาง (กำไรเท่าตัว ไม่รวมทุน)</h3>
        <div class="form-grid">
          ${["tiger", "dragon", "pair", "tie"].map((k) => `<label>${TYPE_TH[k]}<input name="rate_${k}" type="number" step="any" min="0" value="${s.rates[k]}" required></label>`).join("")}
        </div>
        <p class="hint">เช่น เสือ 1 = แทง 100 ชนะได้กำไร 100 (ได้คืนรวม 200) · อัตราจะถูกล็อกไว้กับรอบตอนพิมพ์ O เปิดรอบ</p>
      </div>
      <div class="card">
        <h3>ขั้นต่ำ / สูงสุด</h3>
        <div class="form-grid">
          <label>เดิมพันขั้นต่ำต่อครั้ง<input name="min_bet" type="number" step="any" min="0" value="${s.limits.min_bet}" required></label>
          <label>เดิมพันสูงสุดต่อประเภทต่อรอบ (0 = ไม่จำกัด)<input name="max_bet" type="number" step="any" min="0" value="${s.limits.max_bet}" required></label>
          <label>ถอนขั้นต่ำ<input name="min_withdraw" type="number" step="any" min="0.01" value="${s.limits.min_withdraw}" required></label>
        </div>
        <p class="hint">ต่ำกว่าขั้นต่ำ = ไม่รับเดิมพัน · สูงสุด 500: แทง ส/500 แล้ว ส/50 ซ้ำไม่ได้ (นับยอดรวมของแต่ละประเภทในรอบ)</p>
      </div>
      <div class="card">
        <h3>ข้อความตอบของบอท</h3>
        <p class="hint" style="margin-bottom:12px">ใช้ {ตัวแปร} แทนค่าจริง เว้นให้เหมือนค่าเริ่มต้นถ้าไม่ต้องการแก้ (ต่อไปจะเพิ่มรูปแบบ Flex ได้)</p>
        ${Object.keys(s.message_defaults).map((k) => `
          <label>${esc(keyTitle[k] || k)} <span class="muted">${esc(s.message_hints[k] || "")}</span>
            <textarea name="msg_${k}">${esc(s.messages[k])}</textarea></label>
          <button type="button" class="btn small" data-reset="${k}" style="margin:-4px 0 10px">คืนค่าเริ่มต้น</button>`).join("")}
      </div>
      <div class="card">
        <h3>เติมเครดิตอัตโนมัติ (Slip2Go)</h3>
        <p class="muted" style="margin:0">เตรียมโครงฐานข้อมูลไว้แล้ว <b>ยังปิดอยู่และยังไม่เชื่อม</b> — ตอนพร้อมค่อยเปิดใช้</p>
      </div>
      <div><button class="btn primary">บันทึกการตั้งค่า</button></div>
    </form>`;
  view.querySelectorAll("button[data-reset]").forEach((b) => (b.onclick = () => { $(`[name=msg_${b.dataset.reset}]`).value = s.message_defaults[b.dataset.reset]; }));
  $("#f").onsubmit = guard(async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const messages = {};
    for (const k of Object.keys(s.message_defaults)) messages[k] = f.get(`msg_${k}`);
    await api("/settings", { method: "PUT", body: {
      rates: Object.fromEntries(["tiger", "dragon", "pair", "tie"].map((k) => [k, Number(f.get(`rate_${k}`))])),
      limits: { min_bet: Number(f.get("min_bet")), max_bet: Number(f.get("max_bet")), min_withdraw: Number(f.get("min_withdraw")) },
      messages,
    } });
    toast("บันทึกการตั้งค่าแล้ว (ข้อความบอทมีผลภายใน ~10 วินาที)");
  });
}

// ---------- notifications ----------
let seenNotif = new Set();
let firstPoll = true;
const guardQuiet = async (fn) => { try { await fn(); } catch { /* ignore */ } };

async function pollNotifications() {
  await guardQuiet(async () => {
    const d = await api("/notifications");
    const unread = d.items.filter((n) => !n.is_read);
    $("#bellCount").textContent = d.unread;
    $("#bellCount").classList.toggle("hidden", !d.unread);
    if (!firstPoll) for (const n of unread) if (!seenNotif.has(n.id)) toast(`🔔 ${n.title}${n.body ? " — " + n.body : ""}`);
    unread.forEach((n) => seenNotif.add(n.id));
    firstPoll = false;
    const w = d.items.filter((n) => n.kind === "withdraw" && !n.is_read).length;
    const link = $('#nav a[data-p="withdrawals"]');
    if (link) link.querySelector(".badge")?.remove();
    if (link && w) link.insertAdjacentHTML("beforeend", `<span class="badge">${w}</span>`);
    window._notifItems = d.items;
  });
}

function showNotifPanel() {
  const p = $("#notifPanel");
  if (!p.classList.contains("hidden")) return p.classList.add("hidden");
  const items = window._notifItems || [];
  p.innerHTML = `<div class="head">แจ้งเตือน<button class="btn small" id="readAll">อ่านทั้งหมด</button></div>` +
    (items.length ? items.map((n) => `<div class="item ${n.is_read ? "" : "unread"}" data-id="${n.id}" data-kind="${n.kind}"><b>${esc(n.title)}</b><div class="muted">${esc(n.body || "")} · ${dt(n.created_at)}</div></div>`).join("") : `<div class="empty">ไม่มีแจ้งเตือน</div>`);
  p.classList.remove("hidden");
  $("#readAll", p).onclick = guard(async () => { await api("/notifications/read", { method: "POST", body: {} }); p.classList.add("hidden"); pollNotifications(); });
  p.querySelectorAll(".item").forEach((el) => (el.onclick = guard(async () => {
    await api("/notifications/read", { method: "POST", body: { ids: [Number(el.dataset.id)] } });
    p.classList.add("hidden");
    location.hash = el.dataset.kind === "withdraw" ? "#/withdrawals" : el.dataset.kind === "group" ? "#/groups" : "#/dashboard";
    pollNotifications();
  })));
}

// ---------- router ----------
const ROUTES = { dashboard: pageDashboard, members: pageMembers, withdrawals: pageWithdrawals, rounds: pageRounds, groups: pageGroups, transactions: pageTransactions, settings: pageSettings };

async function route() {
  if (!auth.access) return;
  stopTimers();
  const id = (location.hash.replace(/^#\//, "") || "dashboard").split("?")[0];
  const page = PAGES.find((p) => p.id === id) || PAGES[0];
  $("#title").textContent = page.t;
  document.title = `${page.t} · เสือมังกร`;
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.p === page.id));
  $("#notifPanel").classList.add("hidden");
  const view = $("#view");
  view.innerHTML = `<div class="empty">กำลังโหลด…</div>`;
  try {
    await ROUTES[page.id](view);
  } catch (e) {
    view.innerHTML = `<div class="card"><p class="error">${esc(e.message)}</p></div>`;
  }
}

function enterApp() {
  $("#login").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#who").textContent = auth.email || "";
  $("#nav").innerHTML = PAGES.map((p) => `<a href="#/${p.id}" data-p="${p.id}"><span>${p.icon}</span>${p.t}</a>`).join("");
  firstPoll = true;
  seenNotif = new Set();
  pollNotifications();
  window._notifTimer && clearInterval(window._notifTimer);
  window._notifTimer = setInterval(pollNotifications, 15000);
  route();
}

$("#loginForm").onsubmit = async (e) => {
  e.preventDefault();
  $("#loginError").textContent = "";
  const f = new FormData(e.target);
  try {
    const res = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: f.get("email"), password: f.get("password") }) });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || "เข้าสู่ระบบไม่สำเร็จ");
    saveAuth({ access: d.access_token, refresh: d.refresh_token, email: d.email });
    e.target.reset();
    enterApp();
  } catch (err) {
    $("#loginError").textContent = err.message;
  }
};
$("#logout").onclick = logout;
$("#bell").onclick = showNotifPanel;
window.addEventListener("hashchange", route);

if (auth.access) enterApp();
else $("#login").classList.remove("hidden");
