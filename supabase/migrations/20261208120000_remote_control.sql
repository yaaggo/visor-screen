-- Controle remoto (1.23.0): canal Realtime privado remote:<uid> para a mesma conta conectar ao proprio PC.
-- Por enquanto so a conta "yago" tem acesso. Cada usuario so entra no proprio topico.
create function private.remote_topic_allowed() returns boolean language sql stable security definer
set search_path = '' as $$
  select realtime.topic() = 'remote:' || auth.uid()::text
    and exists (select 1 from public.profiles where id = auth.uid() and lower(username) = 'yago')
$$;
revoke all on function private.remote_topic_allowed() from public, anon;
grant execute on function private.remote_topic_allowed() to authenticated;

create policy "remote control receive" on realtime.messages for select to authenticated
  using (extension in ('broadcast','presence') and (select private.remote_topic_allowed()));
create policy "remote control send" on realtime.messages for insert to authenticated
  with check (extension in ('broadcast','presence') and (select private.remote_topic_allowed()));
