using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class CrewFoundingRosterParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.CrewFoundingRosterOwnerX;
    private const int FriendX = Scenarios.CrewFoundingRosterFriendX;
    private const int Y = Scenarios.CrewFoundingRosterY;
    private const int Z = Scenarios.CrewFoundingRosterZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "crew-founding-roster-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=500,crewId=0,factionId=0,repZion=100,repMachine=100,repMero=100 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500,crewId=0,factionId=0,repZion=100 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR and {Friend} ({FriendX},{Y},{Z}) are unaffiliated (repZion=100).",
            $"Step 1 (Crew Founding roster has no duplicate founder row): Open People -> Crew -> Modify {Scenarios.CrewFoundingRosterName}, tick Zion, /target {Friend}, click Recruit -> submit {{\"actor\":\"{Friend}\",\"action\":\"crew-founding-roster\",\"step\":\"accept-crew\"}}. Expect the auto-opened stock Crew window to list exactly 2 rows: 'CSR_Tester - C' once and '{Friend}' once (no duplicate 'CSR_Tester - C'), chat shows retail's client-side 80 85 lines ('CSR_Tester has joined the crew.', 'You are now the captain of your crew.', 'Crew created.') plus '{Friend} has joined the crew.' from 70 02, and '/cc hello' delivers on crew chat.",
            $"Step 2 (Relog persistence): Relog CSR and open People -> Crew -> verify {Scenarios.CrewFoundingRosterName} still shows exactly 2 rows ('CSR_Tester - C' once and '{Friend}' once); 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (CsrX, Z), (FriendX, Z) })
            Check.That(NavMesh.Locate(1, x, Y, z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveCrewFoundingRosterParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "accept-crew" when actor.Handle == Friend => Scenarios.HelperAcceptCrewFoundingNamedAsync(actor, "CSR_Tester", Scenarios.CrewFoundingRosterName),
            _ => throw new ArgumentException($"Unsupported crew-founding-roster step '{step}' for actor '{actor.Handle}'.")
        };
    }
}
