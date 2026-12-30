/**
 * Turn the sign-in provider's error codes into something a person can act on.
 *
 * Two rules:
 *  - Nothing here may reveal whether an email has an account. Every wrong-credentials code gets the
 *    same sentence, and "email already in use" is phrased so it does not confirm anything.
 *  - Provider text is never shown as-is: it is developer-facing and changes between versions.
 */

const WRONG_CREDENTIALS =
  "That email and password don't match. Check them and try again, or sign in with an email link.";

/** The provider's error code (`auth/...`), for analytics and branching. Never shown to people. */
export function firebaseErrorCode(error: unknown): string {
  return codeOf(error);
}

function codeOf(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

/** The person closed the sign-in window or started again: nothing went wrong, so show nothing. */
export function isUserCancel(error: unknown): boolean {
  const code = codeOf(error);
  return code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request" || code === "auth/user-cancelled";
}

/**
 * Popups are blocked or unsupported here (some in-app browsers): use the redirect flow instead. That only
 * works when Firebase's sign-in pages are on this site's own domain (`sameSite`). On another domain browsers
 * keep its storage apart, and the person comes back not signed in with no explanation; a message is better.
 */
export function shouldFallBackToRedirect(error: unknown, sameSite: boolean): boolean {
  if (!sameSite) return false;
  const code = codeOf(error);
  return (
    code === "auth/popup-blocked" ||
    code === "auth/operation-not-supported-in-this-environment" ||
    code === "auth/web-storage-unsupported"
  );
}

/** A message for the person, or null when they cancelled and nothing should be shown. */
export function firebaseErrorMessage(error: unknown): string | null {
  if (isUserCancel(error)) return null;

  switch (codeOf(error)) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
    case "auth/invalid-login-credentials":
      return WRONG_CREDENTIALS;
    case "auth/invalid-email":
      return "That email address doesn't look right.";
    case "auth/missing-password":
      return "Please enter your password.";
    case "auth/email-already-in-use":
      return "We couldn't create that account. If you already have one, sign in instead, or use an email link.";
    case "auth/weak-password":
    case "auth/password-does-not-meet-requirements":
      return "That password is too weak. Try a longer one with letters and numbers.";
    case "auth/too-many-requests":
      return "Too many attempts. Please wait a few minutes and try again.";
    case "auth/network-request-failed":
      return "We couldn't reach the sign-in service. Check your connection and try again.";
    case "auth/popup-blocked":
      return "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.";
    case "auth/operation-not-supported-in-this-environment":
    case "auth/web-storage-unsupported":
      return "This browser can't open the sign-in window. Open PortalGo in Safari or Chrome, or sign in with your email.";
    case "auth/account-exists-with-different-credential":
      return "That email already has an account that uses a different sign-in method. Sign in the way you did before.";
    case "auth/user-disabled":
      return "This account has been disabled.";
    case "auth/invalid-action-code":
    case "auth/expired-action-code":
      return "That sign-in link has expired or was already used. Request a new one.";
    case "auth/operation-not-allowed":
      return "This way of signing in isn't available right now. Try another.";
    case "auth/unauthorized-domain":
      return "Sign-in isn't set up for this website address yet.";
    case "portalgo/not-configured":
      return "Sign-in isn't available on this site.";
    default:
      return "Something went wrong signing in. Please try again.";
  }
}
