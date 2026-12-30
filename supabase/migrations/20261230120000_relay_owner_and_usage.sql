-- Retransmissor (TURN): a cota gratuita e do dono. Ele sempre pode usar; os outros, so enquanto ele esta na mesma call.
create function private.is_relay_owner() returns boolean language sql stable security definer
set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and lower(username) = 'yago')
$$;
revoke all on function private.is_relay_owner() from public, anon, authenticated;

-- Calls em que o dono esta. O app dele renova a cada minuto e apaga ao sair; sem renovar, vale 150 s.
create table private.relay_rooms (
  room uuid primary key references public.channels (id) on delete cascade,
  seen timestamptz not null default now()
);
alter table private.relay_rooms enable row level security;

create function public.relay_here(p_room uuid, p_here boolean) returns void language plpgsql security definer
set search_path = '' as $$
begin
  if not private.is_relay_owner() then return; end if;
  if p_here then
    insert into private.relay_rooms (room) select id from public.channels where id = p_room
    on conflict (room) do update set seen = now();
  else
    delete from private.relay_rooms where room = p_room;
  end if;
end $$;
revoke all on function public.relay_here(uuid, boolean) from public, anon;
grant execute on function public.relay_here(uuid, boolean) to authenticated;

-- Consultada por /api/turn com o login de quem pede. Exige ser do servidor daquela call.
create function public.relay_allowed(p_room uuid) returns boolean language sql stable security definer
set search_path = '' as $$
  select private.is_relay_owner() or exists (
    select 1 from private.relay_rooms r
      join public.channels c on c.id = r.room
      join public.servers s on s.id = c.server_id
     where r.room = p_room and r.seen > now() - interval '150 seconds'
       and (s.owner_id = auth.uid()
         or exists (select 1 from public.server_members m where m.server_id = s.id and m.profile_id = auth.uid())))
$$;
revoke all on function public.relay_allowed(uuid) from public, anon;
grant execute on function public.relay_allowed(uuid) to authenticated;

-- O provedor nao informa o consumo: cada app soma o que passou pelo retransmissor. So um total por dia, sem dizer de quem.
create table private.relay_usage (
  day date primary key,
  bytes bigint not null default 0
);
alter table private.relay_usage enable row level security;

-- No maximo uma chamada por minuto por app. O teto segura um valor absurdo.
create function public.relay_add(p_bytes bigint) returns void language sql security definer
set search_path = '' as $$
  insert into private.relay_usage as u (day, bytes)
  select (now() at time zone 'America/Sao_Paulo')::date, least(p_bytes, 5000000000)
   where p_bytes > 0 and auth.uid() is not null
  on conflict (day) do update set bytes = u.bytes + excluded.bytes
$$;
revoke all on function public.relay_add(bigint) from public, anon;
grant execute on function public.relay_add(bigint) to authenticated;

-- Total do mes corrente; nulo para quem nao e o dono.
create function public.relay_month() returns bigint language sql stable security definer
set search_path = '' as $$
  select case when private.is_relay_owner() then (
    select coalesce(sum(bytes), 0)::bigint from private.relay_usage
     where day >= date_trunc('month', now() at time zone 'America/Sao_Paulo')::date) end
$$;
revoke all on function public.relay_month() from public, anon;
grant execute on function public.relay_month() to authenticated;
