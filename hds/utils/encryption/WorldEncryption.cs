using System;
using System.Buffers;
using System.Buffers.Binary;
using System.Collections;
using System.Security.Cryptography;

namespace hds
{
    public class WorldEncryption : IWorldEncryption
    {
        public byte[] TF_Key = { 0x6C, 0xAB, 0x8E, 0xCC, 0xE7, 0x3C, 0x22, 0x47, 0xDB, 0xEB, 0xDE, 0x1A, 0xA8, 0xE7, 0x5F, 0xB8 };
        public byte[] IV = { 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30 };
        
        private Crc32 crc32;
        private MxoTwofish tf;

        // Per-thread CSPRNG IV pool: refills 256 x 16-byte fresh IVs per OS RandomNumberGenerator.Fill syscall
        // so outbound datagrams keep fresh CSPRNG IVs (never reused, IV[4] != 0) without per-packet kernel transitions.
        private const int IvPoolSize = 4096;
        [ThreadStatic] private static byte[] threadIvPool;
        [ThreadStatic] private static int threadIvOffset;

        private static void FillSecureIv(Span<byte> destination)
        {
            byte[] pool = threadIvPool;
            int offset = threadIvOffset;
            if (pool == null)
            {
                pool = new byte[IvPoolSize];
                threadIvPool = pool;
                offset = IvPoolSize;
            }
            if (offset + 16 > IvPoolSize)
            {
                RandomNumberGenerator.Fill(pool);
                offset = 0;
            }
            pool.AsSpan(offset, 16).CopyTo(destination);
            threadIvOffset = offset + 16;

            // Stock client.dll's CThreadedUDPDriver::GetPacket (0x623C096F..0x623C098A) checks raw_packet[5] == 0
            // without checking (raw_packet[0] & 1) == 0, calls HandleDriverPacket (which returns false for 0x01
            // encrypted datagrams), and then unconditionally drops the packet. On an encrypted packet (0x01 +
            // 16-byte IV + ciphertext), raw_packet[5] is IV[4].
            if (destination[4] == 0)
            {
                destination[4] = (byte)(1 + RandomNumberGenerator.GetInt32(255));
            }
        }

        public WorldEncryption()
        {
            InitCrypto();
        }

        /// <summary>A session under its own key: the one margin generated for this login (MarginEncryption.ForNewSession).</summary>
        public WorldEncryption(byte[] sessionKey)
        {
            if (sessionKey == null || sessionKey.Length != 16) throw new ArgumentException("A session key is 16 bytes.", nameof(sessionKey));
            TF_Key = (byte[])sessionKey.Clone();
            InitCrypto();
        }

        public void InitCrypto()
        {
            crc32 = new Crc32();
            tf = new MxoTwofish();
            tf.SetIV(IV);
            tf.SetKey(TF_Key);
        }
        
        public byte[] encrypt(byte[] plainData, int length, ushort pss, ushort cseq, ushort sseq)
        {
            int payloadLen = plainData.Length;
            int bodyLen = 10 + payloadLen;
            int totalWithoutPad = 4 + bodyLen;
            int padding = 16 - (totalWithoutPad % 16);
            int paddedLen = totalWithoutPad + padding;

            byte[] workBuf = ArrayPool<byte>.Shared.Rent(paddedLen);
            try
            {
                Buffer.BlockCopy(plainData, 0, workBuf, 14, payloadLen);
                byte[] wire = new byte[1 + 16 + paddedLen];
                EncryptPreparedWorkBuffer(workBuf, payloadLen, pss, cseq, sseq, wire);
                return wire;
            }
            finally
            {
                ArrayPool<byte>.Shared.Return(workBuf);
            }
        }

        /// <summary>
        /// Computes the exact encrypted wire length (1 header + 16 IV + PKCS7-padded ciphertext) for a plaintext
        /// payload of <paramref name="payloadLen"/> bytes.
        /// </summary>
        internal static int ComputeWireLength(int payloadLen)
        {
            int totalWithoutPad = 14 + payloadLen;
            int padding = 16 - (totalWithoutPad & 15);
            return 17 + totalWithoutPad + padding;
        }

