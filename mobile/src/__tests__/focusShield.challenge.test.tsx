import React from "react";
import * as ReactNative from "react-native";
import { fireEvent, render, waitFor } from "@testing-library/react-native";

import { FocusShieldChallenge } from "@/components/focus/FocusShieldChallenge";
import { EMPTY_PROGRESS } from "@/focusShield/adaptive";
import * as adaptive from "@/focusShield/adaptive";
import * as answerValidation from "@/focusShield/validation";
import { inferTopic, parseGrade } from "@/focusShield/curriculum";
import { questionsFor } from "@/focusShield/questions";
import { selectQuestion } from "@/focusShield/adaptive";
import { getThemeColors } from "@/theme/tokens";
import { useFocusShieldStore } from "@/store/useFocusShieldStore";

const mockThemeValue = { mode: "light" as "light" | "dark", colors: {
  background: "#fff", surface: "#fff", elevatedSurface: "#fff", card: "#fff", dialog: "#fff", inputBackground: "#fff",
  primaryText: "#111", secondaryText: "#333", mutedText: "#666", placeholder: "#888", border: "#ddd", divider: "#ddd",
  accent: "#2563eb", accentForeground: "#fff", accentText: "#1d4ed8", accentSoftForeground: "#1d4ed8", accentSoft: "#eff6ff",
  accentPressed: "#1d4ed8", selected: "#eff6ff", pressed: "#f1f5f9", tabBar: "#fff", tabBarBorder: "#ddd", success: "#047857",
  warning: "#b45309", error: "#b91c1c", info: "#1d4ed8",
} };
const mockBacklogState = { data: { id: "task-1", title: "Motion practice", description: "Speed and distance-time", course_id: "course-1" } as { id: string; title: string; description: string; course_id: string } | null, isLoading: false, error: null as Error | null, refetch: jest.fn() };

jest.mock("@/theme/ThemeProvider", () => ({ useTheme: () => mockThemeValue }));
jest.mock("@/services/hooks", () => ({ useBacklogItem: () => mockBacklogState }));

const baseProps = { visible: true, onClose: jest.fn(), onCorrect: jest.fn(), onLeaveIncomplete: jest.fn(), onEmergencyExit: jest.fn(), userId: "student-1", backlogItemId: "task-1", taskTitle: "Motion practice", courseName: "Physics", className: "Class 9", boardName: "CBSE" };
const themeCases = (["light", "dark"] as const).flatMap((mode) =>
  (["blue", "violet", "emerald", "rose", "amber"] as const).map((accent) => [mode, accent] as const),
);

