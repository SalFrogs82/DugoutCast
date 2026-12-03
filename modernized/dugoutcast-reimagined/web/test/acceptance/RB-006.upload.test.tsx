// RB-006 · web · P0 · fix BR-002, BR-005 · Upload screen validates and recovers
// Given the new-game screen, when the user picks a file, then a non-video type or a file over 20 GiB is rejected
// before any upload with a plain message; otherwise the upload shows percent progress, retries a failed part up to
// 3 times, and on final failure shows the server's error text and a Retry button (never an endless spinner). After
// a page reload, re-picking the same file (same name, size and last-modified time) resumes from the parts the
// server already has (RB-008).

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../../src/api/client.ts";
import { MAX_UPLOAD_BYTES, UPLOAD_CONTENT_TYPES } from "../../src/api/types.ts";
import { Uploader } from "../../src/components/Uploader.tsx";
import { MAX_PART_RETRIES, UploadFailedError, uploadFilm, type PutPart, type UploadProgress } from "../../src/upload/multipart.ts";
import { MESSAGES, validateFilm } from "../../src/upload/validate.ts";
import { ORIGIN, STORAGE, filmFile, game } from "../fixtures.ts";
import { api, requests, server } from "../msw.ts";
import { renderApp, renderWithServices } from "../render.tsx";

const GAME_ID = "game-upload-1";
const client = () => createApiClient({ baseUrl: ORIGIN });
const noSleep = () => Promise.resolve();

// A 10-byte film in 4-byte parts: parts 1, 2, 3 (4 + 4 + 2 bytes). The server chooses the part size.
const PART_SIZE = 4;
const partUrl = (n: number) => `${STORAGE}/films/${GAME_ID}/part/${n}?X-Signature=fake-signature-${n}`;
const partNumberOf = (url: string) => Number(/\/part\/(\d+)/.exec(url)?.[1]);

function startUploadHandler() {
  return http.post(api(`/api/games/${GAME_ID}/upload`), () =>
    HttpResponse.json({ uploadId: "upload-fresh", partSizeBytes: PART_SIZE, parts: [1, 2, 3].map((n) => ({ partNumber: n, url: partUrl(n) })) }),
  );
}
const noUploadInProgress = () => http.get(api(`/api/games/${GAME_ID}/upload`), () => new HttpResponse(null, { status: 404 }));
const completeAccepted = () => http.post(api(`/api/games/${GAME_ID}/upload/complete`), () => new HttpResponse(null, { status: 202 }));

/** Stores every part; returns ETags like "etag-2". */
function okPutPart() {
  return vi.fn<PutPart>(async (url, body, opts) => {
    opts.onBytes?.(body.size);
    return { etag: `"etag-${partNumberOf(url)}"` };
  });
}

