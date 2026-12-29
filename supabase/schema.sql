-- Таблицы Nova для Supabase. Выполните один раз: SQL Editor, New query, Run.
-- Содержимое записей зашифровано на компьютере, сервер не может его прочитать.

create table if not exists public.nova_vault (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- Ключ данных, зашифрованный ключом из пароля пользователя.
  wrapped jsonb not null
);

create sequence if not exists public.nova_rev;

create table if not exists public.nova_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  id text not null check (length(id) <= 64),
  kind text not null check (length(kind) <= 16),
  data text not null check (length(data) <= 200000),
  -- Время изменения на устройстве, миллисекунды.
  time bigint not null,
  -- Номер изменения на сервере: по нему устройства находят новое.
  rev bigint not null default 0,
  primary key (user_id, id)
);

create index if not exists nova_items_rev on public.nova_items (user_id, rev);

create or replace function public.nova_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Более старое изменение не затирает более новое.
  if tg_op = 'UPDATE' and new.time < old.time then
    return null;
  end if;
  -- Изменения одного пользователя получают номера строго по очереди.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  new.rev := nextval('public.nova_rev');
  return new;
end $$;

drop trigger if exists nova_touch on public.nova_items;
create trigger nova_touch before insert or update on public.nova_items
  for each row execute function public.nova_touch();

-- Каждый видит и меняет только свои строки.
alter table public.nova_vault enable row level security;
alter table public.nova_items enable row level security;

drop policy if exists nova_own on public.nova_vault;
create policy nova_own on public.nova_vault for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists nova_own on public.nova_items;
create policy nova_own on public.nova_items for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.nova_vault, public.nova_items from anon, authenticated;
revoke all on sequence public.nova_rev from anon, authenticated;
grant select, insert, update, delete on public.nova_vault, public.nova_items to authenticated;
grant usage on sequence public.nova_rev to authenticated;

-- Удаление аккаунта самим пользователем. Его записи удаляются вместе с ним.
create or replace function public.nova_delete_me() returns void
language sql security definer set search_path = '' as $$
  delete from auth.users where id = (select auth.uid());
$$;
revoke all on function public.nova_delete_me() from public, anon;
grant execute on function public.nova_delete_me() to authenticated;
