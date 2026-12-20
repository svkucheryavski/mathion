# Deadline reminders and the teacher summary: design

Backlog item: `docs/backlog/scheduled-reminders-and-teacher-summary.md`. It adapts §7 of the April design.

## What and why

Today Mathion sends an email only when somebody does something. Nothing is sent because a deadline is near or
has passed. The April design promised both. This adds three emails:

1. **Report due soon**, to students, 3 days before a mini-project's deadline.
2. **Revised report due soon**, to students, 2 days before a revision is due.
3. **Deadline passed**, to the run's teachers, soon after the deadline: who handed in, who did not, and how
   many reports wait for an evaluation.

### Decided by the owner (2026-12-20)

- One reminder per deadline, only to students whose group has not handed in.
- One teacher summary per mini-project, soon after its deadline. The revision date gets none.
- Never an email about the hidden hard deadline. Students know one deadline.
- Emails show dates in the site's time zone, a new setting. Until it is set they show UTC and say so.
- The two emails we already send, "New mini-project" and "New evaluation", name the due date.
- Set up asks for the time zone next to the site's name.
- When a teacher moves a deadline, the emails are sent again for the new date. Nobody gets the same email
  twice for the same date.

### Not part of this

No settings per course or per person, no opting out, no emails to course admins who are not teachers of the
run, no weekly digests.

## The emails

"The deadline" is the date the student pages show: the soft deadline, or the hard one when no soft one is set.
All three have the greeting, link and sign-off that today's emails have.

### 1. Report due soon

> Subject: Report due soon in "Linear Algebra"
>
> Hi Maria,
>
> Your group hasn't handed in the report for the mini-project "Vectors" in "Spring 2027", a run of the
> course "Linear Algebra". It is due on 14 Jan 2027 at 23:59.

When the group's last report was rejected, it starts: Your group needs to hand in a new report for the
mini-project "Vectors" in …

### 2. Revised report due soon

> Subject: Revised report due soon in "Linear Algebra"
>
> Your group hasn't handed in the revised report for the mini-project "Vectors" in "Spring 2027", a run of
> the course "Linear Algebra". It is due on 1 Feb 2027 at 23:59.

In both, a person who was already sent a different date for it, in a reminder or in one of the two emails
below, reads: "The deadline has moved: it is now due on …". "New mini-project" counts only for the first
report, "New evaluation" only for the revision.

### 3. Deadline passed

> Subject: Mini-project deadline passed in "Linear Algebra"
>
> The deadline for the mini-project "Vectors" in "Spring 2027", a run of the course "Linear Algebra", was
> 14 Jan 2027 at 23:59.
>
> Not handed in by the deadline (1): Group C
> Rejected, no new report (1): Group E
> Handed in: 3 groups
> Waiting for an evaluation: 2 reports
> Students without a group: 1

The link opens the run's Submissions tab. A line with nothing to say is left out, but "Handed in: 0 groups" is
said. Each group is on one of the first three lines only:

1. "Rejected, no new report" if its last report was rejected;
2. else "Handed in" if its last report, leaving revised ones out, came by the deadline;
3. else "Not handed in by the deadline".

"Waiting for an evaluation" counts every group whose last report nobody has evaluated yet, late ones too, so
it overlaps the lines above. Disabled groups are left out. A group with no report is left out when nobody in
it could hand in: it is empty, or its students' accounts are disabled or they have moved to another run. Such
students are not counted as without a group either.

### Two emails we already send

"New mini-project" and "New evaluation" don't say when the report is due. They get one more sentence:

- New mini-project: "The report is due on 14 Jan 2027 at 23:59."
- New evaluation that asks for a revision: "The revised report is due on 1 Feb 2027 at 23:59."

The date is the one the student pages show when the email is sent. The sentence is left out when that date has
passed, the group has already handed in or is disabled, the result no longer asks for a revision, or the run is
no longer the student's current one.

## Who gets them, and when

Once an hour Mathion looks for mini-projects whose email is due.

| Email | Sent | To |
|---|---|---|
| Report due soon | 3 days before the deadline | students whose group has handed in nothing, or whose last report was rejected |
| Revised report due soon | 2 days before the revision is due | students whose group's last report was evaluated and needs a revision |
| Deadline passed | 10 minutes after the deadline, so a report being saved at that moment is counted | the run's teachers |

A report that waits for an evaluation or was accepted gets no reminder. Normally each email goes within the
hour. If it could not go then, it goes at the next look, until 6 hours before the deadline for a reminder, and
until 1 day after it for the summary. This covers a server that was down, a student who joins a group late,
and a deadline moved to tomorrow. After that nothing is sent.

