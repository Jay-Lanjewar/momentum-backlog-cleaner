import uuid
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from zoneinfo import ZoneInfo

import pytest

from app.domain.schemas import FocusSessionLifecycleRequest
from app.services import adaptive_service


USER_ID = uuid.uuid4()
OTHER_USER_ID = uuid.uuid4()
SNAPSHOT_ID = uuid.uuid4()
SESSION_ID = f"{uuid.uuid4()}:s1"
TODAY = date(2026, 10, 18)
NOW = datetime(2026, 10, 18, 12, 0, tzinfo=timezone.utc)


def _scalar(value):
    result = MagicMock()
    result.scalar_one_or_none.return_value = value
    return result


def _snapshot(user_id=USER_ID, snapshot_id=SNAPSHOT_ID):
    return SimpleNamespace(
        id=snapshot_id,
        user_id=user_id,
        plan_date=TODAY,
        active=True,
        sessions=[{"session_id": SESSION_ID}],
        daily_message="",
        overflow=[],
    )


def _lease(
    *,
    user_id=USER_ID,
    snapshot_id=SNAPSHOT_ID,
    session_id=SESSION_ID,
    generation="generation-0000001",
    state="running",
    expiry=NOW + timedelta(seconds=60),
    recovery_expiry=NOW + timedelta(hours=12),
):
    return SimpleNamespace(
        user_id=user_id,
        plan_snapshot_id=snapshot_id,
        session_id=session_id,
        generation=generation,
        state=state,
        lease_expires_at=expiry,
        paused_recovery_expires_at=recovery_expiry,
    )


@pytest.fixture(autouse=True)
def frozen_service_clock(monkeypatch):
    monkeypatch.setattr(adaptive_service, "_lease_now", lambda: NOW)
    monkeypatch.setattr(adaptive_service, "today_in_user_tz", lambda: TODAY)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "lease, snapshot, expected",
    [
        (_lease(), _snapshot(), True),
        (_lease(expiry=NOW - timedelta(seconds=1)), _snapshot(), False),
        (_lease(user_id=OTHER_USER_ID), _snapshot(), False),
        (_lease(snapshot_id=uuid.uuid4()), _snapshot(), False),
        (_lease(state="paused"), _snapshot(), True),
        (_lease(state="paused", recovery_expiry=NOW), _snapshot(), False),
        (_lease(state="cancelled"), _snapshot(), False),
        (_lease(state="completed"), _snapshot(), False),
        (_lease(session_id=f"{uuid.uuid4()}:s1"), _snapshot(), False),
    ],
)
async def test_only_matching_nonterminal_running_or_retained_paused_lease_protects(
    lease, snapshot, expected
):
    db = AsyncMock()
    db.execute.side_effect = [_scalar(lease), _scalar(None)]

    result = await adaptive_service._has_snapshot_protection_lease(db, USER_ID, snapshot)

    assert result is expected


@pytest.mark.asyncio
async def test_paused_retention_boundary_uses_planner_timezone_and_expires_lazily(
    monkeypatch,
):
    plan_date = date(2026, 11, 1)
    monkeypatch.setattr(
        adaptive_service, "get_user_timezone", lambda: ZoneInfo("America/Los_Angeles")
    )
    expiry = adaptive_service._plan_date_end_utc(plan_date)
    # The fall-back date is 25 hours long in Los Angeles; the boundary is
    # midnight local time on Nov 2, represented as 08:00 UTC.
    assert expiry == datetime(2026, 11, 2, 8, 0, tzinfo=timezone.utc)

    lease = _lease(
        state="paused",
        expiry=NOW,
        recovery_expiry=expiry,
    )
    snapshot = _snapshot()
    db = AsyncMock()
    db.execute.side_effect = [_scalar(lease), _scalar(None)]
    monkeypatch.setattr(adaptive_service, "_lease_now", lambda: expiry)

    protected = await adaptive_service._has_snapshot_protection_lease(
        db, USER_ID, snapshot
    )

    assert protected is False
    assert lease.state == "expired"
    assert lease.lease_expires_at == NOW  # Running lease expiry is not repurposed.


