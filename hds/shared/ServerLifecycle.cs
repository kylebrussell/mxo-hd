using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using hds.shared;

namespace hds
{
    /// <summary>
    /// What keeps the server process alive and how it ends: crash logging, the stop signals, and the operator console
    /// on standard input. Every stop path goes through ServerShutdown so players are saved the same way.
    /// </summary>
    public static class ServerLifecycle
    {
        // Registrations must stay referenced or the runtime unregisters them.
        private static readonly List<PosixSignalRegistration> signalRegistrations = new List<PosixSignalRegistration>();

        public const string ConsoleHelp =
            "Console commands: shutdown [seconds] (save everyone and stop; a second shutdown or Ctrl+C skips the wait), " +
            "online (players in the world), help";

        /// <summary>Logs any exception that would end the process, saves who it can and flushes the log first.</summary>
        public static void InstallCrashLogging()
        {
            AppDomain.CurrentDomain.UnhandledException += (sender, e) =>
            {
                Output.WriteLine("[FATAL] Unhandled exception (terminating=" + e.IsTerminating + "): " + e.ExceptionObject);
                if (e.IsTerminating && Store.world != null && Store.dbManager != null)
                {
                    ServerShutdown.EmergencySave(TimeSpan.FromSeconds(10));
                }
                Output.FlushLogs(3000);
            };
            TaskScheduler.UnobservedTaskException += (sender, e) =>
            {
                Output.WriteLine("[ERROR] Unobserved task exception: " + e.Exception);
                e.SetObserved();
            };
        }

        /// <summary>
        /// After startup: listen for SIGINT (Ctrl+C), SIGTERM (docker stop, systemd), SIGHUP (console window closed)
        /// and SIGQUIT, read operator commands from standard input, then block until a shutdown has finished and exit
        /// with its code (0 when every online player was saved).
        /// </summary>
        public static void RunUntilShutdown()
        {
            foreach (PosixSignal signal in new[] { PosixSignal.SIGINT, PosixSignal.SIGTERM, PosixSignal.SIGHUP, PosixSignal.SIGQUIT })
            {
                try
                {
                    signalRegistrations.Add(PosixSignalRegistration.Create(signal, OnStopSignal));
                }
                catch (Exception ex) when (ex is PlatformNotSupportedException || ex is IOException)
                {
                    Output.WriteLine("[SHUTDOWN] Can't listen for " + signal + ": " + ex.Message);
                }
            }

            new Thread(ReadConsole) { IsBackground = true, Name = "HdsConsoleInput" }.Start();

            ServerShutdown.Completed.WaitOne();
            Output.FlushLogs(5000);
            Environment.Exit(ServerShutdown.ExitCode);
        }

        private static void OnStopSignal(PosixSignalContext context)
        {
            context.Cancel = true; // the shutdown below ends the process once everyone is saved
            RequestOrSkipGrace("signal " + context.Signal, ServerShutdown.DefaultGraceSeconds);
            // Windows ends the process as soon as a close/logoff/shutdown handler returns: hold it until the save is done.
            ServerShutdown.WaitForCompletion(TimeSpan.FromSeconds(ServerShutdown.MaxGraceSeconds + 60));
        }

        private static void RequestOrSkipGrace(string reason, int graceSeconds)
        {
            if (!ServerShutdown.Request(reason, graceSeconds))
            {
                ServerShutdown.SkipGrace();
            }
        }

        private static void ReadConsole()
        {
            while (true)
            {
                string line;
                try
                {
                    line = Console.In.ReadLine();
                }
                catch (Exception)
                {
                    return;
                }
                if (line == null)
                {
                    return; // no console (a service, or input closed): signals still stop the server
                }

                try
                {
                    string reply = RunConsoleCommand(line, RequestOrSkipGrace, OnlineCount);
                    if (reply != null) Output.WriteLine(reply);
                }
                catch (Exception ex)
                {
                    Output.WriteLine("[Console] Command failed: " + ex.Message);
                }
            }
        }

        private static int OnlineCount()
        {
            int count = 0;
            foreach (WorldClient client in WorldServer.ClientSnapshot())
            {
                if (client != null && !client.IsBot && client.playerData != null && client.playerData.getOnWorld()) count++;
            }
            return count;
        }

        /// <summary>One line of operator input. Returns the reply to print, or null for a blank line.</summary>
        internal static string RunConsoleCommand(string line, Action<string, int> requestShutdown, Func<int> onlineCount)
        {
            string[] words = (line ?? "").Trim().Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
            if (words.Length == 0) return null;
            switch (words[0].ToLowerInvariant())
            {
                case "shutdown":
                case "stop":
                case "quit":
                case "exit":
                    int grace = ServerShutdown.DefaultGraceSeconds;
                    if (words.Length > 1)
                    {
                        if (!int.TryParse(words[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out grace) || grace < 0)
                        {
                            return "Usage: shutdown [seconds]";
                        }
                        grace = Math.Min(grace, ServerShutdown.MaxGraceSeconds);
                    }
                    requestShutdown("console", grace);
                    return "[Console] Shutting down" + (grace > 0 ? " in " + grace + " s" : "") + "; saving every online player";
                case "online":
                case "players":
                    return "[Console] " + onlineCount() + " players in the world";
                case "help":
                case "?":
                    return ConsoleHelp + " " + ModerationCommands.ConsoleHelp;
                default:
                    // kick, ban, unban, mute, unmute, announce, maintenance (docs/GM-COMMANDS.md "Moderation")
                    string moderation = ModerationCommands.RunConsole(words);
                    if (moderation != null) return "[Console] " + moderation;
                    return "[Console] Unknown command '" + words[0] + "'. " + ConsoleHelp;
            }
        }
    }
}
