-- Course shortcuts only. NULL inherits the shipped default; [] is intentionally empty.
BEGIN;
SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';
ALTER TABLE legalhub_console.course_listings
 ADD COLUMN resource_rows jsonb CHECK (jsonb_typeof(resource_rows)='array'),
 ADD COLUMN resource_revision integer NOT NULL DEFAULT 0 CHECK(resource_revision>=0);

-- Resolve approved PDFs by canonical ID, or an unambiguous legacy key in its actual scope.
-- This view is private. Never return file keys, signed links, uploader identities or pending items.
CREATE VIEW legalhub_console.resource_pdfs AS
 SELECT s.course_id,m.id,coalesce(nullif(btrim(m.material_name),''),nullif(btrim(m.file_name),''),'Library PDF') AS title
 FROM legalhub_console.course_listings s JOIN public.courses c ON c.id=s.course_id
 JOIN public.materials m ON m.status='approved' AND (m.catalog_course_id=s.course_id OR
  (m.catalog_course_id IS NULL AND lower(btrim(m.course))=lower(s.material_key)
   AND (m.level IS NULL OR m.level=c.level) AND (m.semester IS NULL OR m.semester IN ('all',c.semester))
   AND NOT EXISTS(SELECT FROM legalhub_console.course_listings t JOIN public.courses d ON d.id=t.course_id
    WHERE t.course_id<>s.course_id AND lower(t.material_key)=lower(s.material_key)
     AND (m.level IS NULL OR m.level=d.level) AND (m.semester IS NULL OR m.semester IN ('all',d.semester)))));
REVOKE ALL ON legalhub_console.resource_pdfs FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.lh_desk_courses(p_level text,p_semester text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in.' USING ERRCODE='42501'; END IF;
 IF p_level IS NULL OR p_level NOT IN ('100L','200L','300L','400L','500L') OR p_semester IS NULL OR p_semester NOT IN ('first','second') THEN RAISE EXCEPTION 'Choose a semester.' USING ERRCODE='22023'; END IF;
 RETURN (SELECT coalesce(jsonb_agg(x.item||jsonb_build_object('resource_rows',CASE WHEN s.resource_rows IS NOT NULL THEN
  (SELECT coalesce(jsonb_agg(r.item ORDER BY r.pos),'[]'::jsonb) FROM jsonb_array_elements(s.resource_rows) WITH ORDINALITY r(item,pos)
   WHERE left(r.item->>'target',4)<>'pdf:' OR EXISTS(SELECT FROM legalhub_console.resource_pdfs p WHERE p.course_id=s.course_id AND 'pdf:'||p.id::text=r.item->>'target')) END) ORDER BY x.pos),'[]'::jsonb)
 FROM jsonb_array_elements(public.lh_course_list(p_level,p_semester,false)) WITH ORDINALITY x(item,pos)
 JOIN legalhub_console.course_listings s ON s.course_id=(x.item->>'id')::uuid AND NOT s.archived);
END $$;

CREATE FUNCTION legalhub_console.resource_admin(p_actor uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$ BEGIN
 PERFORM legalhub_console.require_actor(p_actor,false);
 PERFORM FROM auth.users a WHERE a.id=p_actor AND a.email_confirmed_at IS NOT NULL AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until<=now()) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active administrator required.' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION public.lh_course_resource_editor(p_actor uuid,p_course uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ DECLARE answer jsonb; BEGIN
 PERFORM legalhub_console.resource_admin(p_actor);
 SELECT jsonb_build_object('course',s.course_id,'listing_revision',s.revision,'revision',s.resource_revision,'rows',s.resource_rows,
  'materials',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'title',left(p.title,240)) ORDER BY lower(p.title),p.id),'[]'::jsonb)
   FROM legalhub_console.resource_pdfs p WHERE p.course_id=s.course_id)) INTO answer
 FROM legalhub_console.course_listings s WHERE s.course_id=p_course AND NOT s.archived;
 IF NOT FOUND THEN RAISE EXCEPTION 'Reload the course directory.' USING ERRCODE='40001'; END IF;
 RETURN answer;
END $$;

