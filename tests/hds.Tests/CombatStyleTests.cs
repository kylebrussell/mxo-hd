using System.Runtime.CompilerServices;
using hds;
using hds.shared;

namespace hds.Tests;

[Collection("DelayedActions")]
public class CombatStyleTests
{
    private static WorldClient Client()
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.playerData = new ClientData();
        client.playerData.setDistrictId(1);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.Level.setValue((byte)50);
        client.playerInstance.Health.setValue((ushort)100);
        client.playerInstance.MaxHealth.setValue((ushort)500);
        client.playerInstance.InnerStrengthMax.setValue((ushort)500);
        client.playerInstance.InnerStrengthAvailable.setValue((ushort)100);
        client.messageQueue = new MessageQueue();
        typeof(WorldClient).GetField("lastFlushTick", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
            .SetValue(client, long.MaxValue);
        return client;
    }

    private const ushort MeleeTactics = 522, MeleeDamage = 159, MeleeDefense = 1009, ViralTactics = 342, Healing = 174;

    [Fact]
    public void OnlyTheActiveStyleContributesItsWhileEnabledModifiers()
    {
        var client = Client();
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50), (CombatStyles.KungFu, 50), (CombatStyles.Karate, 50) });
        // Self Defense (granted by Awakened) is the default style
        Assert.Equal(CombatStyles.SelfDefense, CombatStyles.Active(client));
        int selfDefenseDamage = AbilityPassives.Total(client, MeleeDamage);
        Assert.True(selfDefenseDamage >= 4);

        CombatStyles.Select(client, CombatStyles.KungFu);
        Assert.Equal(CombatStyles.KungFu, CombatStyles.Active(client));
        Assert.Equal(10 + 64, AbilityPassives.Total(client, MeleeTactics)); // MeleeAcc 10 + trunc(50 x binary32 1.3 = 64.99999)
        Assert.Equal(4 + 23, AbilityPassives.Total(client, MeleeDamage));   // MeleeDam 4 + trunc(50 x .47)
        Assert.Equal(2 + 47, AbilityPassives.Total(client, MeleeDefense));  // MeleeDef 2 + trunc(50 x .96f = 47.99999)

        CombatStyles.Select(client, CombatStyles.Karate);
        Assert.Equal(0 + 64, AbilityPassives.Total(client, MeleeTactics));
        Assert.Equal(4 + 25, AbilityPassives.Total(client, MeleeDamage));
        Assert.Equal(-2 + 47, AbilityPassives.Total(client, MeleeDefense));
    }

    [Fact]
    public void AnUnloadedStyleFallsBackToSelfDefense()
    {
        var client = Client();
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50), (CombatStyles.KungFu, 50) });
        CombatStyles.Select(client, CombatStyles.KungFu);
        int kungFu = AbilityPassives.Total(client, MeleeTactics);
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50) });
        Assert.Equal(CombatStyles.SelfDefense, CombatStyles.Active(client));
        Assert.NotEqual(kungFu, AbilityPassives.Total(client, MeleeTactics));
        CombatStyles.Select(client, CombatStyles.SelfDefense);
        Assert.Equal(CombatStyles.SelfDefense, CombatStyles.Active(client));
    }

    [Theory]
    [InlineData(CombatStyles.HackerStyle, CombatStyles.SelfDefense)]
    [InlineData(0x80000006u, 0x80000006u)]
    public void UnloadingSelectedStyleDoesNotReactivateItOnReloadOrChangeABagSelection(uint selection, uint expected)
    {
        var client = Client();
        var both = new (ushort, ushort)[] { (2, 50), (CombatStyles.HackerStyle, 50) };
        AbilityPassives.SetLoaded(client, both);
        CombatStyles.Select(client, CombatStyles.HackerStyle);
        client.playerData.combatSelection = selection;
        client.playerInstance.CurCombatExclusiveAbility.setValue(selection);

        CombatStyles.ReconcileArchiveSelection(client, new HashSet<ushort> { 2, CombatStyles.SelfDefense });
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50) });
        AbilityPassives.SetLoaded(client, both);

        Assert.Equal(CombatStyles.SelfDefense, CombatStyles.Active(client));
        Assert.Equal(expected, client.playerData.combatSelection);
        Assert.Equal(expected, BitConverter.ToUInt32(client.playerInstance.CurCombatExclusiveAbility.getValue()));
        Assert.Equal(0, AbilityPassives.Total(client, Healing));
    }

    [Theory]
    [InlineData(CombatStyles.Aikido)]
    [InlineData(CombatStyles.Karate)]
    [InlineData(CombatStyles.KungFu)]
    [InlineData(CombatStyles.HackerStyle)]
    [InlineData(CombatStyles.CoderStyle)]
    [InlineData(CombatStyles.SpyStyle)]
    [InlineData(CombatStyles.SelfDefense)]
    public void EveryMissingStyleIsASelectableStyleWithStoredModifiers(ushort style)
    {
        Assert.True(CombatStyles.IsStyle(style));
        Assert.True(CombatSelection.IsStyle(style));
        Assert.NotEmpty(CombatStyles.Modifiers(style));
        Assert.All(CombatStyles.Modifiers(style), m => Assert.Equal(2, m.Number("ValueFunction")));
    }

    [Fact]
    public void StarterRanksRefreshTheAwakenedGrantAndFeedEachSelectedStyleConsumer()
    {
        var client = Client();
        client.playerInstance.Level.setValue((byte)12);
        int baselineAwareness = Stealth.AwarenessOf(client);
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[]
        {
            (2, 8), (CombatStyles.HackerStyle, 12), (CombatStyles.CoderStyle, 12)
        });
        Assert.Equal(8, AbilityPassives.Level(client, CombatStyles.SelfDefense));
        Assert.Equal(baselineAwareness + 2, Stealth.AwarenessOf(client));

        AbilityPassives.SetLoaded(client, new (ushort, ushort)[]
        {
            (2, 12), (CombatStyles.HackerStyle, 12), (CombatStyles.CoderStyle, 12)
        });
        Assert.Equal(12, AbilityPassives.Level(client, CombatStyles.SelfDefense));
        Assert.Equal(baselineAwareness + 3, Stealth.AwarenessOf(client));
        Assert.Equal(12, AbilityStats.Attack(client, false));
        Assert.Equal(12, AbilityStats.Attack(client, true));
        Assert.Equal(127, AbilityStats.ScaleTypedAbilityDamage(client, 0, 117));
        Assert.Equal(121, AbilityStats.ScaleTypedAbilityDamage(client, 1, 117));
        Assert.Equal(16, WithdrawalInput.Attack(client, null!, true));
        AssertDefenses();

        CombatStyles.Select(client, CombatStyles.HackerStyle);
        Assert.Equal(0, AbilityStats.Attack(client, false));
        Assert.Equal(21, AbilityStats.ViralAccuracy(client));
        Assert.Equal(127, AbilityStats.ScaleTypedAbilityDamage(client, 2, 117));
        Assert.Equal(127, AbilityHealing.ApplyInfluence(117, AbilityStats.Influence(client, 174)));
        Assert.Equal(15, WithdrawalInput.Attack(client, null!, true));
        AssertDefenses();

        CombatStyles.Select(client, CombatStyles.CoderStyle);
        Assert.Equal(15, AbilityStats.Attack(client, false));
        Assert.Equal(15, AbilityStats.ViralAccuracy(client));
        Assert.Equal(127, AbilityStats.ScaleTypedAbilityDamage(client, 0, 117));
        Assert.Equal(127, AbilityStats.ScaleTypedAbilityDamage(client, 2, 117));
        Assert.Equal(17, WithdrawalInput.Attack(client, null!, true));
        Assert.Equal(0, AbilityStats.Influence(client, 174));
        AssertDefenses();

        void AssertDefenses()
        {
            Assert.Equal(11, AbilityStats.Defense(client, false));
            Assert.Equal(11, AbilityStats.Defense(client, true));
            Assert.Equal(11, AbilityStats.Player(client, AbilityStats.SpecialDefenseStat(2)));
            Assert.Equal(11, AbilityStats.Player(client, AbilityStats.SpecialDefenseStat(4)));
        }
    }

    [Fact]
    public void HackerAndCoderStylesBoostViralAndHealing()
    {
        var client = Client();
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50), (CombatStyles.HackerStyle, 50), (CombatStyles.CoderStyle, 50) });
        CombatStyles.Select(client, CombatStyles.HackerStyle);
        Assert.Equal(6 + 64, AbilityPassives.Total(client, ViralTactics)); // ViralAcc 6 + trunc(50 x 1.3f)
        Assert.Equal(4 + 23, AbilityPassives.Total(client, Healing)); // HealDam
        CombatStyles.Select(client, CombatStyles.CoderStyle);
        Assert.Equal(0 + 64, AbilityPassives.Total(client, ViralTactics));
        Assert.Equal(0 + 64, AbilityPassives.Total(client, MeleeTactics));
        Assert.Equal(0, AbilityPassives.Total(client, Healing));
    }

    [Fact]
    public void CoderStyleSuppliesTypedCombatInputsAndCleansUpOnSelectionChange()
    {
        var client = Client();
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50), (CombatStyles.CoderStyle, 50) });
        int previousMelee = AbilityStats.Attack(client, false);
        int previousViral = AbilityStats.ViralAccuracy(client);
        int previousWithdrawal = WithdrawalInput.Attack(client, null!, true);
        CombatStyles.Select(client, CombatStyles.CoderStyle);
        Assert.Equal(64, AbilityStats.Attack(client, false));
        Assert.Equal(64, AbilityStats.ViralAccuracy(client));
        Assert.Equal(47, AbilityStats.Defense(client, false));
        Assert.Equal(47, AbilityStats.Defense(client, true));
        Assert.Equal(47, AbilityStats.Player(client, AbilityStats.SpecialDefenseStat(2)));
        Assert.Equal(47, AbilityStats.Player(client, AbilityStats.SpecialDefenseStat(4)));
        Assert.Equal(125, AbilityStats.ScaleTypedAbilityDamage(client, 0, 100));
        Assert.Equal(125, AbilityStats.ScaleTypedAbilityDamage(client, 2, 100));
        Assert.Equal(66, WithdrawalInput.Attack(client, null!, true));
        CombatStyles.Select(client, CombatStyles.SelfDefense);
        Assert.Equal(previousMelee, AbilityStats.Attack(client, false));
        Assert.Equal(previousViral, AbilityStats.ViralAccuracy(client));
        Assert.Equal(previousWithdrawal, WithdrawalInput.Attack(client, null!, true));
    }

    [Fact]
    public void SpecialMovesNeedTheirStoredStance()
    {
        Assert.Equal(CombatStyles.Karate, CombatStyles.RequiredStyle(CombatSpecials.BerserkerAttack));
        Assert.Equal(CombatStyles.Karate, CombatStyles.RequiredStyle(267)); // Sky High Sidekick
        Assert.Equal(CombatStyles.SpyStyle, CombatStyles.RequiredStyle(CombatSpecials.PoisonKnife));
        Assert.Equal(CombatStyles.SpyStyle, CombatStyles.RequiredStyle(CombatSpecials.SideRollEscape));
        Assert.Equal(0, CombatStyles.RequiredStyle(CombatSpecials.Taunt));
        Assert.Equal(0, CombatStyles.RequiredStyle(CombatSpecials.WoodenStake));
        Assert.Equal(0, CombatStyles.RequiredStyle(15)); // Precise Blow is a toggle, not a style special

        Assert.True(CombatStyles.IsSpecialMove(CombatSpecials.BerserkerAttack));
        Assert.True(CombatStyles.IsSpecialMove(CombatSpecials.WoundingThrow));
        Assert.False(CombatStyles.IsSpecialMove(CombatSpecials.PoisonKnife));

        var client = Client();
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50), (CombatStyles.Karate, 50), (CombatStyles.SpyStyle, 50) });
        Assert.False(CombatStyles.CanUse(client, CombatSpecials.BerserkerAttack));
        Assert.True(CombatStyles.CanUse(client, CombatSpecials.Taunt));
        Assert.True(CombatStyles.CanUse(client, CombatSpecials.PoisonKnife)); // a stance but not a special move: not gated
        CombatStyles.Select(client, CombatStyles.Karate);
        Assert.True(CombatStyles.CanUse(client, CombatSpecials.BerserkerAttack));
        Assert.False(CombatStyles.CanUse(client, CombatSpecials.WoundingThrow));
        // The client's special-move picker switches to a loaded style; so does the server
        Assert.True(CombatStyles.EnsureStyleFor(client, CombatSpecials.WoundingThrow));
        Assert.Equal(CombatStyles.SpyStyle, CombatStyles.Active(client));
        Assert.Equal(CombatStyles.SpyStyle, (ushort)client.playerData.combatSelection);
        // Tomo Nage needs Aikido, which isn't loaded
        Assert.False(CombatStyles.EnsureStyleFor(client, 412));
        Assert.Equal(CombatStyles.SpyStyle, CombatStyles.Active(client));
        // Cheap Shot needs Self Defense, which Awakened grants
        Assert.True(CombatStyles.EnsureStyleFor(client, 198));
        Assert.Equal(CombatStyles.SelfDefense, CombatStyles.Active(client));
    }

    [Fact]
    public void SniperShotSwitchesToLoadedRiflesAndRefusesWithoutThem()
    {
        const ushort sniperShot = 505;
        Assert.Equal(CombatStyles.Rifles, CombatStyles.RequiredStyle(sniperShot));
        var loaded = Client();
        AbilityPassives.SetLoaded(loaded, new (ushort, ushort)[] { (2, 50), (CombatStyles.Rifles, 50) });
        CombatStyles.Select(loaded, CombatStyles.SelfDefense);
        Assert.False(CombatStyles.CanUse(loaded, sniperShot));
        Assert.True(CombatStyles.EnsureStyleFor(loaded, sniperShot));
        Assert.Equal(CombatStyles.Rifles, CombatStyles.Active(loaded));
        Assert.Equal(CombatStyles.Rifles, (ushort)loaded.playerData.combatSelection);

        var missing = Client();
        AbilityPassives.SetLoaded(missing, new (ushort, ushort)[] { (2, 50) });
        CombatStyles.Select(missing, CombatStyles.SelfDefense);
        Assert.False(CombatStyles.EnsureStyleFor(missing, sniperShot));
        Assert.Equal(CombatStyles.SelfDefense, CombatStyles.Active(missing));
    }

    [Fact]
    public void WeaponStylesUseOnlyTheSelectedLearnedLevelNumbers()
    {
        foreach (ushort weapon in new ushort[] { 129, 147, 158 })
        {
            Assert.True(CombatStyles.IsStyle(weapon));
            Assert.Equal(7,CombatStyles.Modifiers(weapon).Count());
            var client=Client();
            AbilityPassives.SetLoaded(client,new[]{(weapon,(ushort)20)},true);
            Assert.Equal(0,AbilityStats.Player(client,524));
            CombatStyles.Select(client,weapon);
            Assert.Equal(25,AbilityStats.Player(client,524));
            Assert.Equal(6,AbilityStats.Player(client,171));
            Assert.Equal(weapon==129?27:weapon==147?21:23,AbilityStats.Player(client,1009));
            CombatStyles.Select(client,17);
            Assert.Equal(0,AbilityStats.Player(client,524));
            Assert.Equal(0,AbilityStats.Player(client,171));
        }
    }

    [Fact]
    public void InterlockExchangesComeFromTheActiveStylesIldbSet()
    {
        Assert.Equal('W', CombatStyles.Letter(CombatStyles.KungFu));
        Assert.Equal('K', CombatStyles.Letter(CombatStyles.Karate));
        Assert.Equal('A', CombatStyles.Letter(CombatStyles.Aikido));
        Assert.Equal('S', CombatStyles.Letter(CombatStyles.SpyStyle));
        Assert.Equal(21012u, CombatAnimations.Transition(CombatTactic.Speed));
        Assert.Equal(21005u, CombatAnimations.Transition(CombatTactic.Power, 'W')); // Trans Stand-WP
        Assert.Equal(21028u, CombatAnimations.Transition(CombatTactic.Speed, 'A')); // Trans Stand-AS
        var move = CombatAnimations.Choose(CombatTactic.Speed, CombatTactic.Power, CombatRules.AttackerHits, 0, 'W', 'K');
        Assert.StartsWith("WS vs KP:", move.Group);
        var selfDefense = CombatAnimations.Choose(CombatTactic.Speed, CombatTactic.Power, CombatRules.AttackerHits, 0);
        Assert.StartsWith("SS vs SP:", selfDefense.Group);
        Assert.Equal(748u, CombatAnimations.All.First(m => m.Id == 748).Id); // the captured Aikido special stays exported
    }

    [Theory]
    [InlineData(250, CombatTactic.Speed, 'S', 21082u)]
    [InlineData(256, CombatTactic.Speed, 'S', 11367u)]
    [InlineData(407, CombatTactic.Speed, 'S', 827u)]
    [InlineData(407, CombatTactic.Power, 'W', 825u)]
    [InlineData(412, CombatTactic.Speed, 'S', 751u)]
    [InlineData(532, CombatTactic.Speed, 'S', 5934u)]
    public void CanonicalIlDbAbilityBindingsSelectTheReviewedMove(int ability, CombatTactic tactic, char style, uint move)
    {
        Assert.True(CombatAnimations.HasAbilityRule((ushort)ability));
        Assert.Equal(move, CombatAnimations.Special((ushort)ability, true, tactic, style)?.Id);
        Assert.Null(CombatAnimations.Special((ushort)ability, false, tactic, style));
    }

    [Theory]
    [InlineData(false, true, 3794u)]
    [InlineData(false, false, 20492u)]
    [InlineData(true, true, 20496u)]
    public void ControlledBurstMissPublishesTheOrdinaryStyleRound(bool opponentHits, bool shooterLeads, uint expectedAnimation)
    {
        const ulong combatEntity = 8030;
        var shooter = ReadyPresentationFighter(combatEntity, 21750);
        var opponent = ReadyPresentationFighter(combatEntity, 21550);
        AbilityPassives.SetLoaded(shooter, new (ushort, ushort)[] { (2, 27), (CombatStyles.SubmachineGuns, 27) });
        shooter.playerInstance.EquippedItemID.setValue(2503u);
        CombatStyles.Select(shooter, CombatStyles.SubmachineGuns);
        shooter.messageQueue.ObjectMessagesQueue.Clear();
        opponent.messageQueue.ObjectMessagesQueue.Clear();
        Assert.Equal('D', CombatStyles.Letter(shooter));
        Assert.Equal('S', CombatStyles.Letter(opponent));

        var handler = new AttributeClass3664("ILCombatHandler", 55);
        handler.Position.setValue(NumericalUtils.doublesToLtVector3d(21650, 1095, 16150));
        var previousClients = WorldServer.Clients;
        WorldServer.Clients = new Dictionary<string, WorldClient>();
        var presentation = new CombatPresentation(shooter, opponent, null, handler, combatEntity);
        try
        {
            var outcome = CombatRules.Resolve(
                new CombatRules.Fighter { Tactic = CombatTactic.Speed, Hits = false, SpecialMove = true, AttackRoll = 40, Damage = 29, Health = 100 },
                new CombatRules.Fighter { Tactic = CombatTactic.Speed, Hits = opponentHits, AttackRoll = 50, Damage = 11, Health = 100 },
                playerAttacksFirst: shooterLeads, opening: false);
            Assert.False(outcome.SpecialMoveLands);
            Assert.Equal(0u, outcome.Flags & CombatRules.SpecialMove);
            Assert.Equal(0, outcome.DamageToNpc);
            Assert.Equal(opponentHits ? 11 : 0, outcome.DamageToPlayer);
            Assert.Equal(opponentHits ? CombatRules.AttackerHits : CombatRules.NoHits, outcome.Flags);

            // Pass the same winning-ability selection and landed flag used by PvpFight.ResolvePair.
            presentation.Round(outcome.PlayerWins, outcome.Flags, CombatTactic.Speed, CombatTactic.Speed,
                attackerRoll: 40, defenderRoll: 50, opening: false,
                specialAbility: outcome.PlayerWins ? CombatSpecials.ControlledBurst : (ushort)0,
                specialLanded: (outcome.Flags & CombatRules.SpecialMove) != 0);

            byte[] update = Assert.Single(shooter.messageQueue.ObjectMessagesQueue.Cast<SequencedMessage>()).content;
            Assert.Equal(157, update.Length);
            Assert.Equal(shooter.viewMan.FindViewForEntity(combatEntity).ViewID, BitConverter.ToUInt16(update));
            Assert.Equal(CombatRoundEntry.Reference(expectedAnimation), BitConverter.ToUInt64(update, 36 + 61));
            Assert.Equal(update, Assert.Single(opponent.messageQueue.ObjectMessagesQueue.Cast<SequencedMessage>()).content);
        }
        finally
        {
            presentation.End();
            WorldServer.Clients = previousClients;
        }
    }

    [Theory]
    [InlineData(242, 2565u, 1095, true, 9530u)]
    [InlineData(242, 2565u, 1105, true, 9529u)]
    [InlineData(244, 2496u, 1095, true, 9534u)]
    [InlineData(244, 2496u, 1105, true, 9519u)]
    [InlineData(242, 2565u, 1095, false, 0u)]
    [InlineData(244, 2496u, 1095, false, 0u)]
    [InlineData(499, 2496u, 1095, true, 9533u)]
    [InlineData(499, 2496u, 1105, true, 9526u)]
    [InlineData(499, 2496u, 1095, false, 0u)]
    [InlineData(501, 2496u, 1095, true, 287u)]
    [InlineData(501, 2496u, 1095, false, 0u)]
    [InlineData(502, 2496u, 1095, true, 9532u)]
    [InlineData(502, 2496u, 1105, true, 9525u)]
    [InlineData(502, 2496u, 1095, false, 0u)]
    public void PistolSpecialRoundUsesTheMoveForItsEmittedPairPose(ushort ability, uint weapon, int opponentY, bool landed, uint variant)
    {
        const ulong combatEntity = 8031;
        var shooter = ReadyPresentationFighter(combatEntity, 21550);
        var opponent = ReadyPresentationFighter(combatEntity, 21750, opponentY, 16080);
        AbilityPassives.SetLoaded(shooter, new (ushort, ushort)[] { (2, 27), (CombatStyles.Handguns, 27) });
        shooter.playerInstance.EquippedItemID.setValue(weapon);
        CombatStyles.Select(shooter, CombatStyles.Handguns);
        shooter.messageQueue.ObjectMessagesQueue.Clear();

        var handler = new AttributeClass3664("ILCombatHandler", 55);
        handler.Position.setValue(NumericalUtils.doublesToLtVector3d(21550, 1095, 16150));
        var previousClients = WorldServer.Clients;
        WorldServer.Clients = new Dictionary<string, WorldClient>();
        var presentation = new CombatPresentation(shooter, opponent, null, handler, combatEntity);
        try
        {
            var outcome = CombatRules.Resolve(
                new CombatRules.Fighter { Tactic = CombatTactic.Speed, Hits = landed, SpecialMove = true, AttackRoll = 40, Damage = 19, Health = 100 },
                new CombatRules.Fighter { Tactic = CombatTactic.Power, Hits = false, AttackRoll = 31, Damage = 11, Health = 100 },
                playerAttacksFirst: true, opening: false);
            Assert.Equal(landed, outcome.SpecialMoveLands);
            Assert.Equal(0, outcome.DamageToNpc); // A landed special applies damage through its separate ability route.
            uint flags = outcome.Flags;
            presentation.Round(outcome.PlayerWins, flags, CombatTactic.Speed, CombatTactic.Power,
                attackerRoll: 40, defenderRoll: 31, opening: false, specialAbility: ability, specialLanded: outcome.SpecialMoveLands);

            byte[] update = Assert.Single(shooter.messageQueue.ObjectMessagesQueue.Cast<SequencedMessage>()).content;
            Assert.Equal(157, update.Length);
            int firstOffset = 36 + 6, secondOffset = 36 + 18;
            float dx = BitConverter.ToSingle(update, firstOffset) - BitConverter.ToSingle(update, secondOffset);
            float dz = BitConverter.ToSingle(update, firstOffset + 8) - BitConverter.ToSingle(update, secondOffset + 8);
            Assert.Equal(140f, MathF.Sqrt(dx * dx + dz * dz), precision: 3);
            Assert.Equal(opponentY - 1095, BitConverter.ToSingle(update, secondOffset + 4) - BitConverter.ToSingle(update, firstOffset + 4));
            if (!landed)
            {
                Assert.Null(CombatAnimations.Special(ability, false, CombatTactic.Power, 'S', shortPistolPose: true));
                char gunStyle = weapon == CombatFixtureWeapons.DualHandguns ? 'D' : 'P';
                variant = outcome.PlayerWins
                    ? CombatAnimations.Choose(CombatTactic.Speed, CombatTactic.Power, flags, 1, gunStyle, 'S').Id
                    : CombatAnimations.Choose(CombatTactic.Power, CombatTactic.Speed, flags, 1, 'S', gunStyle).Id;
            }
            Assert.Equal(CombatRoundEntry.Reference(variant), BitConverter.ToUInt64(update, 36 + 61));
            if (variant is 9530u or 9534u)
            {
                ushort duration = variant == 9530 ? (ushort)2836 : (ushort)5363;
                Assert.Equal(duration, BitConverter.ToUInt16(update, 36 + 40));
                Assert.Equal(duration, BitConverter.ToUInt16(update, 36 + 42));
            }
            Assert.Equal(update, Assert.Single(opponent.messageQueue.ObjectMessagesQueue.Cast<SequencedMessage>()).content);
        }
        finally
        {
            presentation.End();
            WorldServer.Clients = previousClients;
        }
    }

    [Theory]
    [InlineData((byte)64)]
    [InlineData((byte)192)]
    [InlineData((byte)0)]
    public void AfterTheExchangeObserversGetTheFightersServerYawAndPosition(byte yaw)
    {
        var target = ReadyPresentationFighter(8032, 21750, 1095, 16150);
        target.playerInstance.YawInterval.setValue(yaw);
        byte[] record = SneakOpenerRound.FacingRecord(target);
        Assert.Equal(new byte[] { 0x01, 0x0c, yaw }, record[..3]);
        Assert.Equal(21750f, BitConverter.ToSingle(record, 3));
        Assert.Equal(1095f, BitConverter.ToSingle(record, 7));
        Assert.Equal(16150f, BitConverter.ToSingle(record, 11));
        Assert.Equal(15, record.Length);
        Assert.Equal(PvpFight.BuildFacing(yaw, 21750, 1095, 16150), record);
    }


    [Theory]
    [InlineData((ushort)286, 19593u)]
    [InlineData((ushort)288, 19594u)]
    [InlineData((ushort)289, 19590u)]
    [InlineData((ushort)385, 19592u)]
    [InlineData((ushort)387, 19591u)]
    [InlineData((ushort)388, 19595u)]
    [InlineData((ushort)152, 19599u)]
    [InlineData((ushort)153, 19598u)]
    [InlineData((ushort)287, 19597u)]
    [InlineData((ushort)386, 19600u)]
    public void AtRestSneakOpenerRoundNamesItsSneakAttackMoveOrTheFailedSneakControl(ushort opener, uint move)
    {
        Assert.True(SneakOpenerRound.IsOpener(opener));
        const ulong combatEntity = 8031;
        var caster = ReadyPresentationFighter(combatEntity, 21550);
        var target = ReadyPresentationFighter(combatEntity, 21750);
        Assert.True(SneakOpenerRound.Applies(caster, opener));
        var handler = new AttributeClass3664("ILCombatHandler", 55);
        handler.Position.setValue(NumericalUtils.doublesToLtVector3d(21550, 1095, 16150));
        var previousClients = WorldServer.Clients;
        WorldServer.Clients = new Dictionary<string, WorldClient>();
        var presentation = new CombatPresentation(caster, target, null, handler, combatEntity);
        try
        {
            foreach (bool landed in new[] { true, false })
            {
                caster.messageQueue.ObjectMessagesQueue.Clear();
                target.messageQueue.ObjectMessagesQueue.Clear();
                presentation.Round(true, CombatRules.SpecialMove, CombatTactic.Speed, CombatTactic.Speed, 0, 0, false, opener, landed);
                byte[] update = Assert.Single(caster.messageQueue.ObjectMessagesQueue.Cast<SequencedMessage>()).content;
                uint expected = landed ? move : 19603u; // Failed Sneak v Self-Defense against a Self-Defense target
                Assert.Equal(CombatRoundEntry.Reference(expected), BitConverter.ToUInt64(update, 36 + 61));
                Assert.Equal(update, Assert.Single(target.messageQueue.ObjectMessagesQueue.Cast<SequencedMessage>()).content);
            }
            // A queued opener inside an interlock already presents as that fight's own round.
            CombatManager.GetHandler(caster).isCombatRunning = true;
            Assert.False(SneakOpenerRound.Applies(caster, opener));
            CombatManager.GetHandler(caster).isCombatRunning = false;
            Assert.False(SneakOpenerRound.IsOpener(CombatSpecials.WoundingThrow));
        }
        finally
        {
            presentation.End();
            WorldServer.Clients = previousClients;
        }
    }


    private static WorldClient ReadyPresentationFighter(ulong combatEntity, int x, int y = 1095, int z = 16150)
    {
        var client = Client();
        client.playerInstance.Level.setValue((byte)27);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, y, z));
        client.playerData.setOnWorld(true);
        client.LivenessClock = () => 0;
        client.Alive = true;
        client.viewMan = new ViewManager();
        client.viewMan.addView(combatEntity, 55).viewCreated = true;
        return client;
    }

    [Theory]
    [InlineData(126, 129, 2565u, 1732794185u, 4f, 9522u)]
    [InlineData(176, 158, 698u, 1834178377u, 4f, 21083u)]
    [InlineData(250, 158, 2503u, 1396987721u, 4f, 21082u)]
    [InlineData(256, 147, 692u, 1716672329u, 4f, 11367u)]
    public void TimedGunSpecialsRequireTheirStoredWeaponAndActiveStyle(
        ushort ability, ushort style, uint weapon, uint category, float seconds, uint animation)
    {
        var definition = AbilityCatalog.Find(ability)!;
        Assert.Equal(category, (uint)definition.Number("Ability/ReqCategory"));
        Assert.Equal(seconds, definition.CastSeconds);
        Assert.Equal(animation, CombatAnimations.Special(ability, true, CombatTactic.Speed)?.Id);

        var client = Client();
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50), (style, 50) });
        client.playerInstance.EquippedItemID.setValue(weapon);
        Assert.False(CombatAnimations.CanQueueGunCast(client, ability));

        CombatStyles.Select(client, style);
        Assert.True(CombatAnimations.CanQueueGunCast(client, ability));
        client.playerInstance.EquippedItemID.setValue(0u);
        Assert.False(CombatAnimations.CanQueueGunCast(client, ability));

        // A weapon in the same discipline can still have a different GOB category.
        client.playerInstance.EquippedItemID.setValue(style switch { 129 => 2434u, 158 => weapon == 698 ? 2503u : 698u, _ => 2565u });
        Assert.False(CombatAnimations.CanQueueGunCast(client, ability));
    }

    [Theory]
    [InlineData(254, 89)]
    [InlineData(255, 95)]
    public void RifleOpenersUseStockCastingScriptsOutsideInterlock(ushort ability, int castScript)
    {
        var definition = AbilityCatalog.Find(ability)!;
        Assert.Equal(1, definition.Number("Ability/CastWhenUsed"));
        Assert.Equal(castScript, definition.Number("Ability/CastingScript"));
        Assert.Equal(2f, definition.CastSeconds);
        Assert.False(definition.Has("Ability/HasSuccessInterlockMove"));
        Assert.True(CombatSpecials.IsRifleOpener(ability));
        Assert.Null(CombatAnimations.Special(ability, true, CombatTactic.Speed));

        var client = Client();
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (147, 50), (ability, 50) });
        client.playerInstance.EquippedItemID.setValue(692u);
        CombatStyles.Select(client, 147);
        Assert.False(CombatAnimations.CanQueueGunCast(client, ability));
    }

    [Theory]
    [InlineData(129, RangedWeapons.ClassPistol, 'P', 21052u, 10896u)]
    [InlineData(147, RangedWeapons.ClassRifle, 'R', 21068u, 12541u)]
    [InlineData(158, RangedWeapons.ClassSubmachinegun, 'G', 21060u, 5851u)]
    [InlineData(158, RangedWeapons.ClassDualSubmachinegun, 'D', 21076u, 3787u)]
    [InlineData(129, RangedWeapons.ClassDualPistol, 'D', 21076u, 3787u)]
    public void EquippedGunUsesItsStockTransitionAndStaticExchange(int style, byte weapon, char letter, uint transition, uint exchange)
    {
        Assert.Equal(letter, CombatStyles.Letter((ushort)style, weapon));
        Assert.Equal(transition, CombatAnimations.Transition(CombatTactic.Speed, letter));
        Assert.Equal(exchange, CombatAnimations.Choose(CombatTactic.Speed, CombatTactic.Speed,
            CombatRules.AttackerHits, 0, letter, 'S').Id);
        Assert.Equal('S', CombatStyles.Letter((ushort)style, 0));
    }

    [Fact]
    public void ThrownDotsUseTheirStoredValuesAndTheScriptTick()
    {
        Assert.True(TempMods.TryGet(CombatSpecials.PoisonKnife, out var poison));
        var dot = Assert.Single(poison.Mods);
        Assert.Equal(TempMods.Proc.Dot, dot.Proc);
        Assert.Equal((17, 17, 25f, 2.5), (dot.MinValue, dot.MaxValue, dot.Seconds, dot.Interval));
        Assert.Equal(2, TempMods.DotTick(17, 25, 2.5));

        Assert.True(TempMods.TryGet(CombatSpecials.WoundingThrow, out var wounding));
        Assert.Equal((61, 50f), (wounding.Mods.Single().MinValue, wounding.Mods.Single().Seconds));

        Assert.True(TempMods.TryGet(CombatSpecials.SeverArtery, out var sever));
        Assert.Equal(68, sever.Mods.Single(m => m.Proc == TempMods.Proc.Dot).MinValue);
        foreach (ushort stat in new ushort[] { 115, 877, 878 })
            Assert.Equal((-50, 30f), (sever.Mods.Single(m => m.Target == stat).MinValue, sever.Mods.Single(m => m.Target == stat).Seconds));
        Assert.Equal(-10, sever.Mods.Single(m => m.Target == 519).MinValue);
        var callback=Assert.Single(sever.Mods,m=>m.Target==710);Assert.Equal((TempMods.Proc.SeverState,10,30f,2.5),(callback.Proc,callback.MinValue,callback.Seconds,callback.Interval));
    }

    [Fact]
    public void BerserkerAndSideRollBuffTheCasterNotAFriendlyTarget()
    {
        Assert.True(AbilityBuffs.TryGet(CombatSpecials.BerserkerAttack, out var berserk));
        Assert.Equal(21f, berserk.Seconds);
        Assert.Equal(new (ushort, int)[] { (159, 11), (180, 50), (181, 50) },
            berserk.Modifiers.Select(m => (m.Stat, m.Value)).OrderBy(m => m.Item1).ToArray());
        Assert.True(AbilityBuffs.TryGet(CombatSpecials.SideRollEscape, out var roll));
        Assert.Equal((30f, (ushort)520, 20), (roll.Seconds, roll.Modifiers.Single().Stat, roll.Modifiers.Single().Value));
        Assert.False(AbilitySupport.Handles(CombatSpecials.BerserkerAttack));
        Assert.False(AbilitySupport.Handles(CombatSpecials.SideRollEscape));
        Assert.True(CombatSpecials.TargetsEnemy(CombatSpecials.BerserkerAttack));
        Assert.False(CombatSpecials.TargetsEnemy(CombatSpecials.Taunt));
        Assert.True(CombatSpecials.ActsOnCast(CombatSpecials.Taunt));

        var client = Client();
        Assert.True(AbilityBuffs.Apply(client, CombatSpecials.BerserkerAttack));
        Assert.Equal(11, AbilityBuffs.Total(client, 159));
        Assert.Equal(50, AbilityBuffs.Total(client, 180));
    }

    [Fact]
    public void ExileWeaponsFollowGeneralPy()
    {
        Assert.Equal(CombatSpecials.KilledOnlyByWood, CombatSpecials.Weakness("Vampire Thrall"));
        Assert.Equal(CombatSpecials.KilledOnlyBySilver, CombatSpecials.Weakness("Werewolf"));
        Assert.Equal(CombatSpecials.KilledOnlyByHolyWater, CombatSpecials.Weakness("Zombie Lurch"));
        Assert.Equal(0, CombatSpecials.Weakness("Blackwoods"));
        Assert.Equal(100, CombatSpecials.ExileDamage(CombatSpecials.WoodenStake, CombatSpecials.KilledOnlyByWood));
        Assert.Equal(750, CombatSpecials.ExileDamage(CombatSpecials.WoodenStakePlus, CombatSpecials.KilledOnlyByWood));
        Assert.Equal(10, CombatSpecials.ExileDamage(CombatSpecials.WoodenStake, 0));
        Assert.Equal(10, CombatSpecials.ExileDamage(CombatSpecials.SilverBullet, CombatSpecials.KilledOnlyByWood));
        Assert.Equal(100, CombatSpecials.ExileDamage(CombatSpecials.SilverBullet, CombatSpecials.KilledOnlyBySilver));
        Assert.Equal(750, CombatSpecials.ExileDamage(CombatSpecials.SilverBulletPlus, CombatSpecials.KilledOnlyBySilver));
        Assert.Equal(100, CombatSpecials.ExileDamage(CombatSpecials.HolyWater, CombatSpecials.KilledOnlyByHolyWater));
        Assert.Equal(750, CombatSpecials.ExileDamage(CombatSpecials.HolyWaterPlus, CombatSpecials.KilledOnlyByHolyWater));
        Assert.Equal((ushort)10, CombatSpecials.Damage(CombatSpecials.HolyWater, null));
        Assert.Equal((ushort)0, CombatSpecials.Damage(CombatSpecials.PoisonKnife, null)); // never the generic 50-81
        Assert.Null(CombatSpecials.Damage(198, null));
    }

    private static List<string> Rpcs(WorldClient client)
    {
        var list = new List<string>();
        foreach (SequencedMessage m in client.messageQueue.RPCMessagesQueue)
            list.Add(BitConverter.ToString(m.content).Replace("-", "").ToLowerInvariant().Substring(2)); // length byte first
        client.messageQueue.RPCMessagesQueue.Clear();
        client.messageQueue.ObjectMessagesQueue.Clear();
        return list;
    }

    [Fact]
    public void UsingALoadedStyleFromTheActionsWindowSwitchesLikeRetail()
    {
        var client = Client();
        client.playerInstance.CharacterName.setValue("Stylist");
        client.playerData.setOnWorld(true);
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50), (CombatStyles.KungFu, 50), (CombatStyles.HackerStyle, 50) });
        Rpcs(client);

        // 80 b9 85 00: Kung-Fu used like an ability
        Assert.True(CombatStyles.UseStyle(client, CombatStyles.KungFu));
        Assert.Equal(CombatStyles.KungFu, CombatStyles.Active(client));
        Assert.Equal(133u, client.playerData.combatSelection);
        var rpcs = Rpcs(client);
        // Retail's order (Hacker Style replacing Self Defense, abilitychangecoder 10:36:05): Self Defense's kind-15 records
        // off, its 80 bd 05 toggle off, the new style's kind-15 records on, its toggle on, then the activation line
        int sdToggle = rpcs.IndexOf("80bd051100000000000000");
        int kfToggle = rpcs.IndexOf("80bd058500000000000001");
        Assert.True(sdToggle > 0, string.Join(" | ", rpcs));
        Assert.True(kfToggle > sdToggle);
        Assert.All(rpcs.Take(sdToggle), r => Assert.StartsWith("80bc1500", r));
        Assert.All(rpcs.Take(sdToggle), r => Assert.Contains("0011000000", r));
        Assert.Contains(rpcs.Skip(sdToggle + 1).Take(kfToggle - sdToggle - 1), r => r.StartsWith("80bc1500") && r.Contains("0085000000" + "0a02"));
        // "You are now using the %1z martial arts style." with MeleeAcc's value: 10 + trunc(50 x 1.3f) = 74
        Assert.StartsWith("81671700" + "2100" + "1c2200c6" + "01" + "85000000" + "00000000", rpcs[kfToggle + 1]);
        Assert.EndsWith("02004a00000000000000", rpcs[kfToggle + 1]);

        // The same style again changes nothing but the selection echo; an unloaded style is refused, not switched
        Assert.True(CombatStyles.UseStyle(client, CombatStyles.KungFu));
        Assert.Empty(Rpcs(client));
        Assert.True(CombatStyles.UseStyle(client, CombatStyles.Karate));
        Assert.Equal(CombatStyles.KungFu, CombatStyles.Active(client));
        Assert.StartsWith("80ba8400", Assert.Single(Rpcs(client)));
        Assert.False(CombatStyles.UseStyle(client, CombatSpecials.BerserkerAttack));
    }

    [Fact]
    public void TheWrongStyleRefusalIsTheClientsOwnString()
    {
        // client.dll 621e52cd: 80 ba code 13 -> table index 11 -> ID_ABILITY_NOT_IN_CORRECT_STYLE (0x7a0002ba)
        Assert.Equal((byte)0x0d, CombatStyles.DeniedWrongStyle);
    }

    [Fact]
    public void MartialArtIsRetainedWithoutChangingTheStyle()
    {
        var client = Client();
        AbilityPassives.SetLoaded(client, new (ushort, ushort)[] { (2, 50), (CombatStyles.KungFu, 50) });
        CombatSelection.ProcessMartialArt(client, new byte[] { 0x85, 0x00 });
        Assert.Equal((ushort)0x85, client.playerData.martialArt);
        Assert.Equal(CombatStyles.SelfDefense, CombatStyles.Active(client));
    }
}
