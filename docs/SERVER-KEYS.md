# Server RSA keys

The native login protocol uses two RSA keys that belong to the server operator. Until this change both private keys were
committed in `hds/utils/encryption/MxoRSA.cs`, so anyone with the repository could:

- **forge margin tickets.** Margin accepts any ticket that verifies against the auth server key and then sends the session key
  to the account modulus inside the ticket. With the private key, anyone can sign a ticket for any `userId` and play, or delete,
  that account's characters.
- **read native logins.** The launcher encrypts the login blob to the auth server key, and the login carries the password.
- **impersonate the server** to a launcher that trusts the committed root key.

A server that other people can reach must run on its **own** keys. The committed keys remain as a dev and test fixture only.

## The two keys

| Key | Size | Used for | Who needs the public half |
|---|---|---|---|
| Auth server key (`auth-server.key.xml`) | 1024-bit, e = 17 | Decrypts the launcher's login blob (OAEP-SHA1); signs margin tickets (PKCS#1 v1.5, MD5); margin verifies tickets with it. | Nobody ahead of time: hds sends it in `AS_GetPublicKeyReply`. |
| Root key (`root.key.xml`) | 2048-bit, e = 17 | Signs the server key (PKCS#1 v1.5, MD5, over `N ‖ E`) in `AS_GetPublicKeyReply`. | **The stock launcher.** Its modulus is baked into `launcher.exe`. |

The sizes and the exponent are fixed by `launcher.exe` (see [CLIENT-SETUP-PLAN.md](CLIENT-SETUP-PLAN.md)): it rejects a server
modulus that isn't exactly 128 bytes, carries the exponent as one byte, and hardcodes e = 17 for the root key. That's why
`hds --generate-keys` builds keys from its own primes: .NET's `RSA.Create` always picks e = 65537.

The per-account keys (768-bit, one per account, `--rekey-accounts`) are separate. See [Account keys](#account-keys).

## Generating keys

Generate them once per deployment, **outside the repository**, on the server host or wherever you keep secrets:

```bash
dotnet hds.dll --generate-keys /etc/mxo-hd/keys        # from the hds build output
# or, from a checkout:
dotnet run --project hds -- --generate-keys /etc/mxo-hd/keys
```

It writes four files and prints their fingerprints and the key id. It never prints private key material:

| File | Secret? | What it's for |
|---|---|---|
| `auth-server.key.xml` | **yes** | hds |
| `root.key.xml` | **yes** | hds (it signs the server key at startup) |
| `auth-server.pub.xml` | no | reference only |
| `root.pub.xml` | no | `scripts/patch-client-launcher.py --root-key`, to build a launcher for your players |

It won't overwrite existing keys unless you pass `--force`. On Linux and macOS the private files are created mode 600. On
Windows, put the directory where only the account that runs hds can read it. `/keys/`, `*.key.xml` and `*.pub.xml` are in
`.gitignore` as a safety net, but don't generate keys inside a checkout.

## Configuring hds

hds picks its keys at startup, in this order:

1. `MXO_AUTH_RSA_KEY_FILE` and `MXO_ROOT_RSA_KEY_FILE`, which must be set together. Use these when your secret store mounts files
   under its own names, for example Docker or Kubernetes secrets.
2. `MXO_RSA_KEY_DIR`: a directory holding `auth-server.key.xml` and `root.key.xml`, as written by `--generate-keys`.
3. Neither set: the committed **dev fixture** keys. This is refused when `MXO_ENV=production`.

Key files may be .NET `RSAKeyValue` XML (what `--generate-keys` writes) or PEM (PKCS#1 or PKCS#8), so keys made with
`openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -pkeyopt rsa_keygen_pubexp:17` also work. Each key is checked at
startup: it must be a private key of the right size with e = 17 whose halves match. Any problem stops startup before a port
opens, with exit code 2. Startup prints one line, with no key material:

```
RSA keys: MXO_RSA_KEY_DIR=/etc/mxo-hd/keys (server 3f9c…, key id 0x1a2b3c4d; root 8e01…).
```

With the fixture keys it says so and warns that they're for local dev and QA only.

### `MXO_ENV=production`

`MXO_ENV=production` (or `prod`) is the shared production switch, `hds/shared/DeploymentEnvironment.cs`. Other launch guards read
it too. On keys, hds refuses to start when:

- no keys are configured;
- either configured key is a committed fixture, including fixture keys copied into a key directory and a real server key paired
  with the fixture root;
- any account still has the published seed account key (see [Account keys](#account-keys)).

Without `MXO_ENV=production` nothing changes. Local dev, headless QA, NativeQa and the web e2e flows run on the fixture keys
with nothing to configure.

### Docker

Mount the key directory read-only and point hds at it, for example:

```yaml
environment:
  MXO_ENV: production
  MXO_RSA_KEY_DIR: /run/secrets/mxo-keys
volumes:
  - /etc/mxo-hd/keys:/run/secrets/mxo-keys:ro
```

The compose file and its secrets belong to the ops work in [HOSTING.md](HOSTING.md).

## What the stock client must trust

The 7.6005 launcher trusts exactly one key: the **root public key**. Its 2048-bit modulus is stored big-endian, twice, in
`launcher.exe` at file offsets `0x0B6080` and `0x0B6B38`, and e = 17 is hardcoded. Login then goes like this:

1. The launcher sends `AS_GetPublicKeyRequest`.
2. hds answers with `AS_GetPublicKeyReply`: the key id, the auth server key `(N, E)`, and the root key's PKCS#1-MD5 signature
   over `N ‖ E`.
3. The launcher checks the signature against its embedded root modulus. If it fails, the launcher refuses the server
   (`0x19000004`).
4. The launcher caches the accepted server key in `pubkey.dat` under the key id. A later reply with the **same** id skips the
   check.
5. The launcher encrypts the login blob, which carries the password, to the server key. `AS_AuthRequest` echoes the key id, and
   hds refuses any other id.

So a launcher only works with a server whose root key it embeds. The stock, unpatched launcher embeds the retail root key, which
nobody has, so it must be patched.

**Key ids.** The fixture server key keeps id 4, which every existing client and tool uses. A deployment server key gets an id
derived from the key itself (SHA-256 of `N ‖ E`, 31 bits, never 0 to 4). A launcher that cached another server's key, or the
dev fixture's, in `pubkey.dat` then sees a new id and re-verifies, instead of reusing a stale key. Rotating the server key
changes the id the same way. `tools/HeadlessClient`, the web proxy, NativeQa's fixture and LoadTest all echo the id the server
sent.

### Building a launcher for your players

```bash
python3 scripts/patch-client-launcher.py /path/to/MxO/launcher.exe --root-key /etc/mxo-hd/keys/root.pub.xml
```

`--root-key` takes `root.pub.xml`, `root.key.xml` (only the modulus is read), or the key directory. Without `--root-key`, the
script uses `$MXO_RSA_KEY_DIR` if it's set. Otherwise it falls back to the **dev fixture root**, and says so. It prints the root
fingerprint, which must match the `root …` fingerprint hds prints at startup. Players then use that `launcher_hd.exe` as
`launcher.exe` (see [CLIENT-SETUP-PLAN.md](CLIENT-SETUP-PLAN.md)). `root.pub.xml` is public: publish it, or the patched
launcher, so players can build or verify their own.

`scripts/client-key-check.py --key-dir <dir> launcher.exe` reports which keys, fixture or deployment, a launcher or client
embeds.

A launcher patched with the dev fixture root trusts **any** server running the fixture keys, so it's for local use only. It
won't log in to a deployment-key server, and a deployment launcher won't log in to a dev server. Testers who use both keep two
launchers.

## Web-first posture: keep the native ports private

The web client is the primary way to play. The browser talks only to the WebSocket proxy (`web/proxy`), and the proxy runs
auth, margin and world on the server's behalf over loopback. **For a web-first launch, bind hds to loopback and expose only
the proxy, behind TLS.**

```bash
MXO_BIND_ADDRESS=127.0.0.1      # auth TCP 11000, margin TCP 10000, world UDP 10000 and the console stay private
```

That's the recommended initial posture:

- Nobody outside can reach margin to present a forged ticket, or sniff a native login, because no native login crosses the
  network.
- Production still requires deployment keys. Defence in depth: if a port is opened later, the keys are already right.

Open auth, margin and world to the internet only when you deliberately support the stock client. At that point, distribute a
launcher patched with your `root.pub.xml`. Native logins are encrypted to the auth server key, and world traffic uses per-login
Twofish session keys. There's no TLS on those ports.

## Rotating keys

- **Auth server key only** (routine, or after the server key might have leaked):

  ```bash
  cp -a /etc/mxo-hd/keys /etc/mxo-hd/keys.bak-$(date +%F)
  dotnet hds.dll --generate-keys /etc/mxo-hd/keys --server-only
  ```

  This keeps the root key and signs the new server key with it, so patched launchers keep working: they see the new key id and
  re-verify. Restart hds. Tickets signed with the old key stop verifying, so web and native players have to log in again.
- **Root key** (after the root key might have leaked): run `--generate-keys <dir> --force`, or use a new directory, then
  re-patch and redistribute the launcher. Every launcher patched with the old root stops working, which is the point. Then
  restart hds.
- **Account keys:** `dotnet hds.dll --rekey-accounts`, or `--rekey-accounts --all` to rotate every account. It's safe on a live
  server. See [ACCOUNTS.md](ACCOUNTS.md).

Keep an offline backup of the key directory. Losing the root key means re-patching every launcher. Losing only the server key
means a `--server-only` rotation.

## Account keys

Each account has its own 768-bit e = 17 key in `users`. Margin encrypts that login's session key to it, and the owner receives
its private exponent at login. [ACCOUNTS.md](ACCOUNTS.md#per-account-rsa-keys) has the details. Sign-up generates a unique key.

`SQL/reality_hd.sql` gives all its seed accounts **one** key, and that key's private exponent is in the same file. Dev and QA
copy it into throwaway accounts on purpose. For a real deployment:

- `--rekey-accounts` replaces shared, invalid **and published-seed** keys. It now catches the seed key even when only one account
  still has it.
- With `MXO_ENV=production`, hds refuses to start while any account still has the seed key, and tells you to run
  `--rekey-accounts`.
- A clean, seed-free schema bootstrap is the ops lane's (OpusOps). On a database bootstrapped that way, the check passes without
  a rekey.

## Testing

- `tests/hds.Tests/ServerKeyTests.cs`: load precedence, production refusals (no keys, fixture keys, a fixture root with a real
  server key), invalid files, PEM, generation and `--server-only` rotation, the key id, and a ticket signed with the fixture key
  being refused by deployment keys.
- Headless `server-keys`: generates keys, starts hds with `MXO_RSA_KEY_DIR`, and checks the root-signed `AS_GetPublicKeyReply`
  and its derived id. It logs in to the world, has margin refuse a ticket signed with the committed key (which the dev-fixture
  server accepts), and checks that `MXO_ENV=production` refuses to start with no keys, with fixture keys, and with seed-key
  accounts.
