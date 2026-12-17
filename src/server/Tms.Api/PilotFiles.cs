using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Tms.Infrastructure.Data;

namespace Tms.Api;

internal sealed class PilotFiles : IDisposable
{
    private readonly HttpClient http = new(new HttpClientHandler { AllowAutoRedirect = false })
    { Timeout = TimeSpan.FromSeconds(30) };
    private readonly Uri? container;
    public PilotFiles(IConfiguration config)
    {
        if (config["Pilot:ContainerSas"] is { Length: > 0 } url)
        {
            container = new Uri(url);
            if (container.Scheme != "https" || !container.Host.EndsWith(".blob.core.windows.net", StringComparison.OrdinalIgnoreCase)
                || container.Query.Length == 0) throw new InvalidOperationException("Invalid private blob container configuration.");
        }
    }
    public void Dispose() => http.Dispose();
    private Uri Location(Guid tenant, Guid branch, Guid shipment, Guid file) =>
        new UriBuilder(container!) { Path = $"{container!.AbsolutePath.TrimEnd('/')}/{tenant}/{branch}/{shipment}/{file}" }.Uri;

    private sealed record Stored(string Filename, string Checksum, byte[]? Content);
    internal static async Task<IResult> UploadAsync(HttpRequest request, string filename, Guid tenantId, Guid branchId,
        Guid id, TmsDbContext db, PilotFiles storage, CancellationToken ct)
    {
        const int limit = 5 * 1024 * 1024;
        if (request.ContentLength is null or <= 0 or > limit || filename.Length is < 1 or > 150 ||
            filename.Any(char.IsControl) || filename.Contains('/') || filename.Contains('\\') ||
            Path.GetExtension(filename).ToLowerInvariant() is not (".pdf" or ".png" or ".jpg" or ".jpeg"))
            return Results.BadRequest();
        if (!await db.Database.SqlQuery<bool>($"""
            SELECT EXISTS(SELECT FROM shipment_drafts WHERE id={id} AND tenant_id={tenantId} AND branch_id={branchId}) AS "Value"
            """).SingleAsync(ct)) return Results.NotFound();
        var bytes = new byte[(int)request.ContentLength.Value];
        await request.Body.ReadExactlyAsync(bytes, ct);
        var valid = Path.GetExtension(filename).ToLowerInvariant() switch
        {
            ".pdf" => bytes.AsSpan().StartsWith("%PDF-"u8),
            ".png" => bytes.AsSpan().StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }),
            _ => bytes.AsSpan().StartsWith(new byte[] { 255, 216, 255 })
        };
        if (!valid) return Results.BadRequest();
        var fileId = Guid.NewGuid();
        var checksum = Convert.ToHexString(SHA256.HashData(bytes));
        if (storage.container != null)
        {
            using var put = new HttpRequestMessage(HttpMethod.Put, storage.Location(tenantId, branchId, id, fileId))
            { Content = new ByteArrayContent(bytes) };
            put.Headers.Add("x-ms-blob-type", "BlockBlob");
            put.Headers.Add("If-None-Match", "*");
            using var result = await storage.http.SendAsync(put, ct);
            if (!result.IsSuccessStatusCode) return Results.StatusCode(502);
        }
        byte[]? content = storage.container == null ? bytes : null;
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO shipment_files(id,shipment_id,tenant_id,branch_id,filename,checksum,bytes,content,actor)
            VALUES({fileId},{id},{tenantId},{branchId},{filename},{checksum},{bytes.Length},{content},(SELECT id FROM users))
            """, ct);
        return Results.NoContent();
    }

    internal static async Task<IResult> DownloadAsync(HttpResponse response, Guid tenantId, Guid branchId, Guid id,
        Guid fileId, TmsDbContext db, PilotFiles storage, CancellationToken ct)
    {
        var file = await db.Database.SqlQuery<Stored>($"""
            SELECT filename AS "Filename",checksum AS "Checksum",content AS "Content" FROM shipment_files
            WHERE id={fileId} AND shipment_id={id} AND tenant_id={tenantId} AND branch_id={branchId}
            """).SingleOrDefaultAsync(ct);
        if (file is null) return Results.NotFound();
        if (file.Content is null && storage.container is null) return Results.StatusCode(503);
        var bytes = file.Content ?? await storage.http.GetByteArrayAsync(storage.Location(tenantId, branchId, id, fileId), ct);
        if (Convert.ToHexString(SHA256.HashData(bytes)) != file.Checksum) return Results.StatusCode(502);
        response.Headers.CacheControl = "private, no-store";
        response.Headers.XContentTypeOptions = "nosniff";
        return Results.File(bytes, "application/octet-stream", file.Filename);
    }
}
