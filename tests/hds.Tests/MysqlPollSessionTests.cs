using HeadlessClient;
namespace hds.Tests;

public class MysqlPollSessionTests
{
    [Theory]
    [InlineData("SELECT HEX(payload) FROM char_active_missions WHERE charId=1001")]
    [InlineData("SELECT IFNULL(HEX(payload),'') FROM char_active_missions WHERE charId=1001;")]
    [InlineData("  SELECT COUNT(*) FROM char_missions WHERE charId=110 AND missionId=1203  ")]
    [InlineData("SELECT is_online FROM characters WHERE charId=110")]
    public void PlainSinglePollsShareTheSession(string sql) => Assert.True(MysqlPollSession.Pollable(sql));

    [Theory]
    [InlineData("UPDATE characters SET x=1 WHERE charId=110")]
    [InlineData("SELECT 1; SELECT 2")]
    [InlineData("SELECT 1;\nDELETE FROM inventory")]
    [InlineData("SELECT LAST_INSERT_ID()")]
    [InlineData("SELECT @x")]
    [InlineData("SELECT x INTO @y FROM t")]
    [InlineData("SELECT * FROM inventory WHERE charId=1 FOR UPDATE")]
    [InlineData("SELECT 1 -- comment")]
    [InlineData("SELECT 1 /* comment */")]
    [InlineData("SELECT GET_LOCK('a',1)")]
    [InlineData("SELECT\n1")]
    public void AnythingWithASessionEffectRunsOnItsOwn(string sql) => Assert.False(MysqlPollSession.Pollable(sql));
}
