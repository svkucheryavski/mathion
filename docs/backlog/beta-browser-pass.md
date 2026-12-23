---
worth: yes
added: 2026-11-14
---
# Browser checks by hand for the beta pass

Only the checks a person must make on real devices. They run against the deployed beta server, not the laptop: the dev servers stay on 127.0.0.1, and the office Wi-Fi blocks phone-to-laptop connections. The Safari checks, the keyboard-in-frames check and the hover-tip decisions were done on 2026-11-25; the YouTube player at 1.15 zoom in Safari passed on 2026-12-23. Their fixes are in the beta-pass fix round. The VoiceOver pass was done on 2026-12-23. The server checks were done on 2026-12-23 in a 1 GB, single-core Debian 12 virtual machine with v0.12.3: the install with Docker, its apt key and a PIN that signs you in, and memory during a large import and a backup (numbers in `docs/self-hosting.md`, "Server size"). Windows High Contrast (Night sky, Edge in a Windows 11 virtual machine) was checked on the beta the same day; its two findings, the faint current page in the header and the missing single choice dot, are fixed.

## A real touch device (on the deployed beta)

- The quiz editor's always-shown answer controls (D8) on a phone or tablet: ↑, ↓ and delete show on every answer row without a tap.

## Drag-and-drop board on real devices (on the deployed beta)

Desktop Safari with a trackpad passed on 2026-12-13 (drag, click then click, the 1.15 zoom, stacks, answers). A right click during a drag was checked in WebKit on 2026-12-23, as no mouse was at hand: the right button's release dropped the card, fixed in 810a26b9 (a context menu now cancels a mouse drag).

- **iPad with a trackpad or mouse:** drag a card onto a zone; it lands where it is let go.
- **iPad touch:** a second finger on the screen during a touch drag does not cancel it.
- **Apple Pencil:** drag a card; it lands where it is let go.

## Kept on purpose

- Esc in a clean title edit while #19's question asks focuses that question's Cancel instead of cancelling the edit: R53, one question per place.
- Safari: Esc with a native date or date-time picker open also reaches the page. It cancels an inline run-date edit and closes a mini-project dialog with no changes; a dialog with changes still asks first. A page cannot tell when Safari's picker is open (owner, 2026-11-25).
- Hover tips: a reload that moves a hovered chip from under a still mouse can leave its tip until the next mouse move, and Esc on a keyboard-focused chip keeps its tip closed until focus leaves and comes back (owner, 2026-11-25).
- No check of a too-big upload through an HTTP/1.1 nginx: neither the guide nor the changelog quotes the student's message any more, so the result would change nothing; a site behind its own proxy raises that proxy's upload limit either way (owner, 2026-12-23).
- Safari draws no focus ring inside a YouTube frame. The player is not ours to style; its keys still work (owner, 2026-11-25).
