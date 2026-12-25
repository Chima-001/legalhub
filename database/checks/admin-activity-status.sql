-- Metadata only. No event rows, account details, R2 calls, test actions or writes.
WITH api AS (
 SELECT to_regprocedure('public.lh_admin_activity(text,timestamp with time zone,uuid,integer)') AS reader,
        to_regprocedure('public.lh_checked_material_removal(uuid,uuid,text,uuid,text,boolean)') AS finisher
), ready AS (
 SELECT reader IS NOT NULL AND finisher IS NOT NULL AND
   (SELECT count(*)=2 FROM pg_proc WHERE oid IN (reader,finisher) AND prosecdef AND provolatile='v'
     AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp']) AND
   has_function_privilege('authenticated',reader,'EXECUTE') AND NOT has_function_privilege('anon',reader,'EXECUTE') AND
   has_function_privilege('service_role',finisher,'EXECUTE') AND NOT EXISTS (
     SELECT FROM (VALUES ('anon'::name),('authenticated'::name)) roles(r) WHERE
       has_function_privilege(r,finisher,'EXECUTE') OR has_schema_privilege(r,'legalhub_console','USAGE,CREATE') OR
       has_any_column_privilege(r,'legalhub_console.changes','SELECT,INSERT,UPDATE') OR
       has_table_privilege(r,'legalhub_console.changes','DELETE,TRUNCATE,TRIGGER') OR has_table_privilege(r,'public.materials','DELETE')) AND
   (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass('legalhub_console.changes')) AND
   -- Distinguish the forward-only installation from the older, unshipped all-records draft.
   (SELECT count(*)=2 FROM pg_index i WHERE i.indrelid=to_regclass('legalhub_console.changes') AND
     i.indexrelid IN (to_regclass('legalhub_console.lh_activity_time'),to_regclass('legalhub_console.lh_activity_group_time')) AND
     i.indisready AND i.indisvalid AND pg_get_expr(i.indpred,i.indrelid)='details_recorded') AND
   (SELECT count(*)=4 FROM pg_attribute WHERE attrelid=to_regclass('legalhub_console.changes') AND NOT attisdropped AND
     attname IN ('actor_email','actor_username','subject_label','details_recorded')) AND
   (SELECT count(*)=3 FROM (VALUES ('legalhub_console.changes','lh_activity_identity','legalhub_console.activity_identity()'),
      ('public.materials','lh_activity_material_update','legalhub_console.activity_material_update()'),
      ('public.academic_term','lh_activity_calendar','legalhub_console.activity_calendar()')) w(rel,trg,fn)
     JOIN pg_trigger t ON t.tgrelid=to_regclass(w.rel) AND t.tgname=w.trg AND t.tgfoid=to_regprocedure(w.fn)
       AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')) AS ok FROM api
)
SELECT CASE WHEN ok THEN 'ADMIN ACTIVITY SQL READY' ELSE 'STOP: REVIEW ACTIVITY SCHEMA' END AS activity_db_status FROM ready;
