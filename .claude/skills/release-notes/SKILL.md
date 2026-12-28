---
name: release-notes
description: >-
  Write the notes of a published C64 Commander release so that a user can tell in a minute what
  they gain from updating. Use whenever a release is tagged or published (for example 1.2.7 or
  1.2.8), when release notes are drafted, edited or reviewed, and before calling a release done.
---

# Release notes

A published release is not done until its notes follow this guide.

The release workflows create the draft with GitHub's generated notes, a list of pull request titles
and links. Those are not release notes. Replace them while the release is still a draft, so that
users never see them: draft the notes before tagging, then run
`gh release edit <tag> --notes-file <file>` as soon as the draft exists. The workflows publish the
release on their own once every file is attached. Notes can still be corrected after publication.

The reader owns a C64 Ultimate and uses the app. They are not a developer. They want to know what
is better for them and whether they need to do anything.

## Before tagging

Complete the [clean-install release walkthrough](../../../docs/testing/clean-install-walkthrough.md)
on the release candidate and record the flow and manual results in the release evidence.
Tag the release after all checks pass.

## Collect the changes

1. `git log --oneline <previous stable tag>..<tag> --no-merges`, where the previous stable tag is
   the last one without a suffix such as `-rc1`. Release candidates are not a baseline.
2. Read the description of each pull request, and the diff where the description does not say what
   a user would notice.
3. For each change ask: what can the user now do, or what no longer goes wrong for them? A change
   with no answer is maintenance.

State only what the changes really do. Do not turn a refactoring into a speed or reliability claim.

## Structure

1. **One opening sentence** that says what this release is about, in the user's terms. No heading
   above it. Example (1.2.6): "This release is about one thing: getting your C64 connected, and
   keeping it connected."
2. **Two to four `##` sections**, named after what the user does: "Connecting your C64", "Staying
   connected", "Playback and keypad controls". Most important first. Not named after code areas.
3. **Bullets.** Start each with a short bold sentence that states the benefit, then one to three
   plain sentences on what it means in use. Example: "**Errors stay until you close them.**"
4. **"Maintenance"**: at most three short bullets for dependencies, build and tooling, last. Name a
   security fix and say that it is one.
5. **"Good to know"** (only if needed): what the user must do, what differs on iOS, on the web or in
   C64U Remote, and known limits.
6. **Last line:** pull request links and `[Full changelog since X](.../compare/X...Y)`. Pull request
   numbers appear nowhere else.

## Wording

- Plain, short sentences. American English. Sentence case in headings.
- Lead with the effect: "Playback no longer stops when the screen is off", not "Reduced native audio
  memory use". Leave out class names, library names, file names, byte counts and test names.
- Say "you" and "your C64". Say "your phone or tablet" for the device running the app.
- Use the names the app shows, in bold where the user taps them: **Settings**, **Search this
  network**.
- A measured number belongs only where a user can feel it ("closes after 6 seconds").
- Aim for under 300 words. A large release may need more; a maintenance release needs very few.
- Do not name an app store or distribution channel that does not carry the app yet.

## A release with no user-visible change

Say so in the first sentence, and say whether updating matters: "No new features in this release. It
changes how the app is built and released, so you do not need to do anything." Then keep it to a few
bullets. Do not inflate maintenance into benefits.

## Check before publishing

- Can someone who has never read the code understand every sentence?
- Does every bold sentence name a benefit or a fact the user cares about?
- Is each claim backed by a change in the range?
- Does every link resolve?

Then apply with `gh release edit <tag> --notes-file <file>` and read the rendered page once.

Good examples to read first: the notes of 1.2.6 and 1.2.5 (`gh release view 1.2.6`). The notes of
1.1.0 are accurate but too long and too technical for this audience.
