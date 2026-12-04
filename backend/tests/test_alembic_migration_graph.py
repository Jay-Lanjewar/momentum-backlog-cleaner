from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory


BACKEND_ROOT = Path(__file__).resolve().parents[1]
MERGE_REVISION = "b9c0d1e2f3a4"
MERGED_PARENTS = {"a7b8c9d0e1f2", "a8b9c0d1e2f3"}


def test_focus_and_study_buddy_branches_merge_to_one_head():
    config = Config(str(BACKEND_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_ROOT / "alembic"))
    script = ScriptDirectory.from_config(config)

    assert set(script.get_heads()) == {MERGE_REVISION}
    merge = script.get_revision(MERGE_REVISION)
    assert set(merge.down_revision) == MERGED_PARENTS


def test_merge_revision_descends_from_both_existing_heads():
    config = Config(str(BACKEND_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_ROOT / "alembic"))
    script = ScriptDirectory.from_config(config)

    for parent in MERGED_PARENTS:
        assert script.get_revision(parent) is not None
        assert script.get_revision(parent).down_revision == "f7a8b9c0d1e2"
