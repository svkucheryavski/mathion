# Past courses — design

Backlog round 4, item 6 (`student-course-history-page`, `archived-version-banner`). Owner decisions of
2026-12-19 are marked **(owner)**; my calls are marked **(my call)**.

## 1. Why

A student who moves to a newer version of a course, or who is taken off it, keeps a record in the database,
but no page leads to it. The April design (§4) promises that older enrolments stay reachable and (§5) that
students can look back at their runs.

Reading the code showed two more problems on the way there:

- A course the student was taken off still has a card, "Past enrolment", but it opens on "Course not
  available": the page also asks for the mini-projects, which are refused. The pictures and files are refused
  as well.
- A student may be in only one published run of a course, **also when that run has ended**. To add last
  year's student to this year's run, the teacher must first remove them from last year's run. That takes them
  off last year's roster and cuts them off from their old hand-ins and feedback.

## 2. Goals and non-goals

**Goals**
- "Your courses" gets a second part, "Past courses" **(owner)**.
- A past course can be read: content, progress, quiz results. Nothing in it can be changed.
- Old mini-projects can be read too: the group's hand-ins, evaluations and feedback files **(owner)**.
- A run that has ended no longer stops its students from joining a new run **(owner)**.
- Every run starts fresh: progress and quiz attempts belong to the run, not to the version **(owner, 2026-12-20;
  changes April §4)**.

**Non-goals**
- A course whose run has ended does not move: it stays with the current courses and works fully until the
  student leaves it or joins another run **(owner)**.
- Students still taking an archived version see no notice **(owner)**.
- Students cannot join a newer version themselves.
- Progress and quiz attempts do not move between versions or runs. There is no "continue from the last run" and
  no reset of quiz attempts **(owner)**.
- No changes to the teacher's or the admin's pages, except the list and texts in sections 4 and 4a.

**Anti-goals**
- A student seeing more of an old run than they could while it was their current one.
- A student losing a current course because an old run still exists.

## 3. Words

- **Ended run:** its end date is before today by the server's clock, the test that disabling a version uses.
- **Current run:** the run a student's course page belongs to. It is stored with their enrolment and changes
  only as section 4 says, never by itself. The active enrolment is always on its version. While it is
  unpublished, its mini-projects, teachers and group are hidden, as now; progress still goes to it.
- **Past run:** any other published run on an enabled version with the student on its roster.
- **Left version:** an enabled version with an inactive enrolment of the student and none of their published
  runs on it. This is what stays after a teacher removes a student. The ended enrolment keeps the run it was
  for.

An active enrolment on a disabled version counts as none on the pages below. Today the current run is worked out
each time as the one that starts last.

## 4. Joining a new run

**The rule.** A student can be on many published runs of a course, but on only one that has not ended. It is
checked where the app checks today, when a student is added or imported and when a run is published, and also
when the dates of a published run change. A refused date change shows the list of students as a refused publish
does, with its own sentence: "These dates would put N students in two runs at the same time." A change
is refused only for a clash it creates, never for one that was already there.

So an ended run never blocks, and an ended run can be unpublished, corrected and published again while its
students are in this year's run. A new run that has not started yet counts as "not ended": last year's
students can be added to it from the day after their old run ends.

**When the current run changes.**

| What happens | The student's current run |
|---|---|
| They are added to a published run, or such a run of theirs is published or gets new dates, and it has not ended | becomes this run |
| They are added to a run that has ended | becomes this run if they have none, or theirs ended earlier |
| They are taken off their current run, or it is deleted | becomes the published run of theirs, on an enabled version, that ends last; else an unpublished one; else one on a disabled version; else none, and the enrolment ends |
| Anything else: a run ends, is unpublished, an ended run is published or edited, a version is disabled or enabled | stays |

Same end date: the run that starts last, then the highest id.

- A student has at most one active enrolment in a course; every change ends the others, also on a disabled
  version. Being added to a run always leaves an enrolment on its version, if only an inactive one.
