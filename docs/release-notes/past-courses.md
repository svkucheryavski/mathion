# Past courses, and a fresh start in every run

Students can now read the courses they took before. Below "Your courses" there
is a list "Past courses": their earlier runs, and courses they were taken off.
A past course opens as the pages they know, read-only: the lessons, their
progress, their last quiz answers and, for a run, the mini-projects with their
group's reports and the feedback. A line at the top says what it is and links
to the current course.

A student can join a new run of a course once the old one has ended. Before, a
student could be in only one published run of a course. Two runs of a course at
the same time are still not possible: Mathion checks this when a student is
added or imported, when a run is published and when its dates change.

Every run now has its own progress. A student who joins a new run starts with
nothing covered and all quiz attempts, also when it uses the same version of the
course. Last year's results stay in last year's run, for the student and for
its teachers. While a student takes the course again, the old quizzes show only
the score; after the new run has ended they show the answers again.

What else changes for teachers:

- Reports can be handed in only for the student's current run. Somebody who has
  moved to a new run cannot hand in for the old group any more.
- Deleting a run also deletes the progress made in it. The dialog says so.
- If a student is moved to another run while a course page is open, the page
  loads the new run and says so when it notices. Quiz answers meant for the old
  run are refused, so they never use up an attempt in the new one.
- If someone else signs in from a second tab, a report handed in from the first
  tab is no longer recorded under their name; the first tab reloads.

The update adds one database change; `mathion update` applies it. Nothing is
deleted: each run gets its own copy of the progress its students have now. Two
things follow:

- A student who is already in a coming run of the same version keeps the
  earlier progress there too. Students added after the update start fresh.
- Progress of a student who is on no run of a version stays with the version.
  If they are added to their old run again, they start fresh.

Going back to an older Mathion needs the backup that `mathion update` makes
first.
