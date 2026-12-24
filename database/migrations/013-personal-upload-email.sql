-- M03. Add to the installed 012 ledger; never reinstall capture, replace credentials, or call the sender.
-- Rollout order: compatible notifier first, then this transaction, then the Admin UI. See docs/upload-notifications.md.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
LOCK TABLE public.materials IN SHARE ROW EXCLUSIVE MODE;
DO $pre$ BEGIN
  IF auth.uid() IS NOT NULL OR to_regclass('legalhub_console.upload_email_settings') IS NOT NULL OR
     EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace
       AND proname IN ('lh_my_upload_email','lh_set_my_upload_email')) OR
     EXISTS (SELECT FROM (VALUES
       ('legalhub_console.material_upload_alert()', '67d5783b1e3d60cd95c028ce682ea20a'),
       ('public.lh_upload_alert_plan(uuid)', '1c40a796fcf87a887f6495d3d9c4170b'),
       ('public.lh_upload_alert_claim(uuid,uuid)', 'e4f6c1e8b457b0733cb4479a4b42c233'),
       ('public.lh_upload_alert_ack(uuid,uuid,uuid,text)', 'a8bd7744f4bdfc9ab3c57ee357c31b8f'),
       ('legalhub_console.require_actor(uuid,boolean)', '8b1ee95927b63a61bdfa0ae5288ac982')
     ) x(sig,version) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(x.sig)
       WHERE md5(replace(p.prosrc,chr(13),'')) IS DISTINCT FROM x.version) OR
     NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.materials'::regclass AND tgname='lh_material_upload_alert'
       AND tgfoid='legalhub_console.material_upload_alert()'::regprocedure AND tgenabled IN ('O','A')) OR
     NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='legalhub_console.upload_alert_targets'::regclass
       AND conname='upload_alert_targets_outcome_check' AND contype='c' AND convalidated
       AND pg_get_constraintdef(oid) = 'CHECK ((outcome = ANY (ARRAY[''waiting''::text, ''accepted''::text, ''revoked''::text])))') THEN
    RAISE EXCEPTION 'Stop: expected the installed LegalHub capture/claim ledger and no prior personal settings migration. Inspect drift; do not replay 012.';
  END IF;
  IF EXISTS (SELECT FROM (VALUES ('anon'::name),('authenticated'::name)) r(n) WHERE
      has_schema_privilege(n,'legalhub_console','USAGE,CREATE') OR has_schema_privilege(n,'public','CREATE') OR
      has_function_privilege(n,'public.lh_upload_alert_claim(uuid,uuid)','EXECUTE') OR
      has_function_privilege(n,'public.lh_upload_alert_ack(uuid,uuid,uuid,text)','EXECUTE')) THEN
    RAISE EXCEPTION 'Stop: expected private mail ledger and service-only delivery operations.';
  END IF;
END $pre$;

