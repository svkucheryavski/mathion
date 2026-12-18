---
worth: yes
where: backend/mathion/models_auth.py:18
added: 2026-12-18
---
# users cannot add a profile photo

The April design (§3, lines 123 and 207) lets a user upload a photo, stored at
/assets/users/{id}.jpg. Only the photo_url column exists; there is no upload, storage or display. VR slice
6a left photos out without dropping them. Found by the 2026-12-18 audit; owner: build before the beta.
