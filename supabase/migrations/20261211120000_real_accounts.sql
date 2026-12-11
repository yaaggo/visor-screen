-- Contas reais: e-mail confirmado + senha de 8+ caracteres.
-- Contas antigas (e-mail sintetico <nome>@visor-screen.vercel.app, senha "visor-pin:<pin>") continuam entrando
-- pelo nome ate vincularem um e-mail (tela de boas-vindas no app).

-- Tentativas de login por nome que falharam (freio de forca bruta por conta; o Auth so limita por IP).
create schema if not exists private;
create table if not exists private.login_failures (
  name text not null,
  at timestamptz not null default now()
);
create index if not exists login_failures_name_at on private.login_failures (name, at);
alter table private.login_failures enable row level security;

-- Login pelo nome sem expor e-mails: devolve o e-mail da conta SO para quem acertou a senha.
-- legacy = a senha digitada e o PIN antigo (o app entra com "visor-pin:<pin>").
-- Bloqueia o nome por 15 min apos 8 erros.
create or replace function public.login_email(p_name text, p_password text)
returns table (email text, legacy boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  k text := lower(trim(coalesce(p_name, '')));
  u record;
begin
  if k = '' or coalesce(p_password, '') = '' then return; end if;
  if (select count(*) from private.login_failures f where f.name = k and f.at > now() - interval '15 minutes') >= 8 then
    raise exception 'rate_limited' using errcode = 'P0429';
  end if;
  select a.email, a.encrypted_password into u
    from public.profiles p join auth.users a on a.id = p.id
   where lower(p.username) = k and a.deleted_at is null and a.email_confirmed_at is not null;
  if found and u.encrypted_password is not null then
    if u.encrypted_password = extensions.crypt(p_password, u.encrypted_password) then
      return query select u.email::text, false;
      return;
    end if;
    if length(p_password) <= 4 and u.encrypted_password = extensions.crypt('visor-pin:' || p_password, u.encrypted_password) then
      return query select u.email::text, true;
      return;
    end if;
  end if;
  insert into private.login_failures (name) values (k);
  delete from private.login_failures where at < now() - interval '1 day';
end;
$$;
revoke all on function public.login_email(text, text) from public;
grant execute on function public.login_email(text, text) to anon, authenticated;

-- Nome livre para o cadastro? Cadastro sem confirmacao ha mais de 24 h nao segura o nome.
create or replace function public.username_available(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_name ~ '^[a-zA-Z0-9_.-]{2,20}$' and not exists (
    select 1 from public.profiles p join auth.users a on a.id = p.id
     where lower(p.username) = lower(p_name)
       and (a.email_confirmed_at is not null or a.created_at > now() - interval '24 hours')
  );
$$;
revoke all on function public.username_available(text) from public;
grant execute on function public.username_available(text) to anon, authenticated;

-- Cadastro: o perfil nasce junto com a conta (nome em raw_user_meta_data.username), entao o nome e reservado
-- de forma atomica. Nome em uso = o signUp falha.
create or replace function private.on_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  name text := new.raw_user_meta_data ->> 'username';
begin
  if name is null then return new; end if;
  -- cadastro abandonado (sem confirmar ha 24 h) libera o nome
  delete from auth.users a using public.profiles p
   where p.id = a.id and lower(p.username) = lower(name)
     and a.email_confirmed_at is null and a.created_at < now() - interval '24 hours';
  insert into public.profiles (id, username) values (new.id, name);
  return new;
exception when unique_violation then
  raise exception 'username_taken';
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.on_auth_user_created();
