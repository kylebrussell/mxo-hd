using HeadlessClient;
namespace NativeQa.Modes;

public sealed class PunishingBlowsMode:NativeQaMode
{
    public override string Name=>"punishing-blows";
    public override NativeQaModePlan Plan {get;}=new(PunishingBlowsFixture.Abilities,24800,-1498,
        Array.Empty<string>(),Array.Empty<string>(),new[]{
            "UPDATE characters SET level=50,alignment=CASE WHEN charId=6114 THEN 2 ELSE 1 END,pvpflag=1,healthC=20000,healthM=20000,innerStrC=2000,innerStrM=2000,y=495 WHERE charId IN (110,6111,6112,6113,6114); DELETE FROM inventory WHERE charId=110 AND slot IN (1,105); INSERT INTO inventory(charId,goid,slot,count,purity) VALUES(110,692,1,1,0);"},
        DevCommands:true,GmCharacter110:false,FixedCallbackRolls:false,
        environmentOverrides:new(){["MXO_CONDITIONAL_THROW_QA"]="1",["MXO_PUNISHING_BLOWS_QA"]="1"},
        extraQaMetadata:new(){["PunishingBlowsPolicy"]="stock: 212 applies only to an exploited vulnerability, which no 7.6005 caller creates; no damage change",
            ["PreparationOnly"]="Existing selected-current-target offbalance885 state; no RNG or damage override"},
        readyMessages:new[]{"Punishing Blows16, stock rule: toggle it normally from Actions and confirm the Damage Against Vulnerability +15 record and the 1 IS/s drain. Select QAEnemy and fire the rifle normally, first at the healthy target, then after ?combatdepth offbalance 30. Every [PUNISHING-BLOWS STOCK] log line shows final equal to raw, and the 81 68 damage equals raw in both states. Let IS run out: the toggle switches off and the record clears. See docs/ABILITY-PUNISHING-BLOWS.md."});
    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var enemy=await HeadlessPlayer.LoginAsync(context.Address,"QAEnemy","QAEnemy");
        context.Helpers.Add("QAEnemy",enemy);await enemy.EnterWorldAsync();await ConcentrationFixture.PrepareEnemyAsync(enemy);
        enemy.SendChat("?pvpflag on");return Array.Empty<byte>();
    }
}