CREATE FUNCTION public.lh_save_course_resources(p_actor uuid,p_course uuid,p_listing_revision integer,p_revision integer,p_rows jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ DECLARE s record; r jsonb; dest text; n integer; BEGIN
 PERFORM legalhub_console.resource_admin(p_actor);
 SELECT t.*,c.name,c.level,c.semester INTO s FROM legalhub_console.course_listings t JOIN public.courses c ON c.id=t.course_id WHERE t.course_id=p_course FOR UPDATE OF t;
 IF NOT FOUND OR s.archived OR s.revision IS DISTINCT FROM p_listing_revision OR s.resource_revision IS DISTINCT FROM p_revision THEN
  RAISE EXCEPTION 'Course or shortcuts changed. Reload.' USING ERRCODE='40001'; END IF;
 IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Expected a list.' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(p_rows)>40 OR octet_length(p_rows::text)>48000 THEN RAISE EXCEPTION 'Shortcut list is too large.' USING ERRCODE='22023'; END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  IF jsonb_typeof(r)<>'object' THEN RAISE EXCEPTION 'Expected a shortcut.' USING ERRCODE='22023'; END IF;
  dest:=r->>'target';
  IF (r-ARRAY['label','target','count','copy','live'])<>'{}'::jsonb OR jsonb_typeof(r->'label') IS DISTINCT FROM 'string'
   OR length(r->>'label') NOT BETWEEN 1 AND 80 OR (r->>'label') ~ '(^[[:space:]]|[[:space:]]$|[[:cntrl:]])'
   OR jsonb_typeof(r->'target') IS DISTINCT FROM 'string' OR (r ? 'count' AND (jsonb_typeof(r->'count')<>'number' OR (r->>'count') !~ '^(0|[1-9][0-9]{0,5})$'))
   OR (r ? 'copy' AND jsonb_typeof(r->'copy')<>'boolean') OR (r ? 'live' AND jsonb_typeof(r->'live')<>'boolean')
   OR (r->'live'='true'::jsonb AND NOT r ? 'count') OR (r->'copy'='true'::jsonb AND dest='note') THEN RAISE EXCEPTION 'Invalid shortcut fields.' USING ERRCODE='22023'; END IF;
  IF dest ~ '^pdf:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
   -- A now-withdrawn row may be retained unchanged, never added again or duplicated. It is hidden on student reads.
   IF NOT EXISTS(SELECT FROM legalhub_console.resource_pdfs p WHERE p.course_id=p_course AND p.id=substr(dest,5)::uuid) AND
    (SELECT count(*) FROM jsonb_array_elements(p_rows) e WHERE e=r)>(SELECT count(*) FROM jsonb_array_elements(s.resource_rows) e WHERE e=r) THEN RAISE EXCEPTION 'PDF is not approved for this course.' USING ERRCODE='22023'; END IF;
  ELSIF dest NOT IN ('library','note','./method_ratio.html','./legal-method-past.html') AND dest !~ '^https://legalhub-law[.]web[.]app/([?]course=[A-Za-z0-9_-]{1,100}&mode=course)?$' THEN
   RAISE EXCEPTION 'Choose a supported destination.' USING ERRCODE='22023'; END IF;
 END LOOP;
 IF p_rows IS NOT DISTINCT FROM s.resource_rows THEN RETURN s.resource_revision; END IF;
 UPDATE legalhub_console.course_listings SET resource_rows=p_rows,resource_revision=resource_revision+1 WHERE course_id=p_course RETURNING resource_revision INTO n;
 INSERT INTO legalhub_console.changes(actor_id,subject_id,action,subject_label) VALUES(p_actor,p_course,'course.edit',format('Resources · %s · %s / %s semester',s.name,s.level,s.semester));
 RETURN n;
END $$;

CREATE FUNCTION legalhub_console.keep_course_shortcuts() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$ BEGIN
 IF jsonb_array_length(OLD.resource_rows)>0 THEN RAISE EXCEPTION 'Archive the course or remove its shortcuts first.' USING ERRCODE='23503'; END IF; RETURN OLD;
END $$;
CREATE TRIGGER lh_keep_course_shortcuts BEFORE DELETE ON legalhub_console.course_listings FOR EACH ROW EXECUTE FUNCTION legalhub_console.keep_course_shortcuts();
REVOKE ALL ON FUNCTION legalhub_console.resource_admin(uuid),legalhub_console.keep_course_shortcuts(),public.lh_desk_courses(text,text),public.lh_course_resource_editor(uuid,uuid),public.lh_save_course_resources(uuid,uuid,integer,integer,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.lh_desk_courses(text,text),public.lh_course_resource_editor(uuid,uuid),public.lh_save_course_resources(uuid,uuid,integer,integer,jsonb) TO authenticated;
DO $acl$ BEGIN
 IF EXISTS(SELECT FROM (VALUES ('anon'::name),('authenticated'::name)) w(r) WHERE has_schema_privilege(r,'legalhub_console','USAGE') OR has_any_column_privilege(r,'legalhub_console.course_listings','UPDATE') OR has_table_privilege(r,'legalhub_console.resource_pdfs','SELECT')) OR
  EXISTS(SELECT FROM (VALUES ('public.lh_desk_courses(text,text)'),('public.lh_course_resource_editor(uuid,uuid)'),('public.lh_save_course_resources(uuid,uuid,integer,integer,jsonb)')) f(sig) WHERE has_function_privilege('anon',sig,'EXECUTE') OR NOT has_function_privilege('authenticated',sig,'EXECUTE')) THEN
  RAISE EXCEPTION 'Unexpected resource permissions. Nothing installed.'; END IF;
END $acl$;
NOTIFY pgrst,'reload schema';
COMMIT;
