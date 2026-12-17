using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Tms.Api;

// Only the dedicated LocalPilot host supplies these high-entropy access keys.
// Identities survive restarts, while signed sessions expire on restart.
internal sealed class LocalPilot
{
    internal const string Issuer = "https://pilot.local.invalid";
    internal const string Audience = "airfreight-local";
    internal readonly SymmetricSecurityKey Key = new(RandomNumberGenerator.GetBytes(64));
    private readonly Dictionary<string, string> hashes;

    internal LocalPilot(string path)
    {
        hashes = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(path))
            ?? throw new InvalidOperationException("Missing pilot accounts.");
        if (hashes.Count == 0 || hashes.Any(x => x.Key.Length == 0 || Convert.FromHexString(x.Value).Length != 32))
            throw new InvalidOperationException("Invalid pilot accounts.");
    }

    internal sealed record Login(string? Code);

    internal IResult SignIn(Login login)
    {
        if (login.Code?.Length != 48) return Results.Unauthorized();
        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(login.Code));
        var subject = hashes.FirstOrDefault(pair =>
            CryptographicOperations.FixedTimeEquals(digest, Convert.FromHexString(pair.Value))).Key;
        if (subject is null) return Results.Unauthorized();
        var token = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = Issuer,
            Audience = Audience,
            Subject = new ClaimsIdentity([new Claim("sub", subject), new Claim("scp", "pilot.access")]),
            Expires = DateTime.UtcNow.AddHours(4),
            SigningCredentials = new SigningCredentials(Key, SecurityAlgorithms.HmacSha512)
        });
        return Results.Ok(new { token });
    }
}
