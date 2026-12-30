# Secretariat × NeuroPass handover

Status — website implementation with opt-in migration and mock testing. No production sync or D1 changes. The contract in API.md is proposed, not yet confirmed by the independent backend.

## Audit and source map

The project serves static HTML/CSS/JS from public through scripts/build.js and Vercel. vercel.json routes /secretariat to public/secretariat.html. api/index.js exposes the Express server in server.js. secretariat.js verifies the secure HttpOnly SameSite session against Supabase Auth, checks active secretariat_members, requires aal2 MFA for records, checks APP_URL Origin for POSTs and disables caching. Previously all active MFA members shared one privilege tier. Only explicitly listed member UUIDs can operate this integration. External links carry no auth. No Chief Organizer functions are delegated.

Registration intake uses Supabase PostgreSQL (supabase/schema.sql), private proof storage and an R2 intake path. Local SQLite is not the production source. registrations.id is the numeric primary key. ref_id is the unique registration reference linked from abstracts.registration_ref. public/registration-reference.js compacts some older references. Abstract decisions and successful submission emails do not verify payment. The original workflow stored proof and transaction references for manual bank reconciliation, with hard deletion from deleteRegistration.js, no independent approval, cancellation or access field. No existing approved population can safely be inferred.

Before this change public/secretariat.js opened a registration dialog and downloaded a PNG via GET /api/secretariat/registrations/:id/qr.png. delegateQr.js calls secretariat_record for an individual registration. A scanned fragment is posted to /api/secretariat/registrations/lookup after staff authentication. qrcode renders black on white, Q error correction, four-module margin, 12 pixels/module. No previous individual or bulk ID PDF template was found. Generated payment receipts and Word/Excel participant lists are separate. No public-site, email or registration intake code was changed.

## One QR for both purposes

The original AND final grammar is the configured APP_URL origin followed by /secretariat#delegate={id}.{tag}. Decimal id is visible, not a secret. The 43-character tag is unpadded base64url HMAC-SHA256. Original input is UTF-8 JSON.stringify(['nmp27-staff-lookup-v1',String(id),created_at]) using the exact Supabase timestamp string. The server uses DELEGATE_QR_SECRET or the original SUPABASE_SERVICE_ROLE_KEY fallback. No signing secret is shared. No personal or payment fields are encoded. Existing version 1 is deterministic, not a random UUID. A sequential ID alone cannot authenticate. The same record, timestamp, origin and effective key reproduce exactly the same QR. Never edit creation timestamps or reuse row IDs. A changed key, timestamp format or origin can invalidate cards.

Example fictional valid version 1

    https://conference.example.test/secretariat#delegate=101.PCJz58UOc85TuCtXRudbyFK1QKxcBG_Q78YwgfzJM6k

Replacement version 2

    https://conference.example.test/secretariat#delegate=101.0phnBRrGgIFZB_FiUqyc-qR5zJxxQG2mkdMuEPNDjuA

Invalid examples include DEMO-101, the valid URL plus a space, an altered ID or the original URL after replacement. These examples are valid only against the corresponding fictional data, never on the real site.

Hash the complete exact scanned URL including scheme, origin, path, #delegate=, decimal ID, period and tag. No trimming, parsing and reserialization, case conversion, percent decoding, newline, Unicode normalization or base64 conversion. SHA-256 over UTF-8, lowercase hex. Version 1 example yields 6cbfe2ba8ea0e1d73d453d54e39b0a2af6d6de7fe3ea9bc308000c522c846bbf. See vectors.json. The scanner must intercept camera text, never navigate to the Secretariat or send staff cookies.

