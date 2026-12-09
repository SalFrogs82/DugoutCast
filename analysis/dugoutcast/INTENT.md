# Modernization intent: dugoutcast

Recorded: 2026-12-03

## Goal

**Reimagine**: rebuild from scratch on a new architecture.

In the owner's words: "The app was supposed to take an upload of Softball game film, and have it generate a Play by
Play commentary like you were watching a professional broadcast. The Readme in the codebase should help gain
understanding. The code was done by Gemini. I would like you to re-write it from scratch, making it the best you can"

## From

The Gemini-generated DugoutCast app, at the repository root (`/home/user/DugoutCast`):

- TypeScript: React 19 + Vite + Tailwind front end; Express + `ws` server run with `tsx`; `@google/genai` SDK.
- About 4,500 lines across 22 source files, plus 4 images.
- Known gaps found at intake:
  - Upload analysis samples only 6 still frames (480x270 JPEG), taken at 0.5 s to 9 s into the clip
    (`src/components/VideoUploadModal.tsx`). Anything after 9 seconds is never seen by the AI.
  - Ball and player "tracking" overlays are animated, not derived from the video
    (`src/components/VideoTrackingPlayer.tsx`).
  - Much of the UI runs on canned demo games (`src/data/mockScenarios.ts`).

## To (target and vision)

**Shape:** "One app + background worker (Recommended)". The owner chose: a single TypeScript codebase with a web
page for upload and playback, an API, and a background job that works through the full film.

**Vision:** upload softball game film; the system finds each play and generates broadcast-quality play-by-play
commentary (written, and voiced), as if watching a professional broadcast.

## What must stay true

The owner picked: **"Fix known bugs as we go"** (analyze the whole film, not just the first 9 seconds, and drop the
fake tracking overlays and the canned demo games).

Not chosen: "Security review first", "Match behavior exactly", "Old app keeps running".

## Target versions

None checked yet. This is a rebuild, so no version numbers were offered at intake. The reimagine architecture step
looks each component up and records them in its **Target versions** table.

## Open items

- Who pays and for what (parents, coaches, travel-ball organizations) decides which features are essential. This is
  asked at reimagine checkpoint 1.
