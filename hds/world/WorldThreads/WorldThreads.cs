using System;
using System.Threading;

namespace hds
{
    public partial class WorldThreads
    {
        public Thread moverThread;
        public Thread timersThread;
        public Thread viewVisibleThread;
        public Thread flushThread;

        // Set once by Stop(); the loops finish their current pass and return instead of running forever.
        private readonly ManualResetEventSlim stopSignal = new ManualResetEventSlim(false);
        public bool StopRequested => stopSignal.IsSet;

        public WorldThreads()
        {
            // Init Threads
            //moverThread = new Thread(MoverThreadProcess);
            timersThread = new Thread(TimersThreadProcess) { Name = "HdsWorldTimers" };
            viewVisibleThread = new Thread(ViewVisibleThread) { Name = "HdsWorldViews" };
            flushThread = new Thread(FlushThreadProcess) { Name = "HdsWorldFlush" };

            // Start Threads
            //moverThread.Start();
            timersThread.Start();
            viewVisibleThread.Start();
            flushThread.Start();
        }

        /// <summary>Sleeps for the loop interval, waking at once when Stop() is called.</summary>
        private void SleepUnlessStopping(int milliseconds)
        {
            stopSignal.Wait(milliseconds);
        }

        /// <summary>
        /// Stops the timer (autosave), visibility (reap) and flush loops and waits for them, so a shutdown's final save
        /// cannot race an autosave or a reap. Returns false if one is still running after the timeout.
        /// </summary>
        public bool Stop(TimeSpan timeout)
        {
            stopSignal.Set();
            DateTime deadline = DateTime.UtcNow + timeout;
            bool all = true;
            foreach (Thread thread in new[] { timersThread, viewVisibleThread, flushThread })
            {
                if (thread == null || thread == Thread.CurrentThread) continue;
                TimeSpan left = deadline - DateTime.UtcNow;
                if (left < TimeSpan.Zero) left = TimeSpan.Zero;
                if (!thread.Join(left)) all = false;
            }
            return all;
        }
    }
}
