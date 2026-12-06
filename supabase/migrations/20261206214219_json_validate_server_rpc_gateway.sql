grant usage on schema json_validate to service_role;
grant select,insert,update,delete on all tables in schema json_validate to service_role;
grant usage,select on all sequences in schema json_validate to service_role;

create or replace function public.json_validate_reserve_payment_intent(p_id text,p_request_hash text,p_first_block text,p_payload jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path=pg_catalog,public,json_validate as $$ select json_validate.reserve_payment_intent(p_id,p_request_hash,p_first_block,p_payload) $$;
create or replace function public.json_validate_bind_verified_transaction(p_id text,p_tx_hash text)
returns jsonb language sql security invoker set search_path=pg_catalog,public,json_validate as $$ select json_validate.bind_verified_transaction(p_id,p_tx_hash) $$;
create or replace function public.json_validate_claim_settlement(p_tx_hash text,p_settlement_id text,p_record jsonb)
returns jsonb language sql security invoker set search_path=pg_catalog,public,json_validate as $$ select json_validate.claim_settlement(p_tx_hash,p_settlement_id,p_record) $$;
create or replace function public.json_validate_commit_delivery(p_settlement jsonb,p_receipt jsonb,p_revenue jsonb,p_job jsonb,p_result jsonb,p_outbox jsonb)
returns boolean language sql security invoker set search_path=pg_catalog,public,json_validate as $$ select json_validate.commit_delivery(p_settlement,p_receipt,p_revenue,p_job,p_result,p_outbox) $$;
create or replace function public.json_validate_recover_pending_outbox(p_limit integer default 50)
returns setof json_validate.outbox_events language sql security invoker set search_path=pg_catalog,public,json_validate as $$ select * from json_validate.recover_pending_outbox(p_limit) $$;
create or replace function public.json_validate_record_security_event(p_type text,p_reference text default null,p_metadata jsonb default '{}'::jsonb)
returns void language sql security invoker set search_path=pg_catalog,public,json_validate as $$ select json_validate.record_security_event(p_type,p_reference,p_metadata) $$;

revoke all on function public.json_validate_reserve_payment_intent(text,text,text,jsonb) from public,anon,authenticated;
revoke all on function public.json_validate_bind_verified_transaction(text,text) from public,anon,authenticated;
revoke all on function public.json_validate_claim_settlement(text,text,jsonb) from public,anon,authenticated;
revoke all on function public.json_validate_commit_delivery(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.json_validate_recover_pending_outbox(integer) from public,anon,authenticated;
revoke all on function public.json_validate_record_security_event(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.json_validate_reserve_payment_intent(text,text,text,jsonb) to service_role;
grant execute on function public.json_validate_bind_verified_transaction(text,text) to service_role;
grant execute on function public.json_validate_claim_settlement(text,text,jsonb) to service_role;
grant execute on function public.json_validate_commit_delivery(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) to service_role;
grant execute on function public.json_validate_recover_pending_outbox(integer) to service_role;
grant execute on function public.json_validate_record_security_event(text,text,jsonb) to service_role;
