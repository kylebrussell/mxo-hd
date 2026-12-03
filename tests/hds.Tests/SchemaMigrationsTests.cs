using System;
using System.Collections.Generic;
using System.Linq;
using hds.databases;
using Xunit;

namespace hds.Tests;

public class SchemaMigrationsTests
{
    private sealed class FakeStore : SchemaMigrations.IStore
    {
        public readonly List<string> Calls = new();
        public readonly HashSet<int> Versions = new();
        public int FailOn = -1;

        public void Lock() => Calls.Add("lock");
        public void Unlock() => Calls.Add("unlock");
        public void EnsureVersionTable() => Calls.Add("table");
        public ISet<int> AppliedVersions() { Calls.Add("read"); return new HashSet<int>(Versions); }
        public void Apply(SchemaMigration migration)
        {
            Calls.Add("apply:" + migration.Version);
            if (migration.Version == FailOn) throw new InvalidOperationException("boom");
        }
        public void Record(SchemaMigration migration, long elapsedMs) { Calls.Add("record:" + migration.Version); Versions.Add(migration.Version); }
    }

    private static readonly SchemaMigration[] Three =
    {
        new(1, "one", _ => { }), new(3, "three", _ => { }), new(2, "two", _ => { }),
    };

    [Fact]
    public void FreshDatabaseRunsBaselineThenEveryMigrationInOrderUnderTheLock()
    {
        var store = new FakeStore();
        var report = SchemaMigrations.Run(store, () => store.Calls.Add("baseline"), production: true, Three);
        Assert.Equal(new[] { "lock", "table", "read", "baseline", "apply:1", "record:1", "apply:2", "record:2", "apply:3", "record:3", "unlock" }, store.Calls);
        Assert.Equal(0, report.VersionBefore);
        Assert.Equal(3, report.VersionAfter);
        Assert.Equal(new[] { 1, 2, 3 }, report.Applied);
    }

    [Fact]
    public void UpToDateDatabaseOnlyRunsTheIdempotentBaseline()
    {
        var store = new FakeStore();
        store.Versions.UnionWith(new[] { 1, 2, 3 });
        var report = SchemaMigrations.Run(store, () => store.Calls.Add("baseline"), production: true, Three);
        Assert.Equal(new[] { "lock", "table", "read", "baseline", "unlock" }, store.Calls);
        Assert.Empty(report.Applied);
        Assert.Equal(3, report.VersionAfter);
    }

    [Fact]
    public void PartlyUpgradedDatabaseRunsOnlyTheMissingOnes()
    {
        var store = new FakeStore();
        store.Versions.Add(1);
        var report = SchemaMigrations.Run(store, () => { }, production: false, Three);
        Assert.Equal(new[] { 2, 3 }, report.Applied);
    }

    [Fact]
    public void AFailedMigrationIsNotRecordedAndTheLockIsReleased()
    {
        var store = new FakeStore { FailOn = 2 };
        Assert.Throws<InvalidOperationException>(() => SchemaMigrations.Run(store, () => { }, production: true, Three));
        Assert.Equal(new[] { 1 }, store.Versions.ToArray());
        Assert.Equal("unlock", store.Calls.Last());
        Assert.DoesNotContain("apply:3", store.Calls);
    }

    [Fact]
    public void NewerDatabaseIsRefusedInProductionAndWarnedInDevelopment()
    {
        var store = new FakeStore();
        store.Versions.UnionWith(new[] { 1, 2, 3, 4 });
        var refused = Assert.Throws<InvalidOperationException>(() => SchemaMigrations.Run(store, () => store.Calls.Add("baseline"), production: true, Three));
        Assert.Contains("version 4", refused.Message);
        Assert.DoesNotContain("baseline", store.Calls);
        Assert.Equal("unlock", store.Calls.Last());

        var dev = new FakeStore();
        dev.Versions.UnionWith(new[] { 1, 2, 3, 4 });
        var report = SchemaMigrations.Run(dev, () => { }, production: false, Three);
        Assert.True(report.DatabaseNewerThanServer);
        Assert.Empty(report.Applied);
    }

    [Fact]
    public void ShippedMigrationsAreNumberedOneUpWithoutGaps()
    {
        int[] versions = SchemaMigrations.Numbered.Select(m => m.Version).ToArray();
        Assert.Equal(Enumerable.Range(1, versions.Length), versions);
        Assert.All(SchemaMigrations.Numbered, m => Assert.False(string.IsNullOrWhiteSpace(m.Name)));
        Assert.Equal(versions.Length, SchemaMigrations.LatestVersion);
    }

    /// <summary>Tables the startup baseline (Ensure*) creates: they exist from the first start already.</summary>
    private static readonly string[] BaselineTables =
        { "char_missions", "char_active_missions", "vendor_last_sale", "moderation_log" };

    [Fact]
    public void EveryTableTheServerCreatesOnFirstUseIsAlsoCreatedByMigrationThree()
    {
        string hds = System.IO.Path.GetFullPath(System.IO.Path.Combine(Repo(), "hds"));
        var created = new SortedSet<string>();
        var pattern = new System.Text.RegularExpressions.Regex(@"CREATE TABLE IF NOT EXISTS\s+`?(\w+)");
        foreach (string file in System.IO.Directory.EnumerateFiles(hds, "*.cs", System.IO.SearchOption.AllDirectories))
        {
            if (file.Contains(System.IO.Path.DirectorySeparatorChar + "bin" + System.IO.Path.DirectorySeparatorChar) ||
                file.Contains(System.IO.Path.DirectorySeparatorChar + "obj" + System.IO.Path.DirectorySeparatorChar)) continue;
            foreach (System.Text.RegularExpressions.Match m in pattern.Matches(System.IO.File.ReadAllText(file)))
                created.Add(m.Groups[1].Value);
        }
        var migrated = new HashSet<string>(FirstUseTables.All.Select(s => pattern.Match(s).Groups[1].Value));
        Assert.Contains("world_luggables", created); // the scan found the feature code
        Assert.All(created, table => Assert.True(migrated.Contains(table) || BaselineTables.Contains(table),
            table + " is created on first use but by no migration: add its statement to FirstUseTables (migration 3 or a new one)"));
        Assert.Equal(8, migrated.Count);
    }

    [Fact]
    public void MigrationThreeRunsEveryFirstUseStatement()
    {
        SchemaMigration three = SchemaMigrations.Numbered.Single(m => m.Version == 3);
        Assert.Contains("first use", three.Name);
        Assert.All(FirstUseTables.All, sql => Assert.StartsWith("CREATE TABLE IF NOT EXISTS ", sql));
    }

    private static string Repo([System.Runtime.CompilerServices.CallerFilePath] string here = "") =>
        System.IO.Path.GetFullPath(System.IO.Path.Combine(System.IO.Path.GetDirectoryName(here)!, "..", ".."));
}
