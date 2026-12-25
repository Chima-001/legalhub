# Admin Settings → Activity history

**Activity capture is live on `legalhub`. The private page update is a separate frontend review.** This is a read-only record of admin work, not a list of everyone who is an admin. A current admin can see when an action was recorded (Lagos time), the acting admin’s username and verified Auth email when available, the action and the affected item. Open **Activity history** from the upper-right of the verified Admin Settings header. It is a text link with a history icon, not another tool card or tab. Both pages use the same responsive LegalHub / Powered by Cloper Technologies / Academic services footer. Desktop keeps the three groups on one line. At 640 px and narrower the footer becomes a compact pair on one row: the mark sits beside LegalHub with Academic services under the wordmark; across a fine vertical divider, Powered by sits above the partner logo. Both links keep at least a 44 px touch target. The shared footer correction is scoped to Admin (M05c), not the Home, semester or Library footers.

The newest 20 appear first. **Load more** below the list appends up to 20 older entries without removing the previous ones. For 45 matching activities, the same list grows **20 → 40 → 45**; the button then disappears. **Activity type** starts a fresh list for that filter, and **Refresh** starts from its newest 20 again.

## What produces an entry?

| Action | Server evidence | Item shown |
| --- | --- | --- |
| Approve or edit a material | A committed change to the row under the current admin’s authenticated session. No event for simply opening a form, cancelling, a no-op edit or a zero-row update. | Saved title (or filename) and material ID. |
| Reject a pending upload; delete an approved Library item | `r2-presign` receives an R2 deletion acknowledgement and the database commits the checked row deletion **and** event in the same transaction. The stored state, not a button label, distinguishes rejection from Library deletion. | Title and ID of the deleted row. |
| Publish or update the calendar | The singleton was inserted or its published schedule changed under an admin session. | Academic session, semester and saved revision. |
| Add, edit or delete a curriculum; add, edit, archive, restore or delete a course | The existing checked catalogue RPC records **one** event in the mutation transaction. Hard deletion keeps the old name in the event. | Curriculum name and ID; course name, level, semester and ID. |
| Grant/revoke admin access; change a personal upload-email setting | The existing checked role/preference writer logged an actual change. | “Member account” or “Personal upload-email setting”. No target email/ID, full roster or preference value. |

**Forward-only from first activation:** the new Activity history starts empty. An existing internal audit row is neither imported nor deleted, even if it has a supported action or a recent timestamp. The server filters on the insert trigger’s `details_recorded` marker *before* applying the filter, cursor and limit; pre-activation rows cannot appear through another page. No wall-clock cutoff, browser actor, lookup of an old actor’s current identity, or backfill. An edit made after activation to an existing item is a new activity. Opening, refreshing and leaving history never write a log entry. New actor/item snapshots are not rewritten by a later rename. Operator SQL maintenance without an authenticated human is not attributed to an administrator.

## Access and device behavior

- The authenticated read RPC checks the **current** role and active confirmed Auth account on every request, including Load more. Its inputs are a category, cursor and bounded limit, never a claimed viewer or a target email. The browser verifies the returned viewer against its session before displaying results. Anonymous users and members cannot read records, even by opening the URL directly. The Settings shortcut is inside the existing verified admin area; no role-management privilege is required to view history.
- **Back:** a native button above the title or status uses the tab’s browser history, including when an admin pastes this address on a different page. It does not read, store or reconstruct the previous URL; that page’s own query, fragment and history entry are preserved. If the tab has no previous page, it goes to Admin Settings. No `returnTo` parameter is accepted. The button belongs to the verified private shell: loading, an empty list or unavailable history do not remove it. Offline, identity ambiguity and access loss still conceal private navigation.
- **Pasted Settings or Activity link:** a neutral LegalHub document starts with an inert template, no mounted admin controls, no admin title and no rows. It verifies the current login window, verified Auth user, database role and same session before loading either page’s workspace scripts/styles. A non-admin goes straight to **Home** with `location.replace` (no denial page, referrer, query, fragment or Admin return target). Signed out or expired goes to the same Home; Home’s existing sign-in policy remains intact and returns only to Home. A database refusal of the history read also goes Home. A current admin can visit directly. The site is statically hosted: these UI rules are not a promise that asset names or template source are secret. **Only server authorization protects the records and mutations.**
- **Mixed pages stay useful:** ordinary members keep Home, semester desks, material upload, the Library (including Share) and Case reading. They get no Admin shortcut, moderation queue, Library management menu or Directors entry. Account/visibility changes, disconnection and foreground checks clear privileged controls; an old response cannot remount a previous actor’s workspace. The Case entry is an additional LegalHub UI gate **before** the existing Directors challenge, not a replacement for Firestore access rules. No Firestore rule or live Case credential is changed or verified here. The standalone repository-root reader is not in the `public/` hosting bundle.
- `legalhub_console` stays private and the underlying RLS-protected table is not granted to browser roles. The projection excludes registration numbers, storage keys, tokens, recipient lists and role-change targets. The separate owner-only **Admins you added** list is unchanged. Protect the ledger and backups as personal data; M04 adds neither a bulk export nor a purge job.
- Results are requested with POST and a `private, no-store` response directive. The page clears private rows on sign-out, account switch, tab hide, page exit, offline and failed rechecks. It starts fresh on return. While visible, a background access recheck leaves the expanded list and its position intact when access is still valid. No event rows or cursors in URLs, local/session storage, IndexedDB, the public Study pack or a write queue.

## Why the storage function changes

