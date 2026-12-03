// Errors shared by the api and the worker.

/** Thrown by scaffolded code paths whose behavior is not implemented yet; the matching rule is `it.fails`. */
export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`Not implemented yet: ${what}`);
    this.name = "NotImplementedError";
  }
}
