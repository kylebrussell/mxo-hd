using System.Collections;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.databases;
using hds.databases.interfaces;
using hds.shared;

namespace hds.Tests;

/// <summary>The deny-by-default ? command gate (CommandGate), the GM level, and the production dev-flag guard.</summary>
public class CommandGateTests
{
    /// <summary>Every ? command ChatCommandsHelper and its Dev hooks know today; none may be open to a plain player.</summary>
    public static readonly string[] KnownCommands =
    {
        "?qarevive", "?fix", "?spawnobject", "?org", "?rep", "?contact", "?missionnpc", "?missionnpcs", "?missionpersist",
        "?missionobject", "?objstate", "?trapobj", "?hackconstruct", "?objtest", "?missionphase", "?missionfloor", "?modal", "?ask", "?fxdone",
        "?elevator", "?sector", "?gotopos", "?tp", "?stuck", "?jret", "?tactic", "?additem", "?addexp", "?weaken", "?killtarget",
        "?tradebot", "?subway", "?mailbot", "?duelbot", "?ghoststrike", "?severstate", "?sneakproc", "?openermove",
        "?rangedcontest", "?openerfail", "?pistolproc", "?deadlyproc", "?traproll", "?sixthroll", "?holywater", "?combatdepth",
        "?cd", "?stealthbot", "?stealth", "?pet", "?socialbot", "?pvpflag", "?pvpability", "?lootroll", "?lootitems",
        "?iteminfo", "?exileweakness", "?health", "?dismissbuff", "?die", "?codeupload", "?compilesession", "?writersession",
        "?compile", "?rsi", "?updatersi", "?utilitylocator", "?utilitystatus", "?utilitymap", "?utilityobject",
        "?spawndatanode", "?message", "?moa", "?playanim", "?playmove", "?playfx", "?send", "?mob", "?sendrpc", "?checkrpc",
        "?testrpc", "?save", "?clientactions", "?qaload", "?qaunload", "?abilityacquisition", "?abvendor", "?abilityrefusal",
        "?safefloor", "?posterboxfloor", "?missionpresentation", "?ingresspause", "?progression",
    };

    public static IEnumerable<object[]> Known() => KnownCommands.Select(c => new object[] { c });

    [Theory]
    [MemberData(nameof(Known))]
    public void NoKnownCommandIsOpenToAPlayer(string command)
    {
        Assert.True(CommandGate.RequiredLevel(command) > GmLevel.Player, command);
        Assert.False(CommandGate.Allows(command, GmLevel.Player, devServer: false), command);
        Assert.False(CommandGate.Allows(command, GmLevel.Moderator, devServer: false), command);
        Assert.True(CommandGate.Allows(command, GmLevel.Admin, devServer: false), command);
        Assert.True(CommandGate.Allows(command, GmLevel.Player, devServer: true), command);
    }

    [Theory]
    [InlineData("?gotopos")] [InlineData("?rep")] [InlineData("?org")] [InlineData("?save")] [InlineData("?die")]
    [InlineData("?rsi")] [InlineData("?updatersi")] [InlineData("?moa")] [InlineData("?playfx")] [InlineData("?playanim")]
    [InlineData("?playmove")] [InlineData("?GOTOPOS")]
    public void GameMasterCommandsActOnlyOnTheGm(string command)
    {
        Assert.Equal(GmLevel.GameMaster, CommandGate.RequiredLevel(command));
        Assert.True(CommandGate.Allows(command, GmLevel.GameMaster, devServer: false));
    }

    [Theory]
    [InlineData("?message")] [InlineData("?mob")] [InlineData("?spawnobject")] [InlineData("?send")] [InlineData("?sendrpc")]
    [InlineData("?fix")] [InlineData("?checkrpc")] [InlineData("?testrpc")] [InlineData("?additem")] [InlineData("?tp")]
    [InlineData("?killtarget")] [InlineData("?anything-new")] [InlineData("?")] [InlineData("?messageall")] [InlineData("?mobs")]
    [InlineData(null)]
    public void WorldWideRawAndUnknownCommandsNeedAdmin(string? command)
    {
        Assert.Equal(GmLevel.Admin, CommandGate.RequiredLevel(command!));
        Assert.False(CommandGate.Allows(command!, GmLevel.GameMaster, devServer: false));
    }

