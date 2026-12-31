# app/services/plan.py
#
# Purpose: Business logic for the Monthly Plan View.
#
# The central function is get_monthly_plan(), which assembles three streams
# of data for a given month:
#
#   planned  — what schedules said would happen (recurrence rules applied)
#   actual   — what cleared/reconciled transactions show actually happened
#   pending  — what is expected but not yet settled
#
# These are grouped by category and returned as a list of PlanRow objects.
#
# --- Recurrence logic ---
#
# _count_occurrences_in_month(schedule, year, month) is the core.
# It answers: "how many times does this schedule fire in this month?"
# The result multiplied by the schedule's amount gives the planned contribution.
#
# Frequency rules:
#
#   monthly      — fires once per `interval` months on `day_of_month` (or
#                  start_date's day). Months since start must be divisible
#                  by interval.
#
#   annually     — fires once per year in the same month as start_date.
#
#   quarterly    — fires every 3 months from start_date.
#
#   weekly       — fires every (7 * interval) days from start_date. We count
#                  how many such dates fall within the target month's window.
#
#   every_n_days — fires every `interval` days from start_date. Same counting
#                  approach as weekly.
#
#   daily        — fires every day (equivalent to every_n_days with interval=1).
#
# For weekly/every_n_days/daily we use arithmetic (not a loop) to jump from
# start_date directly to the first occurrence in the month, then count by
# integer division. This keeps the computation O(1) even for old schedules.

import calendar
import uuid
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models.budget import Budget, BudgetOverride
from app.models.category import Category
from app.models.reallocation import Reallocation
from app.models.schedule import Schedule
from app.models.transaction import Transaction
from app.schemas.plan import MonthlyPlan, PlanRow, ScheduleRow


# =============================================================================
# Recurrence helper
# =============================================================================


def effective_end_date(schedule: Schedule) -> date | None:
    """
    The last date a schedule can fire: its end_date, or for an inactive
    schedule the earlier of end_date and deactivated_on.

    Inactive schedules stay in the plan on purpose (their past months are real
    history), so they're bounded by the day they were paused rather than
    dropped. Both bounds are inclusive.
    """
    if schedule.active or schedule.deactivated_on is None:
        return schedule.end_date
    if schedule.end_date is None:
        return schedule.deactivated_on
    return min(schedule.end_date, schedule.deactivated_on)


