// lib/plannedSources.ts
//
// Where a planned figure (Annual view or Dashboard) comes from.
//
// The backend's planned amount per category per month is
//     schedules + budget (override or default) ± reallocations
// and each PlanRow lists the schedules part in `schedules` and the budget part
// in `budgeted`. What's left is reallocations. The Annual view uses this to
// send a click on a planned figure to the page that explains it: Schedules,
// Budgets, that month's plan (where reallocations are listed), or a breakdown
// when it's more than one.
//
// Maths in whole pennies so the remainder never shows float drift (0.1 + 0.2).

import type { AnnualPlan, PlanRow } from './planTypes'

export type PlannedSources = {
    // Schedules contributing a non-zero amount, sorted by name
    schedules: { id: string; name: string; amount: number }[]
    // Budget (override or default)
    budget: number
    // Reallocations in/out (negative = moved away), one entry per month that
    // has any. month is 1-based, for a link to that month's plan.
    reallocations: { month: number; amount: number }[]
}

export type PlannedSourcesLookup = (categoryId: string, monthIdx: number | null) => PlannedSources

// One category's month, in pence
type MonthPence = {
    schedules: Map<string, { name: string; pence: number }>
    budget: number
    reallocations: number
}

const toPence = (amount: string) => Math.round(parseFloat(amount) * 100)

/**
 * Index a whole plan once, then look up any category's month (0 = January) or
 * year (null) cheaply. The Annual view calls the lookup for every cell.
 */
export function indexPlannedSources(plan: { months: { rows: PlanRow[] }[] }): PlannedSourcesLookup {
    // categoryId → its 12 months (undefined where the category has no row)
    const byCategory = new Map<string, (MonthPence | undefined)[]>()

    plan.months.forEach((month, monthIdx) => {
        for (const row of month.rows) {
            let months = byCategory.get(row.category_id)
            if (!months) {
                months = Array(plan.months.length).fill(undefined)
                byCategory.set(row.category_id, months)
            }
            const schedules = new Map<string, { name: string; pence: number }>()
            let schedulePence = 0
            for (const s of row.schedules ?? []) {
                const pence = toPence(s.planned)
                const entry = schedules.get(s.schedule_id) ?? { name: s.schedule_name, pence: 0 }
                entry.pence += pence
                schedules.set(s.schedule_id, entry)
                schedulePence += pence
            }
            const plannedPence = toPence(row.planned)
            // No budgeted figure (older cached plan): the rest counts as budget
            const budget = row.budgeted === undefined ? plannedPence - schedulePence : toPence(row.budgeted)
            months[monthIdx] = { schedules, budget, reallocations: plannedPence - schedulePence - budget }
        }
    })

    return (categoryId, monthIdx) => {
        const months = byCategory.get(categoryId) ?? []
        const picked = monthIdx === null
            ? months.map((m, i) => [m, i] as const)
            : [[months[monthIdx], monthIdx] as const]

        const bySchedule = new Map<string, { name: string; pence: number }>()
        let budget = 0
        const reallocations: PlannedSources['reallocations'] = []
        for (const [m, i] of picked) {
            if (!m) continue
            for (const [id, s] of m.schedules) {
                const entry = bySchedule.get(id) ?? { name: s.name, pence: 0 }
                entry.pence += s.pence
                bySchedule.set(id, entry)
            }
            budget += m.budget
            if (m.reallocations !== 0) reallocations.push({ month: i + 1, amount: m.reallocations / 100 })
        }

        const schedules = [...bySchedule.entries()]
            .filter(([, s]) => s.pence !== 0)
            .map(([id, s]) => ({ id, name: s.name, amount: s.pence / 100 }))
            .sort((a, b) => a.name.localeCompare(b.name))

        return { schedules, budget: budget / 100, reallocations }
    }
}

/**
 * One-off lookup. @param monthIdx  0 = January; null = the whole year
 */
export function plannedSources(plan: AnnualPlan, categoryId: string, monthIdx: number | null): PlannedSources {
    return indexPlannedSources(plan)(categoryId, monthIdx)
}

/**
 * One row of a single month's plan (the Dashboard). @param month  1-based
 */
export function rowPlannedSources(row: PlanRow, month: number): PlannedSources {
    const sources = indexPlannedSources({ months: [{ rows: [row] }] })(row.category_id, 0)
    // The index numbers months by position; this one-month plan is `month`
    return { ...sources, reallocations: sources.reallocations.map(r => ({ ...r, month })) }
}
