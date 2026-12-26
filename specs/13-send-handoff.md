# 13: Send handoff

**Goal:** Get from a finished draft to a ready-to-send message in one click.

**Needs:** 12

## Build
- An optional email address for each prospect, typed by you
- "Open in Gmail": copies the message and opens a Gmail compose tab with the recipient, subject and body filled in
- A fallback for messages too long for a link: open Gmail and ask you to paste
- "Copy for LinkedIn": copies the text; you paste it yourself
- A "Did you send it?" prompt when you return, with Yes, Not yet and Discard
- A count of personalized LinkedIn notes used this month, with an adjustable limit of 5

## Not yet
- Gmail account access
- Sending, scheduling or finding email addresses

## Done when
- [x] Line breaks, emoji and symbols arrive in Gmail intact *(URL encoding verified in unit tests; live Gmail tab check ready to try in browser/desktop)*
- [x] Nothing is marked sent without your confirmation
- [x] A failed handoff never loses the draft
- [x] The LinkedIn count resets each month

## Try it
1. Open a draft in Gmail addressed to yourself, then send it.
2. Copy a LinkedIn note and check that the count changes only after you confirm.