def _count_occurrences_in_month(schedule: Schedule, year: int, month: int) -> int:
    """
    Returns how many times a schedule fires in the given year/month.

    Returns 0 if the schedule hasn't started, has already ended, or its
    recurrence pattern simply doesn't land in this month.
    """
    first_day = date(year, month, 1)
    last_day = date(year, month, calendar.monthrange(year, month)[1])
    end_date = effective_end_date(schedule)

    # Schedule hasn't started yet
    if schedule.start_date > last_day:
        return 0

    # Schedule ended before this month started
    if end_date is not None and end_date < first_day:
        return 0

    freq = schedule.frequency
    interval = schedule.interval or 1  # guard against None (shouldn't happen but be safe)

    # ------------------------------------------------------------------
    # monthly: fires on day_of_month (or start_date.day) once every
    # `interval` months from start_date.
    # ------------------------------------------------------------------
    if freq == "monthly":
        months_since_start = (
            (year - schedule.start_date.year) * 12
            + (month - schedule.start_date.month)
        )
        if months_since_start < 0:
            return 0
        if months_since_start % interval != 0:
            return 0
        fire_day = schedule.day_of_month or schedule.start_date.day
        # Clamp to the last day of the month (e.g. day_of_month=31 in February → 28/29)
        fire_day = min(fire_day, calendar.monthrange(year, month)[1])
        fire_date = date(year, month, fire_day)
        if schedule.start_date <= fire_date and (
            end_date is None or fire_date <= end_date
        ):
            return 1
        return 0

    # ------------------------------------------------------------------
    # annually: fires in the same calendar month as start_date, once per year.
    # ------------------------------------------------------------------
    if freq == "annually":
        if schedule.start_date.month != month:
            return 0
        fire_day = schedule.day_of_month or schedule.start_date.day
        fire_day = min(fire_day, calendar.monthrange(year, month)[1])
        fire_date = date(year, month, fire_day)
        if schedule.start_date <= fire_date and (
            end_date is None or fire_date <= end_date
        ):
            return 1
        return 0

    # ------------------------------------------------------------------
    # quarterly: fires every 3 months from start_date.
    # ------------------------------------------------------------------
    if freq == "quarterly":
        months_since_start = (
            (year - schedule.start_date.year) * 12
            + (month - schedule.start_date.month)
        )
        if months_since_start < 0:
            return 0
        if months_since_start % 3 != 0:
            return 0
        fire_day = schedule.day_of_month or schedule.start_date.day
        fire_day = min(fire_day, calendar.monthrange(year, month)[1])
        fire_date = date(year, month, fire_day)
        if schedule.start_date <= fire_date and (
            end_date is None or fire_date <= end_date
        ):
            return 1
        return 0

    # ------------------------------------------------------------------
    # weekly / every_n_days / daily — step-based recurrences.
    #
    # Strategy (O(1), not a loop):
    #   1. Compute the step size in days.
    #   2. Jump from start_date to the first occurrence >= first_day of month.
    #   3. If that first occurrence is beyond last_day, return 0.
    #   4. Otherwise count how many step-sized intervals fit between the
    #      first occurrence and the effective end (min of last_day and end_date).
    # ------------------------------------------------------------------
    if freq in ("daily", "weekly", "every_n_days"):
        if freq == "weekly":
            step = 7 * interval
        elif freq == "every_n_days":
            step = interval
        else:  # daily
            step = 1

        # Find the first occurrence on or after first_day
        if schedule.start_date >= first_day:
            first_occurrence = schedule.start_date
        else:
            days_since_start = (first_day - schedule.start_date).days
            # How many full steps do we need to jump to reach or pass first_day?
            steps_needed = (days_since_start + step - 1) // step  # ceiling division
            first_occurrence = schedule.start_date + timedelta(days=steps_needed * step)

        if first_occurrence > last_day:
            return 0

        # The effective window end is the earlier of last_day and end_date
        effective_end = last_day
        if end_date is not None:
            effective_end = min(effective_end, end_date)

        if first_occurrence > effective_end:
            return 0

        # Count: how many occurrences fit from first_occurrence to effective_end?
        days_in_range = (effective_end - first_occurrence).days
        return days_in_range // step + 1

    # Unknown frequency — return 0 (safe default)
    return 0


def get_next_occurrence(schedule: Schedule, reference_date: date | None = None) -> date | None:
    """
    Returns the next occurrence date for a schedule on or after reference_date,
    or None if the schedule has ended or the frequency is unknown.

    When reference_date is None, defaults to date.today() (the original
    behaviour for the schedule router's next_occurrence field).
    The catch-up service passes explicit dates to walk forward through
    a schedule's timeline.
    """
    earliest = reference_date or date.today()
    end_date = effective_end_date(schedule)
    freq = schedule.frequency
    interval = schedule.interval or 1

    # Schedule ended
    if end_date is not None and end_date < earliest:
        return None

    # --- Monthly-pattern frequencies (monthly, quarterly, annually) ---
    if freq in ("monthly", "quarterly", "annually"):
        if freq == "annually":
            step_months = 12
        elif freq == "quarterly":
            step_months = 3
        else:
            step_months = interval

        fire_day = schedule.day_of_month or schedule.start_date.day

        # Start from the schedule's start month and step forward
        y, m = schedule.start_date.year, schedule.start_date.month

        # Jump close to earliest to avoid looping from ancient start dates.
        # Use 0-based month arithmetic to avoid off-by-one errors.
        if date(y, m, 1) < earliest:
            total_months_since = (earliest.year - y) * 12 + (earliest.month - m)
            steps_to_skip = total_months_since // step_months
            total = (y * 12 + (m - 1)) + steps_to_skip * step_months
            y, m = divmod(total, 12)
            m += 1

        # Check up to 24 months from the jump point — enough for any interval
        for _ in range(24):
            clamped_day = min(fire_day, calendar.monthrange(y, m)[1])
            candidate = date(y, m, clamped_day)
            if candidate >= earliest and candidate >= schedule.start_date:
                if end_date is None or candidate <= end_date:
                    return candidate
            # Advance by step_months using 0-based arithmetic
            total = y * 12 + (m - 1) + step_months
            y, m = divmod(total, 12)
            m += 1

        return None

    # --- Step-based frequencies (daily, weekly, every_n_days) ---
    if freq in ("daily", "weekly", "every_n_days"):
        if freq == "weekly":
            step = 7 * interval
        elif freq == "every_n_days":
            step = interval
        else:
            step = 1

        if schedule.start_date >= earliest:
            candidate = schedule.start_date
        else:
            days_since_start = (earliest - schedule.start_date).days
            steps_needed = (days_since_start + step - 1) // step
            candidate = schedule.start_date + timedelta(days=steps_needed * step)

        if end_date is not None and candidate > end_date:
            return None
        return candidate

    return None


