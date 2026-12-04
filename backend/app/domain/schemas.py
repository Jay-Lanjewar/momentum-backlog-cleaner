import uuid
from datetime import date, datetime

from pydantic import BaseModel, Field, model_validator

from app.domain.models import ActivityType, ActivityVisibility


class UserResponse(BaseModel):
    id: uuid.UUID
    email: str
    name: str | None = None
    avatar_url: str | None = None
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class StudentProfileBase(BaseModel):
    name: str | None = Field(None, max_length=100)
    class_name: str | None = Field(None, max_length=50)
    board: str | None = Field(None, max_length=50)
    school_timings: dict | None = None
    coaching_timings: dict | None = None
    sleep_schedule: dict | None = None
    energy_peak: str | None = Field(None, max_length=10)
    preferred_study_window: dict | None = None
    daily_target_minutes: int | None = Field(None, ge=15, le=1440)


class StudentProfileCreate(StudentProfileBase):
    pass


class StudentProfileUpdate(BaseModel):
    name: str | None = Field(None, max_length=100)
    class_name: str | None = Field(None, max_length=50)
    board: str | None = Field(None, max_length=50)
    school_timings: dict | None = None
    coaching_timings: dict | None = None
    sleep_schedule: dict | None = None
    energy_peak: str | None = Field(None, max_length=10)
    preferred_study_window: dict | None = None
    daily_target_minutes: int | None = Field(None, ge=15, le=1440)


class StudentProfileResponse(StudentProfileBase):
    id: uuid.UUID
    user_id: uuid.UUID
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class WeeklyScheduleBase(BaseModel):
    schedule: dict


class WeeklyScheduleCreate(WeeklyScheduleBase):
    pass


class WeeklyScheduleUpdate(BaseModel):
    schedule: dict


class WeeklyScheduleResponse(WeeklyScheduleBase):
    id: uuid.UUID
    user_id: uuid.UUID
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class CourseBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    color: str = Field("#6366f1", pattern=r"^#[0-9a-fA-F]{6}$")


class CourseCreate(CourseBase):
    pass


class CourseUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=255)
    color: str | None = Field(None, pattern=r"^#[0-9a-fA-F]{6}$")