    [Theory]
    // Production (or MXO_COMMAND_GATE=strict) is never a dev server, whatever the flags or database.
    [InlineData(true, null, "1", "mxotest_run_abc", false)]
    [InlineData(true, null, "1", "reality_hd", false)]
    [InlineData(false, "strict", "1", "mxotest_run_abc", false)]
    [InlineData(false, " STRICT ", "0", "mxotest_run_abc", false)]
    // Dev and QA servers as they run today.
    [InlineData(false, null, "1", "reality_hd", true)]
    [InlineData(false, null, "1", null, true)]
    [InlineData(false, null, "0", "mxotest_run_abc", true)]
    [InlineData(false, null, null, "mxotest_native_0123456789", true)]
    [InlineData(false, "", "", "mxotest_web_abc", true)]
    // A plain server: no dev flag, not a disposable database.
    [InlineData(false, null, null, "reality_hd", false)]
    [InlineData(false, null, "true", "reality_hd", false)]
    [InlineData(false, null, null, "mxotest_", false)]
    [InlineData(false, null, null, "mxotest_bad-name", false)]
    [InlineData(false, null, null, "MXOTEST_upper", false)]
    [InlineData(false, null, null, null, false)]
    public void DevServerFollowsTheQaLoadoutConvention(bool production, string? gate, string? dev, string? database, bool expected)
    {
        bool strict = CommandGate.IsStrict(production, gate);
        Assert.Equal(expected, CommandGate.IsDevServer(strict, dev, database));
    }

    [Theory]
    [InlineData(0, "", 0)] [InlineData(0, "110", 2)] [InlineData(0, " 7, 110 ", 2)] [InlineData(3, "110", 3)]
    [InlineData(1, null, 1)] [InlineData(-4, null, 0)] [InlineData(0, "11", 0)]
    public void ConfiguredGmCharactersAreGameMasters(int account, string? configured, int expected) =>
        Assert.Equal(expected, GmAccess.Combine(account, 110, configured));

    [Theory]
    [InlineData("MXO_DEV_COMMANDS", true)] [InlineData("MXO_DEV_ANY_PASSWORD", true)] [InlineData("mxo_dev_commands", true)]
    [InlineData("MXO_ABILITY_REFUSAL_QA", true)] [InlineData("MXO_QA_JUMP_REDIRECT", true)] [InlineData("MXO_CALLBACK_QA_ROLL15", true)]
    [InlineData("MXO_COMBAT_FIXTURE_WEAPONS", true)] [InlineData("MXO_OPENER_MOVE_PROBE", true)] [InlineData("MXO_DROP_SSEQS", true)]
    [InlineData("MXO_DROP_RPC_PACKET", true)] [InlineData("MXO_TUTORIAL_WARP", true)] [InlineData("MXO_DUAL_SMG_CONE_POSITION", true)]
    [InlineData("MXO_ENV", false)] [InlineData("MXO_DB_NAME", false)] [InlineData("MXO_GM_CHARACTER_IDS", false)]
    [InlineData("MXO_PVP_SERVER", false)] [InlineData("MXO_SIGNUP_HTTP", false)] [InlineData("MXO_AQUA", false)]
    [InlineData("DEV_COMMANDS", false)] [InlineData("", false)]
    public void DevFlagNames(string name, bool devFlag) => Assert.Equal(devFlag, DevFlagGuard.IsDevFlag(name));