describe("RB-006 upload screen validates and recovers", () => {
  // -- before any upload: type and size -------------------------------------------------------------------------

  it("RB-006 a non-video type is rejected before any upload with a plain message", () => {
    expect(validateFilm({ name: "scorebook.pdf", size: 120_000, type: "application/pdf" })).toEqual({
      ok: false,
      message: MESSAGES.notVideo,
    });
  });

  it("RB-006 a file over 20 GiB is rejected before any upload with a plain message", () => {
    expect(validateFilm({ name: "game.mp4", size: MAX_UPLOAD_BYTES + 1, type: "video/mp4" })).toEqual({
      ok: false,
      message: MESSAGES.tooLarge,
    });
  });

  it("RB-006 every accepted video type passes at exactly 20 GiB", () => {
    for (const type of UPLOAD_CONTENT_TYPES) {
      expect(validateFilm({ name: "game", size: MAX_UPLOAD_BYTES, type })).toEqual({ ok: true, contentType: type });
    }
  });

  it("RB-006 the extension decides only when the browser reports no type", () => {
    expect(validateFilm({ name: "Game 1.MKV", size: 1_000, type: "" })).toEqual({ ok: true, contentType: "video/x-matroska" });
    expect(validateFilm({ name: "notes.txt", size: 1_000, type: "" })).toMatchObject({ ok: false });
    // A declared non-video type is not overridden by a video-looking name.
    expect(validateFilm({ name: "renamed.mp4", size: 1_000, type: "application/pdf" })).toMatchObject({ ok: false });
  });

  it("RB-006 on the new-game screen a PDF gets the plain message and nothing is sent to the server", async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderApp("/games/new");
    const picker = await screen.findByLabelText("Game film");
    await user.upload(picker, filmFile({ name: "scorebook.pdf", type: "application/pdf" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGES.notVideo);
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("RB-006 on the new-game screen a film over 20 GiB gets the plain message and nothing is sent", async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderApp("/games/new");
    const picker = await screen.findByLabelText("Game film");
    await user.upload(picker, filmFile({ fakeSize: MAX_UPLOAD_BYTES + 1 }));

    expect(await screen.findByRole("alert")).toHaveTextContent(MESSAGES.tooLarge);
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
  });

  // -- the upload itself (multipart.ts, pending) -----------------------------------------------------------------

  it("RB-006 the upload shows percent progress up to 100", async () => {
    server.use(noUploadInProgress(), startUploadHandler(), completeAccepted());
    const seen: UploadProgress[] = [];
    await uploadFilm({
      api: client(),
      gameId: GAME_ID,
      file: filmFile({ bytes: 10 }),
      contentType: "video/mp4",
      putPart: okPutPart(),
      sleep: noSleep,
      onProgress: (p) => seen.push(p),
    });
    const percents = seen.map((p) => p.percent);
    expect(percents.length).toBeGreaterThan(1);
    expect(percents).toEqual([...percents].sort((a, b) => a - b)); // never goes backwards
    expect(percents.at(-1)).toBe(100);
    expect(seen.at(-1)).toMatchObject({ uploadedBytes: 10, totalBytes: 10 });
  });

  it("RB-006 a failed part is retried up to 3 times and the upload completes", async () => {
    server.use(noUploadInProgress(), startUploadHandler(), completeAccepted());
    let part2Failures = 0;
    const putPart = vi.fn<PutPart>(async (url) => {
      const n = partNumberOf(url);
      if (n === 2 && part2Failures < MAX_PART_RETRIES) {
        part2Failures += 1;
        throw new TypeError("network connection was lost");
      }
      return { etag: `"etag-${n}"` };
    });

    const result = await uploadFilm({ api: client(), gameId: GAME_ID, file: filmFile({ bytes: 10 }), contentType: "video/mp4", putPart, sleep: noSleep });

    expect(MAX_PART_RETRIES).toBe(3);
    expect(putPart.mock.calls.filter(([url]) => partNumberOf(url) === 2)).toHaveLength(1 + MAX_PART_RETRIES);
    expect(result.partsSent).toBe(3);
    const complete = requests.find((r) => r.path === `/api/games/${GAME_ID}/upload/complete`);
    expect(complete?.body).toEqual({
      uploadId: "upload-fresh",
      parts: [1, 2, 3].map((n) => ({ partNumber: n, etag: `"etag-${n}"` })),
    });
  });

  it("RB-006 a part that still fails after 3 retries ends the upload with a retryable error and no complete call", async () => {
    server.use(noUploadInProgress(), startUploadHandler(), completeAccepted());
    const putPart = vi.fn<PutPart>(async (url) => {
      if (partNumberOf(url) === 3) throw new TypeError("network connection was lost");
      return { etag: `"etag-${partNumberOf(url)}"` };
    });

    const attempt = uploadFilm({ api: client(), gameId: GAME_ID, file: filmFile({ bytes: 10 }), contentType: "video/mp4", putPart, sleep: noSleep });

    await expect(attempt).rejects.toBeInstanceOf(UploadFailedError);
    await expect(attempt).rejects.toMatchObject({ retryable: true });
    expect(putPart.mock.calls.filter(([url]) => partNumberOf(url) === 3)).toHaveLength(1 + MAX_PART_RETRIES);
    expect(requests.some((r) => r.path.endsWith("/upload/complete"))).toBe(false);
  });

  it("RB-006 on final failure the screen shows the server's error text and a Retry button, never a spinner", async () => {
    const serverText = "The stored film is 12 bytes, not the 10 bytes declared. Please upload it again.";
    server.use(
      noUploadInProgress(),
      startUploadHandler(),
      http.post(api(`/api/games/${GAME_ID}/upload/complete`), () =>
        HttpResponse.json({ error: serverText, fields: { sizeBytes: "does not match the stored object" } }, { status: 422 }),
      ),
    );
    renderWithServices(
      <Uploader gameId={GAME_ID} file={filmFile({ bytes: 10 })} contentType="video/mp4" onUploaded={() => {}} putPart={okPutPart()} sleep={noSleep} />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(serverText);
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("RB-006 after a reload, re-picking the same file resumes from the parts the server already has", async () => {
    const file = filmFile({ name: "game.mp4", bytes: 10, lastModified: 1_764_000_000_000 });
    server.use(
      http.get(api(`/api/games/${GAME_ID}/upload`), () =>
        HttpResponse.json({
          uploadId: "upload-in-progress",
          fileName: "game.mp4",
          sizeBytes: 10,
          lastModified: 1_764_000_000_000,
          partSizeBytes: PART_SIZE,
          uploaded: [{ partNumber: 1, etag: '"etag-1"' }],
          missing: [2, 3].map((n) => ({ partNumber: n, url: partUrl(n) })),
        }),
      ),
      completeAccepted(),
    );
    const putPart = okPutPart();
    const seen: UploadProgress[] = [];

    const result = await uploadFilm({ api: client(), gameId: GAME_ID, file, contentType: "video/mp4", putPart, sleep: noSleep, onProgress: (p) => seen.push(p) });

    expect(result).toMatchObject({ uploadId: "upload-in-progress", resumed: true, partsSent: 2 });
    expect(putPart.mock.calls.map(([url]) => partNumberOf(url)).sort()).toEqual([2, 3]);
    expect(requests.some((r) => r.method === "POST" && r.path === `/api/games/${GAME_ID}/upload`)).toBe(false);
    expect(seen[0]?.uploadedBytes).toBeGreaterThanOrEqual(PART_SIZE); // part 1 counts as already done
    await waitFor(() =>
      expect(requests.find((r) => r.path.endsWith("/upload/complete"))?.body).toEqual({
        uploadId: "upload-in-progress",
        parts: [1, 2, 3].map((n) => ({ partNumber: n, etag: `"etag-${n}"` })),
      }),
    );
  });

  it("RB-006 a different file with the same name (other last-modified time) starts a fresh upload", async () => {
    server.use(
      http.get(api(`/api/games/${GAME_ID}/upload`), () =>
        HttpResponse.json({
          uploadId: "upload-of-another-file",
          fileName: "game.mp4",
          sizeBytes: 10,
          lastModified: 1_700_000_000_000,
          partSizeBytes: PART_SIZE,
          uploaded: [{ partNumber: 1, etag: '"etag-1"' }],
          missing: [2, 3].map((n) => ({ partNumber: n, url: partUrl(n) })),
        }),
      ),
      startUploadHandler(),
      completeAccepted(),
    );
    const putPart = okPutPart();

    const result = await uploadFilm({
      api: client(),
      gameId: GAME_ID,
      file: filmFile({ name: "game.mp4", bytes: 10, lastModified: 1_764_000_000_000 }),
      contentType: "video/mp4",
      putPart,
      sleep: noSleep,
    });

    expect(result).toMatchObject({ uploadId: "upload-fresh", resumed: false, partsSent: 3 });
    const start = requests.find((r) => r.method === "POST" && r.path === `/api/games/${GAME_ID}/upload`);
    expect(start?.body).toEqual({ fileName: "game.mp4", sizeBytes: 10, lastModified: 1_764_000_000_000, contentType: "video/mp4" });
  });

  it("RB-006 a draft game's page offers the picker again so the same file can resume", async () => {
    server.use(http.get(api(`/api/games/${GAME_ID}`), () => HttpResponse.json(game({ id: GAME_ID, status: "uploading", durationSec: null }))));
    renderApp(`/games/${GAME_ID}`);
    expect(await screen.findByLabelText(/same file resumes/i)).toHaveAttribute("type", "file");
  });
});
