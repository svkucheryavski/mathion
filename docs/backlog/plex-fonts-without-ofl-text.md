---
worth: yes
where: frontend/src/styles/fonts/
added: 2026-11-30
---
# the app ships IBM Plex fonts without their OFL licence text

`frontend/src/styles/fonts/` holds five IBM Plex Sans/Mono woff2 files but no licence text; only STIX Two Math has its `STIXTwoMath-OFL.txt`. The SIL OFL 1.1 asks that the copyright notice and licence travel with the fonts, and the built image ships them. Fix: copy `site/assets/fonts/IBMPlex-OFL.txt` (written for the project website, Task 3) next to the fonts, and check both OFL texts reach the image the way the fonts do. Found while building the project website (2026-11-30).