    [Fact]
    public void ProductionRefusesDevFlagsThatAreOn()
    {
        var env = new Hashtable
        {
            ["MXO_DEV_COMMANDS"] = "1", ["MXO_DEV_ANY_PASSWORD"] = "true", ["MXO_ABILITY_REFUSAL_QA"] = "0",
            ["MXO_GHOST_STRIKE_QA"] = "", ["MXO_SAFE_FLOOR_QA"] = "false", ["MXO_DB_NAME"] = "reality_hd", ["MXO_ENV"] = "production",
            ["PATH"] = "x",
        };
        Assert.Null(DevFlagGuard.Refusal(false, env));
        string refusal = DevFlagGuard.Refusal(true, env)!;
        Assert.Contains("MXO_DEV_ANY_PASSWORD, MXO_DEV_COMMANDS", refusal);
        Assert.DoesNotContain("REFUSAL_QA", refusal);
        Assert.DoesNotContain("GHOST", refusal);
        Assert.DoesNotContain("SAFE_FLOOR", refusal);
        Assert.Equal(new[] { "MXO_DEV_ANY_PASSWORD", "MXO_DEV_COMMANDS" }, DevFlagGuard.Violations(env));
        Assert.Null(DevFlagGuard.Refusal(true, new Hashtable { ["MXO_DEV_COMMANDS"] = "0", ["MXO_GM_CHARACTER_IDS"] = "110" }));
    }
}

[CollectionDefinition("CommandGateEnvironment", DisableParallelization = true)]
public class CommandGateEnvironmentCollection {}

/// <summary>Real ChatCommandsHelper.parseCommand runs, on a plain server and in production, for a player and for a GM.</summary>
[Collection("CommandGateEnvironment")]
public class CommandGateParseTests : IDisposable
{
    readonly string? oldDev = Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS");
    readonly string? oldEnv = Environment.GetEnvironmentVariable(DeploymentEnvironment.Variable);
    readonly string? oldGate = Environment.GetEnvironmentVariable(CommandGate.StrictVariable);
    readonly string? oldGm = Environment.GetEnvironmentVariable("MXO_GM_CHARACTER_IDS");
    readonly ServerConfig oldConfig = Store.config;
    readonly DatabaseManager oldDb = Store.dbManager;
    readonly WorldServer oldWorld = Store.world;
    readonly WorldClient oldClient = Store.currentClient;
    readonly RecordingDb db;

    public CommandGateParseTests()
    {
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", null);
        Environment.SetEnvironmentVariable(DeploymentEnvironment.Variable, null);
        Environment.SetEnvironmentVariable(CommandGate.StrictVariable, null);
        Environment.SetEnvironmentVariable("MXO_GM_CHARACTER_IDS", null);
        UseDatabase("reality_hd");
        var handler = DispatchProxy.Create<IWorldDBHandler, RecordingDb>();
        db = (RecordingDb)(object)handler;
        Store.dbManager = new DatabaseManager { WorldDbHandler = handler };
        Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", oldDev);
        Environment.SetEnvironmentVariable(DeploymentEnvironment.Variable, oldEnv);
        Environment.SetEnvironmentVariable(CommandGate.StrictVariable, oldGate);
        Environment.SetEnvironmentVariable("MXO_GM_CHARACTER_IDS", oldGm);
        Store.config = oldConfig;
        Store.dbManager = oldDb;
        Store.world = oldWorld;
        Store.currentClient = oldClient;
    }

    static void UseDatabase(string name)
    {
        var cfg = (ServerConfig)RuntimeHelpers.GetUninitializedObject(typeof(ServerConfig));
        typeof(ServerConfig).GetField("_dbParams", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(cfg, new DbParams { DatabaseName = name });
        Store.config = cfg;
    }

    public class RecordingDb : DispatchProxy
    {
        public readonly List<string> Calls = new();
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            Calls.Add(targetMethod!.Name);
            return targetMethod.ReturnType.IsValueType && targetMethod.ReturnType != typeof(void)
                ? Activator.CreateInstance(targetMethod.ReturnType) : null;
        }
    }

