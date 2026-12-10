-- ============================================================
-- Dragon Tiger LINE Bot : โครงสร้างฐานข้อมูล Supabase
-- วิธีใช้: เปิด Supabase > SQL Editor > วางทั้งไฟล์นี้ > Run
-- ============================================================

create sequence if not exists member_no_seq start 1;

-- ---------- ตั้งค่า ----------
create table settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

insert into settings (key, value) values
  ('rates',    '{"tiger":1,"dragon":1,"pair":10,"tie":30}'),   -- กำไรเท่าตัว (ไม่รวมทุน)
  ('limits',   '{"min_bet":1,"max_bet":0,"min_withdraw":1}'),   -- max_bet 0 = ไม่จำกัด
  ('messages', '{}'),                                           -- ข้อความที่แก้ไขจากเว็บ
  ('slip2go',  '{"enabled":false}');

-- ---------- กลุ่ม LINE ----------
create table groups (
  id            uuid primary key default gen_random_uuid(),
  line_group_id text unique not null,
  name          text,
  kind          text not null default 'game' check (kind in ('game','admin')),
  active        boolean not null default false,
  overrides     jsonb not null default '{}',   -- {"rates":{...},"min_bet":..,"max_bet":..}
  created_at    timestamptz not null default now()
);
create unique index one_admin_group on groups (kind) where kind = 'admin' and active;

