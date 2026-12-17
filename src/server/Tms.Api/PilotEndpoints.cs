using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Tms.Infrastructure.Data;

namespace Tms.Api;

internal static class PilotEndpoints
{
    private sealed record AccountInput(Guid? Tenant, Guid? Branch, Guid? Member, string? Company,
        string? Agency, string? Airport, string? Role, string? Name, string? Code);
    private sealed record ClientInput(string? Name, string? City, string? Address);
    private sealed record EventInput(int Step);
    private sealed record ScheduleInput(DateTime? Departure);

    public static void MapPilot(this WebApplication app)
    {
        app.MapPost("/api/account/{op}", AccountAsync).RequireAuthorization();
        var group = app.MapGroup("/api/tenants/{tenantId:guid}/branches/{branchId:guid}/operations")
            .RequireAuthorization().AddEndpointFilter(ScopedAsync);
        group.MapGet("", ReadAsync);
        group.MapPost("/customers", (ClientInput input, TmsDbContext db, Guid tenantId, Guid branchId,
            CancellationToken ct) => CustomerAsync(input, db, tenantId, branchId, null, ct));
        group.MapPut("/customers/{id:guid}", CustomerAsync);
        group.MapPut("/{id:guid}/schedule", ScheduleAsync);
        group.MapPost("/{id:guid}/events", AdvanceAsync);
        group.MapPost("/{id:guid}/files", PilotFiles.UploadAsync);
        group.MapGet("/{id:guid}/files/{fileId:guid}", PilotFiles.DownloadAsync);
    }

