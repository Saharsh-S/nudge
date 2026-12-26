# 04: Voice profile

**Goal:** Turn your samples into a short profile that you can correct.

**Needs:** 03, with at least 5 samples

## Build
- A "Learn my voice" button that analyzes all samples together
- Sections based on `reference/writing-profile-template.md`: overall voice, sentences, vocabulary, openings and sign-offs, asks, and things to avoid
- Separate notes per channel, only where samples support them
- For each trait: a short example, the number of supporting samples, and high, medium or low confidence
- Code that checks each example really appears in a sample and drops it if not
- Confirm, edit or reject for each trait; only confirmed or edited traits are used
- Saved versions, with restore, reset and Markdown export

## Not yet
- Drafting
- Learning from edits
- Guessing personal characteristics from writing

## Done when
- [x] Every trait shows real evidence
- [x] Patterns seen in only one sample are low confidence
- [x] Channels without samples say "Not enough samples"
- [x] A new analysis never replaces the active profile without approval
- [x] Corrections survive a new analysis
- [ ] Tried with the real Claude and real samples
- [ ] Checked on a real Windows computer

## Try it
1. Press "Learn my voice."
2. Correct anything that feels wrong.
3. Ask yourself whether a friend would recognize you from it.
