<!-- Produced 2026-12-03 by the business-rules-extractor agent during /code-modernization:modernize-reimagine, from legacy/dugoutcast (snapshot of commit 56dc652). -->

# DugoutCast legacy: business rules extraction

All citations are relative to `/home/user/DugoutCast/legacy/dugoutcast/`. I only read files. Nothing was modified.

## Summary

**99 rules.** By nature: 45 real, 22 simulated, 32 defect. By priority: 33 P0, 40 P1, 26 P2.

| Area | IDs | Rules | real / sim / defect | P0 |
|---|---|---|---|---|
| Upload and validation | 001–006 | 6 | 2 / 1 / 3 | 3 |
| Frame extraction | 007–010 | 4 | 1 / 0 / 3 | 2 |
| Analysis prompt | 011–015 | 5 | 1 / 0 / 4 | 4 |
| What the AI must return | 016–018 | 3 | 1 / 0 / 2 | 2 |
| Fallbacks and errors | 019–026 | 8 | 2 / 4 / 2 | 5 |
| Applying analysis to the timeline | 027–030 | 4 | 2 / 1 / 1 | 3 |
| Fast commentary | 031–034 | 4 | 3 / 1 / 0 | 1 |
| Booth script / banter | 035–037 | 3 | 1 / 2 / 0 | 0 |
| Personas and booth identity | 038–046 | 9 | 7 / 0 / 2 | 0 |
| Softball domain | 047–053 | 7 | 5 / 1 / 1 | 2 |
| Timeline sync and playback | 054–061 | 8 | 3 / 0 / 5 | 3 |
| Text-to-speech | 062–067 | 6 | 4 / 0 / 2 | 2 |
| Web Speech and audio playback | 068–071 | 4 | 3 / 0 / 1 | 1 |
| Sound effects engine | 072–080 | 9 | 6 / 2 / 1 | 0 |
| Live voice booth | 081–088 | 8 | 2 / 4 / 2 | 0 |
| Scorebug, HUD, tracking | 089–096 | 8 | 2 / 4 / 2 | 5 |
| Deep thinking / strategy | 097–099 | 3 | 0 / 2 / 1 | 0 |

**Most serious findings, beyond what was known at intake:**
- **BR-011:** the analysis prompt is built (`server.ts:55-120`) but never sent. `promptText` is never added to `parts`, so Gemini receives only images, with no instructions, persona, game context or JSON schema.
- **BR-017:** any model output without a `tracking` key is silently replaced by canned Vasquez data, but the response still says it came from `gemini-3.1-pro-preview` with HIGH thinking. Together with BR-011, uploads very likely end up with canned commentary labelled as real AI output.
- **BR-024:** every browser API call is cut off after 6 s, including the Pro HIGH-thinking video analysis. A slower result is thrown away without any error.
- **BR-058:** an uploaded video can't be played past the previously selected demo's length (14 s by default).
- **BR-056:** commentary audio is never synced to playback. Only the captions change; speech plays only when the user clicks a line.
- **BR-048 / BR-090 / BR-091:** there are no softball rules at all (count, outs, innings and score never change). Outs and pitch count are never displayed, and nothing about the game state is read from the video.
- **BR-023 / BR-026:** a missing API key or failing models are hidden behind canned "success" responses.

**Intake items confirmed:** the 6-frame, first-9-seconds sampling (BR-007), the animated tracking overlays (BR-092), and the canned demo games (BR-001, BR-030, BR-033 and others).

---

## 1. Upload and validation

**BR-001 · Upload · Footage comes from 2 canned demo games or a user file**
- Given: the "Load Game Video" modal lists 2 demo cards (Firecrackers vs Cal Nuggets; OC Batbusters vs Texas Glory Gold).
- When: the user clicks the OC Batbusters card.
- Then: it becomes the current scenario. The commentary is replaced by its 3 pre-written lines, the time goes to 0.0 s and playback pauses, any uploaded video is cleared, and the modal closes.
- Cites: `src/components/VideoUploadModal.tsx:150-156`; `src/App.tsx:79-86`; `src/data/mockScenarios.ts:50-326`
- P1 · **simulated** — the "GameChanger archives" are hard-coded mock data drawn as a canvas animation; there is no real footage. Confidence: High.

**BR-002 · Upload · File type is not checked**
- Given: the drop zone says "MP4, MOV, WebM".
- When: the user drops `scorebook.pdf`, or picks a file through the picker (which only filters to `video/*`).
- Then: the file is accepted and shown with its size, and "Analyze Video" becomes available. There is no MIME, extension or codec check. If several files are dropped, only the first is used.
- Cites: `VideoUploadModal.tsx:46-59, 61-65, 187, 202-207`
- P0 · **defect** — no validation; bad files go straight into frame extraction (BR-005). Confidence: High.

**BR-003 · Upload · No size or duration limit; size shown in MB**
- Given: a 157,286,400-byte file.
- When: it is selected.
- Then: the modal shows "<name> (150.0 MB)" (bytes ÷ 1,048,576, one decimal) and accepts it. No maximum size or duration exists anywhere.
- Cites: `VideoUploadModal.tsx:219-221`
- P1 · **real** — the app genuinely has no limit; the rebuild must decide one. Confidence: High.

**BR-004 · Upload · The video never leaves the browser; only still frames go to the server**
- Given: a 150 MB MP4 is uploaded.
- When: "Analyze Video" is clicked.
- Then: the video plays locally from an in-browser object URL. The server receives only JSON `{videoFrames: [up to 6 JPEG data URLs], gameMetadata, commentatorStyle}`, with a 50 MB body limit. The `multer` package is installed but unused.
- Cites: `VideoUploadModal.tsx:61-65,104`; `App.tsx:89-109`; `server.ts:18-20,38`; `package.json:22,30`
- P0 · **real** — this is why the analysis can never see the whole game. Confidence: High.

**BR-005 · Upload · A file the browser can't decode hangs forever**
- Given: a PDF, or an HEVC .mov in a browser that can't play HEVC.
- When: "Analyze Video" is clicked.
- Then: the button stays on "Extracting Frames..." indefinitely. The code waits for the browser's `loadeddata` and `seeked` events (fired when the video loads and finishes a seek) with no error handler or timeout, so no message appears and no analysis runs.
- Cites: `VideoUploadModal.tsx:78-80, 93-95, 225-229`
- P1 · **defect** — no error or timeout path. Confidence: High.

**BR-006 · Upload · If extraction fails or yields 0 frames, there is no analysis and the demo commentary stays on the user's video**
- Given: demo 1's 5-line script is loaded.
- When: frame extraction throws, or the clip is 0.5 s or shorter (so 0 frames are captured).
- Then: the uploaded video loads with `frames=[]`, `/api/analyze-video` is never called, and the Vasquez demo captions keep running over the user's footage. Nothing tells the user.
- Cites: `VideoUploadModal.tsx:106-110`; `App.tsx:89-96`
- P0 · **defect**. Confidence: High.

## 2. Frame extraction

**BR-007 · Frames · Only 6 frames from the first 9 seconds are ever analyzed**
- Given: a 45-minute game film.
- When: frames are extracted.
- Then: exactly 6 stills are taken, at 0.5, 1.5, 3.0, 5.0, 7.0 and 9.0 s. Nothing after 9.0 s is ever seen.
- Edge cases: a 4.0 s clip gives 3 frames (0.5, 1.5, 3.0). A clip of exactly 9.0 s gives 5 frames, because a time is skipped unless it is strictly less than the clip duration.
- Cites: `VideoUploadModal.tsx:87-101`
- P0 · **defect** — defeats "upload game film → play-by-play" for anything longer than one pitch. Confidence: High.

**BR-008 · Frames · Frames are 480×270 JPEGs at quality 0.8, stretched to 16:9**
- Given: a portrait 1080×1920 iPhone clip (the UI advertises iPhone clips at line 214).
- When: frames are drawn.
- Then: each frame is drawn into a 480×270 canvas without keeping its aspect ratio (so it is squashed), then encoded as an `image/jpeg` data URL at quality 0.8.
- Cites: `VideoUploadModal.tsx:82-85, 96-98, 214`
- P1 · **defect** — non-16:9 sources are distorted, and the resolution is low for tracking a ball. Confidence: High.

**BR-009 · Frames · Capture times are not sent with the frames**
- Given: frames captured at 0.5 s through 9.0 s.
- When: they are posted.
- Then: the payload is a bare array of images with no timestamps and no clip duration. Any `timeSeconds` the AI returns can't be tied to the real video timeline.
- Cites: `App.tsx:99-108`; `server.ts:43-53`
- P0 · **defect**. Confidence: High.

**BR-010 · Frames · The server uses at most 10 frames and labels them all JPEG**
- Given: a client posts 14 frames, one of them a PNG data URL.
- When: the server builds the request.
- Then: only the first 10 are used, the `data:image/<type>;base64,` prefix is stripped, and every frame is labelled `image/jpeg`.
- Cites: `server.ts:42-53`
- P1 · **real**. Confidence: High.

## 3. Analysis prompt

**BR-011 · Analysis prompt · The prompt is built but never sent to the model**
- Given: an upload with 6 frames and persona "National Championship Broadcast".
- When: `/api/analyze-video` calls the primary model.
- Then: the request contains the 6 images and no text. `promptText` (instructions, game context, persona, JSON schema) is never added to `parts`. When no frames are sent (Thinking Mode, BR-097), the request is empty.
- Cites: `server.ts:40-55, 119-131, 146-151`
- P0 · **defect** — the model is never told this is softball, what to return, or in what style. Confidence: High.

