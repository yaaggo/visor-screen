-- Aplicar JUNTO com o deploy do login novo (e o `supabase config push` com confirmacao de e-mail):
-- o app antigo ainda cria conta com e-mail sintetico <nome>@visor-screen.vercel.app; com confirmacao ligada
-- o e-mail iria para um endereco que nao existe (devolucao prejudica a reputacao do remetente).
create or replace function private.block_legacy_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if lower(new.email) like '%@visor-screen.vercel.app' then
    raise exception 'legacy_signup_closed';
  end if;
  return new;
end;
$$;

drop trigger if exists block_legacy_signup on auth.users;
create trigger block_legacy_signup
  before insert on auth.users
  for each row execute function private.block_legacy_signup();
