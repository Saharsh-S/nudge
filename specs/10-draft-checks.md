# 10: Draft checks

**Goal:** Catch mistakes before you copy a message.

**Needs:** 09

## Build
- Instant checks in code: length, leftover placeholders, the wrong name, missing ask, more than one ask, and phrases on your avoid list
- A fact check by Claude listing each claim about either person with its supporting quote, or "Not supported"
- Results beside the draft that highlight the relevant text
- A "Fix this" button that uses the selected-text rewrite from spec 09
- The fact check runs when a draft is ready to copy and is marked out of date after edits

## Not yet
- Blocking you: warnings can always be overridden
- Predicting whether someone will reply

## Done when
- [x] A connection note over the limit is flagged as you type
- [x] A made-up shared school is flagged as unsupported
- [x] A draft with no problems shows one quiet confirmation
- [x] If the fact check fails, it says "Not checked" instead of passing
- [x] A small set of good and bad drafts is saved as tests
- [ ] Tried on real Mac and Windows desktop windows

## Try it
1. Add a false claim to a draft and run the check.
2. Change the name to someone else.
3. Use Fix this and check that the rest is untouched.
