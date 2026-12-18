/**
 * refreshLibrary used to drop every request made while a refresh was running,
 * so a change that landed mid-refresh (an install finishing, a login) never
 * reached the library. The coalescer remembers the dropped requests, merges
 * their options, and hands back exactly one follow-up run.
 */
export interface RefreshRequest<L> {
  checkForUpdates?: boolean
  fullRefresh?: boolean
  runInBackground?: boolean
  library?: L
}

export function mergeRefreshRequests<L>(
  a: RefreshRequest<L>,
  b: RefreshRequest<L>
): RefreshRequest<L> {
  return {
    checkForUpdates: a.checkForUpdates || b.checkForUpdates,
    fullRefresh: a.fullRefresh || b.fullRefresh,
    // Anyone asking for the foreground spinner gets it.
    runInBackground: (a.runInBackground ?? true) && (b.runInBackground ?? true),
    // Two different libraries, or "all" (undefined), mean refresh everything.
    library: a.library === b.library ? a.library : undefined
  }
}

export class RefreshCoalescer<L> {
  private running = false
  private pending: RefreshRequest<L> | undefined

  get busy(): boolean {
    return this.running
  }

  /** True when the caller must run the refresh now; false when it was queued or refused. */
  acquire(request: RefreshRequest<L>, externallyBusy = false): boolean {
    if (this.running) {
      this.pending = this.pending
        ? mergeRefreshRequests(this.pending, request)
        : request
      return false
    }
    if (externallyBusy) return false
    this.running = true
    return true
  }

  /** Forget everything, e.g. after a run threw. */
  reset(): void {
    this.running = false
    this.pending = undefined
  }

  /** Call when a run ends. Returns the merged follow-up request, if any. */
  release(): RefreshRequest<L> | undefined {
    const next = this.pending
    this.pending = undefined
    if (!next) this.running = false
    return next
  }
}
