using hds;

namespace HeadlessClient;

/// <summary>Shared ability profile for the headless and native Recall / simulacrum summon line checks.</summary>
public static class RecallSummonLinesFixture
{
    public const ushort RecallTeamMember = 382, RecallMissionTeam = 486, RemoteProxy1 = 27;
    public static readonly ushort[] Abilities = new ushort[]
        { 2, 17, CombatStyles.HackerStyle, 1008, RecallTeamMember, RecallMissionTeam, RemoteProxy1 }
        .SelectMany(id => AbilityPrerequisites.Current.Closure(id).Keys.Append(id)).Distinct().Order().ToArray();

    public static CharacterSeed Seed(string handle, int organization, double x) => new(handle)
    {
        X = x, Z = PvpOpponentsFixture.Z, Level = 50, Organization = organization,
        Experience = (int)PlayerProgression.ExperienceForLevel(50), Health = 5000, MaxHealth = 5000
    };
}
