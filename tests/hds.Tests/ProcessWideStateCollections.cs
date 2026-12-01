namespace hds.Tests;

// xUnit runs every collection that is not marked DisableParallelization at the same time as every other such
// collection (each class without a [Collection] is a collection of its own); the marked ones run afterwards, one at
// a time. Before these definitions existed, tests that replace process-wide server state ran beside unrelated tests,
// which then intermittently lost their players from WorldServer.Clients (InvalidTarget instead of the expected
// refusal, no datagram for a broadcast, "recipient does not exist"), enumerated a dictionary another thread was
// changing, or had their pending DelayedActions/TimedEffects work run or expired early by another test's RunDue.
//
// Rule: a test class that replaces, clears or adds to WorldServer.Clients, WorldServer.mobs, Store.world,
// Store.worldConfig, Store.config, Store.margin or Store.dbManager, swaps the ClientGeometry source, or calls a
// shared RunDue (DelayedActions, TimedEffects, MobLifecycle...) belongs to a DisableParallelization collection:
// WorldState unless it already has a more specific one.

/// <summary>Test classes that change process-wide world state (see the rule above); nothing else runs meanwhile.</summary>
[CollectionDefinition("WorldState", DisableParallelization = true)]
public sealed class WorldStateCollection { }

/// <summary>Chat tests that swap the whole WorldServer.Clients registry; nothing else runs meanwhile.</summary>
[CollectionDefinition("ChatAddress", DisableParallelization = true)]
public sealed class ChatAddressCollection { }

/// <summary>ClientGeometry tests swap the process-wide geometry source; nothing else runs meanwhile.</summary>
[CollectionDefinition("ClientGeometry", DisableParallelization = true)]
public sealed class ClientGeometryCollection { }