**BR-012 · Analysis prompt · What the analysis was meant to cover (never transmitted)**
- Given: the prompt text as written.
- When: it is sent together with the frames (in the rebuild).
- Then: the model acts as the "lead visual tracking analytics engine … fastpitch softball" and covers:
  1. Pitcher delivery and ball tracking: windmill mechanics, release point, velocity, pitch movement (Riseball, Dropball, Screwball, Changeup), and the arc from release to plate to contact.
  2. Batter swing and contact: stance, timing, contact point, exit velocity, launch angle.
  3. Fielding and baserunning: path of the ball off the bat, middle-infield and shortstop coverage at second, the batter-runner's sprint speed, runner advancement.
  4. A broadcast script of 4–6 timestamped play-by-play and color lines in the chosen style, with crowd noise 0–100 and an excitement meter.
  5. A strategy breakdown: why this pitch in this count, defensive shift, hustle, effect on the game.

  The prompt ends "Return only JSON."
- Cites: `server.ts:55-120`
- P0 · **defect** — this is intent only: it is never sent (BR-011), and task 5 hard-codes "impact on the 7th inning tie game" (`server.ts:80`). Confidence: High.

**BR-013 · Analysis prompt · Uploads use the filename as the matchup and demo players as defaults**
- Given: an upload named `Eagles_vs_Hawks_G3.mp4`.
- When: analysis is requested.
- Then: the game metadata is `teams:"Eagles_vs_Hawks_G3"` and `situation:"Softball Game Footage Uploaded"`, and the style is the persona name.
  - Batter and pitcher are not sent, so the template falls back to "N. Vasquez #3" and "A. Clincy #89 (Pitch count 38)".
  - Other defaults: matchup "Firecrackers Wallace 16U vs Cal Nuggets Woods 16U", situation "Top 7th, Tie Game 2-2, 0-0 Count, 0 Outs", style "High-Energy National TV Broadcast".
- Cites: `App.tsx:99-108`; `server.ts:59-64`
- P0 · **defect** — demo names would be injected into real footage, and the user has no way to enter the real roster or situation. Confidence: High.

**BR-014 · Analysis prompt · Play-by-play capped at 4–6 lines per analysis**
- Given: a 2-hour game.
- When: it is analyzed as the prompt specifies.
- Then: the model is asked for "4 to 6 sequential timestamps (e.g., 00:01 … 00:12)".
- Cites: `server.ts:76-78`
- P0 · **defect** — a whole game would get at most 6 lines of commentary. Confidence: High.

**BR-015 · Analysis prompt · Primary model settings**
- Given: any analysis request.
- When: the first model call is made.
- Then: it uses `gemini-3.1-pro-preview`, thinkingLevel HIGH, `responseMimeType: application/json`, no `maxOutputTokens`, and no `responseSchema`.
- Cites: `server.ts:122-136`
- P1 · **real**. Confidence: High.

## 4. What the AI must return

**BR-016 · AI output · Required analysis JSON shape**
- Given: a successful analysis.
- When: the model responds.
- Then: it must return:
  - `tracking{pitchType, estimatedSpeedMph, trajectory, contactType, exitVelocityMph, launchAngleDeg, hitLocation, defensivePlay, ruling}`
  - `visualCoordinates{pitcherBox, batterBox, strikeZone (each {x,y,w,h}), ballTrajectoryPoints[{time,x,y}], infielderMovement[{player,fromX,fromY,toX,toY}]}`
  - `commentaryEvents[{timestamp "MM:SS", timeSeconds, speaker "play_by_play"|"color_analyst", callText, emotion, crowdEnergy}]`
  - `boothSummary{headline, colorCommentary, strategicInsight, excitementScore}`

  There are no fields for inning, count, outs, score or runners.
- Cites: `server.ts:82-118`
- P0 · **defect** — the shape exists only inside the unsent prompt, is never enforced, has no game state, and leaves coordinate units unstated (the canned data implies 0–100 % of the frame). Confidence: High.

**BR-017 · AI output · Only the `tracking` key is checked; otherwise canned data goes out under the real model's name**
- Given: Pro succeeds and returns `{"plays":[…]}` (valid JSON without `tracking`).
- When: the server processes it.
- Then: the canned analysis (BR-021) is substituted, but the response still reports `modelUsed:"gemini-3.1-pro-preview"` and `thinkingMode:"HIGH"`.
  - Parsing: `JSON.parse` first, then a greedy regex for the first `{` to the last `}`. If that parse also throws, BR-022 applies.
  - `commentaryEvents` and `visualCoordinates` are never checked.
- Cites: `server.ts:161-172, 244-250`
- P0 · **defect** — made-up output is labelled as AI output.
- Confidence: High for the code. Medium that real outputs usually lack `tracking` (that follows from BR-011).

**BR-018 · AI output · Response wrapper**
- Given: any analysis.
- Then: HTTP 200 `{success:true, analysis, modelUsed, thinkingMode, quotaWarning}`. `thinkingMode` is `"HIGH"` if `modelUsed` is the Pro model, otherwise `"STANDARD"`. `quotaWarning` is left out when empty.
- Cites: `server.ts:244-250`
- P1 · **real**. Confidence: High.

## 5. Fallbacks and errors

**BR-019 · Fallback · Analysis falls back from Pro to Flash to canned data**
- Given: the Pro call throws any error.
- When: analysis runs.
- Then: it is retried once on `gemini-3.5-flash` with only the first 3 frames and no thinking setting. If that also throws, canned data is used with `modelUsed:"fastpitch-ai-vision-synthesizer"`. There is no other retry or backoff.
- Cites: `server.ts:126-159`
- P1 · **real**. Confidence: High.

**BR-020 · Fallback · Every Pro failure is shown as a free-tier rate limit**
- Given: Pro fails with "API key not valid".
- When: the Thinking modal shows the result.
- Then: `quotaWarning` is the raw error text. Only errors containing "429" or "quota" get the fixed message "Gemini 3.1 Pro free tier limit reached (requires paid API key). Falling back to Gemini 3.5 Flash."
  - The modal shows it under the heading "Gemini 3.1 Pro Free-Tier Rate Limit Detected", followed by "…routed your play analysis through Gemini 3.5 Flash … so your broadcast continues uninterrupted".
  - This happens even when Flash also failed and the content is canned.
- Cites: `server.ts:137-142`; `src/components/DeepThinkingAnalysisModal.tsx:126-138`
- P2 · **defect** — errors are misclassified and raw error text is shown to the user. Confidence: High.

**BR-021 · Fallback · Canned analysis "A" when both models fail or the output lacks `tracking`**
- Given: any clip.
- When: both models fail, or the output fails the BR-017 check.
- Then: the returned analysis is always the same:
  - Riseball, 63.4 mph; "Sharp Grounder"; exit velocity 68.2 mph; launch 6.2°; "Up the Middle / Shortstop Hole"; ruling "Infield Single / Fielder Choice Attempt (Safe at 2nd)".
  - 4 commentary events at 1, 5, 8 and 11 s (first line: "Top of the seventh in a 2-2 deadlock. Clincy works from the rubber.").
  - excitementScore 92, fixed `visualCoordinates`, and `success:true`.
- Cites: `server.ts:171-242`
- P0 · **simulated**. Confidence: High.

**BR-022 · Fallback · Canned analysis "B" on an unexpected server error**
- Given: an exception escapes the handler.
- Then: HTTP 200 `{success:true, modelUsed:"fastpitch-broadcast-engine"}` with 2 events: at 4 s ("Sharp ground ball driven right back up the middle past the mound!") and at 8 s. Headline "Leadoff Infield Single", excitementScore 88, no `visualCoordinates`.
- Cites: `server.ts:251-293`
- P0 · **simulated**. Confidence: High.

**BR-023 · Fallback · A missing API key is hidden**
- Given: `GEMINI_API_KEY` is not set.
- When: any feature is used.
- Then: the AI client is created with an empty key (nothing checks at startup), and every AI call falls into a fallback, so the app appears to work:
  - analysis: canned data with `success:true`
  - fast call: a random canned line
  - booth script: canned dialogue
  - TTS: `fallbackToBrowser` (browser speech)
  - live booth: `live_fallback` or no session
  - typed booth question: no reply at all
- Cites: `server.ts:22-31, 137-159, 251-293, 342-356, 415-428, 481-488, 601-607, 630-632`
- P0 · **simulated**.
- Confidence: Medium on which error path fires (client creation vs first request); High on the outcome.
- SME question: Should the rebuild refuse to start, or show "AI unavailable", when there is no key?

**BR-024 · Fallback · 6-second browser timeout on every API call, including the video analysis**
- Given: the Pro HIGH-thinking analysis takes 20 s.
- When: an upload is analyzed.
- Then: the browser aborts at 6.0 s and the result is null and ignored. The demo script stays, no error is shown, and the server finishes work that is thrown away. The same 6 s cap applies to TTS, which then falls back to browser speech.
- Cites: `src/utils/api.ts:20-21, 68-74`; `App.tsx:99-131`
- P0 · **defect**.
- Confidence: High on the timeout; Medium that Pro usually takes longer than 6 s.
- Engineer question: What are the measured p50/p95 times for this call?

**BR-025 · Fallback · How the browser reads responses**
- Given: a server response.
- Then:
  - An empty body gives the error "Empty server response".
  - A non-JSON body (for example an HTML 502 page) gives "Non-JSON server response".
  - The call counts as a success only if the HTTP status is 2xx and `body.success` is not false. Otherwise the error is `body.error` or "HTTP <status>".
  - If the caller supplied fallback data, that data is returned with `success:true` and `isFallback`.
- Cites: `api.ts:35-75`
- P2 · **real**. Confidence: High.

