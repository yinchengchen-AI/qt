export class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly max: number) {}

  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const tryAcquire = () => {
        if (this.active >= this.max) {
          this.queue.push(tryAcquire);
          return;
        }
        this.active += 1;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.active -= 1;
          const next = this.queue.shift();
          if (next) next();
        });
      };
      tryAcquire();
    });
  }
}
