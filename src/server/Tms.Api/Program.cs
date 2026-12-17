using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Microsoft.EntityFrameworkCore;
using System.Security.Claims;
using Tms.Infrastructure.Data;
using Tms.Api;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddOpenApi();
var authority = builder.Configuration["Authentication:Authority"];
var audience = builder.Configuration["Authentication:Audience"];
var local = builder.Environment.IsEnvironment("LocalPilot")
    ? new LocalPilot(builder.Configuration["Pilot:Accounts"] ?? throw new InvalidOperationException("Pilot account file required."))
    : null;
if (local is not null)
{
    if (!builder.Configuration.GetValue<bool>("Pilot:Enabled") || authority != null || audience != null ||
        builder.Configuration["Pilot:ContainerSas"] != null)
        throw new InvalidOperationException("The local pilot must run independently of cloud identity and storage.");
    builder.WebHost.ConfigureKestrel(server => server.Listen(System.Net.IPAddress.Loopback, 5198));
    audience = LocalPilot.Audience;
}
var branchLookupEnabled = local != null || !string.IsNullOrWhiteSpace(authority) && !string.IsNullOrWhiteSpace(audience);
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.Authority = authority;
        options.Audience = audience;
        options.MapInboundClaims = false;
        if (local is not null)
        {
            options.TokenValidationParameters.ValidIssuer = LocalPilot.Issuer;
            options.TokenValidationParameters.IssuerSigningKey = local.Key;
            options.TokenValidationParameters.ValidAlgorithms = ["HS512"];
            options.TokenValidationParameters.ValidateIssuerSigningKey = true;
        }
        if (builder.Configuration["Authentication:Scope"] is { Length: > 0 } required)
        {
            options.Events.OnTokenValidated = context =>
            {
                if (context.Principal?.FindFirstValue("scp")?.Split(' ').Contains(required) != true)
                    context.Fail("Delegated API scope required.");
                return Task.CompletedTask;
            };
        }
        options.TokenValidationParameters.ValidateIssuer = true;
        options.TokenValidationParameters.ValidateAudience = true;
        options.TokenValidationParameters.ValidateLifetime = true;
    });
builder.Services.AddAuthorization();
var pilot = builder.Configuration.GetValue<bool>("Pilot:Enabled");
if (pilot)
{
    if (!branchLookupEnabled || (local is null && !builder.Environment.IsDevelopment() &&
        (string.IsNullOrWhiteSpace(builder.Configuration["Authentication:Scope"]) ||
         string.IsNullOrWhiteSpace(builder.Configuration["Pilot:ClientId"]) ||
         string.IsNullOrWhiteSpace(builder.Configuration["Pilot:Authority"]) ||
         string.IsNullOrWhiteSpace(builder.Configuration["Pilot:ApiScope"]) ||
         string.IsNullOrWhiteSpace(builder.Configuration["Pilot:ContainerSas"]))))
        throw new InvalidOperationException("Pilot requires OIDC and production requires delegated scope and private storage.");
    builder.Services.AddSingleton<PilotFiles>();
}
builder.Services.AddScoped<BranchAccessReader>();
builder.Services.AddScoped<PartyApprovalStore>();

var connectionString = builder.Configuration.GetConnectionString("Tms");
if (string.IsNullOrWhiteSpace(connectionString))
{
    throw new InvalidOperationException(
        "The database connection string is missing. Set ConnectionStrings__Tms for local development.");
}

builder.Services.AddDbContext<TmsDbContext>(options => options.UseNpgsql(connectionString));
builder.Services
    .AddHealthChecks()
    .AddDbContextCheck<TmsDbContext>("postgres", tags: ["ready"]);

var app = builder.Build();
if (pilot)
{
    app.Use(async (context, next) =>
    {
        if (context.Request.Path.StartsWithSegments("/api"))
            context.Response.Headers.CacheControl = "no-store";
        context.Response.Headers.XContentTypeOptions = "nosniff";
        context.Response.Headers["Referrer-Policy"] = "no-referrer";
        context.Response.Headers["Content-Security-Policy"] = "frame-ancestors 'self'; object-src 'none'; base-uri 'self'";
        await next();
    });
}
app.UseDefaultFiles();
app.UseStaticFiles();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}

app.MapHealthChecks("/health/live", new HealthCheckOptions
{
    Predicate = _ => false
});

app.MapHealthChecks("/health/ready", new HealthCheckOptions
{
    Predicate = check => check.Tags.Contains("ready")
});

if (branchLookupEnabled)
{
    app.MapGet("/api/tenants/{tenantId:guid}/branches/{branchId:guid}", ReadBranchAsync)
        .RequireAuthorization();
    if (pilot)
    {
        _ = app.Services.GetRequiredService<PilotFiles>();
        if (local is not null)
            app.MapPost("/api/local-session", (LocalPilot.Login login) => local.SignIn(login));
        app.MapGet("/api/client-settings", (IConfiguration config) => Results.Ok(new
        {
            localPilot = local is not null,
            clientId = config["Pilot:ClientId"],
            authority = config["Pilot:Authority"],
            scope = config["Pilot:ApiScope"]
        }));
        app.MapPilot();
    }
    app.MapPartyEndpoints();
    app.MapShipmentEndpoints();
}

app.Run();

static async Task<IResult> ReadBranchAsync(
    Guid tenantId, Guid branchId, ClaimsPrincipal user, BranchAccessReader reader,
    CancellationToken cancellationToken)
{
    var issuer = user.FindFirstValue("iss");
    var subject = user.FindFirstValue("sub");
    if (string.IsNullOrWhiteSpace(issuer) || string.IsNullOrWhiteSpace(subject))
    {
        return Results.Unauthorized();
    }

    var branch = await reader.FindAsync(issuer, subject, tenantId, branchId, cancellationToken);
    return branch is null ? Results.NotFound() : Results.Ok(branch);
}

namespace Tms.Api
{
    public sealed class ApiAssemblyMarker { }
}
