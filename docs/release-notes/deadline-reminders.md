# Deadline reminders and the teacher summary

Mathion now sends three new emails about mini-projects:

- **Report due soon.** Three days before the deadline students see, every
  member of a group that has not handed in a report gets a reminder. A group
  whose last report was rejected is asked for a new one.
- **Revised report due soon.** Two days before the resubmission deadline, the
  members of a group whose report needs a revision get a reminder if the
  revised report has not arrived.
- **Mini-project deadline passed.** Soon after the deadline students see, the
  run's teachers get one email for it: the groups that had not handed in by
  then, the groups whose report was rejected and that have sent no new one, how
  many groups handed in on time, how many reports wait for an evaluation, and
  how many students have no group.

Students are never reminded of a hidden hard deadline. A reminder goes only to
students on their current run, and it is checked again just before it is sent:
a group that has handed in meanwhile gets nothing. When a deadline is moved, the
students who still have to hand in get a new reminder, unless the new date is
6 hours away or less; it says the deadline has moved to those who had an email
with the old date. A student who has just had an email naming the date gets no
separate reminder.

The email "New mini-project" now names the date the report is due, and "New
evaluation" names the date a revised report is due when it asks for one; a date
that has already passed is left out.

Every deadline in an email is in the site's time zone. Choose it in
**Settings** after the update (Set up asks for it too, next to the site name).
Until it is set, emails show deadlines in UTC and say so.

The update adds one database change; `mathion update` applies it. Going back to
an older Mathion needs the backup that `mathion update` makes first.
