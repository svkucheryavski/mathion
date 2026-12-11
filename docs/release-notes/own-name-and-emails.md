# Change your own name; emails beside names for teachers

Everyone who signs in can now set or change their own name: click your name at
the top of the page (or your email address, if you have no name yet). A name
can be changed but not removed. A name with no letter or digit, for example
only dashes or invisible characters, counts as no name. The superuser panel is
the exception: the name at its top is not a button, and names are changed on
its Users page.

When a teacher adds students from a list, a name in the list is used only for a
student who has no name yet, so a name a student chose stays.

Inside a course version, the bar at the bottom now has only Archive. Disable,
Enable and Delete are on the course's versions page, in the version's row.

Where teachers see a person by name alone, the email now shows too: as a tooltip
on the student's name in the progress grid, and as a line under the name in the
item dialog and on the submission and evaluation cards.

## Submissions CSV: two new columns

The CSV from a run's Submissions tab has two new columns,
`latest_submission_by_email` and `latest_evaluation_by_email`, each right after
its name column. It now has 17 columns instead of 15:

- `latest_submission_by_email` is the new column 8, so `is_late`,
  `is_resubmission`, `file_size`, `latest_evaluation_at` and
  `latest_evaluation_by` move one place right (to 9-13).
- `latest_evaluation_by_email` is the new column 14, so `evaluation_result`,
  `evaluation_score` and `has_feedback_file` move two places right (to 15-17).

A sheet or script that reads these columns by name keeps working; one that
reads them by position needs updating. The Progress CSV does not change.
