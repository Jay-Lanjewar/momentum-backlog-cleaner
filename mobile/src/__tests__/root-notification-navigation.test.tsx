import React from "react";
import { act, render } from "@testing-library/react-native";

import RootLayout from "@/app/_layout";
import {
  registerFocusExitNavigationGuard,
} from "@/focus/focusExitNavigationGuard";

const mockPush = jest.fn();
const mockRemoveListener = jest.fn();
let mockLastResponse: any = null;
let mockResponseListener: ((response: any) => void) | null = null;

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
  useSegments: () => ["(app)", "(today)"],
  Slot: () => null,
}));

jest.mock("expo-notifications", () => ({
  getLastNotificationResponse: () => mockLastResponse,
  addNotificationResponseReceivedListener: (listener: (response: any) => void) => {
    mockResponseListener = listener;
    return { remove: mockRemoveListener };
  },
}));

jest.mock("expo-splash-screen", () => ({ preventAutoHideAsync: jest.fn() }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("@/services/notifications", () => ({
  setNotificationHandler: jest.fn(),
  createNotificationChannels: jest.fn(),
}));
jest.mock("@/services/hooks", () => ({
  clearDashboardSessionData: jest.fn(),
  registerDashboardQueryClient: jest.fn(),
}));
jest.mock("@/hooks/useAuth", () => ({
  restoreSession: jest.fn().mockResolvedValue("no-session"),
  subscribeToAuthState: jest.fn(() => jest.fn()),
  useAuth: () => ({
    user: { id: "test-student", profile: { id: "test-profile" } },
    isAuthenticated: true,
    isLoading: false,
  }),
}));
jest.mock("@/store/useAuthStore", () => {
  const state = {
    user: { id: "test-student", profile: { id: "test-profile" } },
    isAuthenticated: true,
    isLoading: false,
    confirming: false,
    mfaRequired: false,
    logoutInProgress: false,
    clearAuth: jest.fn(),
  };
  const useAuthStore = (selector: (value: typeof state) => unknown) => selector(state);
  return { useAuthStore };
});
jest.mock("@/theme/ThemeProvider", () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
  useTheme: () => ({ mode: "light", colors: { background: "#fff", accent: "#00f" } }),
}));

function notification(url: string) {
  return { notification: { request: { content: { data: { url } } } } };
}

describe("root notification navigation and Focus Shield", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLastResponse = null;
    mockResponseListener = null;
  });

  afterEach(() => {
    registerFocusExitNavigationGuard(() => false)();
  });

  it("preserves a running-app notification route until Focus authorizes it, then navigates once", async () => {
    let authorize: (() => void) | undefined;
    const unregister = registerFocusExitNavigationGuard((proceed) => {
      authorize = proceed;
      return true;
    });
    const view = await render(<RootLayout />);
    const response = mockResponseListener;
    expect(response).toBeTruthy();

    await act(async () => response?.(notification("/(app)/(work)")));
    expect(mockPush).not.toHaveBeenCalled();
    expect(authorize).toBeDefined();

    await act(async () => authorize?.());
    await act(async () => authorize?.());
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/(app)/(work)");

    await view.unmount();
    unregister();
  });

  it("preserves an existing startup notification response until Focus authorizes it", async () => {
    let authorize: (() => void) | undefined;
    const unregister = registerFocusExitNavigationGuard((proceed) => {
      authorize = proceed;
      return true;
    });
    mockLastResponse = notification("/(app)/(plan)");

    const view = await render(<RootLayout />);
    expect(mockPush).not.toHaveBeenCalled();
    expect(authorize).toBeDefined();

    await act(async () => authorize?.());
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/(app)/(plan)");
    await view.unmount();
    unregister();
  });

  it("navigates immediately for a running-app notification when Focus is inactive", async () => {
    const view = await render(<RootLayout />);
    await act(async () => mockResponseListener?.(notification("/(app)/(progress)")));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/(app)/(progress)");
    await view.unmount();
  });

  it("removes the notification response listener when the root unmounts", async () => {
    const view = await render(<RootLayout />);
    expect(mockResponseListener).toBeDefined();
    await view.unmount();
    expect(mockRemoveListener).toHaveBeenCalledTimes(1);
  });
});
