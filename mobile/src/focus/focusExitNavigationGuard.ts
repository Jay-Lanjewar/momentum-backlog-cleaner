type FocusNavigationHandler = (proceed: () => void) => boolean;

let activeHandler: FocusNavigationHandler | null = null;

/** Register the currently focused Focus screen as the guard for app-level imperative navigation. */
export function registerFocusExitNavigationGuard(handler: FocusNavigationHandler): () => void {
  activeHandler = handler;
  return () => {
    if (activeHandler === handler) activeHandler = null;
  };
}

/**
 * Returns true when an active Focus session captured this navigation request.
 * Imperative navigation added elsewhere in the app should pass through here;
 * auth, logout, and security redirects intentionally bypass it so account
 * safety transitions can never be trapped by Focus Shield.
 */
export function requestFocusExitNavigation(proceed: () => void): boolean {
  const handler = activeHandler;
  return handler ? handler(proceed) : false;
}
