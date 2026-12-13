-- Explicit least-privilege execution for server-side SECURITY INVOKER wrappers.
-- The private schema remains inaccessible to anonymous/authenticated clients.
revoke all on all functions in schema json_validate from public, anon, authenticated;
grant execute on function json_validate.reserve_payment_intent(text,text,text,jsonb) to service_role;
grant execute on function json_validate.bind_verified_transaction(text,text) to service_role;
grant execute on function json_validate.claim_settlement(text,text,jsonb) to service_role;
grant execute on function json_validate.commit_delivery(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) to service_role;
grant execute on function json_validate.recover_pending_deliveries(integer) to service_role;
grant execute on function json_validate.recover_pending_outbox(integer) to service_role;
grant execute on function json_validate.record_security_event(text,text,jsonb) to service_role;
