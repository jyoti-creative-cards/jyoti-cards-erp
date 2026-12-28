from __future__ import annotations

import json
import logging
import re
from collections.abc import Generator

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, declarative_base, sessionmaker

from app.config import get_settings

log = logging.getLogger(__name__)

Base = declarative_base()

_DB_READY = False


def is_db_ready() -> bool:
    return _DB_READY


def _exec_sql(conn, stmt: str, *, critical: bool = False, params: dict | None = None) -> None:
    """Run migration SQL. Critical money migrations raise; schema ones log."""
    try:
        if params:
            conn.execute(text(stmt), params)
        else:
            conn.execute(text(stmt))
    except Exception:
        if critical:
            log.exception("Critical migration failed: %s", stmt[:160].replace("\n", " "))
            raise
        log.warning("Migration skipped: %s", stmt[:160].replace("\n", " "), exc_info=True)

_settings = get_settings()
_db_url = _settings.database_url.strip()
# Fly Postgres attach uses postgres://, which SQLAlchemy does not load.
if _db_url.startswith("postgres://"):
    _db_url = "postgresql://" + _db_url[len("postgres://"):]
_is_sqlite = _db_url.lower().startswith("sqlite:")


def _supabase_to_pooler(url: str) -> str:
    m = re.match(
        r"postgresql(?:\+psycopg2)?://postgres:([^@]+)@db\.([a-z0-9]+)\.supabase\.co:5432/(.+)",
        url,
    )
    if not m:
        return url
    pwd, project, dbname = m.group(1), m.group(2), m.group(3)
    return f"postgresql://postgres.{project}:{pwd}@aws-1-ap-southeast-1.pooler.supabase.com:6543/{dbname}"


if not _is_sqlite and "db." in _db_url and ".supabase.co:5432" in _db_url:
    _db_url = _supabase_to_pooler(_db_url)

_connect_args: dict = {}
if _is_sqlite:
    _connect_args["check_same_thread"] = False
elif "supabase" in _db_url.lower():
    if "sslmode=" not in _db_url.lower():
        _db_url += "&sslmode=require" if "?" in _db_url else "?sslmode=require"
    if "connect_timeout=" not in _db_url.lower():
        _db_url += "&connect_timeout=15" if "?" in _db_url else "?connect_timeout=15"

