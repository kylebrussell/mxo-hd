using System;
using hds.accounts;
using hds.auth;
using hds.shared;
using hds.world.scripting;


namespace hds{
	
	public static class MainClass{

		public static void Main(string[] args){
			if (Array.IndexOf(args, "--issue-reset-token") >= 0)
			{
				Environment.ExitCode = AccountCommands.IssueResetToken(args);
				return;
			}
			if (Array.IndexOf(args, "--rekey-accounts") >= 0)
			{
				Environment.ExitCode = AccountCommands.RekeyAccounts(Array.IndexOf(args, "--all") >= 0);
				return;
			}
			ServerLifecycle.InstallCrashLogging();
			var customCulture = (System.Globalization.CultureInfo)System.Threading.Thread.CurrentThread.CurrentCulture.Clone();
			customCulture.NumberFormat.NumberDecimalSeparator = ".";
			System.Threading.Thread.CurrentThread.CurrentCulture = customCulture;
			// MXO_ENV=production refuses dev/QA switches (MXO_DEV_COMMANDS, MXO_DEV_ANY_PASSWORD, MXO_*_QA ...).
			if (!DevFlagGuard.AllowStartup())
			{
				Environment.ExitCode = 1;
				return;
			}
            HealthCheck hc = new HealthCheck();
            
			if (hc.doTests()){
				Output.WriteLine("\nHealth checks OK. Proceeding.\n");
				// Create
                Store.auth = new AuthServer();
                Store.margin = new MarginServer();
                Store.world = new WorldServer();
                Store.worldThreads = new WorldThreads();

                Store.config = new ServerConfig("Config.xml");
                Store.config.LoadDbParams();
                Store.config.LoadServerParams();
                
                Store.worldConfig = new WorldConfig("WorldConfig.xml");

                /* Load Game Data */
                MissionNpcCoverage.Prepare(DataLoader.getInstance());
                MissionStreetCoverage.Prepare(DataLoader.getInstance());

                /* Initialize DB Stuff */

                Store.dbManager = new databases.DatabaseManager();

                if (Store.config.dbParams.DbType == "mysql"){
                    Store.dbManager.AuthDbHandler = new databases.MyAuthDBAccess();
                    Store.dbManager.MarginDbHandler = new databases.MyMarginDBAccess();
                    Store.dbManager.WorldDbHandler = new databases.MyWorldDbAccess();
                }                
				
				Store.dbManager.WorldDbHandler.ResetOnlineStatus();
                Store.dbManager.WorldDbHandler.EnsureTransactionalInventory();
                Store.dbManager.WorldDbHandler.EnsureMissionPersistence();
                Store.dbManager.MarginDbHandler.EnsureCharacterCreationStorage();
                Store.dbManager.WorldDbHandler.EnsureVendorBuyback();
                AccountStore.FromConfig().EnsureSchema();

                /* Initialize the scripting server */
                Store.rpcScriptManager = new ScriptManager();
                var scrLoader = new ScriptLoader();
                scrLoader.LoadScripts(); //<<-- This does


                /* External console */
				if(Store.config.serverParams.AdminConsoleEnabled){
					ConsoleSocket adminConsole = new ConsoleSocket();
					adminConsole.startServer();	
				}


                // Now everything should be loaded - START THE ENGINES!!!
                Store.auth.startServer();
                Store.margin.StartServer();
                Store.world.StartServer();

                // Sign-up API (off unless MXO_SIGNUP_HTTP=1; loopback by default)
                AccountCommands.StartSignupIfEnabled();

                // Check if execution keeps going after starting
                Output.WriteLine("Im'running :D");

				// SIGTERM/Ctrl+C/console shutdown: announce, refuse logins, save everyone, stop threads, exit.
				ServerLifecycle.RunUntilShutdown();

			}
			else{
				Output.WriteLine("\nHealth checks not passed. Aborting launch.");
				Output.WriteLine("Please check the errors above or press Enter to close the window.");
				Console.ReadLine();
			}
		}
	}
}
