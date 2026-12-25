-- M04 · Activity history. Candidate: SQL first, then the matching r2-presign, then the page.
-- No backfill, real test action, mail, or R2 call. Run once only after separate rollout approval.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '30s';
DO $pre$ BEGIN
  IF auth.uid() IS NOT NULL OR to_regprocedure('public.lh_set_my_upload_email(uuid,boolean,integer)') IS NULL OR
     to_regprocedure('public.lh_owner_admin_emails(uuid)') IS NULL OR EXISTS (
       SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('lh_admin_activity','lh_checked_material_removal')) OR
     EXISTS (SELECT FROM pg_attribute WHERE attrelid='legalhub_console.changes'::regclass AND attname='details_recorded' AND NOT attisdropped)
  THEN RAISE EXCEPTION 'Expected 013 and no existing 014. Inspect the installation; do not replay migrations.'; END IF;
  -- The two existing catalogue writers below are preserved except for the name added to their audit insert.
  IF EXISTS (SELECT FROM (VALUES
    ('public.lh_write_course(uuid,text,uuid,integer,text,text,uuid,integer,text,text,text)','5407b57fbe2629590bba597157d37a70'),
    ('public.lh_write_curriculum(uuid,text,uuid,integer,text,text,text)','e9b3ab54b93ce734b165e1e42b281a5c'),
    ('legalhub_console.require_actor(uuid,boolean)','8b1ee95927b63a61bdfa0ae5288ac982')
  ) v(sig,h) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(v.sig) WHERE md5(replace(p.prosrc,chr(13),'')) IS DISTINCT FROM v.h)
  OR EXISTS (SELECT FROM pg_class WHERE oid IN ('public.users'::regclass,'public.materials'::regclass,
    'public.academic_term'::regclass,'legalhub_console.changes'::regclass) AND NOT relrowsecurity)
  OR has_any_column_privilege('anon','public.materials','INSERT,UPDATE')
  OR NOT has_table_privilege('authenticated','public.materials','UPDATE')
  OR EXISTS (SELECT FROM (VALUES ('authenticated'::name),('anon'::name)) w(r) WHERE
    has_schema_privilege(r,'legalhub_console','USAGE,CREATE') OR has_schema_privilege(r,'public','CREATE') OR
    has_any_column_privilege(r,'legalhub_console.changes','SELECT,INSERT,UPDATE') OR
    has_table_privilege(r,'legalhub_console.changes','DELETE,TRUNCATE,TRIGGER') OR
    has_table_privilege(r,'public.materials','DELETE,TRUNCATE,TRIGGER') OR has_column_privilege(r,'public.users','is_admin','UPDATE') OR
    has_any_column_privilege(r,'public.users','INSERT') OR has_table_privilege(r,'public.users','DELETE,TRUNCATE,TRIGGER'))
  THEN RAISE EXCEPTION 'Audit writers or permissions differ from the reviewed baseline. No changes installed.'; END IF;
END $pre$;

-- The activation boundary is the capture trigger, not a client timestamp or a first page visit.
-- Pre-install inserts remain false and untouched. Only newly captured supported events enter the feed.
ALTER TABLE legalhub_console.changes
  ADD COLUMN details_recorded boolean NOT NULL DEFAULT false,
  ADD COLUMN actor_email text, ADD COLUMN actor_username text, ADD COLUMN subject_label text,
  ALTER COLUMN subject_id DROP NOT NULL,
  ADD CONSTRAINT lh_activity_subject CHECK (subject_id IS NOT NULL OR action IN ('calendar.publish','calendar.update'));

-- Only deliberately supported actions enter this read projection. The ledger is not a public directory.
CREATE FUNCTION legalhub_console.activity_group(code text) RETURNS text LANGUAGE sql IMMUTABLE STRICT
SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN code IN ('material.approve','material.edit','material.reject','material.delete',
    'calendar.publish','calendar.update','curriculum.add','curriculum.edit','curriculum.delete',
    'course.add','course.edit','course.archive','course.restore','course.delete',
    'admin.grant','admin.revoke','upload_email.changed') THEN split_part(code,'.',1) END;
