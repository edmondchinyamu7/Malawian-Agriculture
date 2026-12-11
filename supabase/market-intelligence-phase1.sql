-- Ulimi wa Malawi | Phase 1 Market Intelligence Migration (Hardened Final Candidate)
--
-- Scope:
--   1. Non-destructive indexing and INSERT/UPDATE validation trigger on public.market_price_reports.
--   2. Farmer commodity watchlists (public.farmer_market_watchlists).
--   3. User-configurable farmer price alerts (public.farmer_price_alerts) -- rule storage,
--      server-controlled trigger metadata, cross-table verified-report validation, and
--      optional in-app acknowledgement state (no background/email/SMS/push delivery).
--
-- Safety, Compatibility & Rollback Design:
--   - Does NOT delete, overwrite, or auto-correct any existing market_price_reports rows.
--   - Does NOT alter existing permissions or RLS policies on pre-existing tables.
--   - Uses explicit IF TG_OP = 'INSERT' / ELSIF TG_OP = 'UPDATE' branches so OLD is never
--     referenced during INSERT.
--   - Inspects pg_catalog (exact core vs legitimate additional vs unexpected column sets,
--     types, nullability, defaults, PK column mappings, mandatory vs optional FK column/target/
--     ON DELETE mappings, normalized full CHECK constraint definitions, index validity/readiness/
--     liveness/keys/sort/nulls/opclass/collation/include/predicate, full trigger & function
--     definitions + proconfig, RLS, and ACL privileges) before creating or reusing any object;
--     aborts cleanly on any mismatch.
--   - Enforces server-only control over last_triggered_report_id & last_triggered_at on
--     public.farmer_price_alerts and validates any trigger link against verified report fields.
--   - Inspects the actual function body of any existing BEFORE UPDATE trigger on
--     public.market_price_reports to confirm it unconditionally sets NEW.updated_at before skipping.
--   - Tags ONLY objects created by this migration with PostgreSQL COMMENTs
--     ('created_by:supabase/market-intelligence-phase1.sql'); reused/pre-existing objects are
--     never tagged and are never dropped on rollback.
--
-- IMPORTANT:
--   Run the Pre-Flight Inspection Queries in the Supabase SQL Editor BEFORE executing this file.

begin;

-- ============================================================================
-- 0. Strict existing base-table compatibility, ownership, constraint & ACL checks
-- ============================================================================
do $$
declare
  v_mpr_oid oid := to_regclass('public.market_price_reports');
  v_aa_oid oid := to_regclass('public.admin_access');
  v_owner text;
  v_relkind char;
  v_rls boolean;
  v_total_cols integer;
  v_matched_cols integer;
  v_pk_ok boolean;
  v_fk_ok boolean;
  v_bad_acl text;
  v_bad_col_acl text;
  v_bad_fk text;
