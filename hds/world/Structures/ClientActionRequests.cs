using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace hds
{
    /// <summary>7.6005 fixed records and bounded UTF-8 strings. Offsets include the opcode.</summary>
    public static class ClientActionRequests
    {
        public sealed class Petition
        {
            public uint Ticket;
            /// <summary>Null when <see cref="Chunked"/>: the text came first as 81 ab / 81 ac (long-string field 0).</summary>
            public string Text;
            public bool Cancel, Chunked;
        }
        /// <summary>
        /// 81 ae, CS Assist's Submit (client.dll 0x621b0720 builds it, 0x621ab980 lays it out): Category u32 at2,
        /// Subcategory u32 at6, the details pointer at0a, IsChunked at0c, IsBug at0d, then four embedded records
        /// (0x0e..0x82: the account, character and client details 0x621afc50 / 0x621adcc0 / 0x621add40 / 0x621adea0 fill)
        /// and their strings; the details string is written last (0x621acef0). Details of 300 UTF-8 bytes or more
        /// (0x6258e0a0) go first as long-string chunks and the pointer stays 0.
        /// </summary>
        public sealed class NewTicket
        {
            public uint Category, Subcategory;
            public string Text;
            public bool Chunked, Bug;
        }
        public const int NewTicketFixed = 0x82;
        public static NewTicket ParseNewTicket(byte[] body)
        {
            const int fixedBody = NewTicketFixed - 2;
            if (body == null || body.Length < fixedBody || body[10] > 1 || body[11] > 1) return null;
            var t = new NewTicket
            {
                Category = BitConverter.ToUInt32(body, 0), Subcategory = BitConverter.ToUInt32(body, 4),
                Chunked = body[10] != 0, Bug = body[11] != 0,
            };
            if (t.Chunked) return BitConverter.ToUInt16(body, 8) == 0 ? t : null;
            return ReadString(body, 8, fixedBody, 3500, out t.Text) ? t : null;
        }
        public sealed class StoredCompile
        {
            public uint Item;
            public ushort Slot;
            public byte Tool;
            public bool FromCrafting;
        }
        public sealed class Materialized
        {
            public byte Result = 1;
            public ushort Slot;
            public int BagCount, Remaining;
            public long Cash;
            public bool InfoCommitted;
        }
        // 6208375a..782: the in-world compiler writes the decoded GOID. Native LA can leave it zero.
        public static StoredCompile ParseStoredCompile(byte[] body) => body?.Length == 9 && body[6] == 0 && body[8] <= 1
            ? new StoredCompile { Item = BitConverter.ToUInt32(body, 0), Slot = BitConverter.ToUInt16(body, 4), Tool = body[7], FromCrafting = body[8] != 0 }
            : null;

        public static Petition ParsePetition(byte[] body)
        {
            if (body == null || body.Length < 8 || body[6] > 1 || body[7] > 1) return null;
            uint ticket = BitConverter.ToUInt32(body, 0);
            // A comment of 300 UTF-8 bytes or more (0x621ae1b0) went first as 81 ab / 81 ac; its pointer stays 0.
            if (body[6] == 1) return body.Length == 8 && BitConverter.ToUInt16(body, 4) == 0 && body[7] == 0 && ticket != 0
                ? new Petition { Ticket = ticket, Chunked = true } : null;
            if (body.Length == 8 && body[7] == 1 && BitConverter.ToUInt16(body, 4) == 0)
                return new Petition { Ticket = ticket, Text = "", Cancel = true };
            if (!ReadString(body, 4, 8, 3500, out string text)) return null;
            return new Petition { Ticket = ticket, Text = text, Cancel = body[7] != 0 };
        }

        public static bool ReadString(byte[] body, int pointer, int minimum, int maximum, out string text)
        {
            text = null;
            if (body == null || pointer < 0 || pointer + 2 > body.Length) return false;
            int at = BitConverter.ToUInt16(body, pointer) - 2;
            if (at < minimum || at + 2 > body.Length) return false;
            int size = BitConverter.ToUInt16(body, at);
            if (size < 1 || size > maximum + 1 || at + 2 + size != body.Length || body[at + 1 + size] != 0) return false;
            try { text = new UTF8Encoding(false, true).GetString(body, at + 2, size - 1); }
            catch (DecoderFallbackException) { return false; }
            return !text.Contains('\0');
        }

        public static bool TrustedGm(uint charId, string configuredIds) => charId != 0 &&
            (configuredIds ?? "").Split(',').Any(s => uint.TryParse(s.Trim(), out uint id) && id == charId);

        public static byte[] Echo(byte[] body)
        {
            if (body?.Length != 4) return null;
            return new byte[] { 0x81, 0x4d }.Concat(body).ToArray();
        }

        public static byte[] Packet(byte opcode, int length)
        {
            var bytes = new byte[length]; bytes[0] = 0x81; bytes[1] = opcode; return bytes;
        }
        public static void U32(byte[] bytes, int at, uint value) => BitConverter.GetBytes(value).CopyTo(bytes, at);
        public static void U16(byte[] bytes, int at, ushort value) => BitConverter.GetBytes(value).CopyTo(bytes, at);
        public static byte[] String(byte[] frame, int pointer, string value, int relativeBase = 0)
        {
            byte[] text = Encoding.UTF8.GetBytes(value ?? "");
            U16(frame, pointer, checked((ushort)(frame.Length - relativeBase)));
            var result = new byte[frame.Length + text.Length + 3];
            frame.CopyTo(result, 0); U16(result, frame.Length, checked((ushort)(text.Length + 1)));
            text.CopyTo(result, frame.Length + 2); return result;
        }
    }
}
