# V2 Password KDF Compatibility Decision

Date: 2026-11-30
Status: **Blocked pending a versioned KDF design and runtime validation**

## Findings

- Migration `0001_identity.sql` defines `password_iterations INTEGER NOT NULL DEFAULT 600000 CHECK (password_iterations >= 100000)`.
- The legacy Worker helper in `src/lib.js` hardcodes PBKDF2-HMAC-SHA-256 to 100,000 iterations.
- Cloudflare's public Web Crypto reference lists PBKDF2 as supported, but does not document a numeric iteration ceiling: https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- The Cloudflare workerd issue tracker documents a runtime guard limiting PBKDF2 to 100,000 iterations: https://github.com/cloudflare/workerd/issues/1346
- OWASP currently recommends 600,000 iterations for PBKDF2-HMAC-SHA-256: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html

## Decision

1. Do not lower the schema default or weaken the password work factor to make the existing helper fit.
2. Do not assume that the `password_iterations` column alone fully describes the KDF. A future implementation must explicitly version the KDF scheme and encoding.
3. Do not invent a chained-PBKDF2 construction or silently reinterpret 600,000 as six 100,000-iteration calls. Such a construction is a different KDF and requires a separately reviewed, versioned specification plus test vectors.
4. Do not create user credentials or connect v2 authentication to live routes until the KDF has a tested implementation that runs within Workers limits and has a documented security rationale.
5. Evaluate a reviewed Argon2id/scrypt implementation or a versioned, domain-separated multi-stage construction as separate candidates. Benchmark under the actual Workers CPU limits and include rate limiting before choosing.
6. Keep the existing 100,000-iteration legacy helper separate. It is not evidence that v2's 600,000-iteration default can be verified.

## Current code boundary

`src/auth-v2.js` contains an intentionally bounded verifier. It refuses values above 100,000 rather than silently accepting an unsupported request. This is a safety guard, not the final v2 password solution.

No database was changed, no migration was executed, no account was created, and no Worker was deployed as part of this investigation.