$$;
CREATE INDEX lh_activity_time ON legalhub_console.changes(at DESC,id DESC) WHERE details_recorded;
CREATE INDEX lh_activity_group_time ON legalhub_console.changes(legalhub_console.activity_group(action),at DESC,id DESC) WHERE details_recorded;
CREATE FUNCTION legalhub_console.activity_identity() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$ BEGIN
  SELECT left(nullif(btrim(a.email),''),320),left(nullif(btrim(u.username),''),120)
    INTO NEW.actor_email,NEW.actor_username FROM public.users u LEFT JOIN auth.users a
    ON a.id=u.id AND a.email_confirmed_at IS NOT NULL AND a.deleted_at IS NULL WHERE u.id=NEW.actor_id;
  NEW.details_recorded:=true;
  NEW.subject_label:=left(nullif(btrim(NEW.subject_label),''),320);
  RETURN NEW;
END $$;
CREATE TRIGGER lh_activity_identity BEFORE INSERT ON legalhub_console.changes FOR EACH ROW
  WHEN (legalhub_console.activity_group(NEW.action) IS NOT NULL) EXECUTE FUNCTION legalhub_console.activity_identity();

CREATE FUNCTION legalhub_console.activity_material_update() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$ DECLARE code text; me uuid:=auth.uid(); BEGIN
  IF me IS NULL THEN RETURN NULL; END IF; -- do not attribute operator maintenance to an admin
  IF OLD.status='pending' AND NEW.status='approved' THEN code:='material.approve';
  ELSIF NEW.status IN ('pending','approved') AND NEW.status=OLD.status AND
    ROW(NEW.material_name,NEW.file_name,NEW.level,NEW.semester,NEW.course) IS DISTINCT FROM
    ROW(OLD.material_name,OLD.file_name,OLD.level,OLD.semester,OLD.course) THEN code:='material.edit';
  ELSE RETURN NULL; END IF;
  PERFORM legalhub_console.require_actor(me,false);
  INSERT INTO legalhub_console.changes(actor_id,subject_id,action,subject_label)
    VALUES(me,NEW.id,code,coalesce(nullif(btrim(NEW.material_name),''),NEW.file_name));
  RETURN NULL;
END $$;
CREATE TRIGGER lh_activity_material_update AFTER UPDATE OF status,material_name,file_name,level,semester,course ON public.materials
  FOR EACH ROW EXECUTE FUNCTION legalhub_console.activity_material_update();

CREATE FUNCTION legalhub_console.activity_calendar() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$ DECLARE me uuid:=auth.uid(); BEGIN
  IF me IS NULL THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' AND ROW(OLD.session_year,OLD.semester,OLD.semester_start,OLD.exam_start,OLD.exam_end) IS NOT DISTINCT FROM
    ROW(NEW.session_year,NEW.semester,NEW.semester_start,NEW.exam_start,NEW.exam_end) THEN RETURN NULL; END IF;
  PERFORM legalhub_console.require_actor(me,false);
  INSERT INTO legalhub_console.changes(actor_id,subject_id,action,subject_label) VALUES(me,NULL,
    CASE WHEN TG_OP='INSERT' THEN 'calendar.publish' ELSE 'calendar.update' END,
    format('%s/%s · %s semester · revision %s',NEW.session_year,NEW.session_year+1,CASE NEW.semester WHEN 1 THEN 'First' ELSE 'Second' END,NEW.revision));
  RETURN NULL;
END $$;
CREATE TRIGGER lh_activity_calendar AFTER INSERT OR UPDATE ON public.academic_term FOR EACH ROW EXECUTE FUNCTION legalhub_console.activity_calendar();

