\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE roles (
    code text PRIMARY KEY
);
INSERT INTO roles (code) VALUES ('admin'), ('manager'), ('operator'), ('finance');

-- A membership can carry several roles. Permissions are the union of those
-- roles, but tenant and branch scope still apply to every operation.
CREATE TABLE membership_roles (
    membership_id uuid NOT NULL REFERENCES memberships (id) ON DELETE CASCADE,
    role_code text NOT NULL REFERENCES roles (code),
    PRIMARY KEY (membership_id, role_code)
);

CREATE TABLE role_permissions (
    role_code text NOT NULL REFERENCES roles (code),
    permission text NOT NULL,
    PRIMARY KEY (role_code, permission)
);
INSERT INTO role_permissions (role_code, permission) VALUES
    ('operator', 'party.request'),
    ('operator', 'party.read'),
    ('manager', 'party.request'),
    ('manager', 'party.read'),
    ('manager', 'party.approve'),
    ('admin', 'party.approve'),
    ('manager', 'audit.view');

-- This function resolves permissions from the current authenticated
-- membership. RLS on users and memberships makes a missing context fail closed.
CREATE FUNCTION has_m1_permission(required_permission text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM memberships m
        JOIN membership_roles mr ON mr.membership_id = m.id
        JOIN role_permissions rp ON rp.role_code = mr.role_code
        WHERE rp.permission = required_permission
          AND m.tenant_id = nullif(current_setting('tms.tenant_id', true), '')::uuid
    )
$$;

CREATE TABLE party_requests (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    requester_id uuid NOT NULL REFERENCES users (id),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected')),
    visibility_scope text
        CHECK (visibility_scope IS NULL OR visibility_scope IN ('branch', 'tenant')),
    decided_by uuid REFERENCES users (id),
    FOREIGN KEY (branch_id, tenant_id) REFERENCES branches (id, tenant_id),
    UNIQUE (id, tenant_id, branch_id),
    CHECK (
        (status = 'pending' AND visibility_scope IS NULL AND decided_by IS NULL)
        OR
        (status = 'approved' AND visibility_scope IS NOT NULL AND decided_by IS NOT NULL)
        OR
        (status = 'rejected' AND visibility_scope IS NULL AND decided_by IS NOT NULL)
    )
);

CREATE TABLE approved_consignees (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    request_branch_id uuid NOT NULL,
    visibility_scope text NOT NULL CHECK (visibility_scope IN ('branch', 'tenant')),
    -- NULL means that every authorized branch in the tenant may use the party.
    branch_id uuid,
    name text NOT NULL,
    FOREIGN KEY (id, tenant_id, request_branch_id)
        REFERENCES party_requests (id, tenant_id, branch_id),
    FOREIGN KEY (branch_id, tenant_id) REFERENCES branches (id, tenant_id),
    UNIQUE (id, tenant_id),
    CHECK (
        (visibility_scope = 'tenant' AND branch_id IS NULL)
        OR
        (visibility_scope = 'branch' AND branch_id IS NOT NULL AND branch_id = request_branch_id)
    )
);

CREATE UNIQUE INDEX approved_tenant_consignee_name
    ON approved_consignees (tenant_id, lower(btrim(name)))
    WHERE visibility_scope = 'tenant';
CREATE UNIQUE INDEX approved_branch_consignee_name
    ON approved_consignees (tenant_id, branch_id, lower(btrim(name)))
    WHERE visibility_scope = 'branch';

CREATE TABLE audit_events (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    actor_id uuid NOT NULL REFERENCES users (id),
    action text NOT NULL
        CHECK (action IN ('party.requested', 'party.approved', 'party.rejected')),
    entity_id uuid NOT NULL,
    reason text,
    visibility_scope text CHECK (visibility_scope IN ('branch', 'tenant')),
    occurred_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (branch_id, tenant_id) REFERENCES branches (id, tenant_id),
    CHECK ((action = 'party.approved') = (visibility_scope IS NOT NULL)),
    CHECK (CASE WHEN action IN ('party.approved', 'party.rejected')
        THEN reason IS NOT NULL AND length(btrim(reason)) BETWEEN 1 AND 500
        ELSE reason IS NULL END)
);

ALTER TABLE membership_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE party_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE approved_consignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY membership_roles_read ON membership_roles
    FOR SELECT TO :"runtime_role"
    USING (EXISTS (
        SELECT 1
        FROM memberships m
        WHERE m.id = membership_roles.membership_id
    ));

