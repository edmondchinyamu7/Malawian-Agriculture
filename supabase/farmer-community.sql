-- Ulimi wa Malawi | Moderated Farmer Community Forum
-- Review before applying to the production Supabase project.
begin;
create table if not exists public.community_posts (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 category text not null check(category in ('crop_production','livestock','fisheries','soil_and_water','pests_and_diseases','markets','other')),
 district text check(district is null or char_length(trim(district))<=60),
 body text not null check(char_length(trim(body)) between 20 and 3000),
 status text not null default 'pending' check(status in ('pending','published','hidden')),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create table if not exists public.community_replies (
 id uuid primary key default gen_random_uuid(),
 post_id uuid not null references public.community_posts(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 body text not null check(char_length(trim(body)) between 2 and 1500),
 status text not null default 'pending' check(status in ('pending','published','hidden')),
 created_at timestamptz not null default now()
);
create index if not exists community_posts_feed_idx on public.community_posts(status,created_at desc);
create index if not exists community_posts_user_idx on public.community_posts(user_id,created_at desc);
create index if not exists community_replies_post_idx on public.community_replies(post_id,created_at asc);
alter table public.community_posts enable row level security;
alter table public.community_replies enable row level security;
revoke all on public.community_posts,public.community_replies from anon,authenticated;
grant select on public.community_posts,public.community_replies to anon;
grant select,insert,update on public.community_posts to authenticated;
grant select,insert,update on public.community_replies to authenticated;
grant all on public.community_posts,public.community_replies to service_role;
drop policy if exists "Community posts visible to public" on public.community_posts;
create policy "Community posts visible to public" on public.community_posts for select to anon,authenticated using(status='published' or user_id=(select auth.uid()) or exists(select 1 from public.admin_access aa where aa.user_id=(select auth.uid())));
drop policy if exists "Signed in farmers submit pending posts" on public.community_posts;
create policy "Signed in farmers submit pending posts" on public.community_posts for insert to authenticated with check(user_id=(select auth.uid()) and status='pending');
drop policy if exists "Admins moderate community posts" on public.community_posts;
create policy "Admins moderate community posts" on public.community_posts for update to authenticated using(exists(select 1 from public.admin_access aa where aa.user_id=(select auth.uid()))) with check(exists(select 1 from public.admin_access aa where aa.user_id=(select auth.uid())));
drop policy if exists "Community replies visible to public" on public.community_replies;
create policy "Community replies visible to public" on public.community_replies for select to anon,authenticated using((status='published' and exists(select 1 from public.community_posts p where p.id=post_id and p.status='published')) or user_id=(select auth.uid()) or exists(select 1 from public.admin_access aa where aa.user_id=(select auth.uid())));
drop policy if exists "Signed in farmers submit pending replies" on public.community_replies;
create policy "Signed in farmers submit pending replies" on public.community_replies for insert to authenticated with check(user_id=(select auth.uid()) and status='pending' and exists(select 1 from public.community_posts p where p.id=post_id and p.status='published'));
drop policy if exists "Admins moderate community replies" on public.community_replies;
create policy "Admins moderate community replies" on public.community_replies for update to authenticated using(exists(select 1 from public.admin_access aa where aa.user_id=(select auth.uid()))) with check(exists(select 1 from public.admin_access aa where aa.user_id=(select auth.uid())));
commit;