-- The RPC is callable ONLY by the trusted storage service. It passes getUser().id, never body.actor.
-- Check once BEFORE R2 (including SQL readiness); finish only AFTER the DeleteObject acknowledgement.
-- No DB lock spans the external request. Recheck the role, exact row and sole reference on both calls.
CREATE FUNCTION public.lh_checked_material_removal(p_actor uuid,p_material uuid,p_key text,p_uploader uuid,p_status text,p_finish boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m public.materials%ROWTYPE; parts text[]:=string_to_array(p_key,'/'); BEGIN
  PERFORM FROM public.users u JOIN auth.users a ON a.id=u.id WHERE u.id=p_actor AND u.is_admin IS TRUE
    AND a.email_confirmed_at IS NOT NULL AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until<=now()) FOR SHARE OF u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current admin required.' USING ERRCODE='42501'; END IF;
  IF p_finish IS NULL OR p_uploader IS NULL OR p_status IS NULL OR p_status NOT IN ('pending','approved') OR
    cardinality(parts) IS DISTINCT FROM 3 OR parts[1]<>'materials' OR parts[2]<>p_uploader::text OR parts[3] IN ('','.','..')
    THEN RAISE EXCEPTION 'Invalid material reference.' USING ERRCODE='22023'; END IF;
  SELECT * INTO m FROM public.materials WHERE id=p_material AND storage_path=p_key AND uploaded_by=p_uploader AND status=p_status FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT FROM public.materials WHERE storage_path=p_key AND id<>p_material)
    THEN RAISE EXCEPTION 'Material reference changed.' USING ERRCODE='40001'; END IF;
  IF p_finish THEN
    DELETE FROM public.materials WHERE id=m.id AND storage_path=m.storage_path AND uploaded_by=m.uploaded_by AND status=m.status RETURNING * INTO STRICT m;
    INSERT INTO legalhub_console.changes(actor_id,subject_id,action,subject_label) VALUES(p_actor,m.id,
      CASE m.status WHEN 'pending' THEN 'material.reject' ELSE 'material.delete' END,coalesce(nullif(btrim(m.material_name),''),m.file_name));
  END IF;
  RETURN m.id;
END $$;

-- Catalogue writes already audit in their mutation transaction. Keep one event and preserve deleted names.

