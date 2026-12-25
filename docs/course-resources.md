# Courses → Resources

A resource is a shortcut in an expanded student course card. Use **Admin Settings → Courses**. Choose the curriculum, level, semester and an **existing** course, then open **Resources**. The heading names the course and scope. The course metadata form below is separate; no course-edit confirmation phrase is needed to save a shortcut.

1. Choose **+ Add a resource**. Enter the student-facing label.
2. Choose a destination:
   - **This course’s Library** opens the level/semester and stable course filter, even after a rename.
   - **Approved PDF for this course** lets you choose by title. An empty picker means there is no eligible approved item for that course. Use Upload Material and choose the correct course; approve the upload before linking it. The link opens that one Library item, with the usual Read and Download controls. It never stores a signed download URL.
   - The named Legal Method case or past-question pages are explicit choices, not automatic links for a new course.
   - **LegalHub CBT**: paste the existing practice home or course-test link you have checked. Selecting a link does not create or verify the external test. Other websites, private/admin pages, R2 links and arbitrary URLs are not accepted.
   - **Text only** displays the label and optional count without pretending a destination exists.
3. The count is optional, manually entered (0–999999), not a total or a progress measure. Optionally show a copy-link button. Choose **Add resource**. Click a numbered row to edit it and **Save changes**, **Move up**, **Move down**, or **Remove shortcut**. Moves save immediately; removal asks first. Removing the final shortcut leaves “No resources listed yet.” No document, case, test, file or saved PDF is deleted.
4. Use **Open this semester’s desk** or open the same term on a signed-in student device using the updated frontend and reload. Expand the course. A previously saved desk refreshes on reconnect; offline-only readers see their last confirmed version. Existing file, account, retention and session rules still apply.

Switching courses, reloading or closing Resources abandons unsaved input. On an old tab, revoked access or an uncertain response, the tool stops; reload and inspect the actual list before trying again. Only active online admins can save. No offline edit queue. A changed, archived or deleted listing cannot be edited with its former revision.

## Data and compatibility

Migration **017-course-resources.sql** enables this addition. It is already enabled on the connected LegalHub project; **do not run it again**. For a separate environment, first review that database’s existing 008/009/014–016 state; install 017 as a separate authorized operation. Don’t replay earlier migrations. There are no seed writes, Edge deployments, storage changes or private-schema API grants. Applying a frontend ZIP does not run SQL.

- `course_listings.course_id` owns an independent `resource_revision` and nullable `resource_rows` array. SQL NULL means “use the shipped course default”; `[]` is intentionally empty. The same shared projection supplies the live and refreshed offline desks. No changes were made to `lh_course_list` or the existing course writers.
- `lh_desk_courses(level, semester)` returns the authenticated, non-archived directory plus published shortcuts. After a PDF is withdrawn, moved away or deleted, its link is omitted from current student reads. The admin can see and fix/remove an unavailable link. Legacy unbound materials are eligible only if their course key and scope match unambiguously. Catalogue and reader errors do not erase stored desks.
- `lh_course_resource_editor(actor, course)` supplies the revisions, configured rows and eligible titles/IDs to the current admin. `lh_save_course_resources(actor, course, listing_revision, revision, rows)` authorizes the actor, locks the listing, checks both revisions, validates the entire ordered list and writes one atomic course activity event. No successful-change event for a refusal or identical save. Up to 40 shortcuts per course. The `course.edit` event is compatible with earlier Activity clients; the item identifies **Resources** and the affected course. Archive or clear a referenced course instead of deleting it.
- All 26 original 100L rows on eight courses, their configured counts, flags, routes and static badges are inherited until that particular course is edited. For an edited list the old template tally and “nothing uploaded” notice are not carried forward. Unconfigured new courses get exactly their own course-filtered Library link.
- Older frontend builds keep displaying their original static defaults. A new frontend must be installed/deployed for configured shortcuts to appear. No privileged server key is used by the browser.

## Verification (local fixtures only)

Use Node 20+, `npm ci --prefix tests/auth` and, for browser suites, `npm ci --prefix tests/materials/browser`. Then:

```
node tests/admin/course-resources-smoke.mjs
node --test tests/admin/catalog.test.mjs tests/reading/reader.test.mjs
node tests/reading/course-resources.browser.mjs
node tools/check-pr.cjs
node tools/build-public-study.cjs --check
```

Set `LEGALHUB_TEST_CHROME` to a local Chromium executable for the browser command; `--webkit --root` uses `LEGALHUB_TEST_WEBKIT`. The default browser journey serves `/public/` on loopback; SQL, IDB and SW are real, identities and files are disposable. To try the admin UI without live writes: `node tests/reading/practice.mjs`, open `http://127.0.0.1:4317/review`, enter as admin, choose 100L / second / Legal Method. Close the practice server to discard its data. **The normal Live Server checkout points at the live database, not this practice database.**
