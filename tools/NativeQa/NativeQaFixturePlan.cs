namespace NativeQa;

/// <summary>The actual environment passed to the disposable native-QA server, also available without setup.</summary>
public static class NativeQaFixturePlan
{
    // CompileUI 620827d0 excludes0x84 bit/fragment entries; low seven bits store charges.
    public const uint CompileArchiveValue=2399u << 7;
    public static bool SeedDisguiseTool(string mode) => NativeQaModes.Find(mode).Plan.SeedDisguiseTool;

    public static Dictionary<string, string> EnvironmentFor(string mode, NativeQaEndpoint? endpoint = null)
    {
        var plan=NativeQaModes.Find(mode).Plan;
        var environment=new Dictionary<string,string>()
    {
        ["MXO_DEV_COMMANDS"] = (plan.DevCommands || mode == OperativePassiveLoadoutQa.Sweep3) ? "1" : "0",
        ["MXO_AUTH_PORT"] = "11000", ["MXO_MARGIN_PORT"] = "10000", ["MXO_WORLD_PORT"] = "10000",
        ["MXO_CONSOLE_PORT"] = "55557", ["MXO_MOBS"] = "test", ["MXO_MOB_WANDER"] = "0",
        ["MXO_AGGRO"] = "0", ["MXO_PACKET_LOG"] = "1",
        // The headless Harness defaults NPC health regeneration off for exact-health scenarios; native QA runs as production does.
        ["MXO_NPC_REGEN"] = "1",
        ["MXO_GM_CHARACTER_IDS"] = plan.GmCharacter110 ? "110" : ""
        , ["MXO_CALLBACK_QA_ROLL15"] = plan.FixedCallbackRolls ? "0" : ""
        , ["MXO_CALLBACK_QA_ROLL100"] = plan.FixedCallbackRolls ? "0" : ""
    };
        foreach(string key in NativeQaModes.EnvironmentKeys) environment.TryAdd(key,"");
        foreach(var pair in plan.EnvironmentOverrides) environment[pair.Key]=pair.Value;
        environment["MXO_BIND_ADDRESS"] = (endpoint ?? NativeQaEndpoint.Primary).Address.ToString();
        // Only the dedicated account-signup fixture opts in with its own loopback HTTP URL.
        environment["MXO_SIGNUP_HTTP"] = "0";
        return environment;
    }
}
