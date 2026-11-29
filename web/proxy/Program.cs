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
    private static Task<int> Run(string[] args, string vendor) => ProxyHost.RunAsync(ProxyOptions.Parse(args, vendor));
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

public sealed record ProxyOptions(int Port, bool Dev, bool Observer, string RepositoryRoot, string ServerDll,
    string? ServerSpec, bool AllowDefaultPorts, bool DropLeftovers)
{
    public static ProxyOptions Parse(string[] args, string vendor)
    {
        string webRoot = Path.GetFullPath(Path.Combine(vendor, "..", ".."));
        int port = int.TryParse(Environment.GetEnvironmentVariable("MXO_PROXY_PORT"), out int envPort) ? envPort : 5175;
        bool dev = true, observer = false, allowDefault = false, drop = false;
        string repo = Path.GetFullPath(Path.Combine(webRoot, ".."));   // web/ lives inside the mxo-hd repository
        string serverDll = Path.Combine(webRoot, ".local", "hds", "hds.dll");
        string? server = null;
        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--port": port = int.Parse(args[++i]); break;
                case "--dev": dev = true; break;
                case "--observer": observer = true; break;
                case "--repo": repo = Path.GetFullPath(args[++i]); break;
                case "--server-dll": serverDll = Path.GetFullPath(args[++i]); break;
                case "--server": server = args[++i]; dev = false; break;
                case "--allow-default-ports": allowDefault = true; break;
                case "--drop-leftovers": drop = true; break;
                default: throw new ArgumentException("Unknown argument " + args[i]);
            }
        }
        return new ProxyOptions(port, dev, observer, repo, serverDll, server, allowDefault, drop);
    }
}
