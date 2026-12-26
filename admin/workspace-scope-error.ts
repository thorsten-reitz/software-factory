export class ScopeError extends Error {
  constructor(reason: "denied" | "not-found" | "scope-changed" | "stale" | "unavailable") {
    super(reason);
  }
  get status() {
    if (this.message === "stale") return 412;
    return this.message === "denied" ? 403 : this.message === "not-found" ? 404 : this.message === "scope-changed" ? 409 : 503;
  }
}