begin
  if v_mpr_oid is null or v_aa_oid is null then
    raise exception 'Required base table(s) missing (market_price_reports=%, admin_access=%). Aborting.',
      v_mpr_oid, v_aa_oid;
  end if;

  -- --------------------------------------------------------------------------
  -- 0a. Verify public.admin_access (exact columns, types, nullability, defaults, PK, FK, RLS, ACLs)
  -- --------------------------------------------------------------------------
  select c.relkind, pg_get_userbyid(c.relowner), c.relrowsecurity
  into v_relkind, v_owner, v_rls
  from pg_class c
  where c.oid = v_aa_oid;

  if v_relkind <> 'r' or v_owner not in (current_user, 'postgres', 'supabase_admin') or not v_rls then
    raise exception 'public.admin_access failed table/owner/RLS check (relkind=%, owner=%, rls=%). Aborting.',
      v_relkind, v_owner, v_rls;
  end if;

  select count(*) into v_total_cols
  from pg_attribute a
  where a.attrelid = v_aa_oid and a.attnum > 0 and not a.attisdropped;

  select count(*) into v_matched_cols
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attrelid = v_aa_oid
    and a.attnum > 0
    and not a.attisdropped
    and coalesce(a.attgenerated, '') = ''
    and coalesce(a.attidentity, '') = ''
    and (
      (a.attname = 'user_id'
       and format_type(a.atttypid, a.atttypmod) = 'uuid'
       and a.attnotnull
       and d.adbin is null)
      or
      (a.attname = 'created_at'
       and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone'
       and a.attnotnull
       and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') = 'now()')
    );

  if v_total_cols <> 2 or v_matched_cols <> 2 then
    raise exception 'public.admin_access column set/types/nullability/defaults mismatch (total=%, matched=%). Aborting.',
      v_total_cols, v_matched_cols;
  end if;

  select (
    (select count(*) from pg_constraint where conrelid = v_aa_oid and contype = 'p') = 1
    and exists (
      select 1
      from pg_constraint con
      join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
      where con.conrelid = v_aa_oid
        and con.contype = 'p'
        and con.convalidated
        and array_length(con.conkey, 1) = 1
        and a.attname = 'user_id'
    )
  ) into v_pk_ok;

  if not v_pk_ok then
    raise exception 'public.admin_access primary key is not a validated PK on (user_id). Aborting.';
  end if;

  select (
    (select count(*) from pg_constraint where conrelid = v_aa_oid and contype = 'f') = 1
    and exists (
      select 1
      from pg_constraint con
      join pg_attribute a_src on a_src.attrelid = con.conrelid and a_src.attnum = con.conkey[1]
      join pg_attribute a_ref on a_ref.attrelid = con.confrelid and a_ref.attnum = con.confkey[1]
      where con.conrelid = v_aa_oid
        and con.contype = 'f'
        and con.convalidated
        and not con.condeferrable
        and array_length(con.conkey, 1) = 1
        and array_length(con.confkey, 1) = 1
        and a_src.attname = 'user_id'
        and con.confrelid = 'auth.users'::regclass
        and a_ref.attname = 'id'
        and con.confdeltype = 'c'
    )
  ) into v_fk_ok;

  if not v_fk_ok then
    raise exception 'public.admin_access foreign key (user_id -> auth.users(id) ON DELETE CASCADE) mismatch. Aborting.';
  end if;

  -- Effective ACL check on public.admin_access: no PUBLIC grant, no write grants to anon/authenticated/unexpected roles
  select string_agg(role_name || ':' || acl.privilege_type, ', ')
  into v_bad_acl
  from pg_class c
  cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
  cross join lateral (
    select case when acl.grantee = 0 then 'PUBLIC' else pg_get_userbyid(acl.grantee) end as role_name
  ) r
  where c.oid = v_aa_oid
    and (
      r.role_name = 'PUBLIC'
      or r.role_name not in (v_owner, 'postgres', 'supabase_admin', 'service_role', 'anon', 'authenticated')
      or (r.role_name in ('anon', 'authenticated') and acl.privilege_type <> 'SELECT')
    );

  if v_bad_acl is not null then
    raise exception 'public.admin_access has unsafe or unexpected table privileges (%). Aborting without altering permissions.', v_bad_acl;
  end if;

  select string_agg(grantee || ':' || column_name || ':' || privilege_type, ', ')
  into v_bad_col_acl
  from information_schema.column_privileges
  where table_schema = 'public'
    and table_name = 'admin_access'
    and (
      grantee in ('PUBLIC')
      or grantee not in (v_owner, 'postgres', 'supabase_admin', 'service_role', 'anon', 'authenticated')
      or (grantee in ('anon', 'authenticated') and privilege_type <> 'SELECT')
    );

  if v_bad_col_acl is not null then
    raise exception 'public.admin_access has unexpected column privileges (%). Aborting.', v_bad_col_acl;
  end if;

  -- --------------------------------------------------------------------------
  -- 0b. Verify public.market_price_reports:
  --     - Required core columns (19): exact type, nullability & default
  --     - Legitimate additional app columns (up to 6: category, region, price_avg,
  --       reporter_name, source_url, notes) + Phase-1 columns (quality_grade, updated_at):
  --       exact type, nullability & default when present
  --     - Unexpected columns: abort if any unknown column exists
  --     - Primary key (id) & mandatory FKs (reporter_user_id, verified_by -> auth.users(id) ON DELETE SET NULL)
  --     - RLS & ACLs
  -- --------------------------------------------------------------------------
  declare
    v_bad_additional text;
    v_unexpected_cols text;
    v_fk_total integer;
    v_fk_matched integer;
  begin
    select c.relkind, pg_get_userbyid(c.relowner), c.relrowsecurity
    into v_relkind, v_owner, v_rls
    from pg_class c
    where c.oid = v_mpr_oid;

    if v_relkind <> 'r' or v_owner not in (current_user, 'postgres', 'supabase_admin') or not v_rls then
      raise exception 'public.market_price_reports failed table/owner/RLS check (relkind=%, owner=%, rls=%). Aborting.',
        v_relkind, v_owner, v_rls;
    end if;

    -- 1. Verify all 19 required core columns (type, nullability, default, non-generated, non-identity)
    select count(*) into v_matched_cols
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attrelid = v_mpr_oid
      and a.attnum > 0
      and not a.attisdropped
      and coalesce(a.attgenerated, '') = ''
      and coalesce(a.attidentity, '') = ''
      and (
        (a.attname = 'id'
         and format_type(a.atttypid, a.atttypmod) = 'uuid'
         and a.attnotnull
         and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') ~ '^(extensions\.|pg_catalog\.)?(gen_random_uuid|uuid_generate_v4)\(\)$')
        or (a.attname = 'crop_name'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and a.attnotnull
         and d.adbin is null)
        or (a.attname = 'crop_key'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and not a.attnotnull
         and d.adbin is null)
        or (a.attname = 'market_name'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and a.attnotnull
         and d.adbin is null)
        or (a.attname = 'district'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and a.attnotnull
         and d.adbin is null)
        or (a.attname = 'unit'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and a.attnotnull
         and (d.adbin is null or replace(lower(pg_get_expr(d.adbin, d.adrelid)), ' ', '') = '''1kg''::text'))
        or (a.attname = 'price_min'
         and format_type(a.atttypid, a.atttypmod) ~ '^(numeric(\(\d+,\d+\))?|integer|bigint|double precision)$'
         and a.attnotnull
         and d.adbin is null)
        or (a.attname = 'price_max'
         and format_type(a.atttypid, a.atttypmod) ~ '^(numeric(\(\d+,\d+\))?|integer|bigint|double precision)$'
         and a.attnotnull
         and d.adbin is null)
        or (a.attname = 'currency'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and a.attnotnull
         and (d.adbin is null or replace(lower(pg_get_expr(d.adbin, d.adrelid)), ' ', '') = '''mwk''::text'))
        or (a.attname = 'date_observed'
         and format_type(a.atttypid, a.atttypmod) = 'date'
         and a.attnotnull
         and (d.adbin is null or replace(lower(pg_get_expr(d.adbin, d.adrelid)), ' ', '') in (
           'current_date', 'now()::date', 'pg_catalog.now()::date', '(''now''::text)::date',
           '(now()attimezone''utc'')::date', '(now()attimezone''africa/blantyre'')::date'
         )))
        or (a.attname = 'status'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and a.attnotnull
         and (d.adbin is null or replace(lower(pg_get_expr(d.adbin, d.adrelid)), ' ', '') in (
           '''pending''::text', '''verified''::text'
         )))
        or (a.attname = 'source_type'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and a.attnotnull
         and (d.adbin is null or replace(lower(pg_get_expr(d.adbin, d.adrelid)), ' ', '') in (
           '''verified_source''::text', '''admin''::text', '''official''::text'
         )))
        or (a.attname = 'source_name'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and d.adbin is null)
        or (a.attname = 'source_reference'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and not a.attnotnull
         and d.adbin is null)
        or (a.attname = 'price_basis'
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and not a.attnotnull
         and d.adbin is null)
        or (a.attname = 'reporter_user_id'
         and format_type(a.atttypid, a.atttypmod) = 'uuid'
         and not a.attnotnull
         and d.adbin is null)
        or (a.attname = 'verified_by'
         and format_type(a.atttypid, a.atttypmod) = 'uuid'
         and not a.attnotnull
         and d.adbin is null)
        or (a.attname = 'verified_at'
         and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone'
         and not a.attnotnull
         and d.adbin is null)
        or (a.attname = 'created_at'
         and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone'
         and a.attnotnull
         and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') in ('now()', 'pg_catalog.now()', 'timezone(''utc''::text,now())'))
      );

    if v_matched_cols <> 19 then
      raise exception 'public.market_price_reports failed required core column/type/nullability/default check (matched %/19). Run Pre-Flight Query 1 first. Aborting.',
        v_matched_cols;
    end if;

    -- 2. Verify any present legitimate additional app columns (type, nullability, default)
    select string_agg(
      a.attname || '(type=' || format_type(a.atttypid, a.atttypmod)
      || ', notnull=' || a.attnotnull::text
      || ', gen=' || coalesce(a.attgenerated, '')
      || ', def=' || coalesce(pg_get_expr(d.adbin, d.adrelid), 'NULL') || ')',
      ', '
    )
    into v_bad_additional
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attrelid = v_mpr_oid
      and a.attnum > 0
      and not a.attisdropped
      and a.attname in ('category', 'region', 'price_avg', 'reporter_name', 'source_url', 'notes')
      and not (
        (a.attname = 'category'
         and coalesce(a.attgenerated, '') = ''
         and coalesce(a.attidentity, '') = ''
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and (d.adbin is null or replace(lower(pg_get_expr(d.adbin, d.adrelid)), ' ', '') in ('''other''::text', '''cereals''::text')))
        or (a.attname = 'region'
         and coalesce(a.attgenerated, '') = ''
         and coalesce(a.attidentity, '') = ''
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and d.adbin is null)
        or (a.attname = 'price_avg'
         and coalesce(a.attidentity, '') = ''
         and format_type(a.atttypid, a.atttypmod) ~ '^(numeric(\(\d+,\d+\))?|integer|bigint|double precision)$'
         and ((coalesce(a.attgenerated, '') = '' and not a.attnotnull and d.adbin is null) or a.attgenerated = 's'))
        or (a.attname = 'reporter_name'
         and coalesce(a.attgenerated, '') = ''
         and coalesce(a.attidentity, '') = ''
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and not a.attnotnull
         and d.adbin is null)
        or (a.attname = 'source_url'
         and coalesce(a.attgenerated, '') = ''
         and coalesce(a.attidentity, '') = ''
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and not a.attnotnull
         and d.adbin is null)
        or (a.attname = 'notes'
         and coalesce(a.attgenerated, '') = ''
         and coalesce(a.attidentity, '') = ''
         and format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying(\(\d+\))?)$'
         and not a.attnotnull
         and d.adbin is null)
      );

    if v_bad_additional is not null then
      raise exception 'public.market_price_reports has incompatible additional app column(s): %. Aborting.', v_bad_additional;
    end if;

    -- 3. Reject any unexpected columns outside (19 core + 6 legitimate app + 2 Phase-1 columns)
    select string_agg(a.attname || ' (' || format_type(a.atttypid, a.atttypmod) || ')', ', ')
    into v_unexpected_cols
    from pg_attribute a
    where a.attrelid = v_mpr_oid
      and a.attnum > 0
      and not a.attisdropped
      and a.attname not in (
        'id', 'crop_name', 'crop_key', 'market_name', 'district', 'unit',
        'price_min', 'price_max', 'currency', 'date_observed', 'status',
        'source_type', 'source_name', 'source_reference', 'price_basis',
        'reporter_user_id', 'verified_by', 'verified_at', 'created_at',
        'category', 'region', 'price_avg', 'reporter_name', 'source_url', 'notes',
        'quality_grade', 'updated_at'
      );

    if v_unexpected_cols is not null then
      raise exception 'public.market_price_reports contains unexpected column(s) outside verified schema assumptions: %. Inspect Pre-Flight Query 1 and review before proceeding. Aborting.',
        v_unexpected_cols;
    end if;

    select (
      (select count(*) from pg_constraint where conrelid = v_mpr_oid and contype = 'p') = 1
      and exists (
        select 1
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
        where con.conrelid = v_mpr_oid
          and con.contype = 'p'
          and con.convalidated
          and array_length(con.conkey, 1) = 1
          and a.attname = 'id'
      )
    ) into v_pk_ok;

    if not v_pk_ok then
      raise exception 'public.market_price_reports primary key is not a validated PK on (id). Aborting.';
    end if;

    -- Mandatory user attribution/moderation FKs (both ON DELETE SET NULL so deleting accounts never wipes price history)
    select count(*) into v_fk_total
    from pg_constraint con
    where con.conrelid = v_mpr_oid and con.contype = 'f';

    select count(*) into v_fk_matched
    from pg_constraint con
    join pg_attribute a_src on a_src.attrelid = con.conrelid and a_src.attnum = con.conkey[1]
    join pg_attribute a_ref on a_ref.attrelid = con.confrelid and a_ref.attnum = con.confkey[1]
    where con.conrelid = v_mpr_oid
      and con.contype = 'f'
      and con.convalidated
      and not con.condeferrable
      and array_length(con.conkey, 1) = 1
      and array_length(con.confkey, 1) = 1
      and con.confrelid = 'auth.users'::regclass
      and a_ref.attname = 'id'
      and con.confdeltype = 'n'
      and a_src.attname in ('reporter_user_id', 'verified_by');

    if v_fk_total <> 2 or v_fk_matched <> 2 then
      select string_agg(con.conname || ' (' || coalesce(a_src.attname, '?') || '->' || con.confrelid::regclass::text || ', del=' || con.confdeltype || ', valid=' || con.convalidated || ')', ', ')
      into v_bad_fk
      from pg_constraint con
      left join pg_attribute a_src on a_src.attrelid = con.conrelid and a_src.attnum = con.conkey[1]
      where con.conrelid = v_mpr_oid and con.contype = 'f';

      raise exception 'public.market_price_reports FK check failed (expected 2 mandatory validated ON DELETE SET NULL FKs on reporter_user_id & verified_by -> auth.users(id); found total=%, matched=%, details=%). Aborting.',
        v_fk_total, v_fk_matched, v_bad_fk;
    end if;
  end;

  -- Effective ACL check on public.market_price_reports: no PUBLIC grant, no write grants to anon, no unexpected roles or DDL grants
  select string_agg(role_name || ':' || acl.privilege_type, ', ')
  into v_bad_acl
  from pg_class c
  cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
  cross join lateral (
    select case when acl.grantee = 0 then 'PUBLIC' else pg_get_userbyid(acl.grantee) end as role_name
  ) r
  where c.oid = v_mpr_oid
    and (
      r.role_name = 'PUBLIC'
      or r.role_name not in (v_owner, 'postgres', 'supabase_admin', 'service_role', 'anon', 'authenticated')
      or (r.role_name = 'anon' and acl.privilege_type <> 'SELECT')
      or (r.role_name = 'authenticated' and acl.privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
    );

  if v_bad_acl is not null then
    raise exception 'public.market_price_reports has unsafe or unexpected table privileges (%). Aborting without altering permissions.', v_bad_acl;
  end if;

  select string_agg(grantee || ':' || column_name || ':' || privilege_type, ', ')
  into v_bad_col_acl
  from information_schema.column_privileges
  where table_schema = 'public'
    and table_name = 'market_price_reports'
    and (
      grantee in ('PUBLIC')
      or grantee not in (v_owner, 'postgres', 'supabase_admin', 'service_role', 'anon', 'authenticated')
      or (grantee = 'anon' and privilege_type <> 'SELECT')
      or (grantee = 'authenticated' and privilege_type not in ('SELECT', 'INSERT', 'UPDATE'))
    );

  if v_bad_col_acl is not null then
    raise exception 'public.market_price_reports has unexpected column privileges (%). Aborting.', v_bad_col_acl;
  end if;
end
$$;

-- ============================================================================
-- 1. Guarded helper functions (verify owner, proconfig search_path, & body)
-- ============================================================================
do $$
declare
  v_fn_oid oid;
  v_fn_owner text;
  v_fn_src text;
  v_fn_secdef boolean;
  v_fn_ret regtype;
  v_has_empty_search_path boolean;
  v_expected_src text := $fn$
begin
  new.updated_at = now();
  return new;
end;
$fn$;
begin
  select p.oid,
         pg_get_userbyid(p.proowner),
         btrim(p.prosrc),
         p.prosecdef,
         p.prorettype,
         exists (
           select 1
           from pg_options_to_table(coalesce(p.proconfig, '{}'::text[])) opt
           where opt.option_name = 'search_path'
             and opt.option_value in ('', '""')
         )
  into v_fn_oid, v_fn_owner, v_fn_src, v_fn_secdef, v_fn_ret, v_has_empty_search_path
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname = 'market_intelligence_set_updated_at'
    and pg_get_function_identity_arguments(p.oid) = '';

  if v_fn_oid is not null then
    if v_fn_owner in (current_user, 'postgres', 'supabase_admin')
       and v_fn_ret = 'trigger'::regtype
       and not v_fn_secdef
       and v_has_empty_search_path
       and v_fn_src = btrim(v_expected_src) then
      raise notice 'Function public.market_intelligence_set_updated_at() (owner: %) already matches expected definition & search_path; reusing existing object.', v_fn_owner;
    else
      raise exception 'Function public.market_intelligence_set_updated_at() already exists (owner: %) with a different configuration or body. Aborting without replacing.', v_fn_owner;
    end if;
  else
    execute $ddl$
      create function public.market_intelligence_set_updated_at()
      returns trigger
      language plpgsql
      set search_path = ''
      as $body$
begin
  new.updated_at = now();
  return new;
end;
$body$;
    $ddl$;
    execute $cmt$comment on function public.market_intelligence_set_updated_at() is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  end if;
end
$$;

do $$
declare
  v_fn_oid oid;
  v_fn_owner text;
  v_fn_src text;
  v_fn_secdef boolean;
  v_fn_ret regtype;
  v_has_empty_search_path boolean;
  v_expected_src text := $fn$
declare
  v_max_date date;
  v_promoting_to_verified boolean;
begin
  v_max_date := ((now() at time zone 'Africa/Blantyre')::date + 1);

  if tg_op = 'INSERT' then
    -- Explicit INSERT branch: OLD is never referenced.
    if new.status is null or new.status not in ('pending', 'verified', 'rejected') then
      raise exception 'status (%) must be one of pending, verified, rejected.', new.status
        using errcode = '23514', constraint = 'market_price_reports_mi_status_check';
    end if;

    if new.price_min is null or new.price_max is null or new.price_min <= 0 or new.price_max < new.price_min then
      raise exception 'price_min (%) and price_max (%) must be non-null, positive, and satisfy price_max >= price_min.',
        new.price_min, new.price_max
        using errcode = '23514', constraint = 'market_price_reports_mi_price_range_check';
    end if;

    if new.currency is null or char_length(btrim(new.currency)) not between 3 and 8 then
      raise exception 'currency (%) must be non-null and 3 to 8 characters.', new.currency
        using errcode = '23514', constraint = 'market_price_reports_mi_currency_check';
    end if;

    if new.date_observed is null or new.date_observed < date '2000-01-01' or new.date_observed > v_max_date then
      raise exception 'date_observed (%) must be non-null and between 2000-01-01 and % (Malawi date + 1 day tolerance).',
        new.date_observed, v_max_date
        using errcode = '23514', constraint = 'market_price_reports_mi_date_observed_check';
    end if;

    if new.crop_name is null or char_length(btrim(new.crop_name)) not between 2 and 120 then
      raise exception 'crop_name (%) must be non-null and 2 to 120 characters.', new.crop_name
        using errcode = '23514', constraint = 'market_price_reports_mi_crop_name_check';
    end if;

    if new.market_name is null or char_length(btrim(new.market_name)) not between 2 and 120 then
      raise exception 'market_name (%) must be non-null and 2 to 120 characters.', new.market_name
        using errcode = '23514', constraint = 'market_price_reports_mi_market_name_check';
    end if;

    if new.district is null or char_length(btrim(new.district)) not between 2 and 80 then
      raise exception 'district (%) must be non-null and 2 to 80 characters.', new.district
        using errcode = '23514', constraint = 'market_price_reports_mi_district_check';
    end if;

    if new.unit is null or char_length(btrim(new.unit)) not between 1 and 40 then
      raise exception 'unit (%) must be non-null and 1 to 40 characters.', new.unit
        using errcode = '23514', constraint = 'market_price_reports_mi_unit_check';
    end if;

  elsif tg_op = 'UPDATE' then
    v_promoting_to_verified := (new.status = 'verified' and old.status is distinct from 'verified');

    -- Status check whenever status changes or a record is promoted to verified
    if v_promoting_to_verified or (new.status is distinct from old.status) then
      if new.status is null or new.status not in ('pending', 'verified', 'rejected') then
        raise exception 'status (%) must be one of pending, verified, rejected.', new.status
          using errcode = '23514', constraint = 'market_price_reports_mi_status_check';
      end if;
    end if;

    -- Content checks run when promoting to verified OR when the column is modified.
    -- Rejecting or editing notes on an invalid legacy row remains unblocked without
    -- modifying or overwriting existing values.
    if v_promoting_to_verified or (new.price_min is distinct from old.price_min) or (new.price_max is distinct from old.price_max) then
      if new.price_min is null or new.price_max is null or new.price_min <= 0 or new.price_max < new.price_min then
        raise exception 'price_min (%) and price_max (%) must be non-null, positive, and satisfy price_max >= price_min.',
          new.price_min, new.price_max
          using errcode = '23514', constraint = 'market_price_reports_mi_price_range_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.currency is distinct from old.currency) then
      if new.currency is null or char_length(btrim(new.currency)) not between 3 and 8 then
        raise exception 'currency (%) must be non-null and 3 to 8 characters.', new.currency
          using errcode = '23514', constraint = 'market_price_reports_mi_currency_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.date_observed is distinct from old.date_observed) then
      if new.date_observed is null or new.date_observed < date '2000-01-01' or new.date_observed > v_max_date then
        raise exception 'date_observed (%) must be non-null and between 2000-01-01 and % (Malawi date + 1 day tolerance).',
          new.date_observed, v_max_date
          using errcode = '23514', constraint = 'market_price_reports_mi_date_observed_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.crop_name is distinct from old.crop_name) then
      if new.crop_name is null or char_length(btrim(new.crop_name)) not between 2 and 120 then
        raise exception 'crop_name (%) must be non-null and 2 to 120 characters.', new.crop_name
          using errcode = '23514', constraint = 'market_price_reports_mi_crop_name_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.market_name is distinct from old.market_name) then
      if new.market_name is null or char_length(btrim(new.market_name)) not between 2 and 120 then
        raise exception 'market_name (%) must be non-null and 2 to 120 characters.', new.market_name
          using errcode = '23514', constraint = 'market_price_reports_mi_market_name_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.district is distinct from old.district) then
      if new.district is null or char_length(btrim(new.district)) not between 2 and 80 then
        raise exception 'district (%) must be non-null and 2 to 80 characters.', new.district
          using errcode = '23514', constraint = 'market_price_reports_mi_district_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.unit is distinct from old.unit) then
      if new.unit is null or char_length(btrim(new.unit)) not between 1 and 40 then
        raise exception 'unit (%) must be non-null and 1 to 40 characters.', new.unit
          using errcode = '23514', constraint = 'market_price_reports_mi_unit_check';
      end if;
    end if;
  end if;

  return new;
end;
$fn$;
begin
  select p.oid,
         pg_get_userbyid(p.proowner),
         btrim(p.prosrc),
         p.prosecdef,
         p.prorettype,
         exists (
           select 1
           from pg_options_to_table(coalesce(p.proconfig, '{}'::text[])) opt
           where opt.option_name = 'search_path'
             and opt.option_value in ('', '""')
         )
  into v_fn_oid, v_fn_owner, v_fn_src, v_fn_secdef, v_fn_ret, v_has_empty_search_path
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname = 'market_intelligence_validate_mpr_row'
    and pg_get_function_identity_arguments(p.oid) = '';

  if v_fn_oid is not null then
    if v_fn_owner in (current_user, 'postgres', 'supabase_admin')
       and v_fn_ret = 'trigger'::regtype
       and not v_fn_secdef
       and v_has_empty_search_path
       and v_fn_src = btrim(v_expected_src) then
      raise notice 'Function public.market_intelligence_validate_mpr_row() (owner: %) already matches expected definition & search_path; reusing existing object.', v_fn_owner;
    else
      raise exception 'Function public.market_intelligence_validate_mpr_row() already exists (owner: %) with a different configuration or body. Aborting without replacing.', v_fn_owner;
    end if;
  else
    execute $ddl$
      create function public.market_intelligence_validate_mpr_row()
      returns trigger
      language plpgsql
      set search_path = ''
      as $body$
declare
  v_max_date date;
  v_promoting_to_verified boolean;
begin
  v_max_date := ((now() at time zone 'Africa/Blantyre')::date + 1);

  if tg_op = 'INSERT' then
    -- Explicit INSERT branch: OLD is never referenced.
    if new.status is null or new.status not in ('pending', 'verified', 'rejected') then
      raise exception 'status (%) must be one of pending, verified, rejected.', new.status
        using errcode = '23514', constraint = 'market_price_reports_mi_status_check';
    end if;

    if new.price_min is null or new.price_max is null or new.price_min <= 0 or new.price_max < new.price_min then
      raise exception 'price_min (%) and price_max (%) must be non-null, positive, and satisfy price_max >= price_min.',
        new.price_min, new.price_max
        using errcode = '23514', constraint = 'market_price_reports_mi_price_range_check';
    end if;

    if new.currency is null or char_length(btrim(new.currency)) not between 3 and 8 then
      raise exception 'currency (%) must be non-null and 3 to 8 characters.', new.currency
        using errcode = '23514', constraint = 'market_price_reports_mi_currency_check';
    end if;

    if new.date_observed is null or new.date_observed < date '2000-01-01' or new.date_observed > v_max_date then
      raise exception 'date_observed (%) must be non-null and between 2000-01-01 and % (Malawi date + 1 day tolerance).',
        new.date_observed, v_max_date
        using errcode = '23514', constraint = 'market_price_reports_mi_date_observed_check';
    end if;

    if new.crop_name is null or char_length(btrim(new.crop_name)) not between 2 and 120 then
      raise exception 'crop_name (%) must be non-null and 2 to 120 characters.', new.crop_name
        using errcode = '23514', constraint = 'market_price_reports_mi_crop_name_check';
    end if;

    if new.market_name is null or char_length(btrim(new.market_name)) not between 2 and 120 then
      raise exception 'market_name (%) must be non-null and 2 to 120 characters.', new.market_name
        using errcode = '23514', constraint = 'market_price_reports_mi_market_name_check';
    end if;

    if new.district is null or char_length(btrim(new.district)) not between 2 and 80 then
      raise exception 'district (%) must be non-null and 2 to 80 characters.', new.district
        using errcode = '23514', constraint = 'market_price_reports_mi_district_check';
    end if;

    if new.unit is null or char_length(btrim(new.unit)) not between 1 and 40 then
      raise exception 'unit (%) must be non-null and 1 to 40 characters.', new.unit
        using errcode = '23514', constraint = 'market_price_reports_mi_unit_check';
    end if;

  elsif tg_op = 'UPDATE' then
    v_promoting_to_verified := (new.status = 'verified' and old.status is distinct from 'verified');

    -- Status check whenever status changes or a record is promoted to verified
    if v_promoting_to_verified or (new.status is distinct from old.status) then
      if new.status is null or new.status not in ('pending', 'verified', 'rejected') then
        raise exception 'status (%) must be one of pending, verified, rejected.', new.status
          using errcode = '23514', constraint = 'market_price_reports_mi_status_check';
      end if;
    end if;

    -- Content checks run when promoting to verified OR when the column is modified.
    -- Rejecting or editing notes on an invalid legacy row remains unblocked without
    -- modifying or overwriting existing values.
    if v_promoting_to_verified or (new.price_min is distinct from old.price_min) or (new.price_max is distinct from old.price_max) then
      if new.price_min is null or new.price_max is null or new.price_min <= 0 or new.price_max < new.price_min then
        raise exception 'price_min (%) and price_max (%) must be non-null, positive, and satisfy price_max >= price_min.',
          new.price_min, new.price_max
          using errcode = '23514', constraint = 'market_price_reports_mi_price_range_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.currency is distinct from old.currency) then
      if new.currency is null or char_length(btrim(new.currency)) not between 3 and 8 then
        raise exception 'currency (%) must be non-null and 3 to 8 characters.', new.currency
          using errcode = '23514', constraint = 'market_price_reports_mi_currency_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.date_observed is distinct from old.date_observed) then
      if new.date_observed is null or new.date_observed < date '2000-01-01' or new.date_observed > v_max_date then
        raise exception 'date_observed (%) must be non-null and between 2000-01-01 and % (Malawi date + 1 day tolerance).',
          new.date_observed, v_max_date
          using errcode = '23514', constraint = 'market_price_reports_mi_date_observed_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.crop_name is distinct from old.crop_name) then
      if new.crop_name is null or char_length(btrim(new.crop_name)) not between 2 and 120 then
        raise exception 'crop_name (%) must be non-null and 2 to 120 characters.', new.crop_name
          using errcode = '23514', constraint = 'market_price_reports_mi_crop_name_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.market_name is distinct from old.market_name) then
      if new.market_name is null or char_length(btrim(new.market_name)) not between 2 and 120 then
        raise exception 'market_name (%) must be non-null and 2 to 120 characters.', new.market_name
          using errcode = '23514', constraint = 'market_price_reports_mi_market_name_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.district is distinct from old.district) then
      if new.district is null or char_length(btrim(new.district)) not between 2 and 80 then
        raise exception 'district (%) must be non-null and 2 to 80 characters.', new.district
          using errcode = '23514', constraint = 'market_price_reports_mi_district_check';
      end if;
    end if;

    if v_promoting_to_verified or (new.unit is distinct from old.unit) then
      if new.unit is null or char_length(btrim(new.unit)) not between 1 and 40 then
        raise exception 'unit (%) must be non-null and 1 to 40 characters.', new.unit
          using errcode = '23514', constraint = 'market_price_reports_mi_unit_check';
      end if;
    end if;
  end if;

  return new;
end;
$body$;
    $ddl$;
    execute $cmt$comment on function public.market_intelligence_validate_mpr_row() is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  end if;
end
$$;

do $$
declare
  v_fn_oid oid;
  v_fn_owner text;
  v_fn_src text;
  v_fn_secdef boolean;
  v_fn_ret regtype;
  v_has_empty_search_path boolean;
  v_expected_src text := $fn$
declare
  v_is_client_role boolean;
  v_watchlist_owner uuid;
  v_rule_changed boolean;
  v_rep record;
begin
  v_is_client_role := (current_user in ('authenticated', 'anon'));

  if tg_op = 'INSERT' then
    -- Verify watchlist ownership whenever watchlist_id is provided
    if new.watchlist_id is not null then
      select w.user_id into v_watchlist_owner
      from public.farmer_market_watchlists w
      where w.id = new.watchlist_id;

      if not found or v_watchlist_owner is distinct from new.user_id then
        raise exception 'watchlist_id (%) does not belong to alert owner (%).', new.watchlist_id, new.user_id
          using errcode = '42501';
      end if;
    end if;

    -- Trigger and acknowledgement metadata are server-controlled on creation
    if v_is_client_role then
      if new.last_triggered_report_id is not null
         or new.last_triggered_at is not null
         or new.last_acknowledged_at is not null then
        raise exception 'last_triggered_report_id, last_triggered_at, and last_acknowledged_at are server-controlled and must be NULL on client alert creation.'
          using errcode = '42501';
      end if;
    end if;

    v_rule_changed := false;

  elsif tg_op = 'UPDATE' then
    if v_is_client_role and new.user_id is distinct from old.user_id then
      raise exception 'user_id on farmer_price_alerts cannot be modified.'
        using errcode = '42501';
    end if;

    if new.watchlist_id is not null
       and (new.watchlist_id is distinct from old.watchlist_id or new.user_id is distinct from old.user_id) then
      select w.user_id into v_watchlist_owner
      from public.farmer_market_watchlists w
      where w.id = new.watchlist_id;

      if not found or v_watchlist_owner is distinct from new.user_id then
        raise exception 'watchlist_id (%) does not belong to alert owner (%).', new.watchlist_id, new.user_id
          using errcode = '42501';
      end if;
    end if;

    v_rule_changed :=
      lower(btrim(new.crop_key)) is distinct from lower(btrim(old.crop_key))
      or lower(btrim(coalesce(new.district, ''))) is distinct from lower(btrim(coalesce(old.district, '')))
      or lower(btrim(coalesce(new.market_name, ''))) is distinct from lower(btrim(coalesce(old.market_name, '')))
      or lower(btrim(new.unit)) is distinct from lower(btrim(old.unit))
      or new.condition is distinct from old.condition
      or new.target_price_mwk is distinct from old.target_price_mwk
      or upper(btrim(new.currency)) is distinct from upper(btrim(old.currency));

    if v_is_client_role then
      if new.last_triggered_report_id is distinct from old.last_triggered_report_id
         or new.last_triggered_at is distinct from old.last_triggered_at then
        raise exception 'last_triggered_report_id and last_triggered_at are server-controlled and cannot be modified by clients.'
          using errcode = '42501';
      end if;

      -- Editing alert rule criteria clears stale server trigger & acknowledgement metadata
      if v_rule_changed then
        if new.last_acknowledged_at is distinct from old.last_acknowledged_at
           and new.last_acknowledged_at is not null then
          raise exception 'Cannot set last_acknowledged_at while modifying alert matching criteria.'
            using errcode = '23514';
        end if;
        new.last_triggered_report_id := null;
        new.last_triggered_at := null;
        new.last_acknowledged_at := null;
      end if;
    else
      -- Allow FK ON DELETE SET NULL (or privileged clear) to unlink report & clear trigger timestamps cleanly
      if old.last_triggered_report_id is not null
         and new.last_triggered_report_id is null
         and new.last_triggered_at is not distinct from old.last_triggered_at then
        new.last_triggered_at := null;
        new.last_acknowledged_at := null;
      end if;
    end if;
  end if;

  -- Pairing & timestamp sanity for all roles (INSERT and UPDATE)
  if (new.last_triggered_report_id is null) <> (new.last_triggered_at is null) then
    raise exception 'last_triggered_report_id and last_triggered_at must either both be NULL or both be non-NULL.'
      using errcode = '23514';
  end if;

  if new.last_triggered_at is not null and new.last_triggered_at > (now() + interval '5 minutes') then
    raise exception 'last_triggered_at (%) cannot be in the future.', new.last_triggered_at
      using errcode = '23514';
  end if;

  if new.last_acknowledged_at is not null then
    if new.last_triggered_report_id is null or new.last_triggered_at is null then
      raise exception 'last_acknowledged_at cannot be set before the alert has been triggered.'
        using errcode = '23514';
    end if;
    if new.last_acknowledged_at < new.last_triggered_at then
      raise exception 'last_acknowledged_at (%) cannot precede last_triggered_at (%).',
        new.last_acknowledged_at, new.last_triggered_at
        using errcode = '23514';
    end if;
    if new.last_acknowledged_at > (now() + interval '5 minutes') then
      raise exception 'last_acknowledged_at (%) cannot be in the future.', new.last_acknowledged_at
        using errcode = '23514';
    end if;
  end if;

  -- Complete server-side cross-table validation whenever a report is linked or rule criteria change on a triggered alert
  if new.last_triggered_report_id is not null
     and (
       tg_op = 'INSERT'
       or new.last_triggered_report_id is distinct from old.last_triggered_report_id
       or new.last_triggered_at is distinct from old.last_triggered_at
       or v_rule_changed
     ) then
    select r.id,
           r.status,
           r.crop_key,
           r.crop_name,
           r.district,
           r.market_name,
           r.unit,
           r.currency,
           r.price_min,
           r.price_max
    into v_rep
    from public.market_price_reports r
    where r.id = new.last_triggered_report_id;

    if not found then
      raise exception 'Referenced market_price_reports row (%) does not exist.', new.last_triggered_report_id
        using errcode = '23503';
    end if;

    if v_rep.status <> 'verified' then
      raise exception 'last_triggered_report_id (%) must reference a verified market_price_reports row (found status=%).',
        new.last_triggered_report_id, v_rep.status
        using errcode = '23514';
    end if;

    if lower(btrim(coalesce(v_rep.crop_key, v_rep.crop_name))) <> lower(btrim(new.crop_key)) then
      raise exception 'Triggered report crop (%) does not match alert crop_key (%).',
        coalesce(v_rep.crop_key, v_rep.crop_name), new.crop_key
        using errcode = '23514';
    end if;

    if lower(btrim(v_rep.unit)) <> lower(btrim(new.unit)) then
      raise exception 'Triggered report unit (%) does not match alert unit (%).',
        v_rep.unit, new.unit
        using errcode = '23514';
    end if;

    if upper(btrim(v_rep.currency)) <> upper(btrim(new.currency)) then
      raise exception 'Triggered report currency (%) does not match alert currency (%).',
        v_rep.currency, new.currency
        using errcode = '23514';
    end if;

    if new.district is not null and lower(btrim(v_rep.district)) <> lower(btrim(new.district)) then
      raise exception 'Triggered report district (%) does not match alert district (%).',
        v_rep.district, new.district
        using errcode = '23514';
    end if;

    if new.market_name is not null and lower(btrim(v_rep.market_name)) <> lower(btrim(new.market_name)) then
      raise exception 'Triggered report market_name (%) does not match alert market_name (%).',
        v_rep.market_name, new.market_name
        using errcode = '23514';
    end if;

    if v_rep.price_min is null or v_rep.price_max is null or v_rep.price_min <= 0 or v_rep.price_max < v_rep.price_min then
      raise exception 'Triggered report (%) has invalid price range (% - %).',
        new.last_triggered_report_id, v_rep.price_min, v_rep.price_max
        using errcode = '23514';
    end if;

    if (new.condition = 'above_or_equal' and v_rep.price_max < new.target_price_mwk)
       or (new.condition = 'below_or_equal' and v_rep.price_min > new.target_price_mwk) then
      raise exception 'Triggered report price range (% - % MWK) does not satisfy alert condition (% % MWK).',
        v_rep.price_min, v_rep.price_max, new.condition, new.target_price_mwk
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$fn$;
begin
  select p.oid,
         pg_get_userbyid(p.proowner),
         btrim(p.prosrc),
         p.prosecdef,
         p.prorettype,
         exists (
           select 1
           from pg_options_to_table(coalesce(p.proconfig, '{}'::text[])) opt
           where opt.option_name = 'search_path'
             and opt.option_value in ('', '""')
         )
  into v_fn_oid, v_fn_owner, v_fn_src, v_fn_secdef, v_fn_ret, v_has_empty_search_path
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname = 'market_intelligence_validate_alert_row'
    and pg_get_function_identity_arguments(p.oid) = '';

  if v_fn_oid is not null then
    if v_fn_owner in (current_user, 'postgres', 'supabase_admin')
       and v_fn_ret = 'trigger'::regtype
       and not v_fn_secdef
       and v_has_empty_search_path
       and v_fn_src = btrim(v_expected_src) then
      raise notice 'Function public.market_intelligence_validate_alert_row() (owner: %) already matches expected definition & search_path; reusing existing object.', v_fn_owner;
    else
      raise exception 'Function public.market_intelligence_validate_alert_row() already exists (owner: %) with a different configuration or body. Aborting without replacing.', v_fn_owner;
    end if;
  else
    execute $ddl$
      create function public.market_intelligence_validate_alert_row()
      returns trigger
      language plpgsql
      set search_path = ''
      as $body$
declare
  v_is_client_role boolean;
  v_watchlist_owner uuid;
  v_rule_changed boolean;
  v_rep record;
begin
  v_is_client_role := (current_user in ('authenticated', 'anon'));

  if tg_op = 'INSERT' then
    -- Verify watchlist ownership whenever watchlist_id is provided
    if new.watchlist_id is not null then
      select w.user_id into v_watchlist_owner
      from public.farmer_market_watchlists w
      where w.id = new.watchlist_id;

      if not found or v_watchlist_owner is distinct from new.user_id then
        raise exception 'watchlist_id (%) does not belong to alert owner (%).', new.watchlist_id, new.user_id
          using errcode = '42501';
      end if;
    end if;

    -- Trigger and acknowledgement metadata are server-controlled on creation
    if v_is_client_role then
      if new.last_triggered_report_id is not null
         or new.last_triggered_at is not null
         or new.last_acknowledged_at is not null then
        raise exception 'last_triggered_report_id, last_triggered_at, and last_acknowledged_at are server-controlled and must be NULL on client alert creation.'
          using errcode = '42501';
      end if;
    end if;

    v_rule_changed := false;

  elsif tg_op = 'UPDATE' then
    if v_is_client_role and new.user_id is distinct from old.user_id then
      raise exception 'user_id on farmer_price_alerts cannot be modified.'
        using errcode = '42501';
    end if;

    if new.watchlist_id is not null
       and (new.watchlist_id is distinct from old.watchlist_id or new.user_id is distinct from old.user_id) then
      select w.user_id into v_watchlist_owner
      from public.farmer_market_watchlists w
      where w.id = new.watchlist_id;

      if not found or v_watchlist_owner is distinct from new.user_id then
        raise exception 'watchlist_id (%) does not belong to alert owner (%).', new.watchlist_id, new.user_id
          using errcode = '42501';
      end if;
    end if;

    v_rule_changed :=
      lower(btrim(new.crop_key)) is distinct from lower(btrim(old.crop_key))
      or lower(btrim(coalesce(new.district, ''))) is distinct from lower(btrim(coalesce(old.district, '')))
      or lower(btrim(coalesce(new.market_name, ''))) is distinct from lower(btrim(coalesce(old.market_name, '')))
      or lower(btrim(new.unit)) is distinct from lower(btrim(old.unit))
      or new.condition is distinct from old.condition
      or new.target_price_mwk is distinct from old.target_price_mwk
      or upper(btrim(new.currency)) is distinct from upper(btrim(old.currency));

    if v_is_client_role then
      if new.last_triggered_report_id is distinct from old.last_triggered_report_id
         or new.last_triggered_at is distinct from old.last_triggered_at then
        raise exception 'last_triggered_report_id and last_triggered_at are server-controlled and cannot be modified by clients.'
          using errcode = '42501';
      end if;

      -- Editing alert rule criteria clears stale server trigger & acknowledgement metadata
      if v_rule_changed then
        if new.last_acknowledged_at is distinct from old.last_acknowledged_at
           and new.last_acknowledged_at is not null then
          raise exception 'Cannot set last_acknowledged_at while modifying alert matching criteria.'
            using errcode = '23514';
        end if;
        new.last_triggered_report_id := null;
        new.last_triggered_at := null;
        new.last_acknowledged_at := null;
      end if;
    else
      -- Allow FK ON DELETE SET NULL (or privileged clear) to unlink report & clear trigger timestamps cleanly
      if old.last_triggered_report_id is not null
         and new.last_triggered_report_id is null
         and new.last_triggered_at is not distinct from old.last_triggered_at then
        new.last_triggered_at := null;
        new.last_acknowledged_at := null;
      end if;
    end if;
  end if;

  -- Pairing & timestamp sanity for all roles (INSERT and UPDATE)
  if (new.last_triggered_report_id is null) <> (new.last_triggered_at is null) then
    raise exception 'last_triggered_report_id and last_triggered_at must either both be NULL or both be non-NULL.'
      using errcode = '23514';
  end if;

  if new.last_triggered_at is not null and new.last_triggered_at > (now() + interval '5 minutes') then
    raise exception 'last_triggered_at (%) cannot be in the future.', new.last_triggered_at
      using errcode = '23514';
  end if;

  if new.last_acknowledged_at is not null then
    if new.last_triggered_report_id is null or new.last_triggered_at is null then
      raise exception 'last_acknowledged_at cannot be set before the alert has been triggered.'
        using errcode = '23514';
    end if;
    if new.last_acknowledged_at < new.last_triggered_at then
      raise exception 'last_acknowledged_at (%) cannot precede last_triggered_at (%).',
        new.last_acknowledged_at, new.last_triggered_at
        using errcode = '23514';
    end if;
    if new.last_acknowledged_at > (now() + interval '5 minutes') then
      raise exception 'last_acknowledged_at (%) cannot be in the future.', new.last_acknowledged_at
        using errcode = '23514';
    end if;
  end if;

  -- Complete server-side cross-table validation whenever a report is linked or rule criteria change on a triggered alert
  if new.last_triggered_report_id is not null
     and (
       tg_op = 'INSERT'
       or new.last_triggered_report_id is distinct from old.last_triggered_report_id
       or new.last_triggered_at is distinct from old.last_triggered_at
       or v_rule_changed
     ) then
    select r.id,
           r.status,
           r.crop_key,
           r.crop_name,
           r.district,
           r.market_name,
           r.unit,
           r.currency,
           r.price_min,
           r.price_max
    into v_rep
    from public.market_price_reports r
    where r.id = new.last_triggered_report_id;

    if not found then
      raise exception 'Referenced market_price_reports row (%) does not exist.', new.last_triggered_report_id
        using errcode = '23503';
    end if;

    if v_rep.status <> 'verified' then
      raise exception 'last_triggered_report_id (%) must reference a verified market_price_reports row (found status=%).',
        new.last_triggered_report_id, v_rep.status
        using errcode = '23514';
    end if;

    if lower(btrim(coalesce(v_rep.crop_key, v_rep.crop_name))) <> lower(btrim(new.crop_key)) then
      raise exception 'Triggered report crop (%) does not match alert crop_key (%).',
        coalesce(v_rep.crop_key, v_rep.crop_name), new.crop_key
        using errcode = '23514';
    end if;

    if lower(btrim(v_rep.unit)) <> lower(btrim(new.unit)) then
      raise exception 'Triggered report unit (%) does not match alert unit (%).',
        v_rep.unit, new.unit
        using errcode = '23514';
    end if;

    if upper(btrim(v_rep.currency)) <> upper(btrim(new.currency)) then
      raise exception 'Triggered report currency (%) does not match alert currency (%).',
        v_rep.currency, new.currency
        using errcode = '23514';
    end if;

    if new.district is not null and lower(btrim(v_rep.district)) <> lower(btrim(new.district)) then
      raise exception 'Triggered report district (%) does not match alert district (%).',
        v_rep.district, new.district
        using errcode = '23514';
    end if;

    if new.market_name is not null and lower(btrim(v_rep.market_name)) <> lower(btrim(new.market_name)) then
      raise exception 'Triggered report market_name (%) does not match alert market_name (%).',
        v_rep.market_name, new.market_name
        using errcode = '23514';
    end if;

    if v_rep.price_min is null or v_rep.price_max is null or v_rep.price_min <= 0 or v_rep.price_max < v_rep.price_min then
      raise exception 'Triggered report (%) has invalid price range (% - %).',
        new.last_triggered_report_id, v_rep.price_min, v_rep.price_max
        using errcode = '23514';
    end if;

    if (new.condition = 'above_or_equal' and v_rep.price_max < new.target_price_mwk)
       or (new.condition = 'below_or_equal' and v_rep.price_min > new.target_price_mwk) then
      raise exception 'Triggered report price range (% - % MWK) does not satisfy alert condition (% % MWK).',
        v_rep.price_min, v_rep.price_max, new.condition, new.target_price_mwk
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$body$;
    $ddl$;
    execute $cmt$comment on function public.market_intelligence_validate_alert_row() is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  end if;
end
$$;

-- ============================================================================
-- 2. Non-destructive enhancements on public.market_price_reports
-- ============================================================================
-- Verify quality_grade and updated_at exact type, nullability & default if present; add only if missing.
do $$
declare
  v_mpr_oid oid := 'public.market_price_reports'::regclass;
  v_col record;
begin
  select format_type(a.atttypid, a.atttypmod) as col_type,
         a.attnotnull,
         pg_get_expr(d.adbin, d.adrelid) as col_default
  into v_col
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attrelid = v_mpr_oid and a.attname = 'quality_grade' and not a.attisdropped;

  if not found then
    execute 'alter table public.market_price_reports add column quality_grade text';
    execute $cmt$comment on column public.market_price_reports.quality_grade is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  elsif v_col.col_type !~ '^(text|character varying(\(\d+\))?)$' or v_col.attnotnull then
    raise exception 'public.market_price_reports.quality_grade has incompatible definition (type=%, notnull=%). Aborting.',
      v_col.col_type, v_col.attnotnull;
  end if;

  select format_type(a.atttypid, a.atttypmod) as col_type,
         a.attnotnull,
         replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') as col_default
  into v_col
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attrelid = v_mpr_oid and a.attname = 'updated_at' and not a.attisdropped;

  if not found then
    execute 'alter table public.market_price_reports add column updated_at timestamptz not null default now()';
    execute $cmt$comment on column public.market_price_reports.updated_at is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  elsif v_col.col_type <> 'timestamp with time zone'
        or not v_col.attnotnull
        or v_col.col_default not in ('now()', 'pg_catalog.now()', 'timezone(''utc''::text,now())') then
    raise exception 'public.market_price_reports.updated_at has incompatible definition (type=%, notnull=%, default=%). Aborting.',
      v_col.col_type, v_col.attnotnull, v_col.col_default;
  end if;
end
$$;

-- Guarded timestamp trigger on market_price_reports:
-- Inspects actual function definition (comments stripped) of active BEFORE UPDATE FOR EACH ROW
-- triggers to verify unconditional NEW.updated_at assignment; never relies on trigger name alone.
do $$
declare
  v_mpr_oid oid := 'public.market_price_reports'::regclass;
  v_existing_ts record;
  v_trg record;
  v_trg_def_norm text;
begin
  -- First inspect any active BEFORE UPDATE FOR EACH ROW trigger that is NOT ours, checking actual function body
  for v_existing_ts in
    select t.tgname,
           t.tgenabled,
           t.tgtype,
           t.tgqual,
           coalesce(array_length(t.tgattr::int[], 1), 0) as col_count,
           t.tgargs,
           l.lanname,
           p.proname,
           p.prorettype,
           regexp_replace(
             lower(
               regexp_replace(
                 regexp_replace(coalesce(p.prosrc, ''), '/\*.*?\*/', ' ', 'gs'),
                 '--[^\r\n]*', ' ', 'g'
               )
             ),
             '\s+', ' ', 'g'
           ) as body_clean
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    join pg_language l on l.oid = p.prolang
    where t.tgrelid = v_mpr_oid
      and not t.tgisinternal
      and t.tgenabled in ('O', 'A')
      and (t.tgtype & 1) <> 0   -- FOR EACH ROW
      and (t.tgtype & 66) = 2   -- BEFORE (not INSTEAD OF)
      and (t.tgtype & 16) <> 0  -- UPDATE
      and t.tgqual is null
      and coalesce(array_length(t.tgattr::int[], 1), 0) = 0
      and t.tgname <> 'trg_market_intelligence_mpr_updated_at'
  loop
    if (v_existing_ts.lanname = 'c'
        and v_existing_ts.proname = 'moddatetime'
        and encode(v_existing_ts.tgargs, 'hex') like encode(convert_to('updated_at', 'UTF8'), 'hex') || '00%')
       or
       (v_existing_ts.lanname = 'plpgsql'
        and v_existing_ts.prorettype = 'trigger'::regtype
        and v_existing_ts.body_clean ~ '(^| )begin new\s*\.\s*updated_at\s*:?=\s*(pg_catalog\s*\.\s*)?(now\s*\(\s*\)|current_timestamp|clock_timestamp\s*\(\s*\)|transaction_timestamp\s*\(\s*\)|statement_timestamp\s*\(\s*\))\s*;') then
      raise notice 'Verified active BEFORE UPDATE FOR EACH ROW trigger "%" unconditionally assigns NEW.updated_at in function "%"; skipping creation of duplicate updated_at trigger.',
        v_existing_ts.tgname, v_existing_ts.proname;
      return;
    end if;
  end loop;

  -- Otherwise check whether our exact trigger already exists and verify ALL trigger properties
  select t.tgenabled,
         t.tgtype,
         t.tgfoid,
         t.tgnargs,
         t.tgdeferrable,
         t.tginitdeferred,
         t.tgconstraint,
         t.tgoldtable,
         t.tgnewtable,
         coalesce(array_length(t.tgattr::int[], 1), 0) as col_count,
         t.tgqual,
         regexp_replace(lower(pg_get_triggerdef(t.oid)), '\s+', ' ', 'g') as def_norm
  into v_trg
  from pg_trigger t
  where t.tgrelid = v_mpr_oid
    and t.tgname = 'trg_market_intelligence_mpr_updated_at'
    and not t.tgisinternal;

  if found then
    v_trg_def_norm := 'create trigger trg_market_intelligence_mpr_updated_at before update on public.market_price_reports for each row execute function public.market_intelligence_set_updated_at()';
    if v_trg.tgenabled = 'O'
       and (v_trg.tgtype & 1) <> 0
       and (v_trg.tgtype & 66) = 2
       and (v_trg.tgtype & 60) = 16
       and v_trg.tgnargs = 0
       and not v_trg.tgdeferrable
       and not v_trg.tginitdeferred
       and v_trg.tgconstraint = 0
       and v_trg.tgoldtable is null
       and v_trg.tgnewtable is null
       and v_trg.col_count = 0
       and v_trg.tgqual is null
       and v_trg.tgfoid = to_regproc('public.market_intelligence_set_updated_at()')
       and replace(v_trg.def_norm, 'public.', '') = replace(v_trg_def_norm, 'public.', '') then
      raise notice 'Trigger trg_market_intelligence_mpr_updated_at matches full expected configuration; reusing.';
    else
      raise exception 'Trigger trg_market_intelligence_mpr_updated_at exists with unexpected configuration (def=%). Aborting.', v_trg.def_norm;
    end if;
  else
    execute 'create trigger trg_market_intelligence_mpr_updated_at before update on public.market_price_reports for each row execute function public.market_intelligence_set_updated_at()';
    execute $cmt$comment on trigger trg_market_intelligence_mpr_updated_at on public.market_price_reports is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  end if;
end
$$;

-- Guarded row-validation trigger on market_price_reports (full trigger property verification)
do $$
declare
  v_mpr_oid oid := 'public.market_price_reports'::regclass;
  v_trg record;
  v_trg_def_norm text := 'create trigger trg_market_intelligence_mpr_validate_row before insert or update on public.market_price_reports for each row execute function public.market_intelligence_validate_mpr_row()';
begin
  select t.tgenabled,
         t.tgtype,
         t.tgfoid,
         t.tgnargs,
         t.tgdeferrable,
         t.tginitdeferred,
         t.tgconstraint,
         t.tgoldtable,
         t.tgnewtable,
         coalesce(array_length(t.tgattr::int[], 1), 0) as col_count,
         t.tgqual,
         regexp_replace(lower(pg_get_triggerdef(t.oid)), '\s+', ' ', 'g') as def_norm
  into v_trg
  from pg_trigger t
  where t.tgrelid = v_mpr_oid
    and t.tgname = 'trg_market_intelligence_mpr_validate_row'
    and not t.tgisinternal;

  if found then
    if v_trg.tgenabled = 'O'
       and (v_trg.tgtype & 1) <> 0
       and (v_trg.tgtype & 66) = 2
       and (v_trg.tgtype & 60) = 20       -- INSERT (4) OR UPDATE (16)
       and v_trg.tgnargs = 0
       and not v_trg.tgdeferrable
       and not v_trg.tginitdeferred
       and v_trg.tgconstraint = 0
       and v_trg.tgoldtable is null
       and v_trg.tgnewtable is null
       and v_trg.col_count = 0
       and v_trg.tgqual is null
       and v_trg.tgfoid = to_regproc('public.market_intelligence_validate_mpr_row()')
       and replace(v_trg.def_norm, 'public.', '') = replace(v_trg_def_norm, 'public.', '') then
      raise notice 'Trigger trg_market_intelligence_mpr_validate_row matches full expected configuration; reusing.';
    else
      raise exception 'Trigger trg_market_intelligence_mpr_validate_row exists with unexpected configuration (def=%). Aborting.', v_trg.def_norm;
    end if;
  else
    execute 'create trigger trg_market_intelligence_mpr_validate_row before insert or update on public.market_price_reports for each row execute function public.market_intelligence_validate_mpr_row()';
    execute $cmt$comment on trigger trg_market_intelligence_mpr_validate_row on public.market_price_reports is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  end if;
end
$$;

-- Guarded index verification on public.market_price_reports:
-- Checks indisvalid, indisready, indislive, target table, btree, uniqueness, indnatts=indnkeyatts
-- (no extra INCLUDE columns), NULLS NOT DISTINCT absence, all key expressions, key order,
-- sort direction (indoption&1), NULL ordering (indoption&2), default opclass (opcdefault + name),
-- collation (default or none), and complete WHERE predicate.
do $$
declare
  v_idx record;
  v_existing record;
begin
  for v_idx in
    select * from (values
      (
        'market_price_reports_mi_verified_date_idx',
        false,
        2,
        'date_observed[3:date_ops:],created_at[3:timestamptz_ops:]',
        'status=''verified''',
        'create index market_price_reports_mi_verified_date_idx on public.market_price_reports (date_observed desc, created_at desc) where status = ''verified'''
      ),
      (
        'market_price_reports_mi_crop_unit_date_idx',
        false,
        3,
        'lowerbtrimcoalescecrop_key,crop_name[0:text_ops:default],lowerbtrimunit[0:text_ops:default],date_observed[3:date_ops:]',
        'status=''verified''',
        'create index market_price_reports_mi_crop_unit_date_idx on public.market_price_reports (lower(btrim(coalesce(crop_key, crop_name))), lower(btrim(unit)), date_observed desc) where status = ''verified'''
      ),
      (
        'market_price_reports_mi_district_crop_date_idx',
        false,
        3,
        'lowerbtrimdistrict[0:text_ops:default],lowerbtrimcoalescecrop_key,crop_name[0:text_ops:default],date_observed[3:date_ops:]',
        'status=''verified''',
        'create index market_price_reports_mi_district_crop_date_idx on public.market_price_reports (lower(btrim(district)), lower(btrim(coalesce(crop_key, crop_name))), date_observed desc) where status = ''verified'''
      ),
      (
        'market_price_reports_mi_reporter_created_idx',
        false,
        2,
        'reporter_user_id[0:uuid_ops:],created_at[3:timestamptz_ops:]',
        'reporter_user_idisnotnull',
        'create index market_price_reports_mi_reporter_created_idx on public.market_price_reports (reporter_user_id, created_at desc) where reporter_user_id is not null'
      ),
      (
        'market_price_reports_mi_status_created_idx',
        false,
        2,
        'status[0:text_ops:default],created_at[3:timestamptz_ops:]',
        '',
        'create index market_price_reports_mi_status_created_idx on public.market_price_reports (status, created_at desc)'
      ),
      (
        'market_price_reports_mi_dedupe_lookup_idx',
        false,
        5,
        'lowerbtrimcoalescecrop_key,crop_name[0:text_ops:default],lowerbtrimdistrict[0:text_ops:default],lowerbtrimmarket_name[0:text_ops:default],lowerbtrimunit[0:text_ops:default],date_observed[0:date_ops:]',
        '',
        'create index market_price_reports_mi_dedupe_lookup_idx on public.market_price_reports (lower(btrim(coalesce(crop_key, crop_name))), lower(btrim(district)), lower(btrim(market_name)), lower(btrim(unit)), date_observed)'
      ),
      (
        'market_price_reports_mi_source_ref_uidx',
        true,
        3,
        'lowerbtrimsource_type[0:text_ops:default],lowerbtrimsource_name[0:text_ops:default],lowerbtrimsource_reference[0:text_ops:default]',
        'source_referenceisnotnullandbtrimsource_reference<>''''andsource_typeisnotnullandbtrimsource_type<>''''andsource_nameisnotnullandbtrimsource_name<>''''',
        'create unique index market_price_reports_mi_source_ref_uidx on public.market_price_reports (lower(btrim(source_type)), lower(btrim(source_name)), lower(btrim(source_reference))) where source_reference is not null and btrim(source_reference) <> '''' and source_type is not null and btrim(source_type) <> '''' and source_name is not null and btrim(source_name) <> '''''
      ),
      (
        'market_price_reports_mi_pending_farmer_dedupe_uidx',
        true,
        10,
        'reporter_user_id[0:uuid_ops:],lowerbtrimcrop_name[0:text_ops:default],lowerbtrimmarket_name[0:text_ops:default],lowerbtrimdistrict[0:text_ops:default],lowerbtrimunit[0:text_ops:default],date_observed[0:date_ops:],lowerbtrimcoalesceprice_basis,'''':[0:text_ops:default],lowerbtrimcoalescequality_grade,'''':[0:text_ops:default],price_min[0:numeric_ops:],price_max[0:numeric_ops:]',
        'reporter_user_idisnotnullandstatus=''pending''',
        'create unique index market_price_reports_mi_pending_farmer_dedupe_uidx on public.market_price_reports (reporter_user_id, lower(btrim(crop_name)), lower(btrim(market_name)), lower(btrim(district)), lower(btrim(unit)), date_observed, lower(btrim(coalesce(price_basis, ''''))), lower(btrim(coalesce(quality_grade, ''''))), price_min, price_max) where reporter_user_id is not null and status = ''pending'''
      )
    ) as t(idx_name, expect_unique, expected_key_count, expected_keys_sig, expected_pred_norm, create_sql)
  loop
    select i.indrelid,
           am.amname,
           i.indisunique,
           i.indisprimary,
           i.indisvalid,
           i.indisready,
           i.indislive,
           i.indnkeyatts,
           i.indnatts,
           (
             select string_agg(
               replace(regexp_replace(lower(pg_get_indexdef(i.indexrelid, k, true)), '[\s()]+', '', 'g'), '::text', '')
               || '[' || (i.indoption[k - 1] & 3)::text
               || ':' || case
                           when opc.opcdefault and opc.opcname in ('int4_ops', 'int8_ops', 'float8_ops') then 'numeric_ops'
                           when opc.opcdefault and opc.opcname = 'varchar_ops' then 'text_ops'
                           when opc.opcdefault then opc.opcname
                           else 'nondefault:' || opc.opcname
                         end
               || ':' || coalesce(col.collname, '')
               || ']',
               ',' order by k
             )
             from generate_series(1, i.indnkeyatts) as k
             join pg_opclass opc on opc.oid = i.indclass[k - 1]
             left join pg_collation col on col.oid = i.indcollation[k - 1]
           ) as keys_sig,
           replace(regexp_replace(lower(coalesce(pg_get_expr(i.indpred, i.indrelid), '')), '[\s()]+', '', 'g'), '::text', '') as pred_norm,
           pg_get_indexdef(i.indexrelid) as full_def
    into v_existing
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_index i on i.indexrelid = c.oid
    join pg_am am on am.oid = c.relam
    where n.nspname = 'public'
      and c.relname = v_idx.idx_name
      and c.relkind = 'i';

    if found then
      if v_existing.indrelid = 'public.market_price_reports'::regclass
         and v_existing.amname = 'btree'
         and v_existing.indisvalid
         and v_existing.indisready
         and v_existing.indislive
         and not v_existing.indisprimary
         and v_existing.indisunique = v_idx.expect_unique
         and v_existing.indnkeyatts = v_idx.expected_key_count
         and v_existing.indnatts = v_idx.expected_key_count
         and v_existing.full_def !~* 'nulls\s+not\s+distinct'
         and v_existing.keys_sig = v_idx.expected_keys_sig
         and v_existing.pred_norm = v_idx.expected_pred_norm then
        raise notice 'Index public.% verified valid, live, and exact match; reusing existing index.', v_idx.idx_name;
      else
        raise exception 'Index public.% failed exact verification (valid=%, ready=%, live=%, keys_sig=%, pred_norm=%, def=%). Aborting.',
          v_idx.idx_name, v_existing.indisvalid, v_existing.indisready, v_existing.indislive, v_existing.keys_sig, v_existing.pred_norm, v_existing.full_def;
      end if;
    else
      execute v_idx.create_sql;
      execute format('comment on index public.%I is %L', v_idx.idx_name, 'created_by:supabase/market-intelligence-phase1.sql');
    end if;
  end loop;
end
$$;

-- ============================================================================
-- 3. Farmer commodity watchlists (public.farmer_market_watchlists)
-- ============================================================================
do $$
declare
  v_tbl_oid oid := to_regclass('public.farmer_market_watchlists');
  v_relkind char;
  v_owner text;
  v_rls boolean;
  v_total_cols integer;
  v_matched_cols integer;
  v_pk_ok boolean;
  v_fk_ok boolean;
  v_chk_total integer;
  v_chk_matched integer;
  v_bad_acl text;
  v_bad_col_acl text;
  v_auth_priv_count integer;
begin
  if v_tbl_oid is null then
    execute $ddl$
      create table public.farmer_market_watchlists (
        id uuid primary key default gen_random_uuid(),
        user_id uuid not null references auth.users(id) on delete cascade,
        crop_key text not null check (char_length(btrim(crop_key)) between 2 and 60),
        crop_label text not null check (char_length(btrim(crop_label)) between 2 and 80),
        district text check (district is null or char_length(btrim(district)) between 2 and 80),
        market_name text check (market_name is null or char_length(btrim(market_name)) between 2 and 120),
        unit text check (unit is null or char_length(btrim(unit)) between 1 and 40),
        notes text check (notes is null or char_length(btrim(notes)) <= 300),
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )
    $ddl$;
    execute $cmt$comment on table public.farmer_market_watchlists is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
    execute 'alter table public.farmer_market_watchlists enable row level security';
    execute 'revoke all on table public.farmer_market_watchlists from anon, authenticated, public';
    execute 'grant select, insert, update, delete on table public.farmer_market_watchlists to authenticated';
    execute 'grant all on table public.farmer_market_watchlists to service_role';
  else
    -- Pre-existing table: verify relation kind, owner, RLS, exact 10-column set, PK, FK, complete CHECK expressions, and exact ACLs without altering them.
    select c.relkind, pg_get_userbyid(c.relowner), c.relrowsecurity
    into v_relkind, v_owner, v_rls
    from pg_class c where c.oid = v_tbl_oid;

    if v_relkind <> 'r' or v_owner not in (current_user, 'postgres', 'supabase_admin') or not v_rls then
      raise exception 'Pre-existing public.farmer_market_watchlists failed relation/owner/RLS check (relkind=%, owner=%, rls=%). Aborting.',
        v_relkind, v_owner, v_rls;
    end if;

    select count(*) into v_total_cols
    from pg_attribute a
    where a.attrelid = v_tbl_oid and a.attnum > 0 and not a.attisdropped;

    select count(*) into v_matched_cols
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attrelid = v_tbl_oid
      and a.attnum > 0
      and not a.attisdropped
      and coalesce(a.attgenerated, '') = ''
      and coalesce(a.attidentity, '') = ''
      and (
        (a.attname = 'id' and format_type(a.atttypid, a.atttypmod) = 'uuid' and a.attnotnull and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') = 'gen_random_uuid()')
        or (a.attname = 'user_id' and format_type(a.atttypid, a.atttypmod) = 'uuid' and a.attnotnull and d.adbin is null)
        or (a.attname = 'crop_key' and format_type(a.atttypid, a.atttypmod) = 'text' and a.attnotnull and d.adbin is null)
        or (a.attname = 'crop_label' and format_type(a.atttypid, a.atttypmod) = 'text' and a.attnotnull and d.adbin is null)
        or (a.attname = 'district' and format_type(a.atttypid, a.atttypmod) = 'text' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'market_name' and format_type(a.atttypid, a.atttypmod) = 'text' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'unit' and format_type(a.atttypid, a.atttypmod) = 'text' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'notes' and format_type(a.atttypid, a.atttypmod) = 'text' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'created_at' and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone' and a.attnotnull and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') = 'now()')
        or (a.attname = 'updated_at' and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone' and a.attnotnull and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') = 'now()')
      );

    select (
      (select count(*) from pg_constraint where conrelid = v_tbl_oid and contype = 'p') = 1
      and exists (
        select 1
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
        where con.conrelid = v_tbl_oid
          and con.contype = 'p'
          and con.convalidated
          and array_length(con.conkey, 1) = 1
          and a.attname = 'id'
      )
    ) into v_pk_ok;

    select (
      (select count(*) from pg_constraint where conrelid = v_tbl_oid and contype = 'f') = 1
      and exists (
        select 1
        from pg_constraint con
        join pg_attribute a_src on a_src.attrelid = con.conrelid and a_src.attnum = con.conkey[1]
        join pg_attribute a_ref on a_ref.attrelid = con.confrelid and a_ref.attnum = con.confkey[1]
        where con.conrelid = v_tbl_oid
          and con.contype = 'f'
          and con.convalidated
          and not con.condeferrable
          and array_length(con.conkey, 1) = 1
          and array_length(con.confkey, 1) = 1
          and a_src.attname = 'user_id'
          and con.confrelid = 'auth.users'::regclass
          and a_ref.attname = 'id'
          and con.confdeltype = 'c'
      )
    ) into v_fk_ok;

    select count(*) into v_chk_total
    from pg_constraint con
    where con.conrelid = v_tbl_oid and con.contype = 'c';

    select count(distinct chk_norm) into v_chk_matched
    from (
      select regexp_replace(
               replace(replace(regexp_replace(lower(pg_get_constraintdef(con.oid)), '[\s()]+', '', 'g'), '::text', ''), '::numeric', ''),
               '^check', ''
             ) as chk_norm
      from pg_constraint con
      where con.conrelid = v_tbl_oid
        and con.contype = 'c'
        and con.convalidated
    ) s
    where s.chk_norm in (
      'char_lengthbtrimcrop_key>=2andchar_lengthbtrimcrop_key<=60',
      'char_lengthbtrimcrop_label>=2andchar_lengthbtrimcrop_label<=80',
      'districtisnullorchar_lengthbtrimdistrict>=2andchar_lengthbtrimdistrict<=80',
      'market_nameisnullorchar_lengthbtrimmarket_name>=2andchar_lengthbtrimmarket_name<=120',
      'unitisnullorchar_lengthbtrimunit>=1andchar_lengthbtrimunit<=40',
      'notesisnullorchar_lengthbtrimnotes<=300'
    );

    -- Check ALL effective ACLs on pre-existing table
    select string_agg(role_name || ':' || acl.privilege_type, ', ')
    into v_bad_acl
    from pg_class c
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
    cross join lateral (
      select case when acl.grantee = 0 then 'PUBLIC' else pg_get_userbyid(acl.grantee) end as role_name
    ) r
    where c.oid = v_tbl_oid
      and (
        r.role_name in ('PUBLIC', 'anon')
        or r.role_name not in (v_owner, 'postgres', 'supabase_admin', 'service_role', 'authenticated')
        or (r.role_name = 'authenticated' and acl.privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
      );

    select count(distinct acl.privilege_type)
    into v_auth_priv_count
    from pg_class c
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
    where c.oid = v_tbl_oid
      and acl.grantee <> 0
      and pg_get_userbyid(acl.grantee) = 'authenticated'
      and acl.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE');

    select string_agg(grantee || ':' || column_name || ':' || privilege_type, ', ')
    into v_bad_col_acl
    from information_schema.column_privileges
    where table_schema = 'public'
      and table_name = 'farmer_market_watchlists'
      and (
        grantee in ('PUBLIC', 'anon')
        or grantee not in (v_owner, 'postgres', 'supabase_admin', 'service_role', 'authenticated')
        or (grantee = 'authenticated' and privilege_type not in ('SELECT', 'INSERT', 'UPDATE'))
      );

    if v_total_cols <> 10 or v_matched_cols <> 10 or not v_pk_ok or not v_fk_ok
       or v_chk_total <> 6 or v_chk_matched <> 6
       or v_bad_acl is not null or v_auth_priv_count <> 4 or v_bad_col_acl is not null then
      raise exception 'Pre-existing public.farmer_market_watchlists compatibility check failed (total_cols=%, matched_cols=%, pk=%, fk=%, chk_total=%, chk_matched=%, bad_acl=%, auth_privs=%, bad_col_acl=%). Aborting without modifying.',
        v_total_cols, v_matched_cols, v_pk_ok, v_fk_ok, v_chk_total, v_chk_matched, v_bad_acl, v_auth_priv_count, v_bad_col_acl;
    end if;

    raise notice 'Pre-existing public.farmer_market_watchlists passed exact column, PK, FK, CHECK, RLS, and ACL verification; reusing.';
  end if;
end
$$;

-- Guarded watchlist indexes (valid, ready, live, full key/sort/null/opclass/collation/include check)
do $$
declare
  v_idx record;
  v_existing record;
begin
  for v_idx in
    select * from (values
      (
        'farmer_market_watchlists_user_created_idx',
        false,
        2,
        'user_id[0:uuid_ops:],created_at[3:timestamptz_ops:]',
        '',
        'create index farmer_market_watchlists_user_created_idx on public.farmer_market_watchlists (user_id, created_at desc)'
      ),
      (
        'farmer_market_watchlists_unique_entry_uidx',
        true,
        5,
        'user_id[0:uuid_ops:],lowerbtrimcrop_key[0:text_ops:default],lowerbtrimcoalescedistrict,'''':[0:text_ops:default],lowerbtrimcoalescemarket_name,'''':[0:text_ops:default],lowerbtrimcoalesceunit,'''':[0:text_ops:default]',
        '',
        'create unique index farmer_market_watchlists_unique_entry_uidx on public.farmer_market_watchlists (user_id, lower(btrim(crop_key)), lower(btrim(coalesce(district, ''''))), lower(btrim(coalesce(market_name, ''''))), lower(btrim(coalesce(unit, ''''))))'
      )
    ) as t(idx_name, expect_unique, expected_key_count, expected_keys_sig, expected_pred_norm, create_sql)
  loop
    select i.indrelid,
           am.amname,
           i.indisunique,
           i.indisprimary,
           i.indisvalid,
           i.indisready,
           i.indislive,
           i.indnkeyatts,
           i.indnatts,
           (
             select string_agg(
               replace(regexp_replace(lower(pg_get_indexdef(i.indexrelid, k, true)), '[\s()]+', '', 'g'), '::text', '')
               || '[' || (i.indoption[k - 1] & 3)::text
               || ':' || case when opc.opcdefault then opc.opcname else 'nondefault:' || opc.opcname end
               || ':' || coalesce(col.collname, '')
               || ']',
               ',' order by k
             )
             from generate_series(1, i.indnkeyatts) as k
             join pg_opclass opc on opc.oid = i.indclass[k - 1]
             left join pg_collation col on col.oid = i.indcollation[k - 1]
           ) as keys_sig,
           replace(regexp_replace(lower(coalesce(pg_get_expr(i.indpred, i.indrelid), '')), '[\s()]+', '', 'g'), '::text', '') as pred_norm,
           pg_get_indexdef(i.indexrelid) as full_def
    into v_existing
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_index i on i.indexrelid = c.oid
    join pg_am am on am.oid = c.relam
    where n.nspname = 'public'
      and c.relname = v_idx.idx_name
      and c.relkind = 'i';

    if found then
      if v_existing.indrelid = 'public.farmer_market_watchlists'::regclass
         and v_existing.amname = 'btree'
         and v_existing.indisvalid
         and v_existing.indisready
         and v_existing.indislive
         and not v_existing.indisprimary
         and v_existing.indisunique = v_idx.expect_unique
         and v_existing.indnkeyatts = v_idx.expected_key_count
         and v_existing.indnatts = v_idx.expected_key_count
         and v_existing.full_def !~* 'nulls\s+not\s+distinct'
         and v_existing.keys_sig = v_idx.expected_keys_sig
         and v_existing.pred_norm = v_idx.expected_pred_norm then
        raise notice 'Index public.% verified valid, live, and exact match; reusing existing index.', v_idx.idx_name;
      else
        raise exception 'Index public.% failed exact verification (valid=%, ready=%, live=%, keys_sig=%, def=%). Aborting.',
          v_idx.idx_name, v_existing.indisvalid, v_existing.indisready, v_existing.indislive, v_existing.keys_sig, v_existing.full_def;
      end if;
    else
      execute v_idx.create_sql;
      execute format('comment on index public.%I is %L', v_idx.idx_name, 'created_by:supabase/market-intelligence-phase1.sql');
    end if;
  end loop;
end
$$;

-- Guarded watchlist updated_at trigger (full trigger verification)
do $$
declare
  v_trg record;
  v_trg_def_norm text := 'create trigger trg_market_intelligence_watchlists_updated_at before update on public.farmer_market_watchlists for each row execute function public.market_intelligence_set_updated_at()';
begin
  select t.tgenabled, t.tgtype, t.tgfoid, t.tgnargs, t.tgdeferrable, t.tginitdeferred,
         t.tgconstraint, t.tgoldtable, t.tgnewtable,
         coalesce(array_length(t.tgattr::int[], 1), 0) as col_count,
         t.tgqual,
         regexp_replace(lower(pg_get_triggerdef(t.oid)), '\s+', ' ', 'g') as def_norm
  into v_trg
  from pg_trigger t
  where t.tgrelid = 'public.farmer_market_watchlists'::regclass
    and t.tgname = 'trg_market_intelligence_watchlists_updated_at'
    and not t.tgisinternal;

  if found then
    if v_trg.tgenabled = 'O'
       and (v_trg.tgtype & 1) <> 0
       and (v_trg.tgtype & 66) = 2
       and (v_trg.tgtype & 60) = 16
       and v_trg.tgnargs = 0
       and not v_trg.tgdeferrable
       and not v_trg.tginitdeferred
       and v_trg.tgconstraint = 0
       and v_trg.tgoldtable is null
       and v_trg.tgnewtable is null
       and v_trg.col_count = 0
       and v_trg.tgqual is null
       and v_trg.tgfoid = to_regproc('public.market_intelligence_set_updated_at()')
       and replace(v_trg.def_norm, 'public.', '') = replace(v_trg_def_norm, 'public.', '') then
      raise notice 'Trigger trg_market_intelligence_watchlists_updated_at matches full expected configuration; reusing.';
    else
      raise exception 'Trigger trg_market_intelligence_watchlists_updated_at exists with unexpected configuration (def=%). Aborting.', v_trg.def_norm;
    end if;
  else
    execute 'create trigger trg_market_intelligence_watchlists_updated_at before update on public.farmer_market_watchlists for each row execute function public.market_intelligence_set_updated_at()';
    execute $cmt$comment on trigger trg_market_intelligence_watchlists_updated_at on public.farmer_market_watchlists is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  end if;
end
$$;

-- Guarded watchlist RLS policies (verify cmd, roles, permissive, USING, WITH CHECK, and no unexpected extra policies)
do $$
declare
  v_pol record;
  v_existing record;
  v_norm_qual text;
  v_norm_wc text;
  v_extra_policies text;
begin
  select string_agg(policyname, ', ') into v_extra_policies
  from pg_policies
  where schemaname = 'public'
    and tablename = 'farmer_market_watchlists'
    and policyname not in (
      'Farmers read their own watchlists',
      'Farmers create their own watchlists',
      'Farmers update their own watchlists',
      'Farmers delete their own watchlists',
      'Admins read all market watchlists'
    );

  if v_extra_policies is not null then
    raise exception 'Unexpected RLS policies exist on public.farmer_market_watchlists: %. Aborting without modifying policies.', v_extra_policies;
  end if;

  for v_pol in
    select * from (values
      (
        'Farmers read their own watchlists',
        'SELECT',
        'selectauth.uid=user_id',
        '',
        $p$create policy "Farmers read their own watchlists" on public.farmer_market_watchlists for select to authenticated using ((select auth.uid()) = user_id)$p$
      ),
      (
        'Farmers create their own watchlists',
        'INSERT',
        '',
        'selectauth.uid=user_id',
        $p$create policy "Farmers create their own watchlists" on public.farmer_market_watchlists for insert to authenticated with check ((select auth.uid()) = user_id)$p$
      ),
      (
        'Farmers update their own watchlists',
        'UPDATE',
        'selectauth.uid=user_id',
        'selectauth.uid=user_id',
        $p$create policy "Farmers update their own watchlists" on public.farmer_market_watchlists for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)$p$
      ),
      (
        'Farmers delete their own watchlists',
        'DELETE',
        'selectauth.uid=user_id',
        '',
        $p$create policy "Farmers delete their own watchlists" on public.farmer_market_watchlists for delete to authenticated using ((select auth.uid()) = user_id)$p$
      ),
      (
        'Admins read all market watchlists',
        'SELECT',
        'existsselect1fromadmin_accessaawhereaa.user_id=selectauth.uid',
        '',
        $p$create policy "Admins read all market watchlists" on public.farmer_market_watchlists for select to authenticated using (exists (select 1 from public.admin_access aa where aa.user_id = (select auth.uid())))$p$
      )
    ) as t(pol_name, expected_cmd, expected_qual_norm, expected_wc_norm, create_sql)
  loop
    select cmd, roles, permissive, qual, with_check
    into v_existing
    from pg_policies
    where schemaname = 'public'
      and tablename = 'farmer_market_watchlists'
      and policyname = v_pol.pol_name;

    if found then
      v_norm_qual := replace(replace(replace(regexp_replace(lower(coalesce(v_existing.qual, '')), '[\s()]+', '', 'g'), '::text', ''), 'public.', ''), 'asuid', '');
      v_norm_wc   := replace(replace(replace(regexp_replace(lower(coalesce(v_existing.with_check, '')), '[\s()]+', '', 'g'), '::text', ''), 'public.', ''), 'asuid', '');

      if v_existing.cmd = v_pol.expected_cmd
         and v_existing.permissive = 'PERMISSIVE'
         and v_existing.roles = array['authenticated']::name[]
         and v_norm_qual = v_pol.expected_qual_norm
         and v_norm_wc = v_pol.expected_wc_norm then
        raise notice 'Policy "%" on public.farmer_market_watchlists already matches expected USING and WITH CHECK expressions; reusing.', v_pol.pol_name;
      else
        raise exception 'Policy "%" on public.farmer_market_watchlists exists with conflicting definition (cmd=%, qual=%, with_check=%). Aborting.',
          v_pol.pol_name, v_existing.cmd, v_norm_qual, v_norm_wc;
      end if;
    else
      execute v_pol.create_sql;
      execute format('comment on policy %I on public.farmer_market_watchlists is %L', v_pol.pol_name, 'created_by:supabase/market-intelligence-phase1.sql');
    end if;
  end loop;
end
$$;

-- ============================================================================
-- 4. User-configurable farmer price alerts (public.farmer_price_alerts)
-- ============================================================================
-- Stores user-configured alert rules and optional in-app acknowledgement state
-- ONLY. No automated email, SMS, push, or background notifications exist here.
do $$
declare
  v_tbl_oid oid := to_regclass('public.farmer_price_alerts');
  v_relkind char;
  v_owner text;
  v_rls boolean;
  v_total_cols integer;
  v_matched_cols integer;
  v_pk_ok boolean;
  v_fk_total integer;
  v_fk_matched integer;
  v_chk_total integer;
  v_chk_matched integer;
  v_bad_acl text;
  v_bad_col_acl text;
  v_auth_priv_count integer;
begin
  if v_tbl_oid is null then
    execute $ddl$
      create table public.farmer_price_alerts (
        id uuid primary key default gen_random_uuid(),
        user_id uuid not null references auth.users(id) on delete cascade,
        watchlist_id uuid references public.farmer_market_watchlists(id) on delete set null,
        crop_key text not null check (char_length(btrim(crop_key)) between 2 and 60),
        crop_label text not null check (char_length(btrim(crop_label)) between 2 and 80),
        district text check (district is null or char_length(btrim(district)) between 2 and 80),
        market_name text check (market_name is null or char_length(btrim(market_name)) between 2 and 120),
        unit text not null default '1 kg' check (char_length(btrim(unit)) between 1 and 40),
        condition text not null check (condition in ('above_or_equal', 'below_or_equal')),
        target_price_mwk numeric(12,2) not null check (target_price_mwk > 0 and target_price_mwk <= 100000000),
        currency text not null default 'MWK' check (currency = 'MWK'),
        is_active boolean not null default true,
        last_triggered_report_id uuid references public.market_price_reports(id) on delete set null,
        last_triggered_at timestamptz,
        last_acknowledged_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      )
    $ddl$;
    execute $cmt$comment on table public.farmer_price_alerts is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
    execute 'alter table public.farmer_price_alerts enable row level security';
    execute 'revoke all on table public.farmer_price_alerts from anon, authenticated, public';
    execute 'grant select, insert, update, delete on table public.farmer_price_alerts to authenticated';
    execute 'grant all on table public.farmer_price_alerts to service_role';
  else
    -- Pre-existing table: verify relation kind, owner, RLS, exact 17-column set, PK, 3 FKs, 8 CHECKs, and exact ACLs without altering them.
    select c.relkind, pg_get_userbyid(c.relowner), c.relrowsecurity
    into v_relkind, v_owner, v_rls
    from pg_class c where c.oid = v_tbl_oid;

    if v_relkind <> 'r' or v_owner not in (current_user, 'postgres', 'supabase_admin') or not v_rls then
      raise exception 'Pre-existing public.farmer_price_alerts failed relation/owner/RLS check (relkind=%, owner=%, rls=%). Aborting.',
        v_relkind, v_owner, v_rls;
    end if;

    select count(*) into v_total_cols
    from pg_attribute a
    where a.attrelid = v_tbl_oid and a.attnum > 0 and not a.attisdropped;

    select count(*) into v_matched_cols
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attrelid = v_tbl_oid
      and a.attnum > 0
      and not a.attisdropped
      and coalesce(a.attgenerated, '') = ''
      and coalesce(a.attidentity, '') = ''
      and (
        (a.attname = 'id' and format_type(a.atttypid, a.atttypmod) = 'uuid' and a.attnotnull and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') = 'gen_random_uuid()')
        or (a.attname = 'user_id' and format_type(a.atttypid, a.atttypmod) = 'uuid' and a.attnotnull and d.adbin is null)
        or (a.attname = 'watchlist_id' and format_type(a.atttypid, a.atttypmod) = 'uuid' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'crop_key' and format_type(a.atttypid, a.atttypmod) = 'text' and a.attnotnull and d.adbin is null)
        or (a.attname = 'crop_label' and format_type(a.atttypid, a.atttypmod) = 'text' and a.attnotnull and d.adbin is null)
        or (a.attname = 'district' and format_type(a.atttypid, a.atttypmod) = 'text' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'market_name' and format_type(a.atttypid, a.atttypmod) = 'text' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'unit' and format_type(a.atttypid, a.atttypmod) = 'text' and a.attnotnull and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') = '''1kg''::text')
        or (a.attname = 'condition' and format_type(a.atttypid, a.atttypmod) = 'text' and a.attnotnull and d.adbin is null)
        or (a.attname = 'target_price_mwk' and format_type(a.atttypid, a.atttypmod) = 'numeric(12,2)' and a.attnotnull and d.adbin is null)
        or (a.attname = 'currency' and format_type(a.atttypid, a.atttypmod) = 'text' and a.attnotnull and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') = '''mwk''::text')
        or (a.attname = 'is_active' and format_type(a.atttypid, a.atttypmod) = 'boolean' and a.attnotnull and lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')) = 'true')
        or (a.attname = 'last_triggered_report_id' and format_type(a.atttypid, a.atttypmod) = 'uuid' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'last_triggered_at' and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'last_acknowledged_at' and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone' and not a.attnotnull and d.adbin is null)
        or (a.attname = 'created_at' and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone' and a.attnotnull and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') = 'now()')
        or (a.attname = 'updated_at' and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone' and a.attnotnull and replace(lower(coalesce(pg_get_expr(d.adbin, d.adrelid), '')), ' ', '') = 'now()')
      );

    select (
      (select count(*) from pg_constraint where conrelid = v_tbl_oid and contype = 'p') = 1
      and exists (
        select 1
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
        where con.conrelid = v_tbl_oid
          and con.contype = 'p'
          and con.convalidated
          and array_length(con.conkey, 1) = 1
          and a.attname = 'id'
      )
    ) into v_pk_ok;

    select count(*) into v_fk_total
    from pg_constraint con
    where con.conrelid = v_tbl_oid and con.contype = 'f';

    select count(*) into v_fk_matched
    from pg_constraint con
    join pg_attribute a_src on a_src.attrelid = con.conrelid and a_src.attnum = con.conkey[1]
    join pg_attribute a_ref on a_ref.attrelid = con.confrelid and a_ref.attnum = con.confkey[1]
    where con.conrelid = v_tbl_oid
      and con.contype = 'f'
      and con.convalidated
      and not con.condeferrable
      and array_length(con.conkey, 1) = 1
      and array_length(con.confkey, 1) = 1
      and (
        (a_src.attname = 'user_id' and con.confrelid = 'auth.users'::regclass and a_ref.attname = 'id' and con.confdeltype = 'c')
        or (a_src.attname = 'watchlist_id' and con.confrelid = 'public.farmer_market_watchlists'::regclass and a_ref.attname = 'id' and con.confdeltype = 'n')
        or (a_src.attname = 'last_triggered_report_id' and con.confrelid = 'public.market_price_reports'::regclass and a_ref.attname = 'id' and con.confdeltype = 'n')
      );

    select count(*) into v_chk_total
    from pg_constraint con
    where con.conrelid = v_tbl_oid and con.contype = 'c';

    select count(distinct chk_norm) into v_chk_matched
    from (
      select regexp_replace(
               replace(replace(regexp_replace(lower(pg_get_constraintdef(con.oid)), '[\s()]+', '', 'g'), '::text', ''), '::numeric', ''),
               '^check', ''
             ) as chk_norm
      from pg_constraint con
      where con.conrelid = v_tbl_oid
        and con.contype = 'c'
        and con.convalidated
    ) s
    where s.chk_norm in (
      'char_lengthbtrimcrop_key>=2andchar_lengthbtrimcrop_key<=60',
      'char_lengthbtrimcrop_label>=2andchar_lengthbtrimcrop_label<=80',
      'districtisnullorchar_lengthbtrimdistrict>=2andchar_lengthbtrimdistrict<=80',
      'market_nameisnullorchar_lengthbtrimmarket_name>=2andchar_lengthbtrimmarket_name<=120',
      'char_lengthbtrimunit>=1andchar_lengthbtrimunit<=40',
      'condition=anyarray[''above_or_equal'',''below_or_equal'']',
      'target_price_mwk>0andtarget_price_mwk<=100000000',
      'currency=''mwk'''
    );

    -- Check ALL effective ACLs on pre-existing table
    select string_agg(role_name || ':' || acl.privilege_type, ', ')
    into v_bad_acl
    from pg_class c
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
    cross join lateral (
      select case when acl.grantee = 0 then 'PUBLIC' else pg_get_userbyid(acl.grantee) end as role_name
    ) r
    where c.oid = v_tbl_oid
      and (
        r.role_name in ('PUBLIC', 'anon')
        or r.role_name not in (v_owner, 'postgres', 'supabase_admin', 'service_role', 'authenticated')
        or (r.role_name = 'authenticated' and acl.privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
      );

    select count(distinct acl.privilege_type)
    into v_auth_priv_count
    from pg_class c
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
    where c.oid = v_tbl_oid
      and acl.grantee <> 0
      and pg_get_userbyid(acl.grantee) = 'authenticated'
      and acl.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE');

    select string_agg(grantee || ':' || column_name || ':' || privilege_type, ', ')
    into v_bad_col_acl
    from information_schema.column_privileges
    where table_schema = 'public'
      and table_name = 'farmer_price_alerts'
      and (
        grantee in ('PUBLIC', 'anon')
        or grantee not in (v_owner, 'postgres', 'supabase_admin', 'service_role', 'authenticated')
        or (grantee = 'authenticated' and privilege_type not in ('SELECT', 'INSERT', 'UPDATE'))
      );

    if v_total_cols <> 17 or v_matched_cols <> 17 or not v_pk_ok
       or v_fk_total <> 3 or v_fk_matched <> 3
       or v_chk_total <> 8 or v_chk_matched <> 8
       or v_bad_acl is not null or v_auth_priv_count <> 4 or v_bad_col_acl is not null then
      raise exception 'Pre-existing public.farmer_price_alerts compatibility check failed (total_cols=%, matched_cols=%, pk=%, fk_total=%, fk_matched=%, chk_total=%, chk_matched=%, bad_acl=%, auth_privs=%, bad_col_acl=%). Aborting without modifying.',
        v_total_cols, v_matched_cols, v_pk_ok, v_fk_total, v_fk_matched, v_chk_total, v_chk_matched, v_bad_acl, v_auth_priv_count, v_bad_col_acl;
    end if;

    raise notice 'Pre-existing public.farmer_price_alerts passed exact column, PK, FK, CHECK, RLS, and ACL verification; reusing.';
  end if;
end
$$;

-- Guarded alert indexes (valid, ready, live, full key/sort/null/opclass/collation/include check)
do $$
declare
  v_idx record;
  v_existing record;
begin
  for v_idx in
    select * from (values
      (
        'farmer_price_alerts_user_active_idx',
        false,
        3,
        'user_id[0:uuid_ops:],is_active[0:bool_ops:],created_at[3:timestamptz_ops:]',
        '',
        'create index farmer_price_alerts_user_active_idx on public.farmer_price_alerts (user_id, is_active, created_at desc)'
      ),
      (
        'farmer_price_alerts_crop_unit_idx',
        false,
        2,
        'lowerbtrimcrop_key[0:text_ops:default],lowerbtrimunit[0:text_ops:default]',
        'is_active=true',
        'create index farmer_price_alerts_crop_unit_idx on public.farmer_price_alerts (lower(btrim(crop_key)), lower(btrim(unit))) where is_active = true'
      ),
      (
        'farmer_price_alerts_watchlist_idx',
        false,
        1,
        'watchlist_id[0:uuid_ops:]',
        'watchlist_idisnotnull',
        'create index farmer_price_alerts_watchlist_idx on public.farmer_price_alerts (watchlist_id) where watchlist_id is not null'
      ),
      (
        'farmer_price_alerts_report_idx',
        false,
        1,
        'last_triggered_report_id[0:uuid_ops:]',
        'last_triggered_report_idisnotnull',
        'create index farmer_price_alerts_report_idx on public.farmer_price_alerts (last_triggered_report_id) where last_triggered_report_id is not null'
      ),
      (
        'farmer_price_alerts_unique_rule_uidx',
        true,
        7,
        'user_id[0:uuid_ops:],lowerbtrimcrop_key[0:text_ops:default],lowerbtrimcoalescedistrict,'''':[0:text_ops:default],lowerbtrimcoalescemarket_name,'''':[0:text_ops:default],lowerbtrimunit[0:text_ops:default],condition[0:text_ops:default],target_price_mwk[0:numeric_ops:]',
        'is_active=true',
        'create unique index farmer_price_alerts_unique_rule_uidx on public.farmer_price_alerts (user_id, lower(btrim(crop_key)), lower(btrim(coalesce(district, ''''))), lower(btrim(coalesce(market_name, ''''))), lower(btrim(unit)), condition, target_price_mwk) where is_active = true'
      )
    ) as t(idx_name, expect_unique, expected_key_count, expected_keys_sig, expected_pred_norm, create_sql)
  loop
    select i.indrelid,
           am.amname,
           i.indisunique,
           i.indisprimary,
           i.indisvalid,
           i.indisready,
           i.indislive,
           i.indnkeyatts,
           i.indnatts,
           (
             select string_agg(
               replace(regexp_replace(lower(pg_get_indexdef(i.indexrelid, k, true)), '[\s()]+', '', 'g'), '::text', '')
               || '[' || (i.indoption[k - 1] & 3)::text
               || ':' || case when opc.opcdefault then opc.opcname else 'nondefault:' || opc.opcname end
               || ':' || coalesce(col.collname, '')
               || ']',
               ',' order by k
             )
             from generate_series(1, i.indnkeyatts) as k
             join pg_opclass opc on opc.oid = i.indclass[k - 1]
             left join pg_collation col on col.oid = i.indcollation[k - 1]
           ) as keys_sig,
           replace(regexp_replace(lower(coalesce(pg_get_expr(i.indpred, i.indrelid), '')), '[\s()]+', '', 'g'), '::text', '') as pred_norm,
           pg_get_indexdef(i.indexrelid) as full_def
    into v_existing
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_index i on i.indexrelid = c.oid
    join pg_am am on am.oid = c.relam
    where n.nspname = 'public'
      and c.relname = v_idx.idx_name
      and c.relkind = 'i';

    if found then
      if v_existing.indrelid = 'public.farmer_price_alerts'::regclass
         and v_existing.amname = 'btree'
         and v_existing.indisvalid
         and v_existing.indisready
         and v_existing.indislive
         and not v_existing.indisprimary
         and v_existing.indisunique = v_idx.expect_unique
         and v_existing.indnkeyatts = v_idx.expected_key_count
         and v_existing.indnatts = v_idx.expected_key_count
         and v_existing.full_def !~* 'nulls\s+not\s+distinct'
         and v_existing.keys_sig = v_idx.expected_keys_sig
         and (
           v_existing.pred_norm = v_idx.expected_pred_norm
           or (v_idx.expected_pred_norm = 'is_active=true' and v_existing.pred_norm = 'is_active')
         ) then
        raise notice 'Index public.% verified valid, live, and exact match; reusing existing index.', v_idx.idx_name;
      else
        raise exception 'Index public.% failed exact verification (valid=%, ready=%, live=%, keys_sig=%, def=%). Aborting.',
          v_idx.idx_name, v_existing.indisvalid, v_existing.indisready, v_existing.indislive, v_existing.keys_sig, v_existing.full_def;
      end if;
    else
      execute v_idx.create_sql;
      execute format('comment on index public.%I is %L', v_idx.idx_name, 'created_by:supabase/market-intelligence-phase1.sql');
    end if;
  end loop;
end
$$;

-- Guarded alert updated_at trigger (full trigger verification)
do $$
declare
  v_trg record;
  v_trg_def_norm text := 'create trigger trg_market_intelligence_alerts_updated_at before update on public.farmer_price_alerts for each row execute function public.market_intelligence_set_updated_at()';
begin
  select t.tgenabled, t.tgtype, t.tgfoid, t.tgnargs, t.tgdeferrable, t.tginitdeferred,
         t.tgconstraint, t.tgoldtable, t.tgnewtable,
         coalesce(array_length(t.tgattr::int[], 1), 0) as col_count,
         t.tgqual,
         regexp_replace(lower(pg_get_triggerdef(t.oid)), '\s+', ' ', 'g') as def_norm
  into v_trg
  from pg_trigger t
  where t.tgrelid = 'public.farmer_price_alerts'::regclass
    and t.tgname = 'trg_market_intelligence_alerts_updated_at'
    and not t.tgisinternal;

  if found then
    if v_trg.tgenabled = 'O'
       and (v_trg.tgtype & 1) <> 0
       and (v_trg.tgtype & 66) = 2
       and (v_trg.tgtype & 60) = 16
       and v_trg.tgnargs = 0
       and not v_trg.tgdeferrable
       and not v_trg.tginitdeferred
       and v_trg.tgconstraint = 0
       and v_trg.tgoldtable is null
       and v_trg.tgnewtable is null
       and v_trg.col_count = 0
       and v_trg.tgqual is null
       and v_trg.tgfoid = to_regproc('public.market_intelligence_set_updated_at()')
       and replace(v_trg.def_norm, 'public.', '') = replace(v_trg_def_norm, 'public.', '') then
      raise notice 'Trigger trg_market_intelligence_alerts_updated_at matches full expected configuration; reusing.';
    else
      raise exception 'Trigger trg_market_intelligence_alerts_updated_at exists with unexpected configuration (def=%). Aborting.', v_trg.def_norm;
    end if;
  else
    execute 'create trigger trg_market_intelligence_alerts_updated_at before update on public.farmer_price_alerts for each row execute function public.market_intelligence_set_updated_at()';
    execute $cmt$comment on trigger trg_market_intelligence_alerts_updated_at on public.farmer_price_alerts is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  end if;
end
$$;

-- Guarded alert integrity & server-controlled trigger-metadata trigger (full trigger verification)
do $$
declare
  v_trg record;
  v_trg_def_norm text := 'create trigger trg_market_intelligence_alerts_validate_row before insert or update on public.farmer_price_alerts for each row execute function public.market_intelligence_validate_alert_row()';
begin
  select t.tgenabled, t.tgtype, t.tgfoid, t.tgnargs, t.tgdeferrable, t.tginitdeferred,
         t.tgconstraint, t.tgoldtable, t.tgnewtable,
         coalesce(array_length(t.tgattr::int[], 1), 0) as col_count,
         t.tgqual,
         regexp_replace(lower(pg_get_triggerdef(t.oid)), '\s+', ' ', 'g') as def_norm
  into v_trg
  from pg_trigger t
  where t.tgrelid = 'public.farmer_price_alerts'::regclass
    and t.tgname = 'trg_market_intelligence_alerts_validate_row'
    and not t.tgisinternal;

  if found then
    if v_trg.tgenabled = 'O'
       and (v_trg.tgtype & 1) <> 0
       and (v_trg.tgtype & 66) = 2
       and (v_trg.tgtype & 60) = 20       -- INSERT (4) OR UPDATE (16)
       and v_trg.tgnargs = 0
       and not v_trg.tgdeferrable
       and not v_trg.tginitdeferred
       and v_trg.tgconstraint = 0
       and v_trg.tgoldtable is null
       and v_trg.tgnewtable is null
       and v_trg.col_count = 0
       and v_trg.tgqual is null
       and v_trg.tgfoid = to_regproc('public.market_intelligence_validate_alert_row()')
       and replace(v_trg.def_norm, 'public.', '') = replace(v_trg_def_norm, 'public.', '') then
      raise notice 'Trigger trg_market_intelligence_alerts_validate_row matches full expected configuration; reusing.';
    else
      raise exception 'Trigger trg_market_intelligence_alerts_validate_row exists with unexpected configuration (def=%). Aborting.', v_trg.def_norm;
    end if;
  else
    execute 'create trigger trg_market_intelligence_alerts_validate_row before insert or update on public.farmer_price_alerts for each row execute function public.market_intelligence_validate_alert_row()';
    execute $cmt$comment on trigger trg_market_intelligence_alerts_validate_row on public.farmer_price_alerts is 'created_by:supabase/market-intelligence-phase1.sql'$cmt$;
  end if;
end
$$;

-- Guarded alert RLS policies (verify cmd, roles, permissive, USING, WITH CHECK, and no unexpected extra policies)
do $$
declare
  v_pol record;
  v_existing record;
  v_norm_qual text;
  v_norm_wc text;
  v_extra_policies text;
begin
  select string_agg(policyname, ', ') into v_extra_policies
  from pg_policies
  where schemaname = 'public'
    and tablename = 'farmer_price_alerts'
    and policyname not in (
      'Farmers read their own price alerts',
      'Farmers create their own price alerts',
      'Farmers update their own price alerts',
      'Farmers delete their own price alerts',
      'Admins read all farmer price alerts'
    );

  if v_extra_policies is not null then
    raise exception 'Unexpected RLS policies exist on public.farmer_price_alerts: %. Aborting without modifying policies.', v_extra_policies;
  end if;

  for v_pol in
    select * from (values
      (
        'Farmers read their own price alerts',
        'SELECT',
        'selectauth.uid=user_id',
        '',
        $p$create policy "Farmers read their own price alerts" on public.farmer_price_alerts for select to authenticated using ((select auth.uid()) = user_id)$p$
      ),
      (
        'Farmers create their own price alerts',
        'INSERT',
        '',
        'selectauth.uid=user_idandwatchlist_idisnullorexistsselect1fromfarmer_market_watchlistswwherew.id=watchlist_idandw.user_id=selectauth.uidandlast_triggered_report_idisnullandlast_triggered_atisnullandlast_acknowledged_atisnull',
        $p$create policy "Farmers create their own price alerts" on public.farmer_price_alerts for insert to authenticated with check ((select auth.uid()) = user_id and (watchlist_id is null or exists (select 1 from public.farmer_market_watchlists w where w.id = public.farmer_price_alerts.watchlist_id and w.user_id = (select auth.uid()))) and last_triggered_report_id is null and last_triggered_at is null and last_acknowledged_at is null)$p$
      ),
      (
        'Farmers update their own price alerts',
        'UPDATE',
        'selectauth.uid=user_id',
        'selectauth.uid=user_idandwatchlist_idisnullorexistsselect1fromfarmer_market_watchlistswwherew.id=watchlist_idandw.user_id=selectauth.uid',
        $p$create policy "Farmers update their own price alerts" on public.farmer_price_alerts for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id and (watchlist_id is null or exists (select 1 from public.farmer_market_watchlists w where w.id = public.farmer_price_alerts.watchlist_id and w.user_id = (select auth.uid()))))$p$
      ),
      (
        'Farmers delete their own price alerts',
        'DELETE',
        'selectauth.uid=user_id',
        '',
        $p$create policy "Farmers delete their own price alerts" on public.farmer_price_alerts for delete to authenticated using ((select auth.uid()) = user_id)$p$
      ),
      (
        'Admins read all farmer price alerts',
        'SELECT',
        'existsselect1fromadmin_accessaawhereaa.user_id=selectauth.uid',
        '',
        $p$create policy "Admins read all farmer price alerts" on public.farmer_price_alerts for select to authenticated using (exists (select 1 from public.admin_access aa where aa.user_id = (select auth.uid())))$p$
      )
    ) as t(pol_name, expected_cmd, expected_qual_norm, expected_wc_norm, create_sql)
  loop
    select cmd, roles, permissive, qual, with_check
    into v_existing
    from pg_policies
    where schemaname = 'public'
      and tablename = 'farmer_price_alerts'
      and policyname = v_pol.pol_name;

    if found then
      v_norm_qual := replace(replace(replace(replace(regexp_replace(lower(coalesce(v_existing.qual, '')), '[\s()]+', '', 'g'), '::text', ''), 'public.', ''), 'farmer_price_alerts.', ''), 'asuid', '');
      v_norm_wc   := replace(replace(replace(replace(regexp_replace(lower(coalesce(v_existing.with_check, '')), '[\s()]+', '', 'g'), '::text', ''), 'public.', ''), 'farmer_price_alerts.', ''), 'asuid', '');

      if v_existing.cmd = v_pol.expected_cmd
         and v_existing.permissive = 'PERMISSIVE'
         and v_existing.roles = array['authenticated']::name[]
         and v_norm_qual = v_pol.expected_qual_norm
         and v_norm_wc = v_pol.expected_wc_norm then
        raise notice 'Policy "%" on public.farmer_price_alerts already matches expected USING and WITH CHECK expressions; reusing.', v_pol.pol_name;
      else
        raise exception 'Policy "%" on public.farmer_price_alerts exists with conflicting definition (cmd=%, qual=%, with_check=%). Aborting.',
          v_pol.pol_name, v_existing.cmd, v_norm_qual, v_norm_wc;
      end if;
    else
      execute v_pol.create_sql;
      execute format('comment on policy %I on public.farmer_price_alerts is %L', v_pol.pol_name, 'created_by:supabase/market-intelligence-phase1.sql');
    end if;
  end loop;
end
$$;

commit;
