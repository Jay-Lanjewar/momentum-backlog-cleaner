/**
 * Focus completion / exit reliability (C1 + C2).
 *
 * 1. Leave copy says progress is NOT saved
 * 2. Leaving does not call completeSession()
 * 3. Successful Finish calls completeSession() exactly once
 * 4. Failed completion shows error/retry state
 * 5. Retry calls completeSession() again
 * 6. Back/Leave from completion error is possible
 * 7. Successful completion still shows adaptive result
 * 8. Double-tap/duplicate completion remains guarded
 * 9. Existing Focus pause/resume behavior remains unchanged
 */

import React from "react";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react-native";
import { Alert, Animated, AppState, BackHandler, Text, TouchableOpacity, View, type AppStateStatus } from "react-native";
import * as focusPersistence from "@/focus/focusSessionPersistence";
import { requestFocusExitNavigation } from "@/focus/focusExitNavigationGuard";
import { useAuthStore } from "@/store/useAuthStore";

const mockReact = React;
const mockNativeComponents = { Text, TouchableOpacity, View };

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockBack = jest.fn();
const mockDispatch = jest.fn();
const mockNavigationListeners: Record<string, (event: any) => void> = {};
const mockParentListeners: Record<string, (event: any) => void> = {};
const mockRootRoutes = [
  { key: "today-key", name: "(today)" }, { key: "work-key", name: "(work)" },
  { key: "plan-key", name: "(plan)" }, { key: "progress-key", name: "(progress)" },
  { key: "me-key", name: "(me)" },
];
const mockParentNavigation = {
  addListener: jest.fn((name: string, listener: (event: any) => void) => {
    mockParentListeners[name] = listener;
    return jest.fn();
  }),
  getState: () => ({ routes: mockRootRoutes }),
  navigate: jest.fn(),
};
const mockNavigation = {
  addListener: jest.fn((name: string, listener: (event: any) => void) => {
    mockNavigationListeners[name] = listener;
    return jest.fn();
  }),
  getParent: () => mockParentNavigation,
  isFocused: jest.fn(() => true),
  dispatch: mockDispatch,
  popToTop: jest.fn(),
};
let mockFocusedElapsedMs = 60_000;
let mockSetFocusedElapsedMs: (value: number) => void = () => {};
const mockPauseForChallenge = jest.fn();

jest.mock("expo-router", () => ({
  useFocusEffect: jest.fn(),
  useLocalSearchParams: jest.fn(),
  useNavigation: () => mockNavigation,
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
    back: mockBack,
  }),
}));

jest.mock("@/components/focus/FocusShieldChallenge", () => ({
  FocusShieldChallenge: ({ onCorrect, onClose, onLeaveIncomplete, onEmergencyExit }: any) => {
    return mockReact.createElement(mockNativeComponents.View, null,
      mockReact.createElement(mockNativeComponents.TouchableOpacity, { onPress: onCorrect }, mockReact.createElement(mockNativeComponents.Text, null, "Test challenge correct")),
      mockReact.createElement(mockNativeComponents.TouchableOpacity, { onPress: onClose }, mockReact.createElement(mockNativeComponents.Text, null, "Test return to Focus")),
      mockReact.createElement(mockNativeComponents.TouchableOpacity, { onPress: onLeaveIncomplete }, mockReact.createElement(mockNativeComponents.Text, null, "Test leave incomplete")),
      mockReact.createElement(mockNativeComponents.TouchableOpacity, { onPress: onEmergencyExit }, mockReact.createElement(mockNativeComponents.Text, null, "Test emergency exit")),
    );
  },
}));

jest.mock("expo-keep-awake", () => ({
  useKeepAwake: jest.fn(),
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children, ...props }: any) =>
    require("react").createElement("SafeAreaView", props, children),
}));

jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  return {
    __esModule: true,
    default: View,
    Circle: View,
  };
});

jest.mock("expo-haptics", () => ({
  notificationAsync: jest.fn(),
  selectionAsync: jest.fn(),
  NotificationFeedbackType: {
    Success: "success",
    Error: "error",
    Warning: "warning",
  },
}));

