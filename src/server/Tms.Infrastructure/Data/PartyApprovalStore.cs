using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Tms.Infrastructure.Data;

public sealed record Consignee(Guid Id, string Name, string VisibilityScope);
public sealed record PartyRequest(
    Guid Id,
    string Name,
    string Status,
    string? VisibilityScope,
    Guid? DecidedBy);
public sealed record AuditEvent(
    Guid Id, Guid ActorId, Guid EntityId, string Action, string? Reason, string? VisibilityScope, DateTime OccurredAt);

public enum PartyWriteOutcome { Success, Inaccessible, Forbidden, Conflict }

public sealed class PartyApprovalStore(TmsDbContext db)
{
    public async Task<(PartyWriteOutcome Access, IReadOnlyList<AuditEvent> Events)> ListAuditAsync(
        RequestScope scope, CancellationToken ct)
    {
        await using var transaction = await scope.BeginAsync(db, ct);
        var access = await CheckPermissionAsync(scope, "audit.view", ct);
        if (access != PartyWriteOutcome.Success)
        {
            return (access, []);
        }

        var events = await db.Database.SqlQuery<AuditEvent>($"""
            SELECT id AS "Id", actor_id AS "ActorId", entity_id AS "EntityId",
                action AS "Action", reason AS "Reason",
                visibility_scope AS "VisibilityScope", occurred_at AS "OccurredAt"
            FROM audit_events WHERE tenant_id = {scope.TenantId} AND branch_id = {scope.BranchId}
            """).OrderByDescending(entry => entry.OccurredAt).ThenBy(entry => entry.Id).Take(100).ToListAsync(ct);
        return (access, events);
    }

    public async Task<(PartyWriteOutcome Access, IReadOnlyList<Consignee> Consignees)> ListConsigneesAsync(
        RequestScope scope, CancellationToken ct)
    {
        await using var transaction = await scope.BeginAsync(db, ct);
        var access = await CheckPermissionAsync(scope, "party.read", ct);
        if (access != PartyWriteOutcome.Success)
        {
            return (access, []);
        }

        var consignees = await db.Database.SqlQuery<Consignee>($"""
            SELECT id AS "Id", name AS "Name", visibility_scope AS "VisibilityScope"
            FROM approved_consignees
            WHERE tenant_id = {scope.TenantId}
                AND (visibility_scope = 'tenant' OR (visibility_scope = 'branch' AND branch_id = {scope.BranchId}))
            """).OrderBy(party => party.Name).ThenBy(party => party.Id).ToListAsync(ct);
        return (access, consignees);
    }

    public async Task<IReadOnlyList<PartyRequest>?> ListRequestsAsync(RequestScope scope, CancellationToken ct)
    {
        await using var transaction = await scope.BeginAsync(db, ct);
        if (!await CanReadBranchAsync(scope, ct))
        {
            return null;
        }

        return await db.Database.SqlQuery<PartyRequest>($"""
            SELECT id AS "Id", name AS "Name", status AS "Status",
                visibility_scope AS "VisibilityScope", decided_by AS "DecidedBy"
            FROM party_requests
            WHERE tenant_id = {scope.TenantId} AND branch_id = {scope.BranchId}
            """).OrderBy(request => request.Name).ThenBy(request => request.Id).ToListAsync(ct);
    }

