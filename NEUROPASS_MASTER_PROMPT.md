# Master implementation request for NeuroPass Codex

Work exclusively in my independently deployed NeuroPass project. Implement, test and document the Cloudflare Workers, D1, authorized smartphone scanner and Chief Organizer dashboard side of the NeuroMet Pharmacon 2027 integration. Inspect the actual existing code, migrations, environments, Worker routes, D1 bindings, CSV parser, dashboard and scanner authentication first. Preserve all existing event data, session configurations, account access, analytics and unrelated conferences. Do not modify the conference website. No paid infrastructure, production data imports, real emails, delegate login, mobile app requirement or separate QR creation. Keep production integration disabled until both teams have tested and approved activation. Never request production secrets in chat.

Existing organizer URL https://neuropass-express.niper-raebareli-alumni.workers.dev/
Existing scanner URL https://neuropass-scan.niper-raebareli-alumni.workers.dev/
Source origin https://neuro-med-pharmacon-27.vercel.app
Download fictional test assets and the handover from https://raw.githubusercontent.com/WillcolsonRx/NeuroMedPharmacon27/main/NeuroPass-Secretariat-Integration.zip or use the attached ZIP. The protocol below is sufficient without that file.

The Secretariat owns identities, payment checks, approval, the only QR, ID printing, replacement and cancellation. NeuroPass owns session policy, scanning, volunteer/device permissions, checkpoint enforcement, attendance, duplicate prevention, alerts and reports. Treat Secretariat fields as read-only on managed records. Never import registration numbers as access secrets. Keep legacy behavior for unrelated events isolated. For the managed event disable alternate QR issuance and legacy bypasses. Require an explicit audited mapping before merging old delegate records or history. Never match by name alone.

## Scanner implementation

Use the existing phone scanner UX. Require authenticated authorized device, volunteer, event and active session. Capture raw text without following links. For this event the ONLY valid shape is the exact configured origin plus /secretariat#delegate= followed by a positive safe decimal ID without leading zeros, a literal period and exactly 43 characters from [A-Za-z0-9_-]. Match the ENTIRE string including the fragment. Reject trailing whitespace, extra fields, query strings, alternate domains, noncanonical paths and excess length. No decoding, trimming, case folding, URL reserialization, prefix removal, newline or BOM. Compute lowercase hex SHA-256 of UTF-8 bytes of the entire original text using Web Crypto. Never request Secretariat signing material. Do not open the URL. A staff lookup URL alone never authorizes access. Use an authenticated POST body and TLS, no values in logs or query strings. Prefer hashing at the Worker over the exact raw scan with request-body logging disabled, compare embedded ID to matched delegate, discard raw text immediately. Never accept browser claims of permission. Never return credential hashes, contact data or full rosters to volunteers.

For the isolated fictional-demo event only, configure https://conference.example.test as origin. Version 1 test scan is
https://conference.example.test/secretariat#delegate=101.PCJz58UOc85TuCtXRudbyFK1QKxcBG_Q78YwgfzJM6k
Expected SHA-256 is 6cbfe2ba8ea0e1d73d453d54e39b0a2af6d6de7fe3ea9bc308000c522c846bbf
Replacement v2 is
https://conference.example.test/secretariat#delegate=101.0phnBRrGgIFZB_FiUqyc-qR5zJxxQG2mkdMuEPNDjuA
Expected SHA-256 is 76993d59dc1f516847a83ee2bd7d81b593ddc857dcf62077961a71f7d6295bef

## Receiver and operations

# Proposed NeuroPass v1 receiver contract

No existing Worker endpoint is assumed. One signed resource operation covers upsert, replacement, cancellation, deletion, reinstatement and reconciliation. No separate delete, bulk, health or privileged API is needed. The Secretariat cannot query the dashboard. Last transfer status is historical, not a live probe.

## Routing and authentication

