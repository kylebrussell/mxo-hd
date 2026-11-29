using System;
using System.Buffers.Binary;
using System.Collections.Generic;

namespace hds
{
    /// <summary>
    /// The state part of a client's update of its own view: <c>&lt;flags&gt; [b20] [action] [yaw] [x y z]</c>.
    /// The flag byte is a bitmask; each set bit adds a field, in this order:
    /// 0x20 the animation counter echoed back (u8), 0x02 action (u8), 0x04 yaw (u8), 0x08 position (3 x f32 LE).
    /// The server's own updates use the same order with a longer 0x20 field (an animation block, see AnimationPackets);
    /// the client echoes that block's counter, as retail clients did (ProxyM2_m2_packets: <c>01 28 08 &lt;pos&gt;</c>
    /// after the server's <c>01 28 08 40 13 ...</c>), and retail's <c>22 01 98</c>, <c>22 02 98</c>, <c>22 03 74</c>
    /// count up in the first byte.
    /// Seen from the 7.6005 client while walking, turning and strafing (02, 04, 06, 08, 0a, 26) and in
    /// the retail captures under research/ (also 0c, 0e, 20, 22, 24, 2a, 2c, 2e). Bits 0x01, 0x10, 0x40
    /// and 0x80 carry fields whose layout isn't known, so updates using them are not parsed.
    /// </summary>
    public sealed class SelfViewUpdate
    {
        public const byte FlagAction = 0x02;
        public const byte FlagYaw = 0x04;
        public const byte FlagPosition = 0x08;
        public const byte Flag20 = 0x20;
        public const byte KnownFlags = FlagAction | FlagYaw | FlagPosition | Flag20;

        public byte Flags { get; private set; }
        public byte? Action { get; private set; }
        public byte? Yaw { get; private set; }
        public byte? Unknown20 { get; private set; }
        public bool HasPosition { get; private set; }
        public float X { get; private set; }
        public float Y { get; private set; }
        public float Z { get; private set; }

        // NAV coordinates and placement pivots are signed world-unit integers. Keep the packet boundary
        // parseable when an animation echo sends a position outside that representable space.
        internal bool PositionInWorldUnits => FitsWorldUnit(X) && FitsWorldUnit(Y) && FitsWorldUnit(Z);

        private static bool FitsWorldUnit(double coordinate) => coordinate >= int.MinValue && coordinate <= int.MaxValue;

        /// <summary>Offset of the flag byte.</summary>
        public int Start { get; private set; }

        /// <summary>Offset just past the last field.</summary>
        public int End { get; private set; }

        /// <summary>
        /// Parses the state fields whose flag byte is at <paramref name="offset"/>. Returns false for
        /// flags with fields of unknown layout or when the data is cut short.
        /// </summary>
        public static bool TryParse(byte[] buffer, int offset, out SelfViewUpdate update)
        {
            update = null;
            if (buffer == null || offset < 0 || offset >= buffer.Length)
            {
                return false;
            }

            byte flags = buffer[offset];
            if ((flags & ~KnownFlags) != 0)
            {
                return false;
            }

            var result = new SelfViewUpdate { Flags = flags, Start = offset };
            int pos = offset + 1;

            if ((flags & Flag20) != 0)
            {
                if (pos + 1 > buffer.Length) return false;
                result.Unknown20 = buffer[pos++];
            }

            if ((flags & FlagAction) != 0)
            {
                if (pos + 1 > buffer.Length) return false;
                result.Action = buffer[pos++];
            }

            if ((flags & FlagYaw) != 0)
            {
                if (pos + 1 > buffer.Length) return false;
                result.Yaw = buffer[pos++];
            }

            if ((flags & FlagPosition) != 0)
            {
                if (pos + 12 > buffer.Length) return false;
                result.X = ReadSingle(buffer, pos);
                result.Y = ReadSingle(buffer, pos + 4);
                result.Z = ReadSingle(buffer, pos + 8);
                result.HasPosition = true;
                pos += 12;
            }

            result.End = pos;
            update = result;
            return true;
        }

        /// <summary>
        /// The update as other players' views receive it: <c>01 &lt;flags&gt; &lt;fields&gt;</c>, the same layout
        /// (retail entries for other players look like <c>&lt;view&gt; 01 0a 3e &lt;x y z&gt;</c>), less the echoed counter:
        /// to another client bit 0x20 starts an animation block, so a lone counter byte would be read as one. Null when
        /// nothing is left.
        /// </summary>
        public byte[] ToForwardedUpdate(byte[] buffer)
        {
            byte forwardedFlags = (byte)(Flags & ~Flag20);
            if (forwardedFlags == 0) return null;
            int from = Start + 1 + (Unknown20.HasValue ? 1 : 0);
            int payloadLen = End - from;
            byte[] update = new byte[2 + payloadLen];
            update[0] = SelfViewEntry.PartState;
            update[1] = forwardedFlags;
            if (payloadLen > 0) Buffer.BlockCopy(buffer, from, update, 2, payloadLen);
            return update;
        }

        private static float ReadSingle(byte[] buffer, int pos) =>
            BinaryPrimitives.ReadSingleLittleEndian(buffer.AsSpan(pos, 4));
    }