engine = create_engine(
    _db_url,
    pool_pre_ping=not _is_sqlite,
    pool_size=5 if not _is_sqlite else 1,
    max_overflow=10 if not _is_sqlite else 0,
    pool_recycle=300 if not _is_sqlite else -1,
    pool_timeout=30,
    connect_args=_connect_args,
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    """Legacy ad-hoc schema migrator (idempotent ALTER/CREATE IF NOT EXISTS calls below).

    Frozen as of the Alembic baseline (alembic/versions/*_baseline_existing_schema.py) —
    still runs on every boot for backward compat with whatever's already deployed, but
    do NOT add new schema changes here. Write a new `alembic revision --autogenerate`
    migration instead and run `alembic upgrade head` as a deploy step.
    """
    global _DB_READY
    from app.models import (  # noqa: F401
        ActivityLog, AddonProduct, AddonStockLedger, CatalogAddonLink, CatalogAlternative,
        CatalogProduct, City, Customer, EntityHistory, PriceHistory, Route, Staff, Vendor,
        VendorOrder, VendorOrderLine, VendorOrderPlacement, VendorOpenLine,
        CustomerOrder, CustomerOrderLine, CustomerOrderPlacement, CustomerOpenLine,
        CustomerBill, CustomerBillLine, BillSeries, FreightAgent, FreightLedgerEntry, Expense, ExpenseHead, ExpenseSource, ExpenseSubhead,
        StockJournal, StockJournalLine,
        CustomerArAccount, ArLedgerEntry, PaymentMode,
        StockBalance, StockLedger, StockReceipt, StockReceiptLine,
        DebitNote, VendorApAccount, ApLedgerEntry, PartySettlement, ManualLoss,
        CustomerReturn, CustomerReturnLine,
        StickerLabel, StickerPrint,
        WhatsAppMessage,
        RuntimeFlag,
    )

    try:
        Base.metadata.create_all(bind=engine)
        _migrate_deleted_at()
        _migrate_vendor_orders_stock()
        _migrate_finance()
        _migrate_opening_balances()
        _migrate_debit_note_direction()
        _migrate_orders_v2()
        _migrate_orders_v3_reasons()
        _migrate_customer_orders_v3()
        _migrate_customer_orders_v5_fix()
        _migrate_documents_v4()
        _migrate_indexes()
        _migrate_catalog_year_unique()
        _migrate_vendor_receive_split()
        _migrate_customer_returns()
        _migrate_customer_additional_details()
        _migrate_ledger_reverses()
        _migrate_signed_ledgers()
        _migrate_money_uniques()
        _migrate_vendor_city_optional()
        _migrate_payment_modes()
        _migrate_freight_docs()
        _migrate_bill_cancel()
        _migrate_bill_date()
        _migrate_bill_transport()
        _migrate_vendor_billing_terms()
        _migrate_vendor_billing_v2()
        _migrate_void_recycle()
        _migrate_void_recycle_customer()
        _migrate_vendor_number()
        _migrate_receipt_billing_pct()
        _migrate_receipt_gst_pct()
        _migrate_receipt_overall_uplift()
        _migrate_customer_marking_print()
        _migrate_receipt_closed()
        _migrate_addon_stock()
        _migrate_legacy_staff_permissions()
        _migrate_vendor_order_unique_open()
        _migrate_customer_order_unique_open()
        _migrate_customer_bill_closed()
        _migrate_bill_number_unique()
        _migrate_catalog_marking()
        _migrate_catalog_category_3()
        _migrate_bill_payment_qr()
        _migrate_vendor_cash_discount_gst()
        _migrate_expense_is_cash()
        _migrate_expense_sources()
        _migrate_sticker_carry()
        _migrate_low_stock_threshold_300()
        with engine.begin() as conn:
            conn.execute(text("SELECT 1"))
        _DB_READY = True
        log.info("init_db complete — DB ready")
        from app.demo_seed import maybe_seed
        maybe_seed()
    except Exception:
        _DB_READY = False
        log.exception("init_db FAILED")
        raise


def _migrate_addon_stock() -> None:
    """Add-on stock tracking: quantity_on_hand + low_stock_threshold on jc_addon_products.
    jc_addon_stock_ledger is a brand new table, created by create_all above."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_addon_products ADD COLUMN quantity_on_hand INTEGER DEFAULT 0", critical=False)
            _exec_sql(conn, "ALTER TABLE jc_addon_products ADD COLUMN low_stock_threshold INTEGER DEFAULT 5", critical=False)
        else:
            _exec_sql(conn, "ALTER TABLE jc_addon_products ADD COLUMN IF NOT EXISTS quantity_on_hand INTEGER NOT NULL DEFAULT 0", critical=False)
            _exec_sql(conn, "ALTER TABLE jc_addon_products ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER NOT NULL DEFAULT 5", critical=False)
    _migrate_addon_selling_price()


def _migrate_addon_selling_price() -> None:
    """Selling price on add-ons. Name Plate stays ₹2. Initial Plate stays ₹3."""
    name_plate = """
        UPDATE jc_addon_products
        SET selling_price = 2
        WHERE lower(replace(replace(coalesce(our_product_id, ''), '_', ' '), '-', ' ')) LIKE '%name plate%'
           OR lower(replace(replace(coalesce(name, ''), '_', ' '), '-', ' ')) LIKE '%name plate%'
    """
    initial_plate = """
        UPDATE jc_addon_products
        SET selling_price = 3
        WHERE lower(replace(replace(coalesce(our_product_id, ''), '_', ' '), '-', ' ')) LIKE '%initial plate%'
           OR lower(replace(replace(coalesce(name, ''), '_', ' '), '-', ' ')) LIKE '%initial plate%'
    """
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_addon_products ADD COLUMN selling_price NUMERIC(14,2) DEFAULT 0", critical=False)
        else:
            _exec_sql(
                conn,
                "ALTER TABLE jc_addon_products ADD COLUMN IF NOT EXISTS selling_price NUMERIC(14,2) NOT NULL DEFAULT 0",
                critical=False,
            )
        _exec_sql(conn, name_plate, critical=False)
        _exec_sql(conn, initial_plate, critical=False)


def _migrate_legacy_staff_permissions() -> None:
    """One-time backfill: rows that only ever had vendor_orders.* used to get
    customer_orders.*/returns.* auto-granted at *read time* on every request
    (see git history of app/services/permissions.py). That runtime expansion was
    removed because it silently over-granted brand-new staff too. Bake the old
    behavior permanently into any row that predates the split so nobody already
    relying on it loses access.

    Made provably one-time via `legacy_order_perms_migrated`: without it, the old
    `has_split` guard ("skip if the row already has some customer_orders./returns.
    permission") re-expanded *any* row with only vendor_orders.* on every single
    process boot (every deploy) forever — including a "Buy"-preset staffer or one an
    admin deliberately narrowed back down to vendor-only, silently undoing that
    narrowing within one deploy cycle. New rows are created with this flag already
    True (see routers/staff.py create_staff) so this backfill never touches them."""
    from app.models.staff import Staff
    from app.services.permissions import ALL_STAFF_PERMISSIONS, dump_permissions

    with engine.begin() as conn:
        stmt = (
            "ALTER TABLE jc_staff ADD COLUMN legacy_order_perms_migrated BOOLEAN DEFAULT 0"
            if _is_sqlite
            else "ALTER TABLE jc_staff ADD COLUMN IF NOT EXISTS legacy_order_perms_migrated BOOLEAN NOT NULL DEFAULT false"
        )
        _exec_sql(conn, stmt, critical=False)

    with Session(engine) as session:
        rows = session.query(Staff).filter(
            (Staff.legacy_order_perms_migrated.is_(False)) | (Staff.legacy_order_perms_migrated.is_(None))
        ).all()
        changed = 0
        for row in rows:
            try:
                data = json.loads(row.permissions_json or "[]")
            except (TypeError, ValueError):
                data = None
            perms = {str(x) for x in data if str(x) in ALL_STAFF_PERMISSIONS} if isinstance(data, list) else set()
            has_split = any(p.startswith("customer_orders.") or p.startswith("returns.") for p in perms)
            expanded = set(perms)
            if not has_split:
                if "vendor_orders.read" in expanded:
                    expanded.add("customer_orders.read")
                    expanded.add("returns.read")
                if "vendor_orders.write" in expanded:
                    expanded.add("customer_orders.write")
                    expanded.add("returns.write")
            if expanded != perms:
                row.permissions_json = dump_permissions(sorted(expanded))
            row.legacy_order_perms_migrated = True
            changed += 1
        if changed:
            session.commit()
            log.info("legacy vendor_orders permission backfill checked/closed out %d staff row(s)", changed)


def _migrate_vendor_order_unique_open() -> None:
    """get_or_create_open_order relied on an IntegrityError-retry to catch the
    race of two concurrent requests both finding no open bucket — but the index
    backing it was never actually unique, so the retry logic never fired and
    duplicate open (vendor_id, bucket) rows could silently pile up. Close out
    any pre-existing dupes (keep the newest open, close the rest) then add a
    real partial-unique index so the retry logic has something to catch."""
    with engine.begin() as conn:
        is_open_true = "1" if _is_sqlite else "true"
        rows = conn.execute(
            text(f"SELECT id, vendor_id, bucket FROM jc_vendor_orders WHERE is_open = {is_open_true} ORDER BY vendor_id, bucket, id DESC")
        ).all()
        seen: set[tuple] = set()
        dup_ids: list[int] = []
        for oid, vendor_id, bucket in rows:
            key = (vendor_id, bucket)
            if key in seen:
                dup_ids.append(int(oid))
            else:
                seen.add(key)
        if dup_ids:
            is_open_false = "0" if _is_sqlite else "false"
            id_list = ",".join(str(i) for i in dup_ids)
            _exec_sql(conn, f"UPDATE jc_vendor_orders SET is_open = {is_open_false} WHERE id IN ({id_list})", critical=False)
            log.info("closed %d duplicate open vendor_order row(s) before adding unique index", len(dup_ids))
        _exec_sql(
            conn,
            f"CREATE UNIQUE INDEX IF NOT EXISTS uq_jc_vendor_orders_open ON jc_vendor_orders (vendor_id, bucket) WHERE is_open = {is_open_true}",
            critical=False,
        )


def _migrate_customer_order_unique_open() -> None:
    """Same exact bug as _migrate_vendor_order_unique_open, on the customer side:
    get_or_create_customer_order() already has an IntegrityError-retry to catch two
    concurrent requests both finding no open (customer_id, bucket) row, but there
    was never a real unique index backing it — so duplicate open rows (received/
    billed/cancelled/closed) could pile up per customer+bucket. A stale duplicate
    stuck open is exactly why a customer's already-confirmed order kept reappearing
    in the New tab: the confirm action closed one row while the other lingered open
    with nothing left to do.

    Unlike the vendor-order version, we can't just flip is_open on the loser here —
    jc_customer_order_placements point at a specific customer_order_id, and every
    bucket listing filters on is_open, so closing a duplicate without moving its
    placements first would make those placements silently vanish from every hub
    view (not just "New"). Re-parent placements onto the surviving row, then close
    the now-empty duplicates before adding the unique index."""
    with engine.begin() as conn:
        is_open_true = "1" if _is_sqlite else "true"
        rows = conn.execute(
            text(f"SELECT id, customer_id, bucket FROM jc_customer_orders WHERE is_open = {is_open_true} ORDER BY customer_id, bucket, id ASC")
        ).all()
        keep_by_key: dict[tuple, int] = {}
        dup_ids: list[int] = []
        for oid, customer_id, bucket in rows:
            key = (customer_id, bucket)
            if key not in keep_by_key:
                keep_by_key[key] = int(oid)  # first (oldest) row wins — it's the one older confirm/bill actions already reference
            else:
                dup_ids.append((int(oid), keep_by_key[key]))
        if dup_ids:
            for dup_id, keep_id in dup_ids:
                _exec_sql(
                    conn,
                    f"UPDATE jc_customer_order_placements SET customer_order_id = {keep_id} WHERE customer_order_id = {dup_id}",
                    critical=False,
                )
            is_open_false = "0" if _is_sqlite else "false"
            id_list = ",".join(str(d) for d, _ in dup_ids)
            _exec_sql(conn, f"UPDATE jc_customer_orders SET is_open = {is_open_false} WHERE id IN ({id_list})", critical=False)
            log.info("merged %d duplicate open customer_order row(s) before adding unique index", len(dup_ids))
        _exec_sql(
            conn,
            f"CREATE UNIQUE INDEX IF NOT EXISTS uq_jc_customer_orders_open ON jc_customer_orders (customer_id, bucket) WHERE is_open = {is_open_true}",
            critical=False,
        )


def _migrate_customer_bill_closed() -> None:
    """closed_at: once every CustomerBillLine on a bill is closed (fully
    dispatched/settled via close_bill_line), the bill itself now has closed_at
    set so it drops out of the 'Billed' backlog — previously nothing ever
    removed a fully-closed bill from that list, so old settled bills piled up
    there forever with no way to void them either. Backfill existing rows that
    are already in that state."""
    for stmt in (
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ",
    ):
        try:
            with engine.begin() as conn:
                s = stmt.replace(" ADD COLUMN IF NOT EXISTS ", " ADD COLUMN ") if _is_sqlite else stmt
                conn.execute(text(s))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)
    try:
        with engine.begin() as conn:
            rows = conn.execute(
                text(
                    "SELECT bill_id, COUNT(*) AS n, SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed_n, "
                    "MAX(CASE WHEN status = 'closed' THEN closed_at ELSE NULL END) AS max_closed "
                    "FROM jc_customer_bill_lines GROUP BY bill_id"
                )
            ).all()
            fully_closed = [(bid, max_closed) for bid, n, closed_n, max_closed in rows if n and n == closed_n]
            if fully_closed:
                for bid, max_closed in fully_closed:
                    conn.execute(
                        text(
                            "UPDATE jc_customer_bills SET closed_at = COALESCE(:mc, "
                            + ("CURRENT_TIMESTAMP" if not _is_sqlite else "CURRENT_TIMESTAMP")
                            + ") WHERE id = :bid AND cancelled_at IS NULL AND closed_at IS NULL"
                        ),
                        {"mc": max_closed, "bid": bid},
                    )
                log.info("backfilled closed_at on %d fully-closed customer bill(s)", len(fully_closed))
    except Exception:
        log.warning("customer bill closed_at backfill skipped", exc_info=True)


def _migrate_bill_number_unique() -> None:
    """bill_number had only a plain index — nothing at the DB level stopped two
    concurrent requests (series allocation race, or the manual /number correction
    endpoint) from both passing their app-level "already used" check and landing
    on the same number. Partial-unique on active (non-cancelled) bills only, since
    a cancelled bill's old number is explicitly allowed to be reused."""
    with engine.begin() as conn:
        _exec_sql(
            conn,
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_jc_customer_bills_number_active "
            "ON jc_customer_bills (bill_number) WHERE cancelled_at IS NULL",
            critical=False,
        )


def _migrate_vendor_number() -> None:
    """Unique vendor # (like customer party_number) — backfill existing rows by id order."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_vendors ADD COLUMN vendor_number INTEGER", critical=False)
        else:
            _exec_sql(conn, "ALTER TABLE jc_vendors ADD COLUMN IF NOT EXISTS vendor_number INTEGER", critical=False)
            _exec_sql(
                conn,
                "CREATE UNIQUE INDEX IF NOT EXISTS ix_jc_vendors_vendor_number ON jc_vendors (vendor_number) WHERE vendor_number IS NOT NULL",
                critical=False,
            )
        conn.execute(text(
            "UPDATE jc_vendors SET vendor_number = id WHERE vendor_number IS NULL"
        ))


def _migrate_receipt_billing_pct() -> None:
    """Per-receipt snapshot of the billing % actually applied (supports one-off overrides)."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN billing_pct_applied NUMERIC(5,2)", critical=False)
        else:
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS billing_pct_applied NUMERIC(5,2)", critical=False)


def _migrate_receipt_gst_pct() -> None:
    """Per-receipt snapshot of the GST % actually applied (supports one-off overrides,
    mirrors billing_pct_applied — vendor's paper bill sometimes states a different GST
    rate than their usual profile)."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN gst_rate_pct_applied NUMERIC(5,2)", critical=False)
        else:
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS gst_rate_pct_applied NUMERIC(5,2)", critical=False)


def _migrate_receipt_overall_uplift() -> None:
    """Bill-only overall percent. Alembic y6f7a8b9c0d1 is the deploy path."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN overall_uplift_pct NUMERIC(8,2)", critical=False)
        else:
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS overall_uplift_pct NUMERIC(8,2)", critical=False)


