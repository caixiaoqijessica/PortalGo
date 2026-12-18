/**
 * A fake of the slice of Firebase Admin's Auth that PortalGo uses, with the same behaviours that
 * matter for security: ID tokens carry when the person signed in (`auth_time`), session cookies
 * expire, `verifySessionCookie(cookie, true)` honours revocation and deleted users while
 * `verifySessionCookie(cookie, false)` does not (just like the real thing), and
 * `verifyIdToken(token, true)` refuses users whose sessions were revoked after the token was minted.
 *
 * Mint tokens with `auth.idToken({ uid, email, emailVerified, provider, authTime })`.
 * Installed as `firebase-admin/auth` through installMocks({ auth }).
 */
function pack(kind, claims) {
  return `${kind}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
}

function unpack(kind, token) {
  const [k, payload] = String(token).split(".");
  if (k !== kind || !payload) throw new Error("auth/argument-error: malformed token");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

class FakeAuth {
  constructor() {
    this.seq = 0;
    this.revokedAtSeq = new Map();
    this.deleted = new Set();
    /** What was asked of the provider, for assertions. */
    this.calls = { revoke: [], delete: [], createSessionCookie: [] };
  }

  idToken({ uid = "user-1", email = "traveller@example.com", emailVerified = true, provider = "google.com", authTime } = {}) {
    return pack("fake-id", {
      uid,
      email,
      email_verified: emailVerified,
      auth_time: authTime ?? Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: provider },
      seq: ++this.seq,
    });
  }

  async verifyIdToken(token, checkRevoked) {
    const claims = unpack("fake-id", token);
    if (checkRevoked) {
      if (this.deleted.has(claims.uid)) throw new Error("auth/user-not-found");
      if (claims.seq <= (this.revokedAtSeq.get(claims.uid) ?? 0)) throw new Error("auth/id-token-revoked");
    }
    return claims;
  }

  async createSessionCookie(idToken, { expiresIn }) {
    this.calls.createSessionCookie.push({ expiresIn });
    const claims = await this.verifyIdToken(idToken, false);
    return pack("fake-sess", { ...claims, seq: ++this.seq, expMs: Date.now() + expiresIn });
  }

  async verifySessionCookie(cookie, checkRevoked) {
    const claims = unpack("fake-sess", cookie);
    if (Date.now() > claims.expMs) throw new Error("auth/session-cookie-expired");
    if (checkRevoked) {
      if (this.deleted.has(claims.uid)) throw new Error("auth/user-not-found");
      if (claims.seq <= (this.revokedAtSeq.get(claims.uid) ?? 0)) throw new Error("auth/session-cookie-revoked");
    }
    return claims;
  }

  async revokeRefreshTokens(uid) {
    this.calls.revoke.push(uid);
    this.revokedAtSeq.set(uid, ++this.seq);
  }

  async deleteUser(uid) {
    this.calls.delete.push(uid);
    this.deleted.add(uid);
  }
}

module.exports = { FakeAuth };