-- ---------- สมาชิก ----------
create table members (
  id                uuid primary key default gen_random_uuid(),
  member_no         text unique not null default lpad(nextval('member_no_seq')::text, 3, '0'),
  line_user_id      text unique,
  line_display_name text,
  line_picture_url  text,
  profile_synced_at timestamptz,
  real_name         text,
  bank_name         text,
  bank_account      text,
  credit            numeric(14,2) not null default 0 check (credit >= 0),
  is_admin          boolean not null default false,   -- แอดมินในไลน์ (สั่ง O X ผล Y ได้)
  status            text not null default 'active' check (status in ('active','suspended')),
  last_group_id     uuid references groups(id) on delete set null,
  link_code         text,
  link_code_expires timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index members_name_idx on members (lower(coalesce(line_display_name,'')), lower(coalesce(real_name,'')));

-- ---------- รอบ ----------
create table rounds (
  id           uuid primary key default gen_random_uuid(),
  group_id     uuid not null references groups(id),
  round_number int  not null,
  status       text not null default 'open' check (status in ('open','closed','settled')),
  result       text check (result in ('มค','สค','เสมอ','ส','ม')),
  rates        jsonb not null,           -- ล็อกอัตราจ่ายไว้ตอนเปิดรอบ
  min_bet      numeric(14,2),
  max_bet      numeric(14,2),
  opened_at    timestamptz not null default now(),
  closed_at    timestamptz,
  settled_at   timestamptz,
  unique (group_id, round_number)
);
create unique index one_active_round_per_group on rounds (group_id) where status in ('open','closed');

-- ---------- เดิมพัน ----------
create table bets (
  id         uuid primary key default gen_random_uuid(),
  round_id   uuid not null references rounds(id) on delete cascade,
  member_id  uuid not null references members(id),
  bet_type   text not null check (bet_type in ('tiger','dragon','pair','tie')),
  amount     numeric(14,2) not null check (amount > 0),
  status     text not null default 'active' check (status in ('active','won','lost','cancelled')),
  payout     numeric(14,2) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (round_id, member_id, bet_type)
);
create index bets_round_idx on bets (round_id);

-- ---------- ถอน ----------
create table withdrawals (
  id          bigint generated always as identity primary key,
  member_id   uuid not null references members(id),
  group_id    uuid references groups(id) on delete set null,
  amount      numeric(14,2) not null check (amount > 0),
  status      text not null default 'pending' check (status in ('pending','done','cancelled')),
  snapshot    jsonb not null default '{}',   -- ชื่อ/ธนาคาร/เลขบัญชี ณ ตอนถอน
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text
);
create unique index one_pending_withdrawal_per_member on withdrawals (member_id) where status = 'pending';

-- ---------- ธุรกรรม (log ทุกอย่าง) ----------
create table transactions (
  id            bigint generated always as identity primary key,
  member_id     uuid not null references members(id),
  type          text not null check (type in
                  ('topup','deduct','bet','refund','win','withdraw','withdraw_refund','slip_topup')),
  amount        numeric(14,2) not null,       -- + เข้า / - ออก
  balance_after numeric(14,2) not null,
  round_id      uuid references rounds(id) on delete set null,
  group_id      uuid references groups(id) on delete set null,
  withdrawal_id bigint references withdrawals(id) on delete set null,
  note          text,
  created_by    text,                         -- line:001 / web:email / system
  created_at    timestamptz not null default now()
);
create index transactions_member_idx on transactions (member_id, id desc);
create index transactions_type_idx on transactions (type, id desc);

-- ---------- แจ้งเตือนในเว็บ ----------
create table notifications (
  id         bigint generated always as identity primary key,
  kind       text not null,
  title      text not null,
  body       text,
  data       jsonb not null default '{}',
  is_read    boolean not null default false,
  created_at timestamptz not null default now()
);
create index notifications_unread_idx on notifications (is_read, id desc);

-- ---------- แอดมินเว็บ (ผูกกับ Supabase Auth) ----------
create table admin_users (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  email      text,
  created_at timestamptz not null default now()
);

-- ---------- เตรียมไว้สำหรับ Slip2Go (ยังไม่เชื่อม) ----------
create table slip_topups (
  id         bigint generated always as identity primary key,
  member_id  uuid references members(id),
  trans_ref  text unique not null,
  amount     numeric(14,2) not null,
  status     text not null default 'done',
  raw        jsonb not null default '{}',
  created_at timestamptz not null default now()
);

-- ปิดการเข้าถึงจากภายนอกทั้งหมด (Worker ใช้ service role ซึ่งข้าม RLS)
alter table settings      enable row level security;
alter table groups        enable row level security;
alter table members       enable row level security;
alter table rounds        enable row level security;
alter table bets          enable row level security;
alter table withdrawals   enable row level security;
alter table transactions  enable row level security;
alter table notifications enable row level security;
alter table admin_users   enable row level security;
alter table slip_topups   enable row level security;

-- ============================================================
-- ฟังก์ชัน (ทำงานแบบ atomic ล็อกแถวกันแทง/ถอนซ้อน)
-- ลำดับล็อก: rounds ก่อน แล้วค่อย members เสมอ (กัน deadlock)
-- ============================================================

create or replace function _err(code text, extra jsonb default '{}')
returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'error', code) || extra
$$;

