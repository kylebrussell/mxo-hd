using System;
using System.Collections.Generic;
using System.Globalization;
using System.Threading;
using hds.shared;

namespace hds
{
    /// <summary>
    /// The one way the server stops on purpose: SIGTERM, SIGINT (Ctrl+C), SIGHUP (console window closed) or the
    /// console command <c>shutdown [seconds]</c>. In order: refuse new logins, tell everyone in the world, wait out the
    /// optional grace period, stop the world threads (no autosave, reap or flush can race the final pass), stop
    /// taking world traffic, save every online player's position/RSI and mission checkpoint, mark them offline and flush the logs.
    /// Inventory, cash, XP and crews are already written through when they change, so they need no pass here.
    /// </summary>
    public static class ServerShutdown
    {
        /// <summary>Seconds between the announcement and the save when no value is given (MXO_SHUTDOWN_GRACE_SECONDS).</summary>
        public const string GraceEnvironment = "MXO_SHUTDOWN_GRACE_SECONDS";
        public const int MaxGraceSeconds = 600;

        private static int started;
        private static readonly ManualResetEventSlim completed = new ManualResetEventSlim(false);
        private static readonly ManualResetEventSlim skipGrace = new ManualResetEventSlim(false);

        public static bool InProgress => Volatile.Read(ref started) != 0;
        public static WaitHandle Completed => completed.WaitHandle;
        public static bool IsCompleted => completed.IsSet;
        public static int ExitCode { get; private set; }
        public static ShutdownReport LastReport { get; private set; }

        /// <summary>The configured default grace period, clamped to [0, MaxGraceSeconds]; 0 when unset or invalid.</summary>
        public static int DefaultGraceSeconds => ParseGrace(Environment.GetEnvironmentVariable(GraceEnvironment), 0);

        internal static int ParseGrace(string raw, int fallback)
        {
            if (string.IsNullOrWhiteSpace(raw) ||
                !int.TryParse(raw.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int seconds))
            {
                return fallback;
            }
            return Math.Clamp(seconds, 0, MaxGraceSeconds);
        }

        /// <summary>
        /// Starts the shutdown on its own foreground thread. Returns false when one is already running (a second
        /// Ctrl+C or SIGTERM never starts another pass or cuts the first one short).
        /// </summary>
        public static bool Request(string reason, int graceSeconds)
        {
            if (Interlocked.Exchange(ref started, 1) != 0)
            {
                Output.WriteLine("[SHUTDOWN] Already shutting down; ignoring " + reason);
                return false;
            }

            var thread = new Thread(() =>
            {
                try
                {
                    LastReport = Run(reason, graceSeconds, LiveSteps());
                    ExitCode = LastReport.Failed == 0 ? 0 : 1;
                }
                catch (Exception ex)
                {
                    Output.WriteLine("[SHUTDOWN] Shutdown pass failed: " + ex);
                    ExitCode = 1;
                }
                finally
                {
                    completed.Set();
                }
            })
            {
                IsBackground = false,
                Name = "HdsShutdown"
            };
            thread.Start();
            return true;
        }

        /// <summary>Cuts a running grace period short (a second shutdown request); the save still runs.</summary>
        public static void SkipGrace()
        {
            if (!InProgress || skipGrace.IsSet) return;
            Output.WriteLine("[SHUTDOWN] Grace period skipped; saving now");
            skipGrace.Set();
        }

        /// <summary>Blocks until a requested shutdown has finished, or the timeout elapses.</summary>
        public static bool WaitForCompletion(TimeSpan timeout) => completed.Wait(timeout);

        /// <summary>The ordered steps, injectable so the order and failure isolation are unit-tested without sockets.</summary>
        internal sealed class Steps
        {
            public Action StopLogins = () => { };
            public Action<string> Announce = _ => { };
            public Action<TimeSpan> Wait = _ => { };
            public Action StopNetwork = () => { };
            public Func<bool> StopWorldThreads = () => true;
            public Func<IReadOnlyList<WorldClient>> OnlineClients = () => Array.Empty<WorldClient>();
            public Func<WorldClient, bool> SavePlayer = _ => true;
            public Action MarkAllOffline = () => { };
            public Action FlushLogs = () => { };
        }

        public sealed class ShutdownReport
        {
            public int Online;
            public int Saved;
            public int Skipped;
            public int Failed;
            public bool ThreadsStopped;
            public TimeSpan Elapsed;
        }

        internal static string AnnouncementText(int graceSeconds) =>
            graceSeconds > 0
                ? "The server is shutting down for maintenance in " + graceSeconds + " seconds. Your progress will be saved."
                : "The server is shutting down for maintenance now. Your progress is being saved.";