@pytest.mark.asyncio
async def test_legacy_paused_lease_gets_plan_date_deadline_on_first_read(monkeypatch):
    monkeypatch.setattr(
        adaptive_service, "get_user_timezone", lambda: ZoneInfo("Asia/Kolkata")
    )
    lease = _lease(state="paused", recovery_expiry=None)
    db = AsyncMock()
    db.execute.return_value = _scalar(datetime(2026, 10, 18, tzinfo=timezone.utc))

    expired = await adaptive_service._expire_paused_lease_if_due(db, lease, NOW)

    assert expired is False
    assert lease.paused_recovery_expires_at == datetime(
        2026, 10, 18, 18, 30, tzinfo=timezone.utc
    )


@pytest.mark.asyncio
async def test_recover_after_paused_retention_expiry_returns_terminal_state():
    lease = _lease(
        state="paused",
        recovery_expiry=NOW - timedelta(microseconds=1),
    )
    snapshot = _snapshot()
    db = AsyncMock()
    db.execute.side_effect = [MagicMock(), _scalar(snapshot), _scalar(lease)]
    request = FocusSessionLifecycleRequest(
        action="recover",
        session_id=SESSION_ID,
        snapshot_id=SNAPSHOT_ID,
        generation=lease.generation,
    )

    response = await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)

    assert response.state == "expired"
    assert lease.state == "expired"
    db.flush.assert_awaited_once()


@pytest.mark.asyncio
async def test_start_creates_a_fenced_lease_and_retries_idempotently(monkeypatch):
    snapshot = _snapshot()
    db = AsyncMock()
    db.add = MagicMock()
    db.execute.side_effect = [
        MagicMock(),  # user lock
        _scalar(snapshot),
        _scalar(None),  # current user's lease
        _scalar(None),  # completed-session lookup
    ]
    request = FocusSessionLifecycleRequest(
        action="start",
        session_id=SESSION_ID,
        snapshot_id=SNAPSHOT_ID,
        generation="device-generation-0001",
    )

    response = await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)

    created = db.add.call_args.args[0]
    assert created.user_id == USER_ID
    assert created.plan_snapshot_id == SNAPSHOT_ID
    assert created.session_id == SESSION_ID
    assert created.generation == request.generation
    assert created.state == "running"
    assert created.lease_expires_at == NOW + timedelta(
        seconds=adaptive_service.FOCUS_SESSION_LEASE_SECONDS
    )
    assert response.state == "running"
    original_expiry = created.lease_expires_at

    db.execute.side_effect = [
        MagicMock(),  # user lock
        _scalar(snapshot),
        _scalar(created),
        _scalar(None),  # completed-session lookup
    ]
    monkeypatch.setattr(
        adaptive_service, "_lease_now", lambda: NOW + timedelta(seconds=20)
    )
    repeated = await adaptive_service.run_focus_session_lifecycle(
        db, USER_ID, request
    )
    assert repeated.generation == request.generation
    assert repeated.state == "running"
    assert repeated.lease_expires_at == original_expiry
    assert db.add.call_count == 1

    created.lease_expires_at = NOW - timedelta(seconds=1)
    db.execute.side_effect = [
        MagicMock(),  # user lock
        _scalar(snapshot),
        _scalar(created),
        _scalar(None),  # completed-session lookup
    ]
    with pytest.raises(adaptive_service.FocusSessionConflict, match="no longer current"):
        await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)

def _start_request():
    return FocusSessionLifecycleRequest(
        action="start",
        session_id=SESSION_ID,
        snapshot_id=SNAPSHOT_ID,
        generation="new-device-generation-0001",
    )


@pytest.mark.asyncio
async def test_start_recovers_unexpired_lease_for_invalidated_snapshot():
    old_snapshot_id = uuid.uuid4()
    old_session_id = f"{uuid.uuid4()}:s1"
    lease = _lease(snapshot_id=old_snapshot_id, session_id=old_session_id)
    snapshot = _snapshot()
    db = AsyncMock()
    db.add = MagicMock()
    db.execute.side_effect = [
        MagicMock(),  # user-row lock
        _scalar(snapshot),  # requested active snapshot
        _scalar(lease),  # locked lease row
        _scalar(None),  # incoming session completion lookup
        _scalar(snapshot),  # latest active snapshot is the new snapshot
    ]

    response = await adaptive_service.run_focus_session_lifecycle(
        db, USER_ID, _start_request()
    )

    assert response.state == "running"
    assert lease.state == "running"
    assert lease.plan_snapshot_id == SNAPSHOT_ID
    assert lease.session_id == SESSION_ID
    assert lease.generation == "new-device-generation-0001"
    assert lease.lease_expires_at == NOW + timedelta(
        seconds=adaptive_service.FOCUS_SESSION_LEASE_SECONDS
    )
    assert db.flush.await_count == 2