CREATE OR REPLACE FUNCTION public.lh_write_curriculum(p_actor uuid,p_action text,p_id uuid,p_revision integer,p_name text,p_description text,p_phrase text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE old legalhub_console.curricula%ROWTYPE; label text:=btrim(p_name); note text:=btrim(coalesce(p_description,'')); cid uuid; BEGIN
 PERFORM legalhub_console.require_actor(p_actor,false); PERFORM pg_advisory_xact_lock(1751326952,9);
 IF p_action IS NULL OR p_action NOT IN ('add','edit','delete') THEN RAISE EXCEPTION 'Unknown curriculum action.' USING ERRCODE='22023'; END IF;
 IF p_action<>'delete' AND (label IS NULL OR length(label) NOT BETWEEN 1 AND 100 OR label ~ '[[:cntrl:]]' OR length(note)>400) THEN RAISE EXCEPTION 'Check curriculum name and description.' USING ERRCODE='22023'; END IF;
 IF p_action='add' THEN
  IF p_id IS NOT NULL OR p_revision IS DISTINCT FROM 0 OR p_phrase IS DISTINCT FROM 'i add '||label THEN RAISE EXCEPTION 'Review the new curriculum and type the exact phrase.' USING ERRCODE='22023'; END IF;
  INSERT INTO legalhub_console.curricula(name,description) VALUES(label,note) RETURNING id INTO cid;
 ELSE
  SELECT * INTO old FROM legalhub_console.curricula WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR old.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Curriculum changed. Reload.' USING ERRCODE='40001'; END IF;
  IF p_phrase IS DISTINCT FROM 'i '||p_action||' '||old.name THEN RAISE EXCEPTION 'Typed curriculum confirmation does not match.' USING ERRCODE='22023'; END IF; cid:=old.id;
  IF p_action='edit' THEN UPDATE legalhub_console.curricula SET name=label,description=note,revision=revision+1 WHERE id=cid;
  ELSE IF EXISTS(SELECT FROM legalhub_console.course_listings WHERE curriculum_id=cid) THEN RAISE EXCEPTION 'Move the assigned courses first. Nothing was deleted.' USING ERRCODE='23503'; END IF;
   DELETE FROM legalhub_console.curricula WHERE id=cid; END IF;
 END IF;
 IF p_action NOT IN ('add','edit') THEN label:=old.name; END IF;
 INSERT INTO legalhub_console.changes(actor_id,subject_id,action,subject_label) VALUES(auth.uid(),cid,'curriculum.'||p_action,label);
 RETURN cid; END $$;

CREATE OR REPLACE FUNCTION public.lh_write_course(p_actor uuid,p_action text,p_id uuid,p_revision integer,p_level text,p_semester text,p_curriculum uuid,p_curriculum_revision integer,p_name text,p_code text,p_phrase text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE old record; label text:=btrim(p_name); cc text:=btrim(coalesce(p_code,'')); cid uuid; key text; currev integer; BEGIN
 PERFORM legalhub_console.require_actor(p_actor,false); PERFORM pg_advisory_xact_lock(1751326952,9);
 IF p_action IS NULL OR p_action NOT IN ('add','edit','archive','restore','delete') OR p_level IS NULL OR p_level NOT IN ('100L','200L','300L','400L','500L') OR p_semester IS NULL OR p_semester NOT IN ('first','second') THEN RAISE EXCEPTION 'Check course action and semester.' USING ERRCODE='22023'; END IF;
 IF p_action<>'add' THEN
  SELECT c.name,s.* INTO old FROM public.courses c JOIN legalhub_console.course_listings s ON s.course_id=c.id WHERE c.id=p_id AND c.level=p_level AND c.semester=p_semester FOR UPDATE OF c,s;
  IF NOT FOUND OR old.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Course changed. Reload.' USING ERRCODE='40001'; END IF; cid:=p_id;
  IF p_phrase IS DISTINCT FROM 'i '||p_action||' '||old.name THEN RAISE EXCEPTION 'Typed course confirmation does not match.' USING ERRCODE='22023'; END IF;
 ELSIF p_id IS NOT NULL OR p_revision IS DISTINCT FROM 0 OR p_phrase IS DISTINCT FROM 'i add '||label THEN RAISE EXCEPTION 'Review the new course and type the exact phrase.' USING ERRCODE='22023'; END IF;
 IF p_action IN ('add','edit') THEN
  IF label IS NULL OR length(label) NOT BETWEEN 1 AND 120 OR label ~ '[[:cntrl:]]' OR lower(label) IN ('all','relevant materials') OR lower(label) LIKE 'lh-course-%' OR length(cc)>32 OR cc ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Check course name and code.' USING ERRCODE='22023'; END IF;
  SELECT revision INTO currev FROM legalhub_console.curricula WHERE id=p_curriculum FOR SHARE;
  IF NOT FOUND OR currev IS DISTINCT FROM p_curriculum_revision THEN RAISE EXCEPTION 'Choose a current curriculum. Reload if it changed.' USING ERRCODE='40001'; END IF;
  IF EXISTS(SELECT FROM public.courses c JOIN legalhub_console.course_listings s ON s.course_id=c.id WHERE c.level=p_level AND c.semester=p_semester AND s.curriculum_id=p_curriculum AND lower(c.name)=lower(label) AND c.id IS DISTINCT FROM p_id) THEN RAISE EXCEPTION 'This course is already in that curriculum and semester.' USING ERRCODE='23505'; END IF;
  IF p_action='add' THEN
   INSERT INTO public.courses(name,code,level,semester) VALUES(label,cc,p_level,p_semester) RETURNING id INTO cid; key:=label;
   IF EXISTS(SELECT FROM legalhub_console.course_listings s JOIN public.courses c ON c.id=s.course_id WHERE c.level=p_level AND c.semester=p_semester AND lower(s.material_key)=lower(key)) OR EXISTS(SELECT FROM legalhub_console.retired_course_keys WHERE level=p_level AND semester=p_semester AND key_lower=lower(key)) THEN key:='lh-course-'||cid::text; END IF;
   INSERT INTO legalhub_console.course_listings(course_id,curriculum_id,slug,material_key) VALUES(cid,p_curriculum,'course-'||replace(cid::text,'-',''),key);
  ELSE UPDATE public.courses SET name=label,code=cc WHERE id=cid; UPDATE legalhub_console.course_listings SET curriculum_id=p_curriculum,revision=revision+1 WHERE course_id=cid; END IF;
 ELSIF p_action IN ('archive','restore') THEN
  IF old.archived=(p_action='archive') THEN RAISE EXCEPTION 'Listing state changed.' USING ERRCODE='40001'; END IF;
  UPDATE legalhub_console.course_listings SET archived=(p_action='archive'),revision=revision+1 WHERE course_id=cid;
 ELSE
  IF old.authored OR EXISTS(SELECT FROM public.course_case_links WHERE course_id=cid) OR EXISTS(SELECT FROM public.materials m WHERE m.catalog_course_id=cid OR (lower(btrim(m.course))=lower(old.material_key) AND (m.level IS NULL OR m.level=p_level) AND (m.semester IS NULL OR m.semester IN ('all',p_semester)))) THEN RAISE EXCEPTION 'Referenced course. Archive instead; no material or case link was deleted.' USING ERRCODE='23503'; END IF;
  IF EXISTS(SELECT FROM pg_constraint WHERE contype='f' AND confrelid='public.courses'::regclass AND confdeltype NOT IN ('a','r')) THEN RAISE EXCEPTION 'Course references changed. Review deletion first.' USING ERRCODE='23503'; END IF;
  INSERT INTO legalhub_console.retired_course_keys VALUES(p_level,p_semester,lower(old.material_key));
  DELETE FROM legalhub_console.course_listings WHERE course_id=cid; DELETE FROM public.courses WHERE id=cid;
 END IF;
 IF p_action NOT IN ('add','edit') THEN label:=old.name; END IF;
 INSERT INTO legalhub_console.changes(actor_id,subject_id,action,subject_label) VALUES(auth.uid(),cid,'course.'||p_action,format('%s · %s / %s semester',label,p_level,p_semester));
 RETURN cid; END $$;

-- No mutation. The UI uses POST; set the transaction-local PostgREST no-store response header.
-- A tied timestamp is ordered by id. Keep full PostgreSQL timestamp precision in the cursor.
CREATE FUNCTION public.lh_admin_activity(p_category text DEFAULT NULL,p_before_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,p_limit integer DEFAULT 20) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$ DECLARE me uuid:=auth.uid(); answer jsonb; BEGIN
  PERFORM FROM public.users u JOIN auth.users a ON a.id=u.id WHERE u.id=me AND u.is_admin IS TRUE
    AND a.email_confirmed_at IS NOT NULL AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until<=now()) FOR SHARE OF u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Administrator access required.' USING ERRCODE='42501'; END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR (p_before_at IS NULL)<>(p_before_id IS NULL) OR
    p_category NOT IN ('material','calendar','curriculum','course','admin','upload_email') THEN
    RAISE EXCEPTION 'Invalid activity filter or cursor.' USING ERRCODE='22023'; END IF;
  PERFORM set_config('response.headers','[{"Cache-Control":"private, no-store"}]',true);
  WITH candidates AS MATERIALIZED (
    SELECT c.* FROM legalhub_console.changes c WHERE c.details_recorded AND legalhub_console.activity_group(c.action) IS NOT NULL AND
      (p_category IS NULL OR legalhub_console.activity_group(c.action)=p_category) AND
      (p_before_at IS NULL OR (c.at,c.id)<(p_before_at,p_before_id)) ORDER BY c.at DESC,c.id DESC LIMIT p_limit+1
  ), page AS (SELECT * FROM candidates ORDER BY at DESC,id DESC LIMIT p_limit)
  SELECT jsonb_build_object('viewer',me,'more',(SELECT count(*)>p_limit FROM candidates),'rows',coalesce(jsonb_agg(jsonb_build_object(
    'id',c.id,'at',c.at,'action',c.action,'snapshot',c.details_recorded,
    'username',c.actor_username,'email',c.actor_email,
    'actor_ref',right(c.actor_id::text,8),
    'item',CASE WHEN c.action IN ('admin.grant','admin.revoke') THEN 'Member account · target identity private'
                WHEN c.action='upload_email.changed' THEN 'Personal upload-email setting' ELSE c.subject_label END,
    'item_id',CASE WHEN legalhub_console.activity_group(c.action) IN ('material','course','curriculum') THEN c.subject_id END
  ) ORDER BY c.at DESC,c.id DESC),'[]'::jsonb)) INTO answer FROM page c;
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION legalhub_console.activity_group(text),legalhub_console.activity_identity(),
  legalhub_console.activity_material_update(),legalhub_console.activity_calendar(),
  public.lh_checked_material_removal(uuid,uuid,text,uuid,text,boolean), public.lh_admin_activity(text,timestamptz,uuid,integer)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.lh_checked_material_removal(uuid,uuid,text,uuid,text,boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.lh_admin_activity(text,timestamptz,uuid,integer) TO authenticated;
DO $acl$ BEGIN
  IF has_function_privilege('anon','public.lh_admin_activity(text,timestamptz,uuid,integer)','EXECUTE') OR
     EXISTS (SELECT FROM (VALUES('anon'::name),('authenticated'::name)) w(r) WHERE
       has_function_privilege(r,'public.lh_checked_material_removal(uuid,uuid,text,uuid,text,boolean)','EXECUTE') OR
       has_any_column_privilege(r,'legalhub_console.changes','SELECT,INSERT,UPDATE')) THEN
    RAISE EXCEPTION 'Unexpected inherited activity privileges. Rolling back.'; END IF;
END $acl$;
NOTIFY pgrst,'reload schema';
COMMIT;