        /// <summary>
        /// Encrypts a plaintext payload already serialized into <paramref name="workBuf"/> starting at offset 14
        /// (with at least 14 + payloadLen + 16 bytes capacity) into caller-provided <paramref name="wireBuf"/>
        /// (with at least <see cref="ComputeWireLength"/> bytes capacity). Zero allocations.
        /// </summary>
        internal void EncryptFromWorkBuffer(byte[] workBuf, int payloadLen, ushort pss, ushort cseq, ushort sseq,
            byte[] wireBuf, out int wireLength)
        {
            wireLength = ComputeWireLength(payloadLen);
            EncryptPreparedWorkBuffer(workBuf, payloadLen, pss, cseq, sseq, wireBuf);
        }

        /// <summary>
        /// Encrypts a plaintext payload already serialized into <paramref name="workBuf"/> starting at offset 14
        /// (with at least 14 + payloadLen + 16 bytes capacity) into a rented ArrayPool wire buffer. Caller must
        /// return <paramref name="wireBuf"/> to <see cref="ArrayPool{T}.Shared"/> after synchronous send.
        /// </summary>
        internal void EncryptFromWorkBuffer(byte[] workBuf, int payloadLen, ushort pss, ushort cseq, ushort sseq,
            out byte[] wireBuf, out int wireLength)
        {
            wireLength = ComputeWireLength(payloadLen);
            wireBuf = ArrayPool<byte>.Shared.Rent(wireLength);
            EncryptPreparedWorkBuffer(workBuf, payloadLen, pss, cseq, sseq, wireBuf);
        }

        private void EncryptPreparedWorkBuffer(byte[] workBuf, int payloadLen, ushort pss, ushort cseq, ushort sseq, byte[] wire)
        {
            int bodyLen = 10 + payloadLen;
            int totalWithoutPad = 4 + bodyLen;
            int padding = 16 - (totalWithoutPad & 15);
            int paddedLen = totalWithoutPad + padding;

            UInt32 seqValue = ((uint)pss << 24) | ((uint)cseq << 12) | sseq;
            UInt32 unixTime = (UInt32)DateTimeOffset.UtcNow.ToUnixTimeSeconds();

            BinaryPrimitives.WriteUInt16LittleEndian(workBuf.AsSpan(4, 2), (UInt16)(payloadLen + 4));
            BinaryPrimitives.WriteUInt32LittleEndian(workBuf.AsSpan(6, 4), unixTime);
            BinaryPrimitives.WriteUInt32BigEndian(workBuf.AsSpan(10, 4), seqValue);

            UInt32 crc = crc32.checksum(workBuf, 4, bodyLen);
            BinaryPrimitives.WriteUInt32LittleEndian(workBuf.AsSpan(0, 4), crc);
            workBuf.AsSpan(totalWithoutPad, padding).Fill((byte)padding);

            wire[0] = 0x01;
            FillSecureIv(wire.AsSpan(1, 16));

            // MxoTwofish.Encrypt uses stateless local-register CBC IV state, so encrypt and decrypt run concurrently lock-free.
            tf.Encrypt(wire, 1, workBuf, 0, wire, 17, paddedLen);
        }

        public ArrayList decrypt(byte[] encryptedData, int length)
        {
            if (!TryDecrypt(encryptedData, length, out byte[] payload, out ushort pss, out ushort cseq, out ushort sseq, stripTimedHeader: false))
            {
                return null;
            }

            ArrayList response = new ArrayList(4);
            response.Add(payload);
            response.Add(pss);
            response.Add(cseq);
            response.Add(sseq);
            return response;
        }

