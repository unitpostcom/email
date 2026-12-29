/**
 * CPU time this process has used so far, in milliseconds (user + system).
 *
 * The speed tests time their work with this instead of a wall clock: a busy
 * CI machine makes a wall clock run long while the code under test waits its
 * turn, and CPU time counts only the work itself.
 */
export function cpuNow(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}