    static WorldClient Player(int? gmLevel)
    {
        WorldClient client = MissionOpenFloorAdmissionRegressionTests.Client();
        client.playerInstance.CharacterName.setValue(Encoding.ASCII.GetBytes("GateTester\0"));
        if (gmLevel.HasValue) GmAccess.PinForTesting(client, gmLevel.Value);
        Store.currentClient = client;
        return client;
    }

    /// <summary>Everything the command queued for the caller, as text (system chat lines are plain ASCII).</summary>
    static string Queued(WorldClient client)
    {
        var text = new StringBuilder();
        foreach (SequencedMessage m in client.messageQueue.RPCMessagesQueue) text.Append(Encoding.Latin1.GetString(m.content)).Append('|');
        foreach (SequencedMessage m in client.messageQueue.ObjectMessagesQueue) text.Append(Encoding.Latin1.GetString(m.content)).Append('|');
        return text.ToString();
    }

    static int ObjectMessages(WorldClient client) => client.messageQueue.ObjectMessagesQueue.Count;

    [Theory]
    [InlineData("?gotopos 100 200 300", "?gotopos")]
    [InlineData("?rep zion 1000", "?rep")]
    [InlineData("?org 2", "?org")]
    [InlineData("?message hello", "?message")]
    [InlineData("?mob", "?mob")]
    [InlineData("?spawnobject 548", "?spawnobject")]
    [InlineData("?fix 2000000000", "?fix")]
    [InlineData("?send", "?send")]
    [InlineData("?sendrpc", "?sendrpc")]
    [InlineData("?die", "?die")]
    [InlineData("?rsi hat 3", "?rsi")]
    [InlineData("?moa 01020304", "?moa")]
    [InlineData("?playfx 00112233", "?playfx")]
    [InlineData("?save", "?save")]
    [InlineData("?checkrpc", "?checkrpc")]
    [InlineData("?testrpc", "?testrpc")]
    [InlineData("?killtarget", "?killtarget")]
    public void APlayerOnAPlainServerIsRefusedAndNothingRuns(string line, string command)
    {
        WorldClient client = Player(gmLevel: GmLevel.Player);
        int testRpcBefore = client.playerData.currentTestRPC;
        new ChatCommandsHelper().parseCommand(line);
        string queued = Queued(client);
        Assert.Contains("You can't use " + command + ".", queued);
        Assert.DoesNotContain("Teleported!", queued);
        Assert.DoesNotContain("Error parsing command", queued);
        Assert.Empty(db.Calls);
        Assert.Equal(0, ObjectMessages(client));
        Assert.Equal(testRpcBefore, (int)client.playerData.currentTestRPC);
    }

    [Fact]
    public void ProductionRefusesAPlayerEvenWithDevFlagsAndATestDatabase()
    {
        Environment.SetEnvironmentVariable(DeploymentEnvironment.Variable, "production");
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", "1");
        UseDatabase("mxotest_run_0123456789");
        WorldClient client = Player(gmLevel: GmLevel.Player);
        new ChatCommandsHelper().parseCommand("?rep zion 1000");
        Assert.Contains("You can't use ?rep.", Queued(client));
        Assert.Empty(db.Calls);
    }

    [Fact]
    public void AGameMasterTeleportsAndSetsReputationButCannotBroadcast()
    {
        Environment.SetEnvironmentVariable(DeploymentEnvironment.Variable, "production");
        WorldClient client = Player(gmLevel: GmLevel.GameMaster);
        new ChatCommandsHelper().parseCommand("?gotopos 100 200 300");
        Assert.Contains("Teleported!", Queued(client));

        new ChatCommandsHelper().parseCommand("?rep zion 1000");
        Assert.Equal(new[] { nameof(IWorldDBHandler.SetReputation) }, db.Calls);

        client.messageQueue.RPCMessagesQueue.Clear();
        new ChatCommandsHelper().parseCommand("?message hello");
        Assert.Contains("You can't use ?message.", Queued(client));
    }