PUT /v1/events/{event_id}/delegates/{delegate_id} at NEUROPASS_ORIGIN (HTTPS origin only). No query string or redirect. One UTF-8 JSON object per call, no BOM. Maximum 16 KiB. Up to ten simultaneous requests per worker batch. Accept application/json only. Reject malformed input before mutating anything.

Headers are x-np-key (key ID, 1–64 ASCII letters, digits, underscore or dash), x-np-time (Unix seconds, decimal), x-np-nonce (fresh UUIDv4), idempotency-key (event_id:delegate_id:record_version), x-np-signature (lowercase hex). Use a random dedicated secret with at least 32 random bytes represented as text. Both sides use the literal UTF-8 secret string, without base64 decoding or trimming. Bind each key to one event and delegate write permission only. Never use a Supabase key, Cloudflare account key, QR signing key or administrator password as the integration secret.

Compute digest = lowercase hex SHA-256 of the exact received body bytes. Sign the following seven strings joined by a single LF byte, without trailing LF, using HMAC-SHA256 and lowercase hex output.

    PUT
    /v1/events/{event_id}/delegates/{delegate_id}
    {x-np-key}
    {x-np-time}
    {x-np-nonce}
    {idempotency-key}
    {digest}

Verify with Workers Web Crypto HMAC verify, validate timestamp within ±300 seconds and atomically reserve (event,key,nonce) after signature validation for at least 610 seconds. Reject reused nonces. Rate limit by key and source with a burst allowance for 10 concurrent calls. Retries use new nonces and timestamps with the same operation ID. For secret rotation provision a second scoped key, switch sender, confirm acknowledgements, then retire the old key after the replay window. Never change the QR signing key during integration rotation.

## Schema and state machine

Use request.json as the exact body example and ack.json as its matching response. delegates.json contains parsed lifecycle examples. Require all fields and reject unknown fields. Verify path, key scope, idempotency key and body agree.

- event_id matches ^[a-z0-9-]{1,64}$ and the provisioned event. delegate_id is a string representing a positive decimal safe integer without leading zeroes. Primary key is (event_id,delegate_id).
- registration_number is display text only. Empty is permitted for legacy rows. full_name and delegate_category are nonempty strings for existing registrations. institution is submitted institutional affiliation and may be empty. For deleted records the latter three fields are null and the reference is empty. Render as text only.
- registration_status is pending, approved, blocked, cancelled, revoked or deleted. verification_status is verified or unverified. access_eligibility must be boolean and exactly equal to approved AND verified. Eligibility is the global prerequisite only. Session entitlement remains in NeuroPass. Never infer workshop entitlement from category alone.
- qr_credential_hash is 64 lowercase hex characters for eligible records, null otherwise. Use a unique index on (event_id,qr_credential_hash) for non-null values. Credential version starts at 1 and increases on replacement. record_version is the strictly increasing source revision, also starting at 1. Both are positive safe integers. updated_at and nullable revoked_at are ISO 8601 timestamps with timezone. Order only by record_version.
- Within one atomic operation, insert or update only if incoming revision is newer and credential version does not decrease. A retry at the same revision with identical content is a no-op success. Reject divergent equal revisions and older revisions with 409. Changes may skip revisions. Remove the previous active hash on replacement or loss of eligibility. Keep event-scoped tombstones after deletion. Never undo previous check-ins. Optional historical hash classification must never authorize an inactive hash. No raw QR storage.
- Return HTTP 200 only AFTER durable commit. Echo event_id, delegate_id, numeric record_version and digest of THIS request. Verify current state even for cached idempotency keys. Never acknowledge a different revision. TLS authenticates the response. 400/422 invalid data, 401/403 auth or scope, 409 stale/collision, 413 too large, 429 throttled, 5xx unavailable. Use generic errors without sensitive content. 409 parks the item immediately for review. Other failures including malformed 200 responses retry up to eight attempts. No webhooks.