Replacement uses a private unique salt consisting of two random UUIDv4 values, about 244 random bits, and the UTF-8 JSON array ['staff-replacement',event_id,String(id),version,salt] with the same HMAC mechanism. The DB stores salt and generation, never the finished QR. Only explicit replacement rotates. Eligibility requires approved plus verified. Block/cancel suspends the card. Approve reinstates after verification. Revoke removes the salt and prevents ordinary reinstatement. Replace is allowed for paid approved or paid revoked records and explicitly restores access. Replacement keeps delegate identity and all session history. Suspended, deleted or revoked lookups fail in managed mode. Printed static images can be copied. Check identity at high-risk checkpoints. An offline or lagging receiver cannot guarantee immediate revocation. Stop admission for affected delegates until confirmed.

## Data and operations

supabase/migrations/20261230_neuropass.sql creates a private schema, one event binding per database, sidecar rows keyed by registration ID, an audit table, trigger, limited view and service-role-only np_command. No destructive backfill. All existing and new registrations start pending/unverified with reproducible QR v1. Review registration proof against bank records before Verify payment, then approve. Payment reference, proof, currency or amount changes clear payment verification. Reverification of an already approved registration restores eligibility. Profile, category, workshop and tier updates queue fresh snapshots. Hard deletion creates a priority tombstone. Use a separate database, origin and key for another conference. Never retarget a populated binding.

neuropass.js maps id to string delegate_id, display(ref_id) to registration_number, full_name unchanged, affiliation to institution, category unchanged to delegate_category. Sidecar status, paid, generation, revision, changed and revoked_at map to registration_status, verification_status, credential_version, record_version, updated_at and revoked_at. Hash only when eligible. No phone, email, payment fields, photographs, designation, session list or proof. Ensure institutional free text contains no personal data before activation. Session rules are independently configured.

Each local change overwrites the current outbox snapshot in the same transaction, increments revision, resets attempts and invalidates old leases. The private history records actor, action, time, delegate and revision. High-priority changes are claimed first. Workers claim up to 10 using SKIP LOCKED and a two-minute lease. Completion requires matching lease and revision. A successful matching acknowledgement is required for Synced. HTTP timeout is 8 seconds. Backoff starts at 30 seconds and doubles. The eighth failure parks the row. Stale conflicts require review. Retry failed after correction. Reconcile requeues nonpending rows without altering source versions. The worker replays synced rows every 24 hours. This is one-way replay, not receiver inventory comparison. History shows the latest 50 actions. Counts include queued deletions where applicable. Last reconciliation is queue time. Last success is historical. Per-actor management throttle is 60 audited operations/minute. No external fetch during normal registration or card printing.

The staff tab supports individual queueing, pending dispatch (one due batch when enabled), retry, reconciliation, reviews, emergency exports and PDF downloads. PDFs use jsPDF, 90 × 120 mm, one card per page, QR size 42 mm including quiet zone, 8 pixels/module. Batch prints eligible registrations on the current 25-row page. Print sample-ID.pdf at actual size on matte stock. Test budget Android and iPhone cameras under indoor light and angled glare before printing the full batch. Avoid glossy lamination over QR. Built-in Latin font and available space limit long or non-Latin names. A card error does not rotate a credential. Keep downloaded files private.

## Emergency CSV and API

See API.md for exact signing, fields, error handling, request.json and ack.json. Both CSVs use UTF-8, CRLF, a plain header and double-quoted fields with doubled quotes. Control characters become spaces and potentially executable spreadsheet cells receive a leading apostrophe. Treat IDs as strings. Empty nullable fields mean null. Export walks ascending IDs 250 at a time. Avoid simultaneous edits, verify counts and reconcile after import. Very large exports may hit rate, memory or Vercel response limits. Transfer via a restricted encrypted channel and delete working copies afterwards.

    event_id,delegate_id,registration_number,full_name,institution,delegate_category,registration_status,verification_status,access_eligibility,qr_credential_hash,credential_version,updated_at,record_version,revoked_at
    id,name,org,category,status

Basic uses approved or inactive, with no hash or version. It is for roster reference only. Never use it to enable access. Extended import must implement event, version and eligibility checks before use. No existing importer compatibility is assumed.

## Activation checklist

