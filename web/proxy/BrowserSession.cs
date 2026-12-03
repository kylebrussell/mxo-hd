using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using HeadlessClient;

namespace MxoProxy;

/// <summary>
/// One browser tab. The browser speaks JSON over a WebSocket; this end owns the native sessions (auth TCP, margin TCP,
/// world UDP with its sequence numbers, acks, ack bits, resets and the 5 s keepalive, all in HeadlessClient's
/// WorldSession), so the browser needs no legacy crypto and a throttled background tab can't get the player dropped.
///
/// Browser to proxy:  {t:"login", user, pass} {t:"select", charId} {t:"rpc", hex} {t:"view", hex} {t:"logout"}
///                    {t:"deselect"} (back to character select: the world and margin sessions close, the login stays)
///                    {t:"create", handle, first, last, background, trait, appearance[16]} (margin 0a + 0c, then into the world)
/// Proxy to browser:  {t:"hello"} {t:"auth", userId, characters} {t:"margin", charId, sections, records[{type,name,hex}]} {t:"udp"}
///                    {t:"rpc", src, n, hex} {t:"view", src, hex} {t:"creation", src, view, goid, spawn, name, attrs}
///                    {t:"deselected", charId} {t:"created", charId, handle} {t:"problem", src, text} {t:"error", text}
/// The proxy doesn't interpret game records: the browser decodes RPCs and view lists (src/net/protocol.ts).
///
/// The world session streams (WorldSession.Streaming): each record is forwarded as it arrives and nothing is kept, so a
/// session's memory doesn't grow with its length. In production (docs/HOSTING.md) the stream is bounded and a browser
/// that can't keep up is shed, and the <see cref="ProxyLimits"/> close connections that don't log in in time, go idle,
/// send too fast or guess passwords.
/// </summary>
public sealed class BrowserSession : IDisposable
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    /// <summary>Dev evidence (/dev/rpctrace): each ability-use record (80 b9) the browser sent, with the wall-clock ms when the
    /// proxy received it and when the UDP send to the server returned. Newest last, at most 200.</summary>
    public static readonly System.Collections.Concurrent.ConcurrentQueue<(long Received, long Sent, string Hex)> CastTrace = new();
    /// <summary>Dev evidence: each cast bar (80 ac) from the server, when the pump picked it up and when its WebSocket send to the
    /// browser returned (wall-clock ms).</summary>
    public static readonly System.Collections.Concurrent.ConcurrentQueue<(long Received, long Sent, string Hex)> CastBarTrace = new();
    private readonly WebSocket socket;
    private readonly ServerAddress server;
    private readonly Action<string> log;
    private readonly SemaphoreSlim sendLock = new(1, 1);
    private readonly CancellationTokenSource stop = new();
    private AuthTicket? ticket;
    private MarginSession? margin;
    private WorldSession? world;
    private Task? pump;
    /// <summary>Stops the current world session's pump (a new one starts with each select).</summary>
    private CancellationTokenSource? worldStop;
    /// <summary>Characters this connection created (not in the auth ticket's list).</summary>
    private readonly HashSet<uint> created = new();
    public string Id { get; } = Guid.NewGuid().ToString("N")[..6];
    public uint CharId { get; private set; }

    private readonly ProxyLimits limits;
    /// <summary>The browser's address (ClientAddress.Resolve): forwarded to auth for its per-address lockout.</summary>
    private readonly System.Net.IPAddress? clientAddress;
    private readonly MessageRateLimiter rate;
    private long lastInbound = Environment.TickCount64;
    private readonly long connectedAt = Environment.TickCount64;
    private int loginAttempts;
    private int closing;
    /// <summary>Messages from the browser, and the most in any one second (logged at close: evidence for the rate limit).</summary>
    private long inbound;
    private int peakPerSecond, thisSecond;
    private long secondStart = Environment.TickCount64;

    public BrowserSession(WebSocket socket, ServerAddress server, Action<string> log)
        : this(socket, server, log, ProxyLimits.Dev, null)
    {
    }

    public BrowserSession(WebSocket socket, ServerAddress server, Action<string> log, ProxyLimits limits, System.Net.IPAddress? clientAddress)
    {
        this.socket = socket;
        this.server = server;
        this.log = log;
        this.limits = limits;
        this.clientAddress = clientAddress;
        rate = new MessageRateLimiter(limits.MessagesPerSecond, limits.MessageBurst);
        if (RttMs > 0) outbound = StartOutbound();
    }

    /// <summary>Logged in (an auth ticket): the pre-login deadline no longer applies.</summary>
    public bool LoggedIn => ticket != null;

    /// <summary>
    /// Ends the connection for a limit: a close frame with the reason, then (within 2 s) abort, which ends the receive
    /// loop if the browser didn't answer; the host then disposes the session (the world quit included).
    /// </summary>
    public void Shed(WebSocketCloseStatus status, string reason)
    {
        if (Interlocked.Exchange(ref closing, 1) != 0) return;
        log($"[{Id}] shed: {reason}");
        _ = Task.Run(async () =>
        {
            try
            {
                using CancellationTokenSource t = new(TimeSpan.FromSeconds(2));
                if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived) await socket.CloseOutputAsync(status, reason, t.Token);
                // A browser answers the close and the receive loop ends; one that doesn't is cut off. Not at once: a
                // reset right behind the close frame can make the peer discard it unread.
                for (int i = 0; i < 20 && socket.State != WebSocketState.Closed && socket.State != WebSocketState.Aborted; i++) await Task.Delay(100);
            }
            catch (Exception) { }
            try { socket.Abort(); } catch (Exception) { }
        });
    }

    /// <summary>Pre-login deadline and idle timeout; the host calls this about once a second.</summary>
    public void CheckTimers(long now)
    {
        if (limits.LoginDeadline > TimeSpan.Zero && ticket == null && now - connectedAt > limits.LoginDeadline.TotalMilliseconds)
            Shed(WebSocketCloseStatus.PolicyViolation, "no login in time");
        else if (limits.IdleTimeout > TimeSpan.Zero && now - Interlocked.Read(ref lastInbound) > limits.IdleTimeout.TotalMilliseconds)
            Shed(WebSocketCloseStatus.NormalClosure, "idle");
    }

    public Task SendAsync(object? message)
    {
        // Every frame to the browser is a JSON object with a "t" field: never serialise a null into a "null" frame.
        if (message is null) return Task.CompletedTask;
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(message, Json);
        return SendRawAsync(bytes);
    }

    /// <summary>
    /// docs/PERF.md "Hosted load": MXO_PROXY_RTT_MS models the network between the browser and a hosted proxy. Every
    /// frame each way is held for half of it (a delay line: order kept, frames not serialised behind each other), and
    /// the session's first frame for one more round trip (the WebSocket's TCP and upgrade). Dev harness only; 0 = off.
    /// </summary>
    internal static readonly int RttMs = int.TryParse(Environment.GetEnvironmentVariable("MXO_PROXY_RTT_MS"), out int rtt) && rtt > 0 ? rtt : 0;

    private static Task HoldUntil(long due)
    {
        long wait = due - Environment.TickCount64;
        return wait > 0 ? Task.Delay((int)wait) : Task.CompletedTask;
    }

    private async Task SendRawAsync(byte[] bytes)
    {
        if (socket.State != WebSocketState.Open) return;
        if (RttMs > 0)
        {
            // Stamped now and sent by one writer when due, so a caller that awaits each send (the view pump) doesn't
            // add half a round trip per frame: the frames are in flight together, as on a real link.
            outbound!.Writer.TryWrite((Environment.TickCount64 + RttMs / 2, bytes));
            return;
        }
        await sendLock.WaitAsync();
        try
        {
            if (limits.SendTimeout <= TimeSpan.Zero) await socket.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None);
            else
            {
                // A browser that stops reading fills its TCP window and the send waits: past the timeout, it's shed.
                using CancellationTokenSource t = new(limits.SendTimeout);
                try { await socket.SendAsync(bytes, WebSocketMessageType.Text, true, t.Token); }
                catch (OperationCanceledException) { Shed(WebSocketCloseStatus.PolicyViolation, "slow consumer (send timed out)"); }
            }
        }
        catch (WebSocketException) { }
        catch (ObjectDisposedException) { }
        finally { sendLock.Release(); }
    }

    private System.Threading.Channels.Channel<(long Due, byte[] Bytes)>? outbound;

    private System.Threading.Channels.Channel<(long Due, byte[] Bytes)> StartOutbound()
    {
        var line = System.Threading.Channels.Channel.CreateUnbounded<(long Due, byte[] Bytes)>();
        _ = Task.Run(async () =>
        {
            await foreach ((long due, byte[] bytes) in line.Reader.ReadAllAsync())
            {
                await HoldUntil(due);
                if (socket.State != WebSocketState.Open) continue;
                await sendLock.WaitAsync();
                try { await socket.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None); }
                catch (WebSocketException) { }
                finally { sendLock.Release(); }
            }
        });
        return line;
    }

    public async Task RunAsync(object hello)
    {
        if (RttMs > 0) await Task.Delay(RttMs);
        await SendAsync(hello);
        if (RttMs <= 0) { await ReceiveLoopAsync(HandleMessageAsync); return; }
        // A delay line: the reader stamps each frame on arrival, the handler takes it half a round trip later.
        var line = System.Threading.Channels.Channel.CreateUnbounded<(long Due, byte[] Bytes)>();
        Task reader = ReceiveLoopAsync(b => { line.Writer.TryWrite((Environment.TickCount64 + RttMs / 2, b)); return Task.CompletedTask; })
            .ContinueWith(_ => line.Writer.TryComplete());
        await foreach ((long due, byte[] bytes) in line.Reader.ReadAllAsync())
        {
            await HoldUntil(due);
            await HandleMessageAsync(bytes);
        }
        await reader;
    }

    private async Task ReceiveLoopAsync(Func<byte[], Task> onMessage)
    {
        byte[] buffer = new byte[64 * 1024];
        while (socket.State == WebSocketState.Open && !stop.IsCancellationRequested)
        {
            using MemoryStream message = new();
            WebSocketReceiveResult result;
            do
            {
                try { result = await socket.ReceiveAsync(buffer, stop.Token); }
                catch (Exception) { return; }
                if (result.MessageType == WebSocketMessageType.Close) return;
                message.Write(buffer, 0, result.Count);
                if (message.Length > 1 << 20) return;
            } while (!result.EndOfMessage);
            long now = Environment.TickCount64;
            Interlocked.Exchange(ref lastInbound, now);
            inbound++;
            if (now - secondStart >= 1000) { secondStart = now; thisSecond = 0; }
            if (++thisSecond > peakPerSecond) peakPerSecond = thisSecond;
            if (!rate.TryTake())
            {
                Shed(WebSocketCloseStatus.PolicyViolation, "message rate limit");
                return;
            }
            await onMessage(message.ToArray());
        }
    }

    private async Task HandleMessageAsync(byte[] bytes)
    {
        try
        {
            using JsonDocument doc = JsonDocument.Parse(bytes);
            await HandleAsync(doc.RootElement);
        }
        catch (Exception ex)
        {
            log($"[{Id}] {ex.GetType().Name}: {ex.Message}");
            await SendAsync(new { t = "error", text = ex.Message });
        }
    }

    private async Task HandleAsync(JsonElement m)
    {
        string type = m.GetProperty("t").GetString() ?? "";
        switch (type)
        {
            case "login":
            {
                if (limits.MaxLoginAttempts > 0 && ++loginAttempts > limits.MaxLoginAttempts)
                {
                    Shed(WebSocketCloseStatus.PolicyViolation, "too many login attempts");
                    return;
                }
                string user = m.GetProperty("user").GetString() ?? "";
                string pass = m.TryGetProperty("pass", out JsonElement p) ? p.GetString() ?? "" : "";
                using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(20));
                ticket = await AuthLogin.LoginAsync(server.Host, server.AuthPort, user, pass, clientAddress, timeout.Token);
                log($"[{Id}] auth ok for {user}: {ticket.Characters.Count} characters");
                await SendAsync(new { t = "auth", userId = ticket.UserId, characters = ticket.Characters.Select(c => new { c.Handle, c.CharId }) });
                break;
            }
            case "select":
            {
                if (ticket == null) throw new InvalidOperationException("log in first");
                if (margin != null) throw new InvalidOperationException("a character is already loaded on this connection");
                uint charId = m.GetProperty("charId").GetUInt32();
                if (ticket.Characters.All(c => c.CharId != charId) && !created.Contains(charId)) throw new InvalidOperationException("not one of this account's characters");
                using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(30));
                margin = new MarginSession();
                try
                {
                    await margin.ConnectAsync(server.Host, server.MarginPort, ticket, timeout.Token);
                    await margin.LoadCharacterAsync(charId, timeout.Token);
                }
                catch
                {
                    // e.g. "already in use" for 30 s after a disconnect: leave the connection usable for a retry
                    margin.Dispose();
                    margin = null;
                    throw;
                }
                await EnterWorldAsync(charId, timeout.Token);
                break;
            }
            case "create":
            {
                // Margin character creation (mxo-hd docs/CHARACTER-CREATION-PERSONALITY.md, HeadlessClient
                // CharacterCreationWire / ScenariosCharacterCreation): 0a reserves the handle, 0c creates the character
                // and the margin answers with its data blocks, as a load does; the first world entry uses the same margin.
                if (ticket == null) throw new InvalidOperationException("log in first");
                if (margin != null) throw new InvalidOperationException("a character is already loaded on this connection");
                string handle = m.GetProperty("handle").GetString() ?? "";
                if (handle.Length is < 3 or > 31 || !handle.All(char.IsAsciiLetterOrDigit)) throw new InvalidOperationException("handle: 3 to 31 letters or digits");
                string Text(string name) => m.TryGetProperty(name, out JsonElement e) ? e.GetString() ?? "" : "";
                uint trait = m.TryGetProperty("trait", out JsonElement t) ? t.GetUInt32() : 308;
                uint[]? appearance = m.TryGetProperty("appearance", out JsonElement a) && a.ValueKind == JsonValueKind.Array
                    ? a.EnumerateArray().Select(x => x.GetUInt32()).ToArray() : null;
                byte[] body = CharacterCreationWire.Create(trait, Text("first"), Text("last"), Text("background"), "", appearance);
                using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(30));
                margin = new MarginSession();
                uint charId;
                try
                {
                    await margin.ConnectAsync(server.Host, server.MarginPort, ticket, timeout.Token);
                    charId = await margin.ReserveCharacterAsync(handle, timeout.Token);
                    await margin.CreateCharacterAsync(charId, body, timeout.Token);
                }
                catch
                {
                    margin.Dispose();
                    margin = null;
                    throw;
                }
                created.Add(charId);
                DevServer.RsiChanged(); // docs/PERF.md: the select screen's cached looks are stale
                log($"[{Id}] created character {handle} ({charId})");
                await SendAsync(new { t = "created", charId, handle });
                await EnterWorldAsync(charId, timeout.Token);
                break;
            }
            case "deselect":
            {
                // Back to character select: quit the world session cleanly (80 fe 00, see StopWorld) and close it and the
                // margin session, keeping the login. The server releases the character at once.
                uint was = CharId;
                StopWorld();
                log($"[{Id}] deselected character {was}");
                await SendAsync(new { t = "deselected", charId = was });
                break;
            }
            case "rpc":
            {
                long received = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                byte[] record = WireFormat.FromHex(m.GetProperty("hex").GetString()!);
                (world ?? throw new InvalidOperationException("no world session")).SendRpcs(record);
                if (IsQuit(record)) quitSent = true;
                if (record.Length >= 2 && record[0] == 0x80 && record[1] == 0xb9)
                {
                    CastTrace.Enqueue((received, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Convert.ToHexString(record, 0, Math.Min(record.Length, 8))));
                    while (CastTrace.Count > 200) CastTrace.TryDequeue(out _);
                }
                break;
            }
            case "view":
                (world ?? throw new InvalidOperationException("no world session")).SendViewList(WireFormat.FromHex(m.GetProperty("hex").GetString()!));
                break;
            case "logout":
                Dispose();
                break;
            default:
                throw new InvalidOperationException("unknown message " + type);
        }
    }

    /// <summary>After a load or a creation: forward the margin's data blocks, open the world session, wait for the margin's 11.</summary>
    private async Task EnterWorldAsync(uint charId, CancellationToken cancel)
    {
        CharId = charId;
        // The character data blocks as the margin sent them (one per data type, the 0x0c UI chunks joined), raw:
        // the browser decodes them (src/net/margin.ts), as it does RPCs.
        await SendAsync(new
        {
            t = "margin", charId, sections = margin!.CharacterData.Keys.OrderBy(k => k).ToArray(),
            records = margin.CharacterData.OrderBy(kv => kv.Key)
                .Select(kv => new { type = kv.Key, name = MarginTypeName(kv.Key), hex = WireFormat.ToHex(kv.Value) }).ToArray(),
        });
        // Margin must stay open for the whole world session (the server answers the UDP open on it). Streaming, and
        // the pump starts before the session request, so everything from the first world packet on (the world setup
        // the client needs) reaches the browser in order, and nothing is kept afterwards.
        world = WorldSession.Streaming(server.Host, server.WorldPort, limits.MaxBacklog);
        worldStop = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        CancellationToken token = worldStop.Token;
        WorldSession w = world;
        pump = Task.Run(() => PumpAsync(w, "self", token));
        world.SendSessionRequest(charId);
        await margin.WaitForUdpSessionAsync(cancel);
        worldUp = true;
        quitSent = false;
        log($"[{Id}] world session up for char {charId}");
        await SendAsync(new { t = "udp", charId });
    }

    private bool worldUp, quitSent;

    /// <summary>80 fe 00: the client's quit, the last world message of every retail session (docs/SESSION-RELEASE.md).</summary>
    internal static bool IsQuit(byte[] record) => record.Length >= 3 && record[0] == 0x80 && record[1] == 0xfe && record[2] == 0x00;

    /// <summary>
    /// A browser that leaves (deselect, logout, a closed WebSocket) ends its world session the way the native client
    /// ends one: it sends the quit, and the server releases the character at once instead of reaping a silent
    /// endpoint after 30 s. The server answers 80 fd; a lost datagram is resent once.
    /// </summary>
    /// <param name="watch">Whether the world stream may be read here (its pump has stopped): else the quit goes out blind.</param>
    private static void QuitWorld(WorldSession w, Action<string> log, bool watch)
    {
        // The pump has stopped, so this is the stream's only reader now: what comes after the quit isn't forwarded.
        bool Answered()
        {
            if (!watch) return false;
            while (w.Events.TryRead(out WorldEvent? e))
                if (e is WorldRpcEvent { Rpc.Bytes: { Length: >= 2 } b } && b[0] == 0x80 && b[1] == 0xfd) return true;
            return false;
        }
        w.SendRpcs(new byte[] { 0x80, 0xfe, 0x00 });
        for (int attempt = 0; attempt < 2; attempt++)
        {
            var deadline = DateTime.UtcNow.AddMilliseconds(attempt == 0 ? 800 : 700);
            while (DateTime.UtcNow < deadline)
            {
                if (Answered()) { log("quit answered"); return; }
                Thread.Sleep(20);
            }
            if (attempt == 0) w.ResendLastRpcs();
        }
        log("quit not answered; the server will reap the silent session");
    }

    private void StopWorld()
    {
        worldStop?.Cancel();
        bool pumpDone = pump == null;
        try { pumpDone = pump?.Wait(TimeSpan.FromSeconds(2)) ?? true; } catch (AggregateException) { pumpDone = true; }
        worldStop?.Dispose();
        worldStop = null;
        pump = null;
        if (world != null && worldUp && !quitSent)
        {
            try { QuitWorld(world, text => log($"[{Id}] {text}"), pumpDone); }
            catch (Exception e) { log($"[{Id}] quit failed: {e.Message}"); }
        }
        worldUp = false;
        quitSent = false;
        world?.Dispose();
        world = null;
        margin?.Dispose();
        margin = null;
        CharId = 0;
    }

    /// <summary>Margin character data types (hds/margin/MarginClient.cs loadCharacter), as a tag for the browser.</summary>
    public static string MarginTypeName(byte type) => type switch
    {
        0x01 => "unknown01", 0x02 => "background", 0x03 => "buddies", 0x04 => "unknown04", 0x05 => "inventory",
        0x06 => "loadedAbilities", 0x07 => "knownAbilities", 0x08 => "hardlines", 0x09 => "accessNodes",
        0x0a => "recipes", 0x0b => "contacts", 0x0c => "ui", 0x0d => "motd", 0x0e => "unknown0e", 0x0f => "end",
        _ => $"type{type:x2}",
    };

    private static object RpcMessage(RpcRecord r, string src) => new { t = "rpc", src, n = (r.ListCounter + r.Index) & 0xffff, hex = r.Hex };

    private static object CreationMessage(ViewCreation v, string src) => new
    {
        t = "creation", src, view = v.ViewId, goid = v.Goid, spawn = v.SpawnId, name = v.Name,
        attrs = v.Attributes.ToDictionary(a => a.Key, a => WireFormat.ToHex(a.Value)),
    };

    private static async Task SendRpcAsync(RpcRecord r, Func<object, Task> send, string src)
    {
        long picked = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        await send(RpcMessage(r, src));
        byte[] b = r.Bytes;
        if (src == "self" && b.Length >= 4 && b[0] == 0x80 && b[1] == 0xac)
        {
            CastBarTrace.Enqueue((picked, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Convert.ToHexString(b, 0, 4)));
            while (CastBarTrace.Count > 200) CastBarTrace.TryDequeue(out _);
        }
    }

    /// <summary>
    /// Forwards a streaming world session's events as they arrive, in arrival order (WorldSession.Streaming). Returns
    /// false if the stream overflowed: the browser fell <see cref="ProxyLimits.MaxBacklog"/> events behind.
    /// </summary>
    public static async Task<bool> StreamLoopAsync(WorldSession world, Func<object, Task> send, string src, CancellationToken cancel)
    {
        try
        {
            await foreach (WorldEvent e in world.Events.ReadAllAsync(cancel))
            {
                switch (e)
                {
                    case WorldRpcEvent r: await SendRpcAsync(r.Rpc, send, src); break;
                    case WorldCreationEvent c: await send(CreationMessage(c.Creation, src)); break;
                    case WorldViewEvent v: await send(new { t = "view", src, hex = WireFormat.ToHex(v.ViewSection) }); break;
                    case WorldProblemEvent p: await send(new { t = "problem", src, text = p.Text }); break;
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (WorldStreamOverflowException) { return false; }
        catch (System.Threading.Channels.ChannelClosedException e) when (e.InnerException is WorldStreamOverflowException) { return false; }
        return true;
    }

    /// <summary>
    /// The dev observer (a HeadlessPlayer, whose world session keeps its history for the harness's waits): forwards
    /// what arrived since the last look, copying only the new records.
    /// </summary>
    public static async Task PumpLoopAsync(WorldSession world, Func<object, Task> send, string src, CancellationToken cancel)
    {
        int rpcs = 0, views = 0, creations = 0, problems = 0;
        long seen = -1;
        while (!cancel.IsCancellationRequested)
        {
            long version = world.Version;
            if (version != seen)
            {
                seen = version;
                foreach (RpcRecord r in world.RpcsFrom(rpcs)) { await SendRpcAsync(r, send, src); rpcs++; }
                foreach (ViewCreation c in world.CreationsFrom(creations)) { await send(CreationMessage(c, src)); creations++; }
                foreach (byte[] v in world.ViewsFrom(views)) { await send(new { t = "view", src, hex = WireFormat.ToHex(v) }); views++; }
                foreach (string p in world.ProblemsFrom(problems)) { await send(new { t = "problem", src, text = p }); problems++; }
            }
            try { await Task.Delay(10, cancel); } catch (OperationCanceledException) { return; }
        }
    }

    private async Task PumpAsync(WorldSession w, string src, CancellationToken cancel)
    {
        if (!await StreamLoopAsync(w, SendAsync, src, cancel))
            Shed(WebSocketCloseStatus.PolicyViolation, $"slow consumer ({limits.MaxBacklog} world events behind)");
    }

    public void Dispose()
    {
        if (stop.IsCancellationRequested) return;
        stop.Cancel();
        StopWorld();
        log($"[{Id}] closed after {(Environment.TickCount64 - connectedAt) / 1000} s, {inbound} messages in (peak {peakPerSecond}/s)");
    }
}