**BR-026 · Fallback · The main view never says whether content is AI or canned**
- Given: the analysis came from canned data.
- When: the user watches the broadcast.
- Then: the only clue is `modelUsed` in the Thinking modal footer. The broadcast tab, captions and call log show nothing. The analysis, fast-call and script endpoints always return `success:true`.
- Cites: `server.ts:244-250, 253-292, 336-341, 350-355, 410-428`; `DeepThinkingAnalysisModal.tsx:211`
- P0 · **simulated**. Confidence: High.

## 6. Applying analysis to the commentary timeline

**BR-027 · Timeline · Analysis replaces the commentary only when it contains events**
- Given: an upload analysis returns success with 4 `commentaryEvents`.
- Then: the commentary timeline is replaced with those 4 lines. If `commentaryEvents` is missing or empty, the previous (demo) timeline stays. The result is also stored for the Thinking modal.
- Cites: `App.tsx:110-125`
- P0 · **real**. Confidence: High.

**BR-028 · Timeline · Default values when mapping AI events to lines**
- Given: AI events where some fields are missing or zero.
- When: they are mapped.
- Then:
  - `id` = `evt_<idx>`.
  - `timestamp` = the event's value, else `"00:0"+(idx×2)`; idx 5 gives `"00:010"`.
  - `timeSeconds` = the event's value, else idx×2.5; a real 0 at idx 1 becomes 2.5.
  - `speaker` defaults to `play_by_play`.
  - `speakerName` is "Jessica Vance" for `color_analyst`, otherwise "Dan Miller".
  - `emotion` defaults to `electric`; `crowdEnergy` defaults to 75 (a real 0 becomes 75).
  - Lines are not sorted and values are not range-checked.
- Cites: `App.tsx:113-123`
- P0 · **real** — note that zeros are silently replaced and timestamps can come out malformed. Confidence: High.

**BR-029 · Timeline · Sound effects are assigned by position, not by what happened**
- Given: any AI script.
- Then: line 2 always gets `bat_crack`, line 3 always gets `cheer`, and the others get none.
- Cites: `App.tsx:122`
- P1 · **simulated**. Confidence: High.

**BR-030 · Timeline · An uploaded video keeps the previous demo's context**
- Given: demo 1 was loaded.
- When: `Eagles_vs_Hawks_G3.mp4` is uploaded.
- Then: time resets to 0 and playback pauses, but the current scenario never changes:
  - the title stays "Firecrackers Wallace 16U vs Cal Nuggets Woods 16U"
  - the header still shows "▲ 7th · Count: 0 - 0"
  - the telemetry card still shows Riseball, 63.4 and 68.2 mph
  - the timeline still uses the 14.0 s demo length and the demo's event markers
- Cites: `App.tsx:89-94, 270-281`; `src/components/VideoTrackingPlayer.tsx:692-708, 733-753, 786`
- P0 · **defect**. Confidence: High.

## 7. Fast commentary ("Flash Play Call")

**BR-031 · Fast call · Prompt and expected output**
- Given: "Flash Play Call" is pressed.
- When: the server prompts `gemini-3.1-flash-lite` at temperature 0.9.
- Then: the prompt makes the model "the real-time live play-by-play announcer … high-stakes fastpitch softball tournament live stream". It passes the current game action, visual cues, commentator personality and previous line, and asks for ONE punchy, electric, high-urgency sentence of 10–18 words with no quotes or prefixes. The output is trimmed, but the word count is not checked.
- Cites: `server.ts:297-334`
- P1 · **real**. Confidence: High.

**BR-032 · Fast call · 4-second time limit, then a canned line**
- Given: the model hasn't answered after 4.0 s.
- Then: the server returns one of 5 canned lines picked at random (for example "Vasquez connects! Sharp grounder up the middle, beats the throw to the bag!"), with `modelUsed:"fastpitch-broadcast-engine"`.
  - If the call throws, it returns one of 4 canned lines with `modelUsed:"gemini-3.1-flash-lite-fallback"`.
  - The response always has `success:true`, and the model call is not cancelled.
- Cites: `server.ts:303-310, 322-341, 342-356`
- P1 · **real** — the canned lines are specific to the Vasquez demo play. Confidence: High.

**BR-033 · Fast call · The game inputs are hard-coded to the demo play**
- Given: any scenario or uploaded video, at any point in playback.
- When: "Flash Play Call" is pressed.
- Then: the browser always sends `currentEvent:"Vasquez hustling to 2nd, throw bounces, safe call!"` and `snapshotDescription:"Top 7th, 2-2 tie game leadoff runner safe"`. Only the persona name and the previous caption change. No frame is sent.
- Cites: `App.tsx:140-152`
- P0 · **simulated**. Confidence: High.

**BR-034 · Fast call · How the new line enters the broadcast**
- Given: playback is at 7.4 s with persona "Firecrackers Hometown Booster".
- When: a line comes back.
- Then:
  - A line is added at the end of the timeline: timestamp "00:07", timeSeconds 7.4, speaker `play_by_play`, emotion `electric`, crowdEnergy 90, soundEffect `cheer`, `isCustomGenerated`.
  - speakerName is "Dan Miller" only when the persona's lead voice is Puck; otherwise it is the persona's title.
  - A 2.0 s crowd roar plays at 0.85, and the line is spoken by browser Web Speech (rate = tempo, pitch 1.15), not Gemini TTS.
  - If the request fails, the line is "Vasquez drives a sharp bounding ball up the middle past second base—SAFE at first!".
- Cites: `App.tsx:136-197`
- P1 · **real**. Confidence: High.

## 8. Booth script / banter

**BR-035 · Booth script · Three-voice script**
- Given: `/api/broadcast-script` receives `{playSummary, gameSituation, style, teamDetails}`.
- When: `gemini-3.5-flash` is called in JSON mode.
- Then: the prompt casts the model as an "award-winning sports television broadcast producer" and asks for dialogue between:
  - Lead Play-by-Play: the live call, voice Puck.
  - Color Analyst: "former collegiate softball player breaking down mechanics, pitch selection, and emotion", voice Kore.
  - Dugout Reporter: "brief 1-sentence bench reaction", voice Zephyr.

  Each line is `{role, voice, text, energy}`, plus `gameRecapSnippet` and `keyPlayerStat`.
  - Defaults: situation "Top 7th, 2-2 tie, Firecrackers…"; play "Sharp ground ball driven into center field, diving attempt at second base"; style "National Championship TV"; team details `{}`.
- Cites: `server.ts:360-396`
- P1 · **real**. Confidence: High.

**BR-036 · Booth script · Fallback scripts**
- Given: the model returns text that can't be parsed.
- Then: 2 canned lines are returned (play-by-play "Grounder through the box, Vasquez beats the throw!" at energy 85; color at energy 80), while `modelUsed` still says `gemini-3.5-flash`.
- If the call throws instead: 2 different canned lines, recap "Tie game 2-2 in the 7th inning leadoff infield single.", stat "N. Vasquez: 1-for-3 with crucial leadoff single.", and `modelUsed:"broadcast-engine-fallback"`.
- In both cases the response says `success:true`.
- Cites: `server.ts:398-429`
- P2 · **simulated**. Confidence: High.

**BR-037 · Booth script · "Play Booth Banter" speaks 2 lines in the browser voice**
- Given: demo 2 is loaded.
- When: "Play Booth Banter" is pressed.
- Then:
  - The browser sends the hard-coded play "N. Vasquez leadoff infield single to short in the 7th inning of a 2-2 game", the situation "▼ 6th, OC Batbusters vs Texas Glory Gold", and the persona name.
  - It then uses browser speech to say line 1 as play-by-play (rate 1.1) and then line 2 as color analyst (rate 1.05).
  - The reporter line, the per-line voices, the recap and the stat are ignored, and nothing is added to the timeline. If no dialogue comes back, it speaks 2 canned lines.
- Cites: `App.tsx:222-253`; `src/components/BroadcastTeamShowcase.tsx:37-44`
- P1 · **simulated** — the play is hard-coded, and the dual-voice TTS endpoint is not used. Confidence: High.

## 9. Announcer personalities and booth identity

**BR-038 · Persona · "National Championship Broadcast" (the default)**
- Given: this persona is selected.
- When: a line is generated or spoken.
- Then:
  - Voices and pacing: lead voice Puck, color voice Kore, tempo 1.10, excitement 1.2; badge "ESPN / NCAA Gold Standard".
  - Should sound: "Crisp, dramatic play-by-play with soaring vocal crescendos on big plays and deep technical collegiate softball jargon".
  - Example call: "Clincy rocks into the windmill... FIRED IN! Driven hard up the middle! Bobbled at short, flip to second—NOT IN TIME! SAFE!"
- Cites: `mockScenarios.ts:4-14`; `App.tsx:42-45`
- P1 · **real** (configuration) — only the name reaches the model (BR-043). Confidence: High.

**BR-039 · Persona · "Firecrackers Hometown Booster"**
- Given: this persona is selected.
- When: a line is generated or spoken.
- Then:
  - Voices and pacing: lead Fenrir, color Zephyr, tempo 1.25, excitement 1.5; badge "Passionate Dugout Homer".
  - Should sound: "Energetic, fan-favorite broadcast with intense loyalty to the team, high excitement, rallying chants, and loud celebrations".
  - Example call: "Here goes Vasquez! Put a charge in this one, kid! CRACK! THROUGH THE INFIELD! DIG, DIG, DIG! SHE IS SAFE! LET'S GO FIRECRACKERS!"
- Cites: `mockScenarios.ts:15-25`
- P1 · **real** — the home team is hard-coded to "Firecrackers".
- Confidence: Medium on intended behavior for uploads.
- SME question: For an uploaded game, which team is the home team for this persona?