        internal static ShutdownReport Run(string reason, int graceSeconds, Steps steps)
        {
            var clock = System.Diagnostics.Stopwatch.StartNew();
            var report = new ShutdownReport();
            graceSeconds = Math.Clamp(graceSeconds, 0, MaxGraceSeconds);
            Output.WriteLine("[SHUTDOWN] Graceful shutdown requested (" + reason + "), grace " + graceSeconds + " s");

            Try("refuse new logins", steps.StopLogins);
            Try("announce", () => steps.Announce(AnnouncementText(graceSeconds)));
            if (graceSeconds > 0)
            {
                // One reminder shortly before the end of a long countdown.
                int reminderAt = graceSeconds > 20 ? 10 : 0;
                Try("grace wait", () => steps.Wait(TimeSpan.FromSeconds(graceSeconds - reminderAt)));
                if (reminderAt > 0)
                {
                    Try("announce", () => steps.Announce(AnnouncementText(reminderAt)));
                    Try("grace wait", () => steps.Wait(TimeSpan.FromSeconds(reminderAt)));
                }
            }

            // Threads first: with the socket closed, a flush would fail and mark the client dead, and the visibility
            // thread would then reap it in parallel with the final pass.
            bool stopped = false;
            Try("stop world threads", () => stopped = steps.StopWorldThreads());
            report.ThreadsStopped = stopped;
            if (!stopped) Output.WriteLine("[SHUTDOWN] World threads did not stop in time; saving anyway");
            Try("stop network", steps.StopNetwork);

            IReadOnlyList<WorldClient> clients = Array.Empty<WorldClient>();
            Try("list online players", () => clients = steps.OnlineClients() ?? Array.Empty<WorldClient>());
            report.Online = clients.Count;
            foreach (WorldClient client in clients)
            {
                try
                {
                    if (steps.SavePlayer(client)) report.Saved++;
                    else report.Skipped++;
                }
                catch (Exception ex)
                {
                    report.Failed++;
                    Output.WriteLine("[SHUTDOWN] Save failed for charId " + CharId(client) + ": " + ex.Message);
                }
            }

            Try("mark players offline", steps.MarkAllOffline);
            report.Elapsed = clock.Elapsed;
            Output.WriteLine("[SHUTDOWN] Saved " + report.Saved + " of " + report.Online + " online players (" +
                             report.Skipped + " skipped, " + report.Failed + " failed) in " +
                             (int)report.Elapsed.TotalMilliseconds + " ms; server stopped");
            Try("flush logs", steps.FlushLogs);
            return report;
        }

        private static void Try(string step, Action action)
        {
            try
            {
                action();
            }
            catch (Exception ex)
            {
                Output.WriteLine("[SHUTDOWN] Step '" + step + "' failed: " + ex.Message);
            }
        }

        private static uint CharId(WorldClient client)
        {
            try { return client?.playerData?.getCharID() ?? 0; }
            catch { return 0; }
        }

        internal static Steps LiveSteps() => new Steps
        {
            StopLogins = () => Store.auth?.stopServer(),
            Announce = text =>
            {
                if (WorldServer.Clients == null) return;
                byte[] line = ServerPackets.BuildSystemChatMessage(text, "SYSTEM");
                foreach (WorldClient client in WorldServer.ClientSnapshot())
                {
                    if (client == null || client.IsBot) continue;
                    client.messageQueue.addRpcMessage(line);
                    client.FlushQueue(force: true); // now, not on the next flush tick: the socket may close next
                }
                Thread.Sleep(250); // let a flush already in progress on the flush thread send it too
            },
            Wait = delay => skipGrace.Wait(delay),
            StopNetwork = () =>
            {
                // Only the world socket. MarginServer.StopServer interrupts its client threads, which can then die with an
                // unhandled ThreadInterruptedException inside UnregisterClient and end the process before the save. New
                // margin sessions need an auth ticket, and the auth listener is already closed; the exit closes the rest.
                Store.world?.StopServer();
            },
            StopWorldThreads = () => Store.worldThreads == null || Store.worldThreads.Stop(TimeSpan.FromSeconds(10)),
            OnlineClients = () => WorldServer.Clients == null ? Array.Empty<WorldClient>() : WorldServer.ClientSnapshot(),
            SavePlayer = SaveOnlinePlayer,
            MarkAllOffline = () => Store.dbManager?.WorldDbHandler?.ResetOnlineStatus(),
            FlushLogs = () => Output.FlushLogs(5000)
        };

        /// <summary>Position/RSI through the same final save as quit and disconnect, then the mission checkpoint.</summary>
        internal static bool SaveOnlinePlayer(WorldClient client)
        {
            if (client == null || client.IsBot) return false;
            bool saved = FinalSave.Save(client, "shutdown");
            if (client.playerData != null && client.playerData.getCharID() != 0)
            {
                // Throws on a stale or failed checkpoint; Run counts that player as failed.
                MissionPersistence.Save(client);
            }
            return saved;
        }

        /// <summary>
        /// Best effort for a crash: save whoever is online without waiting on locks forever. Runs on its own thread
        /// and gives up after the timeout, since the failing thread may hold the clients lock.
        /// </summary>
        public static void EmergencySave(TimeSpan timeout)
        {
            if (Interlocked.Exchange(ref started, 1) != 0) return; // a graceful pass is already saving
            var done = new ManualResetEventSlim(false);
            var thread = new Thread(() =>
            {
                try
                {
                    int saved = 0;
                    foreach (WorldClient client in WorldServer.ClientSnapshot())
                    {
                        try { if (SaveOnlinePlayer(client)) saved++; }
                        catch (Exception ex) { Output.WriteLine("[FATAL] Emergency save failed for charId " + CharId(client) + ": " + ex.Message); }
                    }
                    Output.WriteLine("[FATAL] Emergency save wrote " + saved + " players");
                }
                catch (Exception ex)
                {
                    Output.WriteLine("[FATAL] Emergency save failed: " + ex.Message);
                }
                finally
                {
                    done.Set();
                }
            })
            {
                IsBackground = true,
                Name = "HdsEmergencySave"
            };
            thread.Start();
            if (!done.Wait(timeout)) Output.WriteLine("[FATAL] Emergency save timed out after " + (int)timeout.TotalSeconds + " s");
        }
    }
}
