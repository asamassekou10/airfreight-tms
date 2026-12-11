\set ON_ERROR_STOP on
BEGIN;
INSERT INTO role_permissions VALUES ('operator', 'shipment.write'), ('manager', 'shipment.write');

CREATE TABLE shipment_drafts (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated')),
    customer text CHECK (customer IS NULL OR length(btrim(customer)) BETWEEN 1 AND 200),
    shipper text CHECK (shipper IS NULL OR length(btrim(shipper)) BETWEEN 1 AND 200),
    consignee_id uuid,
    origin text REFERENCES airports,
    destination text REFERENCES airports,
    piece_count integer CHECK (piece_count > 0),
    gross_weight_kg numeric CHECK (gross_weight_kg > 0 AND gross_weight_kg < 'Infinity'::numeric),
    goods_description text
        CHECK (goods_description IS NULL OR length(btrim(goods_description)) BETWEEN 1 AND 1000),
    incoterm_edition smallint,
    incoterm_code text,
    incoterm_named_place text
        CHECK (incoterm_named_place IS NULL OR length(btrim(incoterm_named_place)) BETWEEN 1 AND 200),
    notify_party text
        CHECK (notify_party IS NULL OR length(btrim(notify_party)) BETWEEN 1 AND 200),
    FOREIGN KEY (branch_id, tenant_id) REFERENCES branches (id, tenant_id),
    FOREIGN KEY (consignee_id, tenant_id)
        REFERENCES approved_consignees (id, tenant_id),
    -- An incomplete draft may omit the Incoterm, but not half of its catalog key.
    FOREIGN KEY (incoterm_edition, incoterm_code)
        REFERENCES incoterms (edition, code) MATCH FULL,
    -- Drafts may be incomplete. Moving to validated requires every M1 field,
    -- except the explicitly optional Notify Party.
    CHECK (
        status = 'draft'
        OR (
            customer IS NOT NULL
            AND shipper IS NOT NULL
            AND consignee_id IS NOT NULL
            AND origin IS NOT NULL
            AND destination IS NOT NULL
            AND origin <> destination
            AND piece_count IS NOT NULL
            AND gross_weight_kg IS NOT NULL
            AND goods_description IS NOT NULL
            AND incoterm_edition IS NOT NULL
            AND incoterm_code IS NOT NULL
            AND incoterm_named_place IS NOT NULL
        )
    )
);

ALTER TABLE shipment_drafts ENABLE ROW LEVEL SECURITY;

CREATE POLICY shipment_read ON shipment_drafts
    FOR SELECT TO :"runtime_role"
    USING (
        has_m1_permission('shipment.write')
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = shipment_drafts.branch_id
              AND b.tenant_id = shipment_drafts.tenant_id
        )
    );

CREATE POLICY shipment_create ON shipment_drafts
    FOR INSERT TO :"runtime_role"
    WITH CHECK (
        status = 'draft'
        AND has_m1_permission('shipment.write')
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = shipment_drafts.branch_id
              AND b.tenant_id = shipment_drafts.tenant_id
        )
        -- RLS on approved_consignees limits this lookup to a tenant-wide party
        -- or a branch-scoped party approved for the active branch.
        AND (
            consignee_id IS NULL
            OR EXISTS (
                SELECT 1 FROM approved_consignees c
                WHERE c.id = shipment_drafts.consignee_id
                  AND c.tenant_id = shipment_drafts.tenant_id
            )
        )
    );

CREATE POLICY shipment_update ON shipment_drafts
    FOR UPDATE TO :"runtime_role"
    USING (
        status = 'draft'
        AND has_m1_permission('shipment.write')
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = shipment_drafts.branch_id
              AND b.tenant_id = shipment_drafts.tenant_id
        )
    )
    WITH CHECK (
        has_m1_permission('shipment.write')
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND EXISTS (
            SELECT 1 FROM branches b
            WHERE b.id = shipment_drafts.branch_id
              AND b.tenant_id = shipment_drafts.tenant_id
        )
        AND (
            consignee_id IS NULL
            OR EXISTS (
                SELECT 1 FROM approved_consignees c
                WHERE c.id = shipment_drafts.consignee_id
                  AND c.tenant_id = shipment_drafts.tenant_id
            )
        )
    );

ALTER TABLE audit_events DROP CONSTRAINT audit_events_action_check;
ALTER TABLE audit_events ADD CHECK (action IN
    ('party.requested', 'party.approved', 'party.rejected', 'shipment.validated'));

CREATE POLICY shipment_audit_append ON audit_events
    FOR INSERT TO :"runtime_role"
    WITH CHECK (
        action = 'shipment.validated'
        AND actor_id IN (SELECT id FROM users)
        AND branch_id = nullif(current_setting('tms.branch_id', true), '')::uuid
        AND has_m1_permission('shipment.write')
        AND EXISTS (
            SELECT 1 FROM shipment_drafts s
            WHERE s.id = entity_id
              AND s.status = 'validated'
              AND s.tenant_id = audit_events.tenant_id
              AND s.branch_id = audit_events.branch_id
        )
    );

GRANT SELECT, INSERT ON shipment_drafts TO :"runtime_role";
GRANT UPDATE (
    version,
    status,
    customer,
    shipper,
    consignee_id,
    origin,
    destination,
    piece_count,
    gross_weight_kg,
    goods_description,
    incoterm_edition,
    incoterm_code,
    incoterm_named_place,
    notify_party
)
    ON shipment_drafts TO :"runtime_role";

COMMIT;