def _migrate_customer_marking_print() -> None:
    """Customer marking printed on bills. Alembic z7a8b9c0d1e2 is the deploy path."""
    for table, column in (
        ("jc_customer_bills", "customer_marking"),
        ("jc_customer_orders", "customer_marking_override"),
    ):
        with engine.begin() as conn:
            if _is_sqlite:
                _exec_sql(conn, f"ALTER TABLE {table} ADD COLUMN {column} TEXT", critical=False)
            else:
                _exec_sql(conn, f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column} TEXT", critical=False)


def _migrate_expense_is_cash() -> None:
    """Sample-catalogue cost is an expense that is not cash leaving the bank.

    Alembic f6a7b8c9d0e1 is the deploy path. This keeps a database that already
    exists from crashing when Expense.is_cash is selected on boot.
    """
    with engine.begin() as conn:
        if _is_sqlite:
            cols = [r[1] for r in conn.execute(text("PRAGMA table_info(jc_expenses)")).fetchall()]
            if "is_cash" not in cols:
                _exec_sql(conn, "ALTER TABLE jc_expenses ADD COLUMN is_cash BOOLEAN NOT NULL DEFAULT 1")
        else:
            _exec_sql(
                conn,
                "ALTER TABLE jc_expenses ADD COLUMN IF NOT EXISTS is_cash BOOLEAN NOT NULL DEFAULT TRUE",
                critical=False,
            )


