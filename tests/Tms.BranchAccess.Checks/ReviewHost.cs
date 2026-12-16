using System.Net;
using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Protocols;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;

internal static class ReviewHost
{
    private const int Port = 5188;
    private const string Issuer = "https://identity.example.invalid";
    private const string Audience = "tms-local-review";
    private const string Chicago = "/api/tenants/10000000-0000-0000-0000-000000000001/branches/30000000-0000-0000-0000-000000000001";
    private const string Dallas = "/api/tenants/10000000-0000-0000-0000-000000000001/branches/30000000-0000-0000-0000-000000000002";

    public static async Task RunAsync(string connection, string dist)
    {
        using var assets = new PhysicalFileProvider(Path.GetFullPath(dist));
        if (!assets.GetFileInfo("index.html").Exists)
            throw new InvalidOperationException("Build the review web assets first.");
        using var rsa = RSA.Create(2048);
        var key = new RsaSecurityKey(rsa);
        Environment.SetEnvironmentVariable("ConnectionStrings__Tms", connection);
        Environment.SetEnvironmentVariable("Authentication__Authority", Issuer);
        Environment.SetEnvironmentVariable("Authentication__Audience", Audience);
        using var factory = new WebApplicationFactory<Tms.Api.ApiAssemblyMarker>().WithWebHostBuilder(builder =>
        {
            builder.UseContentRoot(AppContext.BaseDirectory);
            builder.ConfigureServices(services =>
            {
                services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
                {
                    var metadata = new OpenIdConnectConfiguration { Issuer = Issuer };
                    metadata.SigningKeys.Add(key);
                    options.ConfigurationManager = new StaticConfigurationManager<OpenIdConnectConfiguration>(metadata);
                });
                services.AddSingleton<IStartupFilter>(new ReviewRoutes(assets, key));
            });
        });
        factory.UseKestrel(options => options.Listen(IPAddress.Loopback, Port));
        using var client = factory.CreateClient();
        Console.WriteLine($"Review workspace: http://127.0.0.1:{Port}/?review=1");
        using var stop = new CancellationTokenSource();
        Console.CancelKeyPress += (_, args) => { args.Cancel = true; stop.Cancel(); };
        using var terminate = System.Runtime.InteropServices.PosixSignalRegistration.Create(
            System.Runtime.InteropServices.PosixSignal.SIGTERM, signal => { signal.Cancel = true; stop.Cancel(); });
        try { await Task.Delay(Timeout.InfiniteTimeSpan, stop.Token); }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
    }

    private sealed class ReviewRoutes(PhysicalFileProvider assets, SecurityKey key) : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use(async (context, continuation) =>
            {
                if (context.Request.Host.Host != "127.0.0.1" || context.Request.Host.Port != Port)
                {
                    context.Response.StatusCode = 400;
                    return;
                }

                if (context.Request.Path == "/review-session")
                {
                    if (!HttpMethods.IsPost(context.Request.Method) ||
                        context.Request.Headers.Origin != $"http://127.0.0.1:{Port}" ||
                        context.Request.Headers["X-Tms-Review"] != "local")
                    {
                        context.Response.StatusCode = 403;
                        return;
                    }

                    var (subject, path) = context.Request.Query["role"].ToString() switch
                    {
                        "operator" => ("demo-operator", Chicago),
                        "manager" => ("demo-manager", Chicago),
                        "dallas" => ("demo-dallas-operator", Dallas),
                        _ => ("", "")
                    };
                    if (subject.Length == 0)
                    {
                        context.Response.StatusCode = 400;
                        return;
                    }

                    var token = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
                    {
                        Issuer = Issuer,
                        Audience = Audience,
                        Subject = new ClaimsIdentity([new Claim("sub", subject)]),
                        Expires = DateTime.UtcNow.AddMinutes(30),
                        SigningCredentials = new SigningCredentials(key, SecurityAlgorithms.RsaSha256)
                    });
                    context.Response.Headers.CacheControl = "no-store";
                    await context.Response.WriteAsJsonAsync(new { token, path });
                    return;
                }

                await continuation();
            });
            app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = assets });
            app.UseStaticFiles(new StaticFileOptions { FileProvider = assets });
            next(app);
        };
    }
}
