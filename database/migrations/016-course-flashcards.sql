-- Private images: R2 keys are generated server-side from an immutable asset UUID.
BEGIN;
SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';
ALTER TABLE legalhub_console.course_listings ADD COLUMN deck_revision integer NOT NULL DEFAULT 0;
CREATE TABLE legalhub_console.flash_assets (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), course_id uuid NOT NULL, actor_id uuid NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','live','retired')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX flash_gc ON legalhub_console.flash_assets(state,created_at) WHERE state<>'live';
CREATE TABLE legalhub_console.flash_cards (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), course_id uuid NOT NULL REFERENCES legalhub_console.course_listings(course_id),
 asset uuid NOT NULL UNIQUE REFERENCES legalhub_console.flash_assets(id), position integer NOT NULL,
 caption text NOT NULL CHECK(length(btrim(caption)) BETWEEN 1 AND 800),
 width integer NOT NULL CHECK(width BETWEEN 1 AND 1600), height integer NOT NULL CHECK(height BETWEEN 1 AND 1600),
 bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 307200), UNIQUE(course_id,position) DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE legalhub_console.flash_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE legalhub_console.flash_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON legalhub_console.flash_assets,legalhub_console.flash_cards FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.lh_flash_desks(p_level text,p_semester text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('course',s.course_id,'name',c.name,'curriculum',k.name,'revision',s.deck_revision,'cards',
   (SELECT coalesce(jsonb_agg(jsonb_build_object('id',f.id,'asset',f.asset,'caption',f.caption,'width',f.width,'height',f.height,'bytes',f.bytes) ORDER BY f.position),'[]'::jsonb)
    FROM legalhub_console.flash_cards f WHERE f.course_id=s.course_id)) ORDER BY s.position,c.name,s.course_id),'[]'::jsonb)
 FROM public.courses c JOIN legalhub_console.course_listings s ON s.course_id=c.id
 LEFT JOIN legalhub_console.curricula k ON k.id=s.curriculum_id
 WHERE auth.uid() IS NOT NULL AND NOT s.archived AND c.level=p_level AND c.semester=p_semester;
