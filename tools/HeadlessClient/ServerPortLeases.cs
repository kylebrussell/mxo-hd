using System.Net;
using System.Net.Sockets;

namespace HeadlessClient;

/// <summary>
/// Claims OS-selected ports between the availability check and the child process's bind.
/// Each lease is independent so startup can run in parallel across processes.
/// </summary>
internal sealed class ServerPortLeases : IDisposable
{
    private static readonly string DirectoryPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData, Environment.SpecialFolderOption.DoNotVerify),
        "mxo-headless", "ports");
    private readonly List<FileStream> leases = new();

    internal int Take(SocketType type, HashSet<int> attempted)
    {
        Directory.CreateDirectory(DirectoryPath);
        var protocol = type == SocketType.Stream ? ProtocolType.Tcp : ProtocolType.Udp;
        IOException? lastError = null;
        for (int i = 0; i < 128; i++)
        {
            using var socket = new Socket(AddressFamily.InterNetwork, type, protocol);
            socket.Bind(new IPEndPoint(IPAddress.Loopback, 0));
            int port = ((IPEndPoint)socket.LocalEndPoint!).Port;
            if (attempted.Contains(port)) continue;

            try
            {
                // Keep the file and release just the handle, so a waiter always opens the same inode.
                string path = Path.Combine(DirectoryPath, port.ToString(System.Globalization.CultureInfo.InvariantCulture));
                leases.Add(new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None));
                attempted.Add(port);
                return port;
            }
            catch (IOException error)
            {
                lastError = error;
            }
        }
        throw new IOException("Could not lease a disposable server port.", lastError);
    }

    public void Dispose()
    {
        foreach (FileStream lease in leases) lease.Dispose();
        leases.Clear();
    }
}