    [Fact]
    public void ConfiguredGmCharacterIsAGameMaster()
    {
        Environment.SetEnvironmentVariable("MXO_GM_CHARACTER_IDS", "110");
        WorldClient client = Player(gmLevel: GmLevel.Player);
        new ChatCommandsHelper().parseCommand("?gotopos 100 200 300");
        Assert.Contains("Teleported!", Queued(client));
    }

    [Theory]
    [InlineData("1", "reality_hd")]
    [InlineData(null, "mxotest_run_0123456789")]
    public void DevAndTestServersRunCommandsForAnyone(string? dev, string database)
    {
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", dev);
        UseDatabase(database);
        WorldClient client = Player(gmLevel: GmLevel.Player);
        new ChatCommandsHelper().parseCommand("?gotopos 100 200 300");
        Assert.Contains("Teleported!", Queued(client));
        Assert.DoesNotContain("You can't use", Queued(client));
    }

    [Theory]
    [InlineData(0, 0u, 0x60000025u)]
    [InlineData(0, 100u, 0x60000025u)]
    [InlineData(4, 0u, 0x60000027u)]
    [InlineData(4, 100u, 0u)]
    public void DevHackConstructReportsTheGateLineWithoutSpending(int level, uint faction, uint refusal)
    {
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", "1");
        WorldClient client = Player(gmLevel: GmLevel.Player);
        client.playerData.setInfo(9000);
        client.playerInstance.FactionID.setValue(faction);
        client.playerInstance.InnerStrengthAvailable.setValue((ushort)80);
        if (level != 0) client.playerData.passives.Loaded[UtilityAbilities.HackConstructKey] = (ushort)level;

        new ChatCommandsHelper().parseCommand("?hackconstruct");

        byte[] expected = refusal == 0
            ? ServerPackets.BuildSystemChatMessage("Faction construct hacking is unavailable: this server has no faction construct instances. No information was charged.", "SYSTEM")
            : DuelPackets.BuildSystemString(refusal);
        var response = Assert.Single(client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>());
        int sizePrefix = response.content[0] >= 0x80 ? 2 : 1;
        Assert.Equal(expected, response.content[sizePrefix..]);
        Assert.Equal(0, ObjectMessages(client));
        Assert.Empty(db.Calls);
        Assert.Equal(9000L, client.playerData.getInfo());
        Assert.Equal((ushort)80, NumericalUtils.ByteArrayToUint16(client.playerInstance.InnerStrengthAvailable.getValue(), 1));
    }

    [Fact]
    public void HackConstructNeedsTheDevFlagEvenOnATestDatabase()
    {
        UseDatabase("mxotest_run_0123456789");
        WorldClient client = Player(gmLevel: GmLevel.Player);
        client.playerData.passives.Loaded[UtilityAbilities.HackConstructKey] = 4;
        new ChatCommandsHelper().parseCommand("?hackconstruct");
        Assert.Empty(client.messageQueue.RPCMessagesQueue);
    }

    [Fact]
    public void StrictGateOnATestDatabaseRefusesAPlayer()
    {
        Environment.SetEnvironmentVariable(CommandGate.StrictVariable, "strict");
        UseDatabase("mxotest_native_0123456789");
        WorldClient client = Player(gmLevel: GmLevel.Player);
        new ChatCommandsHelper().parseCommand("?gotopos 100 200 300");
        Assert.Contains("You can't use ?gotopos.", Queued(client));
        Assert.DoesNotContain("Teleported!", Queued(client));
    }

    [Fact]
    public void ExactNamesOnlyAsAdmin()
    {
        // ?sendrpc used to run ?send too (Contains), and ?messages broadcast like ?message (StartsWith).
        Environment.SetEnvironmentVariable(DeploymentEnvironment.Variable, "production");
        WorldClient client = Player(gmLevel: GmLevel.Admin);
        new ChatCommandsHelper().parseCommand("?mobius");
        new ChatCommandsHelper().parseCommand("?messages hello");
        Assert.DoesNotContain("Error parsing command", Queued(client));
    }
}