CREATE TABLE legalhub_console.upload_email_settings (
  admin_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
ALTER TABLE legalhub_console.upload_email_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON legalhub_console.upload_email_settings FROM PUBLIC,anon,authenticated,service_role;
-- Missing setting and pre-migration targets share the same default: enabled, revision 0.
ALTER TABLE legalhub_console.upload_alert_targets
  ADD COLUMN mail_revision integer NOT NULL DEFAULT 0,
  DROP CONSTRAINT upload_alert_targets_outcome_check,
  ADD CONSTRAINT upload_alert_targets_outcome_check CHECK (outcome IN ('waiting','accepted','revoked','paused'));
CREATE INDEX upload_alert_waiting_by_admin ON legalhub_console.upload_alert_targets(admin_id) WHERE outcome='waiting';

CREATE FUNCTION public.lh_my_upload_email(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM legalhub_console.require_actor(p_actor,false);
  RETURN coalesce((SELECT jsonb_build_object('enabled',s.enabled,'revision',s.revision)
    FROM legalhub_console.upload_email_settings s WHERE s.admin_id=auth.uid()),
    jsonb_build_object('enabled',true,'revision',0));
END $$;

CREATE FUNCTION public.lh_set_my_upload_email(p_actor uuid,p_enabled boolean,p_expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE me uuid:=auth.uid(); saved legalhub_console.upload_email_settings%ROWTYPE;
BEGIN
  -- p_actor pins the reviewed session; it is NOT a target selector. All row ownership comes from auth.uid().
  PERFORM legalhub_console.require_actor(p_actor,false);
  IF p_enabled IS NULL OR p_expected_revision IS NULL OR p_expected_revision<0 THEN
    RAISE EXCEPTION 'Choose a current email setting.' USING ERRCODE='22023';
  END IF;
  INSERT INTO legalhub_console.upload_email_settings(admin_id) VALUES(me) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT saved FROM legalhub_console.upload_email_settings WHERE admin_id=me FOR UPDATE;
  IF saved.revision<>p_expected_revision THEN RAISE EXCEPTION 'Setting changed; reload.' USING ERRCODE='40001'; END IF;
  IF saved.enabled<>p_enabled THEN
    UPDATE legalhub_console.upload_email_settings SET enabled=p_enabled,revision=revision+1
      WHERE admin_id=me RETURNING * INTO STRICT saved;
    IF NOT saved.enabled THEN
      -- End old retries permanently. Keep any lease/attempt evidence: a send already in flight may still acknowledge.
      UPDATE legalhub_console.upload_alert_targets SET outcome='paused' WHERE admin_id=me AND outcome='waiting';
    END IF;
    INSERT INTO legalhub_console.changes(actor_id,subject_id,action) VALUES(me,me,'upload_email.changed');
  END IF;
  RETURN jsonb_build_object('enabled',saved.enabled,'revision',saved.revision);
END $$;
REVOKE ALL ON FUNCTION public.lh_my_upload_email(uuid), public.lh_set_my_upload_email(uuid,boolean,integer)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.lh_my_upload_email(uuid), public.lh_set_my_upload_email(uuid,boolean,integer) TO authenticated;

CREATE OR REPLACE FUNCTION legalhub_console.material_upload_alert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $$ BEGIN
 INSERT INTO legalhub_console.upload_alerts(material_id,title,course) VALUES(NEW.id,
   left(regexp_replace(coalesce(nullif(btrim(NEW.material_name),''),NEW.file_name,'Material'),'[[:cntrl:]]+',' ','g'),240),
   left(regexp_replace(coalesce(NEW.course,''),'[[:cntrl:]]+',' ','g'),120));
 -- Capture ids, not profile addresses. Future appointments do not inherit the old notification.
 INSERT INTO legalhub_console.upload_alert_targets(material_id,admin_id,mail_revision,outcome)
 SELECT NEW.id,u.id,coalesce(s.revision,0),CASE WHEN s.enabled IS FALSE THEN 'paused' ELSE 'waiting' END
 FROM public.users u LEFT JOIN legalhub_console.upload_email_settings s ON s.admin_id=u.id WHERE u.is_admin IS TRUE;
 IF NOT EXISTS(SELECT FROM legalhub_console.upload_alert_targets WHERE material_id=NEW.id AND outcome='waiting') THEN
   UPDATE legalhub_console.upload_alerts SET next_attempt_at=NULL WHERE material_id=NEW.id;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.lh_upload_alert_plan(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM legalhub_console.upload_alerts WHERE material_id=p_id) THEN RETURN NULL; END IF;
 RETURN (SELECT jsonb_build_object('total',count(*),'accepted',count(*) FILTER(WHERE outcome='accepted'),'revoked',count(*) FILTER(WHERE outcome='revoked'),
   'paused',count(*) FILTER(WHERE outcome='paused'),
   'waiting',coalesce(jsonb_agg(admin_id ORDER BY admin_id) FILTER(WHERE outcome='waiting'),'[]'::jsonb)) FROM legalhub_console.upload_alert_targets WHERE material_id=p_id);
END $$;

CREATE OR REPLACE FUNCTION public.lh_upload_alert_claim(p_id uuid,p_admin uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $$
DECLARE t legalhub_console.upload_alert_targets%ROWTYPE; dest text; fingerprint bytea; token uuid; ts timestamptz:=clock_timestamp(); BEGIN
 SELECT * INTO t FROM legalhub_console.upload_alert_targets WHERE material_id=p_id AND admin_id=p_admin FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('state','unknown'); END IF;
 IF t.outcome<>'waiting' THEN RETURN jsonb_build_object('state',t.outcome); END IF;
 IF NOT EXISTS(SELECT FROM public.users WHERE id=p_admin AND is_admin IS TRUE) THEN
  UPDATE legalhub_console.upload_alert_targets SET outcome='revoked',lease=NULL,lease_until=NULL WHERE material_id=p_id AND admin_id=p_admin;
  RETURN jsonb_build_object('state','revoked'); END IF;
 -- A concurrent capture might not have been visible to the pause operation. Its old revision still cannot send,
 -- even after a quick resume. This final decision runs under the existing target row lock, before giving out a lease.
 IF NOT coalesce((SELECT s.enabled AND s.revision=t.mail_revision FROM legalhub_console.upload_email_settings s
   WHERE s.admin_id=p_admin), t.mail_revision=0) THEN
   UPDATE legalhub_console.upload_alert_targets SET outcome='paused' WHERE material_id=p_id AND admin_id=p_admin;
   RETURN jsonb_build_object('state','paused');
 END IF;
 SELECT btrim(a.email) INTO dest FROM auth.users a WHERE a.id=p_admin AND a.email_confirmed_at IS NOT NULL AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until<=ts);
 IF dest IS NULL OR dest !~ '^[^[:space:],;<>@]+@[^[:space:],;<>@]+$' THEN RETURN jsonb_build_object('state','recipient_unavailable'); END IF;
 fingerprint:=sha256(convert_to(dest,'UTF8'));
 -- Resend's idempotency window is 24h. Do not resend an ambiguous old attempt or change its address.
 IF t.first_attempt_at<=ts-interval '23 hours' OR (t.address_hash IS NOT NULL AND t.address_hash<>fingerprint) THEN RETURN jsonb_build_object('state','reconcile'); END IF;
 IF t.lease_until>ts THEN RETURN jsonb_build_object('state','busy'); END IF;
 token:=gen_random_uuid();
 UPDATE legalhub_console.upload_alert_targets SET first_attempt_at=coalesce(first_attempt_at,ts),address_hash=fingerprint,lease=token,lease_until=ts+interval '90 seconds' WHERE material_id=p_id AND admin_id=p_admin;
 RETURN (SELECT jsonb_build_object('state','send','lease',token,'address',dest,'title',e.title,'course',e.course) FROM legalhub_console.upload_alerts e WHERE e.material_id=p_id);
END $$;

-- Never discard a real provider receipt for an already-issued lease, even if its admin paused in the meantime.
CREATE OR REPLACE FUNCTION public.lh_upload_alert_ack(p_id uuid,p_admin uuid,p_lease uuid,p_provider_id text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $$ BEGIN
 IF p_provider_id IS NULL OR p_provider_id !~ '^[A-Za-z0-9_-]{1,160}$' THEN RETURN false; END IF;
 UPDATE legalhub_console.upload_alert_targets SET outcome='accepted',accepted_at=clock_timestamp(),provider_id=p_provider_id,lease=NULL,lease_until=NULL
 WHERE material_id=p_id AND admin_id=p_admin AND lease=p_lease AND outcome IN ('waiting','paused'); RETURN FOUND;
END $$;

-- CREATE OR REPLACE preserves the service-only ACLs. No new trigger, job, sender or credential.
DO $verify$ BEGIN
  IF EXISTS (SELECT FROM (VALUES ('anon'::name),('authenticated'::name)) r(n) WHERE
    has_any_column_privilege(n,'legalhub_console.upload_email_settings','SELECT,INSERT,UPDATE,REFERENCES') OR
    has_table_privilege(n,'legalhub_console.upload_email_settings','DELETE,TRUNCATE,TRIGGER,MAINTAIN') OR
    has_function_privilege(n,'public.lh_upload_alert_plan(uuid)','EXECUTE') OR
    has_function_privilege(n,'public.lh_upload_alert_claim(uuid,uuid)','EXECUTE') OR
    has_function_privilege(n,'public.lh_upload_alert_ack(uuid,uuid,uuid,text)','EXECUTE')) OR
    has_function_privilege('anon','public.lh_my_upload_email(uuid)','EXECUTE') OR
    has_function_privilege('anon','public.lh_set_my_upload_email(uuid,boolean,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected access to mail settings or private delivery operations. Nothing installed.';
  END IF;
END $verify$;
NOTIFY pgrst, 'reload schema';
COMMIT;
