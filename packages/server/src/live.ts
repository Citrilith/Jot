/**
 * Live updates in development (D42). The version changes whenever the
 * screens do; a client long-polls `<base>/_jotl/changes?since=<version>` and
 * gets an answer as soon as the version differs, or after a timeout.
 */
export class LiveVersion {
  /** Differs per process, so a restarted server never repeats an old version. */
  private readonly boot = Math.random().toString(36).slice(2, 8)
  private count = 0
  private readonly waiters = new Set<() => void>()

  get current(): string {
    return `${this.boot}.${this.count}`
  }

  /** Marks a change and answers every waiting client. */
  bump(): void {
    this.count++
    this.release()
  }

  /**
   * Resolves with the current version once it differs from `since`, after
   * `timeout` milliseconds, or when `signal` aborts (the client went away).
   */
  wait(since: string, timeout: number, signal?: AbortSignal): Promise<string> {
    if (since !== this.current || signal?.aborted) return Promise.resolve(this.current)
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.waiters.delete(done)
        signal?.removeEventListener('abort', done)
        resolve(this.current)
      }
      const timer = setTimeout(done, timeout)
      this.waiters.add(done)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  /** Answers every waiting client with the current version. */
  release(): void {
    for (const done of [...this.waiters]) done()
  }
}
