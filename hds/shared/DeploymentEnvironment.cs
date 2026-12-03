using System;

namespace hds.shared
{
    /// <summary>
    /// Which kind of deployment this process is. Production hardening is opt-in: it applies only when
    /// <c>MXO_ENV=production</c> (or <c>prod</c>) is set, so local dev, headless QA, NativeQa and the web e2e flows keep
    /// working with nothing extra to configure. Production guards (fixture RSA keys, dev flags, seed accounts) read this
    /// one switch; see docs/HOSTING.md.
    /// </summary>
    public static class DeploymentEnvironment
    {
        public const string Variable = "MXO_ENV";

        public static bool IsProduction => IsProductionValue(Environment.GetEnvironmentVariable(Variable));

        public static bool IsProductionValue(string value)
        {
            if (string.IsNullOrWhiteSpace(value)) return false;
            string trimmed = value.Trim();
            return string.Equals(trimmed, "production", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(trimmed, "prod", StringComparison.OrdinalIgnoreCase);
        }
    }
}
