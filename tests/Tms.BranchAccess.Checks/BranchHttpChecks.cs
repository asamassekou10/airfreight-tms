using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Protocols;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;
using Npgsql;
using Tms.Infrastructure.Data;

internal static class BranchHttpChecks
{
    public static async Task RunAsync(string connectionString, TmsDbContext fixtureDb, string issuer, Guid tenant,
        Guid otherTenant, Guid chicago, Guid dallas, Guid frankfurt)
    {
        const string audience = "tms-fixture-api";
        using var signingRsa = RSA.Create(2048);
        using var otherRsa = RSA.Create(2048);
        var signingKey = new RsaSecurityKey(signingRsa);
        // The standalone check process supplies configuration before the API entry point runs.
        Environment.SetEnvironmentVariable("ConnectionStrings__Tms", connectionString);
        Environment.SetEnvironmentVariable("Authentication__Authority", issuer);
        Environment.SetEnvironmentVariable("Authentication__Audience", audience);
        Environment.SetEnvironmentVariable("Pilot__Enabled","true");
        Environment.SetEnvironmentVariable("Pilot__ContainerSas",null);
        Environment.SetEnvironmentVariable("Authentication__Scope","pilot.access");
        using var factory = new WebApplicationFactory<Tms.Api.ApiAssemblyMarker>().WithWebHostBuilder(builder =>
        {
            builder.UseContentRoot(AppContext.BaseDirectory);
            builder.ConfigureServices(services =>
                services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
                {
                    // Supply test metadata while keeping the real bearer validation handler.
                    var metadata = new OpenIdConnectConfiguration { Issuer = issuer };
                    metadata.SigningKeys.Add(signingKey);
                    options.ConfigurationManager = new StaticConfigurationManager<OpenIdConnectConfiguration>(metadata);
                }));
        });
        using var client = factory.CreateClient();
        var validToken = Token(signingKey, audience);
        await CheckAsync("anonymous", tenant, chicago, null, HttpStatusCode.Unauthorized);
        await CheckAsync("invalid signature", tenant, chicago, Token(new RsaSecurityKey(otherRsa), audience), HttpStatusCode.Unauthorized);
        await CheckAsync("wrong audience", tenant, chicago, Token(signingKey, "another-api"), HttpStatusCode.Unauthorized);
        await CheckAsync("missing delegated scope", tenant, chicago, Token(signingKey, audience, scope:"unrelated"), HttpStatusCode.Unauthorized);
        await CheckAsync("assigned branch", tenant, chicago, validToken, HttpStatusCode.OK);
        await CheckAsync("sibling branch", tenant, dallas, validToken, HttpStatusCode.NotFound);
        await CheckAsync("other tenant", otherTenant, frankfurt, validToken, HttpStatusCode.NotFound);

