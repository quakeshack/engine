/**
 * Counts the real timers (`setTimeout` and `setInterval`) the process still waits for, so a test
 * can check that the code under test leaves none behind. Mocked timers (`mock.timers`) are not
 * counted.
 * @returns The number of pending timers.
 */
export function pendingTimers(): number {
  return process.getActiveResourcesInfo().filter((resource) => resource === 'Timeout').length;
}
