import { useEffect } from "react";
import {
  ActivityIndicator,
  Image,
  StyleSheet,
  View,
} from "react-native";
import { Slot, useRouter, useSegments } from "expo-router";
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import * as Notifications from "expo-notifications";

import {
  restoreSession,
  subscribeToAuthState,
  useAuth,
} from "@/hooks/useAuth";
import { useAuthStore } from "@/store/useAuthStore";
import {
  setNotificationHandler,
  createNotificationChannels,
} from "@/services/notifications";
import { performanceMark } from "@/lib/performance";
import {
  clearDashboardSessionData,
  registerDashboardQueryClient,
} from "@/services/hooks";
import { ThemeProvider, useTheme } from "@/theme/ThemeProvider";
import { requestFocusExitNavigation } from "@/focus/focusExitNavigationGuard";

setNotificationHandler();
SplashScreen.preventAutoHideAsync();
performanceMark("startup.begin");

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 1000 * 60 * 5, retry: 1 },
  },
});
registerDashboardQueryClient(queryClient);

function AuthGate() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const confirming = useAuthStore((s) => s.confirming);
  const mfaRequired = useAuthStore((s) => s.mfaRequired);
  const logoutInProgress = useAuthStore((s) => s.logoutInProgress);
  const segments = useSegments();
  const router = useRouter();
  const queryClient = useQueryClient();

  useEffect(() => {
    void restoreSession();
    return subscribeToAuthState(() => {
      const previousUserId = useAuthStore.getState().user?.id;
      clearDashboardSessionData(previousUserId);
      clearAuth();
    });
  }, [clearAuth, queryClient]);

  useEffect(() => {
    const routeSegments = segments as unknown as string[];
    if (logoutInProgress) {
      if (routeSegments[0] !== "(auth)" || routeSegments[1] !== "login") {
        router.replace("/(auth)/login");
      }
      return;
    }
    if (isLoading || confirming) return;

    const inAuthGroup = routeSegments[0] === "(auth)";
    const inOnboardingGroup = routeSegments[0] === "(onboarding)";
    const inAppGroup = routeSegments[0] === "(app)";
    // The confirm deep-link remains outside the auth redirect flow.
    // (segments[0] as string) === "confirm"
    const inConfirmRoute = routeSegments[0] === "confirm";
    const inResetRoute =
      routeSegments[0] === "(auth)" && routeSegments[1] === "reset-password";

    if (inConfirmRoute) return;
    if (inResetRoute) return;

    // Pending 2-step challenge: nothing else may route until the code is
    // proven (login and restore both stop short of loading a profile).
    if (mfaRequired) {
      const inTwoFactorRoute =
        routeSegments[0] === "(auth)" && routeSegments[1] === "two-factor";
      if (!inTwoFactorRoute) {
        router.replace("/(auth)/two-factor");
      }
      return;
    }

    if (!isAuthenticated && !inAuthGroup) {
      router.replace("/(auth)/login");
    } else if (isAuthenticated && inAuthGroup) {
      const hasProfile = !!user?.profile;
      if (hasProfile) {
        router.replace("/(app)");
      } else {
        router.replace("/(onboarding)");
      }
    } else if (isAuthenticated && inOnboardingGroup) {
      const hasProfile = !!user?.profile;
      if (hasProfile) {
        router.replace("/(app)");
      }
    } else if (isAuthenticated && user?.profile && !inAppGroup) {
      // The root index cannot mount while the startup gate is closed. Route
      // authenticated users directly into the app once their profile loads.
      router.replace("/(app)");
    } else if (isAuthenticated && !user?.profile) {
      // Authenticated but profile-less outside auth/onboarding
      // (e.g. after email confirmation). Send to onboarding.
      router.replace("/(onboarding)");
    }
  }, [
    isAuthenticated,
    isLoading,
    confirming,
    mfaRequired,
    logoutInProgress,
    user,
    segments,
    router,
  ]);

  return null;
}