def _migrate_expense_sources() -> None:
    """Paid-from accounts on an expense. Idempotent so boot and Alembic can both run."""
    with engine.begin() as conn:
        if _is_sqlite:
            tables = [r[0] for r in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'")).fetchall()]
            if "jc_expense_sources" not in tables:
                _exec_sql(conn, """
                    CREATE TABLE jc_expense_sources (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name VARCHAR(120) NOT NULL UNIQUE,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL
                    )
                """)
            cols = [r[1] for r in conn.execute(text("PRAGMA table_info(jc_expenses)")).fetchall()]
            if "source_id" not in cols:
                _exec_sql(conn, "ALTER TABLE jc_expenses ADD COLUMN source_id INTEGER")
        else:
            _exec_sql(conn, """
                CREATE TABLE IF NOT EXISTS jc_expense_sources (
                    id SERIAL PRIMARY KEY,
                    name VARCHAR(120) NOT NULL UNIQUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """, critical=False)
            _exec_sql(
                conn,
                "ALTER TABLE jc_expenses ADD COLUMN IF NOT EXISTS source_id INTEGER",
                critical=False,
            )


def _migrate_low_stock_threshold_300() -> None:
    """The old default of 5 was a piece count. Stock is stored in hundreds, so 5 meant almost empty."""
    with engine.begin() as conn:
        _exec_sql(
            conn,
            "UPDATE jc_stock_balances SET low_stock_threshold = 300 WHERE low_stock_threshold = 5",
            critical=False,
        )
        if not _is_sqlite:
            _exec_sql(
                conn,
                "ALTER TABLE jc_stock_balances ALTER COLUMN low_stock_threshold SET DEFAULT 300",
                critical=False,
            )


def _migrate_sticker_carry() -> None:
    """Bus or transport copied from the party's bill onto each sticker print."""
    with engine.begin() as conn:
        if _is_sqlite:
            cols = [r[1] for r in conn.execute(text("PRAGMA table_info(jc_sticker_prints)")).fetchall()]
            if cols and "carry" not in cols:
                _exec_sql(conn, "ALTER TABLE jc_sticker_prints ADD COLUMN carry VARCHAR(20)")
        else:
            _exec_sql(
                conn,
                "ALTER TABLE jc_sticker_prints ADD COLUMN IF NOT EXISTS carry VARCHAR(20)",
                critical=False,
            )


def _migrate_bill_payment_qr() -> None:
    """Per-bill payment QR. Empty means the printed bill uses the default QR."""
    with engine.begin() as conn:
        if _is_sqlite:
            cols = [r[1] for r in conn.execute(text("PRAGMA table_info(jc_customer_bills)")).fetchall()]
            if "payment_qr_key" not in cols:
                _exec_sql(conn, "ALTER TABLE jc_customer_bills ADD COLUMN payment_qr_key VARCHAR(500)")
        else:
            _exec_sql(
                conn,
                "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS payment_qr_key VARCHAR(500)",
                critical=False,
            )


def _migrate_catalog_category_3() -> None:
    """Third album slot. A custom catalog such as ALBUM NO. 123 sits here
    without moving the product out of its home album or its second album."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_catalog_products ADD COLUMN category_3 VARCHAR(120)", critical=False)
        else:
            _exec_sql(
                conn,
                "ALTER TABLE jc_catalog_products ADD COLUMN IF NOT EXISTS category_3 VARCHAR(120)",
                critical=False,
            )
            _exec_sql(
                conn,
                "CREATE INDEX IF NOT EXISTS ix_jc_catalog_products_category_3 ON jc_catalog_products (category_3)",
                critical=False,
            )


def _migrate_catalog_marking() -> None:
    """Internal-only operational tag on catalog products (e.g. "Fragile", "Check
    quality") — surfaced to staff on orders/catalog/stock screens, never on customer
    bill PDFs. Mirrors Customer.marker_1/marker_2."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_catalog_products ADD COLUMN marking VARCHAR(200)", critical=False)
        else:
            _exec_sql(conn, "ALTER TABLE jc_catalog_products ADD COLUMN IF NOT EXISTS marking VARCHAR(200)", critical=False)


def _migrate_receipt_closed() -> None:
    """Explicit close/archive flag for billed receipts — the old "close billed shipments"
    feature relied on VendorOrder.bucket/VendorOrderPlacement.status flipping to "billed",
    which never happens in the one-receipt-per-bill model, so it silently no-opped. Give
    StockReceipt its own closed_at instead."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN closed_at TIMESTAMP", critical=False)
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN close_reason TEXT", critical=False)
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN closed_by_name VARCHAR(200)", critical=False)
        else:
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ", critical=False)
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS close_reason TEXT", critical=False)
            _exec_sql(conn, "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS closed_by_name VARCHAR(200)", critical=False)


def _migrate_vendor_city_optional() -> None:
    """Vendor city is optional — only customers need city for route collection."""
    with engine.begin() as conn:
        try:
            conn.execute(text("ALTER TABLE jc_vendors ALTER COLUMN city_id DROP NOT NULL"))
        except Exception:
            pass


def _migrate_bill_transport() -> None:
    """Mode of transport on customer bills. Backfill from freight agent."""
    stmts = [
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS transport_mode VARCHAR(20)",
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS transport_receipt_number VARCHAR(120)",
        """
        UPDATE jc_customer_bills
        SET transport_mode = 'bus'
        WHERE freight_agent_id IS NOT NULL AND transport_mode IS NULL
        """,
    ]
    for stmt in stmts:
        try:
            with engine.begin() as conn:
                if _is_sqlite:
                    stmt = stmt.replace(" ADD COLUMN IF NOT EXISTS ", " ADD COLUMN ")
                conn.execute(text(stmt))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_vendor_billing_terms() -> None:
    """Typed billing columns replacing billing_context JSON."""
    stmts = [
        "ALTER TABLE jc_vendors ADD COLUMN IF NOT EXISTS billing_pct NUMERIC(5,2) NOT NULL DEFAULT 100",
        "ALTER TABLE jc_vendors ADD COLUMN IF NOT EXISTS additional_charge NUMERIC(10,2) NOT NULL DEFAULT 100",
        "ALTER TABLE jc_vendors ADD COLUMN IF NOT EXISTS additional_charge_label VARCHAR(50) NOT NULL DEFAULT 'Additional charge'",
        "ALTER TABLE jc_vendors ADD COLUMN IF NOT EXISTS discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0",
        "ALTER TABLE jc_vendors ADD COLUMN IF NOT EXISTS gst_included BOOLEAN NOT NULL DEFAULT TRUE",
        "ALTER TABLE jc_vendors ADD COLUMN IF NOT EXISTS gst_rate_pct NUMERIC(5,2) NOT NULL DEFAULT 18",
        "ALTER TABLE jc_vendors ADD COLUMN IF NOT EXISTS billing_notes TEXT",
        "UPDATE jc_vendors SET billing_pct = 50, additional_charge = 100, additional_charge_label = 'Packing charges', discount_pct = 0, gst_included = TRUE, gst_rate_pct = 18 WHERE business_name = 'VEE PEE CREATIONS'",
        "UPDATE jc_vendors SET billing_pct = 100, additional_charge = 0, additional_charge_label = 'Additional charge', discount_pct = 0, gst_included = TRUE, gst_rate_pct = 18 WHERE business_name = 'SINGHAL PRINT & GRAPHICS'",
        "UPDATE jc_vendors SET billing_pct = 100, additional_charge = 100, additional_charge_label = 'Freight charges', discount_pct = 6, gst_included = TRUE, gst_rate_pct = 18 WHERE business_name = 'GARG ENTERPRISES'",
    ]
    for stmt in stmts:
        try:
            with engine.begin() as conn:
                s = stmt.replace(" ADD COLUMN IF NOT EXISTS ", " ADD COLUMN ") if _is_sqlite else stmt
                conn.execute(text(s))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_vendor_cash_discount_gst() -> None:
    """Tax-saving split-billing variant: cash portion is discounted by the GST amount
    on the paper bill, so paper+cash together equal the real item value (no markup for
    tax). See Vendor.cash_discount_equals_gst / compute_bill_totals(). VEE VEE
    ENTERPRISES is the first vendor on this arrangement."""
    stmts = [
        "ALTER TABLE jc_vendors ADD COLUMN IF NOT EXISTS cash_discount_equals_gst BOOLEAN NOT NULL DEFAULT FALSE",
        "UPDATE jc_vendors SET cash_discount_equals_gst = TRUE WHERE business_name = 'VEE VEE ENTERPRISES'",
    ]
    for stmt in stmts:
        try:
            with engine.begin() as conn:
                s = stmt.replace(" ADD COLUMN IF NOT EXISTS ", " ADD COLUMN ") if _is_sqlite else stmt
                conn.execute(text(s))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_vendor_billing_v2() -> None:
    """One-receipt-per-bill: bill_status + frozen expected amounts + debit note source."""
    stmts = [
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS bill_status VARCHAR(20) NOT NULL DEFAULT 'pending_bill'",
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS expected_bill_amount NUMERIC(14,2)",
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS expected_extra_cash NUMERIC(14,2)",
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS billed_at TIMESTAMPTZ",
        "ALTER TABLE jc_debit_notes ADD COLUMN IF NOT EXISTS source VARCHAR(10) NOT NULL DEFAULT 'manual'",
        "UPDATE jc_stock_receipts SET bill_status = 'billed', billed_at = received_at WHERE receipt_type = 'vendor_bill'",
        # Split-billing vendors post 2 'bill' rows per receipt (main + extra cash) —
        # the old one-bill-per-receipt unique index predates that and blocks it.
        "DROP INDEX IF EXISTS uq_ap_receipt_bill",
    ]
    for stmt in stmts:
        try:
            with engine.begin() as conn:
                s = stmt.replace(" ADD COLUMN IF NOT EXISTS ", " ADD COLUMN ") if _is_sqlite else stmt
                conn.execute(text(s))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_void_recycle() -> None:
    """Void/restore/purge for stock receipts (incl. bills), debit notes, and their AP entries.

    Soft-delete via deleted_at; every "active" query elsewhere must exclude deleted_at IS NOT NULL.
    """
    stmts = [
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ",
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS deleted_reason TEXT",
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS deleted_by_name VARCHAR(200)",
        "ALTER TABLE jc_debit_notes ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ",
        "ALTER TABLE jc_debit_notes ADD COLUMN IF NOT EXISTS deleted_reason TEXT",
        "ALTER TABLE jc_debit_notes ADD COLUMN IF NOT EXISTS deleted_by_name VARCHAR(200)",
        "ALTER TABLE jc_ap_ledger_entries ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ",
    ]
    for stmt in stmts:
        try:
            with engine.begin() as conn:
                s = stmt.replace(" ADD COLUMN IF NOT EXISTS ", " ADD COLUMN ") if _is_sqlite else stmt
                conn.execute(text(s))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_void_recycle_customer() -> None:
    """Void/restore/purge for customer bills, placements, returns, and AR entries.

    Soft-delete via deleted_at; every "active" query elsewhere must exclude deleted_at IS NOT NULL.
    """
    stmts = [
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ",
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS deleted_reason TEXT",
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS deleted_by_name VARCHAR(200)",
        "ALTER TABLE jc_customer_order_placements ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ",
        "ALTER TABLE jc_customer_order_placements ADD COLUMN IF NOT EXISTS deleted_reason TEXT",
        "ALTER TABLE jc_customer_order_placements ADD COLUMN IF NOT EXISTS deleted_by_name VARCHAR(200)",
        "ALTER TABLE jc_customer_returns ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ",
        "ALTER TABLE jc_customer_returns ADD COLUMN IF NOT EXISTS deleted_reason TEXT",
        "ALTER TABLE jc_customer_returns ADD COLUMN IF NOT EXISTS deleted_by_name VARCHAR(200)",
        "ALTER TABLE jc_ar_ledger_entries ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ",
    ]
    for stmt in stmts:
        try:
            with engine.begin() as conn:
                s = stmt.replace(" ADD COLUMN IF NOT EXISTS ", " ADD COLUMN ") if _is_sqlite else stmt
                conn.execute(text(s))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_bill_date() -> None:
    """Invoice date ≠ created_at. Backfill invoice day from the old stamped created_at."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_customer_bills ADD COLUMN bill_date DATE")
            _exec_sql(conn, "UPDATE jc_customer_bills SET bill_date = date(created_at) WHERE bill_date IS NULL")
        else:
            _exec_sql(conn, "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS bill_date DATE")
            _exec_sql(
                conn,
                """
                UPDATE jc_customer_bills
                SET bill_date = ((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date
                WHERE bill_date IS NULL AND created_at IS NOT NULL
                """,
            )


