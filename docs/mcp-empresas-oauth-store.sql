-- Armazenamento OAuth do emissor ClusterJobs Empresas (/oauth/mcp-empresas).
-- Separado do ClusterJobs Vagas: schema, tabela e RPC próprios, executável
-- somente pelo service_role usado pela Lambda.
begin;

create schema if not exists mcp_empresas_oauth_private;
revoke all on schema mcp_empresas_oauth_private from public, anon, authenticated, service_role;

create table if not exists mcp_empresas_oauth_private.entries (
  model text not null,
  id text not null,
  payload jsonb not null,
  expires_at timestamptz,
  primary key (model, id)
);

alter table mcp_empresas_oauth_private.entries enable row level security;

create index if not exists mcp_empresas_oauth_entries_uid
  on mcp_empresas_oauth_private.entries (model, (payload ->> 'uid'));
create index if not exists mcp_empresas_oauth_entries_user_code
  on mcp_empresas_oauth_private.entries (model, (payload ->> 'userCode'));
create index if not exists mcp_empresas_oauth_entries_grant
  on mcp_empresas_oauth_private.entries (model, (payload ->> 'grantId'));
create index if not exists mcp_empresas_oauth_entries_expires
  on mcp_empresas_oauth_private.entries (expires_at) where expires_at is not null;

create or replace function public.clusterjobs_mcp_empresas_oauth_store(
  operation text, entry_model text, entry_key text,
  entry_payload jsonb default null, ttl_seconds integer default null
) returns jsonb language plpgsql security definer set search_path = '' as $store$
declare
  result jsonb;
  affected integer;
begin
  if entry_model not in ('AccessToken', 'AuthorizationCode', 'Client', 'Grant',
      'Interaction', 'RefreshToken', 'Session', 'SupabaseLogin', 'ConsentForm')
      or entry_model is null or entry_key is null or length(entry_key) > 1024 then
    raise exception 'invalid OAuth store key';
  end if;

  case operation
    when 'upsert' then
      if jsonb_typeof(entry_payload) is distinct from 'object'
          or ttl_seconds <= 0 or ttl_seconds > 2592000 then
        raise exception 'invalid OAuth store entry';
      end if;
      delete from mcp_empresas_oauth_private.entries
      where (model, id) in (
        select model, id from mcp_empresas_oauth_private.entries
        where expires_at <= clock_timestamp()
        order by expires_at limit 25 for update skip locked
      );
      insert into mcp_empresas_oauth_private.entries (model, id, payload, expires_at)
      values (entry_model, entry_key, entry_payload,
        case when ttl_seconds is not null then clock_timestamp() + make_interval(secs => ttl_seconds) end)
      on conflict (model, id) do update set
        payload = case when mcp_empresas_oauth_private.entries.payload ? 'consumed'
          then excluded.payload || jsonb_build_object('consumed', mcp_empresas_oauth_private.entries.payload -> 'consumed')
          else excluded.payload end,
        expires_at = excluded.expires_at;
    when 'find', 'findByUid', 'findByUserCode' then
      select payload into result from mcp_empresas_oauth_private.entries
      where model = entry_model and (expires_at is null or expires_at > clock_timestamp())
        and ((operation = 'find' and id = entry_key)
          or (operation = 'findByUid' and payload ->> 'uid' = entry_key)
          or (operation = 'findByUserCode' and payload ->> 'userCode' = entry_key))
      limit 1;
    when 'destroy' then
      delete from mcp_empresas_oauth_private.entries where model = entry_model and id = entry_key;
    when 'consume' then
      update mcp_empresas_oauth_private.entries set payload = payload ||
        jsonb_build_object('consumed', floor(extract(epoch from clock_timestamp()))::bigint)
      where model = entry_model and id = entry_key and not (payload ? 'consumed')
        and (expires_at is null or expires_at > clock_timestamp());
      get diagnostics affected = row_count;
      return to_jsonb(affected = 1);
    when 'revokeByGrantId' then
      delete from mcp_empresas_oauth_private.entries where model = entry_model and payload ->> 'grantId' = entry_key;
    else
      raise exception 'invalid OAuth store operation';
  end case;
  return result;
end;
$store$;

revoke all on function public.clusterjobs_mcp_empresas_oauth_store(text, text, text, jsonb, integer)
  from public, anon, authenticated;
grant execute on function public.clusterjobs_mcp_empresas_oauth_store(text, text, text, jsonb, integer)
  to service_role;

commit;