All three need the mini-project, its block and the run published, and the course version not disabled. A
student also gets a reminder only if they can act on it: the run is their current one, they are in a group,
and neither the group nor the account is disabled. Teachers with a disabled account get no summary.

**Already told.** A student who was sent this same date in one of the two emails above, after the 3 or 2 days
started, gets no reminder for it. "New mini-project" counts for the first report, "New evaluation" for the
revision. If that email is still waiting to go, the reminder waits for it.

**Checked again before sending.** If the group has handed in, the deadline has moved, the time to send has
ended or any rule above no longer holds, the email is dropped. A dropped email does not count as sent: if the
teacher undoes the change in time, it goes after all.

**Email off.** Nothing is prepared while email is off. When it is turned on in time, the email goes at the
next look. The developer outbox counts as email on.

### Accepted

- Any change of the deadline, even by a few minutes, is a new deadline and sends again.
- A deadline moved and then moved back sends nothing new for the first date, as that one was already sent.
- If the server crashes between sending an email and noting that it was sent, that email goes twice. All of
  Mathion's emails work this way; the other choice is to lose some.
- An address the mail server refuses for good gets no more tries, and one it refuses for now gets none after
  about 8 hours, as today.
- Something that changes in the seconds while an email is being sent cannot be taken back.
- A mini-project published less than a day after its soft deadline sends its summary within the hour.

## The time zone

Settings gets a **Time zone** line in its Site card, and the card gets a pencil like the others. The dialog
has one list of time zones. When none is saved, the superuser's own browser zone is chosen in the list; if the
server does not know that zone, nothing is chosen and Save waits. A zone chosen this way can be saved as it
is. The card says "Not set: emails show times in UTC" until then. The note "Set on the server" moves next to
the address.

- With a zone: "14 Jan 2027 at 23:59".
- Without: "14 Jan 2027 at 22:59 UTC".

Only emails use it. The web pages keep showing each person's own local time.

Set up asks for it too, in the step with the site's name, so a new site does not start with UTC. The step is
done as before. While no zone is saved and one is chosen, the button is Save and continue, which saves the
zone with the rest; leaving or skipping the step saves nothing and does not ask about the zone if nobody
changed it.

## Approaches

1. **Prepare the emails in the existing sender, and use the notification log to see what was sent** (picked).
   The email sender already runs as a single process and already does an hourly cleanup. Each prepared email
   is a normal row in the notification log that names the mini-project and the deadline it is about. Retries,
   "email off" and the failure line in Settings work as they do now.
2. Schedule each email when a teacher saves a deadline. No hourly look, but every later change (a moved
   deadline, a new student, a hand-in) must find and fix the scheduled emails.
3. A scheduler library or a cron job on the server. A new dependency, or one more thing to install, for
   nothing the first way cannot do.

## How it is built

- A new module `mathion/deadline_emails.py`: `queue_if_due(state, now)`, called in the sender's loop next to
  the hourly cleanup. One query and one transaction per email kind; a failure is logged and tried again the
  next hour, and never stops the other kinds or the sending. The hour counts as used only when a look ran.
- New kinds `mini_project_due`, `mini_project_revision_due`, `mini_project_summary`, with the payload
  `run_id`, `mini_project_id` and `deadline`. The two existing emails record the deadline they named when they
  are sent.
- "Already prepared" is a row for the same person, kind, mini-project and deadline that was sent, is waiting or
  failed for good; not one closed as skipped. Deadlines are compared as moments in time, never as text.
- The check before sending uses the same conditions as the query, for one person, so the two cannot disagree;
  only "already prepared" is left out, as the row would find itself. It takes the current time.
- `site_settings.time_zone`, empty by default (one migration). The server sends the list of zones it knows and
  refuses any other. If it no longer knows the saved zone, emails use UTC and say so, and the Site card says it.
- No new package: Python's `zoneinfo`. The image build opens one zone, so an image without zone data fails.

## Texts to update

The April design §7, `site/learning.html`, `site/teaching.html`, `site/running.html` with a new picture of the
Settings page, and a release note. The backlog item is removed.

## Tests

- Each edge of the sending times, with a clock passed in, against the real database.
- Every condition above, one test each, both when preparing and just before sending.
- A second hourly look adds nothing; a moved deadline adds one; moving it back adds none if the first was sent,
  and one if it was dropped.
- A deadline moved from today to tomorrow; a student added to a group on the last day.
- No text names the hard deadline, checked with a mini-project that has both dates.
- The time zone across a change to summer time, unset, and unknown.
- The real app: scratch course, three mini-projects, emails written to files and read.