        var managerToken = Token(signingKey, audience, "demo-manager");
        var adminToken = Token(signingKey, audience, "demo-admin");
        var combinedToken = Token(signingKey, audience, "demo-admin-operator");
        var allBranchesToken = Token(signingKey, audience, "demo-all-branches");
        var dallasToken = Token(signingKey, audience, "demo-dallas-operator");
        var frankfurtToken = Token(signingKey, audience, "demo-frankfurt-operator");
        var partyPath = $"/api/tenants/{tenant}/branches/{chicago}";
        var dallasPath = $"/api/tenants/{tenant}/branches/{dallas}";
        var frankfurtPath = $"/api/tenants/{otherTenant}/branches/{frankfurt}";
        var operatorId = Guid.Parse("20000000-0000-0000-0000-000000000001");
        var consigneeName = $"Demo consignee {Guid.NewGuid():N}";
        using var created = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests", validToken,
            new { name = consigneeName });
        Expect(created, HttpStatusCode.Created, "operator requests consignee");
        var party = await created.Content.ReadFromJsonAsync<Tms.Infrastructure.Data.PartyRequest>()
            ?? throw new InvalidOperationException("Expected the created request.");
        var decisionUrl = $"{partyPath}/party-requests/{party.Id}/approve";
        using var siblingDecision = await SendAsync(HttpMethod.Post,
            $"{dallasPath}/party-requests/{party.Id}/approve",
            managerToken, new { reason = "Reviewed", visibilityScope = "branch" });
        Expect(siblingDecision, HttpStatusCode.NotFound, "manager approval outside branch denied");
        using var adminSiblingDecision = await SendAsync(HttpMethod.Post,
            $"{dallasPath}/party-requests/{party.Id}/approve",
            adminToken, new { reason = "Reviewed", visibilityScope = "tenant" });
        Expect(adminSiblingDecision, HttpStatusCode.NotFound, "admin approval outside branch denied");
        using var otherTenantDecision = await SendAsync(HttpMethod.Post,
            $"/api/tenants/{otherTenant}/branches/{frankfurt}/party-requests/{party.Id}/approve",
            managerToken, new { reason = "Reviewed", visibilityScope = "branch" });
        Expect(otherTenantDecision, HttpStatusCode.NotFound, "manager approval outside tenant denied");
        using var ownRequest = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests", managerToken,
            new { name = $"Manager request {Guid.NewGuid():N}" });
        Expect(ownRequest, HttpStatusCode.Created, "manager requests consignee");
        var ownParty = await ownRequest.Content.ReadFromJsonAsync<Tms.Infrastructure.Data.PartyRequest>()
            ?? throw new InvalidOperationException("Expected the manager's request.");
        using var selfApproval = await SendAsync(HttpMethod.Post,
            $"{partyPath}/party-requests/{ownParty.Id}/approve", managerToken,
            new { reason = "Reviewed", visibilityScope = "branch" });
        Expect(selfApproval, HttpStatusCode.Conflict, "manager self-approval denied");
        using var noScope = await SendAsync(HttpMethod.Post, decisionUrl, adminToken, new { reason = "Reviewed" });
        Expect(noScope, HttpStatusCode.BadRequest, "approval requires an explicit scope");
        using var invalidVisibility = await SendAsync(HttpMethod.Post, decisionUrl, adminToken,
            new { reason = "Reviewed", visibilityScope = "unknown" });
        Expect(invalidVisibility, HttpStatusCode.BadRequest, "approval rejects an unknown scope");
        using var forbidden = await SendAsync(HttpMethod.Post, decisionUrl, validToken,
            new { reason = "Reviewed", visibilityScope = "branch" });
        Expect(forbidden, HttpStatusCode.Forbidden, "operator approval denied");
        using var adminQueue = await SendAsync(HttpMethod.Get, $"{partyPath}/party-requests", adminToken);
        Expect(adminQueue, HttpStatusCode.OK, "approval-only admin can read the queue");
        var adminRequests = await adminQueue.Content.ReadFromJsonAsync<PartyRequest[]>();
        if (adminRequests is null || !adminRequests.Any(item => item.Id == party.Id && item.Status == "pending") ||
            !adminRequests.Any(item => item.Id == ownParty.Id && item.Status == "pending"))
            throw new InvalidOperationException("Invalid decisions must leave the requests pending in the Admin queue.");
        using var approved = await SendAsync(HttpMethod.Post, decisionUrl, adminToken,
            new { reason = "Reviewed", visibilityScope = "branch" });
        Expect(approved, HttpStatusCode.NoContent, "approval-only admin approves the branch consignee");
        using var repeated = await SendAsync(HttpMethod.Post, decisionUrl, adminToken,
            new { reason = "Repeated", visibilityScope = "branch" });
        Expect(repeated, HttpStatusCode.Conflict, "repeat approval denied");
        using var consignees = await SendAsync(HttpMethod.Get, $"{partyPath}/consignees", validToken);
        Expect(consignees, HttpStatusCode.OK, "operator lists approved consignees");
        var items = await consignees.Content.ReadFromJsonAsync<Tms.Infrastructure.Data.Consignee[]>();
        if (items is null || !items.Any(item => item.Id == party.Id && item.Name == consigneeName))
            throw new InvalidOperationException("Approved consignee is missing from the list.");

        using var adminCatalog = await SendAsync(HttpMethod.Get, $"{partyPath}/consignees", adminToken);
        Expect(adminCatalog, HttpStatusCode.Forbidden, "approval-only admin cannot list approved parties");
        using var adminShipments = await SendAsync(HttpMethod.Get, $"{partyPath}/shipments", adminToken);
        Expect(adminShipments, HttpStatusCode.Forbidden, "approval-only admin cannot list shipments");
        using var adminSubmission = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests", adminToken,
            new { name = $"Admin request {Guid.NewGuid():N}" });
        Expect(adminSubmission, HttpStatusCode.Forbidden, "approval-only admin cannot submit a request");
        using var combinedSubmission = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests", combinedToken,
            new { name = $"Admin and operator request {Guid.NewGuid():N}" });
        Expect(combinedSubmission, HttpStatusCode.Created, "combined roles retain the operator request grant");
        var combinedParty = await combinedSubmission.Content.ReadFromJsonAsync<PartyRequest>()
            ?? throw new InvalidOperationException("Expected the combined member's request.");
        using var combinedSelfApproval = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests/{combinedParty.Id}/approve",
            combinedToken, new { reason = "Reviewed", visibilityScope = "tenant" });
        Expect(combinedSelfApproval, HttpStatusCode.Conflict, "combined admin and operator roles cannot self-approve");

        using var tenantRequest = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests", validToken,
            new { name = $"Tenant consignee {Guid.NewGuid():N}" });
        Expect(tenantRequest, HttpStatusCode.Created, "operator requests tenant-wide consignee");
        var tenantParty = await tenantRequest.Content.ReadFromJsonAsync<Tms.Infrastructure.Data.PartyRequest>()
            ?? throw new InvalidOperationException("Expected the tenant-wide request.");
        using var managerApproval = await SendAsync(
            HttpMethod.Post,
            $"{partyPath}/party-requests/{tenantParty.Id}/approve",
            managerToken,
            new { reason = "Approved for all branches", visibilityScope = "tenant" });
        Expect(managerApproval, HttpStatusCode.NoContent, "manager approves tenant-wide consignee");
        using var dallasConsignees = await SendAsync(HttpMethod.Get, $"{dallasPath}/consignees", dallasToken);
        Expect(dallasConsignees, HttpStatusCode.OK, "Dallas operator lists consignees from their own branch");
        var dallasItems = await dallasConsignees.Content
            .ReadFromJsonAsync<Tms.Infrastructure.Data.Consignee[]>();
        if (dallasItems is null ||
            dallasItems.Any(item => item.Id == party.Id) ||
            !dallasItems.Any(item => item.Id == tenantParty.Id && item.VisibilityScope == "tenant"))
        {
            throw new InvalidOperationException(
                "Dallas must see the tenant-wide consignee but not the Chicago-only consignee.");
        }
        using var frankfurtConsignees = await SendAsync(HttpMethod.Get, $"{frankfurtPath}/consignees", frankfurtToken);
        Expect(frankfurtConsignees, HttpStatusCode.OK, "Frankfurt operator lists consignees in their own tenant");
        var frankfurtItems = await frankfurtConsignees.Content.ReadFromJsonAsync<Consignee[]>();
        if (frankfurtItems is null || frankfurtItems.Any(item => item.Id == party.Id || item.Id == tenantParty.Id))
            throw new InvalidOperationException("A tenant-wide consignee must remain inside its own tenant.");
        Console.WriteLine("PASS branch and tenant party visibility");

        var options = new DbContextOptionsBuilder<Tms.Infrastructure.Data.TmsDbContext>()
            .UseNpgsql(connectionString).Options;
        // Check the database boundary separately from the API's explicit filters.
        await using (var rlsDb = new TmsDbContext(options))
        {
            await rlsDb.Database.OpenConnectionAsync();
            await using (var dallasScope = await new RequestScope(tenant, dallas, issuer, "demo-dallas-operator")
                .BeginAsync(rlsDb, CancellationToken.None))
            {
                var ids = await rlsDb.Database.SqlQuery<Guid>($"""
                    SELECT id AS "Value" FROM approved_consignees WHERE id IN ({party.Id}, {tenantParty.Id})
                    """).ToListAsync();
                if (ids.Count != 1 || ids[0] != tenantParty.Id)
                    throw new InvalidOperationException("RLS must expose only the tenant-wide consignee in Dallas.");
                await dallasScope.CommitAsync();
            }
            await using (var frankfurtScope = await new RequestScope(otherTenant, frankfurt, issuer, "demo-frankfurt-operator")
                .BeginAsync(rlsDb, CancellationToken.None))
            {
                var ids = await rlsDb.Database.SqlQuery<Guid>($"""
                    SELECT id AS "Value" FROM approved_consignees WHERE id IN ({party.Id}, {tenantParty.Id})
                    """).ToListAsync();
                if (ids.Count != 0)
                    throw new InvalidOperationException("RLS must hide both Chicago consignees from the other tenant.");
                await frankfurtScope.CommitAsync();
            }
            await using (var adminScope = await new RequestScope(tenant, chicago, issuer, "demo-admin")
                .BeginAsync(rlsDb, CancellationToken.None))
            {
                var visible = await rlsDb.Database.SqlQuery<int>($"""
                    SELECT count(*)::int AS "Value" FROM approved_consignees
                    """).SingleAsync();
                if (visible != 0)
                    throw new InvalidOperationException("RLS must deny approved party data to an approval-only admin.");
                await adminScope.CommitAsync();
            }
            var withoutScope = await rlsDb.Database.SqlQuery<int>($"""
                SELECT count(*)::int AS "Value" FROM approved_consignees
                """).SingleAsync();
            if (withoutScope != 0)
                throw new InvalidOperationException("The reused connection must not retain party visibility.");
        }
        Console.WriteLine("PASS consignee RLS by branch, role and transaction scope");

        using var secondRequest = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests", validToken,
            new { name = $"Rejected consignee {Guid.NewGuid():N}" });
        Expect(secondRequest, HttpStatusCode.Created, "operator requests another consignee");
        var second = await secondRequest.Content.ReadFromJsonAsync<Tms.Infrastructure.Data.PartyRequest>()
            ?? throw new InvalidOperationException("Expected the second request.");
        using var noReason = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests/{second.Id}/reject",
            combinedToken, new { });
        Expect(noReason, HttpStatusCode.BadRequest, "rejection requires a reason");
        using var rejected = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests/{second.Id}/reject",
            combinedToken, new { reason = "Missing documentation" });
        Expect(rejected, HttpStatusCode.NoContent, "combined roles retain the admin decision grant");

        using var pendingRequest = await SendAsync(HttpMethod.Post, $"{partyPath}/party-requests", validToken,
            new { name = $"Still pending {Guid.NewGuid():N}" });
        Expect(pendingRequest, HttpStatusCode.Created, "operator requests a third consignee that stays pending");
        var pendingParty = await pendingRequest.Content.ReadFromJsonAsync<PartyRequest>()
            ?? throw new InvalidOperationException("Expected the pending request.");
        using var pendingAsConsignee = await SendAsync(HttpMethod.Post, $"{partyPath}/shipments", validToken,
            new { consigneeId = pendingParty.Id });
        Expect(pendingAsConsignee, HttpStatusCode.BadRequest, "pending consignee cannot be saved on a shipment");
        using var rejectedAsConsignee = await SendAsync(HttpMethod.Post, $"{partyPath}/shipments", validToken,
            new { consigneeId = second.Id });
        Expect(rejectedAsConsignee, HttpStatusCode.BadRequest, "rejected consignee cannot be saved on a shipment");
        using var selectableConsignees = await SendAsync(HttpMethod.Get, $"{partyPath}/consignees", validToken);
        Expect(selectableConsignees, HttpStatusCode.OK, "operator lists selectable consignees after rejection");
        var selectable = await selectableConsignees.Content.ReadFromJsonAsync<Consignee[]>()
            ?? throw new InvalidOperationException("Expected selectable consignees.");
        if (selectable.Any(item => item.Id == pendingParty.Id || item.Id == second.Id))
            throw new InvalidOperationException("Pending and rejected requests must not appear as selectable consignees.");

        using var audit = await SendAsync(HttpMethod.Get, $"{partyPath}/audit-events", managerToken);
        Expect(audit, HttpStatusCode.OK, "manager reads branch audit");
        var auditEvents = await audit.Content.ReadFromJsonAsync<AuditEvent[]>()
            ?? throw new InvalidOperationException("Expected audit events.");
        CheckDecision(party.Id, "party.approved", "Reviewed", "branch",
            Guid.Parse("20000000-0000-0000-0000-000000000003"));
        CheckDecision(tenantParty.Id, "party.approved", "Approved for all branches", "tenant",
            Guid.Parse("20000000-0000-0000-0000-000000000002"));
        CheckDecision(second.Id, "party.rejected", "Missing documentation", null,
            Guid.Parse("20000000-0000-0000-0000-000000000005"));
        if (auditEvents.Any(entry => (entry.EntityId == ownParty.Id || entry.EntityId == combinedParty.Id) &&
                entry.Action != "party.requested"))
            throw new InvalidOperationException("A refused self-approval must not create a decision event.");
        Console.WriteLine("PASS decision audit includes actor, reason and the approved scope exactly once");
        using var deniedAudit = await SendAsync(HttpMethod.Get, $"{partyPath}/audit-events", validToken);
        Expect(deniedAudit, HttpStatusCode.Forbidden, "operator audit access denied");
        using var deniedAdminAudit = await SendAsync(HttpMethod.Get, $"{partyPath}/audit-events", adminToken);
        Expect(deniedAdminAudit, HttpStatusCode.Forbidden, "approval-only admin cannot read operations audit");

        using var incompleteResponse = await SendAsync(HttpMethod.Post, $"{partyPath}/shipments", validToken, new { });
        Expect(incompleteResponse, HttpStatusCode.Created, "empty draft saves without an Incoterm");
        var incomplete = await incompleteResponse.Content.ReadFromJsonAsync<ShipmentResult>()
            ?? throw new InvalidOperationException("Expected an incomplete draft.");
        using var missingFields = await SendAsync(HttpMethod.Post, $"{partyPath}/shipments/{incomplete.Id}/validate",
            validToken, new { version = incomplete.Version });
        Expect(missingFields, HttpStatusCode.BadRequest, "incomplete draft cannot validate");
        await CheckFieldsAsync(missingFields, "customer", "shipper", "consigneeId", "origin", "destination",
            "pieceCount", "grossWeightKg", "goodsDescription", "incotermCode", "incotermNamedPlace");
        await CheckStoredShipmentAsync(incomplete.Id, incomplete.Version, "draft");
        foreach (var nonFiniteWeight in new[] { "NaN", "Infinity" })
        {
            try
            {
                await using var tx = await fixtureDb.Database.BeginTransactionAsync();
                await fixtureDb.Database.ExecuteSqlInterpolatedAsync($"""
                    UPDATE shipment_drafts SET gross_weight_kg = CAST({nonFiniteWeight} AS numeric)
                    WHERE id = {incomplete.Id}
                    """);
                throw new InvalidOperationException($"PostgreSQL accepted a weight of {nonFiniteWeight}.");
            }
            catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.CheckViolation)
            {
                Console.WriteLine($"PASS PostgreSQL rejects a weight of {nonFiniteWeight}");
            }
        }
        using var partialIncoterm = await SendAsync(HttpMethod.Post, $"{partyPath}/shipments", validToken,
            new { incotermCode = "FCA" });
        Expect(partialIncoterm, HttpStatusCode.BadRequest, "partial Incoterm cannot be saved");
        await CheckFieldsAsync(partialIncoterm, "incotermCode");
        using var invalidCargo = await SendAsync(HttpMethod.Post, $"{partyPath}/shipments", validToken,
            new { pieceCount = 0, grossWeightKg = -1 });
        Expect(invalidCargo, HttpStatusCode.BadRequest, "invalid cargo cannot be saved");

        using var draftResponse = await SendAsync(HttpMethod.Post, $"{partyPath}/shipments", validToken,
            new
            {
                customer = "Demo Customer Inc.",
                shipper = "Demo Shipper LLC",
                consigneeId = party.Id,
                origin = "ORD",
                destination = "FRA",
                pieceCount = 2,
                goodsDescription = "Printed brochures",
                incotermEdition = 2020,
                incotermCode = "FCA",
                incotermNamedPlace = "Chicago"
                // Notify Party is intentionally omitted: it is optional in M1.
            });
        Expect(draftResponse, HttpStatusCode.Created, "operator saves incomplete shipment");
        var draft = await draftResponse.Content.ReadFromJsonAsync<ShipmentResult>()
            ?? throw new InvalidOperationException("Expected a shipment draft.");
        var shipmentPath = $"{partyPath}/shipments/{draft.Id}";
        using var invalid = await SendAsync(HttpMethod.Post, $"{shipmentPath}/validate", validToken,
            new { version = draft.Version });
        Expect(invalid, HttpStatusCode.BadRequest, "missing weight blocks validation");
        await CheckFieldsAsync(invalid, "grossWeightKg");
        await CheckStoredShipmentAsync(draft.Id, draft.Version, "draft");
        using var edited = await SendAsync(HttpMethod.Put, shipmentPath, validToken,
            new
            {
                customer = "Demo Customer Inc.",
                shipper = "Demo Shipper LLC",
                consigneeId = party.Id,
                origin = "ORD",
                destination = "FRA",
                pieceCount = 2,
                grossWeightKg = 24,
                goodsDescription = "Printed brochures",
                incotermEdition = 2020,
                incotermCode = "FCA",
                incotermNamedPlace = "Chicago",
                version = draft.Version
            });
        Expect(edited, HttpStatusCode.OK, "operator corrects shipment");
        using var stale = await SendAsync(HttpMethod.Post, $"{shipmentPath}/validate", validToken,
            new { version = draft.Version });
        Expect(stale, HttpStatusCode.Conflict, "stale shipment version denied");
        await CheckStoredShipmentAsync(draft.Id, draft.Version + 1, "draft");
        using var dallasChicago = await SendAsync(HttpMethod.Get, $"{partyPath}/shipments", dallasToken);
        Expect(dallasChicago, HttpStatusCode.NotFound, "Dallas operator cannot list Chicago shipments");
        using var frankfurtChicago = await SendAsync(HttpMethod.Post, $"{shipmentPath}/validate", frankfurtToken,
            new { version = draft.Version + 1 });
        Expect(frankfurtChicago, HttpStatusCode.NotFound, "Frankfurt operator cannot validate a Chicago shipment");
        using var dallasChicagoValidation = await SendAsync(HttpMethod.Post, $"{shipmentPath}/validate", dallasToken,
            new { version = draft.Version + 1 });
        Expect(dallasChicagoValidation, HttpStatusCode.NotFound, "Dallas operator cannot validate a Chicago shipment");
        await CheckStoredShipmentAsync(draft.Id, draft.Version + 1, "draft");
        using var validated = await SendAsync(HttpMethod.Post, $"{shipmentPath}/validate", validToken,
            new { version = draft.Version + 1 });
        Expect(validated, HttpStatusCode.OK, "corrected shipment validates");
        var result = await validated.Content.ReadFromJsonAsync<ShipmentResult>();
        if (result?.Status != "validated" || result.Version != draft.Version + 2)
            throw new InvalidOperationException("Expected the shipment to be validated.");
        await CheckStoredShipmentAsync(draft.Id, draft.Version + 2, "validated", operatorId);
        using var editAfterValidate = await SendAsync(HttpMethod.Put, shipmentPath, validToken,
            new
            {
                customer = "Demo Customer Inc.",
                shipper = "Demo Shipper LLC",
                consigneeId = party.Id,
                origin = "ORD",
                destination = "FRA",
                pieceCount = 2,
                grossWeightKg = 24,
                goodsDescription = "Printed brochures",
                incotermEdition = 2020,
                incotermCode = "FCA",
                incotermNamedPlace = "Chicago",
                version = draft.Version + 2
            });
        Expect(editAfterValidate, HttpStatusCode.Conflict, "validated shipment cannot be edited");
        using var revalidate = await SendAsync(HttpMethod.Post, $"{shipmentPath}/validate", validToken,
            new { version = draft.Version + 2 });
        Expect(revalidate, HttpStatusCode.Conflict, "already validated shipment cannot validate again");
        await CheckStoredShipmentAsync(draft.Id, draft.Version + 2, "validated", operatorId);

        using var unknownAirport = await SendAsync(HttpMethod.Post, $"{partyPath}/shipments", validToken,
            new { origin = "ZZZ", destination = "FRA" });
        Expect(unknownAirport, HttpStatusCode.BadRequest, "unknown airport cannot be saved");
        using var sameAirportsResponse = await SendAsync(HttpMethod.Post, $"{partyPath}/shipments", validToken,
            new
            {
                customer = "Demo Customer Inc.",
                shipper = "Demo Shipper LLC",
                consigneeId = party.Id,
                origin = "ORD",
                destination = "ORD",
                pieceCount = 2,
                grossWeightKg = 24,
                goodsDescription = "Printed brochures",
                incotermEdition = 2020,
                incotermCode = "FCA",
                incotermNamedPlace = "Chicago"
            });
        Expect(sameAirportsResponse, HttpStatusCode.Created, "same origin and destination can save as draft");
        var sameAirports = await sameAirportsResponse.Content.ReadFromJsonAsync<ShipmentResult>()
            ?? throw new InvalidOperationException("Expected a same-airport draft.");
        using var sameAirportsValidation = await SendAsync(HttpMethod.Post,
            $"{partyPath}/shipments/{sameAirports.Id}/validate", validToken, new { version = sameAirports.Version });
        Expect(sameAirportsValidation, HttpStatusCode.BadRequest, "same origin and destination cannot validate");
        await CheckFieldsAsync(sameAirportsValidation, "destination");
        await CheckStoredShipmentAsync(sameAirports.Id, sameAirports.Version, "draft");

        Console.WriteLine("PASS Admin-to-Operator acceptance: corrected draft validates without Notify Party and has exactly one audit event");
        using var listed = await SendAsync(HttpMethod.Get, $"{partyPath}/shipments", validToken);
        Expect(listed, HttpStatusCode.OK, "operator lists branch shipments");
        using var siblingList = await SendAsync(HttpMethod.Get,
            $"{dallasPath}/shipments", validToken);
        Expect(siblingList, HttpStatusCode.NotFound, "cross-branch shipment list denied");
        using var otherTenantList = await SendAsync(HttpMethod.Get,
            $"{frankfurtPath}/shipments", validToken);
        Expect(otherTenantList, HttpStatusCode.NotFound, "cross-tenant shipment list denied");
        using var wrongBranchValidation = await SendAsync(HttpMethod.Post,
            $"{dallasPath}/shipments/{draft.Id}/validate", allBranchesToken, new { version = draft.Version });
        Expect(wrongBranchValidation, HttpStatusCode.NotFound, "shipment in another branch is hidden even for all-branch user");

        using var localPartyInDallas = await SendAsync(HttpMethod.Post, $"{dallasPath}/shipments", allBranchesToken,
            new { consigneeId = party.Id });
        Expect(localPartyInDallas, HttpStatusCode.BadRequest, "Chicago-only consignee cannot be saved in Dallas");

        var dallasInput = new
        {
            customer = "Demo Customer Inc.",
            shipper = "Demo Shipper LLC",
            consigneeId = tenantParty.Id,
            origin = "DFW",
            destination = "FRA",
            pieceCount = 2,
            grossWeightKg = 24,
            goodsDescription = "Printed brochures",
            incotermEdition = 2020,
            incotermCode = "FCA",
            incotermNamedPlace = "Dallas"
        };
        using var dallasDraftResponse = await SendAsync(HttpMethod.Post, $"{dallasPath}/shipments", allBranchesToken, dallasInput);
        Expect(dallasDraftResponse, HttpStatusCode.Created, "tenant-wide consignee can be saved in Dallas");
        var dallasDraft = await dallasDraftResponse.Content.ReadFromJsonAsync<ShipmentResult>()
            ?? throw new InvalidOperationException("Expected a Dallas draft.");
        var dallasValidationPath = $"{dallasPath}/shipments/{dallasDraft.Id}/validate";
        // Change only disposable fixture data to exercise a saved reference that is no longer eligible.
        await SetFixtureVisibilityAsync("branch", chicago);
        try
        {
            using var invalidScope = await SendAsync(HttpMethod.Post, dallasValidationPath, allBranchesToken,
                new { version = dallasDraft.Version });
            Expect(invalidScope, HttpStatusCode.BadRequest, "validation rechecks the saved consignee's current scope");
            await CheckFieldsAsync(invalidScope, "consigneeId");
            await CheckStoredShipmentAsync(dallasDraft.Id, dallasDraft.Version, "draft");
        }
        finally
        {
            await SetFixtureVisibilityAsync("tenant", null);
        }
        using var dallasValidated = await SendAsync(HttpMethod.Post, dallasValidationPath, allBranchesToken,
            new { version = dallasDraft.Version });
        Expect(dallasValidated, HttpStatusCode.OK, "restored tenant-wide consignee validates with the unchanged draft version");

        var founder = Token(signingKey,audience,"pilot-owner");
        var employee = Token(signingKey,audience,"pilot-employee");
        async Task<System.Text.Json.JsonElement> Account(string op,string bearer,object input,HttpStatusCode expected=HttpStatusCode.OK)
        {
            using var response = await SendAsync(HttpMethod.Post,"/api/account/"+op,bearer,input);
            Expect(response,expected,"pilot "+op+" "+expected);
            return response.IsSuccessStatusCode ? await response.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>() : default;
        }
        await Account("register",founder,new {company="Test Transit",agency="Roissy",airport="CDG",name="Owner"});
        var workspace = (await Account("list",founder,new {}))[0];
        var org = workspace.GetProperty("tenant").GetGuid();
        var office = workspace.GetProperty("branch").GetGuid();
        var path = $"/api/tenants/{org}/branches/{office}/operations";
        await Account("settings",founder,new {tenant=org,branch=office,company="Test Transit",agency="Roissy CDG",airport="CDG"});
        await Account("settings",employee,new {tenant=org,branch=office,company="Denied",agency="Denied",airport="LYS"},HttpStatusCode.NotFound);
        var invite = new {tenant=org,branch=office,role="operator"};
        await Account("invite",employee,invite,HttpStatusCode.NotFound);
        var code = (await Account("invite",founder,invite)).GetProperty("code").GetString();
        await Account("join",employee,new {code,name="Employee"});
        await Account("join",founder,new {code,name="Owner"},HttpStatusCode.NotFound);
        await Account("branch",founder,new {tenant=org,agency="Lyon",airport="LYS"});
        if ((await Account("list",employee,new {})).GetArrayLength()!=1) throw new InvalidOperationException("Branch leaked.");
        using var addCustomer = await SendAsync(HttpMethod.Post,path+"/customers",employee,new {name="Example",city="Paris"});
        Expect(addCustomer,HttpStatusCode.NoContent,"employee creates customer");
        using var read = await SendAsync(HttpMethod.Get,path,founder);
        Expect(read,HttpStatusCode.OK,"owner reads customers");
        if (!(await read.Content.ReadAsStringAsync()).Contains("Example")) throw new InvalidOperationException("Customer missing.");
        var customerId = (await read.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>()).GetProperty("clients")[0].GetProperty("id").GetGuid();
        using var edit = await SendAsync(HttpMethod.Put,path+"/customers/"+customerId,employee,new {name="Updated",address="Demo"});
        Expect(edit,HttpStatusCode.NoContent,"customer edit");
        using var cross = await SendAsync(HttpMethod.Get,path,validToken);
        Expect(cross,HttpStatusCode.NotFound,"tenant boundary");
        var member = (await Account("team",founder,invite))[0].GetProperty("id").GetGuid();
        await Account("role",founder,new {tenant=org,branch=office,member,role="manager"});
        await Account("remove",founder,new {tenant=org,branch=office,member});
        using var revoked = await SendAsync(HttpMethod.Get,path,employee);
        Expect(revoked,HttpStatusCode.NotFound,"membership revocation");
        var ops = $"{dallasPath}/operations/{dallasDraft.Id}";
        using var schedule = await SendAsync(HttpMethod.Put,ops+"/schedule",dallasToken,new {departure="2027-04-12T14:30"});
        Expect(schedule,HttpStatusCode.NoContent,"schedule");
        foreach(var step in new[]{2,1,1,2,3,4}.Select((n,i)=>(n,i)))
        {
            using var move = await SendAsync(HttpMethod.Post,ops+"/events",dallasToken,new {step=step.n});
            Expect(move,step.i is 0 or 2 ? HttpStatusCode.Conflict : HttpStatusCode.NoContent,"event ordering");
        }
        using var upload = new HttpRequestMessage(HttpMethod.Post,ops+"/files?filename=example.pdf");
        upload.Headers.Authorization = new AuthenticationHeaderValue("Bearer",dallasToken);
        upload.Content = new ByteArrayContent("%PDF-1.4 fixture"u8.ToArray());
        using var uploaded = await client.SendAsync(upload);
        Expect(uploaded,HttpStatusCode.NoContent,"file upload");
        using var records = await SendAsync(HttpMethod.Get,dallasPath+"/operations",dallasToken);
        var record = (await records.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>()).GetProperty("records").GetProperty(dallasDraft.Id.ToString());
        if (record.GetProperty("milestones").GetArrayLength()!=4 || record.GetProperty("departure").GetString()!="2027-04-12T14:30")
            throw new InvalidOperationException("Operational data missing.");
        var fileUrl = ops+"/files/"+record.GetProperty("files")[0].GetProperty("id").GetString();
        using var downloaded = await SendAsync(HttpMethod.Get,fileUrl,dallasToken);
        Expect(downloaded,HttpStatusCode.OK,"download");
        if (await downloaded.Content.ReadAsStringAsync()!="%PDF-1.4 fixture") throw new InvalidOperationException("Wrong file.");
        using var denied = await SendAsync(HttpMethod.Get,fileUrl,validToken);
        Expect(denied,HttpStatusCode.NotFound,"sibling branch file denied");

        async Task CheckStoredShipmentAsync(Guid id, int version, string status, Guid? validator = null)
        {
            var matches = await fixtureDb.Database.SqlQuery<int>($"""
                SELECT count(*)::int AS "Value" FROM shipment_drafts
                WHERE id = {id} AND version = {version} AND status = {status} AND notify_party IS NULL
                """).SingleAsync();
            if (matches != 1)
                throw new InvalidOperationException($"Shipment {id}: expected {status}, version {version}, and no Notify Party.");

            var events = await fixtureDb.Database.SqlQuery<AuditEvent>($"""
                SELECT id AS "Id", actor_id AS "ActorId", entity_id AS "EntityId", action AS "Action",
                    reason AS "Reason", visibility_scope AS "VisibilityScope", occurred_at AS "OccurredAt"
                FROM audit_events WHERE entity_id = {id}
                """).ToListAsync();
            if (validator is null ? events.Count != 0 :
                events.Count != 1 || events[0].Action != "shipment.validated" || events[0].ActorId != validator)
                throw new InvalidOperationException($"Shipment {id}: unexpected audit events for status {status}.");
        }

        async Task SetFixtureVisibilityAsync(string visibilityScope, Guid? usageBranch)
        {
            await using var transaction = await fixtureDb.Database.BeginTransactionAsync();
            await fixtureDb.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE party_requests SET visibility_scope = {visibilityScope} WHERE id = {tenantParty.Id}
                """);
            await fixtureDb.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE approved_consignees SET visibility_scope = {visibilityScope}, branch_id = {usageBranch}
                WHERE id = {tenantParty.Id}
                """);
            await transaction.CommitAsync();
        }

        void CheckDecision(Guid requestId, string action, string reason, string? scope, Guid actorId)
        {
            var events = auditEvents.Where(entry => entry.EntityId == requestId).ToArray();
            if (events.Length != 2 || events.Count(entry => entry.Action == "party.requested" &&
                    entry.ActorId == operatorId && entry.Reason is null && entry.VisibilityScope is null) != 1 ||
                events.Count(entry => entry.Action == action && entry.Reason == reason &&
                    entry.VisibilityScope == scope && entry.ActorId == actorId) != 1)
            {
                throw new InvalidOperationException($"Unexpected request or decision audit for {requestId}.");
            }
        }

        static async Task CheckFieldsAsync(HttpResponseMessage response, params string[] expectedFields)
        {
            var problem = await response.Content.ReadFromJsonAsync<FieldProblem>();
            if (problem is null || !expectedFields.ToHashSet().SetEquals(problem.Errors.Keys))
                throw new InvalidOperationException($"Expected validation errors for {string.Join(", ", expectedFields)}.");
        }

        async Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, string token, object? body = null)
        {
            using var request = new HttpRequestMessage(method, url);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            if (body is not null) request.Content = JsonContent.Create(body);
            return await client.SendAsync(request);
        }

        static void Expect(HttpResponseMessage response, HttpStatusCode status, string scenario)
        {
            if (response.StatusCode != status)
                throw new InvalidOperationException($"{scenario}: expected {status}, got {response.StatusCode}.");
            Console.WriteLine($"PASS HTTP {scenario}");
        }

        string Token(SecurityKey key, string tokenAudience, string subject = "demo-operator", string scope = "pilot.access") => new JsonWebTokenHandler().CreateToken(
            new SecurityTokenDescriptor
            {
                Issuer = issuer,
                Audience = tokenAudience,
                Subject = new ClaimsIdentity([new Claim("sub", subject),new Claim("scp",scope)]),
                Expires = DateTime.UtcNow.AddMinutes(5),
                SigningCredentials = new SigningCredentials(key, SecurityAlgorithms.RsaSha256)
            });

        async Task CheckAsync(string scenario, Guid tenantId, Guid branchId, string? token, HttpStatusCode expected)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"/api/tenants/{tenantId}/branches/{branchId}");
            if (token is not null)
            {
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            }

            using var response = await client.SendAsync(request);
            if (response.StatusCode != expected)
            {
                throw new InvalidOperationException($"HTTP {scenario}: expected {expected}, got {response.StatusCode}.");
            }

            Console.WriteLine($"PASS HTTP {scenario}");
        }
    }

    private sealed record ShipmentResult(Guid Id, int Version, string Status);
    private sealed record FieldProblem(Dictionary<string, string[]> Errors);
}