$$;
CREATE FUNCTION public.lh_flash_visible(p_card uuid,p_asset uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$ SELECT auth.uid() IS NOT NULL AND EXISTS(SELECT FROM legalhub_console.flash_cards f
 JOIN legalhub_console.course_listings s ON s.course_id=f.course_id WHERE NOT s.archived AND f.id=p_card AND f.asset=p_asset); $$;

-- Service-role ONLY. The Edge function authenticates the bearer with Auth and supplies p_actor;
-- recheck role and revision in the same transaction as each mutation. No arbitrary object paths.
CREATE FUNCTION public.lh_flash_change(p_actor uuid,p_action text,p_course uuid DEFAULT NULL,p_revision integer DEFAULT NULL,
 p_card uuid DEFAULT NULL,p_asset uuid DEFAULT NULL,p_caption text DEFAULT NULL,p_width integer DEFAULT NULL,p_height integer DEFAULT NULL,p_bytes integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE rev integer; title text; cur legalhub_console.flash_cards%ROWTYPE; other legalhub_console.flash_cards%ROWTYPE;
 token uuid; dest integer; result jsonb; BEGIN
 PERFORM FROM public.users u JOIN auth.users a USING(id) WHERE u.id=p_actor AND u.is_admin AND a.email_confirmed_at IS NOT NULL
 AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until<=now()) FOR SHARE OF u;
 IF NOT FOUND THEN RAISE EXCEPTION 'Administrator access required.' USING ERRCODE='42501'; END IF;
 IF p_action='queue' THEN
   -- A reservation cannot be claimed after ten minutes. Allow ample time for an interrupted PUT to settle.
   UPDATE legalhub_console.flash_assets SET state='retired' WHERE state='pending' AND created_at<now()-interval '1 day';
   SELECT coalesce(jsonb_agg(t.id),'[]'::jsonb) INTO result FROM (SELECT id FROM legalhub_console.flash_assets WHERE state='retired' ORDER BY created_at,id LIMIT 20)t;
   RETURN result;
 ELSIF p_action='ack' THEN
   DELETE FROM legalhub_console.flash_assets WHERE state='retired' AND id=p_asset; RETURN 'true'::jsonb;
 END IF;
 SELECT s.deck_revision,c.name INTO rev,title FROM public.courses c JOIN legalhub_console.course_listings s ON s.course_id=c.id
 WHERE c.id=p_course AND NOT s.archived FOR UPDATE OF s;
 IF NOT FOUND OR rev IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Course deck changed. Reload.' USING ERRCODE='40001'; END IF;
 IF p_action='reserve' THEN
   INSERT INTO legalhub_console.flash_assets(course_id,actor_id) VALUES(p_course,p_actor) RETURNING id INTO token; RETURN to_jsonb(token);
 END IF;
 IF p_action IS NULL OR p_action NOT IN ('add','replace','caption','earlier','later','delete') THEN RAISE EXCEPTION 'Unknown flashcard operation.' USING ERRCODE='22023'; END IF;
 IF p_action<>'add' THEN
   SELECT * INTO STRICT cur FROM legalhub_console.flash_cards WHERE id=p_card AND course_id=p_course FOR UPDATE;
 ELSIF p_card IS NOT NULL THEN RAISE EXCEPTION 'New card must not have an ID.' USING ERRCODE='22023'; END IF;
 IF p_action IN ('add','replace') THEN
   UPDATE legalhub_console.flash_assets SET state='live' WHERE id=p_asset AND state='pending' AND actor_id=p_actor AND course_id=p_course AND created_at>now()-interval '10 minutes';
   IF NOT FOUND THEN RAISE EXCEPTION 'Upload unavailable. Select the image again.' USING ERRCODE='40001'; END IF;
 END IF;
 IF p_action='add' THEN
   INSERT INTO legalhub_console.flash_cards(course_id,asset,position,caption,width,height,bytes)
   SELECT p_course,p_asset,coalesce(max(position),0)+1,btrim(p_caption),p_width,p_height,p_bytes FROM legalhub_console.flash_cards WHERE course_id=p_course;
 ELSIF p_action='replace' THEN
   UPDATE legalhub_console.flash_cards SET asset=p_asset,caption=btrim(p_caption),width=p_width,height=p_height,bytes=p_bytes WHERE id=cur.id;
 ELSIF p_action='caption' THEN UPDATE legalhub_console.flash_cards SET caption=btrim(p_caption) WHERE id=cur.id;
 ELSIF p_action IN ('earlier','later') THEN
   dest:=cur.position+CASE p_action WHEN 'earlier' THEN -1 ELSE 1 END;
   SELECT * INTO STRICT other FROM legalhub_console.flash_cards WHERE course_id=p_course AND position=dest;
   UPDATE legalhub_console.flash_cards SET position=CASE id WHEN cur.id THEN dest ELSE cur.position END WHERE id IN (cur.id,other.id);
 ELSE DELETE FROM legalhub_console.flash_cards WHERE id=cur.id;
   UPDATE legalhub_console.flash_cards SET position=position-1 WHERE course_id=p_course AND position>cur.position;
 END IF;
 IF p_action IN ('replace','delete') THEN UPDATE legalhub_console.flash_assets SET state='retired' WHERE id=cur.asset; END IF;
 UPDATE legalhub_console.course_listings SET deck_revision=deck_revision+1 WHERE course_id=p_course;
 INSERT INTO legalhub_console.changes(actor_id,subject_id,action,subject_label) VALUES(p_actor,p_course,'course.edit',title||' · flashcard '||p_action);
 RETURN jsonb_build_object('revision',rev+1);
END $$;
REVOKE ALL ON FUNCTION public.lh_flash_desks(text,text),public.lh_flash_visible(uuid,uuid),
 public.lh_flash_change(uuid,text,uuid,integer,uuid,uuid,text,integer,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.lh_flash_desks(text,text),public.lh_flash_visible(uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lh_flash_change(uuid,text,uuid,integer,uuid,uuid,text,integer,integer,integer) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