describe("Focus Shield exit challenge", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useFocusShieldStore.setState({ userId: "student-1", progress: EMPTY_PROGRESS, storageError: false });
    mockBacklogState.data = { id: "task-1", title: "Motion practice", description: "Speed and distance-time", course_id: "course-1" };
    mockBacklogState.isLoading = false;
    mockBacklogState.error = null;
  });

  it.each(themeCases)("renders with semantic tokens in %s mode and %s accent", async (mode, accent) => {
    mockThemeValue.mode = mode;
    mockThemeValue.colors = getThemeColors(mode, accent);
    const screen = await render(<FocusShieldChallenge {...baseProps} />);
    await waitFor(() => expect(screen.getByText(/A cyclist travels 120 m/)).toBeTruthy());
    expect(screen.getByText("MOMENTUM · FOCUS SHIELD").props.style).toContainEqual(expect.objectContaining({ color: mockThemeValue.colors.accentText }));
    expect(screen.getByTestId("focus-shield-root").props.style).toContainEqual(expect.objectContaining({ backgroundColor: mockThemeValue.colors.background }));
    expect(screen.queryByText(/Skill snapshot/)).toBeNull();
  });

  it("keeps the Return to Focus control fully visible in a narrow, scaled layout", async () => {
    const dimensionsSpy = jest.spyOn(ReactNative, "useWindowDimensions").mockReturnValue({
      width: 320, height: 720, scale: 1, fontScale: 1.4,
    });
    try {
      const screen = await render(<FocusShieldChallenge {...baseProps} />);
      const topbar = screen.getByTestId("focus-shield-topbar");
      const brand = screen.getByTestId("focus-shield-brand");
      const returnButton = screen.getByLabelText("Return to Focus");
      const returnText = screen.getByText("Return to Focus");

      expect(topbar.props.style).toContainEqual(expect.objectContaining({ flexDirection: "column" }));
      expect(brand.props.numberOfLines).toBe(1);
      expect(returnButton.props.accessibilityRole).toBe("button");
      expect(returnButton.props.style).toEqual(expect.objectContaining({ minHeight: 48 }));
      expect(returnText.props.numberOfLines).toBeUndefined();
    } finally {
      dimensionsSpy.mockRestore();
    }
  });

  it("uses the active task context without recording an academic mastery attempt", async () => {
    const onCorrect = jest.fn();
    const screen = await render(<FocusShieldChallenge {...baseProps} onCorrect={onCorrect} />);
    const initialProgress = useFocusShieldStore.getState().progress;
    await waitFor(() => expect(screen.getByText(/A cyclist travels 120 m/)).toBeTruthy());
    await fireEvent.press(screen.getByRole("radio", { name: "6 m/s" }));
    await fireEvent.press(screen.getByText("Check answer"));
    await waitFor(() => expect(screen.getByText("That’s right")).toBeTruthy());
    expect(onCorrect).not.toHaveBeenCalled();
    const continueButton = screen.getByText("Continue to exit");
    await fireEvent.press(continueButton);
    await fireEvent.press(continueButton);
    expect(onCorrect).toHaveBeenCalledTimes(1);
    expect(useFocusShieldStore.getState().progress).toBe(initialProgress);
    expect(useFocusShieldStore.getState().progress).toEqual(EMPTY_PROGRESS);
  });

  it("does not authorize a wrong answer and offers another question or Focus return", async () => {
    const onCorrect = jest.fn();
    const onClose = jest.fn();
    const screen = await render(<FocusShieldChallenge {...baseProps} onCorrect={onCorrect} onClose={onClose} />);
    await waitFor(() => expect(screen.getByText(/A cyclist travels 120 m/)).toBeTruthy());
    const firstPrompt = screen.getByText(/A cyclist travels 120 m/).props.children;
    await fireEvent.press(screen.getAllByRole("radio")[1]);
    await fireEvent.press(screen.getByText("Check answer"));
    await waitFor(() => expect(screen.getByText("Good effort")).toBeTruthy());
    expect(onCorrect).not.toHaveBeenCalled();
    expect(screen.getByText("Try another question")).toBeTruthy();
    await fireEvent.press(screen.getByText("Try another question"));
    await waitFor(() => expect(screen.queryByText(firstPrompt)).toBeNull());
    expect(useFocusShieldStore.getState().progress).toEqual(EMPTY_PROGRESS);
    await fireEvent.press(screen.getByLabelText("Return to Focus"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onCorrect).not.toHaveBeenCalled();
  });

  it("keeps same-topic content refreshes from resetting an attempt but refreshes a changed topic", async () => {
    const screen = await render(<FocusShieldChallenge {...baseProps} taskTitle="Physics homework" />);
    await waitFor(() => expect(screen.getByText(/A cyclist travels 120 m/)).toBeTruthy());

    mockBacklogState.data = { id: "task-1", title: "Force practice", description: "Acceleration and Newtons", course_id: "course-1" };
    await screen.rerender(<FocusShieldChallenge {...baseProps} taskTitle="Classwork" />);
    await waitFor(() => expect(screen.getByText(/What force accelerates a 2 kg object/)).toBeTruthy());
    await fireEvent.press(screen.getAllByRole("radio")[1]);
    await fireEvent.press(screen.getByText("Check answer"));
    await waitFor(() => expect(screen.getByText("Good effort")).toBeTruthy());

    mockBacklogState.data = { id: "task-1", title: "More force practice", description: "Newton and acceleration", course_id: "course-1" };
    await screen.rerender(<FocusShieldChallenge {...baseProps} taskTitle="Classwork" />);
    expect(screen.getByText("Good effort")).toBeTruthy();
  });

  it("Android modal Back dismisses to Focus without authorizing an exit", async () => {
    const onCorrect = jest.fn();
    const onClose = jest.fn();
    const screen = await render(<FocusShieldChallenge {...baseProps} onCorrect={onCorrect} onClose={onClose} />);
    await fireEvent(screen.getByTestId("focus-shield-modal"), "requestClose");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onCorrect).not.toHaveBeenCalled();
    expect(baseProps.onEmergencyExit).not.toHaveBeenCalled();
  });

  it("emergency exit calls only the explicit emergency callback", async () => {
    const onCorrect = jest.fn();
    const onEmergencyExit = jest.fn();
    const screen = await render(<FocusShieldChallenge {...baseProps} onCorrect={onCorrect} onEmergencyExit={onEmergencyExit} />);
    await fireEvent.press(screen.getByText("Emergency exit"));
    expect(onEmergencyExit).toHaveBeenCalledTimes(1);
    expect(onCorrect).not.toHaveBeenCalled();
  });

  it("uses safe fallback when task context is ambiguous or the curriculum is unsupported", async () => {
    const screen = await render(<FocusShieldChallenge {...baseProps} courseName="Unknown course" taskTitle="Read chapter" />);
    await waitFor(() => expect(screen.getByText("Verification unavailable")).toBeTruthy());
    expect(screen.getByText("Emergency exit")).toBeTruthy();
    expect(screen.getByText("Leave Focus without completing")).toBeTruthy();
    await screen.unmount();
    const unsupported = await render(<FocusShieldChallenge {...baseProps} className="Class 12" />);
    await waitFor(() => expect(unsupported.getByText("Verification unavailable")).toBeTruthy());
    expect(useFocusShieldStore.getState().progress).toEqual(EMPTY_PROGRESS);
  });

  it("recognizes quadratic topics without substituting linear questions", async () => {
    expect(inferTopic("Quadratic Equations worksheet", "mathematics")).toBe("math-quadratic-equations");
    expect(questionsFor("math-quadratic-equations", 10, "CBSE")).toEqual([]);
    expect(selectQuestion("math-quadratic-equations", 10, "CBSE", 1)).toBeNull();

    const screen = await render(<FocusShieldChallenge
      {...baseProps}
      courseName="Maths"
      taskTitle="Quadratic Equations"
      className="Class 10"
      boardName="CBSE"
    />);
    await waitFor(() => expect(screen.getByText(/No approved question is available/)).toBeTruthy());
    expect(screen.queryByText(/Solve:/)).toBeNull();
    expect(screen.getByText("Leave Focus without completing")).toBeTruthy();
  });

  it("does not map quadratic or generic equations to linear equations", () => {
    expect(inferTopic("Quadratic Equations", "mathematics")).not.toBe("math-linear-equations");
    expect(inferTopic("Equations homework", "mathematics")).toBeNull();
    expect(inferTopic("Linear and Quadratic Equations", "mathematics")).toBeNull();
    expect(inferTopic("Linear Equations", "mathematics")).toBe("math-linear-equations");
    expect(questionsFor("math-linear-equations", 9, "CBSE").length).toBeGreaterThan(0);
    expect(questionsFor("math-linear-equations", 10, "CBSE")).toHaveLength(0);
    expect(parseGrade("Class 9")).toBe(9);
    expect(parseGrade("Class 10")).toBe(10);
    expect(parseGrade("Unknown")).toBeNull();
  });

  it("classifies missing grade separately from unsupported topic content", async () => {
    const screen = await render(<FocusShieldChallenge
      {...baseProps}
      courseName="Maths"
      taskTitle="Quadratic Equations"
      className={null}
    />);
    await waitFor(() => expect(screen.getByText(/Grade information is missing or invalid/)).toBeTruthy());
    expect(screen.queryByText(/No approved question is available/)).toBeNull();
  });

  it("shows metadata retrieval failure separately from curriculum unavailability", async () => {
    mockBacklogState.error = new Error("sensitive internal detail");
    const screen = await render(<FocusShieldChallenge
      {...baseProps}
      courseName="Maths"
      taskTitle="Quadratic Equations"
      className="Class 10"
    />);
    await waitFor(() => expect(screen.getByText(/Task details could not be retrieved/)).toBeTruthy());
    expect(screen.getByText(/No approved question is available/)).toBeTruthy();
    expect(screen.queryByText("sensitive internal detail")).toBeNull();
  });

  it("classifies question-selection and answer-validation failures without accepting an answer", async () => {
    const selectionSpy = jest.spyOn(adaptive, "selectQuestion").mockImplementation(() => {
      throw new Error("internal selection detail");
    });
    const selectionScreen = await render(<FocusShieldChallenge {...baseProps} />);
    await waitFor(() => expect(selectionScreen.getByText(/question could not be selected safely/)).toBeTruthy());
    expect(selectionScreen.queryByText("internal selection detail")).toBeNull();
    selectionSpy.mockRestore();
    await selectionScreen.unmount();

    const validationSpy = jest.spyOn(answerValidation, "validateAnswer").mockImplementation(() => {
      throw new Error("internal validation detail");
    });
    const validationScreen = await render(<FocusShieldChallenge {...baseProps} />);
    await waitFor(() => expect(validationScreen.getByText(/A cyclist travels 120 m/)).toBeTruthy());
    await fireEvent.press(validationScreen.getByRole("radio", { name: "6 m/s" }));
    await fireEvent.press(validationScreen.getByText("Check answer"));
    await waitFor(() => expect(validationScreen.getByText(/answer could not be validated safely/)).toBeTruthy());
    expect(validationScreen.queryByText("That’s right")).toBeNull();
    expect(validationScreen.queryByText("internal validation detail")).toBeNull();
    validationSpy.mockRestore();
  });

  it("shows a hint without treating it as a correct response", async () => {
    const screen = await render(<FocusShieldChallenge {...baseProps} />);
    await waitFor(() => expect(screen.getByText(/A cyclist travels 120 m/)).toBeTruthy());
    await fireEvent.press(screen.getByText("Show a hint"));
    expect(screen.getByText("Average speed = distance ÷ time.")).toBeTruthy();
    await fireEvent.press(screen.getAllByRole("radio")[1]);
    await fireEvent.press(screen.getByText("Check answer"));
    await waitFor(() => expect(screen.getByText("Good effort")).toBeTruthy());
    expect(useFocusShieldStore.getState().progress).toEqual(EMPTY_PROGRESS);
  });

  it("ignores repeated answer submissions and exit callbacks", async () => {
    const onCorrect = jest.fn();
    const initialProgress = useFocusShieldStore.getState().progress;
    const screen = await render(<FocusShieldChallenge {...baseProps} onCorrect={onCorrect} />);
    await waitFor(() => expect(screen.getByText(/A cyclist travels 120 m/)).toBeTruthy());
    await fireEvent.press(screen.getByRole("radio", { name: "6 m/s" }));
    const checkButton = screen.getByText("Check answer");
    await fireEvent.press(checkButton);
    await fireEvent.press(checkButton);
    await waitFor(() => expect(screen.getByText("That’s right")).toBeTruthy());
    expect(screen.getAllByText("That’s right")).toHaveLength(1);
    expect(useFocusShieldStore.getState().progress).toBe(initialProgress);
    const continueButton = screen.getByText("Continue to exit");
    await fireEvent.press(continueButton);
    await fireEvent.press(continueButton);
    expect(onCorrect).toHaveBeenCalledTimes(1);
  });
});