@pytest.mark.asyncio
async def test_start_still_conflicts_with_valid_unexpired_lease():
    old_session_id = f"{uuid.uuid4()}:s1"
    snapshot = _snapshot()
    snapshot.sessions = [
        {"session_id": SESSION_ID},
        {"session_id": old_session_id},
    ]
    lease = _lease(snapshot_id=SNAPSHOT_ID, session_id=old_session_id)
    db = AsyncMock()
    db.execute.side_effect = [
        MagicMock(),
        _scalar(snapshot),
        _scalar(lease),
        _scalar(None),  # incoming session is not completed
        _scalar(snapshot),  # lease refers to today's latest active snapshot
        _scalar(None),  # old session has not completed
    ]

    with pytest.raises(
        adaptive_service.FocusSessionConflict,
        match="Another Focus session is active",
    ):
        await adaptive_service.run_focus_session_lifecycle(
            db, USER_ID, _start_request()
        )

    assert lease.state == "running"


@pytest.mark.asyncio
async def test_new_start_cannot_replace_recoverable_paused_lease_without_intent():
    lease = _lease(state="paused")
    snapshot = _snapshot()
    db = AsyncMock()
    db.execute.side_effect = [MagicMock(), _scalar(snapshot), _scalar(lease), _scalar(None)]
    request = FocusSessionLifecycleRequest(
        action="start",
        session_id=SESSION_ID,
        snapshot_id=SNAPSHOT_ID,
        generation="replacement-generation-0001",
    )

    with pytest.raises(
        adaptive_service.FocusSessionConflict,
        match="explicitly confirm replacement",
    ):
        await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)

    assert lease.state == "paused"
    db.flush.assert_not_awaited()


@pytest.mark.asyncio
async def test_explicit_new_start_retires_paused_lease_before_replacing_row():
    lease = _lease(state="paused")
    snapshot = _snapshot()
    observed_retirement = []
    db = AsyncMock()
    db.execute.side_effect = [MagicMock(), _scalar(snapshot), _scalar(lease), _scalar(None)]

    async def record_flush():
        observed_retirement.append((lease.state, lease.generation))

    db.flush.side_effect = record_flush
    request = FocusSessionLifecycleRequest(
        action="start",
        session_id=SESSION_ID,
        snapshot_id=SNAPSHOT_ID,
        generation="replacement-generation-0002",
        replace_paused_session=True,
    )

    response = await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)

    assert observed_retirement[0] == ("cancelled", "generation-0000001")
    assert response.state == "running"
    assert lease.state == "running"
    assert lease.generation == "replacement-generation-0002"
    assert lease.paused_recovery_expires_at is None


@pytest.mark.asyncio
async def test_expired_paused_lease_can_be_replaced_without_recovering_it():
    lease = _lease(
        state="paused",
        recovery_expiry=NOW - timedelta(seconds=1),
    )
    snapshot = _snapshot()
    db = AsyncMock()
    db.execute.side_effect = [MagicMock(), _scalar(snapshot), _scalar(lease), _scalar(None)]
    request = FocusSessionLifecycleRequest(
        action="start",
        session_id=SESSION_ID,
        snapshot_id=SNAPSHOT_ID,
        generation="replacement-generation-0003",
    )

    response = await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)

    assert response.state == "running"
    assert lease.state == "running"
    assert lease.generation == "replacement-generation-0003"


@pytest.mark.asyncio
@pytest.mark.parametrize("stale_reason", ["missing_session", "completed_session"])
async def test_start_recovers_lease_when_session_is_missing_or_completed(
    stale_reason,
):
    old_session_id = f"{uuid.uuid4()}:s1"
    snapshot = _snapshot()
    lease = _lease(snapshot_id=SNAPSHOT_ID, session_id=old_session_id)
    if stale_reason == "missing_session":
        snapshot.sessions = [{"session_id": SESSION_ID}]
    else:
        snapshot.sessions = [
            {"session_id": SESSION_ID},
            {"session_id": old_session_id},
        ]
    execute_results = [
        MagicMock(),
        _scalar(snapshot),
        _scalar(lease),
        _scalar(None),  # incoming session is not completed
        _scalar(snapshot),  # same current snapshot as the incoming request
    ]
    if stale_reason == "completed_session":
        execute_results.append(_scalar(uuid.uuid4()))
    db = AsyncMock()
    db.execute.side_effect = execute_results

    response = await adaptive_service.run_focus_session_lifecycle(
        db, USER_ID, _start_request()
    )

    assert response.state == "running"
    assert lease.plan_snapshot_id == SNAPSHOT_ID
    assert lease.session_id == SESSION_ID


