\set ON_ERROR_STOP on
BEGIN;
INSERT INTO countries VALUES ('FR','France');
INSERT INTO airports VALUES ('CDG','FR','Paris Charles de Gaulle'),('LYS','FR','Lyon Saint-Exupéry'),
 ('JFK','US','John F. Kennedy International Airport');
ALTER TABLE branches ADD COLUMN airport text REFERENCES airports;
ALTER TABLE users ADD COLUMN display_name text;
CREATE TABLE company_owners(tenant_id uuid PRIMARY KEY REFERENCES tenants, user_id uuid NOT NULL REFERENCES users);
CREATE TABLE invitations(
 token_hash text PRIMARY KEY, tenant_id uuid NOT NULL, branch_id uuid NOT NULL,
 role_code text NOT NULL CHECK(role_code IN ('operator','manager')),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '48 hours',
 FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id));
-- No runtime table grants. Discovery is restricted to memberships of this issuer/subject.
CREATE FUNCTION pilot_account(op text, payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
 iss text := nullif(current_setting('tms.identity_issuer',true),'');
 sub text := nullif(current_setting('tms.identity_subject',true),'');
 uid uuid; tid uuid := (payload->>'tenant')::uuid; bid uuid := (payload->>'branch')::uuid;
 mid uuid; invitation invitations; result jsonb;
 company text := nullif(btrim(payload->>'company'),'');
 agency text := nullif(btrim(payload->>'agency'),'');
 port text := payload->>'airport';
BEGIN
 IF iss IS NULL OR sub IS NULL THEN RETURN NULL; END IF;
 IF op IN ('register','join') THEN
   IF coalesce(length(btrim(payload->>'name')),0) NOT BETWEEN 1 AND 100 THEN RETURN NULL; END IF;
   INSERT INTO users(id,identity_issuer,identity_subject,display_name)
    VALUES(gen_random_uuid(),iss,sub,btrim(payload->>'name'))
    ON CONFLICT(identity_issuer,identity_subject) DO NOTHING;
 END IF;
 SELECT id INTO uid FROM users WHERE identity_issuer=iss AND identity_subject=sub AND is_active;
 IF uid IS NULL THEN RETURN CASE WHEN op='list' THEN '[]'::jsonb END; END IF;
 IF op='register' THEN
   IF company IS NULL OR length(company)>120 THEN RETURN NULL; END IF;
   tid:=gen_random_uuid(); mid:=gen_random_uuid();
   INSERT INTO tenants(id,name) VALUES(tid,company);
   INSERT INTO company_owners VALUES(tid,uid);
   INSERT INTO memberships(id,user_id,tenant_id,all_branches) VALUES(mid,uid,tid,true);
   INSERT INTO membership_roles VALUES(mid,'manager'),(mid,'admin');
   op:='branch';
 ELSIF op='join' THEN
   DELETE FROM invitations i WHERE i.token_hash=payload->>'digest' AND i.expires_at>now()
    AND EXISTS(SELECT FROM tenants t JOIN branches b ON b.tenant_id=t.id
      WHERE t.id=i.tenant_id AND b.id=i.branch_id AND b.is_active AND t.is_active)
    RETURNING * INTO invitation;
   IF NOT FOUND THEN RETURN NULL; END IF;
   mid:=gen_random_uuid();
   INSERT INTO memberships(id,user_id,tenant_id) VALUES(mid,uid,invitation.tenant_id);
   INSERT INTO membership_roles VALUES(mid,invitation.role_code);
   INSERT INTO membership_branches VALUES(mid,invitation.branch_id,invitation.tenant_id);
   op:='list';
 END IF;
 IF op='list' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('tenant',t.id,'company',t.name,'branch',b.id,
    'agency',b.name,'airport',b.airport,'owner',o.user_id IS NOT NULL,'name',u.display_name,
    'manager',EXISTS(SELECT FROM membership_roles r WHERE r.membership_id=m.id AND role_code='manager'))
    ORDER BY t.name,b.name),'[]') INTO result
   FROM memberships m JOIN users u ON u.id=m.user_id
   JOIN tenants t ON t.id=m.tenant_id AND t.is_active
   JOIN branches b ON b.tenant_id=t.id AND b.is_active
   LEFT JOIN company_owners o ON o.tenant_id=t.id AND o.user_id=uid
   WHERE m.user_id=uid AND m.is_active AND (m.all_branches OR EXISTS(
    SELECT FROM membership_branches mb WHERE mb.membership_id=m.id AND mb.branch_id=b.id AND mb.tenant_id=t.id));
   RETURN result;
 END IF;
 IF NOT EXISTS (SELECT FROM company_owners o JOIN tenants t ON t.id=o.tenant_id
   JOIN memberships m ON m.tenant_id=t.id AND m.user_id=o.user_id
   WHERE o.user_id=uid AND t.id=tid AND t.is_active AND m.is_active AND m.all_branches) THEN RETURN NULL; END IF;
 IF op='branch' OR op='settings' THEN
   IF agency IS NULL OR length(agency)>100 OR port IS NULL OR port NOT IN ('LYS','CDG') THEN RETURN NULL; END IF;
   IF op='branch' THEN
     bid:=gen_random_uuid();
     INSERT INTO branches(id,tenant_id,code,name,airport) VALUES(bid,tid,bid::text,agency,port);
   ELSE
     IF company IS NULL OR length(company)>120 THEN RETURN NULL; END IF;
     UPDATE branches SET name=agency,airport=port WHERE id=bid AND tenant_id=tid AND is_active;
     IF NOT FOUND THEN RETURN NULL; END IF;
     UPDATE tenants SET name=company WHERE id=tid;
   END IF;
   RETURN jsonb_build_object('branch',bid);
 END IF;
 IF NOT EXISTS(SELECT FROM branches WHERE id=bid AND tenant_id=tid AND is_active) THEN RETURN NULL; END IF;
 IF op='invite' THEN
   INSERT INTO invitations(token_hash,tenant_id,branch_id,role_code)
    VALUES(payload->>'digest',tid,bid,payload->>'role');
 ELSIF op='team' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',u.display_name,'role',mr.role_code)),'[]')
    INTO result FROM membership_branches mb JOIN memberships m ON m.id=mb.membership_id AND m.tenant_id=mb.tenant_id
    JOIN membership_roles mr ON mr.membership_id=m.id JOIN users u ON u.id=m.user_id
    WHERE mb.tenant_id=tid AND mb.branch_id=bid AND m.is_active;
   RETURN result;
 ELSIF op IN ('remove','role') THEN
   SELECT m.id INTO mid FROM memberships m JOIN membership_branches mb ON mb.membership_id=m.id
    WHERE mb.branch_id=bid AND mb.tenant_id=tid AND m.tenant_id=tid AND m.user_id<>uid AND m.is_active
    AND m.id=(payload->>'member')::uuid AND NOT m.all_branches FOR UPDATE;
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF op='remove' THEN
     DELETE FROM membership_branches WHERE membership_id=mid AND tenant_id=tid;
     DELETE FROM memberships WHERE id=mid;
   ELSE
     IF (payload->>'role') IS NULL OR payload->>'role' NOT IN ('operator','manager') THEN RETURN NULL; END IF;
     UPDATE membership_roles SET role_code=payload->>'role' WHERE membership_id=mid;
   END IF;
 ELSE RETURN NULL;
 END IF;
 RETURN '{}'::jsonb;