**BR-040 · Persona · "Pitching Lab & Analytical Breakdown"**
- Given: this persona is selected.
- When: a line is generated or spoken.
- Then:
  - Voices and pacing: lead Charon, color Kore, tempo 0.95, excitement 0.9; badge "D1 Coach & Mechanics Specialist".
  - Should sound: "Calculated breakdown focusing on release arm slot, seam rotation, launch angle, defensive positioning metrics, and exit velocity".
  - Example call: "Notice Clincy's release point—she dropped her elbow slightly looking for ground ball spin. Vasquez matched plane at 14 degrees and found grass."
- Cites: `mockScenarios.ts:26-36`
- P1 · **real**. Confidence: High.

**BR-041 · Persona · "1980s Ballpark AM Radio Legend"**
- Given: this persona is selected.
- When: a line is generated or spoken.
- Then:
  - Voices and pacing: lead Puck, color Zephyr, tempo 1.05, excitement 1.1; badge "Classic Storyteller Cadence".
  - Should sound: "Warm, descriptive, rhythmic radio phrasing that paints a vivid picture of the sun, dirt, grip, and umpire presence".
  - Example call: "Dirt kicking up around the rubber as Clincy looks in for the sign. Windup and the delivery—SWUNG ON, a bounding pill up the alley at second!"
- Cites: `mockScenarios.ts:37-47`
- P1 · **real**. Confidence: High.

**BR-042 · Persona · Picking a persona sets voice, tempo and excitement; the user can then adjust them**
- Given: "Pitching Lab" is clicked.
- Then: voice becomes Charon, tempo 0.95, excitement 0.9. The user can then:
  - pick any of 5 voices: Puck "Energetic Lead TV", Charon "Deep Analytical", Kore "Articulate Female Color", Fenrir "Loud Passionate Homer", Zephyr "Smooth Radio Cadence";
  - set tempo from 0.80 to 1.40 in steps of 0.05 (shown as "0.95x");
  - set excitement from 0.8 to 1.8 in steps of 0.1.
- Cites: `App.tsx:341-346, 391-396`; `src/components/CommentatorBoothPanel.tsx:149-234`
- P1 · **real**. Confidence: High.

**BR-043 · Persona · Only the persona's name reaches the AI, and the fast-call prompt always demands "electric"**
- Given: the calm "Pitching Lab & Analytical Breakdown" persona.
- When: a fast call, banter, or analysis is requested.
- Then:
  - Only the name string is sent; the description, example call, color voice and tempo never are.
  - The fast-call prompt still demands "punchy, electric, high-urgency".
  - TTS gets the style "Pitching Lab & Analytical Breakdown, excitement level 0.9".
  - The analysis gets nothing at all (BR-011).
- Cites: `App.tsx:107,147,230`; `CommentatorBoothPanel.tsx:73`; `server.ts:316,319,370`
- P1 · **defect** — whether the style comes through depends on the model guessing from a title. Confidence: High.

**BR-044 · Booth identity · Fixed announcers and voice mapping**
- Given: any persona.
- Then:
  - The booth is always "Dan Miller — Lead Play-by-Play Broadcaster" and "Jessica Vance — Former WCWS Champion & Color Analyst".
  - The cards always show "Voice: <lead> · High Energy Pacing" and "Voice: <color> · Spin & Pitch Mechanics", even for the analytical persona.
  - Dual TTS uses Dan = Puck and Jessica = Kore, and the script's reporter (unnamed) uses Zephyr.
  - The Live booth's "Dan" speaks with Zephyr instead of Puck.
- Cites: `BroadcastTeamShowcase.tsx:48-98`; `App.tsx:64-65`; `server.ts:381-383, 505-534, 573-575`
- P1 · **real** — Dan's voice is inconsistent between TTS and Live. Confidence: High.

**BR-045 · Booth identity · Speaker labels are inconsistent**
- Given: a dugout-reporter line, a typed custom line, and a fast call under the Firecrackers persona.
- Then:
  - Captions and the call log label every line that isn't play-by-play as "Color Analyst", so the reporter is mislabelled.
  - Reporter lines that come from the AI are named "Dan Miller".
  - Typed lines are named after the voice ID, e.g. "Fenrir".
  - Fast calls under personas whose lead voice isn't Puck are named after the persona title.
- Cites: `VideoTrackingPlayer.tsx:717`; `CommentatorBoothPanel.tsx:104,287`; `App.tsx:118,160`
- P2 · **defect**. Confidence: High.

**BR-046 · Booth identity · State when the app first loads**
- Given: the app loads.
- Then:
  - Content: demo 1 with its 5-line timeline, on the Live Broadcast tab.
  - Persona: National Championship Broadcast, voice Puck, tempo 1.1, excitement 1.2, crowd volume 0.5.
  - Playback: speed 1.0×, not muted, paused at 0.0 s.
- Cites: `App.tsx:28-49`
- P2 · **real**. Confidence: High.

## 10. Softball domain rules

**BR-047 · Domain · What a game situation contains**
- Given: a game situation.
- Then:
  - Teams and score: teams, awayTeam, homeTeam, awayScore, homeScore.
  - Inning, as text: "▲ 7th" for the top half, "▼ 6th" for the bottom.
  - Outs (a number) and count (text "balls - strikes", e.g. "3 - 2").
  - Players: pitcher ("J. Rodriguez #17") and batter with today's line ("M. Taylor #24 (2 for 3)").
  - pitchCount, and runnersOn {first, second, third}.
- Cites: `src/types/broadcast.ts:1-14`; `mockScenarios.ts:55-68, 224-237`
- P0 · **real** (data model only).
- Confidence: High for the fields; Medium that ▲ means top and ▼ bottom (consistent with `server.ts:61` and `mockScenarios.ts:240`).

**BR-048 · Domain · No softball rules: the game state never changes**
- Given: demo 2 (▼ 6th, 2 outs, 3-2 count, bases loaded, 4-3) plays through its strikeout.
- When: the clip ends.
- Then: the scorebug still shows ▼ 6th, 3 - 2, bases loaded, 4-3. No code advances balls, strikes, outs, innings, half-innings, runners or score, and the AI schema has no game-state fields that could update them.
- Cites: `VideoTrackingPlayer.tsx:473-547`; `server.ts:82-118`; `mockScenarios.ts:55-68, 224-237`
- P0 · **simulated**. Confidence: High.
- SME question: Which rules must the rebuild enforce (4 balls, 3 strikes, 3 outs, 7 innings, extra-inning tiebreaker runner, run rule by level)? Should the game state be read from the video, entered by the user, or imported from GameChanger?

**BR-049 · Domain · Pitch types and pitch measurements**
- Given: a pitch is described.
- Then: its type is one of Riseball, Dropball, Screwball, Curveball or Changeup, with speedMph, spinRpm and breakInches.
  - The AI's `pitchType` is free text, and the prompt's examples leave out Curveball.
  - Demo values: Riseball 63.4 mph / 1,980 rpm / 4.8"; Riseball 66.8 mph / 2,150 rpm / 5.9".
- Cites: `types/broadcast.ts:56-61`; `server.ts:68,85-86`; `mockScenarios.ts:72-77, 241-246`
- P1 · **real**. Confidence: High.

**BR-050 · Domain · Batted-ball outcomes and measurements**
- Given: an outcome.
- Then: contactType is one of Sharp Grounder, Line Drive, Deep Fly Ball or Swinging Strikeout, with exitVelocityMph, launchAngleDeg, direction and result.
  - A strikeout is stored as contactType "Swinging Strikeout", exit 0 mph, launch 0°, direction "Catcher Pocket", result "Strike Three / Inning Over".
  - There is no way to record a walk, hit-by-pitch, foul, called strike, bunt, pop-up or home run.
- Cites: `types/broadcast.ts:62-68`; `mockScenarios.ts:78-84, 247-253`
- P1 · **real**. Confidence: High.

**BR-051 · Domain · Player roles that can be tracked**
- Given: a tracked player.
- Then: the role is one of pitcher, batter, catcher, umpire, shortstop, second_base or runner. Position is a box in % of the frame (x, y, w, h from 0–100), with an optional status such as "SAFE!". There are no roles for first base, third base or the outfield.
- Cites: `types/broadcast.ts:16-32`
- P2 · **real**. Confidence: High.

**BR-052 · Domain · Commentary vocabulary**
- Given: a commentary line.
- Then: the allowed values are:
  - speaker: play_by_play, color_analyst or dugout_reporter;
  - emotion: anticipation, electric, celebration, analytical or tense;
  - crowdEnergy: 0–100;
  - soundEffect: bat_crack, glove_pop, cheer or organ;
  - timestamp: "MM:SS".

  The AI's output is neither limited to these values nor checked against them.
- Cites: `types/broadcast.ts:34-46`; `server.ts:106-108`
- P1 · **real**. Confidence: High.

**BR-053 · Domain · The canned demo content contains softball errors (risky if reused as test fixtures)**
- Given: in demo 1 the bases are empty and Vasquez is the leadoff batter.
- Then:
  - The content still narrates a "flip to second … SAFE" and a "Fielder Choice Attempt (Safe at 2nd)". With nobody on first there is no force at second and no fielder's choice.
  - The 7th inning is called "extra-inning".
  - Demo 2 says a gap hit in the ▼ 6th "ends the game", but a walk-off can only happen in the bottom of the final or an extra inning.
  - A "+34% win expectancy" figure is made up.
- Cites: `mockScenarios.ts:67,83,90,153,203,255`; `server.ts:182-183,222,238,307`; `App.tsx:145`; `src/components/LiveVoiceBoothModal.tsx:278`
- P2 · **defect**. Confidence: Medium.
- SME question: Please confirm these are errors before any demo content is used in acceptance tests.

## 11. Commentary timeline sync and playback

