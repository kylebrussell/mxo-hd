using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;

namespace hds.shared
{
    /// <summary>
    /// With MXO_ENV=production (<see cref="DeploymentEnvironment"/>) the server refuses to start while any dev or QA
    /// switch is set: MXO_DEV_COMMANDS, MXO_DEV_ANY_PASSWORD (any MXO_DEV_*), packet-drop tests (MXO_DROP_*), the
    /// tutorial warp, and every MXO_* variable with a QA, FIXTURE or PROBE word in its name. Off ("", "0", "false")
    /// doesn't count. Outside production nothing is checked. docs/HOSTING.md, "GM accounts and chat commands".
    /// </summary>
    public static class DevFlagGuard
    {
        private static readonly string[] Named = { "MXO_TUTORIAL_WARP", "MXO_DUAL_SMG_CONE_POSITION" };
        private static readonly string[] Prefixes = { "MXO_DEV_", "MXO_DROP_" };
        private static readonly string[] Words = { "QA", "FIXTURE", "FIXTURES", "PROBE" };

        public static bool IsDevFlag(string name)
        {
            if (string.IsNullOrEmpty(name)) return false;
            string upper = name.ToUpperInvariant();
            if (!upper.StartsWith("MXO_", StringComparison.Ordinal)) return false;
            if (Named.Contains(upper) || Prefixes.Any(p => upper.StartsWith(p, StringComparison.Ordinal))) return true;
            return upper.Split('_').Any(word => Words.Contains(word));
        }

        public static bool IsOn(string value)
        {
            string v = (value ?? "").Trim();
            return v.Length > 0 && v != "0" && !string.Equals(v, "false", StringComparison.OrdinalIgnoreCase) &&
                   !string.Equals(v, "off", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>The dev/QA variables that are on, sorted; empty when production may start.</summary>
        public static IReadOnlyList<string> Violations(IDictionary environment)
        {
            var found = new List<string>();
            if (environment == null) return found;
            foreach (DictionaryEntry entry in environment)
            {
                string name = entry.Key as string;
                if (IsDevFlag(name) && IsOn(entry.Value as string)) found.Add(name);
            }
            found.Sort(StringComparer.Ordinal);
            return found;
        }

        /// <summary>Null when the server may start; otherwise why it may not.</summary>
        public static string Refusal(bool production, IDictionary environment)
        {
            if (!production) return null;
            IReadOnlyList<string> on = Violations(environment);
            return on.Count == 0 ? null
                : "MXO_ENV=production refuses dev/QA settings: " + string.Join(", ", on) + ". Unset them (or set them to 0) and start again.";
        }

        /// <summary>Startup check (Main): prints the refusal and returns false when production has dev flags.</summary>
        public static bool AllowStartup()
        {
            string refusal = Refusal(DeploymentEnvironment.IsProduction, Environment.GetEnvironmentVariables());
            if (refusal == null) return true;
            Output.WriteLine(refusal);
            return false;
        }
    }
}
