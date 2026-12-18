---
worth: yes
where: backend/mathion/api/content.py:16
added: 2026-12-18
---
# course content has no ETag and progress has no no-store

The April design (§4, lines 257 and 298) has an ETag with 304 on the course content JSON, built from
content_updated_at (still updated in api/text_utils.py, read by nothing), and `Cache-Control: private,
no-store` on the student's state JSON. Neither is sent; only superuser and branding responses carry
no-store or an ETag. Found by the 2026-12-18 audit; owner: build before the beta.