    /// <summary>
    /// One entry for the player's own view (view id 2) in a client protocol 03 section, starting at the
    /// sub-view byte. The sub-view byte is a bitmask of the parts that follow, in order:
    /// 0x01 a <see cref="SelfViewUpdate"/>, 0x02 the real names (<c>60 &lt;len&gt; last &lt;len&gt; first</c>,
    /// sent once after the self-spawn). The client can send both at once (sub-view 03).
    /// </summary>
    public sealed class SelfViewEntry
    {
        public const byte PartState = 0x01;
        public const byte PartNames = 0x02;
        public const byte NamesFlags = 0x60;

        public byte SubView { get; private set; }
        public SelfViewUpdate State { get; private set; }
        public byte[] LastName { get; private set; }
        public byte[] FirstName { get; private set; }

        /// <summary>Offset of the sub-view byte.</summary>
        public int Start { get; private set; }

        /// <summary>Offset just past the entry, where the next view id (00 00 ends the list) starts.</summary>
        public int End { get; private set; }

        /// <summary>
        /// Parses the entry at <paramref name="offset"/>. Fails, with a reason for the log, when a part's
        /// layout isn't known or when the entry isn't followed by another view id or the end of the packet:
        /// a wrong guess about a field's length must not be applied as a position.
        /// </summary>
        public static bool TryParse(byte[] buffer, int offset, out SelfViewEntry entry, out string failure)
        {
            entry = null;
            failure = null;
            if (buffer == null || offset < 0 || offset >= buffer.Length)
            {
                failure = "no data";
                return false;
            }

            byte subView = buffer[offset];
            if (subView == 0 || (subView & ~(PartState | PartNames)) != 0)
            {
                failure = "unknown sub-view " + subView.ToString("x2");
                return false;
            }

            var result = new SelfViewEntry { SubView = subView, Start = offset };
            int pos = offset + 1;

            if ((subView & PartState) != 0)
            {
                if (!SelfViewUpdate.TryParse(buffer, pos, out SelfViewUpdate state))
                {
                    failure = "state flags " + (pos < buffer.Length ? buffer[pos].ToString("x2") : "missing");
                    return false;
                }
                result.State = state;
                pos = state.End;
            }

            if ((subView & PartNames) != 0)
            {
                if (pos >= buffer.Length || buffer[pos] != NamesFlags)
                {
                    failure = "name flags " + (pos < buffer.Length ? buffer[pos].ToString("x2") : "missing");
                    return false;
                }
                pos++;
                result.LastName = ReadPrefixed(buffer, ref pos);
                result.FirstName = result.LastName == null ? null : ReadPrefixed(buffer, ref pos);
                if (result.FirstName == null)
                {
                    failure = "names cut short";
                    return false;
                }
            }

            // Another view id must follow (or the packet ends here); anything else means a field length
            // above was wrong.
            if (pos != buffer.Length)
            {
                if (pos + 2 > buffer.Length)
                {
                    failure = "trailing byte after entry";
                    return false;
                }
                int nextView = buffer[pos] | (buffer[pos + 1] << 8);
                if (nextView != 0 && nextView != 2)
                {
                    failure = "unexpected bytes after entry";
                    return false;
                }
            }

            result.End = pos;
            entry = result;
            return true;
        }

        /// <summary>
        /// Zero-allocation value-type parser for the hot inbound movement path (<see cref="PlayerCharacter.parseAutoView"/>).
        /// Produces identical validation and field values to <see cref="TryParse(byte[], int, out SelfViewEntry, out string)"/>
        /// without allocating <see cref="SelfViewEntry"/> or <see cref="SelfViewUpdate"/> heap objects.
        /// </summary>
        internal static bool TryParseValue(byte[] buffer, int offset, out SelfViewEntryValue entry, out string failure) =>
            TryParseValue(buffer, offset, buffer?.Length ?? 0, out entry, out failure);

        internal static bool TryParseValue(byte[] buffer, int offset, int endOffset, out SelfViewEntryValue entry, out string failure)
        {
            entry = default;
            failure = null;
            if (buffer == null || endOffset < 0 || endOffset > buffer.Length || offset < 0 || offset >= endOffset)
            {
                failure = "no data";
                return false;
            }

            byte subView = buffer[offset];
            if (subView == 0 || (subView & ~(PartState | PartNames)) != 0)
            {
                failure = "unknown sub-view " + subView.ToString("x2");
                return false;
            }

            int pos = offset + 1;
            bool hasState = false;
            SelfViewUpdateValue state = default;

            if ((subView & PartState) != 0)
            {
                if (!SelfViewUpdateValue.TryParse(buffer, pos, endOffset, out state))
                {
                    failure = "state flags " + (pos < endOffset ? buffer[pos].ToString("x2") : "missing");
                    return false;
                }
                hasState = true;
                pos = state.End;
            }

            byte[] lastName = null;
            byte[] firstName = null;
            if ((subView & PartNames) != 0)
            {
                if (pos >= endOffset || buffer[pos] != NamesFlags)
                {
                    failure = "name flags " + (pos < endOffset ? buffer[pos].ToString("x2") : "missing");
                    return false;
                }
                pos++;
                lastName = ReadPrefixed(buffer, ref pos, endOffset);
                firstName = lastName == null ? null : ReadPrefixed(buffer, ref pos, endOffset);
                if (firstName == null)
                {
                    failure = "names cut short";
                    return false;
                }
            }

            if (pos != endOffset)
            {
                if (pos + 2 > endOffset)
                {
                    failure = "trailing byte after entry";
                    return false;
                }
                int nextView = buffer[pos] | (buffer[pos + 1] << 8);
                if (nextView != 0 && nextView != 2)
                {
                    failure = "unexpected bytes after entry";
                    return false;
                }
            }

            entry = new SelfViewEntryValue(subView, hasState, state, lastName, firstName, offset, pos);
            return true;
        }

