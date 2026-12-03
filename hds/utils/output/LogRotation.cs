using System;
using System.Globalization;

namespace hds
{
    /// <summary>
    /// Settings for Output.RotateIfFull. MXO_LOG_MAX_MB (per file; 0 = never rotate) defaults to 100 with MXO_ENV=production
    /// and to 0 otherwise, so development and the headless harness keep one growing file as before. MXO_LOG_KEEP old
    /// files are kept (default 5).
    /// </summary>
    internal static class LogRotation
    {
        public const string MaxMbEnvironment = "MXO_LOG_MAX_MB";
        public const string KeepEnvironment = "MXO_LOG_KEEP";
        public const int ProductionDefaultMb = 100;
        public const int DefaultKeep = 5;

        public static readonly long MaxBytes = ParseMaxBytes(Environment.GetEnvironmentVariable(MaxMbEnvironment),
            hds.shared.DeploymentEnvironment.IsProduction);
        public static readonly int Keep = ParseKeep(Environment.GetEnvironmentVariable(KeepEnvironment));

        internal static long ParseMaxBytes(string raw, bool production)
        {
            int fallback = production ? ProductionDefaultMb : 0;
            int mb = !string.IsNullOrWhiteSpace(raw) &&
                     int.TryParse(raw.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsed) && parsed >= 0
                ? parsed
                : fallback;
            return Math.Min(mb, 100_000) * 1024L * 1024L;
        }

        internal static int ParseKeep(string raw) =>
            !string.IsNullOrWhiteSpace(raw) &&
            int.TryParse(raw.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int keep) && keep >= 1
                ? Math.Min(keep, 100)
                : DefaultKeep;
    }
}