**BR-054 · Sync · Which caption is showing**
- Given: cue lines at 1, 4, 6, 8 and 11 s.
- When: playback is at 6.9 s.
- Then: the 6 s line ("CRACK! A sharp ground ball…") is shown. At 0.5 s there is no caption. The rule is: show the last line in list order whose time is at or before the current time (the list is not sorted).
- Cites: `App.tsx:67-76`
- P0 · **real**. Confidence: High.

**BR-055 · Sync · Lines added later take over the caption**
- Given: the 5-line demo script plus a typed "Call Live" line (time 0) added at the end.
- When: playback is at 8.5 s.
- Then: the typed line is shown instead of the 8 s line, and it stays for the rest of the clip. Likewise a fast call added at 3.2 s overrides the 4, 6, 8 and 11 s lines.
- Cites: `App.tsx:67-76,168`; `CommentatorBoothPanel.tsx:99-110`
- P1 · **defect**. Confidence: High.

**BR-056 · Sync · Commentary audio is not synced to playback**
- Given: the demo plays from 0 to 14 s with 5 cue lines.
- When: each cue time passes.
- Then: only the on-screen caption changes. No speech plays, and the line's sound effect doesn't fire. Speech happens only when the user clicks a line's Play button (or Flash / Banter / Call Live).
- Cites: `App.tsx:67-76`; `VideoTrackingPlayer.tsx:710-728`; `CommentatorBoothPanel.tsx:57-95, 300-307`
- P0 · **defect** — the "broadcast" is silent captions. Confidence: High.

**BR-057 · Sync · Demo playback clock, speeds and end**
- Given: demo 1 (14 s) playing at 1.0×.
- Then: the time advances by the time between animation frames × the speed (0.5×, 1.0× or 1.5×). It stops and pauses at 14.0 s (12.0 s for demo 2). The display reads "X.Xs / 14.0s".
- Cites: `VideoTrackingPlayer.tsx:562-598, 785-804`
- P1 · **real**.
- Confidence: Medium on the actual speed. The animation loop restarts on every time update and resets its frame-to-frame step to 0, so the clock probably advances only every other frame (about 0.5× real time).
- Engineer question: Measure the demo's real playback speed.

**BR-058 · Sync · Uploaded video stops at the demo's length**
- Given: a 10-minute upload while demo 1 (14 s) is current.
- When: Play is pressed.
- Then: the app clock pauses the video at 14.0 s, and the scrubber and progress bar both end at 14 s, so the rest of the video can't be reached. An 8 s upload has the opposite problem: captions keep running to 14 s after the video has ended.
- Cites: `VideoTrackingPlayer.tsx:89-98, 570-579, 733-763, 786`
- P0 · **defect**. Confidence: High.

**BR-059 · Sync · Playback speed is ignored for uploads, and two clocks compete**
- Given: an uploaded video with 1.5× selected.
- Then: the video still plays at 1.0×, because `playbackRate` is never set. The app clock runs at 1.5×, and the video's own time updates keep overwriting it.
- Cites: `VideoTrackingPlayer.tsx:89-98, 570-579, 669-676`
- P1 · **defect**. Confidence: High.

**BR-060 · Sync · Scrubbing and restarting**
- Given: the scrubber is dragged to 7.3 s.
- Then: the time becomes 7.3 s (in 0.1 s steps) and the video jumps there.
- Given: "Replay Delivery" is pressed.
- Then: time goes to 0, the video goes to 0, the memory of which sound effects already played is cleared, and playback starts.
- Cites: `VideoTrackingPlayer.tsx:77-86, 749-763`
- P1 · **real**. Confidence: High.

**BR-061 · Sync · Timestamp formatting breaks past 59 seconds**
- Given: a fast call at 75.4 s.
- Then: its timestamp is "00:75", because minutes never roll over.
- Also: AI event 6 without a timestamp becomes "00:010"; typed lines are "LIVE" with time 0.
- Cites: `App.tsx:115,157,181`; `CommentatorBoothPanel.tsx:101-102`
- P1 · **defect** — wrong for any game film longer than a minute. Confidence: High.

## 12. Text-to-speech

**BR-062 · TTS · Single-voice TTS endpoint**
- Given: `{text:"SAFE at second!", voiceName:"Gandalf"}`.
- Then: the voice falls back to Puck (allowed voices: Puck, Charon, Kore, Fenrir, Zephyr).
  - Default style: "Excited sports broadcaster calling live game".
  - Model `gemini-3.8-flash-lite-tts` with audio output.
  - Response: `{success: audio present, audioBase64, mimeType:"audio/wav", voiceUsed, modelUsed, fallbackToBrowser: no audio}`.
- If the text is empty: HTTP 200 `{success:false, fallbackToBrowser:true, error:"Text required"}`. Any other error: `{success:false, error, fallbackToBrowser:true}`.
- Cites: `server.ts:433-489`
- P0 · **real**. Confidence: High.

**BR-063 · TTS · Style direction and audio format are unverified**
- Given: the style "Firecrackers Hometown Booster, excitement level 1.5".
- Then: the style is attached as `speechMetadata.style` on the request (dual TTS also adds `speechMetadata.speaker`). The returned audio is always labelled `audio/wav` without checking what the model actually returned.
- Cites: `server.ts:452-457, 471-477, 504-518, 540-546`
- P1 · **defect**.
- Confidence: Low/Medium. I can't confirm `speechMetadata` is a real field in `@google/genai` ^2.4.0; if it's dropped, persona and excitement never affect the voice. Gemini TTS usually returns raw PCM, which a browser won't play as a WAV data URL.
- Engineer question: Check both against the SDK and a live call.

**BR-064 · TTS · Playing a commentary line**
- Given: a line tagged `bat_crack` with no saved audio.
- When: its Play button is clicked.
- Then:
  1. The bat crack plays immediately at volume 0.9. (`cheer` would play a 2.5 s crowd roar at 0.9; `organ` and `glove_pop` play nothing.)
  2. TTS is requested with the selected voice and the style "<persona>, excitement level <x>".
  3. If audio comes back, it is saved on the line and played.
  4. Otherwise browser speech is used, with rate = tempo and pitch 1.2 if excitement is above 1.2, else 1.0 (so 1.2 gives 1.0 and 1.5 gives 1.2).
  5. On an exception, browser speech is used with rate = tempo only.
- All Play buttons are disabled while audio is playing or being generated.
- Cites: `CommentatorBoothPanel.tsx:57-95, 300-307`
- P0 · **real**. Confidence: High.

**BR-065 · TTS · Every line uses the lead voice, and saved audio goes stale**
- Given: persona National Championship (lead Puck, color Kore) and a Jessica Vance line.
- When: it is played.
- Then: it is spoken in Puck; the persona's color voice is never used for audio. Once a line's audio is saved, changing the voice, persona or excitement doesn't regenerate it.
- Cites: `CommentatorBoothPanel.tsx:63-80`; `mockScenarios.ts:10`
- P1 · **defect**. Confidence: High.

**BR-066 · TTS · Two-speaker TTS endpoint (not connected to the UI)**
- Given: `{playByPlayText, colorAnalystText}`.
- Then: `gemini-3.8-flash-tts` produces two-speaker audio:
  - "Dan: …" in voice Puck, style "High-energy, sharp professional play-by-play television announcer".
  - "Jessica: …" in voice Kore, style "Insightful, enthusiastic former softball college World Series champion color analyst".
  - Defaults: "Grounder up the middle! What a stop!" and "Look at that first-step reaction from the shortstop! Perfect angle."
  - Response and fallback work as in BR-062.
- Cites: `server.ts:491-557` (nothing in `src/` calls it)
- P1 · **real** — implemented on the server but never used. Confidence: High.

**BR-067 · TTS · Typed "Call Live" lines**
- Given: the user types "Swung on and belted deep to the left field corner!" and presses Enter.
- Then:
  - A line is added: timestamp "LIVE", time 0, play-by-play, emotion electric, crowdEnergy 80, `isCustomGenerated`, named after the lead voice ID.
  - The input clears and the line plays as in BR-064.
  - Blank input is ignored, and there is no length limit.
- Cites: `CommentatorBoothPanel.tsx:97-113, 237-258`
- P2 · **real**. Confidence: High.

## 13. Web Speech fallback and audio playback

**BR-068 · Web Speech · Browser speech rules**
- Given: the text "CRACK! {grounder} up the middle" for the color analyst, with no options.
- Then: it speaks "CRACK! grounder up the middle".
  - Text cleanup: control characters (U+0000–001F, U+007F–009F) and the characters < > { } [ ] are removed, and the text is trimmed.
  - Any speech already in progress is cancelled first.
  - Default pitch: 1.25 color, 1.15 reporter, 1.05 play-by-play. Default rate: 1.15 play-by-play, 1.0 otherwise. Explicit settings override these, and both are clamped to 0.5–2.0.
  - Voice choice for the color analyst: the first English voice whose name contains Female, Samantha, Karen, Zira or "Google UK English Female".
  - Voice choice for everyone else: Male, Daniel, David or "Google US English"; failing that, the browser default.
  - Speech ends quietly on finish or error, and does nothing if the browser has no speech support or the text is empty.
- Cites: `src/utils/audioEngine.ts:286-336`
- P0 · **real** — in practice this is the main commentary voice. Confidence: High.

**BR-069 · Audio · Only one TTS clip plays at a time**
- Given: clip A is playing.
- When: clip B starts.
- Then: A is stopped and discarded, and B plays from a `data:audio/wav;base64` URL. B's playback finishes when the clip ends and fails on an error.
- Cites: `audioEngine.ts:257-283`
- P1 · **real**. Confidence: High.

