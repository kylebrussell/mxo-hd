using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using HeadlessClient;
using hds;

namespace NativeQa;

public sealed record NativeQaEndpoint
{
    public const string BindOption = "--bind-address";
    public static NativeQaEndpoint Primary { get; } = new(IPAddress.Loopback);
    public IPAddress Address { get; }
    public bool IsPrimary => Address.Equals(IPAddress.Loopback);
    public string Account => IsPrimary ? "CSR_AbilityQA" : "Codex_SecondQA";
    public ServerAddress Server => new(Address.ToString(), NetworkBind.DefaultAuthPort, NetworkBind.DefaultMarginPort,
        NetworkBind.DefaultWorldPort);

    private NativeQaEndpoint(IPAddress address) => Address = address;

    public static NativeQaEndpoint Parse(string text)
    {
        if (!IPAddress.TryParse(text, out var address) || address.AddressFamily != AddressFamily.InterNetwork ||
            !IPAddress.IsLoopback(address) || address.ToString() != text)
            throw new ArgumentException("NativeQa --bind-address requires a canonical IPv4 loopback address (for example 127.0.0.2).");
        return new NativeQaEndpoint(address);
    }

    public string ClientLock(string primaryLock) => IsPrimary ? primaryLock : Path.ChangeExtension(primaryLock, Address + ".lock");

    public static bool Conflicts(IPAddress address, int port, IEnumerable<IPEndPoint> listeners) =>
        listeners.Any(listener => listener.Port == port &&
            (listener.Address.Equals(address) || listener.Address.Equals(IPAddress.Any) ||
                listener.Address.Equals(IPAddress.IPv6Any)));

    public void RequireAvailable()
    {
        var properties = IPGlobalProperties.GetIPGlobalProperties();
        var tcp = properties.GetActiveTcpListeners();
        var udp = properties.GetActiveUdpListeners();
        foreach (int port in new[] { Server.AuthPort, Server.MarginPort })
            if (Conflicts(Address, port, tcp)) throw new IOException($"NativeQa TCP endpoint {Address}:{port} is occupied.");
        if (Conflicts(Address, Server.WorldPort, udp))
            throw new IOException($"NativeQa UDP endpoint {Address}:{Server.WorldPort} is occupied.");
    }

    public Task RequireReadyAsync(ServerInstance server) => RequireReadyAsync(server, Server);

    internal static async Task RequireReadyAsync(ServerInstance server, ServerAddress expected)
    {
        IPAddress address = Parse(expected.Host).Address;
        if (server.ConfiguredAddress != expected)
            throw new IOException($"NativeQa was configured for {server.ConfiguredAddress} instead of {expected}.");

        var properties = IPGlobalProperties.GetIPGlobalProperties();
        // World binds on its listener thread, which can run after the process prints its startup marker.
        long deadline = Environment.TickCount64 + 5000;
        while (!server.HasExited && Environment.TickCount64 < deadline)
        {
            var tcp = properties.GetActiveTcpListeners();
            var udp = properties.GetActiveUdpListeners();
            if (IsLoopbackListener(tcp, address, expected.AuthPort) && IsLoopbackListener(tcp, address, expected.MarginPort) &&
                IsLoopbackListener(udp, address, expected.WorldPort))
            {
                Console.WriteLine($"NativeQa listeners verified: auth TCP {address}:{expected.AuthPort}, " +
                    $"margin TCP {address}:{expected.MarginPort}, world UDP {address}:{expected.WorldPort}.");
                return;
            }
            await Task.Delay(100);
        }
        throw new IOException($"NativeQa did not start all three loopback listeners on {address}.");
    }

    private static bool IsLoopbackListener(IPEndPoint[] listeners, IPAddress address, int port) =>
        listeners.Contains(new IPEndPoint(address, port)) && !listeners.Any(listener => listener.Port == port &&
            (listener.Address.Equals(IPAddress.Any) || listener.Address.Equals(IPAddress.IPv6Any)));
}
