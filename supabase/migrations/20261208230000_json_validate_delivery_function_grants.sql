-- The public delivery RPCs run with the caller's privileges.
grant execute on function
  json_validate.reserve_payment_intent(text, text, text, jsonb),
  json_validate.bind_verified_transaction(text, text),
  json_validate.claim_settlement(text, text, jsonb),
  json_validate.commit_delivery(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)
to service_role;
