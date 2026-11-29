using System;
using System.Collections;
using hds;
using Xunit;

namespace hds.Tests;

public class BuddyListParityTests
{
    [Fact]
    public void ExtractHandleStripsAnyServerPrefixAndWhitespace()
    {
        Assert.Equal("QAFriend", BuddylistHandler.ExtractHandle("SOE+MXO+Recursion+QAFriend"));
        Assert.Equal("QAFriend", BuddylistHandler.ExtractHandle("SOE+MXO+Vector-Hostile+QAFriend"));
        Assert.Equal("qafriend", BuddylistHandler.ExtractHandle("  qafriend\0 "));
        Assert.Equal("", BuddylistHandler.ExtractHandle(""));
        Assert.Equal("", BuddylistHandler.ExtractHandle(null));
    }
}