- A student added to this year's run by mistake and removed again gets last year's course back.
- Correcting last year's dates, or unpublishing this year's run for a correction, moves nobody.

**One way out of a course.** Students join and leave only through runs. The server still has an old address that
takes a student off the whole course while leaving them on the rosters; no page uses it, and it would make the
table above ambiguous. It is retired, as its counterpart for enrolling was on 2026-12-07. Anyone it was used on
is still on a roster, so if that run has not ended, a later publish or date change there enrols them again.
**(my call)**

Today publishing and deleting a run leave enrolments as they are, which can leave a student on the wrong
version. **(my call)**

**Two people at once.** Adding, importing, removing, publishing, unpublishing, deleting and changing dates, and
enabling or disabling a version, all take the course's enrolment lock first and then read the run and version
again, so two requests cannot together create what the rule forbids.

**Records from before the update.** The update stores a current run for the enrolments, once:
- a student with an active enrolment who is on a published run that has not ended: that run, or with two of them
  the one that is current today; the active enrolment moves to its version if it is elsewhere, or they could no
  longer hand in;
- otherwise the active enrolment stays, the newest on an enabled version if there are two;
- every other enrolment, active or ended, gets the run of theirs on its version that ended last, a published one
  first, or none if they are on no run of it;
- somebody without an active enrolment gets none from the update.

A student enrolled in a version without a run, who can still hand in to an ended run of another version today,
can only read that run afterwards.

**What teachers notice**
- Last year's roster, submissions and evaluations stay complete.
- A student who has joined a new run cannot hand in for the old one any more. A revision asked for there can
  come only from others in the group who are still in it.
- Deleting a run also deletes the progress made in it, also of students who were taken off it. The dialog says
  so, also when the roster is empty. A student whose only run it was finds the course in their past courses,
  without progress. Today they keep both. **(my call)**
- A run with hand-ins cannot be shortened (as now), so its students are free the day after its end date.
- The website's sentence "A student can be on the roster of only one published run of the same course" becomes
  "A student can be on only one run of the same course at a time; once it has ended, they can join a new one."

## 4a. Progress belongs to the run

**The rule.** What a student has covered, their quiz answers, scores and used attempts are kept per student,
item and **run**. A student who joins a new run starts with nothing covered and all attempts, also when the run
uses the same version. Last year's results stay as they were, for the student and for last year's teacher.

| Situation | Progress |
|---|---|
| Current course | read from and saved to the current run |
| Past run | that run's own, read-only |
| Taken off a run and added to the same run again | continues where it was |
| Left version | the run the ended enrolment was for, read-only |
| Run unpublished and published again | nothing changes |
| Run deleted | deleted with it |
| No run: the superuser, admins who are not students, an active enrolment without a run | read and saved under "no run"; not carried into a run |

There is one record per student, item and run, also for "no run". An admin who is also a student of the course
uses their run like any student; Live preview stays separate and saves nothing.

**The page says which run it is for.** The course page learns its run, or "no run", when it loads and names it
when it saves progress or submits a quiz. If the student has been moved meanwhile, the server refuses. The page
then loads the course anew and says "You have been moved to another run of this course.", or, if they were taken
off it, "You are no longer enrolled in this course." Nothing shown, marked or typed for the old run stays: late
answers from the server are dropped, and so are quiz answers not yet submitted. So a page left open cannot use
up an attempt in the new run.

**The teacher's progress table**, its details and the CSV file show the progress of that run only.

**Quizzes in past courses while retaking.** A student could look up last year's quiz while answering it again
this year: the correct answers, or their own answers if the score was full. A new run often uses a copied
version with the same questions, and Mathion cannot tell which quizzes are the same. So while a student's
current run has not ended, quizzes in that course's past pages show only the score; after it, also their answers
and, if all attempts were used, the correct ones. **(owner)** This does not make the quiz new: the student may
remember the answers. If a result matters, the teacher changes the questions in a new version.

