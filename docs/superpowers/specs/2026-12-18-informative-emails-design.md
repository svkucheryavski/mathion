# More informative notification emails — design

Backlog item: `docs/backlog/informative-notification-emails.md`. Approved by the owner 2026-12-18.

## Why

The owner: emails such as an enrolment should say more, for example "you were enrolled in COURSE_NAME by
TEACHER_NAME", and course names go in quotation marks. Today the six emails name only the run title, unquoted
in the subject, and never say which course or who did it.

## Goals

- Each email says what happened, in which course and run, and who did it.
- Every course, run and mini-project name is in double quotes, in the subject and the body.
- The subject names the course (students know the course better than the run title).

## Non-goals

- No new email kinds, no deadlines, no reminders (the deadline-reminders backlog item covers those).
- No database change: who acted goes into the queued email's JSON `payload`.
- No change to when emails go, who gets them, or the skip rules.

## Anti-goals

- Never show an email address where a name is missing (the 2026-11-12 greeting rule, applied to every name).
- Never a stale name: names are read when the email is sent, not when it is queued.

## Approaches

1. **Record the actor's id in the payload; read names at send time** (picked). A renamed person shows the
   new name; an old row without an actor still sends, without the "by" part.
2. Store the actor's name as text in the payload. Simpler to render, but a name changed before the email
   goes shows the old one, and teacher lists would need a snapshot too.
3. Leave the actor out and list only the run's teachers. Nothing new recorded, but the owner chose to show
   both who did it and who teaches (answer "Both", 2026-12-18).

## The emails

Bodies keep the "Hi <name>," greeting, the "Open it:"/"View it:" link and the "— <site name>" sign-off.

| Email | Subject | Body sentence |
|---|---|---|
| Enrolled | You've been enrolled in "Linear Algebra" | Anna Berg enrolled you in "Spring 2027" (1 Feb – 30 Jun 2027), a run of the course "Linear Algebra". Your teachers: Anna Berg, Ole Hansen. |
| Made teacher | You're teaching "Linear Algebra" | Anna Berg added you as a teacher on "Spring 2027" (1 Feb – 30 Jun 2027), a run of the course "Linear Algebra". Other teacher: Ole Hansen. |
| Evaluation | New evaluation in "Linear Algebra" | Anna Berg evaluated your submission to the mini-project "Vectors" in "Spring 2027", a run of the course "Linear Algebra". Result: Minor revision. |
| Mini-project | New mini-project in "Linear Algebra" | A new mini-project "Vectors" is available in "Spring 2027", a run of the course "Linear Algebra". |
| Course admin | You are now the admin of "Linear Algebra" | Sergey Kucheryavskiy made you the admin of the course "Linear Algebra" on Mathion. You can work on it in the course editor. |
| Co-admin | You are now a co-admin of "Linear Algebra" | Anna Berg added you as a co-admin of the course "Linear Algebra" on Mathion. You can work on it in the course editor. |

Without an actor name the sentence starts with what happened: "You've been enrolled in …", "You've been
added as a teacher on …", "Your submission to the mini-project … in …, has been evaluated.", "You are now the admin of the course
…", "You are now a co-admin of the course …".

## Decided

- The actor is the signed-in person who did the action: the teacher or admin adding a student, the course
  admin adding a teacher or a co-admin, the evaluator, the superuser assigning a course admin.
- An actor with no name, a deleted actor, and a row queued before this change all drop the "by" part.
- Someone acting on themselves (an admin adding themselves as a teacher, the superuser making themselves a
  course admin) also drops the "by" part (owner, 2026-12-18, after review).
- A mini-project is named by its block's title, as students see it ("Mini-project: Vectors"); a blank title
  reads "Untitled block" (owner, 2026-12-18, after review).
- The run's dates sit next to the run's title, not after the course name (owner, 2026-12-18, after review).
- A name in a subject line has its line breaks turned into spaces, so the email cannot fail for good.
- Teacher list: the run's teachers with a name and an account that is not disabled (my call after review:
  a disabled account no longer teaches), in the order they were added; teachers without a name are
  left out; the line goes when none has a name. One name reads "Your teacher: …" / "Other teacher: …"
  (owner, 2026-12-18, after the whole-branch review). "Other teachers" leaves out the recipient by
  account, not by name.
- The evaluation email shows the result in the app's words (Accepted, Minor revision, Major revision,
  Rejected), read from the evaluation when sent; not the score or the feedback.
- Dates: "1 Feb – 30 Jun 2027", or "1 Sep 2026 – 30 Jun 2027" when the years differ (run dates have no
  time, so no time zone question).

## My calls (flagged to the owner in the design message)

- Names only in the teacher list; no deadline in the mini-project email.
- The automatic acceptance of a resubmission records no actor, so it reads "Your submission to the mini-project …
  in …, has been evaluated. Result: Accepted." (no person did it).
- A co-admin or admin email already waiting in the queue is not added twice (existing rule); it keeps the
  first actor.

## Left to the builder

- Where names are loaded (the dispatcher's context builder is the natural place) and the payload key name.
- Tests: per-template text, the no-name and old-row paths, and that each queue site records the actor.
