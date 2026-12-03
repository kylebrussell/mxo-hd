using System;
using System.IO;
using System.Xml;

namespace hds{
	
    public class XmlParser{
	
		public static void loadDBParams(string fileName, out DbParams _params){

            _params = new DbParams();

            var xDoc = new XmlDocument();
            fileName = ResolveConfigFile(fileName);
            xDoc.Load(fileName);

            XmlElement values = FirstSection(xDoc, "DBConfig");
            if (values != null)
            {
                _params.Host = RequiredText(values, "serverHost");
                _params.Port = int.Parse(RequiredText(values, "serverPort"));
                _params.DatabaseName = DatabaseNameOverride(RequiredText(values, "databaseName"));
                _params.Username = RequiredText(values, "databaseUser");
                _params.Password = RequiredText(values, "databasePassword");
                _params.Motd = OptionalText(values, "motd", "");
                _params.DbType = OptionalText(values, "dbType", "mysql").ToLower();
                ApplyDbEnvironment(_params);
                return;
            }

            values = FirstSection(xDoc, "Database");
            if (values == null)
            {
                throw new InvalidOperationException("Config is missing a DBConfig or Database section.");
            }

            _params.Host = RequiredText(values, "Host");
            _params.Port = int.Parse(RequiredText(values, "Port"));
            _params.DatabaseName = DatabaseNameOverride(RequiredText(values, "Database"));
            _params.Username = RequiredText(values, "Username");
            _params.Password = RequiredText(values, "Password");
            _params.Motd = OptionalText(values, "Motd", "");
            _params.DbType = OptionalText(values, "DbType", "mysql").ToLower();
            ApplyDbEnvironment(_params);
		}

		/// <summary>
		/// Environment overrides for a deployment that keeps secrets out of Config.xml: MXO_DB_HOST, MXO_DB_PORT,
		/// MXO_DB_USER, and MXO_DB_PASSWORD or MXO_DB_PASSWORD_FILE (a Docker/systemd secret file; its first line wins
		/// over MXO_DB_PASSWORD). Unset keeps the Config.xml values, so development is unchanged.
		/// </summary>
		internal static void ApplyDbEnvironment(DbParams db, Func<string, string> env = null)
		{
			env ??= Environment.GetEnvironmentVariable;
			string host = env("MXO_DB_HOST");
			if (!string.IsNullOrWhiteSpace(host)) db.Host = host.Trim();
			string port = env("MXO_DB_PORT");
			if (!string.IsNullOrWhiteSpace(port)) db.Port = int.Parse(port.Trim(), System.Globalization.CultureInfo.InvariantCulture);
			string user = env("MXO_DB_USER");
			if (!string.IsNullOrWhiteSpace(user)) db.Username = user.Trim();
			string passwordFile = env("MXO_DB_PASSWORD_FILE");
			string password = env("MXO_DB_PASSWORD");
			if (!string.IsNullOrWhiteSpace(passwordFile))
			{
				using var reader = new StreamReader(passwordFile.Trim());
				db.Password = (reader.ReadLine() ?? "").TrimEnd();
			}
			else if (!string.IsNullOrEmpty(password))
			{
				db.Password = password;
			}
		}
	
		/// <summary>MXO_DB_NAME replaces the configured database name, so side-by-side servers can each have their own.</summary>
		public static string DatabaseNameOverride(string configured)
		{
			string name = Environment.GetEnvironmentVariable("MXO_DB_NAME");
			return string.IsNullOrWhiteSpace(name) ? configured : name.Trim();
		}

		public static void loadServerParams(string fileName, out ServerParams _params){
            _params = new ServerParams();
            
            var xDoc = new XmlDocument();
            fileName = ResolveConfigFile(fileName);
            xDoc.Load(fileName);
			XmlElement values = FirstSection(xDoc, "ServerConfig");
            if (values != null)
            {
                _params.AdminConsoleEnabled = IsEnabled(OptionalText(values, "adminConsoleEnabled", "off"));
                _params.ServerType = OptionalText(values, "ServerType", "cr2").ToLower();
                return;
            }

            values = FirstSection(xDoc, "Server");
            _params.AdminConsoleEnabled = values != null &&
                IsEnabled(OptionalText(values, "AdminConsoleEnabled", "false"));
            _params.ServerType = values != null
                ? OptionalText(values, "ServerType", "cr2").ToLower()
                : "cr2";
		}

        private static XmlElement FirstSection(XmlDocument document, string sectionName)
        {
            XmlNodeList nodes = document.GetElementsByTagName(sectionName);
            if (nodes.Count == 0)
            {
                return null;
            }

            return nodes[0] as XmlElement;
        }

        private static string RequiredText(XmlElement parent, string tagName)
        {
            XmlNodeList nodes = parent.GetElementsByTagName(tagName);
            if (nodes.Count == 0)
            {
                throw new InvalidOperationException("Config section " + parent.Name + " is missing " + tagName + ".");
            }

            return nodes[0].InnerText;
        }

        private static string OptionalText(XmlElement parent, string tagName, string defaultValue)
        {
            XmlNodeList nodes = parent.GetElementsByTagName(tagName);
            if (nodes.Count == 0)
            {
                return defaultValue;
            }

            return nodes[0].InnerText;
        }

        private static bool IsEnabled(string value)
        {
            string normalized = value.Trim().ToLower();
            return normalized == "on" || normalized == "true" || normalized == "1" || normalized == "yes";
        }

        private static string ResolveConfigFile(string fileName)
        {
            if (File.Exists(fileName))
            {
                return fileName;
            }

            if (fileName.Equals("Config.xml", StringComparison.OrdinalIgnoreCase) &&
                File.Exists("Config.xml.dist"))
            {
                return "Config.xml.dist";
            }

            string outputPath = Path.Combine(AppContext.BaseDirectory, fileName);
            if (File.Exists(outputPath))
            {
                return outputPath;
            }

            if (fileName.Equals("Config.xml", StringComparison.OrdinalIgnoreCase))
            {
                string outputDistPath = Path.Combine(AppContext.BaseDirectory, "Config.xml.dist");
                if (File.Exists(outputDistPath))
                {
                    return outputDistPath;
                }
            }

            return fileName;
        }

	}
}