    public async Task<PartyWriteOutcome> RequestAsync(RequestScope scope, Guid requestId, string name, CancellationToken ct)
    {
        await using var transaction = await scope.BeginAsync(db, ct);
        var access = await CheckPermissionAsync(scope, "party.request", ct);
        if (access != PartyWriteOutcome.Success)
        {
            return access;
        }

        var inserted = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO party_requests (id, tenant_id, branch_id, requester_id, name)
            SELECT {requestId}, {scope.TenantId}, {scope.BranchId}, id, {name} FROM users
            """, ct);
        if (inserted != 1 ||
            await AppendAuditAsync(scope, requestId, "party.requested", reason: null, visibilityScope: null, ct) != 1)
        {
            return PartyWriteOutcome.Inaccessible;
        }
        await transaction.CommitAsync(ct);
        return PartyWriteOutcome.Success;
    }

    public async Task<PartyWriteOutcome> DecideAsync(
        RequestScope scope,
        Guid requestId,
        string reason,
        bool approve,
        string? visibilityScope,
        CancellationToken ct)
    {
        await using var transaction = await scope.BeginAsync(db, ct);
        var access = await CheckPermissionAsync(scope, "party.approve", ct);
        if (access != PartyWriteOutcome.Success)
        {
            return access;
        }

        var request = await db.Database.SqlQuery<PartyRequest>($"""
            SELECT id AS "Id", name AS "Name", status AS "Status",
                visibility_scope AS "VisibilityScope", decided_by AS "DecidedBy"
            FROM party_requests
            WHERE id = {requestId} AND tenant_id = {scope.TenantId} AND branch_id = {scope.BranchId}
            """).SingleOrDefaultAsync(ct);
        if (request is null)
        {
            return PartyWriteOutcome.Inaccessible;
        }

        var status = approve ? "approved" : "rejected";
        var selectedVisibility = approve ? visibilityScope : null;
        // PostgreSQL resolves the actor from the verified identity settings.
        // The RLS policy separately rejects an actor who created the request.
        var updated = await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE party_requests
            SET status = {status},
                visibility_scope = {selectedVisibility},
                decided_by = (SELECT id FROM users)
            WHERE id = {requestId} AND tenant_id = {scope.TenantId} AND branch_id = {scope.BranchId}
              AND status = 'pending'
            """, ct);
        if (updated != 1)
        {
            return PartyWriteOutcome.Conflict;
        }

        if (approve)
        {
            var result = await CreateConsigneeAsync(scope, request, selectedVisibility!, ct);
            if (result != PartyWriteOutcome.Success) return result;
        }

        if (await AppendAuditAsync(scope, requestId, $"party.{status}", reason, selectedVisibility, ct) != 1)
        {
            return PartyWriteOutcome.Inaccessible;
        }
        await transaction.CommitAsync(ct);
        return PartyWriteOutcome.Success;
    }

    private async Task<PartyWriteOutcome> CreateConsigneeAsync(
        RequestScope scope,
        PartyRequest request,
        string visibilityScope,
        CancellationToken ct)
    {
        try
        {
            // A tenant-wide party deliberately stores no branch_id. A
            // branch-scoped party keeps the request branch as its usage scope.
            Guid? usageBranchId = visibilityScope == "branch" ? scope.BranchId : null;
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO approved_consignees (
                    id, tenant_id, request_branch_id, visibility_scope, branch_id, name)
                VALUES (
                    {request.Id}, {scope.TenantId}, {scope.BranchId},
                    {visibilityScope}, {usageBranchId}, {request.Name})
                """, ct);
        }
        catch (PostgresException exception) when (
            exception.SqlState == PostgresErrorCodes.UniqueViolation &&
            exception.ConstraintName is
                "approved_tenant_consignee_name" or
                "approved_branch_consignee_name")
        {
            return PartyWriteOutcome.Conflict;
        }

        return PartyWriteOutcome.Success;
    }

    private Task<bool> CanReadBranchAsync(RequestScope scope, CancellationToken ct) =>
        db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (
                SELECT 1 FROM branches WHERE id = {scope.BranchId} AND tenant_id = {scope.TenantId}
            ) AS "Value"
            """).SingleAsync(ct);

    private async Task<PartyWriteOutcome> CheckPermissionAsync(RequestScope scope, string permission, CancellationToken ct)
    {
        if (!await CanReadBranchAsync(scope, ct))
        {
            return PartyWriteOutcome.Inaccessible;
        }

        var allowed = await db.Database.SqlQuery<bool>($"""
            SELECT has_m1_permission({permission}) AS "Value"
            """).SingleAsync(ct);
        return allowed ? PartyWriteOutcome.Success : PartyWriteOutcome.Forbidden;
    }

    private Task<int> AppendAuditAsync(RequestScope scope, Guid entityId, string action,
        string? reason, string? visibilityScope, CancellationToken ct) =>
        db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO audit_events (id, tenant_id, branch_id, actor_id, action, entity_id, reason, visibility_scope)
            SELECT {Guid.NewGuid()}, {scope.TenantId}, {scope.BranchId}, id, {action}, {entityId}, {reason}, {visibilityScope}
            FROM users
            """, ct);
}
