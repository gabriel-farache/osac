-- Copyright (c) 2026 Red Hat Inc.
--
-- Licensed under the Apache License, Version 2.0 (the "License");
-- you may not use this file except in compliance with the License.
-- You may obtain a copy of the License at
--
--   http://www.apache.org/licenses/LICENSE-2.0
--
-- Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an
-- "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the
-- specific language governing permissions and limitations under the License.

begin;

-- Admit the provider account number observed by discovery: display-only text of at most 256 characters, the
-- same limit as the API field. The rest of the payload contract is unchanged from migration 160.
create or replace function validate_billing_account_data() returns trigger as $$
declare
  s jsonb := new.data->'status';
  field text;
  state text;
  observed_at timestamptz;
  base_currency text;
begin
  if jsonb_typeof(new.data) is distinct from 'object' or new.data - 'spec' - 'status' <> '{}'::jsonb
    or (new.data ? 'spec' and new.data->'spec' <> '{}'::jsonb)
    or jsonb_typeof(s) is distinct from 'object'
    or s - array['provider_key', 'provider_account_reference', 'display_name', 'base_currency', 'state',
      'state_observation_timestamp', 'external_billing_account_id', 'provider_external_id',
      'account_number'] <> '{}'::jsonb
  then
    raise exception 'invalid billing account payload' using errcode = '23514';
  end if;

  foreach field in array array['provider_key', 'provider_account_reference', 'display_name', 'base_currency',
    'state', 'state_observation_timestamp', 'external_billing_account_id', 'provider_external_id',
    'account_number'] loop
    if s ? field and jsonb_typeof(s->field) is distinct from 'string' then
      raise exception 'invalid billing account field type' using errcode = '23514';
    end if;
  end loop;

  base_currency := coalesce(s->>'base_currency', '');
  state := case coalesce(s->>'state', 'BILLING_ACCOUNT_STATE_UNSPECIFIED')
    when 'BILLING_ACCOUNT_STATE_UNSPECIFIED' then 'UNSPECIFIED'
    when 'BILLING_ACCOUNT_STATE_ACTIVE' then 'ACTIVE'
    when 'BILLING_ACCOUNT_STATE_INACTIVE' then 'INACTIVE'
    when 'BILLING_ACCOUNT_STATE_UNKNOWN' then 'UNKNOWN' end;
  observed_at := project_billing_timestamp(s->>'state_observation_timestamp', false);

  if coalesce(s->>'provider_key', '') = '' or coalesce(s->>'provider_account_reference', '') = ''
    or state is null or observed_at is null
    or (base_currency <> '' and base_currency !~ '^[A-Z]{3}$')
    or char_length(coalesce(s->>'account_number', '')) > 256
  then
    raise exception 'invalid billing account status' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' and new.creator <> 'system' then
    raise exception 'inconsistent billing account insert' using errcode = '23514';
  end if;

  return new;
end;
$$ language plpgsql;

commit;
