---
worth: yes
where: backend/mathion/api/assets.py:34
added: 2026-11-30
---
# files of an archived version can be changed through the API

`POST /api/versions/{id}/assets` (assets.py:34) and `DELETE /api/assets/{id}` (:213) refuse only disabled versions, so a course admin can still upload or delete files in an archived version, which is otherwise read-only (items, blocks and questions refuse every edit there). The editor hides the file list for archived versions, so nobody hits this from the screens. Published versions must keep uploads (an app's file may be replaced after publishing). Fix: refuse both for `state == "archived"` with a 409 like the other editors, plus tests. Found by the Task 4 review of the project website (2026-11-30).
