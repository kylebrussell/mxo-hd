using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;

namespace hds.auth
{
    /// <summary>
    /// The browser's address, from mxo-web's WebSocket proxy (web/proxy). Every web login reaches auth from the proxy's
    /// own address, which is loopback (exempt from the per-address lockout) or shared by everyone, so the proxy sends
    /// the player's address first and <see cref="hds.accounts.LoginThrottle"/> counts failures against that instead.
    ///
    /// Frame (auth TCP length prefix, then): F0, family (4 or 6), the address bytes (4 or 16). It is not a retail
    /// opcode; the stock launcher never sends it. It is accepted at most once, before the auth request, and only from a
    /// trusted peer: loopback, or an address listed in MXO_AUTH_TRUSTED_PROXIES (comma-separated, e.g. a proxy in
    /// another container). From anyone else it ends the session. See docs/HOSTING.md.
    /// </summary>
    public static class ForwardedClientAddress
    {
        public const byte Opcode = 0xF0;

        /// <summary>The frame body (no length prefix).</summary>
        public static byte[] BuildBody(IPAddress address)
        {
            if (address == null) throw new ArgumentNullException(nameof(address));
            if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
            byte[] bytes = address.GetAddressBytes();
            byte[] body = new byte[2 + bytes.Length];
            body[0] = Opcode;
            body[1] = (byte)(bytes.Length == 4 ? 4 : 6);
            Buffer.BlockCopy(bytes, 0, body, 2, bytes.Length);
            return body;
        }

        /// <summary>Reads the address from a whole frame as AuthHandler sees it (length prefix included).</summary>
        public static IPAddress Parse(byte[] frame)
        {
            if (frame == null || frame.Length < 2) throw new AuthException("Forwarded address frame too short");
            int start = frame[0] < 0x80 ? 1 : 2;
            if (frame.Length < start + 2 || frame[start] != Opcode) throw new AuthException("Not a forwarded address frame");
            byte family = frame[start + 1];
            int length = family == 4 ? 4 : family == 6 ? 16 : -1;
            if (length < 0 || frame.Length != start + 2 + length) throw new AuthException("Bad forwarded address frame");
            byte[] bytes = new byte[length];
            Buffer.BlockCopy(frame, start + 2, bytes, 0, length);
            IPAddress address = new IPAddress(bytes);
            return address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address;
        }

        /// <summary>MXO_AUTH_TRUSTED_PROXIES, parsed once: peers besides loopback that may forward an address.</summary>
        public static readonly IReadOnlyCollection<IPAddress> TrustedFromEnvironment =
            ParseList(Environment.GetEnvironmentVariable("MXO_AUTH_TRUSTED_PROXIES"));

        public static IReadOnlyCollection<IPAddress> ParseList(string list)
        {
            if (string.IsNullOrWhiteSpace(list)) return Array.Empty<IPAddress>();
            return list.Split(new[] { ',', ';', ' ' }, StringSplitOptions.RemoveEmptyEntries)
                .Select(s => IPAddress.TryParse(s.Trim(), out IPAddress a) ? Normalize(a) : null)
                .Where(a => a != null).ToArray();
        }

        public static bool IsTrustedPeer(IPAddress peer, IReadOnlyCollection<IPAddress> trusted)
        {
            if (peer == null) return false;
            peer = Normalize(peer);
            if (IPAddress.IsLoopback(peer)) return true;
            return trusted != null && trusted.Any(t => t.Equals(peer));
        }

        private static IPAddress Normalize(IPAddress a) => a.IsIPv4MappedToIPv6 ? a.MapToIPv4() : a;
    }
}