function StartupLoadingScreen() {
  const { colors } = useTheme();

  useEffect(() => {
    performanceMark("startup.branded_loading.ready");
  }, []);

  return (
    <View
      style={[styles.startupLoading, { backgroundColor: colors.background }]}
      testID="startup-loading"
    >
      <Image
        source={require("../../assets/branding/momentum-logo.png")}
        style={styles.startupLogo}
        resizeMode="contain"
        accessibilityLabel="Momentum"
      />
      <ActivityIndicator size="large" color={colors.accent} />
    </View>
  );
}

function isSafeRouteForAuthState(
  segments: string[],
  {
    isLoading,
    confirming,
    mfaRequired,
    logoutInProgress,
    isAuthenticated,
    hasProfile,
  }: {
    isLoading: boolean;
    confirming: boolean;
    mfaRequired: boolean;
    logoutInProgress: boolean;
    isAuthenticated: boolean;
    hasProfile: boolean;
  },
): boolean {
  const inAuthGroup = segments[0] === "(auth)";
  const inAppGroup = segments[0] === "(app)";
  const inOnboardingGroup = segments[0] === "(onboarding)";
  const inConfirmRoute = segments[0] === "confirm";
  const inResetRoute = inAuthGroup && segments[1] === "reset-password";
  const inTwoFactorRoute = inAuthGroup && segments[1] === "two-factor";

  // These routes are intentionally safe to mount while the session is being
  // established because they perform the confirmation/recovery flow.
  if (logoutInProgress) return false;
  if (inConfirmRoute || inResetRoute) return true;
  if (isLoading) return false;
  if (mfaRequired) return inTwoFactorRoute;
  if (confirming) return false;
  if (!isAuthenticated) return inAuthGroup;
  if (!hasProfile) return inOnboardingGroup;
  return inAppGroup;
}

export default function RootLayout() {
  const router = useRouter();
  const segments = useSegments();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isLoading = useAuthStore((s) => s.isLoading);
  const confirming = useAuthStore((s) => s.confirming);
  const mfaRequired = useAuthStore((s) => s.mfaRequired);
  const logoutInProgress = useAuthStore((s) => s.logoutInProgress);

  useEffect(() => {
    createNotificationChannels();
  }, []);

  useEffect(() => {
    function redirect(notification: Notifications.Notification) {
      const url = notification.request.content.data?.url;
      if (typeof url === "string") {
        let didNavigate = false;
        const navigate = () => {
          if (didNavigate) return;
          didNavigate = true;
          router.push(url as any);
        };
        if (!requestFocusExitNavigation(navigate)) navigate();
      }
    }

    const response = Notifications.getLastNotificationResponse();
    if (response?.notification) {
      redirect(response.notification);
    }

    const subscription = Notifications.addNotificationResponseReceivedListener(
      (resp) => redirect(resp.notification),
    );

    return () => subscription.remove();
  }, [router]);

  return (
    <ThemeProvider fallback={<StartupLoadingScreen />}>
      <RootContent
        segments={segments as string[]}
        isLoading={isLoading}
        confirming={confirming}
        mfaRequired={mfaRequired}
        logoutInProgress={logoutInProgress}
        isAuthenticated={isAuthenticated}
        hasProfile={!!user?.profile}
      />
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  startupLoading: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    gap: 24,
  },
  startupLogo: {
    height: 148,
    width: 148,
  },
});

function RootContent({
  segments,
  isLoading,
  confirming,
  mfaRequired,
  logoutInProgress,
  isAuthenticated,
  hasProfile,
}: {
  segments: string[];
  isLoading: boolean;
  confirming: boolean;
  mfaRequired: boolean;
  logoutInProgress: boolean;
  isAuthenticated: boolean;
  hasProfile: boolean;
}) {
  const { mode } = useTheme();

  return (
    <QueryClientProvider client={queryClient}>
      <AuthGate />
      {isSafeRouteForAuthState(segments, {
        isLoading,
        confirming,
        mfaRequired,
        logoutInProgress,
        isAuthenticated,
        hasProfile,
      }) ? (
        <Slot />
      ) : (
        <StartupLoadingScreen />
      )}
      <StatusBar style={mode === "dark" ? "light" : "dark"} />
    </QueryClientProvider>
  );
}
