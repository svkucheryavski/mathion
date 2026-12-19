# Profile photos, and a name at the first sign-in

People can now add a photo of themselves. It shows beside their name: at the
top of the page, on a run's Roster, Progress, Submissions and Teachers tabs, on
the student's course page (the teachers) and on the mini-project page (the
group, who submitted and who evaluated). Without a photo there is a drawn
silhouette.

A photo is seen only by people who see that name in the app: a student's photo
by the run's teachers, the course's main admin and the student's own group; a
teacher's photo by the students and the other teachers of the run, and by the
course's main admin. A photo also stays beside a submission or evaluation for
everyone who can open that work, after the person has changed group or left the
run. The superuser sees every photo on the Users page and can remove one there,
in Edit.

Click your name at the top of the page to change your name or photo. The photo
is cut to its middle square and made small in the browser before it is sent,
and location and other camera data are removed.

Someone who signs in without a name is now asked for it before a page opens.
The photo can be added there too, and is optional. The superuser panel and Live
preview do not ask.

Smaller changes:

- Text fields have a slightly darker border, so they are easier to see. In a
  dialog, a field with an error has a red border. The border is a new colour in
  the theme file, `--border-field`; a theme uploaded before keeps working.
- Log out shows only a loading sign until it is done.
- If another account signs in from a second tab, a name or photo saved in the
  first tab never goes to the wrong account.

The update adds one database table for the photos. `mathion update` makes it;
photos are part of the database, so backups include them.