**BR-070 · Audio · Mute stops the crowd and speech**
- When: mute is turned on.
- Then: the crowd loop stops, the current TTS clip pauses, browser speech is cancelled, the timed demo sound effects are suppressed, and the uploaded video's own sound is muted. Unmuting while playing restarts the crowd loop at 0.18.
- Cites: `VideoTrackingPlayer.tsx:100-108,185,673`; `audioEngine.ts:338-346`
- P1 · **real**. Confidence: High.

**BR-071 · Audio · Mute doesn't block new commentary or sound effects**
- Given: mute is on.
- When: the user presses a line's Play, Flash Play Call, Call Live, Play Booth Banter, or the Bat Crack / Crowd Roar / Organ buttons.
- Then: the speech and sounds still play.
- Cites: `CommentatorBoothPanel.tsx:57-95`; `App.tsx:169-176,192-193,238-246`; `VideoTrackingPlayer.tsx:808-831`
- P1 · **defect**. Confidence: High.

## 14. Sound effects engine

**BR-072 · SFX · Master level**
- Given: the first sound request.
- Then: the browser audio engine starts on demand (resuming it if suspended) with master volume 0.85. All effects go through it, and failures are swallowed.
- Cites: `audioEngine.ts:16-33`
- P2 · **real**. Confidence: High.

**BR-073 · SFX · Bat crack**
- Given: a bat crack at the default volume 0.9.
- Then: a triangle tone sweeps 1,400 → 160 Hz in 50 ms (volume vol×0.9 fading to 0.001 by 80 ms, stopping at 90 ms). It is layered with a 120 ms fading noise burst through a 2,600 Hz band-pass filter (Q 3.5) at vol×1.1.
- Cites: `audioEngine.ts:36-87`
- P2 · **real**. Confidence: High.

**BR-074 · SFX · Glove pop**
- Given: a glove pop at volume 0.7.
- Then: a sine tone sweeps 180 → 45 Hz over 70 ms, at vol×0.8 fading to 0.001 by 90 ms, and stops at 100 ms.
- Cites: `audioEngine.ts:90-113`
- P2 · **real**. Confidence: High.

**BR-075 · SFX · Crowd roar**
- Given: a crowd roar requested for 10 s at intensity 0.9.
- Then: the length is clamped to 6.0 s (allowed range 0.5–6.0). It is stereo pink noise through a low-pass filter sweeping 600 → 1,800 Hz (at 0.4 s) → 700 Hz (at the end). Volume goes 0.01 → 0.63 (intensity × 0.7) at 0.3 s → 0.001 at the end. Defaults are 2.5 s and 0.8.
- Cites: `audioEngine.ts:116-162`
- P2 · **real**. Confidence: High.