def _migrate_bill_cancel() -> None:
    for stmt in (
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ",
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS cancel_reason TEXT",
    ):
        try:
            with engine.begin() as conn:
                conn.execute(text(stmt))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_freight_docs() -> None:
    # Each statement in its own transaction — Postgres aborts the whole txn after one error.
    stmts = [
        "ALTER TABLE jc_freight_ledger_entries ADD COLUMN IF NOT EXISTS payment_receipt_key VARCHAR(500)",
        "ALTER TABLE jc_freight_ledger_entries ADD COLUMN IF NOT EXISTS document_key VARCHAR(500)",
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS freight_picked_at TIMESTAMPTZ",
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS freight_picked_by VARCHAR(200)",
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS freight_handler VARCHAR(40)",
        "ALTER TABLE jc_commission_ledger_entries ADD COLUMN IF NOT EXISTS payment_mode VARCHAR(80)",
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ",
        "ALTER TABLE jc_customer_bills ADD COLUMN IF NOT EXISTS cancel_reason TEXT",
        # Existing charged bills were already "picked" under old flow
        """
        UPDATE jc_customer_bills b
        SET freight_picked_at = e.created_at,
            freight_picked_by = COALESCE(e.created_by_name, 'migration')
        FROM jc_freight_ledger_entries e
        WHERE e.customer_bill_id = b.id
          AND e.entry_type = 'charge'
          AND b.freight_picked_at IS NULL
        """,
    ]
    for stmt in stmts:
        try:
            with engine.begin() as conn:
                conn.execute(text(stmt))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_payment_modes() -> None:
    """Payment modes setup + AR/AP payment_mode columns."""
    with engine.begin() as conn:
        if _is_sqlite:
            _exec_sql(conn, "ALTER TABLE jc_ar_ledger_entries ADD COLUMN payment_mode VARCHAR(80)", critical=False)
            _exec_sql(conn, "ALTER TABLE jc_ap_ledger_entries ADD COLUMN payment_mode VARCHAR(80)", critical=False)
        else:
            _exec_sql(
                conn,
                "ALTER TABLE jc_ar_ledger_entries ADD COLUMN IF NOT EXISTS payment_mode VARCHAR(80)",
                critical=False,
            )
            _exec_sql(
                conn,
                "ALTER TABLE jc_ap_ledger_entries ADD COLUMN IF NOT EXISTS payment_mode VARCHAR(80)",
                critical=False,
            )


