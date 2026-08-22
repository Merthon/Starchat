-- 松语 Songyu · Supabase 初始化脚本
-- 在 Supabase SQL Editor 中执行一次即可。

create table if not exists public.rooms (
  id text primary key,
  name text not null,
  description text not null default '',
  symbol text not null default '松',
  tone text not null default 'pine',
  created_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  username text not null check (char_length(username) between 2 and 18),
  content text not null check (char_length(content) between 1 and 500),
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_room_created_at
  on public.messages(room_id, created_at desc);

alter table public.rooms enable row level security;
alter table public.messages enable row level security;

create policy "rooms are publicly readable"
  on public.rooms for select using (true);

create policy "messages are readable by signed in users"
  on public.messages for select to authenticated using (true);

create policy "users can send their own messages"
  on public.messages for insert to authenticated
  with check (auth.uid() = user_id);

insert into public.rooms (id, name, description, symbol, tone) values
  ('forest', '松林客厅', '随便聊聊，认识新朋友', '松', 'pine'),
  ('coding', '代码茶馆', '灵感、Bug 和深夜咖啡', '码', 'amber'),
  ('night', '晚风树洞', '把今天轻轻说给晚风听', '夜', 'blue'),
  ('music', '耳机分你一半', '分享此刻正在听的歌', '音', 'rose')
on conflict (id) do update set
  name = excluded.name,
  description = excluded.description,
  symbol = excluded.symbol,
  tone = excluded.tone;

alter publication supabase_realtime add table public.messages;
