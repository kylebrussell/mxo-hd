using System;
using System.Text;

namespace hds
{
    /// <summary>One connection's pending fields for the next 81 e5.</summary>
    internal sealed class MailDraftUpload
    {
        internal const int FieldCount = 4;
        private const int MaxFieldBytes = ushort.MaxValue; // mail.body is TEXT
        private const int LifetimeMs = 30_000;
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        private readonly int worldGeneration;
        private readonly long deadline = Environment.TickCount64 + LifetimeMs;
        private readonly Field[] fields = new Field[FieldCount];
        private Field active;

        private sealed class Field
        {
            internal readonly byte[] Bytes;
            internal readonly int ChunkSize;
            internal int Written;
            internal bool Invalid;

            internal Field(int length, int chunkSize)
            {
                Bytes = new byte[length];
                ChunkSize = chunkSize;
            }
        }

        internal MailDraftUpload(int generation) => worldGeneration = generation;

        internal bool IsCurrent(int generation) =>
            generation == worldGeneration && Environment.TickCount64 <= deadline;

        internal void Begin(MailRequests.ChunkHeader header)
        {
            active = null;
            if (header.Index >= FieldCount) return;
            fields[header.Index] = null;
            if (header.TotalLength <= MaxFieldBytes && header.ChunkSize > 0 && header.ChunkSize <= MaxFieldBytes)
                fields[header.Index] = active = new Field((int)header.TotalLength, (int)header.ChunkSize);
        }

        internal void Append(byte[] bytes)
        {
            if (active == null || active.Invalid) return;
            if (bytes == null || bytes.Length == 0 || bytes.Length > active.ChunkSize ||
                bytes.Length > active.Bytes.Length - active.Written)
            {
                active.Invalid = true;
                return;
            }
            bytes.CopyTo(active.Bytes, active.Written);
            active.Written += bytes.Length;
        }

        internal bool TryRead(int index, out string value)
        {
            value = "";
            Field field = fields[index];
            if (field == null || field.Invalid || field.Written != field.Bytes.Length) return false;
            int length = field.Written;
            if (length > 0 && field.Bytes[length - 1] == 0) length--;
            if (field.Bytes.AsSpan(0, length).Contains((byte)0)) return false;
            try
            {
                value = Utf8.GetString(field.Bytes, 0, length);
                return true;
            }
            catch (DecoderFallbackException)
            {
                return false;
            }
        }
    }
}