@pytest.mark.asyncio
async def test_start_replaces_expired_mismatched_lease_without_stale_lookup():
    lease = _lease(
        snapshot_id=uuid.uuid4(), expiry=NOW - timedelta(seconds=1)
    )
    db = AsyncMock()
    db.execute.side_effect = [
        MagicMock(),
        _scalar(_snapshot()),
        _scalar(lease),
        _scalar(None),  # incoming session is not completed
    ]

    response = await adaptive_service.run_focus_session_lifecycle(
        db, USER_ID, _start_request()
    )

    assert response.state == "running"
    assert lease.plan_snapshot_id == SNAPSHOT_ID
    assert lease.lease_expires_at == NOW + timedelta(
        seconds=adaptive_service.FOCUS_SESSION_LEASE_SECONDS
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "action, initial_state, expected_state, expected_expiry",
    [
        ("pause", "running", "paused", NOW),
        ("resume", "paused", "running", NOW + timedelta(seconds=90)),
        ("cancel", "running", "cancelled", NOW),
    ],
)
async def test_pause_resume_and_cancel_are_idempotent_state_transitions(
    action, initial_state, expected_state, expected_expiry
):
    lease = _lease(state=initial_state)
    snapshot = _snapshot()
    db = AsyncMock()
    sequence = [MagicMock(), _scalar(lease)] if action == "cancel" else [
        MagicMock(), _scalar(snapshot), _scalar(lease)
    ]
    if action == "resume":
        sequence.append(_scalar(None))  # completed-session lookup
    db.execute.side_effect = sequence
    request = FocusSessionLifecycleRequest(
        action=action,
        session_id=SESSION_ID,
        snapshot_id=SNAPSHOT_ID,
        generation=lease.generation,
    )

    response = await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)
    assert response.state == expected_state
    assert lease.state == expected_state
    assert lease.lease_expires_at == expected_expiry

    if action in {"pause", "cancel"}:
        # Repeating the same operation is harmless.
        db.execute.side_effect = [MagicMock(), _scalar(lease)] if action == "cancel" else [
            MagicMock(), _scalar(snapshot), _scalar(lease)
        ]
        repeated = await adaptive_service.run_focus_session_lifecycle(
            db, USER_ID, request
        )
        assert repeated.state == expected_state


@pytest.mark.asyncio
async def test_expired_heartbeat_and_stale_generation_cannot_renew_lease():
    lease = _lease(generation="new-generation-0001")
    snapshot = _snapshot()
    db = AsyncMock()
    db.execute.side_effect = [MagicMock(), _scalar(snapshot), _scalar(lease)]
    request = FocusSessionLifecycleRequest(
        action="heartbeat",
        session_id=SESSION_ID,
        snapshot_id=SNAPSHOT_ID,
        generation="old-generation-0001",
    )

    with pytest.raises(adaptive_service.FocusSessionConflict, match="no longer current"):
        await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)

    lease.generation = request.generation
    lease.lease_expires_at = NOW - timedelta(seconds=1)
    db.execute.side_effect = [MagicMock(), _scalar(snapshot), _scalar(lease)]
    with pytest.raises(adaptive_service.FocusSessionConflict, match="expired"):
        await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)


@pytest.mark.asyncio
async def test_expired_running_lease_cannot_be_resumed_after_process_recovery():
    lease = _lease(expiry=NOW - timedelta(seconds=1))
    db = AsyncMock()
    db.execute.side_effect = [MagicMock(), _scalar(_snapshot()), _scalar(lease), _scalar(None)]
    request = FocusSessionLifecycleRequest(
        action="resume", session_id=SESSION_ID, snapshot_id=SNAPSHOT_ID,
        generation=lease.generation,
    )
    with pytest.raises(adaptive_service.FocusSessionConflict, match="expired"):
        await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)