-- ---------- เปิดรอบ ----------
create or replace function open_round(p_group uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare g groups; rt jsonb; lim jsonb; nxt int; r rounds;
begin
  select * into g from groups where id = p_group for update;
  if not found or not g.active or g.kind <> 'game' then return _err('group_inactive'); end if;

  select * into r from rounds where group_id = p_group and status in ('open','closed');
  if found then
    return _err('round_exists', jsonb_build_object('round_number', r.round_number, 'status', r.status));
  end if;

  select value into rt  from settings where key = 'rates';
  select value into lim from settings where key = 'limits';
  rt  := rt  || coalesce(g.overrides->'rates', '{}'::jsonb);
  lim := lim || (g.overrides - 'rates');

  select coalesce(max(round_number), 0) + 1 into nxt from rounds where group_id = p_group;
  insert into rounds (group_id, round_number, rates, min_bet, max_bet)
  values (p_group, nxt, rt, (lim->>'min_bet')::numeric, (lim->>'max_bet')::numeric)
  returning * into r;

  return jsonb_build_object('ok', true, 'round_id', r.id, 'round_number', r.round_number,
                            'rates', r.rates, 'min_bet', r.min_bet, 'max_bet', r.max_bet);
end $$;

-- ---------- ปิดรอบ ----------
create or replace function close_round(p_group uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r rounds;
begin
  select * into r from rounds where group_id = p_group and status = 'open' for update;
  if not found then return _err('no_open_round'); end if;
  update rounds set status = 'closed', closed_at = now() where id = r.id;
  return jsonb_build_object('ok', true, 'round_number', r.round_number);
end $$;

-- ---------- ใส่ผล ----------
create or replace function set_result(p_group uuid, p_result text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r rounds;
begin
  if p_result not in ('มค','สค','เสมอ','ส','ม') then return _err('bad_result'); end if;
  select * into r from rounds where group_id = p_group and status in ('open','closed') for update;
  if not found then return _err('no_round'); end if;
  if r.status = 'open' then return _err('still_open', jsonb_build_object('round_number', r.round_number)); end if;
  update rounds set result = p_result where id = r.id;
  return jsonb_build_object('ok', true, 'round_number', r.round_number, 'result', p_result);
end $$;

-- ---------- ล้างผล (Cc) ----------
create or replace function clear_result(p_group uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r rounds;
begin
  select * into r from rounds where group_id = p_group and status = 'closed' for update;
  if not found then return _err('no_round'); end if;
  update rounds set result = null where id = r.id;
  return jsonb_build_object('ok', true, 'round_number', r.round_number);
end $$;

-- ---------- วางเดิมพัน ----------
create or replace function place_bet(p_round uuid, p_member uuid, p_type text, p_amount numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r rounds; m members; opp text; cur numeric; newcredit numeric; summary jsonb;
begin
  if p_amount is null or p_amount <= 0 or p_type not in ('tiger','dragon','pair','tie') then
    return _err('bad_amount');
  end if;

  select * into r from rounds where id = p_round for share;
  if not found or r.status <> 'open' then return _err('round_closed'); end if;

  select * into m from members where id = p_member for update;
  if not found then return _err('no_member'); end if;
  if m.status <> 'active' then return _err('suspended'); end if;

  if r.min_bet is not null and p_amount < r.min_bet then
    return _err('below_min', jsonb_build_object('min', r.min_bet));
  end if;

  if p_type in ('tiger','dragon') then
    opp := case p_type when 'tiger' then 'dragon' else 'tiger' end;
    if exists (select 1 from bets where round_id = r.id and member_id = m.id
                 and bet_type = opp and status = 'active') then
      return _err('opposite_bet');
    end if;
  end if;

  select coalesce(sum(amount), 0) into cur from bets
   where round_id = r.id and member_id = m.id and bet_type = p_type and status = 'active';
  if r.max_bet is not null and r.max_bet > 0 and cur + p_amount > r.max_bet then
    return _err('over_max', jsonb_build_object('max', r.max_bet, 'current', cur));
  end if;

  if m.credit < p_amount then
    return _err('no_credit', jsonb_build_object('credit', m.credit));
  end if;

  newcredit := m.credit - p_amount;
  update members set credit = newcredit, updated_at = now() where id = m.id;

  insert into bets (round_id, member_id, bet_type, amount)
  values (r.id, m.id, p_type, p_amount)
  on conflict (round_id, member_id, bet_type) do update
    set amount = case when bets.status = 'active' then bets.amount + excluded.amount else excluded.amount end,
        status = 'active', updated_at = now();

  insert into transactions (member_id, type, amount, balance_after, round_id, group_id, note, created_by)
  values (m.id, 'bet', -p_amount, newcredit, r.id, r.group_id,
          'เดิมพัน ' || p_type || ' ' || p_amount, 'line:' || m.member_no);

  select jsonb_agg(jsonb_build_object('type', bet_type, 'amount', amount) order by bet_type)
    into summary from bets
   where round_id = r.id and member_id = m.id and status = 'active';

  return jsonb_build_object('ok', true, 'credit', newcredit, 'bets', summary,
                            'round_number', r.round_number);
end $$;

-- ---------- ยกเลิกเดิมพัน (ย) ----------
create or replace function cancel_bets(p_round uuid, p_member uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r rounds; m members; total numeric; newcredit numeric;
begin
  select * into r from rounds where id = p_round for share;
  if not found or r.status <> 'open' then return _err('round_closed'); end if;

  select * into m from members where id = p_member for update;
  if not found then return _err('no_member'); end if;

  select coalesce(sum(amount), 0) into total from bets
   where round_id = r.id and member_id = m.id and status = 'active';
  if total = 0 then return _err('no_bets'); end if;

  update bets set status = 'cancelled', updated_at = now()
   where round_id = r.id and member_id = m.id and status = 'active';

  newcredit := m.credit + total;
  update members set credit = newcredit, updated_at = now() where id = m.id;
  insert into transactions (member_id, type, amount, balance_after, round_id, group_id, note, created_by)
  values (m.id, 'refund', total, newcredit, r.id, r.group_id, 'ยกเลิกเดิมพัน', 'line:' || m.member_no);

  return jsonb_build_object('ok', true, 'refund', total, 'credit', newcredit);
end $$;

-- ---------- สรุปผล (Y) ----------
create or replace function settle_round(p_group uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r rounds; winners text[]; rec record; newc numeric; outp jsonb := '[]'::jsonb;
begin
  select * into r from rounds where group_id = p_group and status = 'closed' for update;
  if not found then return _err('no_closed_round'); end if;
  if r.result is null then
    return _err('no_result', jsonb_build_object('round_number', r.round_number));
  end if;

  winners := case r.result
    when 'มค'   then array['dragon','pair']
    when 'สค'   then array['tiger','pair']
    when 'เสมอ' then array['tie','pair']
    when 'ส'    then array['tiger']
    when 'ม'    then array['dragon']
  end;

  perform 1 from members
   where id in (select member_id from bets where round_id = r.id and status = 'active')
   order by id for update;

  update bets set
    status = case when bet_type = any(winners) then 'won' else 'lost' end,
    payout = case when bet_type = any(winners)
                  then amount * (1 + coalesce((r.rates->>bet_type)::numeric, 0)) else 0 end,
    updated_at = now()
   where round_id = r.id and status = 'active';

  for rec in
    select b.member_id, m.member_no,
           coalesce(m.line_display_name, m.real_name, m.member_no) as name,
           sum(b.payout) as pay, sum(b.payout - b.amount) as net
      from bets b join members m on m.id = b.member_id
     where b.round_id = r.id and b.status in ('won','lost')
     group by b.member_id, m.member_no, m.line_display_name, m.real_name
     order by m.member_no
  loop
    update members set credit = credit + rec.pay, updated_at = now()
     where id = rec.member_id returning credit into newc;
    if rec.pay > 0 then
      insert into transactions (member_id, type, amount, balance_after, round_id, group_id, note, created_by)
      values (rec.member_id, 'win', rec.pay, newc, r.id, r.group_id,
              'ชนะรอบ #' || r.round_number || ' ผล ' || r.result, 'system');
    end if;
    outp := outp || jsonb_build_array(jsonb_build_object(
      'member_no', rec.member_no, 'name', rec.name, 'net', rec.net, 'credit', newc));
  end loop;

  update rounds set status = 'settled', settled_at = now() where id = r.id;
  return jsonb_build_object('ok', true, 'round_number', r.round_number,
                            'result', r.result, 'members', outp);
end $$;

-- ---------- เติม/หักเครดิตโดยแอดมิน ----------
create or replace function adjust_credit(p_member_no text, p_delta numeric, p_by text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m members; newc numeric;
begin
  if p_delta is null or p_delta = 0 then return _err('bad_amount'); end if;
  select * into m from members where member_no = p_member_no for update;
  if not found then return _err('no_member'); end if;
  if m.credit + p_delta < 0 then
    return _err('no_credit', jsonb_build_object('credit', m.credit));
  end if;
  newc := m.credit + p_delta;
  update members set credit = newc, updated_at = now() where id = m.id;
  insert into transactions (member_id, type, amount, balance_after, note, created_by)
  values (m.id, case when p_delta > 0 then 'topup' else 'deduct' end, p_delta, newc, p_note, p_by);
  return jsonb_build_object('ok', true, 'member_id', m.id, 'member_no', m.member_no,
    'name', coalesce(m.line_display_name, m.real_name, m.member_no),
    'delta', p_delta, 'credit', newc, 'last_group_id', m.last_group_id);
end $$;

-- ---------- ขอถอน ----------
create or replace function request_withdraw(p_member uuid, p_amount numeric, p_group uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m members; minw numeric; newc numeric; w withdrawals;
begin
  select * into m from members where id = p_member for update;
  if not found then return _err('no_member'); end if;
  if m.status <> 'active' then return _err('suspended'); end if;

  select coalesce((value->>'min_withdraw')::numeric, 1) into minw from settings where key = 'limits';
  if p_amount is null or p_amount <= 0 or p_amount < minw then
    return _err('below_min_withdraw', jsonb_build_object('min', minw));
  end if;

  if exists (select 1 from withdrawals where member_id = m.id and status = 'pending') then
    return _err('pending_exists');
  end if;
  if m.credit < p_amount then return _err('no_credit', jsonb_build_object('credit', m.credit)); end if;

  newc := m.credit - p_amount;
  update members set credit = newc, updated_at = now() where id = m.id;

  insert into withdrawals (member_id, group_id, amount, snapshot)
  values (m.id, p_group, p_amount, jsonb_build_object(
    'real_name', m.real_name, 'bank_name', m.bank_name, 'bank_account', m.bank_account,
    'line_name', m.line_display_name, 'member_no', m.member_no))
  returning * into w;

  insert into transactions (member_id, type, amount, balance_after, group_id, withdrawal_id, note, created_by)
  values (m.id, 'withdraw', -p_amount, newc, p_group, w.id, 'ขอถอน #' || w.id, 'line:' || m.member_no);

  insert into notifications (kind, title, body, data)
  values ('withdraw', 'มีรายการถอนใหม่ #' || w.id,
          coalesce(m.line_display_name, m.real_name, m.member_no) || ' ถอน ' || p_amount,
          jsonb_build_object('withdrawal_id', w.id));

  return jsonb_build_object('ok', true, 'withdrawal_id', w.id, 'credit', newc,
    'name', coalesce(m.line_display_name, m.real_name, m.member_no),
    'member_no', m.member_no, 'real_name', m.real_name,
    'bank_name', m.bank_name, 'bank_account', m.bank_account, 'amount', p_amount);
end $$;

-- ---------- ยืนยัน/ยกเลิกการถอน ----------
create or replace function resolve_withdraw(p_id bigint, p_action text, p_by text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare w withdrawals; m members; newc numeric;
begin
  if p_action not in ('confirm','cancel') then return _err('bad_action'); end if;
  select * into w from withdrawals where id = p_id for update;
  if not found then return _err('not_found'); end if;
  if w.status <> 'pending' then return _err('already_resolved', jsonb_build_object('status', w.status)); end if;

  select * into m from members where id = w.member_id for update;

  if p_action = 'confirm' then
    update withdrawals set status = 'done', resolved_at = now(), resolved_by = p_by where id = w.id;
    newc := m.credit;
  else
    newc := m.credit + w.amount;
    update members set credit = newc, updated_at = now() where id = m.id;
    update withdrawals set status = 'cancelled', resolved_at = now(), resolved_by = p_by where id = w.id;
    insert into transactions (member_id, type, amount, balance_after, withdrawal_id, note, created_by)
    values (m.id, 'withdraw_refund', w.amount, newc, w.id, 'ยกเลิกถอน #' || w.id, p_by);
  end if;

  update notifications set is_read = true
   where kind = 'withdraw' and (data->>'withdrawal_id')::bigint = w.id;

  return jsonb_build_object('ok', true, 'id', w.id, 'action', p_action, 'amount', w.amount,
    'credit', newc, 'member_no', m.member_no,
    'name', coalesce(m.line_display_name, m.real_name, m.member_no));
end $$;

-- ---------- ผูกบัญชีไลน์กับสมาชิกที่แอดมินลงทะเบียนให้ ----------
create or replace function link_member(p_code text, p_line_user_id text, p_name text, p_picture text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members
   where link_code = p_code and link_code_expires > now() for update;
  if not found then return _err('bad_code'); end if;
  if exists (select 1 from members where line_user_id = p_line_user_id and id <> m.id) then
    return _err('line_in_use');
  end if;
  update members set line_user_id = p_line_user_id,
         line_display_name = coalesce(p_name, line_display_name),
         line_picture_url = coalesce(p_picture, line_picture_url),
         profile_synced_at = now(), link_code = null, link_code_expires = null, updated_at = now()
   where id = m.id;
  return jsonb_build_object('ok', true, 'member_no', m.member_no, 'credit', m.credit);
end $$;

-- ---------- เติมเครดิตจากสลิป (เตรียมไว้ ยังไม่ถูกเรียกใช้) ----------
create or replace function topup_from_slip(p_member_no text, p_trans_ref text, p_amount numeric, p_raw jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m members; newc numeric;
begin
  select * into m from members where member_no = p_member_no for update;
  if not found then return _err('no_member'); end if;
  begin
    insert into slip_topups (member_id, trans_ref, amount, raw) values (m.id, p_trans_ref, p_amount, p_raw);
  exception when unique_violation then
    return _err('duplicate_slip');
  end;
  newc := m.credit + p_amount;
  update members set credit = newc, updated_at = now() where id = m.id;
  insert into transactions (member_id, type, amount, balance_after, note, created_by)
  values (m.id, 'slip_topup', p_amount, newc, 'สลิป ' || p_trans_ref, 'slip2go');
  return jsonb_build_object('ok', true, 'credit', newc, 'last_group_id', m.last_group_id,
    'name', coalesce(m.line_display_name, m.real_name, m.member_no), 'member_no', m.member_no);
end $$;

-- ---------- สถิติแดชบอร์ด ----------
create or replace function dashboard_stats() returns jsonb
language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'members',        (select count(*) from members),
    'total_credit',   (select coalesce(sum(credit), 0) from members),
    'pending_count',  (select count(*) from withdrawals where status = 'pending'),
    'pending_amount', (select coalesce(sum(amount), 0) from withdrawals where status = 'pending'),
    'today_topup',    (select coalesce(sum(amount), 0) from transactions
                        where type in ('topup','slip_topup')
                          and (created_at at time zone 'Asia/Bangkok')::date = (now() at time zone 'Asia/Bangkok')::date),
    'today_withdraw', (select coalesce(sum(amount), 0) from withdrawals
                        where status = 'done'
                          and (resolved_at at time zone 'Asia/Bangkok')::date = (now() at time zone 'Asia/Bangkok')::date),
    'active_rounds',  (select coalesce(jsonb_agg(jsonb_build_object(
                          'round_id', r.id, 'group', g.name, 'round_number', r.round_number,
                          'status', r.status, 'result', r.result,
                          'bet_total', (select coalesce(sum(amount), 0) from bets b where b.round_id = r.id and b.status = 'active'))), '[]'::jsonb)
                        from rounds r join groups g on g.id = r.group_id where r.status in ('open','closed'))
  )
$$;

-- ---------- สิทธิ์: เรียกฟังก์ชันได้เฉพาะ service_role ----------
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