**Existing records.** Today every run of a version shows the same progress of a student. The update gives each
of the student's runs of that version its own copy, so every page and table looks the same the day after, and
the runs go separate ways from then on. Nothing is deleted. Two things follow:
- A student already added to a coming run of the same version finds their earlier progress there too. Only
  students added after the update start fresh.
- Progress of somebody on no run of the version becomes "no run" and shows in the left version. If they are
  added to their old run again, they start fresh, because the old roster entry is gone.

The change is one step that happens completely or not at all. Going back to the older app version needs the
backup taken before the update, because separate records cannot be joined without losing some.

## 5. "Your courses"

- The main list shows active enrolments, as now. The "Past enrolment" cards move out of it.
- Below it, the heading **Past courses**, only when there is at least one.
- One card for each past run, the last ended first, then one for each left version, the last joined first. It
  shows the course name; for a run, its title and dates ("Autumn 2025 · 1 Sep – 20 Dec 2025"); the progress
  line; and "Past course". The whole card is a link.
- A course admin with a past enrolment gets the past card as well as their usual admin card.
- If the past list cannot be loaded, the main list still shows, with a short message and Retry below it.

## 6. The past pages

| Page | Address |
|---|---|
| Course, past run | `/courses/:slug/past/run/:runId` |
| Course, left version | `/courses/:slug/past/version/:versionId` |
| A sequence | either of these + `/seq/:sequenceId` |
| Mini-project | `/courses/:slug/past/run/:runId/blocks/:blockSlug/mini-project` |

They are the pages students already know, opened read-only. Every page starts with one line:

- enrolled in a version made later: "This is an earlier version of the course. You are now in a newer version."
  and the link "Open the current course" **(owner)**;
- enrolled in the same version, or in one made before it: "This is an earlier run of the course." and the same
  link;
- no active enrolment on an enabled version: "You are no longer enrolled in this course. You can still read it."

What differs from the current course:

- **Progress** marks and counts show what was reached. Opening an item records nothing and marks nothing.
- **Quizzes** show the student's last score and answers, with the limit in section 4a, or the unanswered
  questions if they never tried. There is no Submit, "Try again" or "attempts left", and no answer can be
  changed. The correct answers show only when all attempts were used, as now. Answers being written in the
  current course are not shown and not lost.
- **Mini-projects** show the assignment, the group, the hand-ins and the evaluations with their files. There is
  no hand-in form, no deadline card on the course page and no "overdue".
- **The teachers card** shows the teachers of that past run, as April's run page does. A left version has none.
- Interactive apps run as usual; nothing they report is saved, and "Marked covered once opened" is not shown.

**Other addresses.**
- The normal course address, when the student has no active enrolment on an enabled version but has a past
  course: goes to the first card of the Past courses list for that course.
- A past address whose run or version is the current one again: goes to the normal course page.
- Anything the student has no past record of, and any disabled version or unpublished run: "Course not
  available".
- Emails link to the normal course address, as now. An evaluation written after the student has moved on opens
  their current course; the evaluation itself is under Past courses.

## 7. Who may read and write

The server decides all of this; the pages only follow.

| What | Current course | Past run | Left version |
|---|---|---|---|
| Content and own progress | yes | yes | yes |
| The version's pictures and files | yes | yes (new) | yes (new) |
| Correct answers, all attempts used | yes | yes (new), see 4a | yes (new), see 4a |
| Quiz answers, reading progress | yes | no | no |
| Mini-projects, own group's work, its files | yes | yes (new page) | no |
| Handing in | yes | no (new) | no |

- **Files:** a student may get only files that a published block, the version's info or a visible mini-project
  uses, exactly as for a current course.
- **Removed students** can already read the text of a course they were taken off, including blocks published
  later. Now its pictures and files open too, and their quiz answers if they used all attempts. This also holds
  for someone added by mistake. To lock a version for everybody, the main admin disables it.
