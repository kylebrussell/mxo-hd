using System.Runtime.CompilerServices;
using System.Runtime.Loader;

namespace MxoProxy;

/// <summary>
/// Entry point. The HeadlessClient/hds assemblies resolve from the vendored build output, so the resolver is installed
/// before any method that touches their types is compiled.
/// </summary>
public static class Program
{
    public static async Task<int> Main(string[] args)
    {
        string vendor = Vendor.Locate();
        AssemblyLoadContext.Default.Resolving += (context, name) =>
        {
            string path = Path.Combine(vendor, name.Name + ".dll");
            return File.Exists(path) ? context.LoadFromAssemblyPath(path) : null;
        };
        return await Run(args, vendor);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static Task<int> Run(string[] args, string vendor)
    {
        ProxyOptions options;
        try { options = ProxyOptions.Parse(args, vendor); }
        catch (Exception e) when (e is ArgumentException or FormatException)
        {
            Console.Error.WriteLine("mxo proxy: " + e.Message + " (docs/HOSTING.md)");
            return Task.FromResult(2);
        }
        return ProxyHost.RunAsync(options);
    }
}

public static class Vendor
{
    /// <summary>The folder with HeadlessClient.dll: MXO_PROXY_VENDOR, else the nearest ../.local/headless upwards.</summary>
    public static string Locate()
    {
        string? env = Environment.GetEnvironmentVariable("MXO_PROXY_VENDOR");
        if (!string.IsNullOrEmpty(env)) return Path.GetFullPath(env);
        for (DirectoryInfo? d = new(AppContext.BaseDirectory); d != null; d = d.Parent)
        {
            string candidate = Path.Combine(d.FullName, ".local", "headless");
            if (File.Exists(Path.Combine(candidate, "HeadlessClient.dll"))) return candidate;
        }
        throw new FileNotFoundException("No .local/headless/HeadlessClient.dll above " + AppContext.BaseDirectory +
                                        ". Run `npm run proxy:vendor` first (copies mxo-hd's HeadlessClient build output).");
    }
}