Both Materials and Library keep `{action: 'reject', materialId, key}` and only accept `{deleted: true}` as completion. The edge function verifies the bearer with the project’s Auth `/auth/v1/user` endpoint. Only the service role can call the removal RPC: it passes the verified user ID, **not** an actor supplied by the browser. Before R2, the RPC checks the current admin, exact row, state, uploader path and sole reference. After R2, it checks again before deleting the row and recording its actor. No database lock is held over an object-store call. Existing upload/download signing, browser UPDATE policies, lack of browser DELETE, mail capture and role/roster rules stay intact.

| What is known | What to conclude |
| --- | --- |
| Validation or SQL preparation failed | No object change requested; no deletion event. Missing 014 fails before R2. |
| R2 did not acknowledge | Object state uncertain; no database removal requested. No success entry. |
| R2 acknowledged, but the row/state/role check or transaction failed | The file may be gone while the row remains; no committed removal entry. |
| SQL committed, but its reply or the response to the browser was lost | The client **must not** report success or retry blindly. The one committed server event remains truthful. |

An R2 delete acknowledgement is not proof an object previously existed; it does not recall copies or previously issued URLs. Concurrent changes across the two systems cannot be made atomic. If a result is uncertain, reload the item and have the operator reconcile the **specific** row, key, references and storage response privately. Do not delete a prefix, invent a success record or replay the operation as a test.

## Disconnected review

Use the repository’s pinned dependencies in `tests/auth` and `tests/materials/browser` (see README). Use installed Chrome/Edge; set `LEGALHUB_TEST_CHROME` if necessary.

```sh
node tools/check-pr.cjs
node tests/materials/browser/admin-activity.mjs
node tests/materials/browser/admin-activity.mjs --review
```

`--review` opens Settings for a fictional admin. Only the history review is enabled; no service credentials, actual site or real mailbox. Close the window to discard this database. The browser test opens both private URLs as signed out, member and admin. It also covers expired sessions, slow/stale checks, revocation and offline/reconnect. `node tests/materials/browser/flow.mjs` exercises mixed-page controls and confirms that reading, uploading and sharing still work for members. Live Server with the normal project config is **not** this fixture.

### Offline storage checks

The CLI entry imports two local modules. A single-source deployment uses `node tools/build-r2-entry.cjs` (prints source only, no deployment). Both paths contain the same handler and the unmodified `aws4fetch` 1.0.20 ES module from the npm distribution, with its MIT license under `supabase/functions/r2-presign/vendor/`. No package download is required for the deployed function to start. User identity comes from Auth, service reads use PostgREST, and the deletion path makes at most one object request. File credentials never reach the browser.

After installing the pinned local test dependencies, the following are disconnected tests, **not deployments** (Deno 2.6.6). Both `boot` and `r2-smoke` can run with an empty Deno package cache. Set `LEGALHUB_R2_ENTRY=cli` to test the module entry rather than the combined source.

```sh
deno run --no-lock --node-modules-dir=none --cached-only --allow-env --allow-read=tools,supabase/functions/r2-presign tests/materials/edge/boot.mjs
deno run --no-lock --node-modules-dir=none --cached-only --allow-env --allow-read=tools,supabase/functions/r2-presign tests/materials/edge/r2-smoke.mjs
deno run --unstable-bare-node-builtins --v8-flags=--liftoff-only,--wasm-num-compilation-tasks=1,--max-old-space-size=192 --node-modules-dir=none --no-lock --cached-only --allow-env --allow-sys=osRelease --allow-read=tools,supabase/functions/r2-presign,database/migrations,tests/auth/node_modules tests/materials/edge/activity-roundtrip.mjs
```

The last test executes the real handler, request signer and SQL with intercepted Auth/REST/R2 calls. The optional `tests/materials/edge/aws-interop.mjs` compares six fixture signing results to the independent AWS SDK; that **test only** needs its pinned reference packages (`deno cache --no-lock --node-modules-dir=none tests/materials/edge/aws-interop.mjs`, then run with `--cached-only --allow-env --allow-sys=osRelease`). Do not exercise any real file to verify the release.

## Production receipt — do not reinstall

- `legalhub`: 014 installed as `legalhub_forward_only_admin_activity` (`20261225085123`). A narrow follow-up (`20261225085157`) aligned a curriculum validation error code with the reviewed SQL. All eight activity/writer function bodies matched the release at verification. No backfill or seeded event. Counts at activation: **0** new-feed entries; **28** earlier internal records retained and excluded.
- `ADMIN ACTIVITY SQL READY` and `MATERIALS YES/NO DATABASE READY` both passed. The history RPC denied a signed-out request (401/42501); no identities or event details were exported. The database, Auth and REST reported healthy.
- The initial v9 import-based deployment returned `503 BOOT_ERROR`. The corrected standalone `r2-presign` **v10** is active with JWT verification. A read-only GET to its canonical endpoint returned **405** with `X-LegalHub-Storage-Contract: material-id-key-v1` and `X-LegalHub-Activity-Contract: confirmed-removal-v1`. This verifies the live handler started, not a real upload/download or deletion. Removal capture applies through v10, not retroactively during the switch. The notifier remained v12; no secrets or JWT settings changed and no mail was sent as a test.
- Frontend approval and publication are separate. Open the page normally as an admin to inspect it; a natural later change can be reviewed without creating one for QA. No owner session, real storage transaction, backup or recovery copy was independently verified here. If a future rollout must pause, preserve the ledger and review rollback separately rather than dropping 014 or replaying old migrations.

For future admin workflows, add the action to the server allowlist, capture its trusted actor/target in the successful server transaction, add its reader label and test both success and refusal. Do not give the browser a generic “write an activity event” endpoint.