// Controllable focus lock with real state updates so UI re-renders
jest.mock("@/hooks/useFocusLock", () => {
  const ReactModule = require("react");
  return {
    useFocusLock: (totalDurationMs: number, enabled = true, recovery?: { record: focusPersistence.DurableFocusSession | null }) => {
      const [phase, setPhase] = ReactModule.useState(enabled
        ? recovery?.record?.state === "completion_pending" ? "completion_pending" : recovery?.record ? "recovery_pending" : "focusing"
        : "entering");
      ReactModule.useEffect(() => {
        setPhase(enabled
          ? recovery?.record?.state === "completion_pending" ? "completion_pending" : recovery?.record ? "recovery_pending" : "focusing"
          : "entering");
      }, [enabled, recovery?.record]);
      const [focusedElapsedMs, setFocusedElapsedMs] = ReactModule.useState(
        mockFocusedElapsedMs,
      );
      mockSetFocusedElapsedMs = setFocusedElapsedMs;
      const remainingMs = Math.max(0, totalDurationMs - focusedElapsedMs);
      return {
        phase,
        focusedElapsedMs,
        remainingMs,
        pause: ReactModule.useCallback(() => setPhase("paused_by_user"), []),
        pauseForChallenge: ReactModule.useCallback(() => { mockPauseForChallenge(); setPhase("paused_by_user"); }, []),
        resume: ReactModule.useCallback(() => setPhase("focusing"), []),
        markCompletionPending: ReactModule.useCallback(() => setPhase("completion_pending"), []),
        complete: ReactModule.useCallback(() => setPhase("complete"), []),
        reset: ReactModule.useCallback(() => setPhase("entering"), []),
        recovered: false,
        persistenceError: false,
        completionMinutes: undefined,
      };
    },
  };
});

const mockMutate = jest.fn();
const mockFocusLifecycleMutateAsync = jest.fn();
let mockSetIsPending: (v: boolean) => void = () => {};

class FocusTestStorage implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}
const focusTestStorage = new FocusTestStorage();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: focusTestStorage });

jest.mock("@/services/hooks", () => {
  const ReactModule = require("react");
  return {
    useStudyBuddyChat: () => ({ mutateAsync: jest.fn().mockResolvedValue({ answer: "" }), isPending: false }),
    useCompleteSession: () => {
      const [isPending, setPending] = ReactModule.useState(false);
      mockSetIsPending = setPending;
      return { mutate: mockMutate, isPending };
    },
    useFocusSessionLifecycle: () => ({
      mutateAsync: mockFocusLifecycleMutateAsync,
    }),
    useDashboard: () => ({
      data: null,
      isLoading: false,
      refetch: jest.fn(),
    }),
  };
});

jest.mock("@/services/notifications", () => ({
  cancelSessionNotifications: jest.fn(),
  showPlanChangedNotification: jest.fn(),
}));

jest.mock("@/lib/coaching", () => ({
  formatHourMinute: (time: string) => (time ? time : "--:--"),
  formatTimeRange: (s: string, e: string) => `${s}-${e}`,
  formatMinutes: (m: number) => `${m} min`,
  focusCoachMessage: () => "Keep going!",
  topicFromSession: (s: any) => s.reason?.replace(/^Work on\s+/, "") ?? "",
  nextSessionAfter: () => null,
  parseTimeToMinutes: (t: string) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  },
}));

jest.mock("@/components/adaptive/AdaptiveTimelineBar", () => ({
  AdaptiveTimelineBar: () => null,
  computeTimelineBounds: () => ({ minStart: 0, span: 100 }),
}));

jest.mock("@/components/adaptive/AdaptiveSessionLegend", () => ({
  AdaptiveSessionLegend: () => null,
}));

jest.mock("@/components/adaptive/AdaptiveChangeGroup", () => ({
  AdaptiveChangeGroup: () => null,
}));

const FocusModeScreen = require("@/app/(app)/(today)/focus").default;
const { useLocalSearchParams } = require("expo-router");
const clearFocusSessionSpy = jest.spyOn(focusPersistence, "clearFocusSession");

// Install persistent spies once — never mockRestore (avoids cross-test pollution)
const alertSpy = jest
  .spyOn(Alert, "alert")
  .mockImplementation(() => undefined);

let backHandler: (() => boolean | null | undefined) | null = null;
let appStateListener: ((state: AppStateStatus) => void) | null = null;

const appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation(((event, callback) => {
  if (event === "change") appStateListener = callback;
  return { remove: jest.fn() };
}) as typeof AppState.addEventListener);

const backSpy = jest
  .spyOn(BackHandler, "addEventListener")
  .mockImplementation(((event: string, handler: any) => {
    if (event === "hardwareBackPress") {
      backHandler = handler;
    }
    return { remove: jest.fn() };
  }) as any);

jest.spyOn(Animated, "timing").mockReturnValue(({
  start: (cb?: (r: { finished: boolean }) => void) => cb?.({ finished: true }),
  stop: jest.fn(),
  reset: jest.fn(),
} as any));