def _migrate_ledger_reverses() -> None:
    """Columns for reverse/void payment + receipt-edit adjustments."""
    with engine.begin() as conn:
        if _is_sqlite:
            for table in ("jc_ar_ledger_entries", "jc_ap_ledger_entries"):
                _exec_sql(conn, f"ALTER TABLE {table} ADD COLUMN reverses_entry_id INTEGER", critical=False)
        else:
            _exec_sql(
                conn,
                "ALTER TABLE jc_ar_ledger_entries ADD COLUMN IF NOT EXISTS reverses_entry_id INTEGER",
                critical=True,
            )
            _exec_sql(
                conn,
                "ALTER TABLE jc_ap_ledger_entries ADD COLUMN IF NOT EXISTS reverses_entry_id INTEGER",
                critical=True,
            )
        _exec_sql(
            conn,
            "CREATE INDEX IF NOT EXISTS ix_ar_reverses_entry_id ON jc_ar_ledger_entries (reverses_entry_id)",
            critical=False,
        )
        _exec_sql(
            conn,
            "CREATE INDEX IF NOT EXISTS ix_ap_reverses_entry_id ON jc_ap_ledger_entries (reverses_entry_id)",
            critical=False,
        )


def _migrate_signed_ledgers() -> None:
    """One convention: amount is signed. + increases outstanding, − decreases.

    Idempotent: only flips still-positive reducing entries (legacy unsigned storage).
    Then reconciles freight balance_due from ledger; seeds opening if ledger empty.
    """
    with engine.begin() as conn:
        _exec_sql(
            conn,
            """
            UPDATE jc_ar_ledger_entries
            SET amount = -amount
            WHERE entry_type IN ('payment', 'credit_note') AND amount > 0
            """,
            critical=True,
        )
        _exec_sql(
            conn,
            """
            UPDATE jc_freight_ledger_entries
            SET amount = -amount
            WHERE entry_type = 'settlement' AND amount > 0
            """,
            critical=True,
        )
        _exec_sql(
            conn,
            """
            UPDATE jc_ap_ledger_entries
            SET amount = -amount
            WHERE entry_type = 'payment' AND amount > 0
            """,
            critical=True,
        )
        # Reconcile freight cache from ledger; if no rows but balance_due > 0, seed opening
        try:
            agents = conn.execute(text(
                "SELECT id, COALESCE(balance_due, 0) FROM jc_freight_agents"
            )).fetchall()
            for agent_id, bal in agents:
                ledger_sum = conn.execute(text(
                    "SELECT COALESCE(SUM(amount), 0) FROM jc_freight_ledger_entries WHERE freight_agent_id = :id"
                ), {"id": agent_id}).scalar()
                ledger_sum = ledger_sum or 0
                bal = bal or 0
                cnt = conn.execute(text(
                    "SELECT COUNT(*) FROM jc_freight_ledger_entries WHERE freight_agent_id = :id"
                ), {"id": agent_id}).scalar() or 0
                if cnt == 0 and float(bal) > 0.009:
                    conn.execute(text(
                        """
                        INSERT INTO jc_freight_ledger_entries
                          (freight_agent_id, entry_type, amount, notes, created_by_name)
                        VALUES
                          (:id, 'opening_balance', :amt, 'Migrated opening from balance_due', 'system')
                        """
                    ), {"id": agent_id, "amt": bal})
                    ledger_sum = bal
                if abs(float(ledger_sum) - float(bal)) > 0.009:
                    conn.execute(text(
                        "UPDATE jc_freight_agents SET balance_due = :amt WHERE id = :id"
                    ), {"id": agent_id, "amt": ledger_sum})
        except Exception:
            log.exception("Freight ledger reconcile during signed migration FAILED")
            raise


