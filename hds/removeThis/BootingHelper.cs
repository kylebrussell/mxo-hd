using System;
using hds.shared;

namespace hds
{
    #region OldHelpers moved here

    class BootingHelperRsi
    {
        private PacketsUtils packetUtils;

        public BootingHelperRsi()
        {
            packetUtils = new PacketsUtils();
        }


        public byte[] generatePlayerSpawnPacket(WorldClient client, UInt16 spawnIdCounter)
        {
            PacketContent pak = new PacketContent();
            DynamicArray rsiPacket;
            DynamicArray creationPacket;
            playerRSIPacket(out rsiPacket, out creationPacket, client, spawnIdCounter);

            // Same as generate Self without viewData
            rsiPacket.append(creationPacket.getBytes());
            return rsiPacket.getBytes();
        }

        public byte[] generateSelfSpawnPacket(WorldClient client)
        {
            DynamicArray rsiPacket;
            DynamicArray creationPacket;
            client.playerData.selfSpawnIdCounter = client.playerData.spawnViewUpdateCounter;
            playerRSIPacket(out rsiPacket, out creationPacket, client, client.playerData.assignSpawnIdCounter());

            // self
            byte[] selfViewID = {0x02, 0x00};

            creationPacket.append(selfViewID);
            creationPacket.append(0x00);
            /*
             * Maybe we must remove the first too..needs testing
            creationPacket.append(0x00);
            creationPacket.append(0x00);
            */
            rsiPacket.append(creationPacket.getBytes());

            return rsiPacket.getBytes();
        }

        private static void playerRSIPacket(out DynamicArray rsiPacket, out DynamicArray creationPacket,
            WorldClient client, ushort spawnIdCounter)
        {
            //Create the packet for the player

            rsiPacket = new DynamicArray();
            byte[] rsi = PacketsUtils.getRSIBytes(client.playerData.getRsiValues());

            byte[] CurCombatExclusiveAbility = {0x00, 0x10, 0x00, 0x00};

            //TODO: fix this 03 01 00
            rsiPacket.append(new byte[] {0x01, 0x00});
            /////////////////////////////////////////////
            client.playerInstance.DisableAllAttributes(); //Predisable to just send what we need to spawn

            client.playerInstance.RealFirstName.enable();
            client.playerInstance.RealLastName.enable();
            client.playerInstance.Health.enable();
            client.playerInstance.MaxHealth.enable();
            client.playerInstance.YawInterval.enable(); //ROTATION
            client.playerInstance.OrganizationID.enable();
            if (client.playerInstance.AFK.getValue()[0] != 0) client.playerInstance.AFK.enable();
            if (client.playerInstance.Demeanor.getValue()[0] != 0) client.playerInstance.Demeanor.enable();

            client.playerInstance.StealthAwareness.setValue(0x01); // TODO: See what's stealth awareness
            client.playerInstance.InnerStrengthAvailable.enable();
            client.playerInstance.CharacterName.enable();

            client.playerInstance.TitleAbility.enable();
            client.playerInstance.CharacterID.enable(); // It was set when grabbing from database
            client.playerInstance.RSIDescription.setValue(rsi);
            if (NumericalUtils.ByteArrayToUint32(client.playerInstance.EquippedItemID.getValue(), 1) != 0)
            {
                client.playerInstance.EquippedItemID.enable(); // weapon in hand, see PlayerHandler.processSpawn
            }
            client.playerInstance.InnerStrengthMax.enable();
            client.playerInstance.Position.enable();
            client.playerInstance.Level.enable();
            client.playerInstance.CombatantMode.setValue((byte) 0x22); //TODO: see what's combatantmode
            
            client.playerInstance.ReputationCypherites.enable();
            client.playerInstance.ReputationGMOrganization.enable();
            client.playerInstance.ReputationNiobe.enable();
            client.playerInstance.ReputationZionMilitary.enable();
            
            
            if (NumericalUtils.ByteArrayToUint32(client.playerInstance.FactionID.getValue(), 1) > 0)
            {
                client.playerInstance.FactionID.enable();
            }
            
            if (NumericalUtils.ByteArrayToUint32(client.playerInstance.CrewID.getValue(),1) > 0)
            {
                client.playerInstance.CrewID.enable();
            }


            // Late Object12 views need the same active speed and state as present observers.
            if (BitConverter.ToSingle(client.playerInstance.MovementScale.getValue(), 0) != 0f)
            {
                client.playerInstance.MovementScale.enable();
                client.playerInstance.DissemblingType.enable();
            }

            client.playerInstance.CurExclusiveAbility.setValue(CurCombatExclusiveAbility); //TODO: see what's this

            // PvP (docs/PVP.md): the PvP flag and a duel in progress are part of what a client needs to know about a
            // player to decide whether they can be attacked. Retail's creation records carried ConditionStateFlags too.
            // (Setting a value enables the attribute: one that is 0 is taken out of the record again.)
            UInt32 flags = PvpFlag.FlagsOf(client);
            client.playerInstance.ConditionStateFlags.setValue(flags);
            if (flags == 0)
            {
                client.playerInstance.ConditionStateFlags.disable();
            }
            client.playerInstance.DuelID.setValue(client.playerData.duelId);
            if (client.playerData.duelId == 0)
            {
                client.playerInstance.DuelID.disable();
            }
            if (client.playerData.isDead || client.playerData.duelDeath)
            {
                client.playerInstance.IsDead.setValue(true);
            }

            // ok we set all our values - lets get the generated packet for us
            creationPacket =
                Store.world.objMan.GenerateCreationPacket(client.playerInstance, 0x0000, (byte) spawnIdCounter);
        }
    }

    #endregion
}