# Publishing by block — design

Status: rev 3 (2026-12-07), approved by the owner on 2026-12-07 (shown in four pages). Codex has not read it
yet: building starts first, and on or after 2026-12-10 it reads the design, the plan and the code so far (owner). The owner's decisions are marked *(owner)*, with the date
when it was not this conversation; the calls I made are marked *(my call)* and are open to correction.

Rev 1 was read by a builder check (2 questions: one answered by the owner, one settled as a call) and by two
reviewers (Opus 3 Important and 8 Minor; Fable 1 Critical, 6 Important and 10 Minor). Rev 2 folds in every
finding and the owner's answer on how a new run's version is chosen. Rev 3 folds in the second round (both
reviewers: 1 Critical, the stored block number in upgraded versions with gaps; Fable 1 Important, files
without reference records; 13 Minor). Both reviewers found rev 3 clean (0 Critical, 0 Important); their 10
Minor points are folded in as wording.

## Intent

Today a course version is published as a whole: until every block is written, no class can start. The owner
wants to start teaching a course before all of it is written. A run starts once the first block of its version
is published, and each block published later appears in every run of that version *(owner, 2026-12-02)*.

## Goals

- An admin publishes the blocks of a version one at a time, **in order**: block N only after blocks 1 to N−1
  *(owner, 2026-12-02)*.
- Publishing a block shows it **at once** in every run of that version *(owner)*. There are no release dates.
- A published block is **frozen** exactly as a published version is today: corrections only (B4), with nothing
  added, removed or moved *(owner, 2026-12-02)*.
- The version settings (label, info, quiz attempts) freeze with the first published block *(owner, 2026-12-03)*.
- Students see **nothing** of an unpublished block, and their progress counts published blocks only
  *(owner, 2026-12-02)*. The server refuses an unpublished block's content, quiz answers and files; hiding them
  on the course page is not enough *(owner)*.
- The main admin can **unpublish the last published block while no student has touched it**: no student has
  opened or answered an item in it, and no run has a mini-project for it *(owner)*. The only published block
  stays published while any run uses the version *(owner, 2026-12-07)*.
- A run can be created once its version has at least one published block *(owner, 2026-12-02)*. **The main
  admin picks the version** when creating a run, from the enabled versions with a published block. The newest
  is preselected *(owner, 2026-12-07)*.

## Non-goals

- Release dates, on the block or per run *(owner: "at once")*.
- Telling students that a block appeared. There is no email and no "New" mark; teachers announce it as they
  like *(owner)*.
- Unpublishing a block students have worked in, or any block but the last *(owner)*.
- Moving a run to another version. A run stays on the version it was created with, as today.
- Per-block admins (decided against, 2026-12-02).
- The known bug that an archived version's files can still be uploaded or deleted through the API
  (`docs/backlog/archived-version-files-changeable-via-api.md`). It stays in the backlog.

## Anti-goals

The design has failed, even if it works, if:

- a student reaches anything of an unpublished block: its content, a quiz answer, a file used only there, or a
  hint that it exists;
- a published block's structure changes, that is, a sequence, item, question or answer option is added,
  removed or moved;
- a student's work or progress disappears from their view;
- the number of a published block changes after students have seen it. Mini-project titles, emails and
  submission file names use it.

## Constraints

- **The co-admins rules hold.** Any course admin publishes a block. Only the main admin unpublishes, archives,
  disables, deletes and manages runs. Main-only buttons show greyed for a co-admin with the tip "Only the main
  admin can do this" (co-admins R5).