def _migrate_money_uniques() -> None:
    """Prevent double-post of bills / credits / openings / freight charges."""
    stmts = [
        # One AR bill row per customer bill
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_bill_id
        ON jc_ar_ledger_entries (bill_id)
        WHERE entry_type = 'bill' AND bill_id IS NOT NULL
        """,
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_return_id
        ON jc_ar_ledger_entries (return_id)
        WHERE entry_type = 'credit_note' AND return_id IS NOT NULL
        """,
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_opening_per_customer
        ON jc_ar_ledger_entries (customer_id)
        WHERE entry_type = 'opening_balance'
        """,
        # NOTE: no one-bill-per-receipt index here — split-billing vendors post 2
        # 'bill' rows per receipt (main + extra cash). See _migrate_vendor_billing_v2,
        # which drops the old uq_ap_receipt_bill index that used to enforce this.
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_ap_debit_note_id
        ON jc_ap_ledger_entries (debit_note_id)
        WHERE entry_type = 'debit_note' AND debit_note_id IS NOT NULL
        """,
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_ap_opening_per_vendor
        ON jc_ap_ledger_entries (vendor_id)
        WHERE entry_type = 'opening_balance'
        """,
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_freight_charge_bill
        ON jc_freight_ledger_entries (customer_bill_id)
        WHERE entry_type = 'charge' AND customer_bill_id IS NOT NULL
        """,
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_freight_opening_per_agent
        ON jc_freight_ledger_entries (freight_agent_id)
        WHERE entry_type = 'opening_balance'
        """,
    ]
    with engine.begin() as conn:
        for s in stmts:
            _exec_sql(conn, s, critical=True)


def _migrate_customer_additional_details() -> None:
    with engine.begin() as conn:
        try:
            conn.execute(text("ALTER TABLE jc_customers ADD COLUMN IF NOT EXISTS additional_details TEXT"))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_customer_returns() -> None:
    """AR ledger return_id for credit notes."""
    stmts = [
        "ALTER TABLE jc_ar_ledger_entries ADD COLUMN IF NOT EXISTS return_id INTEGER",
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)


def _migrate_vendor_receive_split() -> None:
    """Receive-then-bill: notes + received_placement_id + order receipt number."""
    stmts = [
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS notes TEXT",
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS received_placement_id INTEGER",
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS order_receipt_number VARCHAR(120)",
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)


def _migrate_catalog_year_unique() -> None:
    """Allow same our_product_id across different year_group values.

    Never DROP the year unique index on boot — that takes an AccessExclusiveLock
    and deadlocks live traffic (admin /cities spinner, etc.).
    """
    if _is_sqlite:
        # SQLite cannot easily drop named unique constraints; skip if recreate needed.
        return
    with engine.begin() as conn:
        # One-time cleanup of legacy unique on our_product_id only.
        for stmt in (
            "ALTER TABLE jc_catalog_products DROP CONSTRAINT IF EXISTS uq_jc_catalog_our_product_id",
            "DROP INDEX IF EXISTS uq_jc_catalog_our_product_id",
        ):
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)
        try:
            conn.execute(
                text(
                    "CREATE UNIQUE INDEX IF NOT EXISTS uq_jc_catalog_our_year_group "
                    "ON jc_catalog_products (lower(our_product_id), COALESCE(year_group, '')) "
                    "WHERE is_active IS TRUE AND deleted_at IS NULL"
                )
            )
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_debit_note_direction() -> None:
    """Add direction column and backfill from signed qty/amount."""
    stmts = [
        "ALTER TABLE jc_debit_notes ADD COLUMN IF NOT EXISTS direction VARCHAR(20)",
        """
        UPDATE jc_debit_notes
        SET direction = CASE
            WHEN note_type = 'item' AND COALESCE(quantity, 0) < 0 THEN 'extra'
            WHEN note_type = 'item' THEN 'short'
            WHEN note_type = 'value' AND amount < 0 THEN 'over'
            WHEN note_type = 'value' THEN 'under'
            ELSE direction
        END
        WHERE direction IS NULL
        """,
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)


def _migrate_vendor_orders_stock() -> None:
    stmts = [
        "ALTER TABLE jc_vendor_orders ADD COLUMN IF NOT EXISTS bucket VARCHAR(20) NOT NULL DEFAULT 'placed'",
        "ALTER TABLE jc_vendor_order_lines ADD COLUMN IF NOT EXISTS quantity_remaining INTEGER",
        "ALTER TABLE jc_vendor_order_lines ADD COLUMN IF NOT EXISTS quantity_billed INTEGER",
        "ALTER TABLE jc_vendor_order_lines ADD COLUMN IF NOT EXISTS billed_amount NUMERIC(14,2)",
        "UPDATE jc_vendor_order_lines SET quantity_remaining = quantity WHERE quantity_remaining IS DISTINCT FROM quantity",
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)


def _migrate_opening_balances() -> None:
    stmts = [
        "ALTER TABLE jc_ar_ledger_entries ADD COLUMN IF NOT EXISTS value_date DATE",
        "ALTER TABLE jc_ap_ledger_entries ADD COLUMN IF NOT EXISTS value_date DATE",
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)


def _migrate_finance() -> None:
    """Backfill AP bill entries + add total_billed_amount column."""
    stmts = [
        "ALTER TABLE jc_stock_receipts ADD COLUMN IF NOT EXISTS total_billed_amount NUMERIC(14,2)",
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)

    from app.models.stock import StockReceipt, StockReceiptLine
    from app.models.accounts_payable import ApLedgerEntry
    from app.services.ap_ledger import get_or_create_ap_account, receipt_bill_amount
    from decimal import Decimal

    db = SessionLocal()
    try:
        existing_receipt_ids = {
            r[0] for r in db.query(ApLedgerEntry.receipt_id).filter(ApLedgerEntry.entry_type == "bill", ApLedgerEntry.receipt_id.isnot(None)).all()
        }
        receipts = db.query(StockReceipt).order_by(StockReceipt.id.asc()).all()
        for receipt in receipts:
            if receipt.id in existing_receipt_ids:
                continue
            bill_total = receipt_bill_amount(db, receipt.id)
            if bill_total <= 0:
                continue
            get_or_create_ap_account(db, receipt.vendor_id)
            db.add(
                ApLedgerEntry(
                    vendor_id=receipt.vendor_id,
                    entry_type="bill",
                    amount=bill_total.quantize(Decimal("0.01")),
                    receipt_id=receipt.id,
                    description=f"Bill {receipt.bill_number or receipt.id} — ₹{bill_total}",
                    created_by_type=receipt.received_by_type,
                    created_by_id=receipt.received_by_id,
                    created_by_name=receipt.received_by_name,
                    created_at=receipt.received_at,
                )
            )
        db.commit()
    except Exception:
        db.rollback()
    finally:
        db.close()

    # Backfill debit-note ledger entries missing from AP
    db = SessionLocal()
    try:
        from app.models.debit_note import DebitNote
        from app.models.accounts_payable import ApLedgerEntry
        from app.services.ap_ledger import get_or_create_ap_account, debit_note_payable_effect
        from decimal import Decimal

        linked = {
            r[0]
            for r in db.query(ApLedgerEntry.debit_note_id)
            .filter(ApLedgerEntry.entry_type == "debit_note", ApLedgerEntry.debit_note_id.isnot(None))
            .all()
        }
        for note in db.query(DebitNote).order_by(DebitNote.id.asc()).all():
            if note.id in linked:
                continue
            get_or_create_ap_account(db, note.vendor_id)
            effect = debit_note_payable_effect(note.amount, note.note_type)
            db.add(
                ApLedgerEntry(
                    vendor_id=note.vendor_id,
                    entry_type="debit_note",
                    amount=effect,
                    receipt_id=note.receipt_id,
                    debit_note_id=note.id,
                    description=f"Debit note — ₹{note.amount} ({note.direction or ''})",
                    created_by_type=note.created_by_type,
                    created_by_id=note.created_by_id,
                    created_by_name=note.created_by_name,
                    created_at=note.created_at,
                )
            )
        db.commit()
    except Exception:
        db.rollback()
    finally:
        db.close()


def _migrate_orders_v2() -> None:
    stmts = [
        "ALTER TABLE jc_vendor_order_placements ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ",
        "ALTER TABLE jc_stock_balances ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER NOT NULL DEFAULT 5",
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)
    from app.models.vendor import Vendor
    from app.models.vendor_open_line import VendorOpenLine
    from app.services.order_summary import placed_qty_by_product, received_qty_by_product
    from app.services.open_lines import add_to_open

    db = SessionLocal()
    try:
        if db.query(VendorOpenLine).count() > 0:
            return
        vendors = db.query(Vendor).filter(Vendor.is_active.is_(True), Vendor.deleted_at.is_(None)).all()
        for v in vendors:
            placed = placed_qty_by_product(db, v.id)
            received = received_qty_by_product(db, v.id)
            for cat_id, pq in placed.items():
                pending = max(0, pq - received.get(cat_id, 0))
                if pending > 0:
                    add_to_open(db, v.id, [(cat_id, pending)])
        db.commit()
    except Exception:
        db.rollback()
    finally:
        db.close()


def _migrate_orders_v3_reasons() -> None:
    stmts = [
        "ALTER TABLE jc_vendor_order_placements ADD COLUMN IF NOT EXISTS cancel_reason TEXT",
        "ALTER TABLE jc_vendor_order_placements ADD COLUMN IF NOT EXISTS close_reason TEXT",
        "ALTER TABLE jc_vendor_open_lines ADD COLUMN IF NOT EXISTS cancel_reason TEXT",
        "ALTER TABLE jc_vendor_open_lines ADD COLUMN IF NOT EXISTS close_reason TEXT",
    ]
    with engine.begin() as conn:
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)


def _migrate_customer_orders_v3() -> None:
    """Rebuild flat jc_customer_orders into bucket + placements model."""
    with engine.begin() as conn:
        for stmt in [
            "ALTER TABLE jc_customer_orders ADD COLUMN IF NOT EXISTS bucket VARCHAR(20)",
            "ALTER TABLE jc_customer_orders ADD COLUMN IF NOT EXISTS is_open BOOLEAN",
        ]:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)

    db = SessionLocal()
    try:
        from sqlalchemy import inspect
        insp = inspect(engine)
        cols = {c["name"] for c in insp.get_columns("jc_customer_orders")} if insp.has_table("jc_customer_orders") else set()
        if "catalog_product_id" not in cols:
            return

        from app.models.customer import Customer
        from app.models.customer_order import CustomerOrder, CustomerOrderLine, CustomerOrderPlacement, CustomerOpenLine
        from app.services.customer_order_flow import add_to_customer_open, get_or_create_customer_order

        legacy_rows = db.execute(text(
            "SELECT id, customer_id, catalog_product_id, our_product_id, quantity, unit_price, "
            "status, customer_notes, created_at FROM jc_customer_orders WHERE catalog_product_id IS NOT NULL"
        )).fetchall()

        for row in legacy_rows:
            cid = int(row.customer_id)
            received = get_or_create_customer_order(db, cid, "received", "received")
            placement = CustomerOrderPlacement(
                customer_order_id=received.id,
                status="received",
                customer_notes=row.customer_notes,
                placed_at=row.created_at,
            )
            db.add(placement)
            db.flush()
            db.add(
                CustomerOrderLine(
                    placement_id=placement.id,
                    catalog_product_id=int(row.catalog_product_id),
                    our_product_id=str(row.our_product_id),
                    quantity=int(row.quantity),
                    quantity_billed=0,
                    unit_price=row.unit_price,
                    status="active",
                )
            )
            add_to_customer_open(db, cid, [(int(row.catalog_product_id), int(row.quantity), row.unit_price)])

        db.commit()

        with engine.begin() as conn:
            conn.execute(text("DELETE FROM jc_customer_orders WHERE catalog_product_id IS NOT NULL"))
            for stmt in [
                "ALTER TABLE jc_customer_orders DROP COLUMN IF EXISTS catalog_product_id",
                "ALTER TABLE jc_customer_orders DROP COLUMN IF EXISTS our_product_id",
                "ALTER TABLE jc_customer_orders DROP COLUMN IF EXISTS quantity",
                "ALTER TABLE jc_customer_orders DROP COLUMN IF EXISTS unit_price",
                "ALTER TABLE jc_customer_orders DROP COLUMN IF EXISTS customer_notes",
                "UPDATE jc_customer_orders SET bucket = COALESCE(bucket, 'received'), is_open = COALESCE(is_open, true)",
            ]:
                try:
                    conn.execute(text(stmt))
                except Exception:
                    log.warning("Migration step skipped", exc_info=True)
    except Exception:
        db.rollback()
    finally:
        db.close()


def _migrate_customer_orders_v5_fix() -> None:
    """Drop legacy flat-order columns left on jc_customer_orders after v3 migration."""
    from sqlalchemy import inspect

    insp = inspect(engine)
    if not insp.has_table("jc_customer_orders"):
        return
    cols = {c["name"] for c in insp.get_columns("jc_customer_orders")}
    if "catalog_product_id" not in cols:
        return

    db = SessionLocal()
    try:
        from app.models.customer_order import CustomerOrderLine, CustomerOrderPlacement
        from app.services.customer_order_flow import add_to_customer_open, get_or_create_customer_order

        legacy_rows = db.execute(text(
            "SELECT id, customer_id, catalog_product_id, our_product_id, quantity, unit_price, "
            "status, customer_notes, created_at FROM jc_customer_orders WHERE catalog_product_id IS NOT NULL"
        )).fetchall()

        for row in legacy_rows:
            cid = int(row.customer_id)
            received = get_or_create_customer_order(db, cid, "received", "received")
            placement = CustomerOrderPlacement(
                customer_order_id=received.id,
                status="received",
                customer_notes=row.customer_notes,
                placed_at=row.created_at,
            )
            db.add(placement)
            db.flush()
            db.add(
                CustomerOrderLine(
                    placement_id=placement.id,
                    catalog_product_id=int(row.catalog_product_id),
                    our_product_id=str(row.our_product_id),
                    quantity=int(row.quantity),
                    quantity_billed=0,
                    unit_price=row.unit_price,
                    status="active",
                )
            )
            add_to_customer_open(db, cid, [(int(row.catalog_product_id), int(row.quantity), row.unit_price)])
        db.commit()
    except Exception:
        db.rollback()
    finally:
        db.close()

    legacy_cols = [
        "catalog_product_id", "our_product_id", "quantity", "unit_price", "customer_notes",
    ]
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM jc_customer_orders WHERE catalog_product_id IS NOT NULL"))
        for col in legacy_cols:
            try:
                conn.execute(text(f"ALTER TABLE jc_customer_orders DROP COLUMN IF EXISTS {col}"))
            except Exception:
                try:
                    conn.execute(text(f"ALTER TABLE jc_customer_orders ALTER COLUMN {col} DROP NOT NULL"))
                except Exception:
                    log.warning("Migration step skipped", exc_info=True)
        try:
            conn.execute(text(
                "UPDATE jc_customer_orders SET bucket = COALESCE(bucket, 'received'), "
                "is_open = COALESCE(is_open, true) WHERE bucket IS NULL OR is_open IS NULL"
            ))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)


def _migrate_documents_v4() -> None:
    cols = [
        ("jc_customer_order_placements", "document_key VARCHAR(500)"),
        ("jc_customer_order_lines", "addons_json JSONB"),
        ("jc_customer_bills", "document_key VARCHAR(500)"),
        ("jc_vendor_order_placements", "document_key VARCHAR(500)"),
        ("jc_vendor_order_placements", "cost_document_key VARCHAR(500)"),
        ("jc_stock_receipts", "receipt_document_key VARCHAR(500)"),
    ]
    with engine.begin() as conn:
        for table, coldef in cols:
            try:
                if _is_sqlite:
                    colname = coldef.split()[0]
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {colname} TEXT"))
                else:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {coldef}"))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)


def _migrate_indexes() -> None:
    # CREATE IF NOT EXISTS only — never DROP/rebuild on boot (locks live traffic).
    stmts = [
        "CREATE INDEX IF NOT EXISTS ix_jc_entity_history_lookup ON jc_entity_history (entity_type, entity_id)",
        "CREATE INDEX IF NOT EXISTS ix_jc_activity_entity ON jc_activity_logs (entity_type, created_at)",
        "CREATE INDEX IF NOT EXISTS ix_jc_vendor_orders_vendor_open ON jc_vendor_orders (vendor_id, bucket, is_open)",
        "CREATE INDEX IF NOT EXISTS ix_jc_ar_ledger_customer_type ON jc_ar_ledger_entries (customer_id, entry_type)",
        "CREATE INDEX IF NOT EXISTS ix_jc_ap_ledger_vendor_type ON jc_ap_ledger_entries (vendor_id, entry_type)",
        "CREATE INDEX IF NOT EXISTS ix_jc_customers_active_list ON jc_customers (is_active) WHERE deleted_at IS NULL",
    ]
    # NB: no uq_jc_vendor_orders_one_open here — _migrate_vendor_order_unique_open()
    # already creates the real one (uq_jc_vendor_orders_open, same predicate) with the
    # pre-migration dedup logic a bare CREATE UNIQUE INDEX here doesn't have. Having two
    # differently-named unique indexes on the identical predicate was harmless (both
    # IF NOT EXISTS) but confusing and doubled write-time index maintenance.
    with engine.begin() as conn:
        try:
            conn.execute(text("SET LOCAL lock_timeout = '3s'"))
            conn.execute(text("SET LOCAL statement_timeout = '30s'"))
        except Exception:
            log.warning("Migration step skipped", exc_info=True)
        for stmt in stmts:
            try:
                conn.execute(text(stmt))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)


def _migrate_deleted_at() -> None:
    cols = {
        "jc_routes": "deleted_at TIMESTAMPTZ",
        "jc_cities": "deleted_at TIMESTAMPTZ",
        "jc_customers": "deleted_at TIMESTAMPTZ",
        "jc_vendors": "deleted_at TIMESTAMPTZ",
        "jc_catalog_products": "deleted_at TIMESTAMPTZ",
        "jc_addon_products": "deleted_at TIMESTAMPTZ",
        "jc_staff": "deleted_at TIMESTAMPTZ",
    }
    with engine.begin() as conn:
        for table, coldef in cols.items():
            try:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {coldef}"))
            except Exception:
                log.warning("Migration step skipped", exc_info=True)