Exact single-line request example

    {"event_id":"fictional-demo","delegate_id":"101","registration_number":"DEMO-101","full_name":"Dr Mira Example","institution":"Sample Institute of Pharmacology","delegate_category":"Faculty","registration_status":"approved","verification_status":"verified","access_eligibility":true,"qr_credential_hash":"6cbfe2ba8ea0e1d73d453d54e39b0a2af6d6de7fe3ea9bc308000c522c846bbf","credential_version":1,"updated_at":"2026-12-02T10:00:00+00:00","record_version":3,"revoked_at":null}

Expected 200 response

    {
      "event_id": "fictional-demo",
      "delegate_id": "101",
      "record_version": 3,
      "digest": "5b11d92012bd7294c88356d2b71871d8326a459f124df4fec6389dbbc698ed46"
    }

## Required D1 and dashboard work

Implement additive migration(s) with rollback and backup guidance. Use scoped tables and constraints for external delegates, versioned inactive hash history, replay nonces with expiry cleanup, import audit, session permissions, devices, active credential uniqueness, entry attempts and accepted check-ins. Keep old access records after revocation. Use D1-supported atomic conditional writes or transactional batches. Do not rely on a read followed by an unconditional write. Guard against an old retry after replacement, mixed API/CSV updates and concurrent scans. Use the primary or strong consistency for admission decisions. Never authorize from a stale cache.

For each scan enforce device, event, session, eligibility, current hash, session window, session-specific permissions and limits in a race-safe operation. A session defaults to one entry per event/session/delegate unless explicitly configured otherwise. Two gates for one session share the limit. A different session can admit the same ID independently. Replacing a QR does not reset usage. Implement idempotent scan retries with request IDs. Deny unknown, suspended, revoked, superseded, wrong-event, duplicate or unauthorized scans with clear accessible feedback. No offline approvals. Show connection errors without reporting success. Retain minimal audit data, monitor unusual repeated attempts and permit independent device revocation. Static codes can be copied, so support identity checks. No fixed meals, dates, categories or workshops. Restricted sessions must have explicit entitlement rules or deny admission.

In the independently authenticated Chief Organizer UI provide integration state, last accepted sync, reconciliation discrepancies, counts, version conflicts, stale sync warnings, session management, device authorization, duplicate and invalid scan history, live per-session counts and controlled reporting. Do not expose key material or admin privilege to the Secretariat. No new administrator shortcuts or embedded tokens. Support audited dry-run and confirmed extended CSV import for authorized organizers only. Use a real quoted CSV parser, UTF-8 CRLF, empty nullable cells as null, true/false booleans, safe integers and exact column order

    event_id,delegate_id,registration_number,full_name,institution,delegate_category,registration_status,verification_status,access_eligibility,qr_credential_hash,credential_version,updated_at,record_version,revoked_at

Honor spreadsheet-safety apostrophes and normalized control characters when comparing imported display text. Never evaluate cells. Validate event, duplicates, versions, hash uniqueness and schema before applying. Do not infer deletion from absence. For equal versions compare normalized content, reject any material conflict. Basic id,name,org,category,status is a reference roster only. Prevent it from enabling access or overriding managed records.

Use separate Cloudflare Worker secrets and environment-specific event/issuer configuration. Provide the Secretariat team with the HTTPS origin (no trailing slash), agreed event slug, non-secret key ID and a secure out-of-band provisioning procedure for a shared integration-only secret. Never share D1 or Cloudflare credentials. No production access until explicitly authorized.

Run local Worker/D1 tests with fictional fixtures for valid signatures, replay, clock skew, key scope, malformed payloads, equal retries, conflicting versions, old messages, reinstatement, payment withdrawal, replacement and deletion. Test the 2 sample PNGs in order against delegates.json records 1 and 2, then apply record 3 and deny both. Record 4 remains pending. Test two concurrent scans at different devices, independent sessions, cross-event collisions, session restrictions, offline failure, CSV conflicts, responsive scanner layout, existing analytics, and regression tests. Document actual versus simulated results, code and migration locations, free-tier limits, deployment and rollback steps, staging endpoints, remaining decisions and exact activation checklist. Report incompatibilities before changing this wire contract. Keep production sync disabled.
