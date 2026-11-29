using System.Security.Cryptography;
using System.Threading;
using ManyMonkeys.Cryptography;


namespace hds
{
    public class MxoTwofish
    {
        private readonly Twofish tf;
        private readonly object initLock = new object();
        private TwofishEncryption cachedCipher;
        private byte[] currentKey;
        private byte[] currentIv;
        private volatile bool keyDirty = true;

        public MxoTwofish()
        {
            tf = new Twofish();
            tf.Mode = CipherMode.CBC;
            tf.Padding = PaddingMode.PKCS7;
            tf.KeySize = 128;
            tf.BlockSize = 128;
        }

        public void SetIV(byte[] iv)
        {
            currentIv = iv;
        }

        public void SetKey(byte[] key)
        {
            lock (initLock)
            {
                currentKey = key;
                byte[] k = currentKey ?? tf.Key;
                byte[] iv = currentIv ?? tf.IV;
                int keyBits = k.Length * 8;
                var built = new TwofishEncryption(keyBits, ref k, ref iv, CipherMode.CBC,
                    TwofishBase.EncryptionDirection.Encrypting);
                Volatile.Write(ref cachedCipher, built);
                keyDirty = false;
            }
        }

        private TwofishEncryption EnsureCipher()
        {
            TwofishEncryption cipher = Volatile.Read(ref cachedCipher);
            if (!keyDirty && cipher != null)
            {
                return cipher;
            }
            lock (initLock)
            {
                cipher = cachedCipher;
                if (keyDirty || cipher == null)
                {
                    byte[] key = currentKey ?? tf.Key;
                    byte[] iv = currentIv ?? tf.IV;
                    int keyBits = key.Length * 8;
                    cipher = new TwofishEncryption(keyBits, ref key, ref iv, CipherMode.CBC,
                        TwofishBase.EncryptionDirection.Encrypting);
                    Volatile.Write(ref cachedCipher, cipher);
                    keyDirty = false;
                }
                return cipher;
            }
        }

        public void Encrypt(byte[] plainData, byte[] destination)
        {
            TwofishEncryption cipher = EnsureCipher();
            byte[] iv = currentIv ?? tf.IV;
            cipher.EncryptBlocksCbc(iv, 0, plainData, 0, destination, 0, plainData.Length);
        }

        internal void Encrypt(byte[] iv, int ivOffset, byte[] plainData, int srcOffset, byte[] destination, int dstOffset, int length)
        {
            TwofishEncryption cipher = EnsureCipher();
            cipher.EncryptBlocksCbc(iv, ivOffset, plainData, srcOffset, destination, dstOffset, length);
        }

        public void Decrypt(byte[] criptedData, byte[] destination)
        {
            TwofishEncryption cipher = EnsureCipher();
            byte[] iv = currentIv ?? tf.IV;
            cipher.DecryptBlocksCbc(iv, 0, criptedData, 0, destination, 0, criptedData.Length);
        }

        internal void Decrypt(byte[] iv, int ivOffset, byte[] criptedData, int srcOffset, byte[] destination, int dstOffset, int length)
        {
            TwofishEncryption cipher = EnsureCipher();
            cipher.DecryptBlocksCbc(iv, ivOffset, criptedData, srcOffset, destination, dstOffset, length);
        }
    }
}