@pytest.mark.asyncio
async def test_explicit_recovery_moves_expired_exact_lease_to_paused():
    lease = _lease(expiry=NOW - timedelta(minutes=10))
    db = AsyncMock()
    db.execute.side_effect = [
        MagicMock(), _scalar(_snapshot()), _scalar(lease), _scalar(None)
    ]
    request = FocusSessionLifecycleRequest(
        action="recover", session_id=SESSION_ID, snapshot_id=SNAPSHOT_ID,
        generation=lease.generation,
    )
    response = await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)
    assert response.state == "paused"
    assert lease.state == "paused"
    assert lease.lease_expires_at == NOW
    assert lease.generation == request.generation


@pytest.mark.asyncio
async def test_explicit_recovery_does_not_create_or_revive_a_different_lease():
    lease = _lease(
        generation="another-generation-0001",
        expiry=NOW - timedelta(minutes=10),
    )
    db = AsyncMock()
    db.execute.side_effect = [
        MagicMock(), _scalar(_snapshot()), _scalar(lease), _scalar(None)
    ]
    request = FocusSessionLifecycleRequest(
        action="recover", session_id=SESSION_ID, snapshot_id=SNAPSHOT_ID,
        generation="current-generation-0001",
    )
    with pytest.raises(adaptive_service.FocusSessionConflict, match="no longer current"):
        await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)
    assert lease.state == "running"
    assert db.add.call_count == 0


@pytest.mark.asyncio
async def test_explicit_recovery_reestablishes_only_the_same_plan_session_paused():
    db = AsyncMock()
    db.add = MagicMock()
    db.execute.side_effect = [
        MagicMock(), _scalar(_snapshot()), _scalar(None), _scalar(None)
    ]
    request = FocusSessionLifecycleRequest(
        action="recover", session_id=SESSION_ID, snapshot_id=SNAPSHOT_ID,
        generation="recovery-generation-0001",
    )
    response = await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)
    lease = db.add.call_args.args[0]
    assert response.state == "paused"
    assert lease.user_id == USER_ID
    assert lease.session_id == SESSION_ID
    assert lease.plan_snapshot_id == SNAPSHOT_ID
    assert lease.generation == request.generation
    assert lease.lease_expires_at == NOW


@pytest.mark.asyncio
async def test_explicit_recovery_never_revives_a_cancelled_lease():
    lease = _lease(state="cancelled", expiry=NOW)
    db = AsyncMock()
    db.execute.side_effect = [
        MagicMock(), _scalar(_snapshot()), _scalar(lease), _scalar(None)
    ]
    request = FocusSessionLifecycleRequest(
        action="recover", session_id=SESSION_ID, snapshot_id=SNAPSHOT_ID,
        generation=lease.generation,
    )
    with pytest.raises(adaptive_service.FocusSessionConflict, match="already ended"):
        await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)
    assert lease.state == "cancelled"


@pytest.mark.asyncio
async def test_recovery_recognizes_committed_completion_after_snapshot_rotation():
    lease = _lease(state="completed", expiry=NOW)
    db = AsyncMock()
    db.execute.side_effect = [
        MagicMock(), _scalar(None), _scalar(lease), _scalar(uuid.uuid4())
    ]
    request = FocusSessionLifecycleRequest(
        action="recover", session_id=SESSION_ID, snapshot_id=SNAPSHOT_ID,
        generation=lease.generation,
    )

    response = await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)

    assert response.state == "completed"
    assert response.session_id == SESSION_ID
    assert response.generation == lease.generation


@pytest.mark.asyncio
async def test_completed_session_resume_is_safe_for_idempotent_completion_retry():
    lease = _lease(state="completed", expiry=NOW)
    db = AsyncMock()
    db.execute.side_effect = [MagicMock(), _scalar(_snapshot()), _scalar(lease), _scalar(uuid.uuid4())]
    request = FocusSessionLifecycleRequest(
        action="resume", session_id=SESSION_ID, snapshot_id=SNAPSHOT_ID,
        generation=lease.generation,
    )
    response = await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)
    assert response.state == "completed"
    assert lease.state == "completed"


@pytest.mark.asyncio
async def test_obsolete_snapshot_cannot_start_focus_session():
    db = AsyncMock()
    db.execute.side_effect = [MagicMock(), _scalar(None)]
    request = FocusSessionLifecycleRequest(
        action="start",
        session_id=SESSION_ID,
        snapshot_id=uuid.uuid4(),
        generation="device-generation-0001",
    )

    with pytest.raises(ValueError, match="no longer active"):
        await adaptive_service.run_focus_session_lifecycle(db, USER_ID, request)
