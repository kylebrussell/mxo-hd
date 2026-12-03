namespace HeadlessClient;

/// <summary>The Newsie's story mission Unhealthy Competition (1760, Downtown Park East), shared by the headless check and
/// the native mode: where the player starts, the contact and the mission's authored text.</summary>
public static class NeighbourhoodStoryFixture
{
    // The Newsie's NPC_MissionContact static is at -51650,1345,13350 (data/mission_contact_npcs.csv); NPCs stand 50 below.
    public const int X = -51350, Y = 1295, Z = 13350;
    public const int DistrictId = 2;
    public const string District = "dt";
    public const string Contact = "The Newsie";
    public const uint ContactId = 47;
    public const int Mission = 1760, LayoutSeed = 1760;
    public const string Title = "Unhealthy Competition";
    public const string Target = "Avarice";
    public const string Goal = "Kill Avarice";
    public const string Description = "Kill one of the Newsie's rivals.";
    public const string BriefingTail = "There's a fella who's been messing with my regular sales.";
}
