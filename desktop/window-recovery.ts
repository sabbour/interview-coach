export type NavigationFailure = {
  message: string;
  errorCode?: number;
};

export class InitialNavigationRecovery {
  private attempt = 0;
  private handledAttempt = 0;
  private retryAttempted = false;
  private committed = false;
  private loaded = false;
  private terminal = false;
  private waitingForRetryNavigation = false;
  private resolve!: (loaded: boolean) => void;
  private readonly completion: Promise<boolean>;

  constructor(private readonly options: {
    load: () => Promise<void>;
    terminalFailure: (failure: NavigationFailure) => void;
  }) {
    this.completion = new Promise((resolve) => {
      this.resolve = resolve;
    });
  }

  start() {
    if (this.attempt === 0) this.beginAttempt();
    return this.completion;
  }

  pageCommitted() {
    this.committed = true;
  }

  navigationStarted() {
    this.waitingForRetryNavigation = false;
  }

  pageLoaded() {
    if (this.terminal) return;
    this.loaded = true;
    this.resolve(true);
  }

  networkServiceFailed(serviceName: string | undefined) {
    if (this.waitingForRetryNavigation || serviceName !== 'network.mojom.NetworkService'
      || this.committed || this.loaded) return;
    this.fail(this.attempt, { message: 'Chromium Network Service exited before the page committed.' });
  }

  rendererFailed(reason: string) {
    if (this.waitingForRetryNavigation || this.loaded) return;
    this.fail(this.attempt, { message: `Renderer exited before the page loaded: ${reason}.` });
  }

  loadFailed(errorCode: number, description: string) {
    if (this.waitingForRetryNavigation) return;
    this.fail(this.attempt, { errorCode, message: `Renderer failed to load (${errorCode}): ${description}` });
  }

  private beginAttempt() {
    const attempt = ++this.attempt;
    void this.options.load().then(
      () => this.pageLoaded(),
      (error) => this.fail(attempt, {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  private fail(attempt: number, failure: NavigationFailure) {
    if (this.loaded || this.terminal || failure.errorCode === -3
      || attempt === 0 || attempt !== this.attempt || this.handledAttempt === attempt) return;
    this.handledAttempt = attempt;
    if (!this.retryAttempted) {
      this.retryAttempted = true;
      this.committed = false;
      this.waitingForRetryNavigation = true;
      this.beginAttempt();
      return;
    }
    this.terminal = true;
    this.options.terminalFailure(failure);
    this.resolve(false);
  }
}