END $$;
REVOKE ALL ON FUNCTION pilot_account(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot_account(text,jsonb) TO :"runtime_role";

ALTER TABLE shipment_drafts ADD UNIQUE(id,tenant_id,branch_id);
CREATE TABLE customers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, branch_id uuid NOT NULL,
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120), address text NOT NULL, city text NOT NULL,
 FOREIGN KEY(branch_id,tenant_id) REFERENCES branches(id,tenant_id));
CREATE UNIQUE INDEX customer_name ON customers(tenant_id,branch_id,lower(name));
CREATE TABLE shipment_schedule(
 shipment_id uuid PRIMARY KEY,tenant_id uuid NOT NULL, branch_id uuid NOT NULL,departure timestamp,
 FOREIGN KEY(shipment_id,tenant_id,branch_id) REFERENCES shipment_drafts(id,tenant_id,branch_id));
CREATE TABLE shipment_events(
 shipment_id uuid NOT NULL,tenant_id uuid NOT NULL,branch_id uuid NOT NULL,
 step integer NOT NULL CHECK(step BETWEEN 1 AND 4), occurred_at timestamptz NOT NULL DEFAULT now(),
 actor uuid NOT NULL REFERENCES users, PRIMARY KEY(shipment_id,step),
 FOREIGN KEY(shipment_id,tenant_id,branch_id) REFERENCES shipment_drafts(id,tenant_id,branch_id));
CREATE TABLE shipment_files(
 id uuid PRIMARY KEY, shipment_id uuid NOT NULL, tenant_id uuid NOT NULL,branch_id uuid NOT NULL,
 filename text NOT NULL, checksum text NOT NULL, bytes integer NOT NULL, content bytea,
 actor uuid NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(shipment_id,tenant_id,branch_id) REFERENCES shipment_drafts(id,tenant_id,branch_id));
CREATE FUNCTION pilot_access(tid uuid,bid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER AS $$
 SELECT has_m1_permission('shipment.write') AND tid=nullif(current_setting('tms.tenant_id',true),'')::uuid
 AND bid=nullif(current_setting('tms.branch_id',true),'')::uuid
 AND EXISTS(SELECT FROM branches WHERE id=bid AND tenant_id=tid)
$$;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON customers USING(pilot_access(tenant_id,branch_id));
CREATE POLICY scoped ON shipment_schedule USING(pilot_access(tenant_id,branch_id));
CREATE POLICY scoped ON shipment_files USING(pilot_access(tenant_id,branch_id));
CREATE POLICY scoped ON shipment_events USING(pilot_access(tenant_id,branch_id))
 WITH CHECK(pilot_access(tenant_id,branch_id) AND EXISTS(
 SELECT FROM shipment_drafts s WHERE s.id=shipment_id AND s.status='validated'));
GRANT SELECT,INSERT ON customers,shipment_schedule,shipment_files,shipment_events TO :"runtime_role";
GRANT UPDATE(name,address,city) ON customers TO :"runtime_role";
GRANT UPDATE(departure) ON shipment_schedule TO :"runtime_role";
COMMIT;
