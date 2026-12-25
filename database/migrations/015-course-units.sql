-- Course units on the existing listing. No guessed values or historic row rewrite.
BEGIN;
SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';
ALTER TABLE legalhub_console.course_listings ADD COLUMN units numeric CHECK (units > 0 AND units=trunc(units) AND units NOT IN ('NaN'::numeric,'Infinity'::numeric));
CREATE OR REPLACE FUNCTION public.lh_course_list(p_level text,p_semester text,p_include_archived boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ BEGIN
 IF auth.uid() IS NULL OR (p_include_archived AND NOT EXISTS(SELECT FROM public.users WHERE id=auth.uid() AND is_admin IS TRUE)) THEN RAISE EXCEPTION 'Not authorized.' USING ERRCODE='42501'; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'level',c.level,'semester',c.semester,'slug',s.slug,'name',c.name,'code',coalesce(c.code,''),'key',s.material_key,'archived',s.archived,'revision',s.revision,'units',s.units::text,'curriculum_id',k.id,'curriculum_name',k.name)
 ORDER BY c.level,c.semester,s.position,lower(k.name),lower(c.name),c.id),'[]'::jsonb)
 FROM public.courses c JOIN legalhub_console.course_listings s ON s.course_id=c.id LEFT JOIN legalhub_console.curricula k ON k.id=s.curriculum_id
 WHERE (p_level IS NULL OR c.level=p_level) AND (p_semester IS NULL OR c.semester=p_semester) AND (NOT s.archived OR p_include_archived IS TRUE)); END $$;

-- Keep the original RPC for old clients: its explicit updates never erase units. New clients
-- save the reviewed metadata and units in ONE transaction, with the same revision and audit event.
CREATE FUNCTION public.lh_write_course_v2(p_actor uuid,p_action text,p_id uuid,p_revision integer,p_level text,p_semester text,
 p_curriculum uuid,p_curriculum_revision integer,p_name text,p_code text,p_phrase text,p_units numeric)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid uuid; old record; BEGIN
 PERFORM legalhub_console.require_actor(p_actor,false);
 PERFORM pg_advisory_xact_lock(1751326952,9);
 IF p_units IS NOT NULL AND (p_units<1 OR p_units IN ('NaN'::numeric,'Infinity'::numeric) OR p_units<>trunc(p_units)) THEN
   RAISE EXCEPTION 'Enter positive whole course units, or leave them unset.' USING ERRCODE='22023'; END IF;
 -- An authored, unassigned course can receive units without inventing a curriculum.
 IF p_action='edit' AND p_curriculum IS NULL THEN
   SELECT c.name,coalesce(c.code,'') AS code,s.units,s.revision INTO old FROM public.courses c JOIN legalhub_console.course_listings s ON s.course_id=c.id
   WHERE c.id=p_id AND c.level=p_level AND c.semester=p_semester AND s.authored AND s.curriculum_id IS NULL FOR UPDATE OF c,s;
   IF NOT FOUND OR old.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Course changed.' USING ERRCODE='40001'; END IF;
   IF p_name IS DISTINCT FROM old.name OR p_code IS DISTINCT FROM old.code OR p_phrase IS DISTINCT FROM 'i edit '||old.name OR p_units IS NOT DISTINCT FROM old.units THEN
     RAISE EXCEPTION 'Only units may change without assigning a curriculum.' USING ERRCODE='22023'; END IF;
   UPDATE legalhub_console.course_listings SET units=trunc(p_units),revision=revision+1 WHERE course_id=p_id;
   INSERT INTO legalhub_console.changes(actor_id,subject_id,action,subject_label) VALUES(p_actor,p_id,'course.edit',format('%s · %s / %s semester',old.name,p_level,p_semester));
   RETURN p_id;
 END IF;
 cid:=public.lh_write_course(p_actor,p_action,p_id,p_revision,p_level,p_semester,p_curriculum,p_curriculum_revision,p_name,p_code,p_phrase);
 IF p_action IN ('add','edit') THEN UPDATE legalhub_console.course_listings SET units=trunc(p_units) WHERE course_id=cid; END IF;
 RETURN cid;
END $$;
REVOKE ALL ON FUNCTION public.lh_write_course_v2(uuid,text,uuid,integer,text,text,uuid,integer,text,text,text,numeric) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.lh_write_course_v2(uuid,text,uuid,integer,text,text,uuid,integer,text,text,text,numeric) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
