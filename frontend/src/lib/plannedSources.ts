// lib/plannedSources.ts
//
// Where an Annual view planned figure comes from.
//
// The backend's planned amount per category per month is
//     schedules + budget (override or default) ± reallocations
// and each PlanRow lists the schedules part in `schedules`. Everything that
// isn't a schedule is "other": budget plus reallocations. The Annual view uses
// this to send a click on a planned figure to the page that explains it —
// Schedules, Budgets, or a breakdown when it's both.
//
// Maths in whole pennies so the remainder never shows float drift (0.1 + 0.2).

import type { AnnualPlan } from './planTypes'

export type PlannedSources = {
    // Schedules contributing a non-zero amount, sorted by name
    schedules: { id: string; name: string; amount: number }[]
    // planned − schedules: budget + reallocations (negative if reallocated away)
    other: number
}

const toPence = (amount: string) => Math.round(parseFloat(amount) * 100)

/**
 * @param monthIdx  0 = January; null = the whole year (each schedule summed)
 */
export function plannedSources(plan: AnnualPlan, categoryId: string, monthIdx: number | null): PlannedSources {
    const months = monthIdx === null ? plan.months : [plan.months[monthIdx]].filter(Boolean)
    let plannedPence = 0
    const bySchedule = new Map<string, { name: string; pence: number }>()

    for (const month of months) {
        for (const row of month.rows) {
            if (row.category_id !== categoryId) continue
            plannedPence += toPence(row.planned)
            for (const s of row.schedules ?? []) {
                const entry = bySchedule.get(s.schedule_id) ?? { name: s.schedule_name, pence: 0 }
                entry.pence += toPence(s.planned)
                bySchedule.set(s.schedule_id, entry)
            }
        }
    }

    const schedules = [...bySchedule.entries()]
        .filter(([, s]) => s.pence !== 0)
        .map(([id, s]) => ({ id, name: s.name, amount: s.pence / 100 }))
        .sort((a, b) => a.name.localeCompare(b.name))
    const schedulePence = [...bySchedule.values()].reduce((acc, s) => acc + s.pence, 0)

    return { schedules, other: (plannedPence - schedulePence) / 100 }
}
