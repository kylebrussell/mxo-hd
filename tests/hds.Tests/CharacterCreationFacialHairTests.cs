using hds;
using HeadlessClient;
namespace hds.Tests;

/// <summary>
/// Margin 0c bodies captured from the stock 7.6005 client creating characters against this server. Body+25 is the
/// FacialHairID descriptor: a male always sends one of the FACIAL_HAIR table's descriptors (102 for "none"), never 0,
/// so every male creation used to fail the old "<= 15" ordinal check and close the margin connection.
/// </summary>
public class CharacterCreationFacialHairTests
{
    private static string Root {get{string p=AppContext.BaseDirectory;while(!File.Exists(Path.Combine(p,"hds.sln")))p=Path.GetDirectoryName(p)!;return p;}}
    private static readonly CreationAssets Assets=CreationAssets.Load(Root);

    // Male, preset 1 hair/head, a goatee-style facial hair (descriptor 104), hat/glasses/shirt/gloves/pants/shoes.
    private const string StockMaleFacialHair104="0c0000000067000000760000006a0000000800000007000000680000000100000006040000db030000db040000471a0000000000002504000000000000ec0400002c0100004d0053005c005f0004004e656f0007004d617472697800010000010000";
    // Male, a second facial hair style (descriptor 106).
    private const string StockMaleFacialHair106="0c0200000065000000680000006900000000000000040000006a000000000000000000000000000000b304000000000000000000002504000000000000ef0400002c0100004d00580061006400090068616972746573740007006d617472697800010000010000";
    // Male with facial hair stepped all the way to "none" (colour greyed out in the UI): the client still sends 102.
    private const string StockMaleNoFacialHair="0c000000006700000085000000840000000b00000004000000660000000000000000000000eb030000db04000000000000000000004d04000000000000ec0400002c0100004d00580061006400090068616972746573740007006d617472697800010000010000";
    // Female: no facial hair choice in the UI, field sent as 0. This one already worked and must keep working.
    private const string StockFemale="0c0b0000006600000080000000790000001a00000006000000000000000000000000000000c0020000420300000000000000000000ec02000000000000890300002c0100004d0055005e006100060053617261680007004d617472697800010000010000";

    private static CharacterCreation.InitialState Resolve(string hex)
    {
        Assert.True(CharacterCreation.TryParse(Convert.FromHexString(hex),out var request));
        Assert.True(Assets.TryResolve(request,out var state));
        return state;
    }

    [Theory]
    [InlineData(StockMaleNoFacialHair,102u,0)]
    [InlineData(StockMaleFacialHair104,104u,4)]
    [InlineData(StockMaleFacialHair106,106u,6)]
    public void StockMaleRequestsResolveFacialHairDescriptorToItsPackedOrdinal(string hex,uint descriptor,int ordinal)
    {
        Assert.Equal(descriptor,BitConverter.ToUInt32(Convert.FromHexString(hex),25));
        var state=Resolve(hex);
        Assert.Equal(0,state.Rsi["sex"]);
        Assert.Equal(ordinal,state.Rsi["facialdetail"]);
    }

    [Fact]
    public void StockFemaleRequestStillResolvesWithFacialHairZero()
    {
        var state=Resolve(StockFemale);
        Assert.Equal(1,state.Rsi["sex"]);
        Assert.Equal(0,state.Rsi["facialdetail"]);
    }

    [Theory]
    // Male FACIAL_HAIR table order (library.rsia): 102,101,100,103,104,105,106,118,119,120,124,125,123.
    [InlineData(102u,0)][InlineData(101u,1)][InlineData(100u,2)][InlineData(103u,3)][InlineData(105u,5)]
    [InlineData(118u,7)][InlineData(119u,8)][InlineData(120u,9)][InlineData(124u,10)][InlineData(125u,11)][InlineData(123u,12)]
    public void EveryMaleFacialHairDescriptorIsAccepted(uint descriptor,int ordinal)
    {
        byte[] body=Convert.FromHexString(StockMaleNoFacialHair);
        BitConverter.GetBytes(descriptor).CopyTo(body,25);
        Assert.True(CharacterCreation.TryParse(body,out var request));
        Assert.True(Assets.TryResolve(request,out var state));
        Assert.Equal(ordinal,state.Rsi["facialdetail"]);
    }

    [Theory]
    [InlineData(108u)] // Female table's first descriptor is not a male choice.
    [InlineData(122u)] // Female-only.
    [InlineData(4u)]   // A bare ordinal is not a descriptor.
    [InlineData(200u)] // Unknown.
    public void MaleRequestWithANonMaleFacialHairDescriptorIsRefused(uint descriptor)
    {
        byte[] body=Convert.FromHexString(StockMaleNoFacialHair);
        BitConverter.GetBytes(descriptor).CopyTo(body,25);
        Assert.True(CharacterCreation.TryParse(body,out var request));
        Assert.False(Assets.TryResolve(request,out _));
    }

    [Fact]
    public void FemaleRequestWithAMaleFacialHairDescriptorIsRefused()
    {
        byte[] body=Convert.FromHexString(StockFemale);
        BitConverter.GetBytes(104u).CopyTo(body,25);
        Assert.True(CharacterCreation.TryParse(body,out var request));
        Assert.False(Assets.TryResolve(request,out _));
    }
}
