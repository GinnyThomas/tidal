// lib/wait.ts
//
// A promise that resolves after `ms` milliseconds. Its own module so tests
// can mock it instead of waiting in real time (e.g. Sync all's pacing).

export const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