class CourseResponse(CourseBase):
    id: uuid.UUID
    user_id: uuid.UUID
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class BacklogItemBase(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    description: str | None = None
    priority: int = Field(3, ge=1, le=4)
    estimated_minutes: int | None = Field(None, ge=5, le=1440)
    due_date: datetime | None = None
    course_id: uuid.UUID


class BacklogItemCreate(BacklogItemBase):
    pass

    @model_validator(mode="after")
    def validate_due_date_not_past(self):
        if self.due_date and self.due_date.timestamp() < 0:
            raise ValueError("due_date cannot be before epoch")
        return self


class BacklogItemUpdate(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=255)
    description: str | None = None
    priority: int | None = Field(None, ge=1, le=4)
    estimated_minutes: int | None = Field(None, ge=5, le=1440)
    due_date: datetime | None = None
    course_id: uuid.UUID | None = None
    status: str | None = Field(None, pattern=r"^(pending|in_progress|completed|skipped)$")


class BacklogItemResponse(BacklogItemBase):
    id: uuid.UUID
    user_id: uuid.UUID
    status: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class GoalBase(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    description: str | None = None
    target_date: datetime | None = None
    category: str | None = Field(None, max_length=50)


class GoalCreate(GoalBase):
    pass


class GoalUpdate(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=255)
    description: str | None = None
    target_date: datetime | None = None
    category: str | None = Field(None, max_length=50)
    status: str | None = Field(None, pattern=r"^(active|achieved|abandoned)$")


class GoalResponse(GoalBase):
    id: uuid.UUID
    user_id: uuid.UUID
    status: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class TimeBlock(BaseModel):
    start: str
    end: str
    total_minutes: int
    energy_rating: str = "medium"


class PrioritizedBacklogItem(BaseModel):
    id: uuid.UUID
    title: str
    description: str | None = None
    course_id: uuid.UUID
    course_name: str
    course_color: str
    priority: int
    score: int
    estimated_minutes: int | None
    due_date: datetime | None
    overdue: bool = False
    status: str


class BacklogHealth(BaseModel):
    total_items: int
    completed_items: int
    overdue_items: int
    pending_items: int
    clear_rate_7d: float
    health_score: str
    estimated_completion_date: datetime | None = None


class PlanningPreviewResponse(BaseModel):
    available_windows: list[TimeBlock]
    prioritized_backlog: list[PrioritizedBacklogItem]
    total_available_minutes: int
    total_required_minutes: int
    estimated_days_to_clear: float | None
    backlog_health: BacklogHealth


class PlanSession(BaseModel):
    backlog_item_id: uuid.UUID
    session_id: str = ""
    start_time: str
    end_time: str
    reason: str
    remaining_minutes: int = 0


class GeneratedPlan(BaseModel):
    sessions: list[PlanSession]
    daily_message: str
    overflow: list[uuid.UUID]


class PlanGenerateResponse(BaseModel):
    plan: GeneratedPlan
    source: str
    snapshot_id: uuid.UUID | None = None


class SessionCompletionRequest(BaseModel):
    session_id: str = Field(..., min_length=3)
    actual_minutes: int = Field(..., ge=1)
    focus_generation: str | None = Field(None, min_length=16, max_length=80)


class FocusSessionLifecycleRequest(BaseModel):
    action: str = Field(..., pattern=r"^(start|pause|resume|heartbeat|cancel|recover)$")
    session_id: str = Field(..., min_length=3, max_length=255)
    snapshot_id: uuid.UUID
    generation: str = Field(..., min_length=16, max_length=80)
    replace_paused_session: bool = False


class FocusSessionLifecycleResponse(BaseModel):
    session_id: str
    snapshot_id: uuid.UUID
    generation: str
    state: str
    lease_expires_at: datetime


class StudyBuddyMessage(BaseModel):
    role: str = Field(..., pattern=r"^(user|assistant)$")
    content: str = Field(..., min_length=1, max_length=2000)


class StudyBuddyChatRequest(BaseModel):
    session_id: str = Field(..., min_length=3, max_length=255)
    question: str = Field(..., min_length=1, max_length=2000)
    history: list[StudyBuddyMessage] = Field(default_factory=list, max_length=12)


class StudyBuddyChatResponse(BaseModel):
    answer: str = Field(..., min_length=1, max_length=4000)


class PlanChange(BaseModel):
    session_id: str
    backlog_item_id: str
    title: str
    change_type: str
    previous_start: str | None = None
    previous_end: str | None = None
    new_start: str | None = None
    new_end: str | None = None
    reason: str


class AdaptivePlanResponse(BaseModel):
    plan: GeneratedPlan
    changes: list[PlanChange]
    snapshot_id: uuid.UUID
    previous_sessions: list[PlanSession] = Field(default_factory=list)


class StudyStreakResponse(BaseModel):
    current_streak: int
    longest_streak: int
    total_study_days: int
    last_completed_date: datetime | None = None
    recovery_tokens_current: int = 0
    recovery_tokens_earned: int = 0
    recovery_tokens_used: int = 0
    streak_protected_today: bool = False

    model_config = {"from_attributes": True}


class SubjectStreakResponse(BaseModel):
    id: uuid.UUID
    course_id: uuid.UUID
    course_name: str
    course_color: str
    current_streak: int
    longest_streak: int
    last_completion_date: datetime | None = None

    model_config = {"from_attributes": True}


class StreakUpdatePayload(BaseModel):
    completed_subject_ids: list[uuid.UUID]


class StreakAllResponse(BaseModel):
    momentum: StudyStreakResponse
    subjects: list[SubjectStreakResponse]


class BalanceScoreResponse(BaseModel):
    score: int
    message: str | None = None
    neglected_subjects: list[str] = []


class PaginatedResponse(BaseModel):
    items: list
    total: int
    page: int
    per_page: int


# ─── Auth Schemas ───

class AuthLoginRequest(BaseModel):
    email: str
    password: str


class AuthSignupRequest(BaseModel):
    email: str
    password: str
    name: str | None = None
    # Deep link the verification email should return to (e.g. momentum://confirm).
    email_redirect_to: str | None = None


class AuthResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    user: UserResponse


class ForgotPasswordRequest(BaseModel):
    email: str


class ResendVerificationRequest(BaseModel):
    email: str


class AuthMeResponse(BaseModel):
    id: uuid.UUID
    email: str
    name: str | None = None
    avatar_url: str | None = None
    created_at: datetime
    updated_at: datetime
    profile: StudentProfileResponse | None = None
    streak: StudyStreakResponse | None = None

    model_config = {"from_attributes": True}


# ─── Onboarding Schemas ───

class OnboardingCourseItem(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    color: str = Field("#6366f1", pattern=r"^#[0-9a-fA-F]{6}$")


class OnboardingBacklogItem(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    course_index: int = Field(0, ge=0)
    priority: int = Field(3, ge=1, le=4)
    estimated_minutes: int | None = Field(None, ge=5, le=1440)
    due_date: datetime | None = None
    description: str | None = None


class OnboardingGoalItem(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    target_date: datetime | None = None
    category: str | None = Field(None, max_length=50)


class OnboardingRequest(BaseModel):
    courses: list[OnboardingCourseItem] = Field(default_factory=list)
    backlog: list[OnboardingBacklogItem] = Field(default_factory=list)
    goals: list[OnboardingGoalItem] = Field(default_factory=list)
    profile: StudentProfileUpdate | None = None
    schedule: WeeklyScheduleUpdate | None = None


class OnboardingResponse(BaseModel):
    courses_created: int
    backlog_items_created: int
    goals_created: int
    profile_saved: bool
    schedule_saved: bool


# ─── Dashboard Schemas ───

class InsightResponse(BaseModel):
    title: str
    message: str
    priority: int


class DashboardResponse(BaseModel):
    profile: StudentProfileResponse | None
    streaks: StreakAllResponse
    balance: BalanceScoreResponse
    insight: InsightResponse
    planning: PlanningPreviewResponse
    plan: PlanGenerateResponse
    today_completed_minutes: int = 0


# ─── Analytics Schemas ───

class TodayMetrics(BaseModel):
    study_minutes: int = 0
    sessions_completed: int = 0
    estimated_minutes: int = 0


class DayBreakdown(BaseModel):
    date: str
    study_minutes: int = 0
    sessions_completed: int = 0


class WeekMetrics(BaseModel):
    daily: list[DayBreakdown] = Field(default_factory=list)
    total_study_minutes: int = 0
    total_sessions: int = 0
    total_estimated_minutes: int = 0


class SubjectMetrics(BaseModel):
    course_id: str
    course_name: str
    course_color: str
    study_minutes: int = 0
    sessions_completed: int = 0
    estimated_minutes: int = 0


class StreakMilestone(BaseModel):
    days: int
    achieved: bool


class StreakProgress(BaseModel):
    current: int = 0
    best: int = 0
    total_study_days: int = 0
    milestones: list[StreakMilestone] = Field(default_factory=list)


class AnalyticsProgressResponse(BaseModel):
    today: TodayMetrics = Field(default_factory=TodayMetrics)
    week: WeekMetrics = Field(default_factory=WeekMetrics)
    subjects: list[SubjectMetrics] = Field(default_factory=list)
    streaks: StreakProgress = Field(default_factory=StreakProgress)


# ─── Friend Schemas ───

class FriendRequestCreate(BaseModel):
    receiver_id: uuid.UUID


class FriendUserResponse(BaseModel):
    id: uuid.UUID
    name: str | None = None
    avatar_url: str | None = None
    created_at: datetime

    model_config = {"from_attributes": True}


class FriendRequestResponse(BaseModel):
    id: uuid.UUID
    sender_id: uuid.UUID
    receiver_id: uuid.UUID
    status: str
    created_at: datetime
    sender: FriendUserResponse
    receiver: FriendUserResponse

    model_config = {"from_attributes": True}


class FriendshipResponse(BaseModel):
    friend: FriendUserResponse
    since: datetime


class FriendRequestsResponse(BaseModel):
    received: list[FriendRequestResponse]
    sent: list[FriendRequestResponse]


# ─── Activity Schemas ───

class ActivityResponse(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    type: ActivityType
    extra: dict | None = None
    visibility: ActivityVisibility = ActivityVisibility.FRIENDS
    occurred_at: datetime
    created_at: datetime

    model_config = {"from_attributes": True}


class ActivityWithUser(ActivityResponse):
    user: FriendUserResponse


class ActivityFeedItem(BaseModel):
    activity: ActivityWithUser
    friend: FriendUserResponse


# ─── User Search Schemas ───

class UserSearchResult(BaseModel):
    id: uuid.UUID
    display_name: str | None = None
    avatar_url: str | None = None

    model_config = {"from_attributes": True}
