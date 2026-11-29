
using System;
using System.Buffers.Binary;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace hds
{
	public class Crc32
	{
		// Slicing-by-8 IEEE 802.3 CRC32 tables (8 x 256 uint = 8 KB L1-resident):
		// processes 8 payload bytes per iteration instead of 1, bit-for-bit identical to byte-by-byte.
		private static readonly uint[][] Tables = BuildTables();
		private static readonly uint[] T0 = Tables[0];
		private static readonly uint[] T1 = Tables[1];
		private static readonly uint[] T2 = Tables[2];
		private static readonly uint[] T3 = Tables[3];
		private static readonly uint[] T4 = Tables[4];
		private static readonly uint[] T5 = Tables[5];
		private static readonly uint[] T6 = Tables[6];
		private static readonly uint[] T7 = Tables[7];

		public Crc32(){
		}
		
		public byte[] checksumB(byte[]block, int reversed){
			UInt32 temp = checksum(block);
			return NumericalUtils.uint32ToByteArray(temp,reversed);
		}
		
		public UInt32 checksum(byte[] block){
			return checksum(block, 0, block.Length);
		}

		public UInt32 checksum(byte[] block, int offset, int length){
			if (block == null) throw new ArgumentNullException(nameof(block));
			if ((uint)offset > (uint)block.Length || (uint)length > (uint)(block.Length - offset))
				throw new ArgumentOutOfRangeException(nameof(length));

			uint crc = 0xFFFFFFFFu;
			int i = offset;
			int end = offset + length;
			ref uint t0Ref = ref MemoryMarshal.GetArrayDataReference(T0);
			ref uint t1Ref = ref MemoryMarshal.GetArrayDataReference(T1);
			ref uint t2Ref = ref MemoryMarshal.GetArrayDataReference(T2);
			ref uint t3Ref = ref MemoryMarshal.GetArrayDataReference(T3);
			ref uint t4Ref = ref MemoryMarshal.GetArrayDataReference(T4);
			ref uint t5Ref = ref MemoryMarshal.GetArrayDataReference(T5);
			ref uint t6Ref = ref MemoryMarshal.GetArrayDataReference(T6);
			ref uint t7Ref = ref MemoryMarshal.GetArrayDataReference(T7);
			ref byte bRef = ref MemoryMarshal.GetArrayDataReference(block);
			bool le = BitConverter.IsLittleEndian;

			while (i + 8 <= end){
				uint lo, hi;
				if (le){
					lo = Unsafe.ReadUnaligned<uint>(ref Unsafe.Add(ref bRef, i)) ^ crc;
					hi = Unsafe.ReadUnaligned<uint>(ref Unsafe.Add(ref bRef, i + 4));
				}
				else{
					ReadOnlySpan<byte> span = block;
					lo = BinaryPrimitives.ReadUInt32LittleEndian(span.Slice(i, 4)) ^ crc;
					hi = BinaryPrimitives.ReadUInt32LittleEndian(span.Slice(i + 4, 4));
				}
				crc = Unsafe.Add(ref t7Ref, (int)(lo & 0xFF)) ^
				      Unsafe.Add(ref t6Ref, (int)((lo >> 8) & 0xFF)) ^
				      Unsafe.Add(ref t5Ref, (int)((lo >> 16) & 0xFF)) ^
				      Unsafe.Add(ref t4Ref, (int)(lo >> 24)) ^
				      Unsafe.Add(ref t3Ref, (int)(hi & 0xFF)) ^
				      Unsafe.Add(ref t2Ref, (int)((hi >> 8) & 0xFF)) ^
				      Unsafe.Add(ref t1Ref, (int)((hi >> 16) & 0xFF)) ^
				      Unsafe.Add(ref t0Ref, (int)(hi >> 24));
				i += 8;
			}

			while (i < end){
				crc = (crc >> 8) ^ Unsafe.Add(ref t0Ref, (int)((crc ^ Unsafe.Add(ref bRef, i)) & 0xFF));
				i++;
			}
			return crc ^ 0xFFFFFFFFu;
		}

		private static uint[][] BuildTables(){
			uint[][] tables = new uint[8][];
			uint[] t0 = new uint[256];
			const uint poly = 0xEDB88320u;
			for (int i = 0; i < 256; i++){
				uint crc = (uint)i;
				for (int j = 8; j > 0; j--){
					if ((crc & 1) == 1){
						crc = (crc >> 1) ^ poly;
					}
					else{
						crc >>= 1;
					}
				}
				t0[i] = crc;
			}
			tables[0] = t0;

			for (int s = 1; s < 8; s++){
				uint[] prev = tables[s - 1];
				uint[] cur = new uint[256];
				for (int i = 0; i < 256; i++){
					uint c = prev[i];
					cur[i] = (c >> 8) ^ t0[c & 0xFF];
				}
				tables[s] = cur;
			}
			return tables;
		}
		
		public void generateTable(){
		}
		
		
	}
}