    private static async Task<IResult> AccountAsync(string op, AccountInput input, ClaimsPrincipal user,
        TmsDbContext db, CancellationToken ct)
    {
        if (op is not ("register" or "list" or "join" or "team" or "invite" or "branch" or "settings" or "remove" or "role"))
            return Results.NotFound();
        if (op is "role" or "invite" && input.Role is not ("manager" or "operator")) return Results.BadRequest();
        if (op == "join" && input.Code?.Length != 64) return Results.BadRequest();
        var issuer = user.FindFirstValue("iss");
        var subject = user.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(issuer) || string.IsNullOrWhiteSpace(subject)) return Results.Unauthorized();
        var code = op == "invite" ? Convert.ToHexString(RandomNumberGenerator.GetBytes(32)) : input.Code;
        var digest = code is null ? null : Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(code)));
        var payload = JsonSerializer.Serialize(new
        {
            input.Tenant,
            input.Branch,
            input.Member,
            input.Company,
            input.Agency,
            input.Airport,
            input.Role,
            input.Name,
            digest
        }, JsonSerializerOptions.Web);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT set_config('tms.identity_issuer',{issuer},true),set_config('tms.identity_subject',{subject},true)
            """, ct);
        try
        {
            var result = await db.Database.SqlQuery<string>($"""
                SELECT pilot_account({op},{payload}::jsonb)::text AS "Value"
                """).SingleOrDefaultAsync(ct);
            if (result is null) return Results.NotFound();
            await tx.CommitAsync(ct);
            return op == "invite" ? Results.Ok(new { code }) : Results.Content(result, "application/json");
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            return Results.Conflict();
        }
    }

    private static async ValueTask<object?> ScopedAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        var db = http.RequestServices.GetRequiredService<TmsDbContext>();
        var ct = http.RequestAborted;
        var tenant = Guid.Parse((string)http.Request.RouteValues["tenantId"]!);
        var branch = Guid.Parse((string)http.Request.RouteValues["branchId"]!);
        var scope = PartyEndpoints.GetScope(tenant, branch, http.User);
        if (scope is null) return Results.Unauthorized();
        await using var tx = await scope.BeginAsync(db, ct);
        if (!await db.Database.SqlQuery<bool>($"SELECT pilot_access({tenant},{branch}) AS \"Value\"").SingleAsync(ct))
            return Results.NotFound();
        try
        {
            var result = await next(context);
            await tx.CommitAsync(ct);
            return result;
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            return Results.Conflict();
        }
    }

    private static async Task<IResult> ReadAsync(TmsDbContext db, Guid tenantId, Guid branchId, CancellationToken ct)
    {
        var json = await db.Database.SqlQuery<string>($"""
            SELECT jsonb_build_object(
              'clients',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'city',city,'address',address) ORDER BY name)
               FROM customers WHERE tenant_id={tenantId} AND branch_id={branchId}),'[]'),
              'records',coalesce((SELECT jsonb_object_agg(s.id,jsonb_build_object(
               'departure',coalesce(to_char(p.departure,'YYYY-MM-DD"T"HH24:MI'),''),
               'files',coalesce((SELECT jsonb_agg(jsonb_build_object('name',filename,'id',f.id) ORDER BY created_at)
                 FROM shipment_files f WHERE f.shipment_id=s.id AND f.tenant_id=s.tenant_id AND f.branch_id=s.branch_id),'[]'),
               'milestones',coalesce((SELECT jsonb_agg((extract(epoch FROM occurred_at)*1000)::bigint ORDER BY step)
                 FROM shipment_events e WHERE e.shipment_id=s.id AND e.tenant_id=s.tenant_id AND e.branch_id=s.branch_id),'[]')))
               FROM shipment_drafts s LEFT JOIN shipment_schedule p ON p.shipment_id=s.id AND p.tenant_id=s.tenant_id AND p.branch_id=s.branch_id
               WHERE s.tenant_id={tenantId} AND s.branch_id={branchId}),jsonb_build_object()))::text AS "Value"
            """).SingleAsync(ct);
        return Results.Content(json, "application/json");
    }

    private static async Task<IResult> CustomerAsync(ClientInput input, TmsDbContext db, Guid tenantId, Guid branchId,
        Guid? id, CancellationToken ct)
    {
        var name = input.Name?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > 120 || input.City?.Length > 90 || input.Address?.Length > 160)
            return Results.BadRequest();
        var city = input.City?.Trim() ?? "";
        var address = input.Address?.Trim() ?? "";
        var count = id.HasValue ? await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE customers SET name={name},city={city},address={address}
            WHERE tenant_id={tenantId} AND branch_id={branchId} AND id={id}
            """, ct) : await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO customers(tenant_id,branch_id,name,city,address) VALUES({tenantId},{branchId},{name},{city},{address})
            """, ct);
        return count == 1 ? Results.NoContent() : Results.NotFound();
    }

    private static async Task<IResult> ScheduleAsync(Guid tenantId, Guid branchId, Guid id, ScheduleInput input,
        TmsDbContext db, CancellationToken ct)
    {
        if (input.Departure is { Kind: not DateTimeKind.Unspecified }) return Results.BadRequest();
        var count = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO shipment_schedule(shipment_id,tenant_id,branch_id,departure)
            SELECT id,tenant_id,branch_id,{input.Departure?.ToString("s", System.Globalization.CultureInfo.InvariantCulture)}::timestamp FROM shipment_drafts
            WHERE id={id} AND tenant_id={tenantId} AND branch_id={branchId}
            ON CONFLICT(shipment_id) DO UPDATE SET departure=excluded.departure
            """, ct);
        return count == 1 ? Results.NoContent() : Results.NotFound();
    }

    private static async Task<IResult> AdvanceAsync(Guid tenantId, Guid branchId, Guid id, EventInput input,
        TmsDbContext db, CancellationToken ct)
    {
        if (input.Step is < 1 or > 4) return Results.BadRequest();
        var count = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO shipment_events(shipment_id,tenant_id,branch_id,step,actor)
            SELECT id,tenant_id,branch_id,{input.Step},(SELECT id FROM users) FROM shipment_drafts
            WHERE id={id} AND tenant_id={tenantId} AND branch_id={branchId} AND status='validated'
            AND {input.Step}=1+(SELECT count(*) FROM shipment_events WHERE shipment_id={id}
                AND tenant_id={tenantId} AND branch_id={branchId})
            """, ct);
        return count == 1 ? Results.NoContent() : Results.Conflict();
    }
}
