/** Whether a provider may override the scoreboard and call this fixture live. */
export function providerMayMarkLive(
  game: { readonly date: number; readonly state: string },
  now = Date.now(),
): boolean {
  // A provider can notice a start before the scoreboard changes state, but a
  // time-only provider row cannot overrule a real future matchup date.
  return game.state !== 'pre' || game.date <= now;
}