**BR-076 · SFX · Background crowd loop**
- Given: Play is pressed while not muted.
- Then: one looping 4 s stereo noise bed (band-pass 800 Hz, Q 1.0) starts at level 0.18 (the engine's own default is 0.15). Starting it again while it's playing does nothing. The level setter clamps to 0–1 with 0.1 s smoothing.
- Cites: `VideoTrackingPlayer.tsx:68-75,105-107`; `audioEngine.ts:165-205`
- P2 · **real**. Confidence: High.

**BR-077 · SFX · Crowd loop never stops on pause or at the end**
- Given: playback is paused at 9 s, or reaches 14 s.
- Then: the crowd loop keeps playing. Only muting stops it.
- Cites: `VideoTrackingPlayer.tsx:68-75,100-108,573-575`
- P2 · **defect**. Confidence: High.

**BR-078 · SFX · Organ sting and the manual effect buttons**
- Given: the Organ button is pressed.
- Then: it plays F4 349.23 Hz, A4 440 Hz and C5 523.25 Hz at 0, 0.12 and 0.24 s (0.12 s each), then F5 698.46 Hz at 0.36 s for 0.45 s. Square wave, 1,800 Hz low-pass, peak volume 0.18.
- Other buttons: Bat Crack (volume 0.9) and Crowd Roar (2.5 s, 0.9).
- A line tagged `organ` (demo 2, line b3) or `glove_pop` never plays its sound.
- Cites: `audioEngine.ts:219-254`; `VideoTrackingPlayer.tsx:808-831`; `CommentatorBoothPanel.tsx:60-61`; `mockScenarios.ts:322`
- P2 · **real**. Confidence: High.

**BR-079 · SFX · Demo sound cues fire at fixed clock times, not on events**
- Given: any demo playing unmuted.
- When: the time reaches each window:
  - 5.5–6.0 s: bat crack (1.0) plus crowd roar (3.0 s, 0.95)
  - 9.4–10.0 s: glove pop (0.7)
  - 12.0 s or later: crowd roar (2.5 s, 0.85)
- Then: each fires once per play-through (reset only by Replay), at the same times in every demo. The strikeout demo gets a bat crack at 5.5 s. These cues never fire for uploads and are skipped if the user scrubs past the window.
- Cites: `VideoTrackingPlayer.tsx:64-65,79,184-199,582-588`
- P1 · **simulated**. Confidence: High.

**BR-080 · SFX · Crowd volume and crowd energy don't affect sound**
- Given: crowd volume 0.5 and lines with crowdEnergy from 35 to 98.
- Then: neither changes any sound. No crowd-volume control is shown, the level setter is never called, and crowdEnergy is data only.
- Cites: `App.tsx:46`; `CommentatorBoothPanel.tsx:31,49-50`; `audioEngine.ts:201-205`
- P2 · **simulated**. Confidence: High.

## 15. Live voice booth (WebSocket)

**BR-081 · Live · Connection and status**
- Given: the "Booth Talk Live" modal opens.
- Then:
  - The browser opens a WebSocket to `/api/live-booth` (secure when the page uses https).
  - The server tries to open a `gemini-3.8-live` session (audio output, voice Zephyr). It sends `ready` on success, even when no live session was actually created, or `live_fallback` if connecting throws.
  - The browser ignores both and shows "Connected to Booth Live API" whenever the socket is open.
- Cites: `server.ts:16, 561-607`; `LiveVoiceBoothModal.tsx:48-60, 228-237`
- P2 · **simulated**. Confidence: High.

**BR-082 · Live · Live persona**
- Given: a live session.
- Then: the system instruction is "You are Dan, a legendary fastpitch softball play-by-play television broadcaster. The user is a viewer or coach … conversational, insightful, and full of athletic softball knowledge. Respond warmly with broadcast flair."
- Cites: `server.ts:575`
- P2 · **real**. Confidence: High.

**BR-083 · Live · Typed questions**
- Given: the viewer asks "Who's pitching?" while an uploaded game is loaded.
- Then: the server asks `gemini-3.8-flash` as Dan.
  - The context is fixed: "Firecrackers Wallace 16U vs Cal Nuggets Woods 16U, Top 7th, 2-2 tie". The instruction is "Answer in 2 short, enthusiastic broadcast sentences".
  - An empty answer becomes "Great question! In a tie game like this in the 7th, every pitch matters!".
  - The reply is added to the chat and spoken by browser speech (play-by-play, rate 1.1).
  - If the model call throws, no reply is ever sent.
- Cites: `server.ts:616-632`; `LiveVoiceBoothModal.tsx:62-79, 104-120`
- P2 · **simulated**. Confidence: High.

**BR-084 · Live · Canned answer when offline**
- Given: the socket is not open.
- When: any question is sent.
- Then: after 600 ms the booth answers "That was a blistering 63.4 MPH riseball up the middle! Vasquez beat the throw by a fraction of a step!" and speaks it.
- Cites: `LiveVoiceBoothModal.tsx:118-137`
- P2 · **simulated**. Confidence: High.

**BR-085 · Live · Microphone audio is never sent**
- Given: the user taps the mic and grants permission.
- Then: capture starts as designed:
  - 16 kHz audio, or the device rate if 16 kHz isn't supported (still labelled 16 kHz).
  - 4,096-sample mono chunks, converted to 16-bit PCM and base64, sent as `audio_input`; the server forwards them as `audio/pcm;rate=16000`.

  But the chunk handler checks an `isRecording` value that was captured as false when it was created, so it always returns early and no audio is ever sent. Stopping recording or closing the modal leaves the audio processor running.
- Cites: `LiveVoiceBoothModal.tsx:141-192` (especially 168-169); `server.ts:612-615`
- P2 · **defect**. Confidence: High.

**BR-086 · Live · Spoken replies are played as WAV chunks that cut each other off**
- Given: the Live session streams audio chunks.
- Then: the server forwards each one as `{type:"audio", audio, text}`. The browser plays each as a WAV data URL, and every new chunk stops the previous one. `interrupted` and `error` messages, and the text that comes with the audio, are ignored.
- Cites: `server.ts:578-593`; `LiveVoiceBoothModal.tsx:80-85`; `audioEngine.ts:259-263`
- P2 · **defect**. Confidence: Medium (Live API audio is typically raw PCM).

**BR-087 · Live · Greeting and suggested questions are tied to the demo**
- Given: the modal opens on any game.
- Then:
  - The greeting is "Dan Miller here … We're watching the 7th inning tie game live…".
  - The quick questions are "Was Vasquez really safe at second base?", "What kind of spin did Clincy have on that pitch?", and "How does this affect the 7th inning tie game strategy?".
  - Messages are timestamped in local HH:MM.
- Cites: `LiveVoiceBoothModal.tsx:32-39, 72, 274-295`
- P2 · **simulated**. Confidence: High.

**BR-088 · Live · Closing the booth**
- Given: the viewer closes the modal.
- Then: the browser closes the socket (only if it is already open), and the server closes the Gemini Live session when the browser disconnects.
- Cites: `LiveVoiceBoothModal.tsx:93-97`; `server.ts:635-640`
- P2 · **real**. Confidence: High.

## 16. Scorebug, HUD and tracking

**BR-089 · Scorebug · What the scorebug shows (demo canvas only)**
- Given: demo 2 (▼ 6th, 3-2, bases loaded, OC Batbusters 4 – Texas Glory Gold 3).
- Then: a centered panel (width the smaller of 90% of the frame or 320 px, height 120 px, 16 px from the top) shows:
  - "GAMECHANGER LIVE STREAM" at the top;
  - "▼ 6th" on the left, "3 - 2" on the right, and a three-base diamond between them, with occupied bases in amber (#f59e0b) and empty ones in slate (#334155);
  - "OC Batbusters 4" and "3 Texas Glory Gold";
  - the batter "M. Taylor #24 (2 for 3)" on the left and the pitcher "J. Rodriguez #17" on the right.
- It is toggled with the "Scorebug" button and is on by default.
- Cites: `VideoTrackingPlayer.tsx:451-548, 649-659`
- P0 · **real** (for demos). Confidence: High.

**BR-090 · Scorebug · Outs and pitch count are never shown**
- Given: demo 2, with 2 outs and 94 pitches.
- Then: neither number appears anywhere in the HUD, even though the README claims pitch count is shown.
- Cites: `types/broadcast.ts:8,12`; `mockScenarios.ts:62,66,232,235`; `VideoTrackingPlayer.tsx:473-547`; `README.md:12`
- P0 · **defect**. Confidence: High.

**BR-091 · Scorebug · Uploaded videos get no scorebug or tracking overlay**
- Given: an uploaded video.
- Then: the canvas layer (scorebug, strike zone, player boxes, ball tracer) isn't drawn. Only the telemetry card, the ON AIR badge and captions appear over the video. Inning, score, count, outs and runners are never read from the footage or the analysis.
- Cites: `VideoTrackingPlayer.tsx:582-588, 668-684`; `server.ts:82-118`
- P0 · **defect**. Confidence: High.

**BR-092 · Tracking · Player and ball "tracking" is an animation of mock data**
- Given: demo 1 at 6.0 s.
- Then:
  - The 5.6 s keyframe is shown. Frames jump from one keyframe to the next with no smoothing between them, even though a code comment says they are smoothed.
  - Boxes are colored by role (pitcher #38bdf8, batter #f59e0b, shortstop #10b981, others white at 40%) and labelled, e.g. "N. Vasquez (Solid Contact)".
  - The pitcher's windmill arm is scripted for 2.0–4.8 s, and the bat is cocked before 5.0 s and in follow-through from 5.0–6.2 s.
  - The ball trail joins the keyframe ball positions from 2 s onward, with a speed bubble "68.2 MPH".
  - The timeline shows markers at keyframe times with event notes.
  - The AI's `visualCoordinates` are never read by the front end.
- Cites: `VideoTrackingPlayer.tsx:174-182, 201-361, 394-449, 739-747`; `mockScenarios.ts:92-164, 261-290`; `server.ts:95-101`
- P0 · **simulated**. Confidence: High.

**BR-093 · Tracking · The strike zone is a fixed rectangle**
- Given: any batter.
- Then: the zone is drawn at 66% across and 54% down the frame, sized 8% × 14%, with a 3×3 grid and a "STRIKE ZONE" label, and can be toggled. The canned AI data uses the same `{66,54,8,14}`.
- Cites: `VideoTrackingPlayer.tsx:363-392`; `server.ts:188`
- P1 · **simulated**. Confidence: High.
- SME question: What rule-book strike zone should be used for the target level?

**BR-094 · HUD · The telemetry card shows demo values and is always on**
- Given: any video, demo or upload.
- Then: the top-right card shows PITCH, RELEASE VELO and EXIT VELO from the current demo (e.g. Riseball / 63.4 MPH / 68.2 MPH). It can't be turned off.
- Cites: `VideoTrackingPlayer.tsx:57, 692-708`
- P1 · **simulated**. Confidence: High.

**BR-095 · HUD · The tracking dashboard tab is mostly fixed text**
- Given: the tracking tab with demo 2 (the strikeout).
- Then: the cards show the demo's real values: 66.8 MPH (Riseball, 2150 RPM), exit 0 MPH, launch 0°, "+5.9\"", "Strike Three / Inning Over". The rest is identical for every game:
  - the pitch-location dot is fixed (top 28%, right 32%) and labelled "Thigh-High Riseball";
  - the positioning text is "Second Base: In-Step / Shortstop: Shaded Middle";
  - the caption reads "Sharp grounder drove 68.2 MPH through middle infield cutoff pocket";
  - a badge claims "CV Optics Active (60 FPS)".
- Cites: `src/components/TrackingTelemetryDashboard.tsx:20-153`
- P2 · **simulated**. Confidence: High.

**BR-096 · HUD · Caption banner and ON AIR badge**
- Given: a caption is active.
- Then: a banner over the video shows "<speakerName> · Play-by-Play" or "· Color Analyst", the timestamp, and the quoted line. Captions can't be turned off. The "ON AIR" badge is always shown, whether or not anything is playing.
- Cites: `VideoTrackingPlayer.tsx:58, 686-728`
- P0 · **real**. Confidence: High.

## 17. Deep thinking / strategy

**BR-097 · Deep thinking · "Thinking Mode" analyzes demo data with no frames and overwrites the upload's analysis**
- Given: an upload has been analyzed and its result is stored.
- When: "Thinking Mode (Pro)", "Re-Analyze" or "Run High Thinking Model" is pressed.
- Then:
  - The request carries only the demo's situation object and the persona name, with no frames.
  - That object has no `situation` field, so the template's "Top 7th, Tie Game 2-2…" default would apply.
  - With no frames and no prompt the request is empty, so the call fails through to canned data, which replaces the stored upload analysis.
- Cites: `App.tsx:200-219, 288-293, 439-446`; `DeepThinkingAnalysisModal.tsx:216-223`; `server.ts:43,61,130`
- P1 · **defect**. Confidence: High for the code, Medium for the exact failure path of an empty request.

**BR-098 · Deep thinking · The modal mixes AI and demo values and claims Pro/HIGH by default**
- Given: an analysis result.
- Then:
  - Taken from the AI when present, otherwise the demo: pitch type, speed and ruling.
  - Always from the demo: spin, break, launch angle, direction, and the four breakdown cards.
  - From the AI: the producer summary (headline and strategic insight), when present. Its color commentary and excitement score are never shown.
  - The footer reads "Engine: <modelUsed, or gemini-3.1-pro-preview> · Mode: <thinkingMode, or HIGH>" even when there is no result.
- Cites: `DeepThinkingAnalysisModal.tsx:34-36, 71-123, 140-202, 208-213`
- P1 · **simulated**. Confidence: High.

**BR-099 · Deep thinking · The strategy tab shows only canned insights**
- Given: the "Strategic High Thinking" tab.
- Then: its four cards always show the demo's text for tactical context, pitch selection, batter tendency and defensive execution. Running the model doesn't change them, and the demo's "broadcastAngle" text is never shown.
- Cites: `App.tsx:421-489`; `mockScenarios.ts:85-91, 254-260`
- P2 · **simulated**. Confidence: High.

---

## Hard-coded constants and thresholds

**AI models and settings** (all in `server.ts`)

| Constant | Value | Where |
|---|---|---|
| Analysis model | `gemini-3.1-pro-preview`, thinkingLevel HIGH | 123, 129, 132, 248 |
| Analysis fallback model | `gemini-3.5-flash` | 142, 148 |
| Booth script model | `gemini-3.5-flash` | 391, 413 |
| Fast-call model | `gemini-3.1-flash-lite`, temperature 0.9 | 324, 327, 339 |
| Single-voice TTS model | `gemini-3.8-flash-lite-tts` | 447, 478 |
| Two-voice TTS model | `gemini-3.8-flash-tts` | 499, 546 |
| Live model | `gemini-3.8-live` | 569 |
| Live typed-question model | `gemini-3.8-flash` | 620 |
| Names given to canned output | `fastpitch-ai-vision-synthesizer`, `fastpitch-broadcast-engine`, `gemini-3.1-flash-lite-fallback`, `broadcast-engine-fallback` | 157, 291, 339, 353, 427 |
| User-Agent header | `aistudio-build` | 27 |
| Default port | 3000 | 646 |

**Limits and timeouts**

| Constant | Value | Where |
|---|---|---|
| Server request body limit | 50 MB | `server.ts:19-20` |
| Max frames used by server | 10 | `server.ts:44` |
| Frames kept for Flash fallback | 3 | `server.ts:146` |
| Fast-call time limit | 4,000 ms | `server.ts:331` |
| Browser timeout on every API call | 6,000 ms | `api.ts:21` |
| Offline booth reply delay | 600 ms | `LiveVoiceBoothModal.tsx:136` |
| Fast-call length | 10–18 words | `server.ts:319` |
| Commentary lines per analysis | 4–6 | `server.ts:77` |
| Crowd noise scale | 0–100 | `server.ts:78` |
| Live typed-answer length | 2 sentences | `server.ts:621` |

**Frame extraction** (`VideoUploadModal.tsx`)

| Constant | Value | Where |
|---|---|---|
| Sample times | 0.5, 1.5, 3.0, 5.0, 7.0, 9.0 s | 88 |
| Frame size | 480 × 270 | 83-84 |
| JPEG quality | 0.8 | 98 |
| File picker filter | `video/*` | 205 |

**Voices**

| Constant | Value | Where |
|---|---|---|
| Allowed TTS voices | Puck, Charon, Kore, Fenrir, Zephyr; default Puck | `server.ts:437, 443-444` |
| Default TTS style | "Excited sports broadcaster calling live game" | `server.ts:437` |
| Two-voice TTS | Dan = Puck, Jessica = Kore, plus style strings | `server.ts:508, 515, 526-533` |
| Booth script voices | Puck / Kore / Zephyr | `server.ts:381-383` |
| Live voice | Zephyr | `server.ts:573` |
| Audio format label | `audio/wav` | `server.ts:476, 545` |
| Mic audio | 16,000 Hz, 4,096-sample chunks, 16-bit scale 0x7fff | `server.ts:614`; `LiveVoiceBoothModal.tsx:157, 164, 174` |

**Personas** (`mockScenarios.ts:3-48`)

| Persona | Lead / color voice | Tempo | Excitement |
|---|---|---|---|
| National Championship Broadcast | Puck / Kore | 1.10 | 1.2 |
| Firecrackers Hometown Booster | Fenrir / Zephyr | 1.25 | 1.5 |
| Pitching Lab & Analytical Breakdown | Charon / Kore | 0.95 | 0.9 |
| 1980s Ballpark AM Radio Legend | Puck / Zephyr | 1.05 | 1.1 |

**Booth controls and commentary defaults**

| Constant | Value | Where |
|---|---|---|
| Startup tempo / excitement / crowd volume | 1.1 / 1.2 / 0.5 | `App.tsx:44-46` |
| Tempo slider | 0.8–1.4, step 0.05 | `CommentatorBoothPanel.tsx:207-209` |
| Excitement slider | 0.8–1.8, step 0.1 | `CommentatorBoothPanel.tsx:227-229` |
| Excitement-to-pitch rule | above 1.2 → pitch 1.2, else 1.0 | `CommentatorBoothPanel.tsx:85` |
| AI line spacing / crowdEnergy default | 2.5 s / 75 | `App.tsx:115-122` |
| Fast call | crowdEnergy 90, crowd roar 2.0 s at 0.85, pitch 1.15 | `App.tsx:163, 169, 174` |
| Typed line crowdEnergy | 80 | `CommentatorBoothPanel.tsx:107` |
| Banter speech rates | 1.1 / 1.05 | `App.tsx:239, 242` |
| Live reply speech rate | 1.1 | `LiveVoiceBoothModal.tsx:77` |

**Playback** (`VideoTrackingPlayer.tsx` unless noted)

| Constant | Value | Where |
|---|---|---|
| Canvas size | 960 × 540 | 680-681 |
| Speed options | 0.5×, 1.0×, 1.5× | 791 |
| Scrub step | 0.1 s | 753 |
| Demo lengths | 14 s and 12 s | `mockScenarios.ts:69, 238` |

**Sound effects**

| Constant | Value | Where |
|---|---|---|
| Timed cue windows | 5.5–6.0 s, 9.4–10.0 s, 12.0 s and later | `VideoTrackingPlayer.tsx:186-198` |
| Timed cue volumes | 1.0; roar 3.0 s at 0.95; 0.7; roar 2.5 s at 0.85 | `VideoTrackingPlayer.tsx:186-198` |
| Crowd loop level | 0.18 (engine default 0.15) | `VideoTrackingPlayer.tsx:71, 106`; `audioEngine.ts:165` |
| Master volume | 0.85 | `audioEngine.ts:23` |
| Bat crack | 1,400 → 160 Hz; 2,600 Hz band-pass, Q 3.5 | `audioEngine.ts:48-77` |
| Glove pop | 180 → 45 Hz | `audioEngine.ts:100-104` |
| Crowd roar | 0.5–6.0 s; filter 600 / 1,800 / 700 Hz; volume intensity × 0.7 | `audioEngine.ts:122, 144-151` |
| Crowd loop | 4 s loop, 800 Hz, Q 1 | `audioEngine.ts:169, 187-188` |
| Organ | 349.23 / 440 / 523.25 / 698.46 Hz; peak 0.18; low-pass 1,800 Hz | `audioEngine.ts:225-245` |
| Line-play and manual crowd roar | 2.5 s at 0.9 | `CommentatorBoothPanel.tsx:61`; `VideoTrackingPlayer.tsx:818` |

**Browser speech** (`audioEngine.ts`)

| Constant | Value | Where |
|---|---|---|
| Pitch and rate limits | 0.5–2.0 | 312-313 |
| Default pitch | 1.25 / 1.15 / 1.05 | 312 |
| Default rate | 1.15 / 1.0 | 313 |
| Voice name lists | see BR-068 | 319, 322 |

**HUD drawing** (`VideoTrackingPlayer.tsx`)

| Constant | Value | Where |
|---|---|---|
| Scorebug size and position | max width 320, height 120, 16 px from top | 453-456 |
| Base colors | #f59e0b occupied / #334155 empty | 484, 492, 500 |
| Player box colors | see BR-092 | 326-333 |
| Strike zone | 0.66 / 0.54 / 0.08 / 0.14 of frame | 365-368 |
| Windmill animation | 2.0–4.8 s | 234-235 |
| Bat positions | change at 5.0 s and 6.2 s | 271-275 |
| Ball trail start | 2 s | 400, 405 |
| Ball radius | 3–5 px | 416 |

**Canned figures**

| Constant | Value | Where |
|---|---|---|
| Canned analysis | 63.4 mph, 68.2 mph exit, 6.2°, excitement 92 / 88 | `server.ts:175-239, 257-288` |
| Demo pitch and hit details | see BR-049, BR-050 | `mockScenarios.ts:72-84, 241-253` |

## Credentials and secret-looking values

| Item | Location | Value | Assessment |
|---|---|---|---|
| `GEMINI_API_KEY` read from the environment | `server.ts:24` | none in code; empty-string fallback | Server-side only; `vite.config.ts` doesn't expose it to the browser. |
| `GEMINI_API_KEY` placeholder | `.env.example:4` | `<credential — masked, see .env.example:4>`, preview "MY_…" | Placeholder, not a live key. |
| `APP_URL` placeholder | `.env.example:9` | masked, preview "MY_…" | Not a credential; unused by the code. |
| Example key in README | `README.md:61` | masked, preview "your…" | Placeholder. |

I scanned `server.ts`, `src/`, `bun.lock` and the image metadata for real key formats (`AIza…`, `sk-…`, `ghp_`, `xox…`, PEM headers) and found none. `.gitignore` excludes `.env*` except `.env.example`, and I found no git history for this directory.

## Instruction-like text and comment/code mismatches

**Instruction-like text:**
- `vite.config.ts:15-16` says "Do not modify—file watching is disabled to prevent flickering during agent edits." It is AI Studio boilerplate addressed to a coding agent. It is harmless, I did not act on it, and it doesn't affect any rule.
- No "SYSTEM:" or "ignore previous instructions" style text exists anywhere.
- All four JPEGs in `src/assets/images/` carry Google C2PA provenance data, meaning they are AI-generated images. That includes the Dan Miller and Jessica Vance headshots.

**Places where a comment or doc claims something the code doesn't do:**
- `server.ts:171` says the default analysis is used "if both models hit 429". In fact it is used for any output missing `tracking`, including a successful Pro answer.
- `server.ts:156-157` calls the canned object "high-fidelity situational analysis synthesis" and labels it with a model-like name.
- `server.ts:322` sets a 4 s limit, while `README.md:16` promises "sub-300ms".
- `VideoTrackingPlayer.tsx:176` says "interpolated keyframe", but frames just jump between keyframes.
- `VideoTrackingPlayer.tsx:153` says "8-foot radius softball circle", but it isn't drawn to scale.
- `README.md:3, 9-12` and `metadata.json:3` claim "real-time visual tracking" and pitch count in the scorebug. Tracking is a mock animation, and pitch count isn't shown.
- UI text claims "CV Optics Active (60 FPS)" (`TrackingTelemetryDashboard.tsx:35`), "Computer Vision Player Bounding Boxes" and "3D Strike Zone Grid" (`VideoTrackingPlayer.tsx:623, 634, 645`), and "Deep tactical fastpitch computer vision" (`DeepThinkingAnalysisModal.tsx:55`). None of this is implemented.

## Outside the business rules, but relevant to the rebuild
- No endpoint has authentication or rate limiting (`server.ts:34, 297, 360, 433, 492, 561`). Anyone who can reach the server can spend the Gemini quota.
- User-supplied text goes straight into prompts: the uploaded filename (`App.tsx:104`), the viewer's typed question (`server.ts:621`), and the fast-call and script inputs (`server.ts:314-317, 368-371`). Users can inject instructions into the AI through these fields.
- The model IDs need checking. An invalid ID would fail silently behind the canned fallbacks (BR-023, BR-026).

## Open questions for the owner or SMEs
1. Scope of footage: single plays or full games? What maximum length and size? (BR-003, 007, 014)
2. How often should video be sampled, and how should play timestamps map to the video? (BR-007, 009)
3. Where should game state come from (video, user entry, or GameChanger import), and which rule set and level apply: 16U travel, high school or NCAA, tiebreaker runner, run rule? (BR-047, 048, 090)
4. Must commentary audio play automatically in sync with the video, with separate play-by-play and color voices? (BR-056, 065, 066)
5. Is canned content ever acceptable for a user's upload, or must failures be shown? (BR-021–026)
6. How should persona style be applied (full description and example call in the prompt), and which team does the "homer" persona support? (BR-039, 043)
7. Is the live voice booth in scope for v1? (BR-081–088)
8. What strike-zone definition should be used? (BR-093)
9. Please confirm the softball errors in the demo content before it is used in any tests. (BR-053)
10. For engineering to verify:
    - `speechMetadata`, the TTS and Live audio formats (BR-063, 086), and whether the model IDs exist.
    - The actual Pro analysis time compared with the 6 s timeout (BR-024).
    - The demo's real playback speed (BR-057).
