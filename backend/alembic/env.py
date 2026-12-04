import asyncio
import sys
from logging.config import fileConfig
from pathlib import Path

from alembic import context
from sqlalchemy import pool
from sqlalchemy.ext.asyncio import async_engine_from_config

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import settings
from app.core.database import Base
from app.domain import (
    ActiveFocusSession,
    Activity,
    ActivityType,
    ActivityVisibility,
    BacklogItem,
    Course,
    FriendRequest,
    Friendship,
    Goal,
    StudentProfile,
    StudyStreak,
    StudyBuddyRateLimit,
    SubjectStreak,
    User,
    WeeklySchedule,
)

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

alembic_database_url = settings.ALEMBIC_DATABASE_URL or settings.DATABASE_URL
# ConfigParser interpolation requires literal percent signs in escaped URL
# credentials (for example ``%40``) to be doubled at assignment time.
config.set_main_option("sqlalchemy.url", alembic_database_url.replace("%", "%%"))

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection):
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    configuration = config.get_section(config.config_ini_section, {})
    connectable = async_engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
        connect_args={
            "statement_cache_size": 0,
        },
    )
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
