// lib/categorySource.ts
//
// Where a guessed category came from. Mirrors CategorySource in the backend's
// services/category_suggestions.py. null = the user's own choice.

export type CategorySource = 'schedule' | 'history'

/** Why a category was suggested, for the "suggested" marker's tooltip. */
export function describeCategorySource(source: CategorySource | null): string {
    return source === 'schedule'
        ? 'Matches one of your schedules'
        : 'Based on your earlier choices for this payee'
}