CREATE POLICY party_requests_read ON party_requests
    FOR SELECT TO :"runtime_role"
    USING (
        branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = party_requests.branch_id
              AND b.tenant_id = party_requests.tenant_id
        )
        AND (
            requester_id IN (SELECT id FROM users)
            OR has_m1_permission('party.approve')
        )
    );

CREATE POLICY party_requests_create ON party_requests
    FOR INSERT TO :"runtime_role"
    WITH CHECK (
        status = 'pending'
        AND visibility_scope IS NULL
        AND decided_by IS NULL
        AND requester_id IN (SELECT id FROM users)
        AND has_m1_permission('party.request')
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = party_requests.branch_id
              AND b.tenant_id = party_requests.tenant_id
        )
    );

CREATE POLICY party_requests_decide ON party_requests
    FOR UPDATE TO :"runtime_role"
    USING (
        status = 'pending'
        -- Self-approval stays forbidden even when the requester is also Manager.
        AND requester_id NOT IN (SELECT id FROM users)
        AND has_m1_permission('party.approve')
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = party_requests.branch_id
              AND b.tenant_id = party_requests.tenant_id
        )
    )
    WITH CHECK (
        status IN ('approved', 'rejected')
        AND decided_by IN (SELECT id FROM users)
        AND decided_by <> requester_id
        AND has_m1_permission('party.approve')
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = party_requests.branch_id
              AND b.tenant_id = party_requests.tenant_id
        )
    );

CREATE POLICY approved_consignees_read ON approved_consignees
    FOR SELECT TO :"runtime_role"
    USING (
        -- Reviewing requests does not grant access to approved party data.
        has_m1_permission('party.read')
        AND tenant_id = nullif(current_setting('tms.tenant_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = nullif(current_setting('tms.branch_id', true), '')::uuid
              AND b.tenant_id = approved_consignees.tenant_id
        )
        AND (
            visibility_scope = 'tenant'
            OR (
                visibility_scope = 'branch'
                AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
            )
        )
    );

CREATE POLICY approved_consignees_create ON approved_consignees
    FOR INSERT TO :"runtime_role"
    WITH CHECK (
        has_m1_permission('party.approve')
        AND EXISTS (
            SELECT 1 FROM party_requests r
            WHERE r.id = approved_consignees.id
              AND r.tenant_id = approved_consignees.tenant_id
              AND r.branch_id = approved_consignees.request_branch_id
              AND r.status = 'approved'
              AND r.visibility_scope = approved_consignees.visibility_scope
              AND r.name = approved_consignees.name
        )
    );

CREATE POLICY audit_events_append ON audit_events
    FOR INSERT TO :"runtime_role"
    WITH CHECK (
        actor_id IN (SELECT id FROM users)
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = audit_events.branch_id
              AND b.tenant_id = audit_events.tenant_id
        )
        -- Every party event must describe the request that was just written.
        AND EXISTS (
            SELECT 1 FROM party_requests r
            WHERE r.id = audit_events.entity_id
              AND r.tenant_id = audit_events.tenant_id
              AND r.branch_id = audit_events.branch_id
              AND CASE action
                  WHEN 'party.requested' THEN has_m1_permission('party.request')
                      AND r.status = 'pending' AND r.requester_id = audit_events.actor_id
                  WHEN 'party.approved' THEN has_m1_permission('party.approve')
                      AND r.status = 'approved' AND r.decided_by = audit_events.actor_id
                      AND r.visibility_scope = audit_events.visibility_scope
                  WHEN 'party.rejected' THEN has_m1_permission('party.approve')
                      AND r.status = 'rejected' AND r.decided_by = audit_events.actor_id
                  ELSE false
              END
        )
    );

CREATE POLICY audit_events_read ON audit_events
    FOR SELECT TO :"runtime_role"
    USING (
        has_m1_permission('audit.view')
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = audit_events.branch_id
              AND b.tenant_id = audit_events.tenant_id
        )
    );

GRANT SELECT ON roles, membership_roles, role_permissions TO :"runtime_role";
GRANT SELECT, INSERT ON party_requests, approved_consignees, audit_events TO :"runtime_role";
GRANT UPDATE (status, visibility_scope, decided_by) ON party_requests TO :"runtime_role";

COMMIT;