# =============================================================================
# Transaction direction
# =============================================================================


def _income_category_ids(user_id: uuid.UUID, db: Session) -> set[uuid.UUID]:
    """
    Ids of the user's income categories: is_income itself, or its parent is.

    Mirrors incomeCategoryIds() in the frontend's lib/cashFlow.ts, which
    decides whether a row's actual is added to or subtracted from the balance.
    The two must agree, or an amount would count in the wrong direction.
    """
    categories = (
        db.query(Category.id, Category.parent_category_id, Category.is_income)
        .filter(Category.user_id == user_id, Category.deleted_at.is_(None))
        .all()
    )
    flagged = {c.id for c in categories if c.is_income}
    return flagged | {c.id for c in categories if c.parent_category_id in flagged}


def _signed_amount(
    amount: Decimal, transaction_type: str, is_income_category: bool
) -> Decimal:
    """
    An amount as its category counts it.

    Transaction amounts are stored unsigned; the type gives the direction.
    An expense category counts money out, so income or a refund there (a
    friend paying their share, a returned purchase) lowers what was spent.
    An income category counts money in, so an expense there lowers it.
    Results can go negative: more came back than was spent.
    """
    if transaction_type in ("income", "refund"):
        return amount if is_income_category else -amount
    if transaction_type == "expense" and is_income_category:
        return -amount
    return amount


# =============================================================================
# Main plan assembly function
# =============================================================================