1. Back up Supabase. Test in an isolated staging project with fictional records. Apply existing Secretariat prerequisites then the additive migration. No production migration has been applied. Keep the private schema out of Supabase exposed schemas. Restrict all DB administrative access.
2. Use environment.example. Preserve exact APP_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and existing effective DELEGATE_QR_SECRET. Do not introduce a new QR secret for printed cards. Use a dedicated random key for fresh events. Choose one NEUROPASS_EVENT_ID matching API.md. Set NEUROPASS_STAFF_IDS to comma-separated approved MFA user UUIDs. Set short NEUROPASS_CARD_TITLE and NEUROPASS_CARD_FOOTER. Keep NEUROPASS_SYNC_ENABLED=false.
3. In a trusted server environment set NEUROPASS_MANAGED=true and run node scripts/neuropass-worker.js --bind once with matching server environment. This records the event and a non-secret origin/key fingerprint. Compare hashes from pre-existing PNGs against staging with matching timestamp formatting before switching. Preserve prior records and do not print or activate if mismatched. Reissue affected cards explicitly only after inventory, approval and invalidation of old copies. Enable managed mode on the site with the identical settings after binding. Never roll back to legacy lookup after rotations. To pause, disable sync only and keep managed lookup and the database intact.
4. Review approvals manually, test existing cards and access decisions, prepare the receiver per MASTER_PROMPT.md, provision matching event and API key scope. Set NEUROPASS_ORIGIN, NEUROPASS_KEY_ID and NEUROPASS_SYNC_SECRET securely on the server and worker. No trailing slash on origin. Never give the receiver Supabase access.
5. Pass signed fictional staging tests including replay, stale conflict, replacement, two simultaneous scans and physical print. Only then authorize production and set NEUROPASS_SYNC_ENABLED=true on sender and worker. Schedule node scripts/neuropass-worker.js each minute using an existing trusted scheduler with protected environment variables. Each run processes up to 100 rows. No scheduler was provisioned. Reconcile, verify both counts and revocation acknowledgements before admitting delegates. Monitor failures and denied scans. Never enable by probing with real delegates.

See TEST_REPORT.md and MASTER_PROMPT.md inside the package. The site does not configure Cloudflare, assign volunteers, send QR mail or expose a delegate login.

## Production receiver approval

The confirmed production destination is recorded in neuropass-production.json. Use an object with issuer (canonical website HTTPS origin), origin (receiver HTTPS origin), event (production slug) and kid (production key ID) for each reviewed production combination. Never add a secret. External production workers must set NEUROPASS_DEPLOYMENT=production. The sender rejects staging settings and unreviewed combinations before claiming deliveries. Keep NEUROPASS_SYNC_ENABLED=false until the live database architecture, staff permissions, admission checks and destination have been verified.

### Production preparation and rollback

Keep NEUROPASS_MANAGED=false and NEUROPASS_SYNC_ENABLED=false during preparation. Provision the existing Cloudflare NP_PRODUCTION_SECRET through an authorized secret manager into Vercel NEUROPASS_SYNC_SECRET as Sensitive, Production only. Preserve all 64 lowercase hexadecimal characters as literal text. No quotes, whitespace, decoding, staging values or QR signing keys. Do not log the value. No production request or test batch until separately approved.

Pre-activation rollback point is the deployment of ec5483c. Check deployment availability before rollback. Back up the registration database and test restoration before any authorized migration. Migration creates separate pending and unverified state for all existing registrations. Review authoritative decisions before enabling managed mode. Preserve APP_URL, effective QR key and registration creation timestamps. Check existing physical codes privately against calculated hashes before cutover. Validate receiver rules for approved, revoked and replaced credentials and duplicates across sessions in staging.

Before any managed credential change, restore the prior deployment if needed. After replacement or revocation, never revert to unmanaged QR lookup. Pause dispatch at the scheduler and sender, retain the managed database and binding, suspend affected checkpoint access and reconcile revocations before reopening. Do not drop the sidecar tables or restore an old roster over later changes.
