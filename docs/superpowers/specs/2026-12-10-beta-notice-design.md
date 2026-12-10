# Beta notice on the website and README

Short design, approved by the owner on 2026-12-10.

## Why

Mathion is a beta. Updates can still change or break how things work, so nobody should run it in production yet.
The website and the README did not say so anywhere.

## What

- Text *(owner, 2026-12-10)*: "Mathion is in beta: an update can still change or break how things work. Do not use it
  in production yet."
- Website: a strip right under the header on all six pages *(owner: every page, because the install steps live on
  Running a server)*. Full width, text centred within the page's width, a light tint of the logo's gold with a thin gold
  line under it, normal text colour, slightly smaller text, a ⚠ hidden from screen readers and drawn as text, not
  emoji (`&#xFE0E;`). The strip is an `<aside>` labelled "Beta notice", so landmark navigation reaches it *(review
  call)*. It wraps on a phone.
- README: under the title, a quote line: "**Beta.** An update can still change or break how things work. Do not use
  Mathion in production yet."
- Site tests check every page has the notice right after the header with its exact markup (the page's `wrap`, this
  text, the hidden text-style sign), that the two `.beta-note` style rules are exactly as written, and that the README
  has its line under the title with a blank line after it. The publish test checks every site file is published as
  committed and the published Running page carries the notice.

## Approaches

- Every page + README *(picked)*: reaches whoever installs, wherever they land.
- Home + Running a server + README: misses readers who land on another page.
- Home only: misses readers of the install steps and the README.

## Non-goals

- No notice inside the app itself.
- No way to dismiss the strip.

## Later

When Mathion leaves beta, remove the strip, its styles, the README line and the tests.