const directParams = {
  sessionId: "sess-1",
  backlogItemId: "bl-1",
  startTime: "16:00",
  endTime: "17:00",
  reason: "Work on Motion",
  remainingMinutes: "60",
  sessions: "[]",
  snapshotId: "snap-1",
  dailyMessage: "Keep it up!",
  userName: "Alex",
};

const adaptiveSuccess = {
  plan: {
    sessions: [
      {
        session_id: "sess-2",
        backlog_item_id: "bl-2",
        start_time: "18:00",
        end_time: "19:00",
        reason: "Work on Circles",
        remaining_minutes: 60,
      },
    ],
    daily_message: "Nice pace.",
    overflow: [],
  },
  changes: [],
  snapshot_id: "snap-2",
  previous_sessions: [],
};

type CompleteCallbacks = {
  onSuccess?: (data: unknown) => void;
  onError?: (err: { message: string }) => void;
};

let completeCallbacks: CompleteCallbacks = {};

function getAlertCall(title: string) {
  return alertSpy.mock.calls.find((call) => call[0] === title);
}

async function pressFinishEarlyAndConfirm() {
  await fireEvent.press(screen.getByText("Finish Early"));
  await fireEvent.press(screen.getByText("Test challenge correct"));
  const call = getAlertCall("Finish Early?");
  expect(call).toBeTruthy();
  await act(async () => {
    (call as any[])[2][1].onPress();
  });
}

async function renderFocus() {
  useLocalSearchParams.mockReturnValue(directParams);
  return render(<FocusModeScreen />);
}

async function triggerBackHandler() {
  expect(backHandler).toBeTruthy();
  await act(async () => {
    backHandler!();
  });
}

beforeEach(() => {
  focusTestStorage.clear();
  useAuthStore.setState({
    isAuthenticated: true,
    isLoading: false,
    user: { id: "focus-test-user" } as any,
  });
  mockFocusedElapsedMs = 60_000;
  mockPauseForChallenge.mockClear();
  mockSetFocusedElapsedMs = () => {};
  alertSpy.mockClear();
  backSpy.mockClear();
  mockReplace.mockClear();
  mockPush.mockClear();
  mockBack.mockClear();
  clearFocusSessionSpy.mockClear();
  mockDispatch.mockClear();
  mockNavigation.popToTop.mockClear();
  mockParentNavigation.navigate.mockClear();
  mockNavigation.isFocused.mockReturnValue(true);
  Object.keys(mockNavigationListeners).forEach((key) => delete mockNavigationListeners[key]);
  Object.keys(mockParentListeners).forEach((key) => delete mockParentListeners[key]);
  mockMutate.mockClear();
  mockFocusLifecycleMutateAsync.mockReset().mockImplementation(async ({ action }: { action: string }) => ({
    state: action === "recover" ? "paused" : action === "cancel" ? "cancelled" : "running",
  }));
  mockSetIsPending = () => {};
  completeCallbacks = {};
  backHandler = null;
  appStateListener = null;

  appStateSpy.mockImplementation(((event, callback) => {
    if (event === "change") appStateListener = callback;
    return { remove: jest.fn() };
  }) as typeof AppState.addEventListener);

  backSpy.mockImplementation(((event: string, handler: any) => {
    if (event === "hardwareBackPress") {
      backHandler = handler;
    }
    return { remove: jest.fn() };
  }) as any);

  mockMutate.mockImplementation(
    (_payload: unknown, callbacks?: CompleteCallbacks) => {
      completeCallbacks = callbacks ?? {};
      mockSetIsPending(true);
    },
  );
});

