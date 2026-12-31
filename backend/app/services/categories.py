# app/services/categories.py
#
# Purpose: Business logic for categories: which ones count as income, and
#          seeding the default system categories that every new user gets on
#          registration.
#
# Why seed categories at registration?
#   Starting with zero categories is a bad user experience. New users would
#   have to manually create every category before they could log a transaction.
#   Seeding provides a sensible starting point covering the most common
#   spending areas. Users can then add custom categories on top.
#
# Why is_system=True?
#   System categories cannot be deleted by the user. They are the foundation
#   that budgets, schedules, and transactions can safely reference. If a user
#   could delete "Food & Drink", any transactions tagged to it would reference
#   a missing category. is_system=True is the protection against that.
#
# How parent IDs work here:
#   SQLAlchemy's `default=uuid.uuid4` is a PYTHON-SIDE default — it assigns
#   the UUID to the object's `.id` attribute when Category(...) is called,
#   before the object is added to the session or flushed. This means we can
#   create a parent Category object and immediately use parent.id as a child's
#   parent_category_id, all in memory, with no database round-trip needed.
#   We then add everything in one batch and commit once.

import uuid

from sqlalchemy.orm import Session

from app.models.category import Category


def income_category_ids(user_id: uuid.UUID, db: Session) -> set[uuid.UUID]:
    """
    Ids of the user's income categories: is_income itself, or its parent is.

    The one backend rule for the plan, schedule catch-up and "Add now". It
    mirrors incomeCategoryIds() in the frontend's lib/cashFlow.ts, which
    decides whether a row's actual is added to or subtracted from the balance.
    They must agree, or an amount would count in the wrong direction.

    A soft-deleted category keeps its own flag, as schedules can still point
    at it, but passes nothing on: its children are top-level rows by then.
    """
    categories = (
        db.query(
            Category.id, Category.parent_category_id, Category.is_income, Category.deleted_at
        )
        .filter(Category.user_id == user_id)
        .all()
    )
    own = {c.id for c in categories if c.is_income}
    parents = {c.id for c in categories if c.is_income and c.deleted_at is None}
    return own | {c.id for c in categories if c.parent_category_id in parents}


def seed_default_categories(user_id: uuid.UUID, db: Session) -> None:
    """
    Creates the standard set of system categories for a newly registered user.

    Parents are created before their children so that parent.id is available
    when constructing child Category objects. All objects are added to the
    session and committed in a single batch at the end.

    Called by the register endpoint. Does NOT commit — the caller is responsible
    for the final commit so that user creation and seeding live in one transaction.
    If seeding fails, the whole registration rolls back (no orphaned user rows).
    """

    # --- Helper: build a Category object (not yet added to the session) ---
    def cat(
            name: str,
            parent_category_id: uuid.UUID | None = None,
            is_income: bool = False,
    ) -> Category:
        return Category(
            id=uuid.uuid4(),
            user_id=user_id,
            name=name,
            is_system=True,
            is_income=is_income,
            parent_category_id=parent_category_id,
        )

    # ------------------------------------------------------------------
    # Build all category objects in memory.
    # Parents first — their .id is ready to use as soon as they're created.
    # ------------------------------------------------------------------

    food = cat("Food & Drink")
    household = cat("Household")
    transport = cat("Transport")
    entertainment = cat("Entertainment")
    health = cat("Health")
    personal = cat("Personal")
    phone = cat("Phone & Internet")
    banking = cat("Banking & Finance")
    education = cat("Education")
    savings = cat("Savings")
    gifts = cat("Gifts & Celebrations")
    travel = cat("Travel")
    income = cat("Income", is_income=True)

    all_categories = [
        # Top-level parents
        food, household, transport, entertainment, health,
        personal, phone, banking, education, savings, gifts, travel, income,

        # Food & Drink children
        cat("Groceries",        food.id),
        cat("Eating Out",       food.id),
        cat("Takeaway",         food.id),

        # Household children
        cat("Rent/Mortgage",    household.id),
        cat("Utilities",        household.id),
        cat("Insurance",        household.id),

        # Transport children
        cat("Car",              transport.id),
        cat("Public Transport", transport.id),
        cat("Parking",          transport.id),
        cat("Fuel",             transport.id),

        # Entertainment children
        cat("Streaming",        entertainment.id),
        cat("Sports",           entertainment.id),
        cat("Gaming",           entertainment.id),

        # Health children
        cat("Medical",          health.id),
        cat("Fitness",          health.id),

        # Personal children
        cat("Clothing",         personal.id),
        cat("Hair & Beauty",    personal.id),

        # Banking & Finance children
        cat("Bank Fees",        banking.id),
        cat("Debt Payments",    banking.id),

        # Income children — is_income=True for cash flow calculations
        cat("Salary",           income.id, is_income=True),
        cat("Freelance",        income.id, is_income=True),
        cat("Reimbursements",   income.id, is_income=True),
    ]

    db.add_all(all_categories)
