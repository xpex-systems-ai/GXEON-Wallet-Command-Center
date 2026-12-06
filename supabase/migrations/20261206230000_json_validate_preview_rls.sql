-- Defense in depth for the isolated JSON Validate Preview database.
-- No client-facing policies are created: all data access stays server-side via service_role RPC.
alter table json_validate.payment_intents enable row level security;
alter table json_validate.settlements enable row level security;
alter table json_validate.jobs enable row level security;
alter table json_validate.execution_results enable row level security;
alter table json_validate.receipts enable row level security;
alter table json_validate.machine_revenue enable row level security;
alter table json_validate.machine_customers enable row level security;
alter table json_validate.outbox_events enable row level security;
alter table json_validate.security_events enable row level security;

revoke all on all tables in schema json_validate from public, anon, authenticated;
grant usage on schema json_validate to service_role;
grant select, insert, update, delete on all tables in schema json_validate to service_role;
grant usage, select on all sequences in schema json_validate to service_role;