describe("C1 - Leave is truthful", () => {
  it("blocks backend start until an unfinished checkpoint decision is made", async () => {
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "sess-1", snapshotId: "snap-1",
      generation: "generation-focus-test-0001", totalDurationMs: 3_600_000, accumulatedMs: 90_000,
      state: "paused", updatedAt: "2026-11-27T00:00:00.000Z",
    });
    await renderFocus();
    expect(screen.getByText("An unfinished Focus session was found")).toBeTruthy();
    expect(screen.getByText("Review and recover this session")).toBeTruthy();
    expect(mockFocusLifecycleMutateAsync).not.toHaveBeenCalled();
  });

  it("requires an explicit recovery choice for an exact matching checkpoint", async () => {
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "sess-1", snapshotId: "snap-1",
      generation: "generation-focus-test-0002", totalDurationMs: 3_600_000, accumulatedMs: 90_000,
      state: "paused", updatedAt: "2026-11-27T00:00:00.000Z",
    });
    await renderFocus();
    await fireEvent.press(screen.getByText("Review and recover this session"));
    expect(await screen.findByText("Recover and resume")).toBeTruthy();
    expect(mockFocusLifecycleMutateAsync).not.toHaveBeenCalled();
  });

  it("never offers recovery for a checkpoint from a different plan snapshot", async () => {
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "sess-1", snapshotId: "old-snapshot",
      generation: "generation-focus-test-0003", totalDurationMs: 3_600_000, accumulatedMs: 90_000,
      state: "paused", updatedAt: "2026-11-27T00:00:00.000Z",
    });
    await renderFocus();
    expect(screen.getByText(/another session or plan snapshot/)).toBeTruthy();
    expect(screen.queryByText("Review and recover this session")).toBeNull();
    expect(screen.getByText("Start a separate new session")).toBeTruthy();
    expect(mockFocusLifecycleMutateAsync).not.toHaveBeenCalled();
  });

  it("shows the read-only identity comparison panel for an unfinished checkpoint in development", async () => {
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "old-session", snapshotId: "old-snapshot",
      generation: "generation-focus-diagnostics-0001", totalDurationMs: 2_700_000, accumulatedMs: 64_723,
      state: "paused", updatedAt: "2026-11-27T00:00:00.000Z",
    });
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "another-session", snapshotId: "another-snapshot",
      generation: "generation-focus-diagnostics-0002", totalDurationMs: 1_800_000, accumulatedMs: 20_000,
      state: "running", updatedAt: "2026-11-27T00:01:00.000Z",
    });

    await renderFocus();

    expect(screen.getAllByTestId("focus-recovery-identity-diagnostics")).toHaveLength(2);
    expect(screen.getAllByTestId("focus-recovery-identity-diagnostics-toggle")).toHaveLength(2);
    expect(screen.queryByTestId("focus-recovery-identity-diagnostics-details")).toBeNull();
    await fireEvent.press(screen.getAllByTestId("focus-recovery-identity-diagnostics-toggle")[0]);
    expect(screen.getAllByTestId("focus-recovery-identity-diagnostics-details")).toHaveLength(2);
    expect(screen.getAllByText("sessionId matches: false")).toHaveLength(2);
    expect(screen.getAllByText("snapshotId matches: false")).toHaveLength(2);
    expect(screen.getAllByText("duration matches: false")).toHaveLength(2);
    expect(screen.getAllByText("overall recovery eligibility: blocked by local identity mismatch")).toHaveLength(2);
    expect(screen.getAllByText("storage key version: v2")).toHaveLength(2);
    expect(screen.getAllByText("multiple unfinished checkpoints: true")).toHaveLength(2);
    expect(screen.getAllByText("exact blocked reason: Blocked because sessionId differs, snapshotId differs, duration differs.")).toHaveLength(2);
    expect(screen.getByText("Start a separate new session")).toBeTruthy();
    expect(screen.getByText("Return to Today")).toBeTruthy();
    await fireEvent.press(screen.getAllByTestId("focus-recovery-identity-diagnostics-toggle")[0]);
    expect(screen.queryByTestId("focus-recovery-identity-diagnostics-details")).toBeNull();
  });

  it("renders recovery actions before the collapsed diagnostics panel", async () => {
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "sess-1", snapshotId: "snap-1",
      generation: "generation-focus-layout-0001", totalDurationMs: 3_600_000, accumulatedMs: 90_000,
      state: "paused", updatedAt: "2026-11-27T00:00:00.000Z",
    });
    const view = await renderFocus();
    const rendered = JSON.stringify(view.toJSON());
    expect(rendered.indexOf("Review and recover this session")).toBeGreaterThanOrEqual(0);
    expect(rendered.indexOf("Review and recover this session")).toBeLessThan(rendered.indexOf("Developer recovery identity diagnostics"));
    expect(screen.queryByTestId("focus-recovery-identity-diagnostics-details")).toBeNull();
    const recoveryScroll = screen.getByTestId("focus-recovery-scroll");
    expect(recoveryScroll.props.nestedScrollEnabled).toBe(true);
    expect(recoveryScroll.props.contentContainerStyle).toEqual(expect.objectContaining({ flexGrow: 1, paddingBottom: 40 }));
  });

  it("does not render the recovery diagnostics panel when the production dev flag is false", async () => {
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "old-session", snapshotId: "old-snapshot",
      generation: "generation-focus-diagnostics-0003", totalDurationMs: 2_700_000, accumulatedMs: 64_723,
      state: "paused", updatedAt: "2026-11-27T00:00:00.000Z",
    });
    const previousDev = (globalThis as any).__DEV__;
    Object.defineProperty(globalThis, "__DEV__", { configurable: true, value: false });
    try {
      await renderFocus();
      expect(screen.queryByTestId("focus-recovery-identity-diagnostics")).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "__DEV__", { configurable: true, value: previousDev });
    }
  });

  it("cancels the backend session before removing the local checkpoint", async () => {
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "old-session", snapshotId: "old-snapshot",
      generation: "generation-focus-test-0004", totalDurationMs: 3_600_000, accumulatedMs: 90_000,
      state: "paused", updatedAt: "2026-11-27T00:00:00.000Z",
    });
    await renderFocus();
    await fireEvent.press(screen.getByText("Discard older local checkpoint…"));
    const discardDialog = alertSpy.mock.calls.find((call) => call[0] === "Discard older checkpoint?") as any[];
    expect(discardDialog).toBeTruthy();
    mockFocusLifecycleMutateAsync.mockImplementationOnce(async (request: any) => {
      expect(focusPersistence.inspectFocusSessions("focus-test-user").records).toHaveLength(1);
      expect(request).toEqual(expect.objectContaining({
        action: "cancel",
        session_id: "old-session",
        snapshot_id: "old-snapshot",
        generation: "generation-focus-test-0004",
      }));
      return { state: "cancelled" };
    });
    await act(async () => discardDialog[2][1].onPress());
    await waitFor(() => expect(focusPersistence.inspectFocusSessions("focus-test-user").records).toEqual([]));
    expect(screen.getByText("Start a new Focus session?")).toBeTruthy();
    expect(mockMutate).not.toHaveBeenCalled();
    expect(mockFocusLifecycleMutateAsync).toHaveBeenCalledTimes(1);
  });

  it("preserves a checkpoint and shows actionable error when backend cancellation fails", async () => {
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "old-session", snapshotId: "old-snapshot",
      generation: "generation-focus-test-cancel-failure", totalDurationMs: 3_600_000,
      accumulatedMs: 90_000, state: "paused", updatedAt: "2026-11-27T00:00:00.000Z",
    });
    mockFocusLifecycleMutateAsync.mockRejectedValueOnce(new Error("offline"));
    await renderFocus();
    await fireEvent.press(screen.getByText("Discard older local checkpoint…"));
    const discardDialog = alertSpy.mock.calls.find((call) => call[0] === "Discard older checkpoint?") as any[];

    await act(async () => discardDialog[2][1].onPress());

    expect(focusPersistence.inspectFocusSessions("focus-test-user").records).toHaveLength(1);
    expect(await screen.findByText(/Couldn't cancel this Focus session/)).toBeTruthy();
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("sends explicit intent before starting a separate generation over a paused checkpoint", async () => {
    focusPersistence.saveFocusSession({
      version: 1, userId: "focus-test-user", sessionId: "sess-1", snapshotId: "snap-1",
      generation: "generation-focus-test-replacement", totalDurationMs: 3_600_000,
      accumulatedMs: 90_000, state: "paused", updatedAt: "2026-11-27T00:00:00.000Z",
    });
    await renderFocus();

    await fireEvent.press(screen.getByText("Start a separate new session"));

    await waitFor(() => expect(mockFocusLifecycleMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "start",
        replace_paused_session: true,
      }),
    ));
  });

  it("leave text explains local focused-time recovery", async () => {
    await renderFocus();
    await triggerBackHandler();
    expect(screen.getByText("Test challenge correct")).toBeTruthy();
    expect(getAlertCall("Leave Focus?")).toBeFalsy();
  });

  it("a correct answer still requires explicit confirmation and leaving does not complete the session", async () => {
    await renderFocus();
    await triggerBackHandler();
    await fireEvent.press(screen.getByText("Test challenge correct"));

    const call = getAlertCall("Leave Focus?") as any[];
    const leaveButton = call[2].find((b: any) => b.text === "Leave");
    expect(leaveButton).toBeTruthy();

    await act(async () => {
      leaveButton.onPress();
    });

    expect(mockMutate).not.toHaveBeenCalled();
    expect(mockBack).toHaveBeenCalled();
  });

  it("cancelling the exit confirmation resumes the same paused session", async () => {
    await renderFocus();
    await triggerBackHandler();
    await fireEvent.press(screen.getByText("Test challenge correct"));
    const call = getAlertCall("Leave Focus?") as any[];
    await act(async () => call[2][0].onPress());
    await waitFor(() => expect(screen.getByText("Pause")).toBeTruthy());
    expect(mockFocusLifecycleMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ action: "resume", session_id: "sess-1" }));
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("dismissing the gate returns to the same Focus session", async () => {
    await renderFocus();
    await triggerBackHandler();
    await fireEvent.press(screen.getByText("Test return to Focus"));
    await waitFor(() => expect(screen.getByText("Pause")).toBeTruthy());
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockParentNavigation.navigate).not.toHaveBeenCalled();
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("Finish Early opens no completion confirmation until after the challenge is answered", async () => {
    await renderFocus();
    await fireEvent.press(screen.getByText("Finish Early"));
    expect(getAlertCall("Finish Early?")).toBeFalsy();
    expect(mockMutate).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Test challenge correct"));
    expect(getAlertCall("Finish Early?")).toBeTruthy();
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("keeps the timer paused during the challenge and excludes that interval from completion time", async () => {
    await renderFocus();
    await triggerBackHandler();
    expect(mockPauseForChallenge).toHaveBeenCalledTimes(1);
    expect(screen.getByText("59:00")).toBeTruthy();
    await fireEvent.press(screen.getByText("Test challenge correct"));
    const leaveCall = getAlertCall("Leave Focus?") as any[];
    await act(async () => leaveCall[2][0].onPress());
    await waitFor(() => expect(screen.getByText("Pause")).toBeTruthy());
    expect(screen.getByText("59:00")).toBeTruthy();
    await pressFinishEarlyAndConfirm();
    expect(mockMutate.mock.calls[0][0]).toMatchObject({ actual_minutes: 1 });
  });

  it("intercepts tab presses and only navigates after a question and confirmation", async () => {
    await renderFocus();
    const event = { target: "work-key", preventDefault: jest.fn() };
    await act(async () => mockParentListeners.tabPress(event));
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(mockParentNavigation.navigate).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Test challenge correct"));
    const call = getAlertCall("Leave Focus?") as any[];
    await act(async () => call[2].find((button: any) => button.text === "Leave").onPress());
    expect(mockParentNavigation.navigate).toHaveBeenCalledWith("(work)");
  });

  it("intercepts notification-driven programmatic navigation while Focus is active", async () => {
    await renderFocus();
    const proceed = jest.fn();
    let intercepted = false;
    await act(async () => { intercepted = requestFocusExitNavigation(proceed); });
    expect(intercepted).toBe(true);
    expect(screen.getByText("Test challenge correct")).toBeTruthy();
    expect(proceed).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Test challenge correct"));
    const call = getAlertCall("Leave Focus?") as any[];
    await act(async () => call[2].find((button: any) => button.text === "Leave").onPress());
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it("does not let an inactive, retained Focus route intercept other-tab navigation", async () => {
    await renderFocus();
    mockNavigation.isFocused.mockReturnValue(false);
    const proceed = jest.fn();
    expect(requestFocusExitNavigation(proceed)).toBe(false);
    expect(proceed).not.toHaveBeenCalled();
    expect(screen.queryByText("Test challenge correct")).toBeNull();
  });

  it("coalesces repeated Back presses into one challenge and one pause", async () => {
    await renderFocus();
    await triggerBackHandler();
    await triggerBackHandler();
    expect(screen.getAllByText("Test challenge correct")).toHaveLength(1);
    expect(mockPauseForChallenge).toHaveBeenCalledTimes(1);
    await act(async () => { await Promise.resolve(); });
    expect(mockFocusLifecycleMutateAsync.mock.calls.filter(([args]) => args.action === "pause")).toHaveLength(1);
  });

  it("keeps the pending challenge through Home/background and foreground without extra lifecycle requests", async () => {
    await renderFocus();
    await triggerBackHandler();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText("Test challenge correct")).toBeTruthy();
    expect(mockPauseForChallenge).toHaveBeenCalledTimes(1);

    const pauseCount = mockFocusLifecycleMutateAsync.mock.calls.filter(([args]) => args.action === "pause").length;
    expect(pauseCount).toBe(1);
    expect(mockFocusLifecycleMutateAsync.mock.calls.some(([args]) => args.action === "resume")).toBe(false);

    // Android Home/Recents is represented by the OS background/foreground lifecycle;
    // it does not invoke the in-app BackHandler or close the challenge modal.
    await act(async () => appStateListener?.("background"));
    expect(screen.getByText("Test challenge correct")).toBeTruthy();
    expect(getAlertCall("Leave Focus?")).toBeFalsy();

    await act(async () => appStateListener?.("active"));
    expect(screen.getByText("Test challenge correct")).toBeTruthy();
    expect(mockFocusLifecycleMutateAsync.mock.calls.filter(([args]) => args.action === "pause")).toHaveLength(pauseCount);
    expect(mockFocusLifecycleMutateAsync.mock.calls.some(([args]) => args.action === "resume")).toBe(false);
    expect(mockPauseForChallenge).toHaveBeenCalledTimes(1);
  });

  it("uses beforeRemove to gate route removals and replays only the authorized action", async () => {
    await renderFocus();
    const action = { type: "GO_BACK", source: "focus-route" };
    const event = { data: { action }, preventDefault: jest.fn() };
    await act(async () => mockNavigationListeners.beforeRemove(event));
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByText("Test challenge correct"));
    const call = getAlertCall("Leave Focus?") as any[];
    await act(async () => call[2].find((button: any) => button.text === "Leave").onPress());
    expect(mockDispatch).toHaveBeenCalledWith(action);
  });

  it("emergency exit preserves the session and does not fabricate completion", async () => {
    await renderFocus();
    await triggerBackHandler();
    await fireEvent.press(screen.getByText("Test emergency exit"));
    const call = getAlertCall("Emergency exit?") as any[];
    await act(async () => call[2][1].onPress());
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockFocusLifecycleMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ action: "pause", session_id: "sess-1" }));
    expect(mockMutate).not.toHaveBeenCalled();
    expect(clearFocusSessionSpy).not.toHaveBeenCalled();
  });

  it("leave without completing attempts backend pause, preserves the local session, and never completes", async () => {
    await renderFocus();
    await fireEvent.press(screen.getByText("Finish Early"));
    await fireEvent.press(screen.getByText("Test leave incomplete"));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(app)/(today)"));
    expect(mockPauseForChallenge).toHaveBeenCalledTimes(1);
    expect(mockFocusLifecycleMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ action: "pause", session_id: "sess-1" }));
    expect(mockMutate).not.toHaveBeenCalled();
    expect(clearFocusSessionSpy).not.toHaveBeenCalled();
  });

  it("navigates after a failed backend pause without completing or clearing recovery state", async () => {
    mockFocusLifecycleMutateAsync.mockImplementation(async ({ action }: { action: string }) => {
      if (action === "pause") throw new Error("offline");
      return { state: "running" };
    });
    await renderFocus();
    await fireEvent.press(screen.getByText("Finish Early"));
    await fireEvent.press(screen.getByText("Test leave incomplete"));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(app)/(today)"));
    expect(mockFocusLifecycleMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ action: "pause" }));
    expect(mockMutate).not.toHaveBeenCalled();
    expect(clearFocusSessionSpy).not.toHaveBeenCalled();
  });

  it("navigates after the bounded pause timeout when backend pause stalls", async () => {
    mockFocusLifecycleMutateAsync.mockImplementation(({ action }: { action: string }) =>
      action === "pause" ? new Promise(() => {}) : Promise.resolve({ state: "running" }),
    );
    await renderFocus();
    await fireEvent.press(screen.getByText("Finish Early"));
    await fireEvent.press(screen.getByText("Test leave incomplete"));
    expect(mockReplace).not.toHaveBeenCalled();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_250));
    });

    expect(mockReplace).toHaveBeenCalledWith("/(app)/(today)");
    expect(mockMutate).not.toHaveBeenCalled();
    expect(clearFocusSessionSpy).not.toHaveBeenCalled();
  });
});

