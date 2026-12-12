-- Use the same schema resolution as the API. Never cascade to unrelated tables.
SET LOCAL lock_timeout = '5s';
DO $reset$
DECLARE
  app_schema text;
  names text[] := ARRAY[
    'notification_deliveries','notifications','monitored_events','daily_summaries',
    'project_notification_rules','notification_preferences','task_dependencies',
    'task_action_requests','deadline_requests','task_reviews','task_work_logs',
    'task_comments','activity_logs','tracker_invitations','tasks','project_nodes',
    'project_members','projects','auth_sessions'
  ];
  item text;
  qualified text;
  targets text[] := '{}';
  remaining boolean;
  admin_id uuid;
  admin_hash text;
BEGIN
  SELECT n.nspname INTO app_schema FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.oid=to_regclass('users') AND c.relkind IN ('r','p');
  IF app_schema IS NULL THEN
    RAISE EXCEPTION 'Cannot find HUMORA users table. Search path: %', current_setting('search_path');
  END IF;
  LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;
  IF (SELECT count(*) FROM users WHERE 'admin'=ANY(workspace_roles)) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one workspace admin. No data cleared.';
  END IF;
  SELECT id,password_hash INTO admin_id,admin_hash FROM users WHERE 'admin'=ANY(workspace_roles);
  IF nullif(admin_hash,'') IS NULL THEN
    RAISE EXCEPTION 'Admin has no password. No data cleared.';
  END IF;
  FOREACH item IN ARRAY names LOOP
    qualified := format('%I.%I',app_schema,item);
    IF to_regclass(item) IS DISTINCT FROM to_regclass(qualified) THEN
      RAISE EXCEPTION 'Table % resolves outside schema %. Reset cancelled.',item,app_schema;
    ELSIF to_regclass(qualified) IS NOT NULL THEN
      targets := array_append(targets,qualified);
    ELSIF item IN ('projects','tasks') THEN
      RAISE EXCEPTION 'Required HUMORA table % is missing. Reset cancelled.',qualified;
    ELSE
      RAISE NOTICE 'Skipping absent table %',qualified;
    END IF;
  END LOOP;
  EXECUTE 'TRUNCATE TABLE ' || array_to_string(targets,', ');
  DELETE FROM users WHERE id <> admin_id;
  IF (SELECT count(*) FROM users) <> 1 OR NOT EXISTS (
    SELECT 1 FROM users WHERE id=admin_id AND password_hash=admin_hash AND 'admin'=ANY(workspace_roles)
  ) THEN
    RAISE EXCEPTION 'Admin verification failed. Reset cancelled.';
  END IF;
  FOREACH qualified IN ARRAY targets LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)',qualified) INTO remaining;
    IF remaining THEN
      RAISE EXCEPTION 'Reset verification failed for %',qualified;
    END IF;
  END LOOP;
  RAISE NOTICE 'Verified % empty tables in schema %',cardinality(targets),app_schema;
END
$reset$;
