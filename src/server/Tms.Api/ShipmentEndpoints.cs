using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Tms.Infrastructure.Data;

namespace Tms.Api;

internal static class ShipmentEndpoints
{
    public static void MapShipmentEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/tenants/{tenantId:guid}/branches/{branchId:guid}/shipments")
            .RequireAuthorization();
        group.MapGet("", ListAsync);
        group.MapPost("", (Guid tenantId, Guid branchId, ClaimsPrincipal user, DraftInput input,
            TmsDbContext db, CancellationToken ct) => SaveAsync(tenantId, branchId, null, user, input, db, ct));
        group.MapPut("/{id:guid}", (Guid tenantId, Guid branchId, Guid id, ClaimsPrincipal user, DraftInput input,
            TmsDbContext db, CancellationToken ct) => SaveAsync(tenantId, branchId, id, user, input, db, ct));
        group.MapPost("/{id:guid}/validate", ValidateAsync);
    }

    private static async Task<IResult> ListAsync(Guid tenantId, Guid branchId, ClaimsPrincipal user,
        TmsDbContext db, CancellationToken ct)
    {
        var scope = PartyEndpoints.GetScope(tenantId, branchId, user);
        if (scope is null) return Results.Unauthorized();
        await using var transaction = await scope.BeginAsync(db, ct);
        var access = await CheckAccessAsync(tenantId, branchId, db, ct);
        if (access is not null) return access;
        var drafts = await db.Database.SqlQuery<Draft>($"""
            SELECT id AS "Id", version AS "Version", status AS "Status",
                customer AS "Customer", shipper AS "Shipper", consignee_id AS "ConsigneeId",
                origin AS "Origin", destination AS "Destination", piece_count AS "PieceCount",
                gross_weight_kg AS "GrossWeightKg", goods_description AS "GoodsDescription",
                incoterm_edition AS "IncotermEdition", incoterm_code AS "IncotermCode",
                incoterm_named_place AS "IncotermNamedPlace", notify_party AS "NotifyParty"
            FROM shipment_drafts WHERE tenant_id = {tenantId} AND branch_id = {branchId}
            """).OrderBy(draft => draft.Id).Take(100).ToListAsync(ct);
        return Results.Ok(drafts);
    }

    private static async Task<IResult> SaveAsync(Guid tenantId, Guid branchId, Guid? id,
        ClaimsPrincipal user, DraftInput input, TmsDbContext db, CancellationToken ct)
    {
        var scope = PartyEndpoints.GetScope(tenantId, branchId, user);
        if (scope is null) return Results.Unauthorized();
        if (input.PieceCount <= 0 || input.GrossWeightKg <= 0 || (id.HasValue && input.Version is not > 0))
        {
            return Results.BadRequest(new
            {
                error = "When supplied, piece count and gross weight must be positive; edits also require the current version."
            });
        }

        // Empty form values become NULL so an incomplete draft can be saved and
        // later produce precise validation errors.
        input = input with
        {
            Customer = Normalize(input.Customer),
            Shipper = Normalize(input.Shipper),
            Origin = Normalize(input.Origin)?.ToUpperInvariant(),
            Destination = Normalize(input.Destination)?.ToUpperInvariant(),
            GoodsDescription = Normalize(input.GoodsDescription),
            IncotermCode = Normalize(input.IncotermCode)?.ToUpperInvariant(),
            IncotermNamedPlace = Normalize(input.IncotermNamedPlace),
            NotifyParty = Normalize(input.NotifyParty)
        };

        await using var transaction = await scope.BeginAsync(db, ct);
        var access = await CheckAccessAsync(tenantId, branchId, db, ct);
        if (access is not null) return access;
        if (input.IncotermEdition.HasValue != (input.IncotermCode is not null))
        {
            return Results.ValidationProblem(new Dictionary<string, string[]>
            {
                ["incotermCode"] = ["Supply both the Incoterm code and edition, or leave both blank."]
            });
        }
        if (input.ConsigneeId is not null &&
            !await IsEligibleConsigneeAsync(scope, input.ConsigneeId.Value, db, ct))
        {
            return Results.BadRequest(new
            {
                error = "Choose an approved consignee available to this branch."
            });
        }

        var shipmentId = id ?? Guid.NewGuid();
        try
        {
            var count = id.HasValue
                ? await db.Database.ExecuteSqlInterpolatedAsync($"""
                    UPDATE shipment_drafts
                    SET customer = {input.Customer}, shipper = {input.Shipper},
                        consignee_id = {input.ConsigneeId}, origin = {input.Origin},
                        destination = {input.Destination}, piece_count = {input.PieceCount},
                        gross_weight_kg = {input.GrossWeightKg},
                        goods_description = {input.GoodsDescription},
                        incoterm_edition = {input.IncotermEdition},
                        incoterm_code = {input.IncotermCode},
                        incoterm_named_place = {input.IncotermNamedPlace},
                        notify_party = {input.NotifyParty},
                        version = version + 1
                    WHERE id = {shipmentId} AND tenant_id = {tenantId} AND branch_id = {branchId}
                        AND version = {input.Version} AND status = 'draft'
                    """, ct)
                : await db.Database.ExecuteSqlInterpolatedAsync($"""
                    INSERT INTO shipment_drafts (
                        id, tenant_id, branch_id, customer, shipper, consignee_id,
                        origin, destination, piece_count, gross_weight_kg,
                        goods_description, incoterm_edition, incoterm_code,
                        incoterm_named_place, notify_party)
                    VALUES (
                        {shipmentId}, {tenantId}, {branchId}, {input.Customer}, {input.Shipper},
                        {input.ConsigneeId}, {input.Origin}, {input.Destination}, {input.PieceCount},
                        {input.GrossWeightKg}, {input.GoodsDescription}, {input.IncotermEdition},
                        {input.IncotermCode}, {input.IncotermNamedPlace}, {input.NotifyParty})
                    """, ct);
            if (count != 1)
                return await ReadAsync(tenantId, branchId, shipmentId, db, ct) is null
                    ? Results.NotFound() : Results.Conflict();
        }
        catch (PostgresException exception) when (
            exception.SqlState is PostgresErrorCodes.ForeignKeyViolation or PostgresErrorCodes.CheckViolation)
        {
            return Results.BadRequest(new
            {
                error = "Check the text lengths, approved consignee, airport codes, Incoterm, piece count, and weight."
            });
        }

        var draft = await ReadAsync(tenantId, branchId, shipmentId, db, ct);
        await transaction.CommitAsync(ct);
        return Results.Json(draft, statusCode: id.HasValue ? 200 : 201);
    }

    private static async Task<IResult> ValidateAsync(Guid tenantId, Guid branchId, Guid id, ClaimsPrincipal user,
        ValidateInput input, TmsDbContext db, CancellationToken ct)
    {
        var scope = PartyEndpoints.GetScope(tenantId, branchId, user);
        if (scope is null) return Results.Unauthorized();
        await using var transaction = await scope.BeginAsync(db, ct);
        var access = await CheckAccessAsync(tenantId, branchId, db, ct);
        if (access is not null) return access;
        var draft = await ReadAsync(tenantId, branchId, id, db, ct);
        if (draft is null) return Results.NotFound();
        if (draft.Version != input.Version || draft.Status != "draft") return Results.Conflict();
        var errors = new Dictionary<string, string[]>();
        if (draft.Customer is null) errors["customer"] = ["Enter the customer."];
        if (draft.Shipper is null) errors["shipper"] = ["Enter the shipper."];
        // A saved reference is not proof that the consignee is still eligible for this branch.
        if (draft.ConsigneeId is not Guid consigneeId || !await IsEligibleConsigneeAsync(scope, consigneeId, db, ct))
            errors["consigneeId"] = ["Select an approved consignee available to this branch."];
        if (draft.Origin is null) errors["origin"] = ["Select an origin airport."];
        if (draft.Destination is null || draft.Destination == draft.Origin)
            errors["destination"] = ["Select a destination airport different from the origin."];
        if (draft.PieceCount is null) errors["pieceCount"] = ["Enter the piece count."];
        if (draft.GrossWeightKg is null) errors["grossWeightKg"] = ["Enter gross weight."];
        if (draft.GoodsDescription is null)
            errors["goodsDescription"] = ["Describe the goods."];
        if (draft.IncotermEdition is null || draft.IncotermCode is null)
            errors["incotermCode"] = ["Select an Incoterm."];
        if (draft.IncotermNamedPlace is null)
            errors["incotermNamedPlace"] = ["Enter the Incoterm named place."];
        if (errors.Count > 0) return Results.ValidationProblem(errors);
        var updated = await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE shipment_drafts SET status = 'validated', version = version + 1
            WHERE id = {id} AND tenant_id = {tenantId} AND branch_id = {branchId}
                AND version = {input.Version} AND status = 'draft'
            """, ct);
        if (updated != 1) return Results.Conflict();
        var audited = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO audit_events (id, tenant_id, branch_id, actor_id, action, entity_id)
            SELECT {Guid.NewGuid()}, {tenantId}, {branchId}, id, 'shipment.validated', {id} FROM users
            """, ct);
        if (audited != 1) return Results.NotFound();
        await transaction.CommitAsync(ct);
        return Results.Ok(draft with { Status = "validated", Version = draft.Version + 1 });
    }

    private static async Task<IResult?> CheckAccessAsync(Guid tenantId, Guid branchId, TmsDbContext db, CancellationToken ct)
    {
        var branch = await db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (SELECT 1 FROM branches WHERE id = {branchId} AND tenant_id = {tenantId}) AS "Value"
            """).SingleAsync(ct);
        if (!branch) return Results.NotFound();
        var allowed = await db.Database.SqlQuery<bool>($"""
            SELECT has_m1_permission('shipment.write') AS "Value"
            """).SingleAsync(ct);
        return allowed ? null : Results.Forbid();
    }

    private static Task<Draft?> ReadAsync(Guid tenantId, Guid branchId, Guid id, TmsDbContext db, CancellationToken ct) =>
        db.Database.SqlQuery<Draft>($"""
            SELECT id AS "Id", version AS "Version", status AS "Status",
                customer AS "Customer", shipper AS "Shipper", consignee_id AS "ConsigneeId",
                origin AS "Origin", destination AS "Destination", piece_count AS "PieceCount",
                gross_weight_kg AS "GrossWeightKg", goods_description AS "GoodsDescription",
                incoterm_edition AS "IncotermEdition", incoterm_code AS "IncotermCode",
                incoterm_named_place AS "IncotermNamedPlace", notify_party AS "NotifyParty"
            FROM shipment_drafts WHERE id = {id} AND tenant_id = {tenantId} AND branch_id = {branchId}
            """).SingleOrDefaultAsync(ct);

    private static Task<bool> IsEligibleConsigneeAsync(
        RequestScope scope,
        Guid consigneeId,
        TmsDbContext db,
        CancellationToken ct) =>
        db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (
                SELECT 1
                FROM approved_consignees
                WHERE id = {consigneeId} AND tenant_id = {scope.TenantId}
                    AND (visibility_scope = 'tenant' OR (visibility_scope = 'branch' AND branch_id = {scope.BranchId}))
            ) AS "Value"
            """).SingleAsync(ct);

    private static string? Normalize(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private sealed record DraftInput(
        string? Customer,
        string? Shipper,
        Guid? ConsigneeId,
        string? Origin,
        string? Destination,
        int? PieceCount,
        decimal? GrossWeightKg,
        string? GoodsDescription,
        short? IncotermEdition,
        string? IncotermCode,
        string? IncotermNamedPlace,
        string? NotifyParty,
        int? Version);
    private sealed record ValidateInput(int Version);
    private sealed record Draft(
        Guid Id,
        int Version,
        string Status,
        string? Customer,
        string? Shipper,
        Guid? ConsigneeId,
        string? Origin,
        string? Destination,
        int? PieceCount,
        decimal? GrossWeightKg,
        string? GoodsDescription,
        short? IncotermEdition,
        string? IncotermCode,
        string? IncotermNamedPlace,
        string? NotifyParty);
}