def get_monthly_plan(
    year: int,
    month: int,
    user_id: uuid.UUID,
    db: Session,
    group: str | None = None,
) -> MonthlyPlan:
    """
    Assembles the full monthly plan for a given user and month.

    Steps:
      1. Load all active, non-deleted schedules for the user.
      2. For each schedule, count occurrences in the target month and accumulate
         planned amounts by category.
      2b. Load budgets for this year and add their amounts (override or default)
          to planned — budgets and schedules are additive per category.
      3. Load reallocations for this month/year and apply them to planned:
         subtract amount from from_category, add to to_category.
         Planned can go negative if the user reallocated more than scheduled.
      4. Load all non-deleted transactions for the user in the target month.
      5. Separate into actual (cleared/reconciled) and pending buckets,
         accumulating by category, net of direction (see _signed_amount).
      6. Collect all category IDs that have any non-zero amount.
      7. Load category metadata (name, parent) for those IDs.
      8. Build PlanRow objects sorted by category name.
      9. Compute totals across all rows.
      10. Return MonthlyPlan.
    """
    first_day = date(year, month, 1)
    last_day = date(year, month, calendar.monthrange(year, month)[1])

    # --- Step 1: Schedules ---
    # All non-deleted schedules are included regardless of active flag.
    # The active flag controls UI display (show/hide on the Schedules page)
    # but should never suppress a schedule from plan calculations — an
    # inactive schedule still represents a financial commitment within its
    # date range.
    schedules = (
        db.query(Schedule)
        .filter(
            Schedule.user_id == user_id,
            Schedule.deleted_at.is_(None),
        )
        .all()
    )

    # --- Step 2: Planned amounts by category ---
    # Also track which individual schedules contribute to each category's
    # planned total — this powers the expand/collapse schedule breakdown
    # in the Monthly Plan View frontend.
    #
    # NOTE: schedules_by_category reflects pre-reallocation planned amounts.
    # Reallocations (Step 3) adjust planned_by_category but NOT the individual
    # ScheduleRow entries, so the sum of a row's schedules may differ from the
    # row's final planned total when reallocations have been applied.
    planned_by_category: dict[uuid.UUID, Decimal] = {}
    schedules_by_category: dict[uuid.UUID, list[ScheduleRow]] = {}
    # Track schedule groups per category as a fallback for PlanRow.group
    # when no budget group exists for the category.
    schedule_group_by_category: dict[uuid.UUID, str | None] = {}
    for schedule in schedules:
        count = _count_occurrences_in_month(schedule, year, month)
        if count > 0:
            cat_id = schedule.category_id
            schedule_planned = schedule.amount * count
            planned_by_category[cat_id] = (
                planned_by_category.get(cat_id, Decimal("0")) + schedule_planned
            )
            if cat_id not in schedules_by_category:
                schedules_by_category[cat_id] = []
            schedules_by_category[cat_id].append(
                ScheduleRow(
                    schedule_id=schedule.id,
                    schedule_name=schedule.name,
                    planned=schedule_planned,
                )
            )
            # First schedule's group wins per category
            if cat_id not in schedule_group_by_category:
                schedule_group_by_category[cat_id] = schedule.group

    # --- Step 2b: Budget amounts by category ---
    #
    # Budgets define monthly spending targets for variable categories.
    # They are additive with schedules — a category can have both a schedule
    # (fixed) and a budget (variable), and its planned total is the sum.
    #
    # For each budget matching this year, get the effective amount:
    #   - If a BudgetOverride exists for this month, use override amount
    #   - Otherwise use default_amount
    # Normalize empty string to None so "" is treated as "no filter"
    group = group or None

    budget_query = db.query(Budget).filter(
        Budget.user_id == user_id,
        Budget.year == year,
    )
    # When a group filter is provided, only include budgets in that group.
    # Schedules and transactions are NOT filtered — only budgets.
    if group is not None:
        budget_query = budget_query.filter(Budget.group == group)
    budgets = budget_query.all()

    # Batch-fetch all overrides for this month in a single query (avoids N+1).
    # Build a dict keyed by budget_id for O(1) lookup per budget below.
    budget_ids = [b.id for b in budgets]
    overrides_by_budget: dict[uuid.UUID, Decimal] = {}
    if budget_ids:
        overrides = (
            db.query(BudgetOverride)
            .filter(
                BudgetOverride.budget_id.in_(budget_ids),
                BudgetOverride.month == month,
            )
            .all()
        )
        overrides_by_budget = {o.budget_id: o.amount for o in overrides}

    # Track which budget group applies to each category.
    # Used to populate PlanRow.group so the frontend can display section headers.
    # If a category has a budget, use that budget's group; otherwise None.
    group_by_category: dict[uuid.UUID, str | None] = {}
    # The budget part of planned on its own, so the frontend can say where a
    # planned figure comes from (schedules / budget / reallocations)
    budgeted_by_category: dict[uuid.UUID, Decimal] = {}

    for budget in budgets:
        budget_amount = overrides_by_budget.get(budget.id, budget.default_amount)
        cat_id = budget.category_id
        planned_by_category[cat_id] = (
            planned_by_category.get(cat_id, Decimal("0")) + budget_amount
        )
        budgeted_by_category[cat_id] = (
            budgeted_by_category.get(cat_id, Decimal("0")) + budget_amount
        )
        # First budget's group wins (shouldn't have multiple per category+year)
        if cat_id not in group_by_category:
            group_by_category[cat_id] = budget.group

    # --- Step 3: Apply reallocations to planned amounts ---
    #
    # Reallocations adjust the planned budget mid-month: move £X from category A
    # to category B. We subtract from the source and add to the destination.
    #
    # The adjusted planned amount CAN go negative — this means the user moved
    # more budget away from a category than was originally scheduled. This is
    # intentional and the plan view must show it so the user sees the real picture.
    #
    # We also need to track categories introduced purely by reallocation (i.e. a
    # to_category that had no schedule). These get initialised to Decimal("0")
    # before the adjustment so they appear correctly in the rows.
    reallocations = (
        db.query(Reallocation)
        .filter(
            Reallocation.user_id == user_id,
            Reallocation.month == month,
            Reallocation.year == year,
        )
        .all()
    )

    for r in reallocations:
        # Ensure both categories exist in the planned dict (default 0 if absent)
        if r.from_category_id not in planned_by_category:
            planned_by_category[r.from_category_id] = Decimal("0")
        if r.to_category_id not in planned_by_category:
            planned_by_category[r.to_category_id] = Decimal("0")

        planned_by_category[r.from_category_id] -= r.amount
        planned_by_category[r.to_category_id] += r.amount

    # --- Step 4: Transactions in the target month ---
    from sqlalchemy.orm import selectinload as _selectinload  # local to avoid circular
    transactions = (
        db.query(Transaction)
        .options(_selectinload(Transaction.splits))
        .filter(
            Transaction.user_id == user_id,
            Transaction.deleted_at.is_(None),
            Transaction.date >= first_day,
            Transaction.date <= last_day,
        )
        .all()
    )

    # --- Step 5: Actual and pending by category ---
    # For split transactions, allocate each split's amount to its category
    # instead of the parent transaction's (null) category_id.
    actual_by_category: dict[uuid.UUID, Decimal] = {}
    pending_by_category: dict[uuid.UUID, Decimal] = {}

    def _add_to_bucket(
        bucket: dict[uuid.UUID, Decimal], cat_id: uuid.UUID | None, amount: Decimal
    ) -> None:
        if cat_id is None:
            return
        bucket[cat_id] = bucket.get(cat_id, Decimal("0")) + amount

    income_ids = _income_category_ids(user_id, db)

    for txn in transactions:
        if txn.status in ("cleared", "reconciled"):
            bucket = actual_by_category
        elif txn.status == "pending":
            bucket = pending_by_category
        else:
            continue

        allocations = (
            [(split.category_id, Decimal(str(split.amount))) for split in txn.splits]
            if txn.is_split
            else [(txn.category_id, txn.amount)]
        )
        for cat_id, amount in allocations:
            _add_to_bucket(
                bucket,
                cat_id,
                _signed_amount(amount, txn.transaction_type, cat_id in income_ids),
            )

    # --- Step 6: Union of all category IDs with any activity ---
    all_category_ids = (
        set(planned_by_category.keys())
        | set(actual_by_category.keys())
        | set(pending_by_category.keys())
    )

    if not all_category_ids:
        return MonthlyPlan(
            year=year,
            month=month,
            rows=[],
            total_planned=Decimal("0"),
            total_actual=Decimal("0"),
            total_remaining=Decimal("0"),
            total_pending=Decimal("0"),
        )

    # --- Step 7: Load category metadata ---
    # Scoped to the current user and non-deleted only.
    categories = (
        db.query(Category)
        .filter(
            Category.id.in_(list(all_category_ids)),
            Category.user_id == user_id,
            Category.deleted_at.is_(None),
        )
        .all()
    )
    category_map: dict[uuid.UUID, Category] = {c.id: c for c in categories}

    # --- Step 7b: Include parent categories (for hierarchy display) ---
    # Any parent that isn't already active gets added as a synthetic row with
    # zero amounts, so the frontend can render the full parent/child hierarchy.
    # Without this, parent categories with no direct budgets (like "Banking &
    # Finance") would be missing and their children would appear as orphans.
    parent_ids_needed = {
        cat.parent_category_id for cat in categories
        if cat.parent_category_id is not None
        and cat.parent_category_id not in category_map
    }
    if parent_ids_needed:
        parent_cats = (
            db.query(Category)
            .filter(
                Category.id.in_(list(parent_ids_needed)),
                Category.user_id == user_id,
                Category.deleted_at.is_(None),
            )
            .all()
        )
        for pcat in parent_cats:
            category_map[pcat.id] = pcat
            all_category_ids.add(pcat.id)

    # --- Step 8: Build PlanRow objects, sorted by category name ---
    rows: list[PlanRow] = []
    for cat_id in sorted(all_category_ids, key=lambda cid: category_map[cid].name if cid in category_map else ""):
        cat = category_map.get(cat_id)
        if cat is None:
            # Category was deleted — skip rather than error
            continue

        planned = planned_by_category.get(cat_id, Decimal("0"))
        actual = actual_by_category.get(cat_id, Decimal("0"))
        pending = pending_by_category.get(cat_id, Decimal("0"))
        remaining = planned - actual

        rows.append(
            PlanRow(
                category_id=cat_id,
                category_name=cat.name,
                parent_category_id=cat.parent_category_id,
                is_income=cat.is_income,
                planned=planned,
                actual=actual,
                remaining=remaining,
                pending=pending,
                schedules=schedules_by_category.get(cat_id, []),
                budgeted=budgeted_by_category.get(cat_id, Decimal("0")),
                # Group resolution: budget group → schedule group → category group
                group=group_by_category.get(cat_id) or schedule_group_by_category.get(cat_id) or cat.group,
            )
        )

    # --- Step 9: Aggregate totals ---
    total_planned = sum((r.planned for r in rows), Decimal("0"))
    total_actual = sum((r.actual for r in rows), Decimal("0"))
    total_remaining = sum((r.remaining for r in rows), Decimal("0"))
    total_pending = sum((r.pending for r in rows), Decimal("0"))

    return MonthlyPlan(
        year=year,
        month=month,
        rows=rows,
        total_planned=total_planned,
        total_actual=total_actual,
        total_remaining=total_remaining,
        total_pending=total_pending,
    )