describe("C2 - Completion failure is recoverable", () => {
  it.each([
    [3_600_000, 60, "exact planned minute"],
    [3_602_500, 60, "delayed timer tick"],
  ])("auto-completion reports a valid duration for %s (%s)", async (elapsed, expected) => {
    mockFocusedElapsedMs = elapsed as number;
    await renderFocus();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({ actual_minutes: expected }),
      expect.any(Object),
    );
  });

  it("successful Finish calls completeSession exactly once", async () => {
    await renderFocus();
    await pressFinishEarlyAndConfirm();

    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockMutate.mock.calls[0][0]).toMatchObject({
      session_id: "sess-1",
      actual_minutes: 1,
    });
  });

  it("shows the submitted duration if elapsed time advances while completion is pending", async () => {
    mockFocusedElapsedMs = 3_602_500;
    await renderFocus();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockMutate.mock.calls[0][0]).toMatchObject({ actual_minutes: 60 });

    await act(async () => {
      mockSetFocusedElapsedMs(3_660_000);
    });

    await act(async () => {
      mockSetIsPending(false);
      completeCallbacks.onSuccess?.(adaptiveSuccess);
    });

    expect(screen.getByText(/60 min/)).toBeTruthy();
    expect(screen.queryByText(/61 min/)).toBeNull();
  });

  it("reports early completion using the submitted rounded duration", async () => {
    mockFocusedElapsedMs = 90_000;
    await renderFocus();
    await pressFinishEarlyAndConfirm();

    expect(mockMutate.mock.calls[0][0]).toMatchObject({ actual_minutes: 2 });
  });

  it("failed completion shows error/retry state (not stuck saving)", async () => {
    await renderFocus();
    await pressFinishEarlyAndConfirm();
    expect(screen.getByText("Saving your progress...")).toBeTruthy();

    await act(async () => {
      mockSetIsPending(false);
      completeCallbacks.onError?.({ message: "Network error" });
    });

    expect(screen.getByText(/Couldn't save your session/i)).toBeTruthy();
    expect(screen.getByText("Network error")).toBeTruthy();
    expect(screen.getByText(/not recorded yet/i)).toBeTruthy();
    expect(screen.getByText("Try Again")).toBeTruthy();
    expect(screen.queryByText("Saving your progress...")).toBeNull();
    expect(screen.queryByText("Nice work!")).toBeNull();
  });

  it("retry calls completeSession again", async () => {
    await renderFocus();
    await pressFinishEarlyAndConfirm();
    await act(async () => {
      mockSetIsPending(false);
      completeCallbacks.onError?.({ message: "Network error" });
    });
    expect(mockMutate).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByText("Try Again"));
    await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(2));
  });

  it("emergency exit from completion error preserves the pending session", async () => {
    await renderFocus();
    await pressFinishEarlyAndConfirm();
    await act(async () => {
      mockSetIsPending(false);
      completeCallbacks.onError?.({ message: "Network error" });
    });

    await fireEvent.press(screen.getByText("Emergency exit (recover later)"));
    const emergency = getAlertCall("Emergency exit?") as any[];
    await act(async () => emergency[2][1].onPress());

    expect(mockReplace).toHaveBeenCalledWith("/(app)/(today)");
    expect(mockMutate).toHaveBeenCalledTimes(1);
  });

  it("successful completion still shows the existing adaptive result", async () => {
    await renderFocus();
    await pressFinishEarlyAndConfirm();

    await act(async () => {
      mockSetIsPending(false);
      completeCallbacks.onSuccess?.(adaptiveSuccess);
    });

    expect(screen.getByText("Nice work!")).toBeTruthy();
    expect(screen.queryByText(/Couldn't save/i)).toBeNull();
    expect(screen.queryByText("Saving your progress...")).toBeNull();
  });

  it("double-tap/duplicate completion remains guarded", async () => {
    await renderFocus();

    // Keep the first completion request pending to exercise the retry guard.
    mockMutate.mockImplementation(
      (_payload: unknown, callbacks?: CompleteCallbacks) => {
        completeCallbacks = callbacks ?? {};
      },
    );

    await pressFinishEarlyAndConfirm();
    expect(mockMutate).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByText("Retry saving session"));

    expect(mockMutate).toHaveBeenCalledTimes(1);
  });

  it("allows retry after error resets the completing guard", async () => {
    await renderFocus();
    await pressFinishEarlyAndConfirm();
    expect(mockMutate).toHaveBeenCalledTimes(1);

    await act(async () => {
      mockSetIsPending(false);
      completeCallbacks.onError?.({ message: "fail" });
    });
    // After error, completingRef reset - retry allowed
    await fireEvent.press(screen.getByText("Try Again"));
    await waitFor(() => expect(mockMutate).toHaveBeenCalledTimes(2));
  });
});

describe("Pause / resume remains unchanged", () => {
  it("pause switches to Resume; resume switches back to Pause", async () => {
    await renderFocus();

    expect(screen.getByText("Pause")).toBeTruthy();
    expect(screen.queryByText("Resume")).toBeNull();

    await fireEvent.press(screen.getByText("Pause"));
    expect(screen.getByText("Resume")).toBeTruthy();
    expect(screen.queryByText("Pause")).toBeNull();

    await fireEvent.press(screen.getByText("Resume"));
    expect(screen.getByText("Pause")).toBeTruthy();
    expect(screen.queryByText("Resume")).toBeNull();
  });

  it("Finish Early is available while focusing", async () => {
    await renderFocus();
    expect(screen.getByText("Finish Early")).toBeTruthy();
  });

  it("reports start, pause, and resume through the focus lifecycle API", async () => {
    await renderFocus();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockFocusLifecycleMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "start",
        session_id: "sess-1",
        snapshot_id: "snap-1",
        generation: expect.any(String),
      }),
    );

    await fireEvent.press(screen.getByText("Pause"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockFocusLifecycleMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ action: "pause" }),
    );

    await fireEvent.press(screen.getByText("Resume"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockFocusLifecycleMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ action: "resume" }),
    );
  });
});
