import os
from logging.config import fileConfig

from sqlalchemy import engine_from_config, inspect, pool
from alembic import context

# ⛔story #2267(C-9) 후속 사고(2026-07-30): 아래 `context.configure(...)`가
# `transaction_per_migration`을 켜지 않는다(기본 False) — 이 상태에서 개별 마이그레이션이
# `op.get_context().autocommit_block()`(예: `CREATE INDEX CONCURRENTLY`를 트랜잭션 밖에서
# 돌리려는 시도)을 쓰면, "기존 DB에 증분 1개만 얹는" 실배포 경로에서 `AssertionError
# (self._transaction is not None)`로 100% 죽는다(0217 마이그레이션이 dev에서 이렇게
# 실제로 죽었다 — 로컬 "빈 DB에서 수십 개 배치 적용" 경로에서만 우연히 통과했었다).
# alembic 자체 문서도 autocommit block을 쓰려면 transaction_per_migration을 권장한다.
# ⇒ 이 프로젝트에서 `autocommit_block()`은 원리적으로 쓸 수 없다(이 파일 설정을 바꾸지
# 않는 한). `CREATE INDEX CONCURRENTLY`가 정말 필요하면(대상 표가 수십만 행 이상이라
# 인덱스 빌드 중 쓰기를 막으면 안 될 때) 마이그레이션에 넣지 말고 배포 후 별도 수동
# psql 세션으로 돌린다.

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

from app.core.database import Base
from app.core.migration_lock_timeout import apply_lock_timeout, migration_lock_timeout_ms
from app.services.moved_org import MIGRATION_SETTING
import app.models  # noqa: F401 — register all models with metadata

target_metadata = Base.metadata


def get_url() -> str:
    # ALEMBIC_DATABASE_URL: sync psycopg2 URL (Cloud Run 잡 전용)
    alembic_url = os.environ.get("ALEMBIC_DATABASE_URL")
    if alembic_url:
        return alembic_url

    url = os.environ.get("DATABASE_URL", config.get_main_option("sqlalchemy.url", ""))

    # /cloudsql 소켓 URL 감지: Cloud Run 앱용 URL이라 마이그 잡 불사용.
    # ALEMBIC_DATABASE_URL(Private-IP psycopg2) 없으면 명시적 에러.
    if "/cloudsql/" in url or "host=/cloudsql/" in url:
        alembic_fallback = os.environ.get("ALEMBIC_DATABASE_URL")
        if not alembic_fallback:
            raise RuntimeError(
                "DATABASE_URL uses /cloudsql socket (Cloud Run app URL). "
                "Set ALEMBIC_DATABASE_URL to a Private-IP psycopg2 URL for the migrate job."
            )
        return alembic_fallback

    # asyncpg → psycopg2 변환 (로컬·CI)
    return url.replace("postgresql+asyncpg://", "postgresql+psycopg2://").replace("postgresql+asyncpg+ssl://", "postgresql+psycopg2://")


def run_migrations_offline() -> None:
    context.configure(
        url=get_url(),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.execute(f"SET lock_timeout = {migration_lock_timeout_ms()}")   # story #4873: the SQL script of `--sql` carries the limit too
        context.execute(f"SET {MIGRATION_SETTING} = 'on'")   # story 5225: and what lets a migration change the rows of an organization that moved away
        context.run_migrations()


def run_migrations_online() -> None:
    cfg = config.get_section(config.config_ini_section, {})
    cfg["sqlalchemy.url"] = get_url()
    connectable = engine_from_config(cfg, prefix="sqlalchemy.", poolclass=pool.NullPool)
    with connectable.connect() as connection:
        # story #4873 — a migration FAILS FAST on a lock it cannot get instead of queueing behind another connection (and holding up every later user of that table); the deployer stops
        # before the swap on a failed migration and the old release keeps serving. See app/core/migration_lock_timeout.py.
        apply_lock_timeout(connection)
        insp = inspect(connection)
        # Fresh-install path: an EMPTY database (no alembic_version, no application tables) is
        # provisioned from the squashed baseline SNAPSHOT (dev's exact 0096 end-state — schema
        # + global system seed) and then stamped to head. This is the SaaS/Cloud-SQL-correct
        # provisioning: the snapshot includes the team_members VIEW and the dropped NOT NULL
        # constraints, which the old create_all-from-models shortcut got wrong (model drift →
        # the prod onboarding 500). An existing DB (alembic_version present) follows the normal
        # incremental path below — including dev, which is already at 0096 and thus a no-op.
        is_empty = (
            not insp.has_table("alembic_version")
            and not insp.has_table("organizations")
        )
        if is_empty:
            from alembic.runtime.migration import MigrationContext as _MigCtx
            from alembic.script import ScriptDirectory

            script_dir = ScriptDirectory.from_config(config)
            baseline_dir = os.path.join(script_dir.dir, "baseline")
            for _fname in ("schema.sql", "seed.sql"):
                with open(os.path.join(baseline_dir, _fname), "r", encoding="utf-8") as _fh:
                    _sql = _fh.read()
                if _sql.strip():
                    connection.exec_driver_sql(_sql)
            # pg_dump preambles can leave search_path empty; restore it so stamp() can create
            # the alembic_version table without an explicit schema qualifier.
            connection.exec_driver_sql('SET search_path TO "$user", public')
            # Stamp the BASELINE revision (the snapshot's captured version, baseline/REVISION),
            # NOT "head" — so any migrations added AFTER the snapshot (0097+) still run
            # incrementally below. Stamping head would mark them applied while the snapshot
            # predates them (missing columns). Then fall through to run_migrations.
            with open(os.path.join(baseline_dir, "REVISION"), "r", encoding="utf-8") as _rf:
                _baseline_rev = _rf.read().strip()
            migration_ctx = _MigCtx.configure(connection)
            migration_ctx.stamp(script_dir, _baseline_rev)
            connection.commit()
            # NOTE: no return — continue to the incremental path to apply post-baseline migrations.

        connection.exec_driver_sql(f"SET {MIGRATION_SETTING} = 'on'")  # story 5225: a migration may change the rows of an organization that moved away (nobody else may); committed with the next line
        apply_lock_timeout(connection)  # again: the baseline snapshot's pg_dump preamble ends with `SET lock_timeout = 0`
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()
        connection.commit()  # 명시적 커밋 — run_migrations 후 alembic_version 전진 보장


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
