// suzent-style time budget pacing (prompt D session, P2).
// Texts are ported from suzent (Apache-2.0, commit e4d3dc663b),
// src/suzent/prompts.py:344-362: four prompts, each sent once — start, 50%
// (two variants: saved result vs none), 75%, final stage (remaining <=
// max(10% total, finalMinSeconds)).

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  if (total < 60) return `${total} second${total === 1 ? '' : 's'}`
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const parts: string[] = []
  if (hours > 0) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`)
  if (minutes > 0) parts.push(`${minutes} minute${minutes === 1 ? '' : 's'}`)
  if (secs > 0 && hours === 0) parts.push(`${secs} second${secs === 1 ? '' : 's'}`)
  return parts.join(' ')
}

export function budgetStartText(totalSeconds: number): string {
  return `Time budget: about ${formatDuration(totalSeconds)} for this run. Get a working result saved early, then improve it. If the run is cut off, only what is already saved counts.`
}

export function budgetHalfNoResultText(elapsedSeconds: number, remainingSeconds: number): string {
  return `Time check: ${formatDuration(elapsedSeconds)} used, ${formatDuration(remainingSeconds)} left. You have no saved result yet; producing a working one is your next step.`
}

export function budgetHalfWrittenText(elapsedSeconds: number, remainingSeconds: number): string {
  return `Time check: ${formatDuration(elapsedSeconds)} used, ${formatDuration(remainingSeconds)} left. Keep your working result intact: try changes on a copy and swap them in only once they pass.`
}

export function budgetThreeQuarterText(remainingSeconds: number): string {
  return `Time check: ${formatDuration(remainingSeconds)} left. Don't start anything you can't finish and check in that time; prefer small, verified fixes.`
}

export function budgetFinalText(remainingSeconds: number): string {
  return `Time is nearly up: ${formatDuration(remainingSeconds)} left. Make sure the result is saved and working, stop background commands you no longer need, and give your final answer.`
}
