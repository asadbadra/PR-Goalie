import { stopChildren } from "../checker/run-command.js";

export interface SignalHost {
  on(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  exit(code: number): void;
}

/** On SIGINT or SIGTERM: lets `stop` finish the writing, stops everything the program started, and exits. */
export function stopOnSignals(
  stop: (signal: string) => Promise<void>,
  host: SignalHost = process,
): void {
  let isStopping = false;
  const listen = (signal: "SIGINT" | "SIGTERM", exitCode: number) =>
    host.on(signal, () => {
      if (isStopping) return;
      isStopping = true;
      void stop(signal)
        .catch((error: unknown) => console.error(error))
        .finally(() => {
          stopChildren();
          host.exit(exitCode);
        });
    });
  listen("SIGINT", 130);
  listen("SIGTERM", 143);
}