- **Handing in** is accepted only for the student's current run. Today the server accepts it for any published
  run they are on. Run, group and deadline are checked again under the locks just before the file is stored. The
  page also says for which group it hands in: if a teacher has moved the student meanwhile, the hand-in is
  refused and the page reloads, so one group's report cannot land in another group.
- **Saving progress and quiz answers** is accepted only for the current run, named by the page, or under "no
  run" for the superuser, an admin who is not a student, or an active enrolment without a run. Today progress is
  saved for an inactive enrolment too.
- **Reading progress:** their own only: the current run, a past run, a left version, or "no run".
- **Unpublished:** unpublishing a past run hides it. If the student has no other published run on its version
  and is not enrolled in it now, the content stays readable as a left version.
- **Disabled version:** hides everything of it from students. Today their hand-ins, evaluations, feedback files
  and the run's files still open by their own address, and a hand-in is still accepted. One shared check now
  covers all of them: published run, enabled version, published mini-project and block, and, for hand-ins,
  evaluations and feedback, the student's own group. Run files need only a place on the roster, as now.
- **Admins and the superuser** keep the rights they have today.

**Photos** follow the existing rule: seen only where the name shows. A past run counts like the current one:
its teachers, the student's own group, and the people named on the group's hand-ins and evaluations. Teachers
of last year's run keep seeing the photos of its students, because the students now stay on its roster.

## 8. Approaches

- **A. Reuse the student pages, opened read-only (chosen).** Live preview already swaps where these pages load
  from and send to, so past pages cannot drift from the real ones. Preview sets that once for a whole tab; past
  and current pages share a tab, so this must change: each page gets its own source, fixed when it opens and
  kept by everything on it until it closes. The loaded course is kept under its run or version, not only its
  slug, so one page never shows another's data. Read-only pages touch neither the saved answers being written
  nor the progress in memory. When the run changes, the page and every item on it are built anew, and an item
  counts as covered only after the server has accepted it. The mini-project page joins this; today it loads by
  itself.
- **B. Separate, simpler history pages.** Less risk for the current pages, but a second copy of the course page,
  the player, six question types and the mini-project page.
- **C. A version or run choice on the normal address.** Fewer addresses, but every request and every save on the
  current pages would need to know which course it is in; one mistake writes to the wrong one.

## 9. Testing

- **Roster rule:** add, import, publish and date change, each with the other run ended, going and future; an old
  clash does not block an unrelated date change; every row of the table in section 4, always at most one active
  enrolment per course; nothing changes when a day passes; two requests at once; the update, on each kind of old
  record.
- **Progress per run:** every row of the table in section 4a; two runs of one version, each with its own marks,
  attempts, score, dashboard and CSV; a page left open across a move, with an answer still on its way; two first
  saves at once; what a past quiz shows before and after the current run ends, also asked directly from the
  server; the update, for students on no, one and two runs.
- **Access:** each cell of the table in section 7, each also with a disabled version, an unpublished run, an
  unpublished mini-project, another group's work and another student's past run; every file address too.
- **Photos:** the people of a past run yes; another group of it, and people of a run the student was taken off,
  no.
- **Pages:** a past page never sends a write, checked on the requests, also when leaving it for the current
  course; an answer being written in the current course survives a visit to the past page; each line of section
  6's notice; the redirects; Back and Forward between current and past; signing out on a past page.
- **Browser pass** on the dev servers, desktop and 400 px, Chrome, Firefox and WebKit; one Safari look.

## 10. What users are told

- Release note: past courses; joining a new run after the old one ended; every run starts fresh; hand-ins only
  for the current run.
- Website: `learning.html` (Past courses), `teaching.html` (the sentence in section 4; every run starts fresh;
  change the questions if a retaken quiz must count).
- The update changes two tables, progress and enrolments, and corrects the old records described in section 4.
  Existing records show up in Past courses at once, as far as the old rosters still hold the student.
- It is built in this order: progress per run, joining a new run, past courses.