- **Overwrite protection holds.**
  - Publishing a block is a checked write against **that block's own subtree number** (B1). It asks "… Publish
    anyway?" only when someone else changed something inside that block. Its confirm names the last other
    writer of the block *(my call: the version's number would ask about every typo fixed in another block)*.
  - Publishing raises no number, as co-admins P2 says for publishing today.
  - Unpublishing is not a checked write, as Revert is not (co-admins P3). It changes no content.
- **No new dependencies.** No new Python or JavaScript dependencies; PostgreSQL only; app CSS in px, as the
  style check pins.
- **Screen widths.** Student screens work at 400px. The editor and the run screens are laptop-only.
- **Archives.** Every downloadable course uploads again (the owner's archive round-trip rule). An archive
  carries no published state, as today, and a copy of a version starts with no block published.
- **Seeds and fixtures.** Scripts and test fixtures that set a version's `state` to published directly must
  also mark its blocks published (`backend/scripts/seed_*.py`).

## Approaches

- **A. One number on the version:** "the first N blocks are published". The "in order" rule holds by
  construction, but what students may see depends on block positions. A bug that shifts positions would
  silently show or hide a block.
- **B. A publish time on each block** *(owner picked, 2026-12-07)*. Each block records when it was published,
  and the server keeps the published blocks first. What students may see is written on each block, so a
  reorder can never change it, and the editor can show "Published 5 Dec". The cost is a check on every block
  action that could break the order.
- **Dropped: a frozen copy of each published block, kept apart from the editable version.** It doubles the
  content, and every correction would have to reach both copies.

## The design

### B1. The data

- **Publish time.** A block gets a nullable publish time. A block is published when it has one.
- **The prefix rule.** In a version, the published blocks are always the first blocks by order, with no gap.
  The server keeps this rule on publish, unpublish, block add, block reorder and block delete.
- **Stable numbers.** A published block's stored `order` never changes. On publish, the block's `order` is set
  to the last published block's order plus one (1 for a version's first block). Unpublished blocks are always
  numbered above the last published one, so this never collides with another block. The database refuses two
  blocks of one version with the same order, checked at commit, so a reorder that swaps two blocks still
  works. The upgrade looks for existing ties (two blocks created at the same moment before a guard existed),
  reports them, and moves every block from the second tied one on past the version's highest order, keeping
  their sequence and reusing no number (plan call 10). In a version without old gaps, a block's stored order then
  equals its position.
  - Today's numbering is mixed. Screens number blocks by position. Mini-project titles, emails and file names
    use the stored order, which keeps gaps after a delete.
  - This rule ends the mix for every version without old gaps. The upgrade leaves the existing orders as they
    are *(my call: renumbering would change file names students already have)*. In an upgraded version with a
    gap, stored order and position keep disagreeing as they do today, but every number stays unique and
    stable.
- **A subtree number for each block.** Each block gets a change mark for its whole subtree, as the version has
  one for its whole tree. It is raised by every change inside the block, including adds, deletes, reorders
  and corrections. Publishing a block checks against it.
- **The version's `state` stays stored** and changes only on transitions:
  - **created → published** when its first block is published;
  - **published → created** when its last block is unpublished;
  - **archived** as today.

  The version's publish time is the time of its first block's publish, and is cleared with its last block
  *(my call: every reader of `state` and `published_at` keeps working, and today's rare published versions
  with no blocks stay published)*.

### B2. Publishing a block

Any course admin publishes **the first unpublished block** of a version that is neither archived nor disabled.
The server:

1. takes the version's lock and checks the block's subtree number (overwrite protection). On a version's first
   block it also checks the version settings' number, because publishing freezes them;
2. refuses any block other than the first unpublished one (409, with a sentence naming the block to publish
   first);
3. checks **that block** as today's publish checks the whole version: the block has a sequence, every
   sequence has an item, and every quiz has valid questions and answers;
4. renders that block's content as today's publish does, and on the first block also the version info;
5. sets the block's publish time and its stored order (B1); on the first block the version becomes
   **published**.

The confirm reads: `Publish block 3 "Eigenvalues"? Students in every run of this version see it at once.
After that it can only be corrected, not restructured.` The last-other-writer sentence follows when there is
one. On a version's first block it adds `This version can then be chosen for new runs.`

### B3. Unpublishing the last block

The main admin unpublishes **the last published block** of a version that is neither archived nor disabled.
The server refuses (409, with the reason) in these cases:

- **A student opened or answered an item in the block.** That is, a state row exists for one of its items from
  a user enrolled in the version, active or not. Rows of the course's admins (main and co) and of superusers
  never count, enrolled or not, so an admin checking a block as a test student can still undo it *(my
  call)*. The refusal says how many students opened the block.
- **A run has a mini-project for the block**, published or not *(my call: a draft mini-project would be left
  on a hidden block)*.
- **It is the only published block** and a run uses the version, or anyone is enrolled in it, active or not
  *(owner, 2026-12-07)*. From now on a draft never gets runs, so deleting a draft, importing into it and
  editing its settings stay safe as today. If the publish really was a mistake, the main admin deletes the still-empty run
  first.

Otherwise the server clears the publish time. When no block is left published, the version is **created**
again and its settings can be edited again. The confirm reads: `Unpublish block 3 "Eigenvalues"? Students no
longer see it, and it can be changed freely again.` Repeating it brings a version back to a full draft. This
**replaces today's "Revert to draft"** *(my call)*.

**Races.** Unpublishing must never pass its checks while one of those writes is landing:

- **On the block.** Unpublishing holds an exclusive advisory lock for the block. A student's first state row
  in the block (first track, first quiz submit; existing rows already refuse) and the creation of a
  mini-project take the **shared** form of it and re-check that the block is published. Being advisory, not a
  lock on the block's row, it never waits behind an author's save (which updates the block row) or a version
  copy.
- **On the version.** Creating a run and adding a student to a run take a lock that the unpublish of the only
  block also takes.
- **Archive and disable** take the version's lock, so neither can pass between a publish or an unpublish and
  its commit. Today they take none.
- **The old course-level enrol routes** (`POST /api/courses/{id}/enroll` and `/enroll-batch`) are retired. No
  screen uses them, and they enrol into a version chosen without the owner's new rule *(my call)*. Their
  tests set students up through them (about 50 calls), so those tests move to adding students to a run; the
  co-admins design's list of main-admin routes loses them.

Locks are taken in the existing order (`api/advisory.py`).

### B4. What can be edited

Inside a block:

| | Published block | Unpublished block |
|---|---|---|
| Block title, block info | yes (as published today) | yes |
| Sequences, items, questions, options: add, delete, move | no (409) | yes |
| Their texts and answers | today's published allow-lists | everything |

The rule for "unpublished" is **the block has no publish time and the version is neither archived nor
disabled**. An archived version allows nothing new, as today.

At version level, once at least one block is published:

- **Add a block:** yes. It goes after all blocks.
- **Reorder blocks:** unpublished blocks only, among themselves. The request names unpublished blocks only, and
  the server numbers them after the last published one *(my call)*.
- **Delete a block:** unpublished blocks only.
- **Version settings:** frozen, as for a published version today.
- **Files:** as today; see B5 for what students get. An upload now takes the version's write lock, because it
  writes reference records.
- **Imports** (archive, Open edX): only into an empty draft, as today.

No route moves a sequence or item to another block today, and none is added.

### B5. Students

These routes give students published blocks only, and refuse anything of an unpublished block as if it did not
exist (404). The refusals hold for admins and superusers on these routes too; their view of drafts is the Live
preview.

- **`/content`** returns published blocks only, for a published or an archived version.
- **Item tracking, quiz submit and quiz reveal** refuse an item of an unpublished block.
- **The student mini-project routes** resolve published blocks only, so the "Block not found" and
  "Mini-project not found" answers cannot reveal that an unpublished block exists.
- **`/my-courses` totals** count published blocks only.
- **Files.**
  - A student gets a course file only when a published block or the version info uses it, according to the
    reference records. An app's script has one too.
  - A file only an unpublished block uses is refused. So is a file nothing uses yet, such as one uploaded for
    the next block *(my call: names like "exercise-4-solutions.pdf" are easy to guess)*.
  - Uploading a file re-creates its references from the version's content. Replacing a picture that a
    published page uses therefore keeps it visible to students.
  - A link written as a full web address to one of the version's own files counts as a reference. Block info
    can link files only that way, so block info gets its own reference records (today a reference can name an
    item, a question or the version info, and saving block info records nothing).
  - An app item's reference comes from its script, not from its text. Every rebuild and every re-creation on
    upload keeps the script's reference, and skips a name with no file instead of failing.
  - The upgrade rebuilds every version's reference records once from its content, so a file a published page
    shows today is still shown after it.
  - Admins, and teachers of a run, get files as today.
- **Progress** counts published blocks only: the course card, "Your progress", "done", and the first block to
  open. When a block appears, a student who was done is no longer done; that is expected. This holds in every
  run of the version, including runs that have ended *(my call: their students still read the course; their
  teachers' tables and CSV change with it)*.
- **Block numbers** shown to students are positions among published blocks. In a version without old gaps
  they equal the stored order (B1).
- **An open page.** A student with a page open across an unpublish (possible only while nobody had touched the
  block) gets a 404 on tracking. The course page handles it quietly and loads the course again; today it
  handles only 403.

### B6. Teachers, runs and mini-projects

- **Creating a run.**
  - The main admin picks the version in the New run dialog. It lists the versions that are enabled, not
    archived and have at least one published block, newest first by the version's publish time, with the
    newest preselected. Each shows its label and "2 of 4 blocks
    published" or "Published" *(owner, 2026-12-07)*.
  - The server checks the chosen version: it belongs to the course, is enabled, is not archived and has a
    published block.
  - The run stays on that version.
  - The dialog and the run list take the version list from the server. Today they work it out themselves and
    disagree with the server.
- **Adding students to a run, and publishing a run,** are refused when its version has no published block.
  After the upgrade, a draft reverted under a run can be in that state *(my call)*.
- **Teacher views** cover published blocks only: the progress table, the dashboards, the CSV export, the
  mini-projects tab and its block picker. The blocks list a run's pages use, `GET /api/versions/{id}/blocks`,
  returns published blocks only to anyone who is not a course admin, and carries each block's publish time.
  The run pages show published blocks only, for the main admin too.
- **A mini-project** can be created only for a published block; otherwise the server answers 409 *(my call)*.
- **Version actions** (archive, disable, enable, delete) keep today's rules, where "published" now means "has a
  published block":
  - **Archiving** freezes the version, and its unpublished blocks stay hidden for good. When a block is
    unpublished, the Archive confirm says so: `Block 4 is not published and never will be in this version. 2
    runs use it.` *(my call: archiving a half-written version on purpose stays possible)*.
  - **Deleting** a draft that runs still use is answered with a plain 409, not a database error.

### B7. The editor and the versions page

The publish control moves from the version's transition bar to the blocks:

```
Version 3 · 2 of 4 blocks published            [Live preview] [Archive]
 ▸ Block 1  Vectors        ● Published 3 Dec
 ▸ Block 2  Matrices       ● Published 5 Dec          [Unpublish]   ← last one; greyed for a co-admin
 ▸ Block 3  Eigenvalues    Draft                      [Publish block 3]
 ▸ Block 4  SVD            Draft
```

- **Publish.** Only the first unpublished block shows **Publish block N**, so nobody tries to publish out of
  order.
- **Unpublish** appears on the last published block only. It is greyed for a co-admin, with the main-admin
  tip. A refusal because of student work explains itself.
- **Frozen controls.** A published block's structure controls are disabled with a reason, as a published
  version's are today. Moving blocks offers unpublished blocks only.
- **The versions page** shows the state as "Draft", "2 of 4 blocks published", "Published" (every block) or
  "Archived".
- **Live preview** still shows the whole version, and marks unpublished blocks "Not published yet" *(my
  call)*.
- **Rights on the client.** The client derives a block's rights from the block's publish time together with
  the version's state and `is_disabled`, as `lib/versionPermissions.ts` does today for the version.

### B8. Upgrade

- **Published or archived versions today:** every block gets the version's publish time. Their orders are
  left as they are.
- **Reference records:** rebuilt once for every version from its content (B5).
- **Drafts:** no block is published.
- **`state`:** not changed by the upgrade.
- **Nothing a student or teacher sees changes at the upgrade**, except in a version with old ties: there the
  moved blocks' new numbers show at once in mini-project titles, and in the names of files uploaded later.

### B9. Docs

In this branch:

- PROJECT.md's description of version states describes publishing by block;
- the publishing section of the website's Authoring page describes publishing by block.

The Teaching page and both co-admins page changes go in the same release
(`docs/backlog/website-roles-and-block-publishing.md`).

## Tests that matter most

- **Publishing:**
  - publishing out of order is refused;
  - two admins publishing at once publish one block, not two;
  - a block that fails its checks stays unpublished;
  - publishing sets the stored order to the last published order plus one, and nothing later changes it;
  - in an upgraded version with orders 1 and 3, a block added and published gets 4, and its mini-project's
    files do not collide with block 3's;
  - the database refuses two blocks of one version with the same order;
  - every write inside a block raises its subtree number;
  - publishing a version's first block asks when someone else changed the version settings;
  - the "Publish anyway?" question comes only for a change inside that block.
- **The freeze:**
  - every structure route refuses inside a published block and works inside an unpublished one;
  - every structure route refuses inside an archived version's unpublished block;
  - a reorder can never change a published block's stored order;
  - deleting a published block is refused.
- **Unpublishing:**
  - refused for a co-admin;
  - refused when an enrolled student, active or not, has a state row for any item of the block;
  - an enrolled admin's own row does not refuse it;
  - refused when any run has a mini-project for the block;
  - the only published block is refused while a run uses the version;
  - allowed otherwise; the last one makes the version a draft again.
- **Races:** each of the writers in B3 and an unpublish, in both orders: neither leaves a state row, a
  mini-project or a run behind a hidden block.
- **Students:**
  - `/content` hides unpublished blocks;
  - track, submit and reveal give 404 for an unpublished block's item;
  - the mini-project routes answer the same for an unpublished block and a missing one;
  - a file used only by an unpublished block is refused, and so is an unreferenced file;
  - a file shared with a published block is served, and a re-uploaded file a published page uses is served;
  - a file a published page links as a full web address is served;
  - a file re-uploaded before the upgrade is still served after it;
  - an app in a published block still loads after the upgrade, and after its script is uploaded again;
  - a file linked from published block info is served;
  - progress totals count published blocks only.
- **Teachers:**
  - the dashboard, CSV and blocks list show published blocks only;
  - a mini-project for an unpublished block is refused.
- **Runs:**
  - the main admin can choose an older enabled version with a published block;
  - a version with none, a disabled version and an archived version are refused;
  - adding students to, or publishing, a run on a version with no published block is refused.
- **Upgrade:** published and archived versions come out fully published, with their orders unchanged; drafts
  come out with none; reference records are rebuilt.

## Left to the builder

- **Names:** the column names, and whether a block also records who published it; the endpoint names for
  publishing and unpublishing a block.
- **The subtree mark:** columns, and how `raise_numbers` reaches the block above a change.
- **Locks:** the mechanism behind "Races" in B3 (row locks or advisory locks), within the existing lock order,
  with the student side always shared.
- **Screens and wording:** the exact placement of the block controls within the editor's existing styles, and
  the confirm wording beyond the sentences above.
- **Files:** how references are matched to blocks, and re-created on upload; the block-info reference records.
- **Two numbers in one publish:** how a first-block publish sends both the block's and the settings' numbers
  (today the header carries one).
- **Retiring the old routes:** how the removed whole-version Publish and Revert endpoints and buttons are
  retired, and the order of the work.