        /// <summary>
        /// Zero-allocation decrypt directly into caller-supplied <paramref name="destination"/> (must have length &gt;=
        /// <paramref name="length"/> - 17). On success, the plaintext payload occupies <c>destination[0..payloadLength]</c>.
        /// </summary>
        internal bool TryDecryptInto(byte[] encryptedData, int length, byte[] destination, out int payloadLength,
            out ushort pss, out ushort cseq, out ushort sseq, bool stripTimedHeader = false)
        {
            payloadLength = 0;
            pss = 0;
            cseq = 0;
            sseq = 0;
            if (encryptedData == null || destination == null || length < 33 || length > encryptedData.Length || ((length - 17) & 15) != 0)
            {
                return false;
            }

            int cipherLen = length - 17;
            if (destination.Length < cipherLen)
            {
                return false;
            }

            // MxoTwofish.Decrypt uses stateless local-register CBC IV state, so decrypt runs concurrently with flush encrypt.
            tf.Decrypt(encryptedData, 1, encryptedData, 17, destination, 0, cipherLen);

            UInt32 crc32fromPacket = BinaryPrimitives.ReadUInt32LittleEndian(destination.AsSpan(0, 4));
            UInt16 packetSize = BinaryPrimitives.ReadUInt16LittleEndian(destination.AsSpan(4, 2));
            int decryptionLen = packetSize - 4 + 10;

            // A corrupt or foreign datagram can declare a length past the end of the buffer; reading it used to
            // throw inside the receive callback and take the whole server down.
            if (packetSize < 4 || decryptionLen > cipherLen - 4)
            {
                Output.WriteLine("Dropping packet: declared length " + decryptionLen + " exceeds " + (cipherLen - 4) + " bytes");
                return false;
            }

            UInt32 crc32plainDataToCompare = crc32.checksum(destination, 4, decryptionLen);
            if (crc32plainDataToCompare != crc32fromPacket)
            {
                byte[] crcFromBytes = NumericalUtils.uint32ToByteArray(crc32fromPacket, 1);
                byte[] crcGenBytes = NumericalUtils.uint32ToByteArray(crc32plainDataToCompare, 1);
                Output.WriteLine("Dropping packet: CRC didn't match (from packet: " + StringUtils.bytesToString(crcFromBytes) + " generated: " + StringUtils.bytesToString(crcGenBytes) + ") wire " + length +
                                 " bytes, decrypted head " + StringUtils.bytesToString(ArraySegmentCopy(destination, Math.Min(32, cipherLen))) +
                                 " wire head " + StringUtils.bytesToString(ArraySegmentCopy(encryptedData, Math.Min(24, length))));
                return false;
            }

            UInt32 seqValues = BinaryPrimitives.ReadUInt32BigEndian(destination.AsSpan(10, 4));
            cseq = (UInt16)(seqValues & 0xFFF);
            sseq = (UInt16)((seqValues >> 12) & 0xFFF);
            pss = (ushort)((seqValues >> 24) & 0xFF);

            int rawPayloadLen = packetSize - 4;
            if (stripTimedHeader && rawPayloadLen >= 5 && destination[14] == 0x82)
            {
                payloadLength = rawPayloadLen - 4;
                destination[0] = 0x02;
                destination.AsSpan(19, rawPayloadLen - 5).CopyTo(destination.AsSpan(1, rawPayloadLen - 5));
            }
            else
            {
                payloadLength = rawPayloadLen;
                destination.AsSpan(14, rawPayloadLen).CopyTo(destination.AsSpan(0, rawPayloadLen));
            }
            return true;
        }

        internal bool TryDecrypt(byte[] encryptedData, int length, out byte[] payload, out ushort pss, out ushort cseq, out ushort sseq, bool stripTimedHeader = false)
        {
            payload = null;
            pss = 0;
            cseq = 0;
            sseq = 0;
            if (encryptedData == null || length < 33 || length > encryptedData.Length || ((length - 17) & 15) != 0)
            {
                return false;
            }

            int cipherLen = length - 17;
            byte[] workBuf = ArrayPool<byte>.Shared.Rent(cipherLen);
            try
            {
                if (!TryDecryptInto(encryptedData, length, workBuf, out int payloadLength, out pss, out cseq, out sseq, stripTimedHeader))
                {
                    return false;
                }
                payload = new byte[payloadLength];
                Buffer.BlockCopy(workBuf, 0, payload, 0, payloadLength);
                return true;
            }
            finally
            {
                ArrayPool<byte>.Shared.Return(workBuf);
            }
        }

        private static byte[] ArraySegmentCopy(byte[] source, int count)
        {
            byte[] result = new byte[Math.Min(count, source.Length)];
            Array.Copy(source, result, result.Length);
            return result;
        }

        public byte[] getPaddedBytes(byte[] packet)
        {
            int totalLength = packet.Length + 4;
            int padding = 16 - (totalLength % 16);
            
            int i = 0;
            byte[] padded = new byte[padding];
           
            for (i = 0; i < padding; i++)
            {
                padded[i] += (byte)padding;
            }
            return padded;
        }
    }
}