        private static byte[] ReadPrefixed(byte[] buffer, ref int pos) => ReadPrefixed(buffer, ref pos, buffer.Length);

        private static byte[] ReadPrefixed(byte[] buffer, ref int pos, int endOffset)
        {
            if (pos >= endOffset)
            {
                return null;
            }
            int length = buffer[pos];
            if (pos + 1 + length > endOffset)
            {
                return null;
            }
            byte[] value = new byte[length];
            Array.Copy(buffer, pos + 1, value, 0, length);
            pos += 1 + length;
            return value;
        }
    }

    internal readonly struct SelfViewUpdateValue
    {
        public readonly byte Flags;
        public readonly bool HasAction;
        public readonly byte Action;
        public readonly bool HasYaw;
        public readonly byte Yaw;
        public readonly bool HasPosition;
        public readonly float X;
        public readonly float Y;
        public readonly float Z;
        public readonly int End;

        public SelfViewUpdateValue(byte flags, bool hasAction, byte action, bool hasYaw, byte yaw, bool hasPosition, float x, float y, float z, int end)
        {
            Flags = flags;
            HasAction = hasAction;
            Action = action;
            HasYaw = hasYaw;
            Yaw = yaw;
            HasPosition = hasPosition;
            X = x;
            Y = y;
            Z = z;
            End = end;
        }

        public bool PositionInWorldUnits => FitsWorldUnit(X) && FitsWorldUnit(Y) && FitsWorldUnit(Z);

        private static bool FitsWorldUnit(double coordinate) => coordinate >= int.MinValue && coordinate <= int.MaxValue;

        public static bool TryParse(byte[] buffer, int offset, out SelfViewUpdateValue update) =>
            TryParse(buffer, offset, buffer?.Length ?? 0, out update);

        public static bool TryParse(byte[] buffer, int offset, int endOffset, out SelfViewUpdateValue update)
        {
            update = default;
            if (buffer == null || endOffset < 0 || endOffset > buffer.Length || offset < 0 || offset >= endOffset)
            {
                return false;
            }

            byte flags = buffer[offset];
            if ((flags & ~SelfViewUpdate.KnownFlags) != 0)
            {
                return false;
            }

            int pos = offset + 1;
            if ((flags & SelfViewUpdate.Flag20) != 0)
            {
                if (pos + 1 > endOffset) return false;
                pos++;
            }

            bool hasAction = false;
            byte action = 0;
            if ((flags & SelfViewUpdate.FlagAction) != 0)
            {
                if (pos + 1 > endOffset) return false;
                hasAction = true;
                action = buffer[pos++];
            }

            bool hasYaw = false;
            byte yaw = 0;
            if ((flags & SelfViewUpdate.FlagYaw) != 0)
            {
                if (pos + 1 > endOffset) return false;
                hasYaw = true;
                yaw = buffer[pos++];
            }

            bool hasPosition = false;
            float x = 0f, y = 0f, z = 0f;
            if ((flags & SelfViewUpdate.FlagPosition) != 0)
            {
                if (pos + 12 > endOffset) return false;
                ReadOnlySpan<byte> span = buffer.AsSpan(pos, 12);
                x = BinaryPrimitives.ReadSingleLittleEndian(span.Slice(0, 4));
                y = BinaryPrimitives.ReadSingleLittleEndian(span.Slice(4, 4));
                z = BinaryPrimitives.ReadSingleLittleEndian(span.Slice(8, 4));
                hasPosition = true;
                pos += 12;
            }

            update = new SelfViewUpdateValue(flags, hasAction, action, hasYaw, yaw, hasPosition, x, y, z, pos);
            return true;
        }
    }

    internal readonly struct SelfViewEntryValue
    {
        public readonly byte SubView;
        public readonly bool HasState;
        public readonly SelfViewUpdateValue State;
        public readonly byte[] LastName;
        public readonly byte[] FirstName;
        public readonly int Start;
        public readonly int End;

        public SelfViewEntryValue(byte subView, bool hasState, SelfViewUpdateValue state, byte[] lastName, byte[] firstName, int start, int end)
        {
            SubView = subView;
            HasState = hasState;
            State = state;
            LastName = lastName;
            FirstName = firstName;
            Start = start;
            End = end;
        }
    }
}
